"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { writeProductSettings } = require("./scaffold-core");
const { LEGACY_FRAMEWORK_COMMANDS, hookEntryText } = require("../hooks/lib/hook-entry");

const ROOT = path.resolve(__dirname, "..", "..");
const SETTINGS = ".claude/settings.json";

function project(t, settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-hook-form-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  if (settings) fs.writeFileSync(path.join(dir, SETTINGS), JSON.stringify(settings, null, 2));
  return dir;
}
function write(dir) {
  const lines = [];
  writeProductSettings({ target: dir, mcRoot: ROOT, log: (s, m) => lines.push(`${s} ${m}`) });
  return lines;
}
const read = (dir) => JSON.parse(fs.readFileSync(path.join(dir, SETTINGS), "utf8"));
const entries = (s) => Object.values(s.hooks).flatMap((bl) => bl.flatMap((b) => b.hooks));

test("a fresh write holds only exec entries and a second run adds nothing", (t) => {
  const dir = project(t);
  write(dir);
  const first = fs.readFileSync(path.join(dir, SETTINGS), "utf8");
  const all = entries(JSON.parse(first));
  assert.strictEqual(all.length, 24);
  for (const h of all) {
    assert.strictEqual(h.command, "node");
    assert.match(h.args[0], /^\$\{CLAUDE_PROJECT_DIR\}\/scripts\/hooks\/[\w-]+\.js$/);
  }
  write(dir);
  assert.strictEqual(fs.readFileSync(path.join(dir, SETTINGS), "utf8"), first);
});

test("earlier framework entries are converted in place; the user's hooks stay as they were", (t) => {
  const legacy = (c) => ({ type: "command", command: c });
  const userShell = { type: "command", command: 'node "$CLAUDE_PROJECT_DIR/tools/mine.js"' };
  const userExec = { type: "command", command: "node", args: ["tools/mine2.js"] };
  const nearMiss = { type: "command", command: LEGACY_FRAMEWORK_COMMANDS[0].replace("node ", "node  ") };
  const bash = LEGACY_FRAMEWORK_COMMANDS.filter((c) => /merge-guard|memory-guard|framework-manifest-guard/.test(c));
  assert.ok(bash.length >= 3);
  const settings = {
    hooks: {
      PreToolUse: [{ matcher: "Bash", hooks: [userShell, ...bash.map(legacy), userExec, nearMiss] }],
    },
  };
  const dir = project(t, settings);
  const lines = write(dir);
  const out = read(dir);
  const block = out.hooks.PreToolUse.find((b) => b.matcher === "Bash");
  assert.deepStrictEqual(block.hooks[0], userShell);
  assert.deepStrictEqual(block.hooks[4], userExec);
  assert.deepStrictEqual(block.hooks[5], nearMiss);
  const texts = block.hooks.map(hookEntryText);
  assert.strictEqual(new Set(texts).size, texts.length, "duplicate entries");
  for (const h of entries(out)) if (h !== userShell && h !== nearMiss && !h.args?.[0]?.includes("mine2")) {
    if (h.command !== userShell.command && h.command !== nearMiss.command) assert.strictEqual(h.command, "node");
  }
  for (const s of ["merge-guard", "memory-guard", "framework-manifest-guard"]) {
    assert.ok(lines.some((l) => l.includes("updated an earlier framework hook: scripts/hooks/" + s + ".js")), s);
  }
  assert.ok(lines.some((l) => l.includes("tools/mine.js") && l.includes("will not run on Windows without Git Bash")), lines.join("\n"));
  assert.deepStrictEqual(userShell.command, block.hooks[0].command);
});

test("a converted entry that duplicates an exec entry in its block is removed", (t) => {
  const c = LEGACY_FRAMEWORK_COMMANDS.find((x) => x.includes("merge-guard"));
  const dir = project(t, { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: c }, { type: "command", command: c }] }] } });
  write(dir);
  const block = read(dir).hooks.PreToolUse.find((b) => b.matcher === "Bash");
  assert.strictEqual(block.hooks.filter((h) => hookEntryText(h).includes("merge-guard")).length, 1);
});

test("a converted entry that carries keys the other entry lacks is kept and named", (t) => {
  const c = LEGACY_FRAMEWORK_COMMANDS.find((x) => x.includes("merge-guard"));
  const withTimeout = { type: "command", command: "node", args: ["${CLAUDE_PROJECT_DIR}/scripts/hooks/merge-guard.js"], timeout: 5 };
  const dir = project(t, { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [withTimeout, { type: "command", command: c, onFailure: "block" }] }] } });
  const lines = write(dir);
  const block = read(dir).hooks.PreToolUse.find((b) => b.matcher === "Bash");
  const found = block.hooks.filter((h) => hookEntryText(h).includes("merge-guard"));
  assert.strictEqual(found.length, 2);
  assert.ok(found.some((h) => h.onFailure === "block" && h.command === "node"), "the converted entry keeps its own key");
  assert.ok(found.some((h) => h.timeout === 5));
  assert.ok(lines.some((l) => l.includes("merge-guard") && l.includes("kept")), lines.join("\n"));
});
