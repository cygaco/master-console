#!/usr/bin/env node
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const APPLY = path.join(__dirname, "apply.js");

function fixture(initial) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-day2-"));
  const project = path.join(root, "project");
  const home = path.join(root, "home");
  fs.mkdirSync(path.join(project, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  const settings = path.join(project, ".claude", "settings.json");
  fs.writeFileSync(settings, JSON.stringify(initial, null, 2) + "\n");
  spawnSync("git", ["init", "-q"], { cwd: project });
  const run = (...args) =>
    spawnSync(process.execPath, [APPLY, ...args], {
      cwd: project,
      env: { ...process.env, CLAUDE_PROJECT_DIR: project, HOME: home, USERPROFILE: home },
      encoding: "utf8",
      windowsHide: true,
    });
  const authPath = path.join(project, ".claude", "runtime", "authorization.json");
  const readSettings = () => JSON.parse(fs.readFileSync(settings, "utf8"));
  const writeSettings = (o) => fs.writeFileSync(settings, JSON.stringify(o, null, 2) + "\n");
  const expire = () => {
    const a = JSON.parse(fs.readFileSync(authPath, "utf8"));
    a.expires_at = new Date(Date.now() - 3600 * 1000).toISOString();
    fs.writeFileSync(authPath, JSON.stringify(a, null, 2));
  };
  return { root, run, authPath, readSettings, writeSettings, expire, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const ARGS = ["--scope", "manifest-edit", "--ttl", "60m"];
const OLD_LINES = ["Edit(.claude/manifest.json)", "Write(.claude/manifest.json)"];

test("an expired grant re-applied with the same arguments succeeds with a fresh snapshot", () => {
  const f = fixture({ permissions: { allow: ["Bash(ls)"] } });
  try {
    assert.strictEqual(f.run(...ARGS).status, 0);
    f.expire();
    const r = f.run(...ARGS);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /taken \(first apply this session\)/);
    const auth = JSON.parse(fs.readFileSync(f.authPath, "utf8"));
    assert.ok(new Date(auth.expires_at).getTime() > Date.now());
    for (const l of OLD_LINES) assert.ok(f.readSettings().permissions.allow.includes(l));
  } finally {
    f.cleanup();
  }
});

test("taking back an expired grant keeps the person's own later edit and names the removed lines", () => {
  const f = fixture({ permissions: { allow: ["Bash(ls)"] } });
  try {
    assert.strictEqual(f.run("--scope", "manifest-edit,worktree-ops").status, 0);
    const s = f.readSettings();
    s.permissions.allow.push("Bash(echo mine)");
    s.myOwnKey = true;
    f.writeSettings(s);
    f.expire();
    const r = f.run(...ARGS);
    assert.strictEqual(r.status, 0, r.stderr);
    const allow = f.readSettings().permissions.allow;
    assert.ok(allow.includes("Bash(echo mine)"));
    assert.ok(allow.includes("Bash(ls)"));
    assert.strictEqual(f.readSettings().myOwnKey, true);
    assert.ok(!allow.some((p) => p.startsWith("Bash(git worktree")), "old grant's lines are gone");
    for (const l of OLD_LINES) assert.ok(allow.includes(l), "new grant's lines present");
    assert.match(r.stdout, /removed lines:.*git worktree add/);
  } finally {
    f.cleanup();
  }
});

test("a grant that has not expired still refuses a widening re-apply and names /turbo --off", () => {
  const f = fixture({});
  try {
    assert.strictEqual(f.run(...ARGS).status, 0);
    const r = f.run("--scope", "manifest-edit,worktree-ops", "--ttl", "60m");
    assert.strictEqual(r.status, 4);
    assert.match(r.stderr, /\/turbo --off/);
    assert.match(r.stderr, /--attest/);
  } finally {
    f.cleanup();
  }
});

test("--off on the second day leaves the settings as they were before that day's grant plus the person's edit", () => {
  const f = fixture({ permissions: { allow: ["Bash(ls)"] } });
  try {
    assert.strictEqual(f.run(...ARGS).status, 0);
    const s = f.readSettings();
    s.permissions.allow.push("Bash(echo mine)");
    f.writeSettings(s);
    f.expire();
    assert.strictEqual(f.run(...ARGS).status, 0);
    assert.strictEqual(f.run("--off").status, 0);
    assert.deepStrictEqual(f.readSettings(), { permissions: { allow: ["Bash(ls)", "Bash(echo mine)"] } });
  } finally {
    f.cleanup();
  }
});

test("an empty-allow settings file goes back to having no permissions key", () => {
  const f = fixture({ other: 1 });
  try {
    assert.strictEqual(f.run(...ARGS).status, 0);
    f.expire();
    const r = f.run("--scope", "worktree-ops");
    assert.strictEqual(r.status, 0, r.stderr);
    const allow = f.readSettings().permissions.allow;
    assert.ok(!allow.includes(OLD_LINES[0]));
  } finally {
    f.cleanup();
  }
});

test("the take-back output names each removed line and does not claim every edit was kept", () => {
  const f = fixture({ permissions: { allow: ["Bash(ls)"] } });
  try {
    assert.strictEqual(f.run(...ARGS).status, 0);
    f.expire();
    const r = f.run("--scope", "worktree-ops");
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /removed lines:.*Edit\(\.claude\/manifest\.json\)/);
    assert.match(r.stdout, /if you had added any of these yourself, add them back/i);
    assert.doesNotMatch(r.stdout, /edits to the settings file were kept/);
  } finally {
    f.cleanup();
  }
});

test("a deny or ask rule with the same text as an old grant line is never removed", () => {
  const f = fixture({ permissions: { allow: ["Bash(ls)"] } });
  try {
    assert.strictEqual(f.run(...ARGS).status, 0);
    const s = f.readSettings();
    s.permissions.deny = [OLD_LINES[0]];
    s.permissions.ask = [OLD_LINES[1]];
    f.writeSettings(s);
    f.expire();
    assert.strictEqual(f.run("--scope", "worktree-ops").status, 0);
    const after = f.readSettings();
    assert.deepStrictEqual(after.permissions.deny, [OLD_LINES[0]]);
    assert.deepStrictEqual(after.permissions.ask, [OLD_LINES[1]]);
  } finally {
    f.cleanup();
  }
});

test("with no snapshot the old grant cannot be taken back: refused, nothing written", () => {
  const f = fixture({ permissions: { allow: ["Bash(ls)"] } });
  try {
    assert.strictEqual(f.run(...ARGS).status, 0);
    const snap = path.join(path.dirname(f.authPath), "settings-pre-turbo.json");
    assert.ok(fs.existsSync(snap), "a snapshot file exists after the first apply");
    fs.rmSync(snap);
    f.expire();
    const before = fs.readFileSync(f.authPath, "utf8");
    const settingsBefore = JSON.stringify(f.readSettings());
    const r = f.run("--scope", "worktree-ops");
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /The earlier grant's lines could not be taken back automatically: .*Run \/turbo --off first\./);
    assert.strictEqual(fs.readFileSync(f.authPath, "utf8"), before);
    assert.strictEqual(JSON.stringify(f.readSettings()), settingsBefore);
    assert.doesNotMatch(r.stdout, /taken back/);
  } finally {
    f.cleanup();
  }
});

for (const [label, value] of [
  ["a boolean", true],
  ["a number", 4102444800000],
  ["a malformed string", "not-a-date"],
  ["missing", undefined],
]) {
  test(`an expiry that is ${label} leaves the grant active`, () => {
    const f = fixture({ permissions: { allow: ["Bash(ls)"] } });
    try {
      assert.strictEqual(f.run(...ARGS).status, 0);
      const a = JSON.parse(fs.readFileSync(f.authPath, "utf8"));
      if (value === undefined) delete a.expires_at;
      else a.expires_at = value;
      fs.writeFileSync(f.authPath, JSON.stringify(a, null, 2));
      const r = f.run("--scope", "manifest-edit,worktree-ops", "--ttl", "60m");
      assert.strictEqual(r.status, 4, r.stderr);
      assert.match(r.stderr, /\/turbo --off/);
      assert.doesNotMatch(r.stdout, /taken back/);
      assert.strictEqual(f.run("--off").status, 0);
    } finally {
      f.cleanup();
    }
  });
}

test("a rule the person added again, with the same text as a grant line, survives the take-back", () => {
  const f = fixture({ permissions: { allow: ["Bash(ls)"] } });
  try {
    assert.strictEqual(f.run(...ARGS).status, 0);
    const s = f.readSettings();
    s.permissions.allow.push(OLD_LINES[0]);
    f.writeSettings(s);
    assert.strictEqual(f.readSettings().permissions.allow.filter((p) => p === OLD_LINES[0]).length, 2);
    f.expire();
    const r = f.run("--scope", "worktree-ops");
    assert.strictEqual(r.status, 0, r.stderr);
    const allow = f.readSettings().permissions.allow;
    assert.strictEqual(allow.filter((p) => p === OLD_LINES[0]).length, 1, "the person's copy stays");
    assert.strictEqual(allow.filter((p) => p === OLD_LINES[1]).length, 0);
  } finally {
    f.cleanup();
  }
});

test("a rule the person added again survives when the new grant adds the same rule", () => {
  const f = fixture({ permissions: { allow: ["Bash(ls)"] } });
  try {
    assert.strictEqual(f.run(...ARGS).status, 0);
    const s = f.readSettings();
    s.permissions.allow.push(OLD_LINES[0]);
    f.writeSettings(s);
    f.expire();
    const r = f.run(...ARGS);
    assert.strictEqual(r.status, 0, r.stderr);
    const n = f.readSettings().permissions.allow.filter((p) => p === OLD_LINES[0]).length;
    assert.ok(n >= 1 && n <= 2, `one from the person, plus at most the new grant's own (got ${n})`);
  } finally {
    f.cleanup();
  }
});
