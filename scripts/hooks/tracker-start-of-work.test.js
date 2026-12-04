const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const HOOK = path.join(__dirname, "tracker-start-of-work.js");

function run(root) {
  return spawnSync(process.execPath, [HOOK], {
    cwd: root,
    input: JSON.stringify({ source: "startup" }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    encoding: "utf8",
    timeout: 60000,
  });
}

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-sow-"));
  fs.cpSync(path.join(__dirname, "..", "trackers"), path.join(root, "scripts", "trackers"), { recursive: true });
  fs.cpSync(__dirname, path.join(root, "scripts", "hooks"), { recursive: true });
  return root;
}

test("a project with no TRACKER.md gets exit 0 and no alarm", () => {
  const root = project();
  try {
    const r = run(root);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(!/VALIDATION FAILED/.test(r.stdout + r.stderr), r.stdout);
    assert.ok(/No TRACKER\.md/.test(r.stdout), "one calm line is expected");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a broken TRACKER.md is still reported", () => {
  const root = project();
  try {
    fs.writeFileSync(path.join(root, "TRACKER.md"), "# Tracker\n");
    const r = run(root);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(/VALIDATION FAILED/.test(r.stdout), r.stdout);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
