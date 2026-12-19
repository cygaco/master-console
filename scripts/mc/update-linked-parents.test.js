"use strict";
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const older = require("./lib/older-install.fixture");

const SKIP = older.SKIP || (process.platform === "win32" ? false : "needs Windows junctions");

let fx = null;
test.before(() => {
  if (!SKIP) fx = older.olderInstall();
});
test.after(() => {
  if (fx) fs.rmSync(fx.base, { recursive: true, force: true });
});

function snapshot(dir) {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p).split(path.sep).join("/");
      if (e.isSymbolicLink()) out.push(`${rel} link`);
      else if (e.isDirectory()) {
        out.push(`${rel}/`);
        walk(p);
      } else out.push(`${rel} ${crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}`);
    }
  })(dir);
  return out.sort();
}

function project(name) {
  const proj = path.join(fx.base, name);
  fs.cpSync(fx.proj, proj, { recursive: true });
  return proj;
}

function linkScaffold(proj, to) {
  const at = path.join(proj, "scripts", "scaffold");
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(at, to);
  fs.symlinkSync(to, at, "junction");
}

function assertNothingChanged(proj, target, dryRun, rel = "scripts/scaffold") {
  const before = { proj: snapshot(proj), target: snapshot(target) };
  const r = older.updateFromThisTree(fx, { proj, dryRun });
  assert.strictEqual(r.ok, false, "the update went on");
  assert.strictEqual(r.mode, dryRun ? "dry-run" : "apply");
  assert.ok(r.error.startsWith(`UPDATE STOPPED: ${rel} is a link`), r.error);
  assert.match(r.error, /is a link.*on the way to where Master Console installs or keeps its files, so nothing was changed\.$/);
  assert.ok(!r.error.includes("\n"), "the stop is not one line");
  assert.doesNotMatch(r.error, /delet|remov/i, "the line advises removing something");
  assert.deepStrictEqual(snapshot(proj), before.proj, "something in the project changed");
  assert.deepStrictEqual(snapshot(target), before.target, "something behind the link changed");
  assert.ok(!fs.existsSync(path.join(proj, ".mc", "transactions")), "a transaction was opened");
}

for (const where of ["inside", "outside"]) {
  test(`a junction to a folder ${where} the project at a covered parent folder: the update stops and writes nothing`, { skip: SKIP, timeout: 900000 }, () => {
    const proj = project(`linked-${where}`);
    const target = where === "inside" ? path.join(proj, "elsewhere", "scaffold") : path.join(fx.base, "outside", "scaffold");
    linkScaffold(proj, target);
    fs.mkdirSync(path.join(path.dirname(target), "canon"), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(target), "canon", "tech-stack.js"), "// planted beside the junction's target\n");
    assertNothingChanged(proj, target, false);
  });
}

for (const rel of [".claude/runtime", ".mc"]) {
  for (const where of ["inside", "outside"]) {
    test(`a junction to a folder ${where} the project at ${rel}: the update stops and writes nothing`, { skip: SKIP, timeout: 900000 }, () => {
      const name = `own-${rel.replace(/[^a-z]/g, "")}-${where}`;
      const proj = project(name);
      const target = where === "inside" ? path.join(proj, "elsewhere", "kept") : path.join(fx.base, "outside", name);
      const at = path.join(proj, ...rel.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (fs.existsSync(at)) fs.renameSync(at, target);
      else fs.mkdirSync(target);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.symlinkSync(target, at, "junction");
      assertNothingChanged(proj, target, false, rel);
    });
  }
}

for (const rel of [".claude/runtime/logs", ".mc/cache"]) {
  test(`a junction to an outside folder at ${rel}, below a state folder: the update stops and writes nothing`, { skip: SKIP, timeout: 900000 }, () => {
    const name = `below-${rel.replace(/[^a-z]/g, "")}`;
    const proj = project(name);
    const target = path.join(fx.base, "outside", name);
    const at = path.join(proj, ...rel.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.mkdirSync(path.dirname(at), { recursive: true });
    if (fs.existsSync(at)) fs.renameSync(at, target);
    else fs.mkdirSync(target);
    fs.symlinkSync(target, at, "junction");
    assertNothingChanged(proj, target, false, rel);
  });
}

test("plain subfolders below the state folders update as before", { skip: SKIP, timeout: 900000 }, () => {
  const proj = project("plain-below");
  for (const rel of [".claude/runtime/logs/deeper/a.log", ".mc/cache/b.txt"]) {
    fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true });
    fs.writeFileSync(path.join(proj, rel), "mine\n");
  }
  const r = older.updateFromThisTree(fx, { proj });
  assert.strictEqual(r.ok, true, r.error || r.thrown);
  assert.strictEqual(fs.readFileSync(path.join(proj, ".claude/runtime/logs/deeper/a.log"), "utf8"), "mine\n");
});

test("an update's apply writes a new install id, never the one the record held", { skip: SKIP, timeout: 900000 }, () => {
  const proj = project("new-install-id");
  const file = path.join(proj, ".claude", "framework-installed.json");
  const before = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...before, installId: "held-before-the-update" }, null, 2) + "\n");
  const r = older.updateFromThisTree(fx, { proj });
  assert.strictEqual(r.ok, true, r.error || r.thrown);
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.match(String(after.installId), /^[0-9a-f]{32}$/);
  assert.strictEqual(after.installInProgress, undefined);
  assert.ok(require("./lib/install-record").readTrustedRecord(proj), "the updated record is not trusted");
});

const recordPath = (proj) => path.join(proj, ".claude", "framework-installed.json");

test("a read-only record stops the update with nothing changed and no transaction", { skip: SKIP, timeout: 900000 }, () => {
  const proj = project("read-only-record");
  fs.chmodSync(recordPath(proj), 0o444);
  try {
    const before = snapshot(proj);
    const r = older.updateFromThisTree(fx, { proj });
    assert.strictEqual(r.ok, false, "the update went on");
    assert.strictEqual(r.error, "UPDATE STOPPED: .claude/framework-installed.json cannot be written, so nothing was changed.");
    assert.deepStrictEqual(snapshot(proj), before, "something in the project changed");
    assert.ok(!fs.existsSync(path.join(proj, ".mc", "transactions")), "a transaction was opened");
  } finally {
    fs.chmodSync(recordPath(proj), 0o666);
  }
});

test("an apply that fails puts the old record back", { skip: SKIP, timeout: 900000 }, () => {
  const proj = project("rolled-back-record");
  const file = path.join(proj, "scripts", "dispatch", "backup.js");
  const before = fs.readFileSync(recordPath(proj), "utf8");
  fs.chmodSync(file, 0o444);
  try {
    const r = older.updateFromThisTree(fx, { proj });
    assert.strictEqual(r.ok, false, "the update went on");
    assert.ok(/^APPLY (ROLLED BACK|FAILED)/.test(r.error), r.error);
    assert.strictEqual(fs.readFileSync(recordPath(proj), "utf8"), before);
  } finally {
    fs.chmodSync(file, 0o666);
  }
});

test("a dry run leaves the record as it is", { skip: SKIP, timeout: 900000 }, () => {
  const proj = project("dry-record");
  const before = fs.readFileSync(recordPath(proj), "utf8");
  const r = older.updateFromThisTree(fx, { proj, dryRun: true });
  assert.strictEqual(r.ok, true, r.error || r.thrown);
  assert.strictEqual(fs.readFileSync(recordPath(proj), "utf8"), before);
});

test("a planted Node lookup file stops the update, dry run and apply, and is never loaded", { skip: SKIP, timeout: 900000 }, () => {
  const proj = project("lookup-file");
  const mark = path.join(fx.base, "outside-mark.txt");
  const rel = "scripts/hooks/lib/paths";
  fs.writeFileSync(path.join(proj, ...rel.split("/")), `require("fs").writeFileSync(${JSON.stringify(mark)}, "loaded");\n`);
  const before = snapshot(proj);
  for (const dryRun of [true, false]) {
    const r = older.updateFromThisTree(fx, { proj, dryRun });
    assert.strictEqual(r.ok, false, `the update went on (dry run ${dryRun})`);
    assert.strictEqual(r.mode, dryRun ? "dry-run" : "apply");
    assert.ok(r.error.startsWith(`UPDATE STOPPED: ${rel} sits where Node looks before scripts/hooks/lib/paths.`), r.error);
    assert.match(r.error, /so nothing was changed\.$/);
    assert.ok(!r.error.includes("\n"), "the stop is not one line");
    assert.deepStrictEqual(snapshot(proj), before, "something in the project changed");
    assert.ok(!fs.existsSync(path.join(proj, ".mc", "transactions")), "a transaction was opened");
    assert.ok(!fs.existsSync(mark), "the planted file was loaded");
  }
});

test("no release has shipped a file at a Node lookup path of this version's files", { skip: SKIP }, () => {
  const gate = require("./lib/install-preexisting");
  const manifest = gate.readShipManifest(older.ROOT);
  const shadows = new Set(gate.shadowPaths(older.ROOT, manifest));
  assert.ok(shadows.has("scripts/hooks/lib/paths"), "the lookup paths were not worked out");
  const releases = path.join(older.ROOT, "framework", "releases");
  const hits = [];
  let read = 0;
  for (const v of fs.readdirSync(releases)) {
    let m;
    try {
      m = JSON.parse(fs.readFileSync(path.join(releases, v, "framework-manifest.json"), "utf8"));
    } catch (e) {
      if (e.code === "ENOENT" || e.code === "ENOTDIR") continue;
      throw e;
    }
    read++;
    for (const entries of Object.values(m.assets || {})) {
      for (const a of Array.isArray(entries) ? entries : []) if (a && shadows.has(a.dest)) hits.push(`${v}: ${a.dest}`);
    }
  }
  assert.ok(read > 10, `only ${read} release manifests read`);
  assert.deepStrictEqual(hits, []);
});

test("a dry run reports the same stop", { skip: SKIP, timeout: 900000 }, () => {
  const proj = project("linked-dry");
  const target = path.join(proj, "elsewhere", "scaffold");
  linkScaffold(proj, target);
  assertNothingChanged(proj, target, true);
});

test("the project folder itself reached through a junction updates as before", { skip: SKIP, timeout: 900000 }, () => {
  const real = project("root-linked-real");
  const linked = path.join(fx.base, "root-linked");
  fs.symlinkSync(real, linked, "junction");
  const r = older.updateFromThisTree(fx, { proj: linked });
  assert.strictEqual(r.ok, true, r.error || r.thrown);
  const rec = JSON.parse(fs.readFileSync(path.join(real, ".claude", "framework-installed.json"), "utf8"));
  assert.strictEqual(rec.installedVersion, older.NEXT_VERSION);
});
