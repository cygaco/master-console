"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { alreadyFirst, registerFirst, unregister } = require("./install-hook");

const OLD = { type: "command", command: 'node "$CLAUDE_PROJECT_DIR/scripts/hooks/authorization-gate.js"' };
const NEW = { type: "command", command: "node", args: ["${CLAUDE_PROJECT_DIR}/scripts/hooks/authorization-gate.js"] };
const OTHER = { type: "command", command: "node", args: ["${CLAUDE_PROJECT_DIR}/scripts/hooks/merge-guard.js"] };
const NEAR = { type: "command", command: 'node  "$CLAUDE_PROJECT_DIR/scripts/hooks/authorization-gate.js"' };

test("register puts the exec entry first and keeps the others in order", () => {
  const chain = { matcher: "Bash", hooks: [OTHER] };
  assert.strictEqual(registerFirst(chain), true);
  assert.deepStrictEqual(chain.hooks, [NEW, OTHER]);
});

test("an exec entry that is already first changes nothing", () => {
  const chain = { matcher: "Bash", hooks: [{ ...NEW }, OTHER] };
  assert.strictEqual(alreadyFirst(chain), true);
  assert.strictEqual(registerFirst(chain), false);
  assert.deepStrictEqual(chain.hooks, [NEW, OTHER]);
});

test("an earlier shell-form entry is replaced, never kept next to the new one", () => {
  const chain = { matcher: "Bash", hooks: [OTHER, { ...OLD }] };
  assert.strictEqual(registerFirst(chain), true);
  assert.deepStrictEqual(chain.hooks, [NEW, OTHER]);
  const both = { matcher: "Bash", hooks: [{ ...NEW }, OTHER, { ...OLD }] };
  assert.strictEqual(registerFirst(both), true);
  assert.deepStrictEqual(both.hooks, [NEW, OTHER]);
});

test("a near-miss of the old string is not the gate entry", () => {
  const chain = { matcher: "Bash", hooks: [{ ...NEAR }] };
  registerFirst(chain);
  assert.deepStrictEqual(chain.hooks, [NEW, NEAR]);
  assert.strictEqual(unregister(chain), true);
  assert.deepStrictEqual(chain.hooks, [NEAR]);
});

test("unregister removes both forms and leaves the rest", () => {
  const chain = { matcher: "Bash", hooks: [{ ...NEW }, OTHER, { ...OLD }] };
  assert.strictEqual(unregister(chain), true);
  assert.deepStrictEqual(chain.hooks, [OTHER]);
  assert.strictEqual(unregister(chain), false);
});

test("the command writes the exec entry first in a settings file and a second run changes nothing", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-turbo-hook-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, ".claude"));
  const file = path.join(dir, ".claude", "settings.json");
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [
    { matcher: "Bash", hooks: [OTHER, OLD] }, { matcher: "Edit|Write", hooks: [OTHER] },
  ] } }));
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir, HOME: dir, USERPROFILE: dir };
  const run = () => spawnSync(process.execPath, [path.join(__dirname, "install-hook.js")], { encoding: "utf8", env });
  assert.strictEqual(run().status, 0);
  const first = fs.readFileSync(file, "utf8");
  for (const b of JSON.parse(first).hooks.PreToolUse) assert.deepStrictEqual(b.hooks, [NEW, OTHER]);
  assert.strictEqual(run().status, 0);
  assert.strictEqual(fs.readFileSync(file, "utf8"), first);
});
