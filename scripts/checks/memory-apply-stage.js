"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const mem = require("./memory-integrity.js");

const INDEX_NAME = "MEMORY.md";

class Refusal extends Error {
  constructor(message, violations) {
    super(message);
    this.violations = violations || [];
  }
}

function attempt(what, fn) {
  try {
    return fn();
  } catch (e) {
    throw new Refusal(`${what} failed: ${e.code || e.message}`);
  }
}

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

function entryProblem(st) {
  if (st.isSymbolicLink()) return "is a symlink or junction";
  if (st.isDirectory()) return "is a subdirectory (a memory store is flat)";
  if (!st.isFile()) return "is not a regular file (device / fifo / socket)";
  if (st.nlink !== 1) return `has ${st.nlink} hard links (a store file must have exactly one directory entry)`;
  return null;
}

function listNames(dirAbs, readdir = fs.readdirSync) {
  return readdir(dirAbs, { encoding: "buffer" })
    .map((raw) => {
      const name = raw.toString("utf8");
      if (!Buffer.from(name, "utf8").equals(raw)) {
        throw new Refusal(`entry '${name}' (bytes ${raw.toString("hex")}) has a name that is not valid UTF-8`);
      }
      return name;
    })
    .sort();
}

function snapshotDir(dirAbs, readdir) {
  const top = attempt(`lstat of '${dirAbs}'`, () => fs.lstatSync(dirAbs));
  if (top.isSymbolicLink()) throw new Refusal(`'${dirAbs}' is a symlink or junction, not a real directory`);
  if (!top.isDirectory()) throw new Refusal(`'${dirAbs}' is not a directory`);
  const names = attempt(`listing '${dirAbs}'`, () => listNames(dirAbs, readdir));
  const bad = [];
  for (const name of names) {
    const st = attempt(`lstat of store entry '${name}'`, () => fs.lstatSync(path.join(dirAbs, name)));
    const why = entryProblem(st);
    if (why) bad.push({ file: name, reason: `store entry '${name}' ${why}` });
  }
  if (bad.length) {
    throw new Refusal(`${bad.length} store entr(ies) are not plain single-link files`, bad);
  }
  const manifest = new Map();
  for (const name of names) {
    const bytes = attempt(`reading store entry '${name}'`, () => fs.readFileSync(path.join(dirAbs, name)));
    manifest.set(name, { sha256: sha256(bytes), bytes });
  }
  return manifest;
}

function manifestDiff(a, b) {
  const names = new Set([...a.keys(), ...b.keys()]);
  return [...names]
    .filter((n) => !a.has(n) || !b.has(n) || a.get(n).sha256 !== b.get(n).sha256)
    .sort();
}

function splitLines(bytes) {
  const lines = [];
  let start = 0;
  while (start < bytes.length) {
    const nl = bytes.indexOf(0x0a, start);
    const end = nl === -1 ? bytes.length : nl + 1;
    lines.push(bytes.subarray(start, end));
    start = end;
  }
  return lines;
}

function removeIndexLines(indexBytes, filesToRemove) {
  if (!Buffer.isBuffer(indexBytes)) throw new TypeError("removeIndexLines takes the index as a Buffer");
  const removed = new Set([...filesToRemove].map((f) => String(f).toLowerCase()));
  const dropLines = new Set(
    mem
      .parseIndex(indexBytes.toString("utf8"))
      .entries.filter((e) => removed.has(String(e.target).toLowerCase()))
      .map((e) => e.line),
  );
  return Buffer.concat(splitLines(indexBytes).filter((_, i) => !dropLines.has(i + 1)));
}

const DUPLICATES = {
  "duplicate-index-entry": /has (\d+) index entries all pointing at '(.*)' — /,
  "duplicate-name-slug": /: (\d+) files share the same name-slug '(.*)' \(.*\) — /,
};

function findingUnits(f) {
  const message = String(f.message);
  const copies = DUPLICATES[f.kind] && DUPLICATES[f.kind].exec(message);
  const identity = copies ? copies[2] : message.replace(/MEMORY\.md:\d+/g, "MEMORY.md:");
  return { key: JSON.stringify([f.kind, f.file || "", identity]), units: copies ? Number(copies[1]) : 1 };
}

function findingTargets(finding, record) {
  if (finding.file) return [finding.file];
  const entries = record.indexEntries || [];
  if (finding.line) return entries.filter((e) => e.line === finding.line).map((e) => e.target);
  if (finding.kind === "duplicate-index-entry") {
    return entries.map((e) => e.target).filter((t) => finding.message.includes(`pointing at '${t}'`));
  }
  if (finding.kind === "duplicate-name-slug") {
    const bySlug = new Map();
    for (const f of record.files || []) {
      const slug = f.name && String(f.name).trim();
      if (slug) bySlug.set(slug, [...(bySlug.get(slug) || []), f.file]);
    }
    return [...bySlug]
      .filter(([slug, list]) => finding.message.includes(`name-slug '${slug}' (${list.join(", ")})`))
      .flatMap(([, list]) => list);
  }
  return [];
}

function judgeFindings({ current, staged, stagedRecord, touched }) {
  const available = new Map();
  for (const f of current) {
    const { key, units } = findingUnits(f);
    available.set(key, (available.get(key) || 0) + units);
  }
  const touchedLower = new Set([...touched].map((t) => String(t).toLowerCase()));
  const blocking = [];
  const carried = [];
  for (const f of staged) {
    const { key, units } = findingUnits(f);
    const isNew = (available.get(key) || 0) < units;
    if (!isNew) available.set(key, available.get(key) - units);
    const onTarget = findingTargets(f, stagedRecord || {}).some((t) => touchedLower.has(String(t).toLowerCase()));
    if (isNew) blocking.push({ finding: f, why: "new" });
    else if (onTarget) blocking.push({ finding: f, why: "on-target" });
    else carried.push(f);
  }
  return { blocking, carried };
}

function defaultHoldingRoot() {
  return path.join(os.homedir(), ".claude", "memory-apply");
}

function nearestExisting(p) {
  let cur = path.resolve(p);
  const missing = [];
  for (;;) {
    try {
      fs.lstatSync(cur);
      return { existing: cur, missing };
    } catch (e) {
      if (e.code !== "ENOENT" || path.dirname(cur) === cur) {
        throw new Refusal(`lstat of '${cur}' failed: ${e.code || e.message}`);
      }
      missing.unshift(path.basename(cur));
      cur = path.dirname(cur);
    }
  }
}

function resolveReal(p) {
  const { existing, missing } = nearestExisting(p);
  return path.join(attempt(`realpath of '${existing}'`, () => fs.realpathSync.native(existing)), ...missing);
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

const foldCase = (p) => (process.platform === "win32" ? p.toLowerCase() : p);

function deriveStoreKey(storeReal) {
  const canon = foldCase(storeReal);
  const stem = [path.basename(path.dirname(canon)), path.basename(canon)]
    .join("-")
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(-60);
  return `${stem || "store"}-${sha256(Buffer.from(canon, "utf8")).slice(0, 16)}`;
}

function deviceOf(p) {
  return fs.statSync(p, { bigint: true }).dev;
}

function refuseInsideGitRepo(dirReal) {
  for (let cur = dirReal; ; cur = path.dirname(cur)) {
    const marker = path.join(cur, ".git");
    if (nearestExisting(marker).missing.length === 0) {
      throw new Refusal(`the holding root '${dirReal}' is inside a git repository ('${cur}')`);
    }
    if (path.dirname(cur) === cur) return;
  }
}

function locate(storeAbs, opts) {
  const storeReal = resolveReal(storeAbs);
  const root = path.resolve(opts.holdingRoot || defaultHoldingRoot());
  const key = (opts.storeKeyOf || deriveStoreKey)(storeReal);
  if (typeof key !== "string" || !key || key === "." || key === ".." || /[\\/:]/.test(key)) {
    throw new Refusal(`the store key '${key}' is not a single directory name`);
  }
  const holdingDir = path.join(root, key);
  assertPrivate(root, opts);
  assertPrivate(holdingDir, opts);
  return { storeReal, name: path.basename(storeReal), root, holdingDir };
}

const PRIVATE_MODE = 0o700;

function assertPrivate(dir, opts) {
  if ((opts.platform || process.platform) === "win32") return;
  let mode;
  try {
    mode = (opts.modeOf || ((d) => fs.statSync(d).mode))(dir);
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw new Refusal(`stat of '${dir}' failed: ${e.code || e.message}`);
  }
  if (mode & 0o077) {
    throw new Refusal(
      `the holding directory '${dir}' can be accessed by group or others, and memory text is kept there; ` +
        `run: chmod 700 '${dir}'`,
    );
  }
}

function assertRealDirectory(dir) {
  const st = attempt(`lstat of '${dir}'`, () => fs.lstatSync(dir));
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Refusal(`the holding area '${dir}' is not a real directory`);
  }
}

function assertSameVolume(storeReal, other, label, opts) {
  const device = opts.deviceOf || deviceOf;
  const same = attempt("comparing the volumes of the store and the holding area", () => device(storeReal) === device(other));
  if (!same) throw new Refusal(`the store and the holding ${label} are on different volumes`);
}

function checkHolding({ storeReal, holdingDir }, opts) {
  const holdingReal = resolveReal(holdingDir);
  if (holdingReal === storeReal || isInside(storeReal, holdingReal) || isInside(holdingReal, storeReal)) {
    throw new Refusal("the holding area and the store must not contain one another");
  }
  refuseInsideGitRepo(holdingReal);
  const { existing, missing } = nearestExisting(holdingDir);
  if (!missing.length) assertRealDirectory(holdingDir);
  assertSameVolume(storeReal, existing, "root", opts);
}

function createHolding({ holdingDir }, opts = {}) {
  const { existing, missing } = nearestExisting(holdingDir);
  const made = missing.map((_, i) => path.join(existing, ...missing.slice(0, i + 1))).reverse();
  attempt(`creating the holding area '${holdingDir}'`, () =>
    (opts.mkdir || fs.mkdirSync)(holdingDir, { recursive: true, mode: PRIVATE_MODE }),
  );
  return made;
}

function checkCreatedHolding({ storeReal, root, holdingDir }, opts) {
  assertRealDirectory(holdingDir);
  assertPrivate(root, opts);
  assertPrivate(holdingDir, opts);
  assertSameVolume(storeReal, holdingDir, "area", opts);
}

function withFile(abs, flags, fn, mode) {
  const fd = fs.openSync(abs, flags, mode);
  let closed = false;
  try {
    fn(fd);
    closed = true;
    fs.closeSync(fd);
  } finally {
    if (!closed) fs.closeSync(fd);
  }
}

function flushFile(abs) {
  if (process.platform !== "win32") return withFile(abs, "r", (fd) => fs.fsyncSync(fd));
  const { mode } = fs.statSync(abs);
  const readOnly = !(mode & 0o200);
  if (readOnly) fs.chmodSync(abs, 0o666);
  try {
    withFile(abs, "r+", (fd) => fs.fsyncSync(fd));
  } finally {
    if (readOnly) fs.chmodSync(abs, mode);
  }
}

function flushDirectory(dir) {
  if (process.platform !== "win32") withFile(dir, "r", (fd) => fs.fsyncSync(fd));
}

function writeNewFile(abs, bytes, mode) {
  const keep = mode !== undefined && process.platform !== "win32";
  const write = (fd) => {
    if (keep) fs.fchmodSync(fd, mode & 0o7777);
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  };
  withFile(abs, "wx", write, keep ? mode & 0o777 : undefined);
}

function planContents(pre, mutations) {
  const writes = new Map();
  const deletes = new Set();
  for (const p of mutations) {
    if (p.action === "delete") deletes.add(p.canonicalFile);
    else writes.set(p.canonicalFile, Buffer.from(p.newBody, "utf8"));
  }
  if (deletes.size) {
    const before = pre.get(INDEX_NAME).bytes;
    const after = removeIndexLines(before, deletes);
    if (!after.equals(before)) writes.set(INDEX_NAME, after);
  }
  const expected = new Map();
  for (const [name, entry] of pre) {
    if (deletes.has(name)) continue;
    const bytes = writes.get(name);
    expected.set(name, bytes ? { sha256: sha256(bytes), bytes } : entry);
  }
  return { expected, writes };
}

function buildCopy(storeAbs, stagedDir, expected, writes) {
  for (const name of expected.keys()) {
    const source = path.join(storeAbs, name);
    const target = path.join(stagedDir, name);
    attempt(`staging '${name}'`, () => {
      if (writes.has(name)) writeNewFile(target, writes.get(name), fs.lstatSync(source).mode);
      else {
        const before = process.platform === "win32" ? null : fs.statSync(source);
        fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
        if (before) fs.utimesSync(target, before.atime, before.mtime);
      }
    });
  }
  for (const name of expected.keys()) {
    if (!writes.has(name)) attempt(`flushing '${name}'`, () => flushFile(path.join(stagedDir, name)));
  }
  attempt(`flushing the staged directory '${stagedDir}'`, () => flushDirectory(stagedDir));
}

function resolveTargets(pre, mutations, resolveName) {
  const names = [...pre.keys()];
  const violations = [];
  for (const p of mutations) {
    try {
      const canonical = resolveName(names, p.file);
      if (canonical) p.canonicalFile = canonical;
      else violations.push({ file: p.file, reason: "no such file in the store (case-insensitive lookup)" });
    } catch (e) {
      if (!e.ambiguous) throw e;
      violations.push({ file: p.file, reason: e.message });
    }
  }
  if (violations.length) throw new Refusal(`${violations.length} plan target(s) could not be resolved`, violations);
}

function changesNothing(storeAbs, mutations, resolveName, readdir) {
  try {
    const pre = snapshotDir(storeAbs, readdir);
    const targets = mutations.map((p) => ({ ...p }));
    resolveTargets(pre, targets, resolveName);
    return !manifestDiff(pre, planContents(pre, targets).expected).length;
  } catch {
    return false;
  }
}

function detect(dirAbs, label) {
  const record = attempt(`the detector reading '${dirAbs}'`, () =>
    mem.readStore(dirAbs, label, mem.DEFAULT_MAX_INDEX_LINES),
  );
  if (!record) throw new Refusal(`'${dirAbs}' has no ${INDEX_NAME} (not a memory store)`);
  return { record, findings: mem.evaluate({ stores: [record] }).findings };
}

function describeBlocking({ finding, why }, label, correctedFiles) {
  if (finding.kind === "invalid-frontmatter" && correctedFiles.has(finding.file)) {
    const subject = `${label}/${finding.file} `;
    const clause = finding.message.startsWith(subject)
      ? finding.message.slice(subject.length).replace(/\.$/, "")
      : finding.message;
    return { file: finding.file, reason: `newBody is not a valid memory file: ${clause}` };
  }
  const lead =
    why === "new"
      ? "applying this plan would leave the store dirty"
      : "a file this plan writes or deletes would still have a problem";
  return { file: finding.file || "(store)", reason: `${lead} — ${finding.kind}: ${finding.message}` };
}

const storeLabel = (store) => String(store).replace(/\\/g, "/");

function stageAndCheck(storeAbs, mutations, opts) {
  const store = path.resolve(storeAbs);
  const record = {
    refused: false,
    problems: [],
    violations: [],
    blockingFindings: [],
    carriedFindings: [],
    pre: null,
    expected: null,
    stagedDir: null,
  };
  let scratch = null;
  let created = null;
  try {
    record.pre = snapshotDir(store, opts.readdir);
    if (!record.pre.has(INDEX_NAME)) throw new Refusal(`the store has no ${INDEX_NAME} (not a memory store)`);
    const label = storeLabel(store);
    if (!mutations.length) {
      record.expected = record.pre;
      record.carriedFindings = detect(store, label).findings;
      return record;
    }
    resolveTargets(record.pre, mutations, opts.resolveName);
    const { expected, writes } = planContents(record.pre, mutations);
    record.expected = expected;
    if (!manifestDiff(record.pre, expected).length) {
      throw new Refusal("the plan changes no byte of the store: every new body equals the file as it is");
    }

    if (opts.dryRun) {
      scratch = attempt("creating the dry-run directory", () =>
        fs.mkdtempSync(path.join(os.tmpdir(), "memory-apply-dry-")),
      );
    }
    const stagedDir = scratch ? path.join(scratch, "staged") : opts.stagedDir;
    attempt(`creating the staged directory '${stagedDir}'`, () =>
      (opts.mkdir || fs.mkdirSync)(stagedDir, { mode: PRIVATE_MODE }),
    );
    created = stagedDir;
    buildCopy(store, stagedDir, expected, writes);

    const off = manifestDiff(snapshotDir(stagedDir), expected);
    if (off.length) {
      throw new Refusal(
        `the staged copy is not what the plan should produce (did the store change during the run?): ${off.join(", ")}`,
      );
    }
    const now = detect(store, label);
    const next = detect(stagedDir, label);
    const judged = judgeFindings({
      current: now.findings,
      staged: next.findings,
      stagedRecord: next.record,
      touched: mutations.map((p) => p.canonicalFile),
    });
    record.carriedFindings = judged.carried;
    if (judged.blocking.length) {
      record.blockingFindings = judged.blocking.map((b) => b.finding);
      const corrected = new Set(mutations.filter((p) => p.action === "correct").map((p) => p.canonicalFile));
      throw new Refusal(
        `${judged.blocking.length} structural finding(s) in the staged store block this plan`,
        judged.blocking.map((b) => describeBlocking(b, label, corrected)),
      );
    }
    const moved = manifestDiff(snapshotDir(store, opts.readdir), record.pre);
    if (moved.length) throw new Refusal(`the store changed during the run: ${moved.join(", ")}`);
    if (!opts.dryRun) record.stagedDir = stagedDir;
  } catch (e) {
    record.refused = true;
    if (e instanceof Refusal && e.violations.length) record.violations.push(...e.violations);
    else record.problems.push(e.message);
  } finally {
    const discard = scratch || (record.stagedDir ? null : created);
    if (discard) {
      try {
        if (opts.cleanup) opts.cleanup("staged-copy");
        fs.rmSync(discard, { recursive: true, force: true });
      } catch (e) {
        record.refused = true;
        record.problems.push(`could not remove '${discard}': ${e.code || e.message}`);
      }
    }
  }
  return record;
}

module.exports = {
  Refusal,
  attempt,
  foldCase,
  nearestExisting,
  locate,
  checkHolding,
  createHolding,
  checkCreatedHolding,
  writeNewFile,
  flushDirectory,
  sha256,
  entryProblem,
  listNames,
  snapshotDir,
  manifestDiff,
  removeIndexLines,
  judgeFindings,
  changesNothing,
  deriveStoreKey,
  defaultHoldingRoot,
  stageAndCheck,
};
