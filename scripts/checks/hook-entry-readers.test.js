"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const TOKEN = "$" + "{CLAUDE_PROJECT_DIR}";
const NAMES = ["alpha-guard", "beta-guard", "gamma-lint", "delta-check", "epsilon-gate"];

const legacy = (name) => ({ type: "command", command: `node "$CLAUDE_PROJECT_DIR/scripts/hooks/${name}.js"` });
const exec = (name) => ({ type: "command", command: "node", args: [`${TOKEN}/scripts/hooks/${name}.js`] });
const FORMS = [
  ["old form", legacy],
  ["exec form", exec],
];

const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
const tempDir = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); TEMP.push(d); return d; };
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const settingsOf = (mk, names = NAMES) => ({ hooks: { Stop: [{ hooks: names.map(mk) }] } });

for (const [label, mk] of FORMS) {
  test(`registration parity finds all ${NAMES.length} hooks (${label})`, () => {
    const { evaluate } = require("./hook-registration-parity");
    const registryHooks = NAMES.map((n) => ({
      script: `scripts/hooks/${n}.js`, owner: "framework", enabled: true, registrations: [{ event: "Stop" }],
    }));
    const defaultsHooks = settingsOf(mk).hooks;
    assert.deepStrictEqual(evaluate({ registryHooks, defaultsHooks }), []);
    const fewer = settingsOf(mk, NAMES.slice(1)).hooks;
    const found = evaluate({ registryHooks, defaultsHooks: fewer });
    assert.strictEqual(found.length, 1);
    assert.match(found[0].message, /alpha-guard\.js/);
  });

  test(`operator-contract scan sees the lint hook registered (${label})`, () => {
    const { stopRegistersLint } = require("./operator-contract-scan");
    assert.strictEqual(stopRegistersLint(settingsOf(mk, ["operator-contract-lint"])), true);
    assert.strictEqual(stopRegistersLint(settingsOf(mk, NAMES)), false);
    assert.strictEqual(stopRegistersLint({}), false);
  });

  test(`hook test runner indexes all ${NAMES.length} scripts (${label})`, () => {
    const { indexSettingsScripts, extractScript } = require("../hooks/test.js");
    assert.deepStrictEqual([...indexSettingsScripts(settingsOf(mk))].sort(), NAMES.map((n) => `${n}.js`).sort());
    assert.strictEqual(extractScript("node " + (mk("x").args || [`"$CLAUDE_PROJECT_DIR/scripts/hooks/x.js"`])[0]), "scripts/hooks/x.js");
  });

  test(`/plain status finds the registered guard (${label})`, () => {
    const { guardRegistration } = require("../plain/status.js");
    const dir = tempDir("hook-readers-plain-");
    fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
    fs.copyFileSync(path.join(ROOT, ".claude", "paths.json"), path.join(dir, ".claude", "paths.json"));
    const view = JSON.parse(fs.readFileSync(path.join(dir, ".claude", "paths.json"), "utf8").replace(/^﻿/, ""));
    const guard = { ...mk("plain-guard"), timeout: 10, onFailure: "block" };
    put(path.join(dir, view.settings), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Skill|SlashCommand", hooks: [guard] }] } }));
    const r = guardRegistration(dir);
    assert.strictEqual(r.registered, true);
    assert.strictEqual(r.onFailure, "block");
    assert.strictEqual(r.timeout, 10);
    put(path.join(dir, view.settings), JSON.stringify(settingsOf(mk, ["other-guard"])));
    assert.strictEqual(guardRegistration(dir).registered, false);
  });

  test(`stale-mirror repair reads all ${NAMES.length} hooks and names a dead one (${label})`, (t) => {
    const repairTool = path.join(__dirname, "..", "mc", "repair-stale-mirror.js");
    if (!fs.existsSync(repairTool)) return t.skip("the repair tool is not in this copy");
    const { hookCommands, leftAlone } = require(repairTool);
    const live = Buffer.from(JSON.stringify(settingsOf(mk)));
    assert.strictEqual(hookCommands(live).length, NAMES.length);
    const dead = Buffer.from(JSON.stringify(settingsOf(mk, [...NAMES, "skill-router"])));
    assert.strictEqual(hookCommands(dead).length, NAMES.length + 1);
    assert.deepStrictEqual(leftAlone("why", dead).deadHooks, ["scripts/hooks/skill-router.js"]);
    assert.deepStrictEqual(leftAlone("why", live).deadHooks, []);
  });

  function mapProject() {
    const dir = tempDir("hook-readers-maps-");
    fs.mkdirSync(path.join(dir, ".claude", "commands"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".claude", "project", "maps"), { recursive: true });
    fs.copyFileSync(path.join(ROOT, ".claude", "paths.json"), path.join(dir, ".claude", "paths.json"));
    put(path.join(dir, ".claude", "manifest.json"), "{}");
    put(path.join(dir, ".claude", "settings.json"), JSON.stringify(settingsOf(mk)));
    for (const n of NAMES) put(path.join(dir, "scripts", "hooks", `${n}.js`), "// hook\n");
    return dir;
  }
  const mapEnv = (dir) => ({ ...process.env, CLAUDE_PROJECT_DIR: dir });
  const jsonl = (file) => fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));

  test(`generate-maps marks all ${NAMES.length} hooks registered (${label})`, () => {
    const dir = mapProject();
    const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "generate-maps.js")], { cwd: dir, env: mapEnv(dir), encoding: "utf8", timeout: 60000 });
    assert.strictEqual(r.status, 0, r.stderr);
    const rows = jsonl(path.join(dir, ".claude", "project", "maps", "hooks.jsonl")).filter((e) => e.name && !e.lib && e.type !== "lib");
    const reg = rows.filter((e) => NAMES.includes(path.basename(e.name, ".js")) && e.registered === true);
    assert.strictEqual(reg.length, NAMES.length);
  });

  test(`regen-maps registers and wires all ${NAMES.length} hooks (${label})`, () => {
    const dir = mapProject();
    for (const rel of ["scripts/regen-maps.js", "scripts/hooks/lib/hook-entry.js", "scripts/hooks/lib/legacy-hook-commands.json"]) {
      put(path.join(dir, rel), fs.readFileSync(path.join(ROOT, rel)));
    }
    const r = spawnSync(process.execPath, [path.join(dir, "scripts", "regen-maps.js")], { cwd: dir, env: mapEnv(dir), encoding: "utf8", timeout: 60000 });
    assert.strictEqual(r.status, 0, r.stderr);
    const rows = jsonl(path.join(dir, ".claude", "project", "maps", "hooks.jsonl"));
    assert.strictEqual(rows[0].registered_hooks, NAMES.length);
    assert.strictEqual(rows[0].orphan_hooks, 0);
    assert.strictEqual(rows[0].wiring_count, NAMES.length + 1);
  });
}

test("hook test runner still flags a rogue exec-form hook that the registry does not list", () => {
  const dir = tempDir("hook-readers-runner-");
  for (const rel of ["scripts/hooks/test.js", "scripts/hooks/lib/hook-entry.js", "scripts/hooks/lib/legacy-hook-commands.json"]) {
    put(path.join(dir, rel), fs.readFileSync(path.join(ROOT, rel)));
  }
  const registered = NAMES.slice(0, 2);
  put(path.join(dir, "framework", "hooks.registry.json"), JSON.stringify({
    hooks: registered.map((n) => ({ id: n, script: `scripts/hooks/${n}.js`, enabled: true, owner: "framework", registrations: [{ event: "Stop" }] })),
  }));
  put(path.join(dir, "scripts", "hooks", "hook-manifest.json"), JSON.stringify({ hooks: Object.fromEntries(registered.map((n) => [`${n}.js`, {}])) }));
  for (const n of [...registered, "rogue-hook"]) put(path.join(dir, "scripts", "hooks", `${n}.js`), "// hook\n");
  put(path.join(dir, ".claude", "settings.json"), JSON.stringify(settingsOf(exec, [...registered, "rogue-hook"])));
  const r = spawnSync(process.execPath, [path.join(dir, "scripts", "hooks", "test.js"), "--json"], { cwd: dir, encoding: "utf8", timeout: 60000 });
  const out = JSON.parse(r.stdout);
  const rogue = out.results.filter((x) => x.hook === "rogue-hook.js" && /absent from registry/.test(x.message));
  assert.strictEqual(rogue.length, 1);
  assert.strictEqual(rogue[0].severity, "red");
  const missing = out.results.filter((x) => /missing from \.claude\/settings\.json/.test(x.message));
  assert.deepStrictEqual(missing, [], "registered exec-form hooks must count as present in settings");
});
