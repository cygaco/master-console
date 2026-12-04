#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PACKET_COST_MAX = 31000;
const CHANGE_KINDS = Object.freeze(["diff", "text"]);
const PACKET_SET_KIND = "security-review-packets";
const PART_DIGITS = 4;
const MAX_PACKETS = 10 ** PART_DIGITS - 1;
const MAX_SUB_HUNKS = MAX_PACKETS;

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const HEX64 = /^[0-9a-f]{64}$/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function packetCost(text) {
  const s = String(text);
  let n = s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 34 || c === 92) n++;
  }
  return n;
}

function partLine(i, n) {
  return `Part ${i} of ${n} of one security review. Review only the code in this part; report a concern that needs another part as cross_part with its file path.`;
}

function packetPrefix(header, i, n) {
  const h = header === "" ? "" : `${header.endsWith("\n") ? header : `${header}\n`}\n`;
  return `${h}${partLine(i, n)}\n\n`;
}

function packetBodyBudget(header) {
  const widest = "9".repeat(PART_DIGITS);
  return PACKET_COST_MAX - packetCost(packetPrefix(String(header), widest, widest));
}

function splitLines(s) {
  return s.match(/[^\n]*\n|[^\n]+$/g) || [];
}
const isBlank = (line) => /^[ \t]*\r?\n?$/.test(line);

function diffPath(line) {
  const m = /^diff --git a\/(.*) b\/(.*?)\r?\n?$/.exec(line);
  return m ? m[2] : line.replace(/^diff --git /, "").trim();
}

const HUNK_LINE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@([\s\S]*?)(\r?\n)?$/;

const isBare = (line) => line === "\n" || line === "\r\n";
const isOld = (line) => line[0] === " " || line[0] === "-" || isBare(line);
const isNew = (line) => line[0] === " " || line[0] === "+" || isBare(line);

const firstLine = (start, count) => Number(start) + (count === 0 ? 1 : 0);

function readsPlainly(hunks) {
  let oldEnd = 0;
  let newEnd = 0;
  for (const [at, ...body] of hunks) {
    const m = HUNK_LINE.exec(at);
    if (!m) return false;
    if (!body.every((line) => isOld(line) || isNew(line) || line[0] === "\\")) return false;
    const [, oldStart, oldCount = "1", newStart, newCount = "1"] = m;
    const olds = body.filter(isOld).length;
    const news = body.filter(isNew).length;
    const exact = (start, count) => [Number(start), Number(count), Number(start) + Number(count)].every(Number.isSafeInteger);
    if (!exact(oldStart, oldCount) || !exact(newStart, newCount)) return false;
    if (olds !== Number(oldCount) || news !== Number(newCount)) return false;
    if (firstLine(oldStart, olds) < oldEnd || firstLine(newStart, news) < newEnd) return false;
    oldEnd = firstLine(oldStart, olds) + olds;
    newEnd = firstLine(newStart, news) + news;
  }
  return true;
}

const isChange = (line) => line[0] === "-" || line[0] === "+";

function changeBlocks(units) {
  const blocks = [];
  let inRun = false;
  for (const unit of units) {
    const changed = isChange(unit[0]);
    if (changed && inRun) blocks[blocks.length - 1].push(unit);
    else blocks.push([unit]);
    inRun = changed;
  }
  return blocks;
}

function packBlocks(blocks, room, at, lineFor) {
  const runs = [];
  let run = null;
  const open = (runsOn) => {
    run = { lines: [], runsOn, oldBefore: 0, newBefore: 0, olds: 0, news: 0, cost: 0 };
    const last = runs[runs.length - 1];
    if (last) Object.assign(run, { oldBefore: last.oldBefore + last.olds, newBefore: last.newBefore + last.news });
    runs.push(run);
  };
  const measure = (units) => {
    const lines = units.flat();
    return { cost: packetCost(lines.join("")), olds: lines.filter(isOld).length, news: lines.filter(isNew).length };
  };
  const lineCost = (add) =>
    packetCost(runs.length === 1 ? at : lineFor({ ...run, olds: run.olds + add.olds, news: run.news + add.news }, runs.length));
  const fits = (add) => lineCost(add) + run.cost + add.cost <= room;
  open(false);
  let placed = 0;
  for (const block of blocks) {
    if (run.lines.length && !fits(measure(block))) open(false);
    for (const unit of block) {
      const add = measure([unit]);
      if (!fits(add)) {
        if (run.lines.length) open(true);
        if (!fits(add)) return { ok: false, unit: placed };
      }
      placed++;
      run.lines.push(...unit);
      run.cost += add.cost;
      run.olds += add.olds;
      run.news += add.news;
    }
  }
  return { ok: true, runs };
}

function cutHunk([at, ...body], room) {
  const no = (why) => ({ ok: false, why });
  const m = HUNK_LINE.exec(at);
  if (!m || !body.length) return no("hunk");
  const [, oldStart, , newStart, , , eol = ""] = m;
  const olds = body.filter(isOld).length;
  const news = body.filter(isNew).length;
  if ((olds && Number(oldStart) === 0) || (news && Number(newStart) === 0)) return no("hunk");
  const oldFirst = firstLine(oldStart, olds);
  const newFirst = firstLine(newStart, news);
  const hunkLine = (run, k, n) => {
    const a = oldFirst + run.oldBefore - (run.olds ? 0 : 1);
    const c = newFirst + run.newBefore - (run.news ? 0 : 1);
    const mark = `[cut ${k} of ${n} of one hunk${run.runsOn ? "; a change block runs on from the cut before" : ""}]`;
    return `@@ -${a},${run.olds} +${c},${run.news} @@ ${mark}${eol}`;
  };
  const units = [];
  for (const line of body) {
    if (line.startsWith("\\") && units.length) units[units.length - 1].push(line);
    else units.push([line]);
  }
  const blocks = changeBlocks(units);
  let packed;
  let total = 9;
  for (;;) {
    packed = packBlocks(blocks, room, at, (run, k) => hunkLine(run, k, total));
    if (!packed.ok || packed.runs.length <= total || total >= MAX_SUB_HUNKS) break;
    total = total * 10 + 9;
  }
  if (!packed.ok) {
    if (packed.unit > 0) return no("line");
    const before = { oldBefore: 0, newBefore: 0 };
    const someFits = units.some((unit, i) => {
      const own = { olds: unit.filter(isOld).length, news: unit.filter(isNew).length };
      const runsOn = i > 0 && isChange(units[i - 1][0]) && isChange(unit[0]);
      const fits = i > 0 && packetCost(hunkLine({ ...before, ...own, runsOn }, 2, total) + unit.join("")) <= room;
      before.oldBefore += own.olds;
      before.newBefore += own.news;
      return fits;
    });
    return no(someFits ? "line" : "head");
  }
  const { runs } = packed;
  if (runs.length > MAX_SUB_HUNKS) return no("hunk");
  return { ok: true, hunks: runs.map((run, i) => (i === 0 ? at : hunkLine(run, i + 1, runs.length)) + run.lines.join("")) };
}

function diffPieces(change, budget) {
  const sections = [];
  let cur = null;
  for (const line of splitLines(change)) {
    if (line.startsWith("diff --git ")) {
      cur = { label: diffPath(line), head: [line], hunks: [] };
      sections.push(cur);
      continue;
    }
    if (!cur) {
      cur = { label: "the text before the first file", head: [], hunks: [] };
      sections.push(cur);
    }
    if (line.startsWith("@@")) cur.hunks.push([line]);
    else if (cur.hunks.length) cur.hunks[cur.hunks.length - 1].push(line);
    else cur.head.push(line);
  }
  const pieces = [];
  for (const s of sections) {
    const head = s.head.join("");
    let hunks = s.hunks.map((h) => h.join(""));
    const whole = head + hunks.join("");
    if (packetCost(whole) <= budget) {
      pieces.push(whole);
      continue;
    }
    if (!hunks.length) {
      return { ok: false, pieces: [], reason: `the change to ${s.label} has no hunk to cut at and is larger than one lab can take` };
    }
    const room = budget - packetCost(head);
    const fitting = [];
    const plain = hunks.every((h) => packetCost(h) <= room) || readsPlainly(s.hunks);
    for (let i = 0; i < hunks.length; i++) {
      if (packetCost(hunks[i]) <= room) {
        fitting.push(hunks[i]);
        continue;
      }
      const cut = plain ? cutHunk(s.hunks[i], room) : { ok: false, why: "hunk" };
      if (!cut.ok) {
        const reason =
          cut.why === "head"
            ? `the header lines of ${s.label} leave no room in one packet for a cut hunk`
            : `${cut.why === "line" ? "one line" : "one change hunk"} in ${s.label} is larger than one lab can take`;
        return { ok: false, pieces: [], reason };
      }
      for (const h of cut.hunks) fitting.push(h);
    }
    hunks = fitting;
    let piece = null;
    for (const h of hunks) {
      if (piece !== null && packetCost(piece) + packetCost(h) <= budget) {
        piece += h;
      } else {
        if (piece !== null) pieces.push(piece);
        piece = head + h;
      }
    }
    pieces.push(piece);
  }
  return { ok: true, pieces, reason: null };
}

function textPieces(change, budget) {
  const paras = [];
  let cur = [];
  let lineNo = 0;
  let curStart = 1;
  let hasText = false;
  let sawBlank = false;
  for (const line of splitLines(change)) {
    lineNo++;
    const blank = isBlank(line);
    if (!blank && hasText && sawBlank) {
      paras.push({ text: cur.join(""), start: curStart });
      cur = [];
      curStart = lineNo;
      hasText = false;
      sawBlank = false;
    }
    if (!blank) hasText = true;
    else if (hasText) sawBlank = true;
    cur.push(line);
  }
  if (cur.length) paras.push({ text: cur.join(""), start: curStart });
  for (const p of paras) {
    if (packetCost(p.text) > budget) {
      return { ok: false, pieces: [], reason: `one paragraph of the change (from line ${p.start}) is larger than one lab can take` };
    }
  }
  return { ok: true, pieces: paras.map((p) => p.text), reason: null };
}

function splitReviewPacket({ header, change, kind = "diff" } = {}) {
  const no = (reason) => ({ ok: false, packets: [], reason });
  if (typeof header !== "string") return no("the review header is not text");
  if (typeof change !== "string") return no("the change is not text");
  if (!CHANGE_KINDS.includes(kind)) return no(`the change kind must be one of ${CHANGE_KINDS.join(", ")}`);
  if (change.trim() === "") return no("the change is empty, so there is nothing to review");
  for (const [what, s] of [["review header", header], ["change", change]]) {
    if (s.includes("\0")) return no(`the ${what} holds a NUL character, which no lab command line can carry`);
    if (LONE_SURROGATE.test(s)) return no(`the ${what} holds a broken character that cannot be written as UTF-8 unchanged`);
  }
  const budget = packetBodyBudget(header);
  if (budget <= 0) return no("the review header alone is larger than one lab can take");
  const cut = kind === "diff" ? diffPieces(change, budget) : textPieces(change, budget);
  if (!cut.ok) return no(cut.reason);
  const bodies = [];
  let body = null;
  for (const piece of cut.pieces) {
    if (body !== null && packetCost(body) + packetCost(piece) <= budget) {
      body += piece;
    } else {
      if (body !== null) bodies.push(body);
      body = piece;
    }
  }
  if (body !== null) bodies.push(body);
  const n = bodies.length;
  if (n < 1) return no("the change gave no packet");
  if (n > MAX_PACKETS) return no(`the change needs more than ${MAX_PACKETS} packets`);
  const packets = bodies.map((b, i) => packetPrefix(header, i + 1, n) + b);
  const over = packets.findIndex((p) => packetCost(p) > PACKET_COST_MAX);
  if (over !== -1) return no(`packet ${over + 1} of ${n} would be larger than one lab can take`);
  return { ok: true, packets, reason: null };
}

function packetsDigest(digests) {
  if (!Array.isArray(digests) || digests.length === 0 || !digests.every((d) => typeof d === "string" && HEX64.test(d))) return null;
  return sha256(`${PACKET_SET_KIND}\n${digests.length}\n${digests.join("\n")}`);
}

function writePacketSet(outDir, { header, change, kind = "diff" } = {}) {
  const split = splitReviewPacket({ header, change, kind });
  if (!split.ok) return { ok: false, reason: split.reason };
  try {
    const dir = path.resolve(String(outDir));
    if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) return { ok: false, reason: `the output folder is not empty: ${dir}` };
    fs.mkdirSync(dir, { recursive: true });
    const writeOnce = (name, text) => {
      const bytes = Buffer.from(text, "utf8");
      fs.writeFileSync(path.join(dir, name), bytes, { flag: "wx", mode: 0o444 });
      return sha256(bytes);
    };
    writeOnce("header.txt", header);
    const changeSha = writeOnce("change.txt", change);
    const width = Math.max(2, String(split.packets.length).length);
    const packets = split.packets.map((text, i) => {
      const file = `packet-${String(i + 1).padStart(width, "0")}.txt`;
      return { index: i + 1, file, sha256: writeOnce(file, text) };
    });
    const manifest = {
      kind: PACKET_SET_KIND,
      change_kind: kind,
      header_file: "header.txt",
      change_file: "change.txt",
      change_sha256: changeSha,
      packets,
      packets_digest: packetsDigest(packets.map((p) => p.sha256)),
    };
    const packetsFile = path.join(dir, "packets.json");
    fs.writeFileSync(packetsFile, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o444 });
    return { ok: true, dir, packetsFile, manifest };
  } catch (e) {
    return { ok: false, reason: `the packet set could not be written (${(e && e.message) || "error"})` };
  }
}

function readUtf8(file) {
  const bytes = fs.readFileSync(file);
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

function main(argv) {
  const usage = "usage: node scripts/dispatch/review-packets.js split --header <file> --change <file> [--kind diff|text] --out <dir>";
  const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
  if (argv[0] !== "split") {
    process.stderr.write(usage + "\n");
    return 2;
  }
  const opt = {};
  for (let i = 1; i < argv.length; i++) {
    const k = argv[i];
    if (!["--header", "--change", "--kind", "--out"].includes(k) || i + 1 >= argv.length) {
      process.stderr.write(usage + "\n");
      return 2;
    }
    opt[k.slice(2)] = argv[++i];
  }
  if (!opt.header || !opt.change || !opt.out) {
    process.stderr.write(usage + "\n");
    return 2;
  }
  const texts = {};
  for (const k of ["header", "change"]) {
    try {
      texts[k] = readUtf8(opt[k]);
    } catch (e) {
      const bad = e && (e.code === "ERR_ENCODING_INVALID_ENCODED_DATA" || e.code === "ERR_ENCODING_INVALID_DATA");
      say({ ok: false, reason: bad ? `the ${k} file is not valid UTF-8 text` : `the ${k} file could not be read (${(e && e.message) || "error"})` });
      return bad ? 1 : 2;
    }
  }
  const out = writePacketSet(opt.out, { header: texts.header, change: texts.change, kind: opt.kind || "diff" });
  if (!out.ok) {
    say({ ok: false, reason: out.reason });
    return 1;
  }
  say({ ok: true, packets_file: out.packetsFile, packet_count: out.manifest.packets.length, packets_digest: out.manifest.packets_digest });
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = {
  PACKET_COST_MAX,
  CHANGE_KINDS,
  PACKET_SET_KIND,
  packetCost,
  packetBodyBudget,
  partLine,
  splitReviewPacket,
  packetsDigest,
  writePacketSet,
  readUtf8,
  main,
};
