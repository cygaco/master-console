#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { readConfirmed } = require("./confirmed-settings");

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

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "confirmed-settings-"));
process.on("exit", () => fs.rmSync(scratch, { recursive: true, force: true }));
let n = 0;
function root(shared, local) {
  const r = path.join(scratch, `r${++n}`);
  fs.mkdirSync(path.join(r, ".claude"), { recursive: true });
  const put = (name, v) => {
    if (v !== undefined) fs.writeFileSync(path.join(r, ".claude", name), typeof v === "string" ? v : JSON.stringify(v));
  };
  put("settings.json", shared);
  put("settings.local.json", local);
  return r;
}
const NONE = { allow: [], deny: [], ask: [] };

test("union of both files, in order, without duplicates", () => {
  const r = root(
    { permissions: { allow: ["a", "b", "a"], deny: ["d1"], ask: ["q1"] } },
    { permissions: { allow: ["c", "b"], deny: ["d2", "d1"], ask: ["q2"] } },
  );
  assert.deepStrictEqual(readConfirmed(r), { allow: ["a", "b", "c"], deny: ["d1", "d2"], ask: ["q1", "q2"] });
});
test("an absent file contributes nothing", () => {
  assert.deepStrictEqual(readConfirmed(root(undefined, undefined)), NONE);
  assert.deepStrictEqual(readConfirmed(root(undefined, { permissions: { deny: ["d"] } })), { ...NONE, deny: ["d"] });
  assert.deepStrictEqual(readConfirmed(root({ permissions: { allow: ["a"] } })), { ...NONE, allow: ["a"] });
});
test("nothing but the three rule lists is carried", () => {
  const r = root({
    hooks: { Stop: [] },
    env: { X: "1" },
    model: "m",
    permissions: { allow: ["a"], defaultMode: "bypassPermissions", additionalDirectories: ["/"] },
  });
  assert.deepStrictEqual(readConfirmed(r), { ...NONE, allow: ["a"] });
});
test("a malformed file gives null, even when the other file is fine", () => {
  assert.strictEqual(readConfirmed(root({ permissions: { allow: ["a"] } }, "{ not json")), null);
  assert.strictEqual(readConfirmed(root("", { permissions: { allow: ["a"] } })), null);
});
test("a file that cannot be read gives null", () => {
  const r = root({ permissions: { allow: ["a"] } });
  fs.mkdirSync(path.join(r, ".claude", "settings.local.json"));
  assert.strictEqual(readConfirmed(r), null);
});
test("a rule list of the wrong shape gives null, so allow never travels without deny", () => {
  const ok = { permissions: { allow: ["a"] } };
  for (const bad of [[], { permissions: [] }, { permissions: { deny: "d" } }, { permissions: { ask: [1] } }]) {
    assert.strictEqual(readConfirmed(root(ok, bad)), null, JSON.stringify(bad));
  }
});
test("the files are read again on every call", () => {
  const r = root({ permissions: { allow: ["a"] } });
  readConfirmed(r);
  fs.writeFileSync(path.join(r, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["z"] } }));
  assert.deepStrictEqual(readConfirmed(r).allow, ["z"]);
});

console.log(`\nconfirmed-settings.test.js — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
