"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const COMMANDS = path.join(REPO, ".claude", "commands");
const ALLOWED_FILES = new Set(["session/turbo.md", "mode/adhoc.md"]);
const NEGATION = /\b(do not|don't|never|blocked|excluded|warns?)\b/i;
const RUN_IN_BLOCK = /node\s+-e\s+["']/;
const RUN_INLINE = /`node\s+-e\s+["'][^`]*`|\$\(node\s+-e\s/;

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : e.name.endsWith(".md") ? [full] : [];
  });
}

function offenders(text) {
  const bad = [];
  let fenced = false;
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return;
    }
    const hit = fenced ? RUN_IN_BLOCK.test(line) : RUN_INLINE.test(line) && !NEGATION.test(line);
    if (hit) bad.push(`${i + 1}: ${line.trim().slice(0, 100)}`);
  });
  return bad;
}

test("no command text tells the agent to run node -e", () => {
  const found = [];
  for (const file of walk(COMMANDS)) {
    const rel = path.relative(COMMANDS, file).split(path.sep).join("/");
    if (ALLOWED_FILES.has(rel)) continue;
    for (const b of offenders(fs.readFileSync(file, "utf8"))) found.push(`${rel}:${b}`);
  }
  assert.deepEqual(found, []);
});

test("the check itself sees a block line and an inline command", () => {
  assert.equal(offenders("```bash\nnode -e \"1\"\n```").length, 1);
  assert.equal(offenders("Run `node -e \"1\"` now").length, 1);
  assert.equal(offenders("Do NOT run `node -e \"1\"`").length, 0);
  assert.equal(offenders("```\nnode -e fs.write blocked\n```").length, 0);
});

test("the qa commands pass the findings as a double-quoted shell variable, as before", () => {
  for (const [rel, variable] of [["qa/audit.md", "findings_json"], ["qa/check.md", "finding_json"]]) {
    const text = fs.readFileSync(path.join(COMMANDS, rel), "utf8");
    assert.ok(text.includes(`--json "\${${variable}}"`), `${rel} should pass "\${${variable}}"`);
    assert.ok(!/--json '<finding/.test(text), `${rel} still puts the findings in a single-quoted argument`);
  }
});
