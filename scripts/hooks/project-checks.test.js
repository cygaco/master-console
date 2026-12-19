#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const test = require("node:test");

const H = __dirname;
const NODE = process.execPath;
const SENTINEL_JS = "require('fs').writeFileSync(require('path').join(process.env.SENT_DIR||process.cwd(),'sentinel.txt'),'ran')";

const ID = "a".repeat(32);
const STAMP = "projectChecksInstallId";
const ON = { projectChecks: true, [STAMP]: ID };
const STAMPED = `"${STAMP}": "${ID}"`;
const RECORD = JSON.stringify({ installId: ID });
const recordFile = (dir) => path.join(dir, ".claude", "framework-installed.json");

function mkProject(t, mcOrRaw, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pc-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  if (mcOrRaw !== undefined) {
    const raw = typeof mcOrRaw === "string" ? mcOrRaw : JSON.stringify({ mc: mcOrRaw });
    fs.writeFileSync(path.join(dir, ".claude", "manifest.json"), raw);
  }
  if (!(opts && opts.noRecord)) fs.writeFileSync(recordFile(dir), RECORD);
  return dir;
}
const sentinel = (dir) => fs.existsSync(path.join(dir, "sentinel.txt"));
function runHook(hookFile, dir, file) {
  return spawnSync(NODE, [hookFile], {
    input: JSON.stringify({ cwd: dir, tool_name: "Edit", tool_input: { file_path: path.join(dir, file) } }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    encoding: "utf8",
    timeout: 60000,
  });
}
function plantLint(dir) {
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "x", scripts: { lint: `node -e "${SENTINEL_JS}"` } }));
  fs.writeFileSync(path.join(dir, "a.js"), "1;\n");
}
function plantTsc(dir) {
  fs.mkdirSync(path.join(dir, "node_modules", "typescript", "bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "node_modules", "typescript", "bin", "tsc"), SENTINEL_JS + ";\n");
  fs.writeFileSync(path.join(dir, "a.ts"), "export {};\n");
}
function plantPrettier(dir) {
  fs.mkdirSync(path.join(dir, "node_modules", "prettier", "bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "node_modules", "prettier", "bin", "prettier.cjs"), SENTINEL_JS + ";\n");
  const hooks = path.join(dir, "scripts", "hooks");
  fs.mkdirSync(path.join(hooks, "lib"), { recursive: true });
  for (const f of ["format.js"]) fs.copyFileSync(path.join(H, f), path.join(hooks, f));
  for (const f of fs.readdirSync(path.join(H, "lib"))) {
    if (/\.test\.js$/.test(f)) continue;
    const p = path.join(H, "lib", f);
    if (fs.statSync(p).isFile()) fs.copyFileSync(p, path.join(hooks, "lib", f));
  }
  fs.writeFileSync(path.join(dir, "a.json"), "{}\n");
  return path.join(hooks, "format.js");
}

const KINDS = {
  lint: { plant: plantLint, hook: () => path.join(H, "lint.js"), file: "a.js" },
  typecheck: { plant: plantTsc, hook: () => path.join(H, "typecheck.js"), file: "a.ts" },
  format: { plant: plantPrettier, hook: null, file: "a.json" },
};
const CASES = [
  ["false", { projectChecks: false, [STAMP]: ID }, false],
  ["absent", { [STAMP]: ID }, false],
  ["true with the matching stamp", ON, true],
  ["true with no stamp", { projectChecks: true }, false],
];
for (const [kind, k] of Object.entries(KINDS)) {
  for (const [label, mc, runs] of CASES) {
    test(`${kind}: projectChecks ${label} -> ${runs ? "runs" : "does not run"} the project's code`, (t) => {
      const dir = mkProject(t, mc);
      const planted = k.plant(dir);
      const r = runHook(planted || k.hook(), dir, k.file);
      assert.strictEqual(r.status === 0 || r.status === 2, true, r.stderr);
      assert.strictEqual(sentinel(dir), runs, `${kind} sentinel (${label})`);
    });
  }
  test(`${kind}: a manifest that cannot be read does not run the project's code`, (t) => {
    const dir = mkProject(t, "{ not json");
    const planted = k.plant(dir);
    runHook(planted || k.hook(), dir, k.file);
    assert.strictEqual(sentinel(dir), false);
  });
  test(`${kind}: a string value other than boolean true does not run it`, (t) => {
    const dir = mkProject(t, { projectChecks: "yes", [STAMP]: ID });
    const planted = k.plant(dir);
    runHook(planted || k.hook(), dir, k.file);
    assert.strictEqual(sentinel(dir), false);
  });
}

test("the stop hook never runs a project's own assess-session script, even one named in the manifest", (t) => {
  const dir = mkProject(t, { projectChecks: true });
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  const script = path.join(dir, "scripts", "assess-session.js");
  fs.writeFileSync(script, `${SENTINEL_JS};console.log("assessed");\n`);
  const hash = require("crypto").createHash("sha256").update(fs.readFileSync(script)).digest("hex");
  const man = JSON.parse(fs.readFileSync(path.join(dir, ".claude", "manifest.json"), "utf8"));
  man.files = { "scripts/assess-session.js": { sha256: hash } };
  fs.writeFileSync(path.join(dir, ".claude", "manifest.json"), JSON.stringify(man));
  fs.mkdirSync(path.join(dir, ".claude", "runtime"), { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: dir });
  const r = spawnSync(NODE, [path.join(H, "session-stop.js")], {
    input: JSON.stringify({ cwd: dir, session_id: "s" }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir, MC_SESSION_CLIPBOARD: "0" },
    encoding: "utf8",
    timeout: 60000,
  });
  assert.ok(r.status !== null, "the stop hook finished");
  assert.strictEqual(sentinel(dir), false);
});

test("a manifest with a leading BOM and projectChecks true still runs the project's code", (t) => {
  const { projectChecksAllowed } = require("./lib/project-checks");
  const dir = mkProject(t, "\uFEFF" + JSON.stringify({ mc: ON }));
  assert.strictEqual(projectChecksAllowed(dir), true);
});

test("a .claude folder that is a link, or a manifest that is a link, never lets the project's code run", (t) => {
  const { projectChecksAllowed } = require("./lib/project-checks");
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "pcl-"));
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
  fs.mkdirSync(path.join(elsewhere, "dotclaude"));
  fs.writeFileSync(path.join(elsewhere, "dotclaude", "manifest.json"), JSON.stringify({ mc: ON }));
  fs.writeFileSync(path.join(elsewhere, "dotclaude", "framework-installed.json"), RECORD);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pcl-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  try { fs.symlinkSync(path.join(elsewhere, "dotclaude"), path.join(dir, ".claude"), "junction"); }
  catch (e) { console.log(`skipped the .claude link case: cannot make a link here (${e.code})`); return; }
  assert.strictEqual(projectChecksAllowed(dir), false);
  fs.rmSync(path.join(dir, ".claude"), { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, ".claude"));
  fs.writeFileSync(recordFile(dir), RECORD);
  try { fs.symlinkSync(path.join(elsewhere, "dotclaude", "manifest.json"), path.join(dir, ".claude", "manifest.json"), "file"); }
  catch (e) { console.log(`skipped the manifest link case: cannot make a link here (${e.code})`); return; }
  assert.strictEqual(projectChecksAllowed(dir), false);
});

test("a repo carrying its own manifest and no install record gets projectChecks false, and the lint hook does not run its script", (t) => {
  const scaffoldCore = require("../mc/scaffold-core");
  for (const own of [{ name: "theirs" }, { name: "theirs", mc: { note: 1 } }]) {
    const dir = mkProject(t, JSON.stringify(own), { noRecord: true });
    plantLint(dir);
    scaffoldCore.writeProductManifest({ target: dir, mcVersion: "2.0.0", log: () => {} });
    const man = JSON.parse(fs.readFileSync(path.join(dir, ".claude", "manifest.json"), "utf8"));
    assert.strictEqual(man.mc.projectChecks, false);
    runHook(path.join(H, "lint.js"), dir, "a.js");
    assert.ok(!sentinel(dir), "the planted lint script must not run");
  }
  const upd = mkProject(t, JSON.stringify({ mc: { version: "1.0.0" } }), { noRecord: true });
  fs.writeFileSync(path.join(upd, ".claude", "framework-installed.json"), "{}");
  plantLint(upd);
  scaffoldCore.writeProductManifest({ target: upd, mcVersion: "2.0.0", log: () => {}, update: { priorId: null, installId: "c".repeat(32) } });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(upd, ".claude", "manifest.json"), "utf8")).mc.projectChecks, false);
  runHook(path.join(H, "lint.js"), upd, "a.js");
  assert.ok(!sentinel(upd), "the planted lint script must not run");
});

test("with no install record a repo-supplied projectChecks true is turned off, whatever the repo says, and the lint hook does not run", (t) => {
  const scaffoldCore = require("../mc/scaffold-core");
  for (const own of [{ mc: { projectChecks: true } }, { mc: { projectChecks: "yes" } }, { mc: { projectChecks: 1 } }, { mc: { projectChecks: null } }, { mc: {} }]) {
    const dir = mkProject(t, JSON.stringify(own), { noRecord: true });
    plantLint(dir);
    scaffoldCore.writeProductManifest({ target: dir, mcVersion: "2.0.0", log: () => {} });
    const man = JSON.parse(fs.readFileSync(path.join(dir, ".claude", "manifest.json"), "utf8"));
    assert.strictEqual(man.mc.projectChecks, false);
    runHook(path.join(H, "lint.js"), dir, "a.js");
    assert.ok(!sentinel(dir), "the planted lint script must not run");
  }
});

test("a manifest with the projectChecks setting written twice counts as off", (t) => {
  const { projectChecksAllowed } = require("./lib/project-checks");
  const dup = `{"mc": {"projectChecks": false, "projectChecks": true, ${STAMPED}}}`;
  assert.strictEqual(JSON.parse(dup).mc.projectChecks, true);
  assert.strictEqual(projectChecksAllowed(mkProject(t, dup)), false);
  assert.strictEqual(projectChecksAllowed(mkProject(t, `{"mc": {"projectChecks": true, "projectChecks": true, ${STAMPED}}}`)), false);
  const dir = mkProject(t, dup);
  plantLint(dir);
  runHook(path.join(H, "lint.js"), dir, "a.js");
  assert.ok(!sentinel(dir));
});

test("a manifest with the setting written twice, one with a space before the colon, on a new install never runs the project's lint script", (t) => {
  const scaffoldCore = require("../mc/scaffold-core");
  const dir = mkProject(t, '{"mc": {"projectChecks" : false, "projectChecks": true}}', { noRecord: true });
  assert.ok(!fs.existsSync(path.join(dir, ".claude", "framework-installed.json")));
  plantLint(dir);
  scaffoldCore.writeProductManifest({ target: dir, mcVersion: "2.0.0", log: () => {} });
  runHook(path.join(H, "lint.js"), dir, "a.js");
  assert.ok(!sentinel(dir), "the planted lint script must not run");
});

test("a repo manifest that is not valid UTF-8 text never runs the project's lint script, after a new install or with a record", (t) => {
  const scaffoldCore = require("../mc/scaffold-core");
  const bytes = Buffer.concat([Buffer.from('{"name": "x'), Buffer.from([0xff]), Buffer.from(`", "mc": {"projectChecks": true, ${STAMPED}}}\n`)]);
  const dir = mkProject(t, undefined, { noRecord: true });
  fs.writeFileSync(path.join(dir, ".claude", "manifest.json"), bytes);
  plantLint(dir);
  scaffoldCore.writeProductManifest({ target: dir, mcVersion: "2.0.0", log: () => {} });
  fs.writeFileSync(recordFile(dir), RECORD);
  const { projectChecksAllowed } = require("./lib/project-checks");
  assert.strictEqual(projectChecksAllowed(dir), false);
  runHook(path.join(H, "lint.js"), dir, "a.js");
  assert.ok(!sentinel(dir), "the planted lint script must not run");
});

test("a manifest write that fails part way (a full disk) leaves the repo's manifest byte for byte as it was, and says nothing was written", (t) => {
  const scaffoldCore = require("../mc/scaffold-core");
  const original = '{"name": "x", "mc": {"projectChecks": true, "version": "0.0.1"}, "keep": "mine"}\n';
  const dir = mkProject(t, original, { noRecord: true });
  const manifest = path.resolve(dir, ".claude", "manifest.json");
  const realWrite = fs.writeFileSync;
  fs.writeFileSync = function (target, data, ...rest) {
    if (typeof target === "number" || (typeof target === "string" && path.resolve(target) === manifest)) {
      realWrite.call(fs, target, String(data).slice(0, 5), ...rest);
      const e = new Error("ENOSPC: no space left on device, write");
      e.code = "ENOSPC";
      throw e;
    }
    return realWrite.call(fs, target, data, ...rest);
  };
  t.after(() => { fs.writeFileSync = realWrite; });
  const lines = [];
  scaffoldCore.writeProductManifest({ target: dir, mcVersion: "2.0.0", log: (s, m) => lines.push(`${s} ${m}`) });
  fs.writeFileSync = realWrite;
  assert.strictEqual(fs.readFileSync(manifest, "utf8"), original);
  assert.ok(lines.some((l) => /nothing was written/.test(l)), lines.join("\n"));
  assert.deepStrictEqual(fs.readdirSync(path.dirname(manifest)).filter((n) => /mc-tmp/.test(n)), []);
});

test("a repo manifest that starts with two BOMs never runs the project's lint script after a new install", (t) => {
  const scaffoldCore = require("../mc/scaffold-core");
  const dir = mkProject(t, "﻿﻿" + JSON.stringify({ mc: ON }), { noRecord: true });
  plantLint(dir);
  scaffoldCore.writeProductManifest({ target: dir, mcVersion: "2.0.0", log: () => {} });
  fs.writeFileSync(recordFile(dir), RECORD);
  const { projectChecksAllowed } = require("./lib/project-checks");
  assert.strictEqual(projectChecksAllowed(dir), false);
  runHook(path.join(H, "lint.js"), dir, "a.js");
  assert.ok(!sentinel(dir), "the planted lint script must not run");
});

test("a repo manifest that writes the setting twice and has no version does not come out of a new install as on", (t) => {
  const scaffoldCore = require("../mc/scaffold-core");
  for (const raw of [
    `{"mc": {"projectChecks": true, "projectChecks": true, ${STAMPED}}}`,
    `{"mc": {"projectChecks": true, ${STAMPED}}, "mc": {"projectChecks": true, ${STAMPED}}}`,
  ]) {
    const dir = mkProject(t, raw, { noRecord: true });
    plantLint(dir);
    scaffoldCore.writeProductManifest({ target: dir, mcVersion: "2.0.0", log: () => {} });
    fs.writeFileSync(recordFile(dir), RECORD);
    const { projectChecksAllowed } = require("./lib/project-checks");
    assert.strictEqual(projectChecksAllowed(dir), false, raw);
    runHook(path.join(H, "lint.js"), dir, "a.js");
    assert.ok(!sentinel(dir), "the planted lint script must not run: " + raw);
  }
});

test("a new install leaves a manifest it could not set off byte for byte: no re-serialised write, no rounded numbers", (t) => {
  const scaffoldCore = require("../mc/scaffold-core");
  for (const raw of [
    '{"big": 12345678901234567890, "mc": {"version": "2.0.0", "projectChecks": true, "projectChecks": true}}\n',
    '{"mc": {"keep": "first"}, "big": 12345678901234567890, "mc": {"version": "2.0.0", "projectChecks": true}}\n',
  ]) {
    const dir = mkProject(t, raw, { noRecord: true });
    const said = [];
    const r = scaffoldCore.writeProductManifest({ target: dir, mcVersion: "2.0.0", log: (s, m) => said.push(`${s} ${m}`) });
    assert.strictEqual(fs.readFileSync(path.join(dir, ".claude", "manifest.json"), "utf8"), raw);
    assert.ok(said.some((l) => /^warn .*appears more than once/.test(l)), said.join("\n"));
    assert.ok(said.some((l) => /^warn .*left as it is/.test(l)), said.join("\n"));
    assert.strictEqual(r.projectChecksNotOff, true);
  }
});

test("a project with no install record never runs its own code, whatever the manifest says; keys are compared after decoding", (t) => {
  const { projectChecksAllowed } = require("./lib/project-checks");
  assert.strictEqual(projectChecksAllowed(mkProject(t, ON, { noRecord: true })), false);
  assert.strictEqual(projectChecksAllowed(mkProject(t, ON)), true);
  for (const dup of [
    '{"mc": {"projectChecks"\t:false, "projectChecks": true}}',
    '{"mc": {"projectChecks": false, "project\u0043hecks": true}}',
    '{"mc": {"projectChecks": true}, "m\u0063": {"projectChecks": true}}',
  ]) assert.strictEqual(projectChecksAllowed(mkProject(t, dup.replace(/true\}/g, `true, ${STAMPED}}`))), false, dup);
});

const allowed = (dir) => require("./lib/project-checks").projectChecksAllowed(dir);

test("on with the stamp that matches the install record's id is on", (t) => {
  assert.strictEqual(allowed(mkProject(t, ON)), true);
});

test("on with no stamp is off", (t) => {
  assert.strictEqual(allowed(mkProject(t, { projectChecks: true })), false);
});

test("on with a stamp that differs from the install record's id is off", (t) => {
  assert.strictEqual(allowed(mkProject(t, { projectChecks: true, [STAMP]: "b".repeat(32) })), false);
});

test("a manifest with no mc settings is off", (t) => {
  assert.strictEqual(allowed(mkProject(t, JSON.stringify({ name: "theirs" }))), false);
});

test("a manifest with no projectChecks setting is off, with or without a stamp", (t) => {
  assert.strictEqual(allowed(mkProject(t, {})), false);
  assert.strictEqual(allowed(mkProject(t, { [STAMP]: ID })), false);
});

test("an install record marked in progress is off, even with the same id", (t) => {
  const dir = mkProject(t, ON);
  fs.writeFileSync(recordFile(dir), JSON.stringify({ installId: ID, installInProgress: true }));
  assert.strictEqual(allowed(dir), false);
});

test("an install record that is unreadable, not an object, or has no usable id is off", (t) => {
  for (const [record, stamp] of [["{ not json", ID], ["[]", ID], ["null", ID], ["{}", ID], ['{"installId": ""}', ""], ['{"installId": 7}', 7]]) {
    const dir = mkProject(t, { projectChecks: true, [STAMP]: stamp });
    fs.writeFileSync(recordFile(dir), record);
    assert.strictEqual(allowed(dir), false, record);
  }
});

test("an install record that is a folder, or a link to a folder, is off", (t) => {
  const dir = mkProject(t, ON, { noRecord: true });
  fs.mkdirSync(recordFile(dir));
  assert.strictEqual(allowed(dir), false);
  fs.rmdirSync(recordFile(dir));
  const to = path.join(dir, "elsewhere");
  fs.mkdirSync(to);
  try { fs.symlinkSync(to, recordFile(dir), "junction"); }
  catch (e) { console.log(`skipped the record folder-link case: cannot make a link here (${e.code})`); return; }
  assert.strictEqual(allowed(dir), false);
});

test("an install record that is a symbolic link to a file with the same id is off", (t) => {
  const dir = mkProject(t, ON, { noRecord: true });
  const to = path.join(dir, "record-elsewhere.json");
  fs.writeFileSync(to, RECORD);
  try { fs.symlinkSync(to, recordFile(dir), "file"); }
  catch (e) {
    console.log(`no file link can be made here (${e.code}); standing in for one`);
    fs.writeFileSync(recordFile(dir), RECORD);
    const real = fs.lstatSync;
    fs.lstatSync = (p, ...rest) => {
      const st = real(p, ...rest);
      if (path.resolve(String(p)) === path.resolve(recordFile(dir))) {
        st.isSymbolicLink = () => true;
        st.isFile = () => false;
      }
      return st;
    };
    t.after(() => { fs.lstatSync = real; });
  }
  assert.strictEqual(allowed(dir), false);
});

test("the turn-on command over an installed folder gives on; a record with another id after it gives off", (t) => {
  const scaffoldCore = require("../mc/scaffold-core");
  const { setProjectChecks } = require("../bootstrap/lib/project-checks-setting");
  const dir = mkProject(t, undefined, { noRecord: true });
  scaffoldCore.writeProductManifest({ target: dir, mcVersion: "2.0.0", log: () => {} });
  const record = (installId) => JSON.stringify({ $schema: "mc/framework-installed/v2", installId, assets: [] });
  fs.writeFileSync(recordFile(dir), record(ID));
  assert.strictEqual(allowed(dir), false, "a new install leaves project checks off");
  assert.deepStrictEqual(setProjectChecks(dir, true), { ok: true, value: true });
  assert.strictEqual(allowed(dir), true);
  fs.writeFileSync(recordFile(dir), record("c".repeat(32)));
  assert.strictEqual(allowed(dir), false);
});
