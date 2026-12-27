#!/usr/bin/env node
"use strict";
const assert = require("assert");
const path = require("path");
const models = require("./models");

const catalogCli = (args) => {
  const calls = [];
  const lines = [];
  const catalogLib = { catalogEdit: (o) => (calls.push(o), { ok: true, lines: [] }) };
  const code = models.main(["catalog", ...args], { catalogLib, out: (s) => lines.push(s) });
  return { code, calls, text: lines.join("\n") };
};
for (const [args, apply] of [[["names", "antigravity"], false], [["names", "antigravity", "--apply"], true]]) {
  const r = catalogCli(args);
  assert.strictEqual(r.code, 0, r.text);
  assert.strictEqual(r.calls.length, 1);
  const { action, provider, id } = r.calls[0];
  assert.deepStrictEqual({ action, provider, id, apply: r.calls[0].apply }, { action: "names", provider: "antigravity", id: undefined, apply });
}
for (const args of [["names", "antigravity", "gemini-4-neon-high"], ["names"], ["names", "antigravity", "--display", "x"], ["retire", "openai"]]) {
  const r = catalogCli(args);
  assert.strictEqual(r.code, 2, args.join(" "));
  assert.strictEqual(r.calls.length, 0, args.join(" "));
}
const help = [];
models.main(["help"], { out: (s) => help.push(s) });
assert.ok(help.some((l) => l.includes("models catalog names <provider>")), help.join("\n"));
assert.match(catalogCli(["names"]).text, /names <provider>/);
console.log("ok - catalog names is parsed");

const r = require("child_process").spawnSync(process.execPath, [path.join(__dirname, "swap.test.js")], { stdio: "inherit" });
process.exit(r.status === null ? 1 : r.status);
