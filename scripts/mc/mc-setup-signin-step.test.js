"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const SETUP = path.join(ROOT, "scripts", "mc-setup.js");
const SKIP = fs.existsSync(SETUP) ? false : "scripts/mc-setup.js is not here (the installer is not part of a product)";
const SKIP_LINE = /sign-in check skipped/;

function project(t, name) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `mc-signin-step-${name}-`));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  fs.mkdirSync(path.join(home, "AppData", "Roaming"), { recursive: true });
  fs.mkdirSync(path.join(home, "AppData", "Local"), { recursive: true });
  const dir = path.join(base, "project");
  fs.mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: dir, windowsHide: true });
  const sys = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32") : "/usr/bin";
  const gitDir = (() => {
    const name = process.platform === "win32" ? "git.exe" : "git";
    const first = String(process.env.PATH || "")
      .split(path.delimiter)
      .filter(Boolean)
      .find((dir) => fs.existsSync(path.join(dir, name)));
    return first || null;
  })();
  const bare = [sys, path.dirname(process.execPath), gitDir].filter(Boolean).join(path.delimiter);
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    CLAUDE_PROJECT_DIR: dir,
    PATH: bare,
    Path: bare,
  };
  return { dir, env, record: path.join(dir, ".claude", "runtime", "model-signin.json") };
}

function install(p, env) {
  return spawnSync(process.execPath, [SETUP, p.dir, "-y"], { env, encoding: "utf8", timeout: 300000, windowsHide: true });
}

const without = (env, ...keys) => {
  const e = { ...env };
  for (const k of keys) delete e[k];
  return e;
};

test("this test file itself runs under Node's test mark (the fact the installer keys on)", () => {
  assert.ok(process.env.NODE_TEST_CONTEXT, "NODE_TEST_CONTEXT is not set in a test process");
});

test("under a test runner the installer skips the sign-in check: it says so and writes no sign-in record", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = project(t, "under-test");
  const r = install(p, without(p.env, "MC_SETUP_SIGNIN"));
  assert.strictEqual(r.status, 0, (r.stdout + r.stderr).slice(-1500));
  assert.match(r.stdout, SKIP_LINE);
  assert.match(r.stdout, /under a test runner/);
  assert.strictEqual(fs.existsSync(p.record), false, "a sign-in record was written: the check ran");
});

test("MC_SETUP_SIGNIN=skip skips it outside a test runner too", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = project(t, "by-request");
  const r = install(p, { ...without(p.env, "NODE_TEST_CONTEXT"), MC_SETUP_SIGNIN: "skip" });
  assert.strictEqual(r.status, 0, (r.stdout + r.stderr).slice(-1500));
  assert.match(r.stdout, SKIP_LINE);
  assert.match(r.stdout, /MC_SETUP_SIGNIN=skip/);
  assert.strictEqual(fs.existsSync(p.record), false, "a sign-in record was written: the check ran");
});

test("outside a test runner the check runs as before (here none of the three tools can be found, so nothing is started)", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = project(t, "plain");
  const r = install(p, without(p.env, "NODE_TEST_CONTEXT", "MC_SETUP_SIGNIN"));
  assert.strictEqual(r.status, 0, (r.stdout + r.stderr).slice(-1500));
  assert.doesNotMatch(r.stdout, SKIP_LINE);
  assert.strictEqual(fs.existsSync(p.record), true, "no sign-in record: the check did not run");
  const rec = JSON.parse(fs.readFileSync(p.record, "utf8"));
  for (const k of ["claude", "openai", "antigravity"]) {
    assert.strictEqual(rec.providers[k].signedIn, false, `${k}: a tool was found in an environment that holds none`);
  }
});

test("MC_SETUP_SIGNIN=live runs the check under a test runner (same environment: nothing can be found)", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = project(t, "live");
  const r = install(p, { ...p.env, MC_SETUP_SIGNIN: "live" });
  assert.strictEqual(r.status, 0, (r.stdout + r.stderr).slice(-1500));
  assert.doesNotMatch(r.stdout, SKIP_LINE);
  assert.strictEqual(fs.existsSync(p.record), true, "no sign-in record: the check did not run");
});

test("a project file cannot switch off the sign-in check", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = project(t, "project-file");
  const claudeDir = path.join(p.dir, ".claude");
  fs.mkdirSync(claudeDir, { recursive: true });
  const envBlock = JSON.stringify({ env: { MC_SETUP_SIGNIN: "skip" } }, null, 2);
  fs.writeFileSync(path.join(claudeDir, "settings.json"), envBlock);
  fs.writeFileSync(path.join(claudeDir, "settings.local.json"), envBlock);
  fs.writeFileSync(path.join(p.dir, ".env"), "MC_SETUP_SIGNIN=skip\n");
  fs.writeFileSync(path.join(p.dir, ".env.local"), "MC_SETUP_SIGNIN=skip\n");
  const r = install(p, without(p.env, "NODE_TEST_CONTEXT", "MC_SETUP_SIGNIN"));
  assert.strictEqual(r.status, 0, (r.stdout + r.stderr).slice(-1500));
  assert.doesNotMatch(r.stdout, SKIP_LINE);
  assert.strictEqual(fs.existsSync(p.record), true, "no sign-in record: a project file switched the check off");
});
