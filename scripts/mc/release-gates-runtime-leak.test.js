"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");

let fakeRoot = null;
const realExecSync = cp.execSync;
const realSpawnSync = cp.spawnSync;
function fixtureEnv(base = process.env) {
  const env = { ...base };
  for (const k of Object.keys(env)) if (/^GIT_/i.test(k)) delete env[k];
  return env;
}
cp.execSync = function routed(cmd, opts) {
  if (fakeRoot && typeof cmd === "string" && /^git\s/.test(cmd)) return realExecSync.call(this, cmd, { ...(opts || {}), cwd: fakeRoot, env: fixtureEnv(opts && opts.env) });
  return realExecSync.apply(this, arguments);
};
cp.spawnSync = function routed(cmd, args) {
  if (fakeRoot && Array.isArray(args) && typeof args[0] === "string" && args[0].endsWith("emit-drift-vs-published.js")) {
    return { status: 0, stdout: "{}", stderr: "" };
  }
  return realSpawnSync.apply(this, arguments);
};
const { run } = require("./release-gates.js");
const GATE = "runtime_leak_scan";
const ALL_GATES = [...fs.readFileSync(path.join(__dirname, "release-gates.js"), "utf8").matchAll(/\bgate\("([a-z0-9_]+)"/g)].map((m) => m[1]);

const repos = [];
test.afterEach(() => {
  for (const d of repos.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leak-gate-"));
  repos.push(dir);
  const git = (...a) => {
    const r = realSpawnSync("git", ["-C", dir, ...a], { encoding: "utf8", env: fixtureEnv() });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  const commit = (rel, body, msg) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
    git("add", "-f", rel);
    git("commit", "-q", "--no-verify", "-m", msg);
  };
  return { dir, git, commit };
}

function leakGate(dir) {
  fakeRoot = dir;
  try {
    return run({ skip: ALL_GATES.filter((g) => g !== GATE) }).results.find((r) => r.name === GATE);
  } finally {
    fakeRoot = null;
  }
}

test("RED: a runtime file added on the branch two commits back is a new leak and blocks the release", () => {
  const { dir, git, commit } = repo();
  commit("README.md", "x\n", "base");
  git("checkout", "-q", "-b", "lane");
  commit(".claude/runtime/handoff.md", "a session handoff\n", "adds a leak");
  commit("notes.md", "y\n", "a later commit");
  const r = leakGate(dir);
  assert.strictEqual(r.severity, "red", JSON.stringify(r));
  assert.deepStrictEqual(r.details, [".claude/runtime/handoff.md"]);
});

test("YELLOW: the same file already on the trunk before the branch is pre-existing, not blocking", () => {
  const { dir, git, commit } = repo();
  commit(".claude/runtime/handoff.md", "a session handoff\n", "old leak on main");
  git("checkout", "-q", "-b", "lane");
  commit("notes.md", "y\n", "branch work");
  const r = leakGate(dir);
  assert.strictEqual(r.severity, "yellow", JSON.stringify(r));
});

test("RED: on the trunk itself, a runtime file added by the last commit is a new leak", () => {
  const { dir, commit } = repo();
  commit("README.md", "x\n", "base");
  commit(".claude/.last-checkpoint", "x\n", "adds a leak on main");
  const r = leakGate(dir);
  assert.strictEqual(r.severity, "red", JSON.stringify(r));
});

test("GREEN: no runtime file tracked", () => {
  const { dir, commit } = repo();
  commit("README.md", "x\n", "base");
  const r = leakGate(dir);
  assert.strictEqual(r.severity, "green", JSON.stringify(r));
});
