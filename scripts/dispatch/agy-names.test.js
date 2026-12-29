#!/usr/bin/env node
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const catalog = require("./catalog");
const names = require("./agy-names");

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failures.push(`${name}: ${e.message}`); }
}

const rows = (pairs) => pairs.map(([id, displayName]) => ({ id, displayName }));
const tsv = (list) => "Fetching available models...\n" + list.map((r) => `${r.id}\t${r.displayName}`).join("\n") + "\n";
const OLD_ROWS = rows([
  ["gemini-4-neon-high", "Gemini 4 Neon (High)"],
  ["gemini-4-carbon-high", "Gemini 4 Carbon (High)"],
]);
const TODAY_ROWS = rows([
  ["gemini-4-neon-high", "Gemini Neon (High)"],
  ["gemini-4-neon-xhigh", "Gemini Neon (XHigh)"],
  ["gemini-4-neon-medium", "Gemini Neon (Medium)"],
  ["gemini-4-neon-low", "Gemini Neon (Low)"],
  ["gemini-4-carbon-medium", "Gemini Carbon (Medium)"],
  ["gemini-4-carbon-high", "Gemini Carbon (High)"],
  ["gemini-4-carbon-low", "Gemini Carbon (Low)"],
  ["gemini-helium-high", "Gemini Helium (High)"],
  ["gemini-4-hydrogen-high", "Gemini Hydrogen (High)"],
  ["gemini-pro-orchestrator", "Orchestrator (Carbon)"],
  ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"],
]);
const ID = "gemini-4-neon-high";
const CATALOG_NAME = "Gemini Neon (High)";

const served = (displayName, id = ID) => ({ served: [{ id, displayName }] });

test("the renamed row is taken", () => {
  assert.equal(catalog.agyModelName(ID, { served: TODAY_ROWS }), "Gemini Neon (High)");
  assert.deepEqual(catalog.pickAgyName(ID, TODAY_ROWS), { name: "Gemini Neon (High)", source: "list" });
  assert.deepEqual(catalog.pickAgyName(ID, OLD_ROWS), { name: "Gemini 4 Neon (High)", source: "list" });
});
test("another family, lab or effort level is refused: the catalog name stands", () => {
  for (const other of ["Gemini Hydrogen (Low)", "Gemini Hydrogen (High)", "Claude Opus 5.5 (High)", "Gemini Neon (Low)", "Gemini Neon (XHigh)", "Gemini Neon"]) {
    assert.deepEqual(catalog.pickAgyName(ID, served(other).served), { name: CATALOG_NAME, source: "catalog" }, other);
  }
});
test("a new catalog name against the old tool's list takes the old name too", () => {
  assert.equal(catalog.agyModelName(ID, { served: OLD_ROWS }), "Gemini 4 Neon (High)");
});
test("an old catalog name against today's list takes today's name", () => {
  const entry = catalog.getModel("antigravity", ID);
  const before = entry.agyModelName;
  entry.agyModelName = "Gemini 4 Neon (High)";
  try {
    assert.equal(catalog.agyModelName(ID, { served: TODAY_ROWS }), "Gemini Neon (High)");
  } finally {
    entry.agyModelName = before;
  }
});
test("an id absent from the list, or only near it, keeps the catalog name", () => {
  assert.equal(catalog.agyModelName(ID, served("Gemini 4 Neon (High)", "gemini-4-neon-high-2")), CATALOG_NAME);
  assert.equal(catalog.agyModelName(ID, { served: [] }), CATALOG_NAME);
});
test("a listed name that fails the display shape is refused", () => {
  for (const bad of ["Gemini Neon (High) $(x)", "-Gemini Neon (High)", "Gemini\tNeon (High)", "Gemini " + "4 ".repeat(40) + "Neon (High)", 7, null]) {
    assert.equal(catalog.agyModelName(ID, served(bad)), CATALOG_NAME, String(bad));
  }
});
test("a damaged list value is the same as no list", () => {
  for (const list of [null, "rows", {}, [null], [7], [{}]]) assert.equal(catalog.agyModelName(ID, { served: list }), CATALOG_NAME);
});
test("a non-Google or unmapped id is unchanged, and no opts gives the catalog name", () => {
  const list = [{ id: "gpt-5.6-sol", displayName: "Other" }, { id: "no-such-id", displayName: "Other" }];
  assert.equal(catalog.agyModelName("gpt-5.6-sol", { served: list }), "gpt-5.6-sol");
  assert.equal(catalog.agyModelName("no-such-id", { served: list }), "no-such-id");
  assert.equal(catalog.agyModelName(ID), CATALOG_NAME);
  assert.equal(catalog.agyModelName(ID, {}), CATALOG_NAME);
});

test("a version number the id does not hold is another model: the catalog name stands", () => {
  for (const changed of ["Gemini 5 Neon (High)", "Gemini 4.1 Neon (High)"]) {
    assert.deepEqual(catalog.pickAgyName(ID, served(changed).served), { name: CATALOG_NAME, source: "catalog" }, changed);
  }
  for (const same of ["Gemini 4 Neon (High)", "Gemini Neon (High)"]) {
    assert.deepEqual(catalog.pickAgyName(ID, served(same).served), { name: same, source: "list" }, same);
  }
  assert.deepEqual(catalog.pickAgyName("gemini-3.8-flash", served("Gemini 3.8 Flash (High)", "gemini-3.8-flash").served), {
    name: "Gemini 3.8 Flash (High)",
    source: "list",
  });
});
test("two rows with different names for one id give no listed name; two identical rows are one", () => {
  const two = rows([[ID, "Gemini Neon (High)"], [ID, "Gemini 4 Neon (High)"]]);
  for (const list of [two, [...two].reverse(), rows([[ID, "Gemini 4 Neon (High)"], [ID, "Claude Opus 5.5 (High)"]])]) {
    assert.deepEqual(catalog.pickAgyName(ID, list), { name: CATALOG_NAME, source: "catalog" }, JSON.stringify(list));
  }
  assert.deepEqual(catalog.pickAgyName(ID, rows([[ID, "Gemini 4 Neon (High)"], [ID, "Gemini 4 Neon (High)"]])), {
    name: "Gemini 4 Neon (High)",
    source: "list",
  });
});

test("parseList reads id<TAB>name rows and counts the ones it cannot read", () => {
  const r = names.parseList(tsv(TODAY_ROWS) + "Bad Id\tSomething\n");
  assert.deepEqual(r.rows, TODAY_ROWS);
  assert.equal(r.dropped, 1);
});

const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "agy-names-test-")));
const HOUR = 3600 * 1000;
const T0 = 1_800_000_000_000;
const TOOL = { path: "/opt/agy/agy", size: 10, mtimeMs: 5 };
let caseNo = 0;
const FAILED = (b) => `${b.cacheFile}.failed`;
const failedDoc = (failedAt) => JSON.stringify({ schema: "mc/agy-models-failed/v1", failedAt });
function bench(fetchRows = TODAY_ROWS) {
  const b = { cacheFile: path.join(dir, `case-${++caseNo}`, "agy-models.json"), clock: T0, tool: TOOL, calls: 0, rows: fetchRows };
  b.list = (extra = {}) =>
    names.servedList({
      cacheFile: b.cacheFile,
      now: b.clock,
      toolStat: () => b.tool,
      fetch: () => {
        b.calls++;
        if (b.rows instanceof Error) throw b.rows;
        return { rows: b.rows };
      },
      ...extra,
    });
  b.read = () => JSON.parse(fs.readFileSync(b.cacheFile, "utf8"));
  return b;
}

test("the first call fetches and writes the cache; a fresh hit calls fetch 0 times", () => {
  const b = bench();
  assert.equal(b.list({ wantId: ID }).source, "fetched");
  const doc = b.read();
  assert.equal(doc.schema, "mc/agy-models-cache/v1");
  assert.equal(doc.fetchedAt, T0);
  assert.deepEqual(doc.tool, TOOL);
  assert.equal(doc.staleMarked, false);
  b.clock += 23 * HOUR;
  const again = b.list({ wantId: ID });
  assert.equal(again.source, "fresh");
  assert.deepEqual(again.rows, TODAY_ROWS);
  assert.equal(b.calls, 1);
  assert.deepEqual(fs.readdirSync(path.dirname(b.cacheFile)), ["agy-models.json"], "no temp file is left");
});
test("25 hours old, tool changed, marked stale or a missing id: fetched once", () => {
  const changes = {
    old: (b) => { b.clock += 25 * HOUR; return {}; },
    size: (b) => { b.tool = { ...TOOL, size: 11 }; return {}; },
    mtime: (b) => { b.tool = { ...TOOL, mtimeMs: 6 }; return {}; },
    path: (b) => { b.tool = { ...TOOL, path: "/other/agy" }; return {}; },
    marked: (b) => { names.markStale({ cacheFile: b.cacheFile }); return {}; },
    wantId: () => ({ wantId: "gemini-not-listed" }),
  };
  for (const [label, change] of Object.entries(changes)) {
    const b = bench();
    b.list();
    const extra = change(b);
    assert.equal(b.list(extra).source, "fetched", label);
    assert.equal(b.calls, 2, label);
    assert.equal(b.read().staleMarked, false, label);
  }
});
test("a failed fetch gives no old rows, and a second call within 10 minutes does not fetch", () => {
  const b = bench();
  b.list();
  b.clock += 25 * HOUR;
  b.rows = new Error("timed out");
  const r = b.list();
  assert.equal(r.source, "none");
  assert.deepEqual(r.rows, []);
  assert.equal(JSON.parse(fs.readFileSync(FAILED(b), "utf8")).failedAt, b.clock);
  b.clock += 9 * 60 * 1000;
  assert.equal(b.list().source, "none");
  assert.equal(b.calls, 2);
  b.clock += 2 * 60 * 1000;
  b.rows = OLD_ROWS;
  assert.equal(b.list().source, "fetched");
});
test("a successful listing removes nothing at the failure file's name", () => {
  const b = bench(OLD_ROWS);
  fs.mkdirSync(path.dirname(b.cacheFile), { recursive: true });
  fs.writeFileSync(FAILED(b), "not yours");
  assert.equal(b.list().source, "fetched");
  assert.equal(fs.readFileSync(FAILED(b), "utf8"), "not yours");
});
test("a failed or empty fetch with no earlier list gives none, and holds off for 10 minutes", () => {
  for (const bad of [new Error("refused"), []]) {
    const b = bench(bad);
    const r = b.list();
    assert.equal(r.source, "none");
    assert.deepEqual(r.rows, []);
    assert.ok(r.note);
    b.clock += 60 * 1000;
    assert.equal(b.list().source, "none");
    assert.equal(b.calls, 1);
  }
});
test("a damaged, oversize or wrong-shape file counts as none", () => {
  const good = { schema: "mc/agy-models-cache/v1", fetchedAt: T0, tool: TOOL, rows: TODAY_ROWS };
  const bodies = {
    damaged: "{ not json",
    oversize: JSON.stringify({ ...good, pad: "x".repeat(64 * 1024) }),
    schema: JSON.stringify({ ...good, schema: "other/v1" }),
    shape: JSON.stringify({ ...good, rows: "no" }),
    array: "[]",
  };
  for (const [label, body] of Object.entries(bodies)) {
    const b = bench();
    fs.mkdirSync(path.dirname(b.cacheFile), { recursive: true });
    fs.writeFileSync(b.cacheFile, body);
    assert.equal(b.list().source, "fetched", label);
    assert.equal(b.calls, 1, label);
  }
});
test("cached rows are checked again on read", () => {
  const b = bench();
  fs.mkdirSync(path.dirname(b.cacheFile), { recursive: true });
  const planted = [...TODAY_ROWS, { id: "Bad Id", displayName: "X" }, { id: "x", displayName: "a; rm -rf" }, null];
  fs.writeFileSync(b.cacheFile, JSON.stringify({ schema: "mc/agy-models-cache/v1", fetchedAt: T0, tool: TOOL, rows: planted }));
  assert.deepEqual(b.list().rows, TODAY_ROWS);
  assert.equal(b.calls, 0);
});
test("a cache that cannot be written does not stop the list; markStale with no file does nothing", () => {
  const blocked = path.join(dir, "a-file");
  fs.writeFileSync(blocked, "x");
  const b = bench();
  b.cacheFile = path.join(blocked, "agy-models.json");
  const r = b.list();
  assert.equal(r.source, "fetched");
  assert.deepEqual(r.rows, TODAY_ROWS);
  const none = path.join(dir, "no-such", "agy-models.json");
  names.markStale({ cacheFile: none });
  assert.equal(fs.existsSync(none), false);
});

function link(target, at, type) {
  try {
    fs.symlinkSync(target, at, type);
    return true;
  } catch (e) {
    process.stdout.write(`SKIP [agy-names.test] a link case: this process cannot create a ${type} link (${e.code})\n`);
    return false;
  }
}
const cacheDoc = (extra = {}) => ({ schema: "mc/agy-models-cache/v1", fetchedAt: T0, tool: TOOL, rows: TODAY_ROWS, lastFailureAt: null, staleMarked: false, ...extra });
function plant(file, extra) {
  const body = JSON.stringify(cacheDoc(extra));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return body;
}

test("a link at the cache path is not read, and its target is not written", () => {
  const b = bench(OLD_ROWS);
  const target = path.join(path.dirname(b.cacheFile), "elsewhere.json");
  const body = plant(target);
  if (!link(target, b.cacheFile, "file")) return;
  const r = b.list();
  assert.equal(r.source, "fetched");
  assert.equal(b.calls, 1);
  names.markStale({ cacheFile: b.cacheFile });
  assert.equal(fs.readFileSync(target, "utf8"), body);
});
test("a path that lstat calls something other than a regular file is not read", () => {
  const b = bench(OLD_ROWS);
  plant(b.cacheFile);
  const real = fs.lstatSync;
  fs.lstatSync = (p, ...rest) => (p === b.cacheFile ? { isFile: () => false, isSymbolicLink: () => true } : real(p, ...rest));
  try {
    assert.equal(b.list().source, "fetched");
  } finally {
    fs.lstatSync = real;
  }
});
test("an opened handle that is not a regular file is not read", () => {
  const b = bench(OLD_ROWS);
  plant(b.cacheFile);
  const real = fs.fstatSync;
  fs.fstatSync = () => ({ isFile: () => false });
  try {
    assert.equal(b.list().source, "fetched");
  } finally {
    fs.fstatSync = real;
  }
});
test("a folder at the cache path is no cache", () => {
  const b = bench();
  fs.mkdirSync(b.cacheFile, { recursive: true });
  assert.equal(b.list().source, "fetched");
  assert.deepEqual(fs.readdirSync(b.cacheFile), []);
});
if (process.platform === "win32") {
  process.stdout.write("SKIP [agy-names.test] the FIFO case: POSIX only\n");
} else {
  test("a FIFO at the cache path is no cache, and the read does not block", () => {
    const b = bench();
    fs.mkdirSync(path.dirname(b.cacheFile), { recursive: true });
    assert.equal(require("child_process").spawnSync("mkfifo", [b.cacheFile]).status, 0, "mkfifo");
    assert.equal(b.list().source, "fetched");
  });
}
test("nothing is written through a cache folder that is a link to another folder", () => {
  const b = bench();
  const other = path.join(path.dirname(b.cacheFile), "other");
  const linked = path.join(path.dirname(b.cacheFile), "linked");
  fs.mkdirSync(other, { recursive: true });
  if (!link(other, linked, "junction")) return;
  b.cacheFile = path.join(linked, "agy-models.json");
  const r = b.list();
  assert.equal(r.source, "fetched");
  assert.deepEqual(r.rows, TODAY_ROWS);
  assert.deepEqual(fs.readdirSync(other), [], "a write went through the link");
  const body = plant(path.join(other, "agy-models.json"));
  names.markStale({ cacheFile: b.cacheFile });
  assert.equal(fs.readFileSync(path.join(other, "agy-models.json"), "utf8"), body, "markStale wrote through the link");
  assert.deepEqual(fs.readdirSync(other), ["agy-models.json"]);
});
test("a missing normal folder is created and the cache written", () => {
  const b = bench();
  b.cacheFile = path.join(path.dirname(b.cacheFile), "a", "b", "agy-models.json");
  assert.equal(b.list().source, "fetched");
  assert.deepEqual(b.read().rows, TODAY_ROWS);
  names.markStale({ cacheFile: b.cacheFile });
  assert.equal(b.read().staleMarked, true);
});

function underLink(b) {
  const other = path.join(path.dirname(b.cacheFile), "other");
  const linked = path.join(path.dirname(b.cacheFile), "linked");
  fs.mkdirSync(other, { recursive: true });
  if (!link(other, linked, "junction")) return null;
  b.cacheFile = path.join(linked, "a", "b", "agy-models.json");
  return { other, real: path.join(other, "a", "b", "agy-models.json") };
}
test("a cache folder under a linked ancestor: nothing is created or written there", () => {
  const b = bench(OLD_ROWS);
  const at = underLink(b);
  if (!at) return;
  assert.equal(b.list().source, "fetched");
  names.markStale({ cacheFile: b.cacheFile });
  assert.deepEqual(fs.readdirSync(at.other), [], "a folder was created through the link");
});
test("a cache file reached through a linked ancestor is not read", () => {
  const b = bench(OLD_ROWS);
  const at = underLink(b);
  if (!at) return;
  const body = plant(at.real);
  const r = b.list();
  assert.equal(r.source, "fetched", "a cache that cannot be marked stale was used");
  assert.deepEqual(r.rows, OLD_ROWS);
  assert.equal(fs.readFileSync(at.real, "utf8"), body);
});
test("a normal folder: read, written, marked stale and fetched again", () => {
  const b = bench(OLD_ROWS);
  plant(b.cacheFile);
  assert.equal(b.list().source, "fresh");
  names.markStale({ cacheFile: b.cacheFile });
  assert.equal(b.read().staleMarked, true);
  const r = b.list();
  assert.equal(r.source, "fetched");
  assert.deepEqual(b.read().rows, OLD_ROWS);
  assert.equal(b.calls, 1);
});

function withFs(name, make, fn) {
  const real = fs[name];
  fs[name] = make(real);
  try {
    return fn();
  } finally {
    fs[name] = real;
  }
}
const refusal = (code) => Object.assign(new Error(`${code}: refused by the test`), { code });

test("a linked folder is refused without comparing path spellings", () => {
  const b = bench(OLD_ROWS);
  const other = path.join(path.dirname(b.cacheFile), "other");
  const linked = path.join(path.dirname(b.cacheFile), "linked");
  const body = plant(path.join(other, "agy-models.json"));
  if (!link(other, linked, "junction")) return;
  const real = fs.realpathSync.native;
  fs.realpathSync.native = (p) => String(p).toUpperCase();
  try {
    b.cacheFile = path.join(linked, "agy-models.json");
    assert.equal(b.list().source, "fetched", "read through the link");
    names.markStale({ cacheFile: b.cacheFile });
    b.cacheFile = path.join(linked, "a", "b", "agy-models.json");
    b.list();
    assert.deepEqual(fs.readdirSync(other), ["agy-models.json"], "created through the link");
    assert.equal(fs.readFileSync(path.join(other, "agy-models.json"), "utf8"), body, "written through the link");
  } finally {
    fs.realpathSync.native = real;
  }
});

test("a mark that cannot be renamed into place leaves no list to reuse", () => {
  const b = bench(OLD_ROWS);
  plant(b.cacheFile);
  assert.equal(b.list().source, "fresh");
  withFs("renameSync", (real) => (from, to) => {
    if (to === b.cacheFile) throw refusal("EPERM");
    return real(from, to);
  }, () => {
    names.markStale({ cacheFile: b.cacheFile });
    const r = b.list();
    assert.equal(r.source, "fetched", "the refused rows were used");
    assert.deepEqual(r.rows, OLD_ROWS);
  });
  assert.deepEqual(fs.readdirSync(path.dirname(b.cacheFile)).filter((n) => n.endsWith(".tmp")), []);
});
const noNewFiles = (b, fn) =>
  withFs("writeFileSync", (real) => (p, ...rest) => {
    if (String(p).startsWith(`${b.cacheFile}.`)) throw refusal("EACCES");
    return real(p, ...rest);
  }, fn);
test("a folder that refuses new files: a fresh saved list is not used", () => {
  const b = bench(OLD_ROWS);
  const body = plant(b.cacheFile);
  noNewFiles(b, () => {
    const r = b.list();
    assert.equal(r.source, "fetched", "a list that could not be marked was used");
    assert.deepEqual(r.rows, OLD_ROWS);
  });
  assert.equal(fs.readFileSync(b.cacheFile, "utf8"), body);
});
test("a folder that refuses new files: a failed listing gives no old rows, in the hold-off too", () => {
  for (const [label, extra, calls] of [
    ["fresh", {}, 1],
    ["old", { fetchedAt: T0 - 25 * HOUR }, 1],
    ["hold-off", {}, 0],
  ]) {
    const b = bench(new Error("timed out"));
    plant(b.cacheFile, extra);
    if (label === "hold-off") fs.writeFileSync(FAILED(b), failedDoc(T0));
    noNewFiles(b, () => {
      const r = b.list();
      assert.equal(r.source, "none", label);
      assert.deepEqual(r.rows, [], label);
      assert.equal(b.calls, calls, label);
    });
  }
});
function readOnly(b, fn) {
  fs.chmodSync(b.cacheFile, 0o444);
  try {
    return fn();
  } finally {
    if (fs.existsSync(b.cacheFile)) fs.chmodSync(b.cacheFile, 0o644);
  }
}
test("a read-only cache file: after markStale the refused rows are not used", () => {
  const b = bench(OLD_ROWS);
  plant(b.cacheFile);
  assert.equal(b.list().source, "fresh");
  readOnly(b, () => {
    names.markStale({ cacheFile: b.cacheFile });
    const r = b.list();
    assert.equal(r.source, "fetched", "the refused rows were used");
    assert.deepEqual(r.rows, OLD_ROWS);
  });
});
test("a read-only cache file is not reused, and is not rewritten to find that out", () => {
  const b = bench(new Error("timed out"));
  const body = plant(b.cacheFile);
  readOnly(b, () => {
    try {
      fs.accessSync(b.cacheFile, fs.constants.W_OK);
      process.stdout.write("SKIP [agy-names.test] the read-only case: this process can write a read-only file\n");
      return;
    } catch { }
    const r = b.list();
    assert.equal(r.source, "none");
    assert.deepEqual(r.rows, []);
    assert.equal(fs.readFileSync(b.cacheFile, "utf8"), body);
  });
});

const held = (b, fn) =>
  withFs("renameSync", (real) => (from, to) => {
    if (to === b.cacheFile) throw refusal("EPERM");
    return real(from, to);
  }, () =>
    withFs("rmSync", (real) => (p, ...rest) => {
      if (p === b.cacheFile) throw refusal("EBUSY");
      return real(p, ...rest);
    }, fn));
const REFUSED = (b) => `${b.cacheFile}.refused`;

test("a refused list that could be neither marked nor deleted is not used once the file is free again", () => {
  const b = bench(OLD_ROWS);
  const body = plant(b.cacheFile);
  assert.equal(b.list().source, "fresh");
  held(b, () => names.markStale({ cacheFile: b.cacheFile }));
  assert.equal(fs.readFileSync(b.cacheFile, "utf8"), body, "the held file was changed");
  b.clock += 1000;
  const r = b.list();
  assert.equal(r.source, "fetched", "the refused rows were used");
  assert.deepEqual(r.rows, OLD_ROWS);
  assert.equal(b.list().source, "fresh", "the newly fetched list is held back by the old refusal");
  assert.deepEqual(fs.readdirSync(path.dirname(b.cacheFile)).filter((n) => n.endsWith(".tmp")), []);
});
test("after a failed listing a refused list gives no old rows, 25 hours on too", () => {
  for (const [label, later] of [["at once", 1000], ["25 hours on", 25 * HOUR]]) {
    const b = bench(new Error("timed out"));
    plant(b.cacheFile);
    held(b, () => names.markStale({ cacheFile: b.cacheFile }));
    b.clock += later;
    const r = b.list();
    assert.equal(r.source, "none", label);
    assert.deepEqual(r.rows, [], label);
  }
});
test("when the refusal can be recorded nowhere, this process still does not reuse the list", () => {
  const b = bench(OLD_ROWS);
  plant(b.cacheFile);
  held(b, () => noNewFiles(b, () => names.markStale({ cacheFile: b.cacheFile })));
  assert.equal(fs.existsSync(REFUSED(b)), false);
  b.clock += 1000;
  assert.equal(b.list().source, "fetched", "the refused rows were used");
});
test("something at the refusal record's path that is no record: the saved list is not trusted", () => {
  for (const [label, put] of [
    ["damaged", (at) => fs.writeFileSync(at, "{ not json")],
    ["another shape", (at) => fs.writeFileSync(at, JSON.stringify({ schema: "other/v1", fetchedAt: T0 - HOUR }))],
    ["a folder", (at) => fs.mkdirSync(at)],
  ]) {
    const b = bench(OLD_ROWS);
    plant(b.cacheFile);
    put(REFUSED(b));
    assert.equal(b.list().source, "fetched", label);
  }
});
test("the refusal of an earlier list does not hold back a newer one", () => {
  const b = bench(OLD_ROWS);
  plant(b.cacheFile);
  fs.writeFileSync(REFUSED(b), JSON.stringify({ schema: "mc/agy-models-refused/v1", fetchedAt: T0 - HOUR }));
  assert.equal(b.list().source, "fresh");
  assert.equal(b.calls, 0);
});
test("a temp file that was already there is not removed, by the probe or by a write", () => {
  const b = bench(OLD_ROWS);
  plant(b.cacheFile);
  const FIXED = 1234567890123;
  const theirs = [`${b.cacheFile}.${process.pid}.${FIXED}.tmp`, `${REFUSED(b)}.${process.pid}.${FIXED}.tmp`];
  for (const f of theirs) fs.writeFileSync(f, "not yours");
  const realNow = Date.now;
  Date.now = () => FIXED;
  try {
    b.list();
    names.markStale({ cacheFile: b.cacheFile });
  } finally {
    Date.now = realNow;
  }
  for (const f of theirs) assert.equal(fs.readFileSync(f, "utf8"), "not yours", f);
});

test("a cache path with .. in it is read and written at its resolved place", () => {
  const b = bench(OLD_ROWS);
  const resolved = b.cacheFile;
  plant(resolved);
  b.cacheFile = [path.dirname(resolved), "absent", "..", "agy-models.json"].join(path.sep);
  const used = [];
  withFs("openSync", (real) => (p, ...rest) => { used.push(p); return real(p, ...rest); }, () => {
    withFs("renameSync", (real) => (from, to) => { used.push(to); return real(from, to); }, () => {
      assert.equal(b.list().source, "fresh");
      names.markStale({ cacheFile: b.cacheFile });
    });
  });
  assert.equal(JSON.parse(fs.readFileSync(resolved, "utf8")).staleMarked, true);
  assert.ok(used.includes(resolved), "the cache file was not used by its resolved path");
  assert.ok(!used.includes(b.cacheFile), "the path as given was used");
});

test("an old list from another agy binary is not used", () => {
  for (const tool of [{ ...TOOL, size: 11 }, { ...TOOL, mtimeMs: 6 }, { ...TOOL, path: "/other/agy" }, null]) {
    const b = bench(new Error("timed out"));
    plant(b.cacheFile);
    b.tool = tool;
    for (const call of ["the failed fetch", "within the hold-off"]) {
      const r = b.list();
      assert.equal(r.source, "none", `${call}: ${JSON.stringify(tool)}`);
      assert.deepEqual(r.rows, []);
      assert.ok(r.note);
    }
    assert.equal(b.calls, 1);
  }
});
test("an old list agy has refused (marked stale) is not used", () => {
  const b = bench(new Error("timed out"));
  plant(b.cacheFile, { staleMarked: true });
  for (const call of ["the failed fetch", "within the hold-off"]) {
    const r = b.list();
    assert.equal(r.source, "none", call);
    assert.deepEqual(r.rows, []);
  }
  assert.equal(b.calls, 1);
});
test("an old list from the same agy binary, not marked, is not used after a failed fetch either", () => {
  const b = bench(new Error("timed out"));
  plant(b.cacheFile);
  b.clock += 25 * HOUR;
  const r = b.list();
  assert.equal(r.source, "none");
  assert.deepEqual(r.rows, []);
});

const NOT_LISTED = "gemini-not-listed";
test("a failed listing with a fresh, unrefused list of the same tool gives no rows", () => {
  const b = bench(new Error("timed out"));
  plant(b.cacheFile);
  const r = b.list({ wantId: NOT_LISTED });
  assert.equal(r.source, "none");
  assert.deepEqual(r.rows, []);
  assert.ok(r.note);
  assert.equal(b.calls, 1);
});
test("inside the 10-minute hold-off: no fetch and no rows; after it, fetched again", () => {
  const b = bench(OLD_ROWS);
  plant(b.cacheFile);
  fs.writeFileSync(FAILED(b), failedDoc(T0));
  b.clock += 9 * 60 * 1000;
  const r = b.list({ wantId: NOT_LISTED });
  assert.equal(r.source, "none");
  assert.deepEqual(r.rows, []);
  assert.equal(b.calls, 0);
  b.clock += 2 * 60 * 1000;
  assert.equal(b.list({ wantId: NOT_LISTED }).source, "fetched");
  assert.equal(b.calls, 1);
});
test("a failed listing writes only the failure file: the list's bytes are unchanged", () => {
  const b = bench(new Error("timed out"));
  const body = plant(b.cacheFile, { fetchedAt: T0 - 25 * HOUR });
  b.list();
  assert.equal(fs.readFileSync(b.cacheFile, "utf8"), body);
  assert.deepEqual(JSON.parse(fs.readFileSync(FAILED(b), "utf8")), { schema: "mc/agy-models-failed/v1", failedAt: T0 });
  assert.deepEqual(fs.readdirSync(path.dirname(b.cacheFile)).sort(), ["agy-models.json", "agy-models.json.failed"]);
});
test("a missing, unreadable or malformed failure file means no hold-off", () => {
  const text = (body) => (at) => fs.writeFileSync(at, body);
  for (const [label, put] of [
    ["missing", () => {}],
    ["damaged", text("{ not json")],
    ["another shape", text(JSON.stringify({ schema: "other/v1", failedAt: T0 }))],
    ["no time", text(JSON.stringify({ schema: "mc/agy-models-failed/v1" }))],
    ["a time as text", text(failedDoc(String(T0)))],
    ["a number too large to hold", (at) => fs.writeFileSync(at, '{"schema":"mc/agy-models-failed/v1","failedAt":1e999}')],
    ["a folder", (at) => fs.mkdirSync(at)],
  ]) {
    const b = bench();
    fs.mkdirSync(path.dirname(b.cacheFile), { recursive: true });
    put(FAILED(b));
    assert.equal(b.list().source, "fetched", label);
  }
});
test("a mark made while another call's listing was failing stays, and the marked rows are not used", () => {
  const b = bench(OLD_ROWS);
  plant(b.cacheFile);
  const first = b.list({
    wantId: NOT_LISTED,
    fetch: () => {
      names.markStale({ cacheFile: b.cacheFile });
      throw new Error("timed out");
    },
  });
  assert.equal(b.read().staleMarked, true, "the failed listing rewrote the list");
  assert.equal(first.source, "none");
  const later = b.list();
  assert.equal(later.source, "none");
  assert.deepEqual(later.rows, []);
});

test("a list whose fetch time is not a finite number is no list, and servedList does not throw", () => {
  for (const [label, at] of [
    ["an object that cannot be read as text", '{"toString":1,"valueOf":1}'],
    ["an empty object", "{}"],
    ["a string", '"x"'],
    ["a number too large to hold", "1e999"],
    ["null", "null"],
  ]) {
    const b = bench(new Error("timed out"));
    const body = plant(b.cacheFile).replace(`"fetchedAt":${T0}`, `"fetchedAt":${at}`);
    fs.writeFileSync(b.cacheFile, body);
    const r = b.list();
    assert.equal(r.source, "none", label);
    assert.deepEqual(r.rows, [], label);
    names.markStale({ cacheFile: b.cacheFile });
    assert.equal(fs.readFileSync(b.cacheFile, "utf8"), body, label);
  }
});
test("a refusal record with no finite fetch time counts as a refusal", () => {
  for (const [label, extra] of [
    ["missing", {}],
    ["a string", { fetchedAt: String(T0) }],
    ["an object", { fetchedAt: {} }],
    ["null", { fetchedAt: null }],
  ]) {
    const b = bench(OLD_ROWS);
    plant(b.cacheFile);
    fs.writeFileSync(REFUSED(b), JSON.stringify({ schema: "mc/agy-models-refused/v1", ...extra }));
    assert.equal(b.list().source, "fetched", label);
  }
});
test("an error of its own never hands back saved rows", () => {
  const b = bench(OLD_ROWS);
  plant(b.cacheFile);
  const r = names.servedList({
    cacheFile: b.cacheFile,
    now: T0,
    toolStat: () => TOOL,
    get wantId() {
      throw new Error("broken");
    },
  });
  assert.equal(r.source, "none");
  assert.deepEqual(r.rows, []);
  assert.ok(r.note);
});

const safeSpawn = require("./safe-spawn");
const startSlot = require("./agy-start-slot");
function withKernel(answer, fn) {
  const real = { spawn: safeSpawn.safeSpawnSync, slot: startSlot.takeAgyStartSlot };
  const calls = [];
  safeSpawn.safeSpawnSync = (toolId, argv, opts) => {
    calls.push({ toolId, argv, opts });
    return answer();
  };
  startSlot.takeAgyStartSlot = () => { calls.push("slot"); return {}; };
  try {
    return fn(calls);
  } finally {
    safeSpawn.safeSpawnSync = real.spawn;
    startSlot.takeAgyStartSlot = real.slot;
  }
}

test("the default fetch takes the start slot, then runs `agy models` with a 15 s limit", () => {
  withKernel(() => ({ ok: true, stdout: tsv(TODAY_ROWS), stderr: "Fetching available models..." }), (calls) => {
    const r = names.servedList({ cacheFile: path.join(dir, "default-fetch.json"), toolStat: () => TOOL });
    assert.equal(r.source, "fetched");
    assert.deepEqual(r.rows, TODAY_ROWS);
    assert.equal(calls.length, 2);
    assert.equal(calls[0], "slot");
    assert.equal(calls[1].toolId, "agy");
    assert.deepEqual(calls[1].argv, ["models"]);
    assert.equal(calls[1].opts.timeoutMs, 15000);
  });
});

test("a failed listing writes no dispatch record, never calls the breaker and names no quota cause", () => {
  const { PATHS } = require("../hooks/lib/paths");
  const breaker = require("./provider-breaker");
  const temp = fs.mkdtempSync(path.join(dir, "records-"));
  const completions = path.join(temp, "dispatch-completions.jsonl");
  const deaths = path.join(temp, "dispatch-deaths.jsonl");
  fs.writeFileSync(completions, "before\n");
  fs.writeFileSync(deaths, "before\n");
  const savedPaths = { ...PATHS };
  Object.assign(PATHS, { runtime: temp, dispatchCompletionsFile: completions, dispatchDeathsFile: deaths });
  const breakerCalls = [];
  const savedBreaker = {};
  for (const [key, value] of Object.entries(breaker)) {
    if (typeof value !== "function") continue;
    savedBreaker[key] = value;
    breaker[key] = (...args) => { breakerCalls.push([key, args]); return false; };
  }
  try {
    const failuresSeen = [
      () => { throw new Error("spawn threw"); },
      () => ({ ok: false, reaped: true, reason: "timeout_reap", stdout: "", stderr: "429 quota exhausted" }),
      () => ({ ok: false, reaped: true, reason: "nonzero_exit", exitCode: 1, stdout: "", stderr: "RESOURCE_EXHAUSTED" }),
      () => ({ ok: false, reaped: false, reason: "tool_resolution_refused", stdout: "", stderr: "" }),
    ];
    for (const [i, answer] of failuresSeen.entries()) {
      withKernel(answer, () => {
        const r = names.servedList({ toolStat: () => TOOL, now: T0 + i * HOUR });
        assert.equal(r.source, "none");
        assert.deepEqual(Object.keys(r).sort(), ["note", "rows", "source"]);
        assert.ok(!/quota|exhaust|429|provider/i.test(r.note), r.note);
      });
    }
    assert.ok(fs.existsSync(path.join(temp, "agy-models.json.failed")), "the default cache files are under the runtime folder");
    assert.equal(fs.readFileSync(completions, "utf8"), "before\n");
    assert.equal(fs.readFileSync(deaths, "utf8"), "before\n");
    assert.deepEqual(fs.readdirSync(temp).sort(), ["agy-models.json.failed", "dispatch-completions.jsonl", "dispatch-deaths.jsonl"]);
    assert.deepEqual(breakerCalls, []);
  } finally {
    Object.assign(PATHS, savedPaths);
    Object.assign(breaker, savedBreaker);
  }
});

test("the security-reviewer chain is the same with the served list as without it, and holds no gpt-6.3-astra", () => {
  const resolve = require("./model-resolve");
  const signin = resolve.comboSignin({ claude: true, openai: true, antigravity: true });
  const chain = () =>
    resolve
      .resolveRole("security-reviewer", {
        channel: "cli",
        presetId: "default",
        manifestPath: path.join(dir, "no-project-layer.json"),
        signin,
        call: { promptChars: 0, needsWorkspace: false },
      })
      .chain.map((e) => `${e.provider}/${e.model}`);
  const EXPECTED = [
    "antigravity/gemini-4-neon-high",
    "antigravity/gemini-4-carbon-high",
    "openai/gpt-6.2-sol",
    "claude/claude-opus-5-6",
  ];
  assert.deepEqual(chain(), EXPECTED);
  for (const e of EXPECTED) catalog.agyModelName(e.split("/")[1], { served: TODAY_ROWS });
  assert.deepEqual(chain(), EXPECTED);
  assert.ok(!chain().some((e) => e.endsWith("/gpt-6.3-astra")));
});

fs.rmSync(dir, { recursive: true, force: true });
if (failures.length) {
  process.stderr.write(`FAIL [agy-names.test] ${failures.length} failure(s):\n${failures.map((f) => `  - ${f}`).join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`OK   [agy-names.test] ${passed} passed\n`);
