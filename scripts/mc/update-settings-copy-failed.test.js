"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const UPDATE = path.join(REPO, "scripts", "mc", "update.js");
const COMPILE = path.join(REPO, "scripts", "mc", "settings", "compile.js");

function settingsLeftEntry(arg) {
  const src = fs.readFileSync(UPDATE, "utf8");
  const m = /function settingsLeftEntry\(stderr\) \{[\s\S]*?\n\}/.exec(src);
  return new Function(`${m[0]}; return settingsLeftEntry;`)()(arg);
}

test("a compile that cannot save its copy: the update names the copy failure, not an unreadable file", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mc-copy-failed-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, ".claude", "settings.json");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(
    out,
    JSON.stringify({ permissions: { allow: ["Bash(git restore *)"] }, _compiledBy: "mc/settings-compiler/v1", _defaultsSha: "0".repeat(64) }, null, 2) + "\n",
  );
  fs.writeFileSync(path.join(root, ".mc-backup"), "a file where the folder would go\n");
  const before = fs.readFileSync(out, "utf8");
  const cr = spawnSync(
    process.execPath,
    [COMPILE, "--json", "--root", root, "--defaults", path.join(REPO, "_mc", "settings", "defaults.json"), "--local", path.join(root, ".claude", "settings.local.json"), "--out", out],
    { cwd: root, env: { ...process.env, CLAUDE_PROJECT_DIR: root }, encoding: "utf8" },
  );
  assert.equal(cr.status, 3, cr.stdout + cr.stderr);
  assert.equal(fs.readFileSync(out, "utf8"), before);
  const compiled = JSON.parse(cr.stdout);
  const entry = settingsLeftEntry(compiled && compiled.error ? compiled : cr.stderr);
  assert.doesNotMatch(entry.reason, /JSON object/);
  assert.match(entry.reason, /a copy of it could not be saved/);
  assert.ok(entry.reason.includes(compiled.copyError), entry.reason);
  assert.equal(entry.kind, "copy");
  assert.equal(entry.file, ".claude/settings.json");
});

test("an exit-3 reason that is not recognised is quoted from the script's own line", () => {
  const entry = settingsLeftEntry("compile: something nobody planned for happened\n");
  assert.equal(entry.kind, "other");
  assert.ok(entry.reason.includes("something nobody planned for happened"), entry.reason);
  assert.doesNotMatch(entry.reason, /JSON object/);
});

test("update.js no longer asserts a cause it cannot know", () => {
  const src = fs.readFileSync(UPDATE, "utf8");
  assert.ok(!src.includes("could not be read as a JSON object"));
  assert.ok(!src.includes("with nothing in it changed"));
});
