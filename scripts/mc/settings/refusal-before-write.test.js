"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { compile } = require("./compile.js");
const { execHookEntry } = require("../../hooks/lib/hook-entry.js");

const LOCAL = ".claude/settings.local.json";
const SETTINGS = ".claude/settings.json";
const ex = (name) => execHookEntry(`scripts/hooks/${name}.js`);
const legacyCmd = (name) => `node "$CLAUDE_PROJECT_DIR/scripts/hooks/${name}.js"`;
const DEFAULTS = {
  env: { FRAMEWORK_KEY: "1" },
  hooks: { PreToolUse: [{ matcher: "Edit|Write", hooks: [ex("secret-guard")] }] },
};
const LOCAL_WITH_EARLIER_HOOK =
  JSON.stringify(
    { model: "opus", hooks: { PreToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: legacyCmd("secret-guard") }] }] } },
    null,
    2,
  ) + "\n";

function project(t, { local = LOCAL_WITH_EARLIER_HOOK, own = false } = {}) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "mc-refuse-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, "project");
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(dir, "_mc/settings"), { recursive: true });
  fs.writeFileSync(path.join(dir, "_mc/settings/defaults.json"), JSON.stringify(DEFAULTS, null, 2));
  const first = compile({ root: dir, noCarry: true });
  assert.ok(first.ok, first.error);
  if (own) {
    const s = JSON.parse(fs.readFileSync(path.join(dir, SETTINGS), "utf8"));
    s.env.MY_KEY = "mine";
    fs.writeFileSync(path.join(dir, SETTINGS), JSON.stringify(s, null, 2) + "\n");
  }
  if (local !== null) fs.writeFileSync(path.join(dir, LOCAL), local);
  return dir;
}
const bytes = (dir, rel) => fs.readFileSync(path.join(dir, rel));
const backups = (dir) => {
  const base = path.join(dir, ".mc-backup");
  return fs.existsSync(base) && fs.statSync(base).isDirectory() ? fs.readdirSync(base) : [];
};
const apply = (dir, extra = {}) => compile({ root: dir, updateLocalHooks: true, ...extra });

test("a number that would change on rewrite refuses before an earlier framework hook is converted", (t) => {
  const text = LOCAL_WITH_EARLIER_HOOK.replace('"model"', '"big": 12345678901234567890,\n  "model"');
  const dir = project(t, { local: text, own: true });
  const before = bytes(dir, LOCAL);
  const r = apply(dir);
  assert.strictEqual(r.code, 3, JSON.stringify(r));
  assert.ok(bytes(dir, LOCAL).equals(before), "settings.local.json changed");
  assert.deepStrictEqual(backups(dir), []);
});

test("an unreadable settings file to carry from refuses before an earlier framework hook is converted", (t) => {
  const dir = project(t);
  const bad = path.join(path.dirname(dir), "own-from.json");
  fs.writeFileSync(bad, "{ not json");
  const before = bytes(dir, LOCAL);
  const r = apply(dir, { ownFrom: bad });
  assert.strictEqual(r.code, 3, JSON.stringify(r));
  assert.ok(bytes(dir, LOCAL).equals(before), "settings.local.json changed");
  assert.deepStrictEqual(backups(dir), []);
});

test("a settings.json that is not valid JSON refuses before an earlier framework hook is converted", (t) => {
  const dir = project(t);
  fs.writeFileSync(path.join(dir, SETTINGS), "{ broken");
  const before = bytes(dir, LOCAL);
  const r = apply(dir);
  assert.strictEqual(r.code, 3, JSON.stringify(r));
  assert.ok(bytes(dir, LOCAL).equals(before), "settings.local.json changed");
  assert.deepStrictEqual(backups(dir), []);
});

test("the report never says settings.local.json was not changed when its bytes changed", (t) => {
  const dir = project(t, { own: true });
  fs.writeFileSync(path.join(dir, ".mc-backup"), "not a folder");
  const before = bytes(dir, LOCAL);
  const r = apply(dir);
  const lines = ((r.report && r.report.localLayer) || []).join("\n") + "\n" + (r.error || "");
  const changed = !bytes(dir, LOCAL).equals(before);
  assert.ok(!(/was not changed/.test(lines) && changed), `said not changed, but it changed:\n${lines}`);
  assert.ok(!changed, "settings.local.json was rewritten with no copy saved");
});

test("a carry whose write fails part-way leaves the old settings.local.json readable and a copy on disk", (t) => {
  const dir = project(t, { local: JSON.stringify({ model: "opus" }, null, 2) + "\n", own: true });
  const before = bytes(dir, LOCAL);
  const real = fs.writeFileSync;
  fs.writeFileSync = function (file, ...rest) {
    const name = typeof file === "string" ? path.basename(file) : null;
    if (typeof file === "number" || (name && name.includes("settings.local.json"))) {
      if (typeof file === "string") real.call(fs, file, "");
      const e = new Error("no space left on device");
      e.code = "ENOSPC";
      throw e;
    }
    return real.call(fs, file, ...rest);
  };
  let r;
  try {
    r = compile({ root: dir });
  } finally {
    fs.writeFileSync = real;
  }
  assert.strictEqual(r.ok, false);
  assert.ok(bytes(dir, LOCAL).equals(before), "the old settings.local.json did not survive");
  const base = path.join(dir, ".mc-backup");
  const stamps = fs.existsSync(base) ? fs.readdirSync(base) : [];
  assert.strictEqual(stamps.length, 1, "no copy on disk");
  assert.ok(fs.readFileSync(path.join(base, stamps[0], LOCAL)).equals(before));
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, ".claude")).sort(), ["settings.json", "settings.local.json"]);
});

test("a carry saves a copy first and replaces settings.local.json whole", (t) => {
  const dir = project(t, { local: JSON.stringify({ model: "opus" }, null, 2) + "\n", own: true });
  const before = bytes(dir, LOCAL);
  const r = compile({ root: dir });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(JSON.parse(bytes(dir, LOCAL)).env.MY_KEY, "mine");
  const base = path.join(dir, ".mc-backup");
  const stamps = fs.readdirSync(base);
  assert.ok(fs.readFileSync(path.join(base, stamps[0], LOCAL)).equals(before));
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, ".claude")).sort(), ["settings.json", "settings.local.json"]);
});

function withFdWriteFailing(fn) {
  const real = fs.writeFileSync;
  fs.writeFileSync = function (file, ...rest) {
    if (typeof file === "number") {
      const e = new Error("no space left on device");
      e.code = "ENOSPC";
      throw e;
    }
    return real.call(fs, file, ...rest);
  };
  try {
    return fn();
  } finally {
    fs.writeFileSync = real;
  }
}

test("a carry write that fails after the hook conversion says settings.local.json was already changed and names the copy taken before it", (t) => {
  const dir = project(t, { own: true });
  const before = bytes(dir, LOCAL);
  const r = withFdWriteFailing(() => apply(dir));
  assert.strictEqual(r.ok, false);
  assert.ok(!bytes(dir, LOCAL).equals(before), "the conversion should have rewritten settings.local.json");
  const saved = (r.report && r.report.localLayer ? r.report.localLayer : []).join("\n");
  const m = /Saved a copy of settings\.local\.json at (\S+)/.exec(saved);
  assert.ok(m, `the report does not name the copy taken before the conversion: ${JSON.stringify(r.report)}`);
  assert.ok(fs.readFileSync(path.join(dir, m[1])).equals(before), "that copy is not the file from before the run");
  assert.match(r.error, /already changed by the hook conversion/);
  assert.ok(r.error.includes(m[1]), `the error does not name ${m[1]}: ${r.error}`);
  assert.doesNotMatch(r.error, /left as they are|was not changed/);
});

test("a copy for the carry that fails after the hook conversion says settings.local.json was already changed and names the first copy", (t) => {
  const dir = project(t, { own: true });
  const before = bytes(dir, LOCAL);
  const real = fs.copyFileSync;
  let calls = 0;
  fs.copyFileSync = function (...a) {
    if (++calls >= 2) {
      const e = new Error("resource busy");
      e.code = "EBUSY";
      throw e;
    }
    return real.apply(fs, a);
  };
  let r;
  try {
    r = apply(dir);
  } finally {
    fs.copyFileSync = real;
  }
  assert.strictEqual(r.ok, false);
  assert.ok(!bytes(dir, LOCAL).equals(before), "the conversion should have rewritten settings.local.json");
  const m = /Saved a copy of settings\.local\.json at (\S+)/.exec(((r.report && r.report.localLayer) || []).join("\n"));
  assert.ok(m, `the report does not name the first copy: ${JSON.stringify(r.report)}`);
  assert.match(r.error, /already changed by the hook conversion/);
  assert.ok(r.error.includes(m[1]), r.error);
  assert.doesNotMatch(r.error, /left as they are/);
});

test("a failed replace and a failed removal of the temp file name the temp file left behind", (t) => {
  const dir = project(t, { local: JSON.stringify({ model: "opus" }, null, 2) + "\n", own: true });
  const realRename = fs.renameSync;
  const realUnlink = fs.unlinkSync;
  fs.renameSync = function (from, to) {
    if (String(to).endsWith("settings.local.json")) {
      const e = new Error("resource busy");
      e.code = "EBUSY";
      throw e;
    }
    return realRename.call(fs, from, to);
  };
  fs.unlinkSync = function (p) {
    if (/settings\.local\.json\.tmp-/.test(String(p))) {
      const e = new Error("operation not permitted");
      e.code = "EPERM";
      throw e;
    }
    return realUnlink.call(fs, p);
  };
  let r;
  try {
    r = compile({ root: dir });
  } finally {
    fs.renameSync = realRename;
    fs.unlinkSync = realUnlink;
  }
  assert.strictEqual(r.ok, false);
  const left = fs.readdirSync(path.join(dir, ".claude")).filter((n) => /\.tmp-/.test(n));
  assert.strictEqual(left.length, 1, "expected one temp file left behind");
  assert.ok(r.error.includes(left[0]), `the error does not name ${left[0]}: ${r.error}`);
});

test("two copies of settings.local.json in one run within the same millisecond both succeed", (t) => {
  const dir = project(t, { own: true });
  const before = bytes(dir, LOCAL);
  const realIso = Date.prototype.toISOString;
  Date.prototype.toISOString = function () {
    return "2026-01-01T00:00:00.000Z";
  };
  let r;
  try {
    r = apply(dir);
  } finally {
    Date.prototype.toISOString = realIso;
  }
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(JSON.parse(bytes(dir, LOCAL)).env.MY_KEY, "mine");
  const base = path.join(dir, ".mc-backup");
  const copies = fs.readdirSync(base).map((s) => fs.readFileSync(path.join(base, s, LOCAL)));
  assert.strictEqual(copies.length, 2);
  assert.ok(copies.some((c) => c.equals(before)), "the copy from before the run is missing");
});

test("with the carry off, an unreadable out file refuses before the hook conversion writes settings.local.json", (t) => {
  const dir = project(t);
  fs.writeFileSync(path.join(dir, SETTINGS), "{ broken");
  const before = bytes(dir, LOCAL);
  const r = apply(dir, { noCarry: true });
  assert.strictEqual(r.code, 3, JSON.stringify(r));
  assert.ok(bytes(dir, LOCAL).equals(before), "settings.local.json changed");
  assert.deepStrictEqual(backups(dir), []);
});
