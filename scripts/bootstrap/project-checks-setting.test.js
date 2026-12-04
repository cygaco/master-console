#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const test = require("node:test");

const { setProjectChecks } = require("./lib/project-checks-setting");
const ep = require("./lib/existing-project");
const scaffoldCore = require("../mc/scaffold-core");

const ORCH = path.join(__dirname, "spinup-orchestrate.js");
const mf = (d) => path.join(d, ".claude", "manifest.json");
function proj(t, manifestText) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pcs-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.mkdirSync(path.join(d, ".claude"));
  if (manifestText !== undefined) fs.writeFileSync(mf(d), manifestText);
  return d;
}

test("a new install writes projectChecks false; a real update (install record present) is never given the key", (t) => {
  const fresh = proj(t);
  scaffoldCore.writeProductManifest({ target: fresh, mcVersion: "2.0.0", log: () => {} });
  assert.strictEqual(JSON.parse(fs.readFileSync(mf(fresh), "utf8")).mc.projectChecks, false);
  const old = proj(t, JSON.stringify({ mc: { version: "1.0.0" } }, null, 2) + "\n");
  fs.writeFileSync(path.join(old, ".claude", "framework-installed.json"), "{}");
  for (let i = 0; i < 2; i++) scaffoldCore.writeProductManifest({ target: old, mcVersion: "2.0.0", log: () => {} });
  assert.ok(!("projectChecks" in JSON.parse(fs.readFileSync(mf(old), "utf8")).mc));
});

test("the setting is written true and false and every other key and the style stay", (t) => {
  const before = '{\r\n\t"name": "x",\r\n\t"mc": {\r\n\t\t"version": "1.0.0"\r\n\t}\r\n}\r\n';
  const d = proj(t, before);
  assert.deepStrictEqual(setProjectChecks(d, true), { ok: true, value: true });
  const after = fs.readFileSync(mf(d), "utf8");
  assert.ok(after.includes('\t\t"projectChecks": true') && after.endsWith("}\r\n"));
  assert.deepStrictEqual(JSON.parse(after), { name: "x", mc: { version: "1.0.0", projectChecks: true } });
  assert.strictEqual(setProjectChecks(d, false).ok, true);
  assert.strictEqual(JSON.parse(fs.readFileSync(mf(d), "utf8")).mc.projectChecks, false);
  assert.deepStrictEqual(fs.readdirSync(path.join(d, ".claude")), ["manifest.json"], "no temp file left");
});

test("a linked manifest and an mc that is not an object are refused and left alone", (t) => {
  const d = proj(t, "{}");
  const real = path.join(d, "real.json");
  fs.writeFileSync(real, '{"mc":{}}\n');
  fs.rmSync(mf(d));
  let linked = true;
  try { fs.symlinkSync(real, mf(d)); } catch { linked = false; }
  if (linked) {
    const r = setProjectChecks(d, true);
    assert.strictEqual(r.ok, false);
    assert.match(r.message, /link/);
    assert.strictEqual(fs.readFileSync(real, "utf8"), '{"mc":{}}\n');
  }
  for (const bad of ['{"mc":[]}', '{"mc":"x"}', '{"mc":null}', "[]", "{ nope"]) {
    const e = proj(t, bad);
    assert.strictEqual(setProjectChecks(e, true).ok, false, bad);
    assert.strictEqual(fs.readFileSync(mf(e), "utf8"), bad);
  }
});

test("the question shows the whole command and covers the checks; the no-script question is plain", () => {
  const q = ep.appCommandQuestion("test", "node --test src");
  assert.strictEqual(q, "May I run your project's own scripts: `npm test` (it runs: `node --test src`) now, and its lint, type and format checks after each edit?");
  assert.strictEqual(ep.PROJECT_CHECKS_QUESTION, "May I run your project's lint, type and format checks after each edit?");
});

test("the driver --project-checks writes the answer, refuses other values, and a no runs nothing", (t) => {
  const d = proj(t, JSON.stringify({ mc: { version: "1.0.0" } }) + "\n");
  fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node -e \"require('fs').writeFileSync('ran.txt','x')\"" } }));
  const run = (...a) => spawnSync(process.execPath, [ORCH, "paint", "--in-place", "--json", ...a], {
    cwd: d, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: d }, timeout: 60000,
  });
  assert.strictEqual(run("--project-checks", "maybe").status, 2);
  assert.strictEqual(run("--project-checks", "no", "--run-app", "test").status, 2);
  assert.ok(!fs.existsSync(path.join(d, "ran.txt")));
  assert.strictEqual(run("--project-checks", "no").status, 0);
  assert.strictEqual(JSON.parse(fs.readFileSync(mf(d), "utf8")).mc.projectChecks, false);
  assert.strictEqual(run("--project-checks", "yes").status, 0);
  assert.strictEqual(JSON.parse(fs.readFileSync(mf(d), "utf8")).mc.projectChecks, true);
  assert.ok(!fs.existsSync(path.join(d, "ran.txt")));
});

test("only the projectChecks value changes: a large integer, CRLF and a BOM stay byte for byte", (t) => {
  const before = '\uFEFF{\r\n\t"big": 12345678901234567890123,\r\n\t"mc": {\r\n\t\t"version": "1.0.0",\r\n\t\t"projectChecks": false\r\n\t}\r\n}\r\n';
  const d = proj(t, before);
  assert.strictEqual(setProjectChecks(d, true).ok, true);
  assert.strictEqual(fs.readFileSync(mf(d), "utf8"), before.replace('"projectChecks": false', '"projectChecks": true'));
  const noKey = '\uFEFF{\r\n\t"big": 12345678901234567890123,\r\n\t"mc": {\r\n\t\t"version": "1.0.0"\r\n\t}\r\n}\r\n';
  const e = proj(t, noKey);
  assert.strictEqual(setProjectChecks(e, false).ok, true);
  assert.strictEqual(fs.readFileSync(mf(e), "utf8"), noKey.replace('"1.0.0"', '"1.0.0",\r\n\t\t"projectChecks": false'));
  const none = '{"a": 1}\n';
  const f = proj(t, none);
  assert.strictEqual(setProjectChecks(f, true).ok, true);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(mf(f), "utf8")), { a: 1, mc: { projectChecks: true } });
});

test("a .claude folder that is a link is refused and nothing is written", (t) => {
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "pcs-out-"));
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
  fs.writeFileSync(path.join(elsewhere, "manifest.json"), '{"mc":{}}\n');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pcs-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  try { fs.symlinkSync(elsewhere, path.join(d, ".claude"), "junction"); }
  catch (e) { console.log(`skipped: cannot make a link here (${e.code})`); return; }
  const r = setProjectChecks(d, true);
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /link/);
  assert.strictEqual(fs.readFileSync(path.join(elsewhere, "manifest.json"), "utf8"), '{"mc":{}}\n');
});

test("a manifest with projectChecks written twice is refused and nothing is written", (t) => {
  const before = '{\n  "mc": {\n    "projectChecks": false,\n    "projectChecks": true\n  }\n}\n';
  const d = proj(t, before);
  const r = setProjectChecks(d, true);
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /more than once/);
  assert.strictEqual(fs.readFileSync(mf(d), "utf8"), before);
  const { setMcBoolean } = require("../mc/json-text-edit");
  assert.throws(() => setMcBoolean(before, "projectChecks", false), /more than once/);
  const run = spawnSync(process.execPath, [ORCH, "paint", "--in-place", "--json", "--project-checks", "yes"], {
    cwd: d, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: d }, timeout: 60000,
  });
  assert.notStrictEqual(run.status, 0);
  assert.strictEqual(fs.readFileSync(mf(d), "utf8"), before);
});
