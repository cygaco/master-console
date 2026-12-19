#!/usr/bin/env node

"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const cHash = require("../lib/content-hash");
const { readPriorRecord } = require("../lib/install-record");
const { outsideRoot } = require("../transaction");
const { freeSibling } = require("../lib/free-sibling");
const { writeViaTemp, assertUnchanged, renameOver, isHeldError } = require("../lib/write-via-temp");
const { openInstalledCopy } = require("../lib/merge-local");

const CLAUDE_PREFIX = ".claude/";
const MC_PREFIX = "_mc/";

const MIRROR_RECORD_REL = ".mc/mirror-record.json";
const MIRROR_RECORD_SCHEMA = "mc/mirror-record/v1";
const INSTALL_RECORD_REL = ".claude/framework-installed.json";
const KEPT_NOT_RECORDED = "not recorded";
const KEPT_CHANGED = "changed since written";
const KEPT_CREATED_DURING = "created while this ran";
const KEPT_CHANGED_DURING = "changed while this ran";
const KEPT_HELD = "held open by another program";

const stripBom = (s) => (typeof s === "string" ? s.replace(/^﻿/, "") : s);

function isFrameworkViewDest(dest) {
  if (!dest || !dest.startsWith(CLAUDE_PREFIX)) return null;
  if (dest.startsWith(".claude/commands/") && dest.endsWith(".md")) return dest;
  if (dest.startsWith(".claude/project/reference/")) return dest;
  if (dest.startsWith(".claude/kernel/")) return dest;
  if (dest.startsWith(".claude/schemas/")) return dest;
  if (
    dest.startsWith(".claude/agents/") &&
    dest.endsWith(".md") &&
    !dest.includes("/_system/policy/decision-policy.md")
  ) {
    return dest;
  }
  if (
    dest.startsWith(".claude/agents/") &&
    dest.includes("/_system/") &&
    (dest.endsWith(".json") || dest.endsWith(".schema.json"))
  ) {
    return dest;
  }
  if (/^\.claude\/agents\/_(org|principles|evals)\//.test(dest)) return dest;
  return null;
}

function destToMirrorRel(dest) {
  return MC_PREFIX + dest.slice(CLAUDE_PREFIX.length);
}

function sha256OfFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function sha256OfBuffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function copyIfChanged(srcAbs, destAbs, mayOverwrite = () => true) {
  if (!fs.existsSync(srcAbs)) return { verdict: "missing_source" };
  const srcBuf = fs.readFileSync(srcAbs);
  let seen = null;
  if (fs.existsSync(destAbs)) {
    const destBuf = fs.readFileSync(destAbs);
    seen = sha256OfBuffer(destBuf);
    if (seen === sha256OfBuffer(srcBuf)) return { verdict: "unchanged" };
    const allowed = mayOverwrite(destBuf);
    if (allowed !== true) return { verdict: "kept", reason: allowed, srcBuf };
  }
  fs.mkdirSync(path.dirname(destAbs), { recursive: true });
  try {
    writeViaTemp(destAbs, srcBuf, () => assertUnchanged(destAbs, destAbs, seen));
  } catch (e) {
    if (e.code !== "ECHANGED") {
      if (seen !== null) {
        try {
          e.judgedStillThere = sha256OfFile(destAbs) === seen;
        } catch {
        }
      }
      throw e;
    }
    return { verdict: "kept", reason: seen === null ? KEPT_CREATED_DURING : KEPT_CHANGED_DURING, srcBuf };
  }
  return { verdict: "copied", replaced: seen !== null, srcBuf };
}

function moveIfFree(from, to) {
  try {
    fs.linkSync(from, to);
  } catch (e) {
    if (e.code === "EEXIST") throw e;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  }
  try {
    fs.unlinkSync(from);
  } catch {
  }
}

function siblingHolding(root, rel, buf) {
  const want = sha256OfBuffer(buf);
  for (let n = 1; ; n++) {
    const name = n === 1 ? rel : `${rel}.${n}`;
    const abs = path.join(root, name);
    if (!fs.existsSync(abs)) return null;
    try {
      if (sha256OfFile(abs) === want) return name;
    } catch {
    }
  }
}

const PRUNE_ROOTS = ["agents", "commands", "kernel", "project/reference", "schemas"];

function isRealDirChain(base, rel) {
  let cur = base;
  for (const seg of rel.split("/")) {
    cur = path.join(cur, seg);
    try {
      if (!fs.lstatSync(cur).isDirectory()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function isAbsent(abs) {
  try {
    fs.lstatSync(abs);
    return false;
  } catch (e) {
    return e.code === "ENOENT";
  }
}

function recordHashOf(abs) {
  return cHash.contentHash(abs);
}

function readMirrorRecord(targetRoot) {
  let raw;
  try {
    raw = JSON.parse(stripBom(fs.readFileSync(path.join(targetRoot, MIRROR_RECORD_REL), "utf8")));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || !raw.files || typeof raw.files !== "object") return null;
  const files = new Map();
  for (const [rel, hash] of Object.entries(raw.files)) {
    if (typeof rel === "string" && rel.startsWith(MC_PREFIX) && typeof hash === "string" && hash) {
      files.set(rel, hash);
    }
  }
  return files;
}

function writeMirrorRecord(targetRoot, files) {
  const file = path.join(targetRoot, MIRROR_RECORD_REL);
  const sorted = {};
  for (const rel of [...files.keys()].sort()) sorted[rel] = files.get(rel);
  const body =
    JSON.stringify(
      {
        $schema: MIRROR_RECORD_SCHEMA,
        _note:
          "Mirror files under _mc/ the framework wrote, or found already holding the shipped bytes, with the " +
          "content hash of those bytes. An existing mirror file that differs from a new version is replaced by it, " +
          "and a file the framework stops shipping is removed, only when the file is listed here and still matches " +
          "its hash (the content hash, which ignores line endings, or the raw-bytes hash). When this record does not " +
          "exist, the evidence is instead .claude/framework-installed.json: the installed hash of the file's " +
          ".claude/ counterpart, unless that path is listed as user-modified or owned by the project. A file not " +
          "listed in that evidence is also replaced when it holds exactly the copy this product was installed " +
          "from (the source clone's git at the install record's installedCommit). Any other file " +
          "is kept as it is; when a new version differs from it, that version is written beside it as " +
          "<file>.mc-new (or the next free .mc-new.N).",
        files: sorted,
      },
      null,
      2,
    ) + "\n";
  try {
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === body) return null;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeViaTemp(file, Buffer.from(body, "utf8"));
    return null;
  } catch (err) {
    return err.message;
  }
}

function readInstallRecord(targetRoot) {
  return readPriorRecord(targetRoot);
}

function readInstallRecordEvidence(targetRoot, given) {
  const out = new Map();
  const rec = given !== undefined ? given : readInstallRecord(targetRoot);
  if (!rec || !Array.isArray(rec.assets)) return out;
  const userModified = new Set(Array.isArray(rec.userModified) ? rec.userModified : []);
  for (const a of rec.assets) {
    if (!a || typeof a.dest !== "string" || typeof a.installedHash !== "string" || !a.installedHash) continue;
    if (a.owner === "project" || userModified.has(a.dest)) continue;
    out.set(a.dest, a.installedHash);
  }
  return out;
}

function pruneVerdict(abs, rel, dest, evidence, bytes) {
  const expected = evidence.recorded
    ? evidence.recorded.get(rel)
    : evidence.installRecord
      ? evidence.installRecord.get(dest)
      : undefined;
  if (!expected) return KEPT_NOT_RECORDED;
  const contentOf = bytes ? cHash.contentHash(bytes, { text: cHash.isTextAsset(abs) }) : recordHashOf(abs);
  if (cHash.hashMatches(contentOf, expected) || cHash.hashMatches(cHash.rawHash(bytes || abs), expected)) {
    return true;
  }
  return KEPT_CHANGED;
}

function pruneMirror(targetRoot, livePlan, evidence = {}) {
  const out = { pruned: [], kept: [], failed: [] };
  if (!livePlan || livePlan.size === 0) return out;

  const visit = (relDir) => {
    for (const e of fs.readdirSync(path.join(targetRoot, relDir), { withFileTypes: true })) {
      const rel = `${relDir}/${e.name}`;
      if (e.isDirectory()) {
        visit(rel);
        continue;
      }
      if (!e.isFile() || livePlan.has(rel)) continue;
      const dest = CLAUDE_PREFIX + rel.slice(MC_PREFIX.length);
      if (!isFrameworkViewDest(dest) || !isAbsent(path.join(targetRoot, dest))) continue;
      const abs = path.join(targetRoot, rel);
      try {
        const verdict = pruneVerdict(abs, rel, dest, evidence || {});
        if (verdict !== true) {
          out.kept.push({ mirror: rel, reason: verdict });
          continue;
        }
        fs.unlinkSync(abs);
        out.pruned.push(rel);
      } catch (err) {
        out.failed.push({ mirror: rel, reason: err.message });
      }
    }
  };

  for (const root of PRUNE_ROOTS) {
    const relRoot = MC_PREFIX + root;
    if (!isRealDirChain(targetRoot, relRoot)) continue;
    try {
      visit(relRoot);
    } catch (err) {
      out.failed.push({ mirror: relRoot, reason: err.message });
    }
  }
  return out;
}

function populateSource(opts) {
  const targetRoot = path.resolve(opts.targetRoot);
  const mcRoot = path.resolve(opts.mcRoot);

  if (!fs.existsSync(targetRoot) || !fs.statSync(targetRoot).isDirectory()) {
    return { ok: false, code: 2, error: `target not a directory: ${targetRoot}` };
  }
  if (!fs.existsSync(mcRoot) || !fs.statSync(mcRoot).isDirectory()) {
    return { ok: false, code: 2, error: `mc root not a directory: ${mcRoot}` };
  }

  let shipManifest = opts.shipManifest;
  if (!shipManifest) {
    const mp = path.join(mcRoot, ".claude", "framework-manifest.json");
    try {
      shipManifest = JSON.parse(fs.readFileSync(mp, "utf8"));
    } catch (e) {
      return { ok: false, code: 2, error: `cannot read framework-manifest: ${e.message}` };
    }
  }

  const result = {
    ok: true,
    code: 0,
    copied: [],
    unchanged: [],
    missingSource: [],
    failed: [],
    writeFailed: [],
    adopted: [],
    refused: [],
    kept: [],
  };
  const writeFailure = (mirrorRel, reason) => {
    result.failed.push({ mirror: mirrorRel, reason });
    result.writeFailed.push({ mirror: mirrorRel, reason });
  };
  const refusedOutside = (mirrorRel, destAbs) => {
    const outside = outsideRoot(targetRoot, destAbs);
    if (outside) result.refused.push({ mirror: mirrorRel, reason: `${outside} — not written through the link` });
    return !!outside;
  };

  const priorRecord = readMirrorRecord(targetRoot);
  const evidence = priorRecord ? { recorded: priorRecord } : { installRecord: readInstallRecordEvidence(targetRoot, opts.evidenceRecord) };
  const record = new Map(priorRecord || []);
  const recordWritten = (mirrorRel) => {
    try {
      record.set(mirrorRel, recordHashOf(path.join(targetRoot, mirrorRel)));
    } catch {
      record.delete(mirrorRel);
    }
  };
  const siblings = new Set();
  const keepBeside = (mirrorRel, r) => {
    let sibling = siblingHolding(targetRoot, `${mirrorRel}.mc-new`, r.srcBuf);
    if (!sibling) {
      const name = freeSibling(targetRoot, `${mirrorRel}.mc-new`);
      const abs = path.join(targetRoot, name);
      if (!refusedOutside(name, abs)) {
        fs.writeFileSync(abs, r.srcBuf, { flag: "wx" });
        sibling = name;
      }
    }
    if (sibling) siblings.add(sibling);
    result.kept.push({ mirror: mirrorRel, reason: r.reason, sibling: sibling || null });
  };

  const priorInstall =
    opts.priorInstallRecord !== undefined ? opts.priorInstallRecord : readInstallRecord(targetRoot);
  const installedCopy = openInstalledCopy(mcRoot, priorInstall && priorInstall.installedCommit);
  const putBack = (aside, rel, base) => {
    let name = rel;
    for (let tries = 0; tries < 20; tries++) {
      try {
        moveIfFree(path.join(targetRoot, aside), path.join(targetRoot, name));
        return name;
      } catch (e) {
        if (e.code !== "EEXIST") break;
        name = freeSibling(targetRoot, base);
      }
    }
    return aside;
  };
  const removeSiblingHolding = (rel, base, buf) => {
    const abs = path.join(targetRoot, rel);
    if (!fs.lstatSync(abs).isFile() || !fs.readFileSync(abs).equals(buf)) return;
    const aside = `${rel}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    try {
      renameOver(abs, path.join(targetRoot, aside));
    } catch (e) {
      if (e.code === "ENOENT") return;
      siblings.add(rel);
      const reason = isHeldError(e) ? KEPT_HELD : `could not be moved (${e.code})`;
      result.kept.push({ mirror: rel, reason, leftover: true });
      return;
    }
    let same = false;
    try {
      same = sha256OfFile(path.join(targetRoot, aside)) === sha256OfBuffer(buf);
      if (same) {
        fs.unlinkSync(path.join(targetRoot, aside));
        return;
      }
    } catch {
    }
    const name = putBack(aside, rel, base);
    siblings.add(name);
    if (!same || name !== rel) result.kept.push({ mirror: name, reason: KEPT_CHANGED_DURING, leftover: true });
  };
  const removeSiblingsHolding = (mirrorRel, buf) => {
    const dir = path.posix.dirname(mirrorRel);
    const base = `${path.posix.basename(mirrorRel)}.mc-new`;
    try {
      for (const name of fs.readdirSync(path.join(targetRoot, dir))) {
        if (name !== base && !(name.startsWith(`${base}.`) && /^\d+$/.test(name.slice(base.length + 1)))) continue;
        const rel = `${dir}/${name}`;
        const abs = path.join(targetRoot, rel);
        if (refusedOutside(rel, abs)) continue;
        try {
          removeSiblingHolding(rel, `${dir}/${base}`, buf);
        } catch {
        }
      }
    } catch {
    }
  };
  const mirrorFile = (mirrorRel, dest, src, srcAbs) => {
    const destAbs = path.join(targetRoot, mirrorRel);
    let adoptedBy = null;
    const mayOverwrite = (bytes) => {
      const verdict = pruneVerdict(destAbs, mirrorRel, dest, evidence, bytes);
      if (verdict !== KEPT_NOT_RECORDED) return verdict;
      const installed = installedCopy(src);
      if (!installed || !installed.bytes.equals(bytes)) return verdict;
      adoptedBy = installed.evidence;
      return true;
    };
    try {
      const r = copyIfChanged(srcAbs, destAbs, mayOverwrite);
      if (r.verdict === "copied") {
        result.copied.push(mirrorRel);
        if (adoptedBy) result.adopted.push({ mirror: mirrorRel, evidence: adoptedBy });
        if (r.replaced) removeSiblingsHolding(mirrorRel, r.srcBuf);
      } else if (r.verdict === "unchanged") result.unchanged.push(mirrorRel);
      else if (r.verdict === "kept") keepBeside(mirrorRel, r);
      else result.missingSource.push({ mirror: mirrorRel, src });
      if (r.verdict === "copied" || r.verdict === "unchanged") recordWritten(mirrorRel);
    } catch (err) {
      if (err.judgedStillThere) recordWritten(mirrorRel);
      writeFailure(mirrorRel, err.message);
    }
  };

  const seenMirror = new Set();
  for (const entries of Object.values(shipManifest.assets || {})) {
    for (const entry of entries) {
      const dest = entry.dest;
      if (!isFrameworkViewDest(dest)) continue;
      const mirrorRel = destToMirrorRel(dest);
      if (seenMirror.has(mirrorRel)) continue;
      seenMirror.add(mirrorRel);
      if (refusedOutside(mirrorRel, path.join(targetRoot, mirrorRel))) continue;
      mirrorFile(mirrorRel, dest, entry.src || dest, path.join(mcRoot, entry.src || dest));
    }
  }

  const settingsRel = "_mc/settings/defaults.json";
  const settingsSrc = path.join(mcRoot, settingsRel);
  const settingsDest = path.join(targetRoot, settingsRel);
  if (fs.existsSync(settingsSrc) && !refusedOutside(settingsRel, settingsDest)) {
    mirrorFile(settingsRel, null, settingsRel, settingsSrc);
  }

  const recordRefused = refusedOutside(MIRROR_RECORD_REL, path.join(targetRoot, MIRROR_RECORD_REL));
  const recordError = recordRefused ? null : writeMirrorRecord(targetRoot, record);
  if (recordError) writeFailure(MIRROR_RECORD_REL, recordError);

  const pruneResult = pruneMirror(targetRoot, seenMirror, evidence);
  result.pruned = pruneResult.pruned;
  result.kept.push(...pruneResult.kept.filter((k) => !siblings.has(k.mirror)));
  result.failed.push(...pruneResult.failed);
  let recordChanged = false;
  for (const rel of [...record.keys()]) {
    if (isAbsent(path.join(targetRoot, rel))) {
      record.delete(rel);
      recordChanged = true;
    }
  }
  if (recordChanged && !recordError && !recordRefused) {
    const err = writeMirrorRecord(targetRoot, record);
    if (err) writeFailure(MIRROR_RECORD_REL, err);
  }
  if (result.pruned.length > 0) {
    process.stderr.write(`populate-source: pruned ${result.pruned.length} stale mirror file(s) from _mc/\n`);
  }

  result.mirroredCount = result.copied.length + result.unchanged.length;
  if (result.failed.length > 0) {
    result.ok = false;
    result.code = 1;
  }
  return result;
}

function parseArgs(argv) {
  const out = { target: null, mc: null, json: false, quiet: false, help: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--target") out.target = argv[++i];
    else if (a === "--mc") out.mc = argv[++i];
    else if (a === "--json") out.json = true;
    else if (a === "--quiet") out.quiet = true;
  }
  return out;
}

function main() {
  const opts = parseArgs(process.argv);
  if (opts.help || !opts.target) {
    process.stdout.write(
      `scripts/mc/views/populate-source.js — mirror framework source into a product's _mc/\n\n` +
        `Usage:\n  node scripts/mc/views/populate-source.js --target <product-root> [--mc <clone>] [--json] [--quiet]\n\n` +
        `--mc defaults to the clone this script lives in.\n`,
    );
    return opts.help ? 0 : 2;
  }
  const mcRoot = opts.mc || path.resolve(__dirname, "..", "..", "..");
  const r = populateSource({ targetRoot: opts.target, mcRoot });
  if (opts.json) {
    process.stdout.write(JSON.stringify(r, null, 2) + "\n");
  } else if (!r.ok && r.code === 2) {
    process.stderr.write(`populate-source failed: ${r.error}\n`);
  } else if (!opts.quiet) {
    process.stdout.write(
      `populate-source: ${r.copied.length} copied, ${r.unchanged.length} unchanged, ` +
        `${r.missingSource.length} missing-source, ${r.pruned.length} pruned, ${r.failed.length} failed ` +
        `(mirror total: ${r.mirroredCount})\n`,
    );
    for (const a of r.adopted || []) process.stdout.write(`  ${describeAdopted(a)}\n`);
    for (const k of r.kept || []) process.stdout.write(`  ${describeKept(k)}\n`);
    for (const x of r.refused || []) process.stdout.write(`  refused ${x.reason}\n`);
    if (r.failed.length) {
      for (const f of r.failed.slice(0, 10)) {
        process.stderr.write(`  FAIL ${f.mirror}: ${f.reason}\n`);
      }
    }
  }
  return r.code || 0;
}

function describeAdopted(a) {
  return `refreshed ${a.mirror}: it held exactly the copy installed from ${a.evidence}`;
}

function describeKept(k) {
  if (k.leftover) return `kept ${k.mirror}: ${k.reason}, left in place`;
  if (k.sibling === undefined) return `kept ${k.mirror}: not part of this version, left in place (${k.reason})`;
  return (
    `kept ${k.mirror}: not the framework's copy (${k.reason}), left in place; ` +
    (k.sibling ? `this version is written beside it as ${k.sibling}` : "this version was not written")
  );
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  populateSource,
  pruneMirror,
  isFrameworkViewDest,
  destToMirrorRel,
  describeKept,
  describeAdopted,
  MIRROR_RECORD_REL,
  KEPT_NOT_RECORDED,
  KEPT_CHANGED,
};
