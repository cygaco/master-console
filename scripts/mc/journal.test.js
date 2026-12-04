"use strict";
const test = require("node:test");
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const scaffoldCore = require("./scaffold-core");

const SCRIPT = path.join(__dirname, "journal.js");
function proj(t, text) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "jr-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.mkdirSync(path.join(d, ".claude"));
  fs.writeFileSync(path.join(d, ".claude", "manifest.json"), text);
  return d;
}
const mf = (d) => path.join(d, ".claude", "manifest.json");
function cmd(d, ...a) {
  return spawnSync(process.execPath, [SCRIPT, ...a], { env: { ...process.env, CLAUDE_PROJECT_DIR: d }, encoding: "utf8" });
}

test("off edits only mc.journal and keeps tab indent and CRLF", (t) => {
  const before = '{\r\n\t"project": { "name": "x" },\r\n\t"mc": {\r\n\t\t"version": "1.0.0"\r\n\t}\r\n}\r\n';
  const d = proj(t, before);
  const r = cmd(d, "off");
  assert.strictEqual(r.status, 0, r.stderr);
  const after = fs.readFileSync(mf(d), "utf8");
  assert.ok(after.includes('\t\t"journal": "off"') && after.includes("\r\n") && after.endsWith("}\r\n"));
  const a = JSON.parse(after), b = JSON.parse(before);
  delete a.mc.journal;
  assert.deepStrictEqual(a, b);
  assert.ok(/The journal is off/.test(r.stdout) && /safety checks keep working/.test(r.stdout));
  assert.ok(/event search/.test(r.stdout) && /retro reminder/.test(r.stdout));
});

test("on and status", (t) => {
  const d = proj(t, JSON.stringify({ mc: { journal: "off" } }, null, 2) + "\n");
  assert.ok(/journal is off/.test(cmd(d, "status").stdout));
  assert.ok(/journal is on/.test(cmd(d, "on").stdout));
  assert.strictEqual(JSON.parse(fs.readFileSync(mf(d), "utf8")).mc.journal, "on");
  assert.strictEqual(cmd(d, "bogus").status, 2);
});

test("the command file has nothing that deletes, deploys or spends", () => {
  const t = fs.readFileSync(path.join(__dirname, "..", "..", ".claude", "commands", "mc", "journal.md"), "utf8");
  assert.ok(!/\b(rm |delete|deploy|publish|purchase|spend)\b/i.test(t.replace(/Master Console/g, "")));
  assert.ok(t.includes("scripts/mc/journal.js"));
});

const quiet = () => {};
test("an existing install keeps mc.journal off through update and a setup re-run", (t) => {
  const d = proj(t, JSON.stringify({ mc: { version: "1.0.0", journal: "off", securityClaudeOnlyFallback: true } }, null, 2) + "\n");
  for (let i = 0; i < 2; i++) scaffoldCore.writeProductManifest({ target: d, mcVersion: "2.0.0", log: quiet });
  const m = JSON.parse(fs.readFileSync(mf(d), "utf8"));
  assert.strictEqual(m.mc.journal, "off");
  assert.strictEqual(m.mc.version, "2.0.0");
  assert.ok(!("sessionClipboard" in m.mc), "an existing install is not given the new default");
});

test("a new install writes sessionClipboard false and no journal key", (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "jr-new-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.mkdirSync(path.join(d, ".claude"));
  scaffoldCore.writeProductManifest({ target: d, mcVersion: "2.0.0", log: quiet });
  const m = JSON.parse(fs.readFileSync(mf(d), "utf8"));
  assert.strictEqual(m.mc.sessionClipboard, false);
  assert.ok(!("journal" in m.mc));
});

test("refuses a manifest that is a link, leaving the target untouched", (t) => {
  const d = proj(t, "{}");
  const real = path.join(d, "real.json");
  const text = '{"mc":{"a":1}}\n';
  fs.writeFileSync(real, text);
  fs.rmSync(mf(d));
  try { fs.symlinkSync(real, mf(d)); } catch { t.skip("symlinks not allowed here"); return; }
  const r = cmd(d, "off");
  assert.strictEqual(r.status, 1);
  assert.ok(/link/.test(r.stderr), r.stderr);
  assert.strictEqual(fs.readFileSync(real, "utf8"), text);
});

test("refuses when mc is not a plain object, file untouched", (t) => {
  for (const mc of ['"x"', "[1]", "null", "5"]) {
    const text = `{ "a": 1, "mc": ${mc} }\n`;
    const d = proj(t, text);
    const r = cmd(d, "off");
    assert.strictEqual(r.status, 1, mc);
    assert.strictEqual(fs.readFileSync(mf(d), "utf8"), text);
  }
});

test("other keys stay byte-identical and no temp file is left", (t) => {
  const d = proj(t, '{\n  "z": [1, 2],\n  "mc": {\n    "k": "v"\n  }\n}\n');
  assert.strictEqual(cmd(d, "off").status, 0);
  assert.strictEqual(fs.readFileSync(mf(d), "utf8"), '{\n  "z": [1, 2],\n  "mc": {\n    "k": "v",\n    "journal": "off"\n  }\n}\n'.replace('[1, 2]', "[\n    1,\n    2\n  ]"));
  assert.deepStrictEqual(fs.readdirSync(path.join(d, ".claude")), ["manifest.json"]);
});

test("a file already at the temp name is never written through", (t) => {
  const d = proj(t, '{\n  "mc": {}\n}\n');
  const victim = path.join(d, "victim.txt");
  fs.writeFileSync(victim, "keep");
  const fixed = Buffer.from("0102030405060708", "hex");
  const crypto = require("crypto");
  const orig = crypto.randomBytes;
  crypto.randomBytes = () => fixed;
  const pre = path.join(d, ".claude", ".manifest.json.0102030405060708.tmp");
  try { fs.symlinkSync(victim, pre); } catch { fs.writeFileSync(pre, "keep-too"); }
  const before = fs.readFileSync(mf(d), "utf8");
  try {
    delete require.cache[require.resolve("./journal")];
    const j = require("./journal");
    assert.throws(() => j.setState(d, "off"));
  } finally {
    crypto.randomBytes = orig;
    delete require.cache[require.resolve("./journal")];
  }
  assert.strictEqual(fs.readFileSync(victim, "utf8"), "keep");
  assert.strictEqual(fs.readFileSync(mf(d), "utf8"), before);
  assert.ok(fs.existsSync(pre) || fs.lstatSync(pre, { throwIfNoEntry: false }), "pre-existing entry not removed");
});
