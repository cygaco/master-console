"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { askFirstAllow } = require("./sets.js");
const { writeProductSettings } = require("../scaffold-core.js");

const REPO = path.resolve(__dirname, "..", "..", "..");

const SEED = "scripts/public-repo/seeds/.claude/settings.json";
for (const rel of ["_mc/settings/defaults.json", SEED].filter((r) => r !== SEED || fs.existsSync(path.join(REPO, r)))) {
  test(`${rel}: allows exactly the ask-first list and sets no defaultMode`, () => {
    const text = fs.readFileSync(path.join(REPO, rel), "utf8");
    assert.deepEqual(JSON.parse(text).permissions.allow, askFirstAllow());
    assert.ok(!text.includes('"defaultMode"'));
  });
}

test("the install's first settings write on an empty project allows exactly the ask-first list", (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "mc-first-write-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  writeProductSettings({ target, mcRoot: REPO, log: () => {} });
  const text = fs.readFileSync(path.join(target, ".claude", "settings.json"), "utf8");
  assert.deepEqual(JSON.parse(text).permissions.allow, askFirstAllow());
  assert.ok(!text.includes('"defaultMode"'));
});
