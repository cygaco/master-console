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
