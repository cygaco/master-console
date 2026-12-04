#!/usr/bin/env node
"use strict";

const assert = require("assert");
const { assertArgs, claudeSettingsNeedsNative } = require("./safe-spawn");

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.error(`  FAIL ${name}\n       ${e && e.message ? e.message : e}`);
  }
}

const check = (value, tool = "claude") => assertArgs(tool, ["-p", "--agent", "builder", "--settings", value]);
const perms = (p) => JSON.stringify({ permissions: p });

test("admitted: allow, deny and ask, with shell characters inside the rules", () => {
  const v = perms({ allow: ["Bash(git *)", "Edit(./**)", 'Bash(echo "a & b | c; $d" > e %f% !g!)'], deny: ["Read(./.env)"], ask: [] });
  assert.deepStrictEqual(check(v), { ok: true, violations: [] });
});

const REFUSED = {
  "an absolute path": "C:\\p\\settings.json",
  "a relative path": "settings.json",
  "a UNC path": "\\\\host\\share\\settings.json",
  "a hooks key": JSON.stringify({ permissions: {}, hooks: {} }),
  "an env key": JSON.stringify({ env: { A: "1" } }),
  "a defaultMode key": JSON.stringify({ permissions: {}, defaultMode: "bypassPermissions" }),
  "a model key": JSON.stringify({ permissions: {}, model: "m" }),
  "permissions.defaultMode": perms({ defaultMode: "bypassPermissions" }),
  "permissions.additionalDirectories": perms({ additionalDirectories: ["/"] }),
  "a non-array list": perms({ allow: "Bash(git *)" }),
  "a non-string entry": perms({ allow: [1] }),
  "an entry with NUL": perms({ allow: ["a\u0000b"] }),
  "a raw NUL": perms({ allow: [] }) + "\u0000",
  "an oversize value": perms({ allow: ["x".repeat(16000)] }),
  "no permissions key": "{}",
  "permissions that is not an object": JSON.stringify({ permissions: [] }),
  "a repeated key": '{"permissions":{"allow":["a"]},"permissions":{"allow":[]}}',
};
for (const [label, value] of Object.entries(REFUSED)) {
  test(`refused: ${label}`, () => assert.strictEqual(check(value).ok, false));
}
test("refused: --settings given twice", () => {
  const v = perms({ allow: [] });
  assert.strictEqual(assertArgs("claude", ["--settings", v, "--settings", v]).ok, false);
});
test("refused: --settings with no value, and the = form", () => {
  assert.strictEqual(assertArgs("claude", ["--settings"]).ok, false);
  assert.strictEqual(assertArgs("claude", [`--settings=${perms({})}`]).ok, false);
});
test("every other argument keeps the metacharacter check", () => {
  assert.strictEqual(assertArgs("claude", ["--model", "a&b", "--settings", perms({})]).ok, false);
});
test("no other tool takes this value", () => assert.strictEqual(check(perms({ allow: [] }), "codex").ok, false));
test("a command-shim claude is never handed --settings; a native one is", () => {
  const args = ["--settings", perms({})];
  assert.strictEqual(claudeSettingsNeedsNative("claude", args, { kind: "cmd-shim" }), true);
  assert.strictEqual(claudeSettingsNeedsNative("claude", args, { kind: "native" }), false);
  assert.strictEqual(claudeSettingsNeedsNative("claude", ["-p"], { kind: "cmd-shim" }), false);
});

console.log(`\nsafe-spawn-settings.test.js — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
