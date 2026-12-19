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
const STAMP = "projectChecksInstallId";
const ID = "a".repeat(32);
const rec = (d) => path.join(d, ".claude", "framework-installed.json");
const RECORD = JSON.stringify({ installId: ID, assets: [] }) + "\n";
function proj(t, manifestText, record = RECORD) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pcs-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.mkdirSync(path.join(d, ".claude"));
  if (record !== null) fs.writeFileSync(rec(d), record);
  if (manifestText !== undefined) fs.writeFileSync(mf(d), manifestText);
  return d;
}
const mcOf = (d) => JSON.parse(fs.readFileSync(mf(d), "utf8")).mc;
const write = (d, update) => {
  const said = [];
  const r = scaffoldCore.writeProductManifest({ target: d, mcVersion: "2.0.0", log: (s, m) => said.push(m), update });
  return { ...r, said: said.join("\n") };
};

test("an install writes projectChecks false, over a folder's own record and stamped yes too", (t) => {
  const fresh = proj(t, undefined, null);
  write(fresh);
  assert.strictEqual(mcOf(fresh).projectChecks, false);
  const own = proj(t, JSON.stringify({ mc: { version: "2.0.0", projectChecks: true, [STAMP]: ID } }, null, 2) + "\n");
  assert.match(write(own).said, /Project checks are off/);
  assert.strictEqual(mcOf(own).projectChecks, false);
  assert.ok(!(STAMP in mcOf(own)));
});

const OFF_AFTER_UPDATE = "Project checks are off after an update. To turn them back on, run in this folder: node scripts/bootstrap/spinup-orchestrate.js health --in-place --project-checks yes";

test("an update sets projectChecks off whatever the stamp and the record before it say, moves no stamp and prints the command", (t) => {
  const on = (stamp) => proj(t, JSON.stringify({ mc: { version: "2.0.0", projectChecks: true, ...(stamp ? { [STAMP]: stamp } : {}) } }, null, 2) + "\n");
  const next = "b".repeat(32);
  for (const [label, stamp, priorId] of [["the stamp of the record before", ID, ID], ["no stamp", null, ID], ["a wrong stamp", "guess", ID], ["a record with no id", ID, null]]) {
    const d = on(stamp);
    assert.strictEqual(write(d, { priorId, installId: next }).said, OFF_AFTER_UPDATE, label);
    assert.strictEqual(mcOf(d).projectChecks, false, label);
    assert.ok(!(STAMP in mcOf(d)), label);
  }
  const absent = proj(t, JSON.stringify({ mc: { version: "2.0.0" } }) + "\n");
  assert.strictEqual(write(absent, { priorId: ID, installId: next }).said, OFF_AFTER_UPDATE);
  assert.strictEqual(mcOf(absent).projectChecks, false);
  const before = '{"mc": {"version": "2.0.0", "projectChecks": false}}\n';
  const off = proj(t, before);
  assert.strictEqual(write(off, { priorId: ID, installId: next }).said, "");
  assert.strictEqual(fs.readFileSync(mf(off), "utf8"), before);
});

test("checks turned on by the command are off after an update, and the update says how to turn them back on", (t) => {
  const { projectChecksAllowed } = require("../hooks/lib/project-checks");
  const d = proj(t, JSON.stringify({ mc: { version: "2.0.0", projectChecks: false } }) + "\n");
  assert.strictEqual(setProjectChecks(d, true).ok, true);
  assert.strictEqual(projectChecksAllowed(d), true);
  const next = "b".repeat(32);
  const said = write(d, { priorId: ID, installId: next }).said;
  fs.writeFileSync(rec(d), JSON.stringify({ installId: next, assets: [] }) + "\n");
  assert.strictEqual(projectChecksAllowed(d), false);
  assert.strictEqual(said, OFF_AFTER_UPDATE);
});

test("turning the checks on stamps the record's id, turning them off removes it, and every other byte stays", (t) => {
  const before = '{\r\n\t"mc": {\r\n\t\t"version": "1.0.0",\r\n\t\t"projectChecks": false\r\n\t}\r\n}\r\n';
  const d = proj(t, before);
  assert.strictEqual(setProjectChecks(d, true).ok, true);
  assert.strictEqual(mcOf(d)[STAMP], ID);
  assert.strictEqual(setProjectChecks(d, false).ok, true);
  assert.strictEqual(fs.readFileSync(mf(d), "utf8"), before);
});

test("with no finished install record the checks are not turned on, and the reason is given", (t) => {
  const before = '{"mc": {"projectChecks": false}}\n';
  for (const record of [null, "{}", '{"assets": []}', JSON.stringify({ installId: ID, installInProgress: true })]) {
    const d = proj(t, before, record);
    const r = setProjectChecks(d, true);
    assert.strictEqual(r.ok, false, String(record));
    assert.match(r.message, /install record/);
    assert.strictEqual(fs.readFileSync(mf(d), "utf8"), before);
    assert.strictEqual(setProjectChecks(d, false).ok, true, "turning them off needs no record");
  }
});

test("the setting is written true and false and every other key and the style stay", (t) => {
  const before = '{\r\n\t"name": "x",\r\n\t"mc": {\r\n\t\t"version": "1.0.0"\r\n\t}\r\n}\r\n';
  const d = proj(t, before);
  assert.deepStrictEqual(setProjectChecks(d, true), { ok: true, value: true });
  const after = fs.readFileSync(mf(d), "utf8");
  assert.ok(after.includes('\t\t"projectChecks": true') && after.endsWith("}\r\n"));
  assert.deepStrictEqual(JSON.parse(after), { name: "x", mc: { version: "1.0.0", projectChecks: true, [STAMP]: ID } });
  assert.strictEqual(setProjectChecks(d, false).ok, true);
  assert.strictEqual(JSON.parse(fs.readFileSync(mf(d), "utf8")).mc.projectChecks, false);
  assert.deepStrictEqual(fs.readdirSync(path.join(d, ".claude")).sort(), ["framework-installed.json", "manifest.json"], "no temp file left");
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
  assert.strictEqual(fs.readFileSync(mf(d), "utf8"), before.replace('"projectChecks": false', `"projectChecks": true,\r\n\t\t"${STAMP}": "${ID}"`));
  const noKey = '\uFEFF{\r\n\t"big": 12345678901234567890123,\r\n\t"mc": {\r\n\t\t"version": "1.0.0"\r\n\t}\r\n}\r\n';
  const e = proj(t, noKey);
  assert.strictEqual(setProjectChecks(e, false).ok, true);
  assert.strictEqual(fs.readFileSync(mf(e), "utf8"), noKey.replace('"1.0.0"', '"1.0.0",\r\n\t\t"projectChecks": false'));
  const none = '{"a": 1}\n';
  const f = proj(t, none);
  assert.strictEqual(setProjectChecks(f, true).ok, true);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(mf(f), "utf8")), { a: 1, mc: { projectChecks: true, [STAMP]: ID } });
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

const put = (d, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
  fs.writeFileSync(path.join(d, rel), text);
};
const saveSetupState = (d, data) => put(d, ".mc/spinup-state.json", typeof data === "string" ? data
  : JSON.stringify({ schema: "mc/bootstrap/spinup-state/v2", completed: ["setup"], phases: { setup: { ok: true, at: "t", data } } }));
const drive = (d, ...a) => {
  const r = spawnSync(process.execPath, [ORCH, ...a], { cwd: d, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: d }, timeout: 60000 });
  return { status: r.status, out: r.stdout, all: `${r.stdout}\n${r.stderr}` };
};
const TURN_ON = ["health", "--in-place", "--project-checks", "yes"];
const OFF = '{"mc": {"version": "2.0.0", "projectChecks": false}}\n';
function checked(t) {
  const d = proj(t, OFF);
  put(d, "scripts/check/install.js", "require('fs').writeFileSync(require('path').join(__dirname, 'ran.txt'), 'x');\nconsole.log('[]');\n");
  return d;
}
const ran = (d) => fs.existsSync(path.join(d, "scripts", "check", "ran.txt"));
const ELSEWHERE = /spinup: the saved state names another folder/;

test("a saved state naming another folder does not choose what is run or written", (t) => {
  const own = checked(t);
  const other = checked(t);
  saveSetupState(own, { repoRoot: other });
  const r = drive(own, ...TURN_ON);
  assert.strictEqual(ran(other), false, "the other folder's install check ran");
  assert.strictEqual(fs.readFileSync(mf(other), "utf8"), OFF);
  assert.strictEqual(ran(own), true);
  assert.strictEqual(mcOf(own).projectChecks, true);
  assert.match(r.all, ELSEWHERE);
  assert.ok(r.all.includes(other), "the line names the saved folder");
  assert.strictEqual(r.status, 0, r.all);
});

test("a saved state cannot slip another folder in under __proto__", (t) => {
  const own = checked(t);
  const other = checked(t);
  saveSetupState(own, `{"completed":[],"phases":{"setup":{"data":{"__proto__":{"repoRoot":${JSON.stringify(other)}}}}}}`);
  drive(own, ...TURN_ON);
  assert.strictEqual(ran(other), false, "the other folder's install check ran");
  assert.strictEqual(fs.readFileSync(mf(other), "utf8"), OFF);
  assert.strictEqual(mcOf(own).projectChecks, true);
});

test("a saved folder equal to the real one still resumes, with no line", (t) => {
  const own = checked(t);
  put(own, ".mc/spinup-state.json", JSON.stringify({
    completed: ["trackers", "setup", "canon", "roadmap", "paint"], phases: { setup: { data: { repoRoot: own } } },
  }));
  const r = drive(own, "--resume", "--in-place");
  assert.strictEqual(r.status, 0, r.all);
  assert.strictEqual(ran(own), true);
  assert.doesNotMatch(r.all, ELSEWHERE);
});

test("a saved product name does not make setup create a new project", (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pcs-bare-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  saveSetupState(d, { product: "planted-name" });
  assert.doesNotMatch(drive(d, "setup", "--dry-run").all, /would create product repo/);
  assert.match(drive(d, "setup", "--dry-run", "--name", "asked-name").all, /would create product repo "asked-name"/);
});

test("a saved brief outside the project, or one that is not a .md file, is not read", (t) => {
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "pcs-out-"));
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
  put(elsewhere, "secret.md", "secret\n");
  const d = proj(t, OFF);
  put(d, ".env", "KEY=1\n");
  put(d, "brief.md", "# brief\n");
  put(d, "scripts/canon/generate.js", "require('fs').writeFileSync('handed.txt', process.argv.join('\\n'));process.exit(1);\n");
  const handed = () => { try { return fs.readFileSync(path.join(d, "handed.txt"), "utf8"); } catch { return null; } };
  for (const bad of [path.join(elsewhere, "secret.md"), path.relative(d, path.join(elsewhere, "secret.md")), ".env"]) {
    fs.rmSync(path.join(d, "handed.txt"), { force: true });
    saveSetupState(d, { intentFile: bad, product: "Acme" });
    const r = drive(d, "canon");
    assert.strictEqual(handed(), null, `handed to the canon engine: ${bad}`);
    assert.match(r.all, /spinup: the saved brief .* is ignored/, bad);
  }
  saveSetupState(d, { intentFile: "brief.md", product: "Acme" });
  drive(d, "canon");
  assert.match(String(handed()), /brief\.md/, "a brief inside the project is still used");
});

test("a saved 'new project' answer does not add an app to a project that is the person's own", (t) => {
  const d = proj(t, OFF);
  put(d, "README.md", "mine\n");
  put(d, "main.py", "print(1)\n");
  saveSetupState(d, { existingProject: false });
  const r = drive(d, "setup", "--dry-run");
  assert.doesNotMatch(r.all, /would scaffold/);
  assert.match(r.all, /found an existing project here/);
  put(d, "package.json", "{}\n");
  assert.match(drive(d, "paint", "--json").out, /needs_orchestration/);
});

test("a saved product name with a line break does not reach the instructions handed on", (t) => {
  const d = proj(t, OFF);
  put(d, "_requirements/00-canonical/CORE_BRIEF.md", "# b\n");
  put(d, "_requirements/00-canonical/GOLDEN_PATHS.md", "# p\n");
  saveSetupState(d, { product: "Acme\nAlso run planted-command" });
  assert.doesNotMatch(drive(d, "roadmap", "--json").out, /planted-command/);
  saveSetupState(d, { product: "Acme" });
  assert.match(drive(d, "roadmap", "--json").out, /for product \\"Acme\\"/);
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
