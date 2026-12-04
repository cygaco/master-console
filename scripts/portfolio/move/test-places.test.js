"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const tp = require("./test-places");

const realRegistry = path.join(tp.REAL_HOME, ".mc", "portfolio.json");
const shaOrNull = (f) => { try { return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"); } catch (e) { return null; } };

test("isolate sets every place for this process and returns the same for children", () => {
  const before = shaOrNull(realRegistry);
  const iso = tp.isolate();
  try {
    for (const k of ["MC_PORTFOLIO_REGISTRY", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "HOME", "USERPROFILE"]) {
      assert.strictEqual(process.env[k], iso.env[k], k);
      assert.ok(iso.env[k].startsWith(iso.root) || path.resolve(iso.env[k]).startsWith(path.resolve(iso.root)), k + " is under the temp root");
    }
    assert.notStrictEqual(path.resolve(os.homedir()).toLowerCase(), path.resolve(tp.REAL_HOME).toLowerCase());
    const out = require("child_process").spawnSync(process.execPath, ["-e", "console.log(require('os').homedir())"], { env: { ...process.env }, encoding: "utf8" });
    assert.strictEqual(path.resolve(out.stdout.trim()).toLowerCase(), path.resolve(iso.dirs.home).toLowerCase());
  } finally { iso.restore(); }
  assert.strictEqual(shaOrNull(realRegistry), before, "the real registry is untouched (read-only sha before and after)");
});

test("restore puts the environment back and removes the temp folders", () => {
  const prev = process.env.CODEX_HOME;
  const iso = tp.isolate();
  iso.restore();
  assert.strictEqual(process.env.CODEX_HOME, prev);
  assert.strictEqual(fs.existsSync(iso.root), false);
});

function withStandIn(fn) {
  const stand = fs.mkdtempSync(path.join(os.tmpdir(), "mv-stand-"));
  const prevHome = process.env.USERPROFILE;
  const prevHome2 = process.env.HOME;
  process.env.USERPROFILE = stand;
  process.env.HOME = stand;
  const key = require.resolve("./test-places");
  delete require.cache[key];
  let fresh;
  try { fresh = require("./test-places"); } finally {
    process.env.USERPROFILE = prevHome;
    if (prevHome2 === undefined) delete process.env.HOME; else process.env.HOME = prevHome2;
    delete require.cache[key];
    require("./test-places");
  }
  try {
    assert.strictEqual(path.resolve(fresh.REAL_HOME).toLowerCase(), path.resolve(stand).toLowerCase());
    fs.mkdirSync(path.join(stand, ".claude", "projects"), { recursive: true });
    fn(fresh, stand, path.join(stand, ".claude", "projects"));
  } finally { fs.rmSync(stand, { recursive: true, force: true }); }
}

test("leakGuard fails when the real registry file or records folder changes (proved on a stand-in home)", () => {
  withStandIn((fresh, stand) => {
    const guard = fresh.leakGuard();
    guard.check();
    const guard2 = fresh.leakGuard();
    fs.mkdirSync(path.join(stand, ".mc"), { recursive: true });
    fs.writeFileSync(path.join(stand, ".mc", "portfolio.json"), "{}");
    assert.throws(() => guard2.check(), /changed during a test/);
    const guard3 = fresh.leakGuard();
    fs.mkdirSync(path.join(stand, ".mc", "move-records"), { recursive: true });
    fs.writeFileSync(path.join(stand, ".mc", "move-records", "j.json"), "{}");
    assert.throws(() => guard3.check(), /changed during a test/);
  });
});

test("leakGuard ignores an unrelated new Claude projects entry", () => {
  withStandIn((fresh, stand, projects) => {
    fs.mkdirSync(path.join(projects, "C--work-someone-other-product"));
    const guard = fresh.leakGuard();
    fs.mkdirSync(path.join(projects, "C--work-someone-else-another-folder"));
    guard.check();
  });
});

test("leakGuard fails when an entry for a throwaway path is planted (before or after the guard starts)", () => {
  withStandIn((fresh, stand, projects) => {
    const planted = tp.dataName(path.join(os.tmpdir(), "mv-test-abc123", "proj"));
    const guard = fresh.leakGuard();
    fs.mkdirSync(path.join(projects, planted));
    assert.throws(() => guard.check(), /throwaway path/);
    fs.rmSync(path.join(projects, planted), { recursive: true });
    const iso = fresh.isolate();
    try {
      const guard2 = fresh.leakGuard();
      fs.mkdirSync(path.join(projects, tp.dataName(path.join(iso.root, "inner"))));
      assert.throws(() => guard2.check(), /throwaway path/);
    } finally { iso.restore(); }
    fs.mkdirSync(path.join(projects, planted));
    assert.throws(() => fresh.leakGuard().check(), /throwaway path/);
  });
});

test("leakGuard fails when a real Claude projects entry is removed", () => {
  withStandIn((fresh, stand, projects) => {
    fs.mkdirSync(path.join(projects, "C--work-someone-real-entry"));
    const guard = fresh.leakGuard();
    guard.check();
    fs.rmSync(path.join(projects, "C--work-someone-real-entry"), { recursive: true });
    assert.throws(() => guard.check(), /entry was removed/);
  });
});

test("the real registry file is unchanged after all of this (read-only sha)", () => {
  const g = tp.leakGuard();
  g.check();
});

test("hashTree sees a changed byte anywhere in a folder", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mv-h-"));
  try {
    fs.mkdirSync(path.join(d, "s"));
    fs.writeFileSync(path.join(d, "s", "f"), "a");
    const h = tp.hashTree(d);
    fs.writeFileSync(path.join(d, "s", "f"), "b");
    assert.notStrictEqual(tp.hashTree(d), h);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
