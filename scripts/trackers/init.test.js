"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const TRACKER_FILE_CHECKS = ["required-paths", "work-log-session-id", "definition-drift"];

function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "trackers-init-"));
  fs.cpSync(path.join(REPO, "trackers", "templates"), path.join(root, "trackers", "templates"), { recursive: true });
  const lib = ["tool-path", "mode-lifecycle", "paths", "paths.generated"].map((n) => `scripts/hooks/lib/${n}.js`);
  for (const rel of ["scripts/trackers/init.js", "scripts/trackers/validate.js", "scripts/sprint/project-root.js", ...lib]) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.copyFileSync(path.join(REPO, rel), path.join(root, rel));
  }
  fs.writeFileSync(path.join(root, "ROADMAP.md"), "# Roadmap\n\n## Epics\n\n_none yet_\n");
  return root;
}

function runScript(root, script, args) {
  return spawnSync(process.execPath, [path.join(root, "scripts", "trackers", script), ...args], {
    cwd: root,
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    encoding: "utf8",
  });
}

function validate(root) {
  const r = runScript(root, "validate.js", ["--json"]);
  const parsed = JSON.parse(r.stdout);
  return { status: r.status, checks: Object.fromEntries(parsed.checks.map((c) => [c.check, c.status])) };
}

function snapshot(root) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(root, p)] = fs.readFileSync(p, "utf8");
    }
  };
  walk(root);
  return out;
}

test("init creates the tracker files and the tracker-file checks then pass", () => {
  const root = makeProject();
  try {
    const before = validate(root);
    for (const name of TRACKER_FILE_CHECKS) assert.equal(before.checks[name], "FAIL", `${name} should fail before init`);

    const init = runScript(root, "init.js", ["--root", root]);
    assert.equal(init.status, 0, init.stderr);

    const after = validate(root);
    for (const name of TRACKER_FILE_CHECKS) assert.equal(after.checks[name], "PASS", `${name} should pass after init`);
    assert.ok(fs.existsSync(path.join(root, "TRACKER.md")));
    assert.ok(fs.existsSync(path.join(root, "UNTRACKED_WORK.md")));
    assert.match(fs.readFileSync(path.join(root, "ROADMAP.md"), "utf8"), /_none yet_/, "the existing roadmap is left alone");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a second init writes nothing", () => {
  const root = makeProject();
  try {
    assert.equal(runScript(root, "init.js", ["--root", root]).status, 0);
    const first = snapshot(root);
    const again = runScript(root, "init.js", ["--root", root]);
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(snapshot(root), first);
    assert.doesNotMatch(again.stdout, /^\s+(write|mkdir)\s/m);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("apply sends its progress lines to the writer it is given, not stdout", () => {
  const { plan, apply } = require("./init");
  const root = makeProject();
  try {
    const lines = [];
    apply(plan(root, false).actions, false, (s) => lines.push(s));
    assert.ok(lines.length > 0);
    assert.ok(fs.existsSync(path.join(root, "TRACKER.md")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the validator self-test passes", () => {
  const r = spawnSync(process.execPath, [path.join(REPO, "scripts", "trackers", "validate.js"), "--selftest"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
