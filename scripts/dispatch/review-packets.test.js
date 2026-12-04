#!/usr/bin/env node
"use strict";
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const rp = require("./review-packets");

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (e) {
    failures.push(`${name}: ${e.message}`);
  }
}

const MAX = rp.PACKET_COST_MAX;
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const trueCost = (s) => s.length + (s.match(/["\\]/g) || []).length;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "review-packets-"));
const HEADER = "Review this change for security problems. Return one final JSON block.";
const file = (name, hunks, extraHead = "") =>
  `diff --git a/${name} b/${name}\nindex 1111111..2222222 100644\n${extraHead}--- a/${name}\n+++ b/${name}\n` +
  hunks.map((h, i) => `@@ -${i * 10 + 1},1 +${i * 10 + 1},1 @@ ctx\n${h}`).join("");
const added = (n, ch = "x") => `+${ch.repeat(n)}\n`;
const oneHunkFile = (name, body, at) => `diff --git a/${name} b/${name}\nindex 1111111..2222222 100644\n--- a/${name}\n+++ b/${name}\n${at}${body.join("")}`;
const bodyOf = (packet) => packet.slice(packet.indexOf("\n\n", packet.indexOf("Part ")) + 2);

const linesOf = (s) => s.match(/[^\n]*\n|[^\n]+$/g) || [];

const tempRepo = (root) => {
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  const noConfig = path.join(root, "empty.gitconfig");
  fs.writeFileSync(noConfig, "");
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const env = { ...inherited, GIT_CONFIG_GLOBAL: noConfig, GIT_CONFIG_SYSTEM: noConfig, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", ...args], { cwd: repo, env, encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  git("init", "-q");
  return { repo, git };
};

const ADDED_LINE = /^@@ -\d+,\d+ \+\d+,\d+ @@ \[cut ([2-9]|[1-9]\d+) of \d+ of one hunk(; a change block runs on from the cut before)?\]\r?\n$/;

const givenBack = (packets) => {
  const out = [];
  let head = null;
  for (const p of packets) {
    for (const sec of sectionsOf(bodyOf(p))) {
      if (sec.head !== head) out.push(sec.head);
      head = sec.head;
      for (const h of sec.hunks) {
        if (!ADDED_LINE.test(h.at)) out.push(h.at);
        for (const line of h.body) out.push(line);
      }
    }
  }
  return out.join("");
};

const split = (input) => {
  const s = rp.splitReviewPacket(input);
  if (s.ok && (input.kind || "diff") === "diff") {
    assert.ok(Buffer.from(givenBack(s.packets)).equals(Buffer.from(input.change)), "without the added lines, the packets are the change byte for byte");
  }
  return s;
};

test("a packet's cost counts every double quote and backslash twice", () => {
  assert.equal(rp.packetCost("abc"), 3, "control: plain text costs its length");
  assert.equal(rp.packetCost('a"b\\c'), 7);
  assert.equal(rp.packetCost('""""'), 8);
  assert.equal(rp.packetCost("\u00e9\u{1F600}"), 3, "the length is counted in UTF-16 code units, as the Windows limit is");
  assert.equal(MAX, 31000);
});

test("no packet is over the bound when quotes and backslashes are counted twice", () => {
  const heavy = (n) => `+${'"\\'.repeat(n / 4)}${"y".repeat(n / 2)}\n`;
  const change = [1, 2, 3, 4, 5, 6].map((i) => file(`src/q${i}.js`, [heavy(9000)])).join("");
  const s = split({ header: HEADER, change, kind: "diff" });
  assert.equal(s.ok, true, s.reason);
  assert.ok(s.packets.length > 1, "control: the change does not fit in one packet");
  for (const [i, p] of s.packets.entries()) {
    assert.ok(trueCost(p) <= MAX, `packet ${i + 1} costs ${trueCost(p)}, over ${MAX}`);
    assert.equal(rp.packetCost(p), trueCost(p));
  }
});

test("a single line too large for one packet is refused and names its file; a hunk that fits is not", () => {
  const ok = split({ header: HEADER, change: file("src/big.js", [added(20000)]) + file("src/b.js", [added(10)]) });
  assert.equal(ok.ok, true, `control: ${ok.reason}`);
  const oversize = oneHunkFile("src/big.js", [added(10), added(40000), added(10)], "@@ -0,0 +1,3 @@\n");
  const big = split({ header: HEADER, change: file("src/a.js", [added(10)]) + oversize });
  assert.equal(big.ok, false);
  assert.deepEqual(big.packets, []);
  assert.equal(big.reason, "one line in src/big.js is larger than one lab can take");
  const out = tmp();
  const w = rp.writePacketSet(path.join(out, "set"), { header: HEADER, change: oversize });
  assert.equal(w.ok, false);
  assert.equal(w.reason, "one line in src/big.js is larger than one lab can take");
  assert.equal(fs.existsSync(path.join(out, "set")), false, "nothing is written when the split refuses");
  const noHunk = split({ header: HEADER, change: `diff --git a/bin.dat b/bin.dat\n${"Binary ".repeat(6000)}\n` });
  assert.match(noHunk.reason, /the change to bin\.dat has no hunk to cut at/);
});

test("a diff is cut only at file lines when every file fits, and the cut loses nothing", () => {
  const change = ["src/a.js", "src/b.js", "src/c.js"].map((n) => file(n, [added(6000), added(6000)])).join("");
  const s = split({ header: HEADER, change });
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.packets.length, 2);
  for (const p of s.packets) assert.ok(bodyOf(p).startsWith("diff --git "), "every packet starts at a file line");
  assert.equal(s.packets.map(bodyOf).join(""), change, "the packets' pieces put back together are the change");
});

test("a file too large for one packet is cut at its hunk lines; each piece repeats the file's header lines; no hunk is cut", () => {
  const hunks = [added(14000, "a"), added(14000, "b"), added(14000, "c")];
  const big = file("src/big.js", hunks);
  const head = big.slice(0, big.indexOf("@@"));
  const change = big + file("src/small.js", [added(50, "s")]);
  const s = split({ header: HEADER, change });
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.packets.length, 2);
  const fullHunks = hunks.map((h, i) => `@@ -${i * 10 + 1},1 +${i * 10 + 1},1 @@ ctx\n${h}`);
  for (const h of fullHunks) {
    assert.equal(s.packets.filter((p) => p.includes(h)).length, 1, "each hunk is whole in exactly one packet");
  }
  for (const p of s.packets) {
    assert.ok(bodyOf(p).startsWith(head), "each piece starts with the file's header lines");
    assert.ok(trueCost(p) <= MAX);
  }
  assert.ok(s.packets[1].includes("diff --git a/src/small.js"), "the next file follows in the same packet");
});

test("a change that already fit is split exactly as before", () => {
  const cases = [
    ["cut only at file lines", ["src/a.js", "src/b.js", "src/c.js"].map((n) => file(n, [added(6000), added(6000)])).join(""),
      "942f079165e2a3aaabc617b265a48ed8fcef7238fd5eb2ec081be49413e98c8d"],
    ["a file cut at its hunk lines", file("src/big.js", [added(14000, "a"), added(14000, "b"), added(14000, "c")]) + file("src/small.js", [added(50, "s")]),
      "19ef9a9269fb49ee4fc21cce896974ca0dfb21fdf33acabcf56f37f8965819d7"],
    ["CRLF line endings", ["src/a.js", "src/b.js"].map((n) => file(n, [added(9000), added(9000), added(9000)])).join("").replace(/\n/g, "\r\n"),
      "c0ecebde959889c6fd3d2bb0f144ddc0bd3eca692a00e3d27d9ca6594c7ff939"],
  ];
  for (const [what, change, digest] of cases) {
    const s = split({ header: HEADER, change });
    assert.equal(s.ok, true, s.reason);
    assert.equal(rp.packetsDigest(s.packets.map(sha)), digest, what);
  }
});

const HUNK = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@( \[cut (\d+) of (\d+) of one hunk(; a change block runs on from the cut before)?\])?([\s\S]*?)(\r?\n)?$/;

function sectionsOf(text) {
  const out = [];
  let cur = null;
  for (const line of linesOf(text)) {
    if (line.startsWith("diff --git ")) out.push((cur = { head: line, hunks: [] }));
    else if (line.startsWith("@@")) cur.hunks.push({ at: line, body: [] });
    else if (cur.hunks.length) cur.hunks[cur.hunks.length - 1].body.push(line);
    else cur.head += line;
  }
  return out;
}

function byFile(packets) {
  const files = new Map();
  for (const p of packets) {
    for (const sec of sectionsOf(bodyOf(p))) {
      const name = sec.head.slice(0, sec.head.indexOf("\n"));
      if (!files.has(name)) files.set(name, { head: sec.head, hunks: [] });
      assert.equal(sec.head, files.get(name).head, "each piece starts with that file's header lines");
      assert.ok(sec.hunks.length > 0, "a piece holds at least one hunk");
      files.get(name).hunks.push(...sec.hunks);
    }
  }
  return files;
}

function numbersOf(h, first) {
  const [a, b, c, d] = HUNK.exec(h.at).slice(1, 5).map(Number);
  if (!first) return [a, b, c, d];
  return [a, h.body.filter((l) => l[0] === " " || l[0] === "-" || /^\r?\n$/.test(l)).length, c, h.body.filter((l) => l[0] === " " || l[0] === "+" || /^\r?\n$/.test(l)).length];
}

function mixedHunk(n) {
  const body = [];
  for (let i = 0; i < n; i++) body.push(` keep ${i} ${"k".repeat(40)}\n`, `-old ${i} ${"o".repeat(40)}\n`, `+new ${i} ${"n".repeat(40)}\n`);
  return body;
}

test("a hunk too large for one packet is cut into pieces: the first keeps the original hunk line, each later one gets a marked line with its own numbers", () => {
  const body = mixedHunk(700);
  const original = "@@ -11,1400 +21,1400 @@ function foo(a) { // @@ here\n";
  const change = oneHunkFile("src/big.js", body, original);
  const s = split({ header: HEADER, change });
  assert.equal(s.ok, true, s.reason);
  assert.ok(s.packets.length > 1);
  for (const p of s.packets) assert.ok(trueCost(p) <= MAX);
  const hunks = byFile(s.packets).values().next().value.hunks;
  assert.ok(hunks.length > 1);
  let oldAt = 11;
  let newAt = 21;
  assert.equal(hunks[0].at, original, "the first piece keeps the original hunk line");
  hunks.forEach((h, i) => {
    const olds = h.body.filter((l) => l[0] === " " || l[0] === "-").length;
    const news = h.body.filter((l) => l[0] === " " || l[0] === "+").length;
    if (i > 0) {
      const m = HUNK.exec(h.at);
      assert.ok(m && ADDED_LINE.test(h.at), h.at);
      assert.deepStrictEqual([Number(m[6]), Number(m[7])], [i + 1, hunks.length]);
      assert.deepStrictEqual([m[1], m[2], m[3], m[4]].map(Number), [oldAt, olds, newAt, news], h.at);
    }
    oldAt += olds;
    newAt += news;
  });
});

test("cutting a hunk loses no line and repeats none; every piece starts with its file's header lines", () => {
  const one = mixedHunk(500);
  const two = mixedHunk(450).map((l) => l.replace(/\n$/, "\r\n"));
  const small = [" c\n", "+d\n"];
  const change = oneHunkFile("src/one.js", one, "@@ -1,1000 +1,1000 @@\n") + oneHunkFile("src/two.js", two, "@@ -5,900 +5,900 @@ x\r\n") +
    `@@ -2000,1 +2000,2 @@\n${small.join("")}`;
  const s = split({ header: HEADER, change });
  assert.equal(s.ok, true, s.reason);
  const want = sectionsOf(change);
  const got = [...byFile(s.packets).values()];
  assert.equal(got.length, want.length);
  want.forEach((w, i) => {
    assert.equal(got[i].head, w.head);
    assert.equal(got[i].hunks.flatMap((h) => h.body).join(""), w.hunks.flatMap((h) => h.body).join(""));
  });
  assert.equal(got[1].hunks[got[1].hunks.length - 1].at, "@@ -2000,1 +2000,2 @@\n", "a hunk that fits keeps its own hunk line");
  assert.ok(got[1].hunks[0].at.endsWith(" x\r\n"), "the hunk line keeps its own line ending");
});

test("git agrees: each piece's lines sit at its starts in the real files (the first piece's counts taken from its own lines), and the joined pieces apply to give the head bytes", () => {
  const root = tmp();
  try {
    const { repo, git } = tempRepo(root);
    const line = (tag, i) => `${tag} ${i} ${"z".repeat(40)}${i % 7 === 0 ? "\r\n" : "\n"}`;
    const many = (n, tag) => Array.from({ length: n }, (_, i) => line(tag, i));
    const baseMixed = many(900, "base");
    const headMixed = baseMixed.flatMap((l, i) => (i % 3 === 0 ? [line("changed", i)] : i % 50 === 1 ? [l, line("extra", i)] : i % 50 === 2 ? [] : [l]));
    headMixed.push("last line with no newline");
    const insBase = many(20, "ins");
    const insHead = [...insBase.slice(0, 10), ...many(900, "inserted"), ...insBase.slice(10)];
    const delBase = [...insBase.slice(0, 10), ...many(900, "doomed"), ...insBase.slice(10)];
    const files = {
      "mixed.txt": [baseMixed, headMixed],
      "inserted.txt": [insBase, insHead],
      "deleted-run.txt": [delBase, insBase],
      "gone.txt": [many(900, "gone"), null],
      "added.txt": [null, [...many(900, "added"), "tail with no newline"]],
    };
    const put = (name, lines) => (lines === null ? fs.rmSync(path.join(repo, name), { force: true }) : fs.writeFileSync(path.join(repo, name), lines.join("")));
    for (const context of ["-U3", "-U0"]) {
      for (const [name, [base, head]] of Object.entries(files)) {
        if (context === "-U0" && name === "mixed.txt") continue;
        git("rm", "-q", "-f", "--ignore-unmatch", "--", name);
        put(name, base);
        if (base !== null) git("add", "--", name);
        put(name, head);
        if (base === null) git("add", "-N", "--", name);
        const change = git("diff", "--no-color", "--no-ext-diff", context, "--", name);
        assert.equal(sectionsOf(change)[0].hunks.length, 1, `control: ${name} ${context} is one hunk`);
        assert.ok(trueCost(change) > MAX, "control: larger than a packet");
        const s = split({ header: HEADER, change });
        assert.equal(s.ok, true, s.reason);
        const got = byFile(s.packets).values().next().value;
        assert.ok(got.hunks.length > 1);
        const text = (lines) => linesOf((lines || []).join(""));
        const bare = (body, keep) => body.map((l, i) => (keep.includes(l[0]) ? (body[i + 1] && body[i + 1][0] === "\\" ? l.slice(1, -1) : l.slice(1)) : null)).filter((l) => l !== null);
        const joined = [];
        let first = null;
        let next = null;
        let olds = 0;
        let news = 0;
        for (const h of got.hunks) {
          const [a, b, c, d] = numbersOf(h, h === got.hunks[0]);
          const oldFrom = b === 0 ? a : a - 1;
          const newFrom = d === 0 ? c : c - 1;
          assert.deepStrictEqual(bare(h.body, " -"), text(base).slice(oldFrom, oldFrom + b), `${name} ${context} old ${h.at}`);
          assert.deepStrictEqual(bare(h.body, " +"), text(head).slice(newFrom, newFrom + d), `${name} ${context} new ${h.at}`);
          if (next) assert.deepStrictEqual([oldFrom, newFrom], next, "each sub-hunk starts where the one before it ended");
          else first = [oldFrom, newFrom];
          next = [oldFrom + b, newFrom + d];
          olds += b;
          news += d;
          joined.push(...h.body);
        }
        const at = (from, n) => `${n === 0 ? from : from + 1},${n}`;
        const patch = path.join(root, "joined.diff");
        fs.writeFileSync(patch, `${got.head}@@ -${at(first[0], olds)} +${at(first[1], news)} @@\n${joined.join("")}`);
        if (base === null) {
          git("rm", "-q", "-f", "--cached", "--", name);
          put(name, null);
        } else put(name, base);
        const zero = context === "-U0" ? ["--unidiff-zero"] : [];
        git("apply", "--check", ...zero, patch);
        git("apply", ...zero, patch);
        if (head === null) assert.equal(fs.existsSync(path.join(repo, name)), false);
        else assert.ok(fs.readFileSync(path.join(repo, name)).equals(Buffer.from(head.join(""))), `${name} ${context} gives the head bytes`);
        put(name, null);
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a 'No newline at end of file' line stays with the line before it, wherever the cut falls", () => {
  const marker = "\\ No newline at end of file\n";
  const budget = rp.packetBodyBudget(HEADER);
  let atACut = 0;
  for (let pad = budget - 260; pad < budget - 110; pad++) {
    const body = [` ${"c".repeat(pad)}\n`, "-the old last line without a newline\n", marker, added(300), added(300)];
    const s = split({ header: HEADER, change: oneHunkFile("a.txt", body, "@@ -1,2 +1,3 @@\n") });
    assert.equal(s.ok, true, s.reason);
    const hunks = byFile(s.packets).values().next().value.hunks;
    assert.equal(hunks.flatMap((h) => h.body).join(""), body.join(""));
    for (const h of hunks) assert.notEqual(h.body[0], marker, `padding ${pad}`);
    if (hunks.some((h, i) => i > 0 && h.body[0].startsWith("-the old"))) atACut++;
  }
  assert.ok(atACut > 0, "control: the pair fell exactly at a cut at least once");
});

test("cutting a hunk is deterministic", () => {
  const change = oneHunkFile("src/big.js", mixedHunk(900), "@@ -1,1800 +1,1800 @@\n");
  const one = split({ header: HEADER, change });
  assert.equal(one.ok, true, one.reason);
  assert.deepStrictEqual(split({ header: HEADER, change }), one);
});

const isChange = (line) => line !== undefined && (line[0] === "-" || line[0] === "+");
const lastLine = (h) => h.body.filter((l) => l[0] !== "\\").pop();
const startsInsideABlock = (hunks, i) => i > 0 && isChange(lastLine(hunks[i - 1])) && isChange(hunks[i].body[0]);
const runsOn = (h) => HUNK.exec(h.at)[8] !== undefined;
const numbered = (n, mark, tag) => Array.from({ length: n }, (_, i) => `${mark}${tag} ${i} ${"v".repeat(40)}\n`);
const countsLine = (body) => {
  const olds = body.filter((l) => l[0] === " " || l[0] === "-").length;
  const news = body.filter((l) => l[0] === " " || l[0] === "+").length;
  return `@@ -${olds ? 1 : 0},${olds} +${news ? 1 : 0},${news} @@\n`;
};
const cutOf = (body) => {
  const s = split({ header: HEADER, change: oneHunkFile("src/big.js", body, countsLine(body)) });
  assert.equal(s.ok, true, s.reason);
  for (const p of s.packets) assert.ok(trueCost(p) <= MAX);
  const hunks = byFile(s.packets).values().next().value.hunks;
  assert.ok(hunks.length > 1, "control: the hunk is cut");
  assert.equal(hunks.flatMap((h) => h.body).join(""), body.join(""), "no line is lost, repeated or moved");
  return { packets: s.packets, hunks };
};

test("blocks of changed lines that each fit are never cut inside; their removed and added lines share a packet", () => {
  const blocks = [];
  const body = [];
  for (let b = 0; b < 25; b++) {
    const block = [...numbered(20 + (b % 7) * 5, "-", `old ${b}`), ...numbered(15 + (b % 5) * 9, "+", `new ${b}`)];
    if (b % 6 === 0) block.splice(1, 0, "\\ No newline at end of file\n");
    blocks.push(block.join(""));
    body.push(` before ${b}\n`, ...block);
  }
  const { packets, hunks } = cutOf(body);
  hunks.forEach((h, i) => {
    assert.equal(startsInsideABlock(hunks, i), false, `sub-hunk ${i + 1} starts inside a block`);
    assert.equal(runsOn(h), false, h.at);
  });
  for (const [b, block] of blocks.entries()) {
    assert.equal(packets.filter((p) => p.includes(block)).length, 1, `block ${b} is whole in one packet`);
  }
});

test("only a block larger than one sub-hunk is cut inside, and each piece that continues it says so", () => {
  const huge = [...numbered(500, "-", "removed check"), ...numbered(500, "+", "new check")];
  const after = [...numbered(30, "-", "later old"), ...numbered(30, "+", "later new")];
  const body = [" top\n", ...numbered(200, "+", "first"), " mid\n", ...huge, " mid two\n", ...after, " end\n"];
  const { hunks } = cutOf(body);
  let inside = 0;
  hunks.forEach((h, i) => {
    assert.equal(runsOn(h), startsInsideABlock(hunks, i), `sub-hunk ${i + 1}: ${h.at}`);
    if (runsOn(h)) {
      inside++;
      assert.ok(h.at.endsWith(`[cut ${i + 1} of ${hunks.length} of one hunk; a change block runs on from the cut before]\n`), h.at);
    }
  });
  assert.ok(inside > 0, "control: the large block is cut inside");
  assert.ok(hunks.some((h) => h.body[0] === huge[0] && !runsOn(h)), "the large block starts a sub-hunk of its own");
  assert.equal(hunks.filter((h) => h.body.join("").includes(after.join(""))).length, 1, "the later block is whole");
});

test("only the first piece carries the original hunk line and its function label", () => {
  const s = split({ header: HEADER, change: oneHunkFile("src/big.js", mixedHunk(700), "@@ -1,1400 +1,1400 @@ function first() {\r\n") });
  assert.equal(s.ok, true, s.reason);
  const hunks = byFile(s.packets).values().next().value.hunks;
  assert.ok(hunks.length > 1);
  assert.equal(hunks[0].at, "@@ -1,1400 +1,1400 @@ function first() {\r\n");
  for (const h of hunks.slice(1)) assert.ok(h.at.endsWith("]\r\n") && !h.at.includes("function first"), h.at);
});

const NOT_CUT = "one change hunk in src/big.js is larger than one lab can take";
const refusedAs = (change, reason, header = HEADER) => {
  const dir = path.join(tmp(), "set");
  const w = rp.writePacketSet(dir, { header, change });
  assert.deepStrictEqual([w.ok, w.reason], [false, reason]);
  assert.equal(fs.existsSync(dir), false, "nothing is written");
};

test("a hunk whose body does not match its hunk line's counts is not cut", () => {
  const body = numbered(900, "+", "line");
  const good = oneHunkFile("src/big.js", body, "@@ -0,0 +1,900 @@\n");
  assert.equal(split({ header: HEADER, change: good }).ok, true, "control");
  refusedAs(`${good}-- \n2.43.0\n`, NOT_CUT);
  refusedAs(`${good}--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n-a\n+b\n`, NOT_CUT);
  refusedAs(oneHunkFile("src/big.js", body, "@@ -0,0 +1,901 @@\n"), NOT_CUT);
});

test("a combined hunk line, or a start of 0 for lines that exist, is not cut", () => {
  const body = numbered(900, "+", "line");
  refusedAs(oneHunkFile("src/big.js", body, "@@@ -1,1 -1,1 +1,900 @@@\n"), NOT_CUT);
  refusedAs(oneHunkFile("src/big.js", body, "@@ -0,0 +0,900 @@\n"), NOT_CUT);
  refusedAs(oneHunkFile("src/big.js", numbered(900, "-", "line"), "@@ -0,900 +0,0 @@\n"), NOT_CUT);
});

test("a hunk line that leaves out a count of 1 is read as 1 and cut correctly", () => {
  const body = ["-gone\n", ...numbered(900, "+", "line")];
  const s = split({ header: HEADER, change: oneHunkFile("src/big.js", body, "@@ -5 +5,900 @@\n") });
  assert.equal(s.ok, true, s.reason);
  const hunks = byFile(s.packets).values().next().value.hunks;
  assert.ok(hunks.length > 1);
  assert.equal(hunks[0].at, "@@ -5 +5,900 @@\n");
  assert.deepStrictEqual(HUNK.exec(hunks[1].at).slice(1, 3).map(Number), [5, 0], "after the one old line, the line before is 5");
  assert.equal(hunks.flatMap((h) => h.body).join(""), body.join(""));
});

const headerLeaving = (room, head) => "h".repeat(rp.packetBodyBudget("h") + 1 - trueCost(head) - room);
const headOf = (change) => change.slice(0, change.indexOf("@@"));
const onePerPiece = (count) => {
  const change = oneHunkFile("src/big.js", Array(count).fill(added(100)), `@@ -0,0 +1,${count} @@\n`);
  return { change, header: headerLeaving(200, headOf(change)) };
};

test("a hunk that needs exactly 9999 pieces is cut, and one that needs 10000 is not", () => {
  const most = onePerPiece(9999);
  const s = split({ header: most.header, change: most.change });
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.packets.length, 9999);
  assert.ok(s.packets[9998].includes("[cut 9999 of 9999 of one hunk; a change block runs on from the cut before]"));
  const over = onePerPiece(10000);
  refusedAs(over.change, NOT_CUT, over.header);
});

test("header lines that leave no room for any line of a cut hunk are named as the reason", () => {
  const change = file("src/big.js", [], `similarity ${"s".repeat(30950)}\n`) + "@@ -0,0 +1,3 @@\n+a\n+b\n+c\n";
  refusedAs(change, "the header lines of src/big.js leave no room in one packet for a cut hunk");
});

test("the header lines are not blamed while one line fits beside them and the piece's hunk line", () => {
  const change = oneHunkFile("src/big.js", Array(30).fill("+a\n"), "@@ -0,0 +1,30 @@\n");
  const room = "@@ -0,0 +30,1 @@ [cut 30 of 30 of one hunk; a change block runs on from the cut before]\n".length + 3;
  const s = split({ header: headerLeaving(room, headOf(change)), change });
  assert.equal(s.ok, true, s.reason);
  assert.ok(s.packets.length > 1);
  for (const p of s.packets) assert.ok(trueCost(p) <= MAX);
  refusedAs(change, "the header lines of src/big.js leave no room in one packet for a cut hunk", headerLeaving("@@ -0,0 +1,30 @@\n".length + 2, headOf(change)));
});

const TWO_LINES = [` ${"c".repeat(28)}\n`, `+${"a".repeat(28)}\n`];
const NO_ROOM = "the header lines of src/big.js leave no room in one packet for a cut hunk";
const LINE_TOO_LARGE = "one line in src/big.js is larger than one lab can take";

test("a later line that fits no piece is named as the reason, not the header lines, when the first line fit", () => {
  const at = "@@ -1,1 +1,2 @@\n";
  assert.deepStrictEqual([at, ...TWO_LINES].map(trueCost), [16, 30, 30], "control");
  const change = oneHunkFile("src/big.js", TWO_LINES, at);
  refusedAs(change, LINE_TOO_LARGE, headerLeaving(60, headOf(change)));
});

test("the header lines are blamed when no line of the hunk fits beside them and its piece's hunk line", () => {
  const change = oneHunkFile("src/big.js", TWO_LINES, "@@ -1,1 +1,2 @@\n");
  refusedAs(change, NO_ROOM, headerLeaving(45, headOf(change)));
});

test("a first line that fits nowhere is named as the reason when a later line does fit", () => {
  const change = oneHunkFile("src/big.js", [` ${"c".repeat(300)}\n`, "+a\n"], "@@ -1,1 +1,2 @@\n");
  refusedAs(change, LINE_TOO_LARGE, headerLeaving(100, headOf(change)));
});

test("when every line fits a piece of its own the hunk is cut, and git applies the joined pieces", () => {
  const root = tmp();
  try {
    const { repo, git } = tempRepo(root);
    const target = path.join(repo, "two.txt");
    const [kept, extra] = TWO_LINES.map((l) => l.slice(1));
    fs.writeFileSync(target, kept);
    git("add", "--", "two.txt");
    fs.writeFileSync(target, kept + extra);
    const change = git("diff", "--no-color", "--no-ext-diff", "--", "two.txt");
    const room = "@@ -1,0 +2,1 @@ [cut 2 of 2 of one hunk]\n".length + 30;
    const s = split({ header: headerLeaving(room, headOf(change)), change });
    assert.equal(s.ok, true, s.reason);
    const got = byFile(s.packets).values().next().value;
    assert.equal(got.hunks.length, 2);
    const patch = path.join(root, "joined.diff");
    fs.writeFileSync(patch, `${got.head}${got.hunks[0].at}${got.hunks.flatMap((h) => h.body).join("")}`);
    fs.writeFileSync(target, kept);
    git("apply", patch);
    assert.equal(fs.readFileSync(target, "utf8"), kept + extra);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a block that fits beside the later piece's own hunk line is not cut", () => {
  const filler = ` ${"c".repeat(2000)}\n`;
  const budget = rp.packetBodyBudget(HEADER);
  const headCost = trueCost(headOf(oneHunkFile("src/big.js", [], "@@")));
  const at = "@@ -1,301 +1,1 @@\n";
  const space = budget - headCost - "@@ -2,300 +1,0 @@ [cut 2 of 2 of one hunk]\n".length;
  const each = Math.floor(space / 300);
  const block = Array.from({ length: 300 }, (_, i) => `-${"r".repeat((i === 0 ? space - each * 299 : each) - 2)}\n`);
  assert.equal(trueCost(block.join("")), space, "control");
  const s = split({ header: HEADER, change: oneHunkFile("src/big.js", [filler, ...block], at) });
  assert.equal(s.ok, true, s.reason);
  const hunks = byFile(s.packets).values().next().value.hunks;
  assert.equal(hunks.length, 2, "the block is whole in the second piece");
  assert.equal(hunks[1].at, "@@ -2,300 +1,0 @@ [cut 2 of 2 of one hunk]\n");
});

test("the original hunk line is priced at its real cost", () => {
  const at = `@@ -0,0 +1,900 @@ ${'"'.repeat(5000)}\n`;
  const s = split({ header: HEADER, change: oneHunkFile("src/big.js", numbered(900, "+", "line"), at) });
  assert.equal(s.ok, true, s.reason);
  for (const p of s.packets) assert.ok(trueCost(p) <= MAX);
  assert.equal(byFile(s.packets).values().next().value.hunks[0].at, at);
});

test("a start or count too large to be exact leaves the file uncut", () => {
  const body = numbered(900, "+", "line");
  for (const at of ["@@ -9007199254740993,0 +1,900 @@\n", "@@ -0,0 +9007199254740993,900 @@\n", "@@ -0,0 +9007199254740900,900 @@\n"]) {
    refusedAs(oneHunkFile("src/big.js", body, at), NOT_CUT);
  }
});

test("a cut hunk full of double quotes and backslashes keeps every packet within the bound", () => {
  const body = Array.from({ length: 600 }, (_, i) => `${i % 2 ? "+" : "-"}${'"\\'.repeat(60 + (i % 11))}\n`);
  const { packets } = cutOf(body);
  for (const p of packets) {
    assert.ok(rp.packetCost(p) <= MAX);
    assert.ok(trueCost(p) <= MAX);
  }
});

test("the test's git takes no GIT_* setting from whoever runs it", () => {
  const root = tmp();
  const set = { GIT_DIR: path.join(root, "elsewhere"), GIT_WORK_TREE: path.join(root, "nowhere"), GIT_CONFIG_COUNT: "1", GIT_CONFIG_PARAMETERS: "broken" };
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  try {
    Object.assign(process.env, set);
    const { git } = tempRepo(root);
    assert.equal(git("rev-parse", "--git-dir").trim(), ".git");
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an added line that git wrote to look like a hunk line is never rewritten", () => {
  const root = tmp();
  try {
    const { repo, git } = tempRepo(root);
    const base = Array.from({ length: 900 }, (_, i) => `kept ${i} ${"z".repeat(40)}\n`);
    const target = path.join(repo, "big.js");
    fs.writeFileSync(target, base.join(""));
    git("add", "--", "big.js");
    fs.writeFileSync(target, ["@ -1,900 +1,900 @@ x\n", ...base].join(""));
    const change = git("diff", "--no-color", "--no-ext-diff", "-U1000", "--output-indicator-new=@", "--", "big.js");
    assert.ok(change.includes("\n@@ -1,900 +1,900 @@ x\n"), "control: the added line reads as a hunk line");
    assert.ok(trueCost(change) > MAX, "control: larger than a packet");
    const s = split({ header: HEADER, change });
    assert.deepStrictEqual([s.ok, s.reason, s.packets], [false, "one change hunk in big.js is larger than one lab can take", []]);
    refusedAs(change, "one change hunk in big.js is larger than one lab can take");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("nothing in a file is cut when any of its hunks does not read plainly", () => {
  const big = numbered(900, "+", "line");
  const first = oneHunkFile("src/big.js", big, "@@ -0,0 +1,900 @@\n");
  const second = "@@ -10,1 +910,2 @@\n c\n+d\n";
  assert.equal(split({ header: HEADER, change: first + second }).ok, true, "control");
  refusedAs(`${first}${second}+one past the counts\n`, NOT_CUT);
  refusedAs(`${first}@@ -10,1 +910,2 @@\n c\n@d\n+d\n`, NOT_CUT);
  refusedAs(`${first}@@@ -10,1 -10,1 +910,1 @@@\n  c\n`, NOT_CUT);
  refusedAs(`${first}@@ -10,1 +900,2 @@\n c\n+d\n`, NOT_CUT);
  const removed = oneHunkFile("src/big.js", numbered(900, "-", "line"), "@@ -1,900 +0,0 @@\n");
  assert.equal(split({ header: HEADER, change: `${removed}@@ -901 +1 @@\n c\n` }).ok, true, "control");
  refusedAs(`${removed}@@ -900 +1 @@\n c\n`, NOT_CUT);
});

test("a bare CRLF line in a cut hunk is counted as context, and git agrees", () => {
  const root = tmp();
  try {
    const { repo, git } = tempRepo(root);
    const base = Array.from({ length: 900 }, (_, i) => (i % 4 === 1 ? "\r\n" : `kept ${i} ${"z".repeat(40)}\r\n`));
    const head = base.flatMap((l, i) => (i % 4 === 3 ? [`changed ${i} ${"y".repeat(40)}\r\n`] : [l]));
    const target = path.join(repo, "crlf.txt");
    fs.writeFileSync(target, base.join(""));
    git("add", "--", "crlf.txt");
    fs.writeFileSync(target, head.join(""));
    const spaced = git("diff", "--no-color", "--no-ext-diff", "--", "crlf.txt");
    const change = spaced.replace(/^ \r\n/gm, "\r\n");
    assert.notEqual(change, spaced, "control: the change has bare lines");
    assert.equal(sectionsOf(change)[0].hunks.length, 1, "control: one hunk");
    const s = split({ header: HEADER, change });
    assert.equal(s.ok, true, s.reason);
    const got = byFile(s.packets).values().next().value;
    assert.ok(got.hunks.length > 1);
    assert.equal(got.hunks.flatMap((h) => h.body).join(""), sectionsOf(change)[0].hunks[0].body.join(""));
    let oldAt = 0;
    let newAt = 0;
    const joined = [];
    for (const h of got.hunks) {
      const [a, b, c, d] = numbersOf(h, h === got.hunks[0]);
      const side = (mark) => h.body.map((l) => (l === "\r\n" ? l : l[0] === " " || l[0] === mark ? l.slice(1) : null)).filter((l) => l !== null);
      assert.deepStrictEqual([a - 1, c - 1], [oldAt, newAt], h.at);
      assert.deepStrictEqual(side("-"), base.slice(oldAt, oldAt + b), h.at);
      assert.deepStrictEqual(side("+"), head.slice(newAt, newAt + d), h.at);
      oldAt += b;
      newAt += d;
      joined.push(...h.body);
    }
    const patch = path.join(root, "joined.diff");
    fs.writeFileSync(patch, `${got.head}@@ -1,${oldAt} +1,${newAt} @@\n${joined.join("").replace(/^\r\n/gm, " \r\n")}`);
    fs.writeFileSync(target, base.join(""));
    git("apply", patch);
    assert.ok(fs.readFileSync(target).equals(Buffer.from(head.join(""))), "gives the head bytes");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("across files, the pieces in packet order are the change, with no piece out of place", () => {
  const change = ["a", "b", "c"].map((n) => oneHunkFile(`src/${n}.js`, mixedHunk(500).map((l) => l.replace(" keep", ` keep ${n}`)), "@@ -1,1000 +1,1000 @@\n") +
    "@@ -2000,1 +2000,2 @@\n c\n+d\n").join("");
  const s = split({ header: HEADER, change });
  assert.equal(s.ok, true, s.reason);
  assert.ok(s.packets.length > 3);
  let last = null;
  let got = "";
  for (const sec of s.packets.flatMap((p) => sectionsOf(bodyOf(p)))) {
    if (sec.head !== last) got += sec.head;
    last = sec.head;
    got += sec.hunks.flatMap((h) => h.body).join("");
  }
  assert.equal(got, linesOf(change).filter((l) => !l.startsWith("@@")).join(""));
});

test("every sub-hunk of an added file has an empty old side, and of a deleted file an empty new side", () => {
  for (const [mark, at, empty] of [["+", "@@ -0,0 +1,1500 @@\n", /^@@ -0,0 \+\d+,\d+ @@/], ["-", "@@ -1,1500 +0,0 @@\n", /^@@ -\d+,\d+ \+0,0 @@/]]) {
    const s = split({ header: HEADER, change: oneHunkFile("src/big.js", numbered(1500, mark, "line"), at) });
    assert.equal(s.ok, true, s.reason);
    const hunks = byFile(s.packets).values().next().value.hunks;
    assert.ok(hunks.length > 2);
    for (const h of hunks) assert.match(h.at, empty);
  }
});

test("plain text is cut at blank lines; a paragraph too large alone is refused", () => {
  const para = (ch, n) => `${ch.repeat(n)}\n${ch.repeat(n)}\n\n`;
  const change = para("a", 7000) + para("b", 7000) + para("c", 7000);
  const s = split({ header: HEADER, change, kind: "text" });
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.packets.length, 2);
  assert.equal(s.packets.map(bodyOf).join(""), change);
  assert.ok(bodyOf(s.packets[1]).startsWith("c"), "the cut falls after a blank line");
  const tooBig = split({ header: HEADER, change: para("a", 10) + `${"z".repeat(20000)}\n${"z".repeat(20000)}\n`, kind: "text" });
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.reason, /one paragraph of the change \(from line 4\) is larger than one lab can take/);
});

test("every packet carries its part line, and two identical pieces still give two different packets", () => {
  const p = `${"q".repeat(20000)}\n\n`;
  const s = split({ header: HEADER, change: p + p, kind: "text" });
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.packets.length, 2);
  assert.ok(s.packets[0].includes(rp.partLine(1, 2)));
  assert.ok(s.packets[1].includes(rp.partLine(2, 2)));
  assert.notEqual(sha(s.packets[0]), sha(s.packets[1]));
  assert.ok(s.packets[0].startsWith(`${HEADER}\n\n${rp.partLine(1, 2)}\n\n`), "the header comes first, then the part line");
  assert.match(rp.partLine(3, 4), /^Part 3 of 4 of one security review\. Review only the code in this part; report a concern that needs another part as cross_part with its file path\.$/);
});

test("the split is deterministic", () => {
  const change = ["a", "b", "c", "d"].map((n) => file(`src/${n}.js`, [added(9000), added(9000)])).join("");
  const one = split({ header: HEADER, change });
  const two = split({ header: HEADER, change });
  assert.equal(one.ok, true, one.reason);
  assert.deepStrictEqual(one, two);
});

test("the header and the change must be text a lab command line carries unchanged", () => {
  assert.equal(split({ header: HEADER, change: file("a.js", [added(5)]) }).ok, true, "control");
  const cases = [
    [{ header: HEADER, change: file("a.js", ["+a\0b\n"]) }, /NUL character/],
    [{ header: "h\0", change: file("a.js", [added(5)]) }, /review header holds a NUL/],
    [{ header: HEADER, change: file("a.js", ["+\uD83D\n"]) }, /broken character/],
    [{ header: HEADER, change: file("a.js", ["+\uDE00x\n"]) }, /broken character/],
    [{ header: HEADER, change: "  \n\n" }, /change is empty/],
    [{ header: HEADER, change: file("a.js", [added(5)]), kind: "yaml" }, /change kind must be one of diff, text/],
    [{ header: 7, change: "x" }, /header is not text/],
    [{ header: "x".repeat(MAX), change: "y" }, /header alone is larger than one lab can take/],
  ];
  for (const [input, why] of cases) {
    const s = split(input);
    assert.equal(s.ok, false, String(why));
    assert.match(s.reason, why);
  }
});

test("the packet-list digest binds the order and the count of the packet digests, and refuses anything else", () => {
  const a = "a".repeat(64);
  const b = "b".repeat(64);
  assert.equal(rp.packetsDigest([a, b]), sha(`security-review-packets\n2\n${a}\n${b}`));
  assert.notEqual(rp.packetsDigest([a, b]), rp.packetsDigest([b, a]), "reordered");
  assert.notEqual(rp.packetsDigest([a, b]), rp.packetsDigest([a]), "one removed");
  assert.notEqual(rp.packetsDigest([a, b]), rp.packetsDigest([a, b, b]), "one added");
  for (const bad of [[], null, "ab", [a, "B".repeat(64)], [a, 7], [a.slice(1)]]) assert.equal(rp.packetsDigest(bad), null, JSON.stringify(bad));
});

test("the packet set is written once, read-only, and lists each packet with the digest of its own bytes", () => {
  const dir = path.join(tmp(), "set");
  const change = ["a", "b", "c"].map((n) => file(`src/${n}.js`, [added(9000), added(9000)])).join("");
  const w = rp.writePacketSet(dir, { header: HEADER, change, kind: "diff" });
  assert.equal(w.ok, true, w.reason);
  const m = JSON.parse(fs.readFileSync(path.join(dir, "packets.json"), "utf8"));
  assert.deepStrictEqual(Object.keys(m), ["kind", "change_kind", "header_file", "change_file", "change_sha256", "packets", "packets_digest"]);
  assert.deepStrictEqual([m.kind, m.change_kind, m.header_file, m.change_file], ["security-review-packets", "diff", "header.txt", "change.txt"]);
  assert.equal(m.change_sha256, sha(fs.readFileSync(path.join(dir, "change.txt"))));
  assert.equal(fs.readFileSync(path.join(dir, "change.txt"), "utf8"), change);
  assert.equal(fs.readFileSync(path.join(dir, "header.txt"), "utf8"), HEADER);
  assert.equal(m.packets.length, 3);
  m.packets.forEach((p, i) => {
    assert.deepStrictEqual(Object.keys(p), ["index", "file", "sha256"]);
    assert.equal(p.index, i + 1, "the index is the packet's place in the list");
    assert.equal(p.file, `packet-0${i + 1}.txt`);
    assert.equal(p.sha256, sha(fs.readFileSync(path.join(dir, p.file))));
  });
  assert.equal(m.packets_digest, rp.packetsDigest(m.packets.map((p) => p.sha256)));
  for (const f of fs.readdirSync(dir)) assert.equal(fs.statSync(path.join(dir, f)).mode & 0o200, 0, `${f} is read-only`);
  const again = rp.writePacketSet(dir, { header: HEADER, change, kind: "diff" });
  assert.equal(again.ok, false);
  assert.match(again.reason, /output folder is not empty/);
});

test("a multi-byte character exactly on a packet boundary comes out as valid UTF-8 whose digest is the digest of its bytes", () => {
  const budget = rp.packetBodyBudget(HEADER);
  const first = `${"x".repeat(budget - 4)}\u{1F600}\n\n`;
  const second = `\u{1F600}${"\u00e9".repeat(10)} caf\u00e9\n`;
  assert.equal(rp.packetCost(first), budget, "control: the first paragraph costs exactly one packet's budget");
  const s = split({ header: HEADER, change: first + second, kind: "text" });
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.packets.length, 2);
  assert.equal(bodyOf(s.packets[0]), first, "the boundary falls right after the character");
  assert.ok(bodyOf(s.packets[1]).startsWith("\u{1F600}"));
  assert.equal(split({ header: HEADER, change: `x${first}`, kind: "text" }).ok, false, "one more character does not fit");
  const dir = path.join(tmp(), "set");
  const w = rp.writePacketSet(dir, { header: HEADER, change: first + second, kind: "text" });
  assert.equal(w.ok, true, w.reason);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  w.manifest.packets.forEach((p, i) => {
    const bytes = fs.readFileSync(path.join(dir, p.file));
    const text = decoder.decode(bytes);
    assert.equal(text, s.packets[i], `packet ${i + 1} decodes back to exactly its text`);
    assert.equal(p.sha256, sha(bytes), `packet ${i + 1}'s digest is the digest of the bytes written`);
    assert.equal(p.sha256, sha(Buffer.from(text, "utf8")), "a reader that decodes and re-encodes it gets the same digest");
  });
});

test("the command line splits named files, refuses a change that is not valid UTF-8, and names its usage", () => {
  const dir = tmp();
  const hf = path.join(dir, "h.txt");
  const cf = path.join(dir, "c.diff");
  fs.writeFileSync(hf, HEADER);
  fs.writeFileSync(cf, ["a", "b", "c"].map((n) => file(`src/${n}.js`, [added(9000), added(9000)])).join(""));
  const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, "review-packets.js"), ...args], { encoding: "utf8" });
  const good = cli("split", "--header", hf, "--change", cf, "--out", path.join(dir, "out"));
  assert.equal(good.status, 0, good.stderr + good.stdout);
  const g = JSON.parse(good.stdout);
  assert.deepStrictEqual([g.ok, g.packet_count], [true, 3]);
  assert.equal(g.packets_digest, JSON.parse(fs.readFileSync(g.packets_file, "utf8")).packets_digest);
  const badFile = path.join(dir, "bad.diff");
  fs.writeFileSync(badFile, Buffer.concat([Buffer.from(file("a.js", ["+caf"])), Buffer.from([0xc3, 0x28, 0x0a])]));
  const bad = cli("split", "--header", hf, "--change", badFile, "--out", path.join(dir, "out2"));
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(JSON.parse(bad.stdout).reason, /change file is not valid UTF-8 text/);
  assert.equal(fs.existsSync(path.join(dir, "out2")), false, "nothing is written");
  assert.equal(cli("split", "--header", hf).status, 2);
  assert.equal(cli("join").status, 2);
});

if (failures.length) {
  process.stderr.write(`FAIL [review-packets.test] ${failures.length} failure(s):\n${failures.map((f) => `  - ${f}`).join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`OK   [review-packets.test] ${passed} passed\n`);
