"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { writeProductSettings } = require("../scaffold-core");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const KEY = "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS";
const DEFAULTS = "_mc/settings/defaults.json";
const SETTINGS = ".claude/settings.json";
const LOCAL = ".claude/settings.local.json";
const COMPILE = path.join(ROOT, "scripts/mc/settings/compile.js");
const DEFAULTS_BYTES = fs.readFileSync(path.join(ROOT, DEFAULTS));

const json = (v) => JSON.stringify(v, null, 2) + "\n";
const readJson = (dir, rel) => JSON.parse(fs.readFileSync(path.join(dir, rel), "utf8"));
const envEntries = (dir) => Object.entries(readJson(dir, SETTINGS).env || {});

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-agent-teams-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  return dir;
}

function write(dir, rel, data) {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data);
}

function defaultsWith(value) {
  const d = JSON.parse(DEFAULTS_BYTES.toString("utf8"));
  d.env = { ...(d.env || {}) };
  if (value === undefined) delete d.env[KEY];
  else d.env[KEY] = value;
  return Buffer.from(json(d));
}

function installSettings(dir) {
  const lines = [];
  const r = writeProductSettings({ target: dir, mcRoot: ROOT, log: (status, msg) => lines.push(`${status} ${msg}`) });
  assert.ok(!r.settingsLeft, lines.join("\n"));
  return lines;
}

function updateSettings(dir, incomingDefaults) {
  write(dir, DEFAULTS, incomingDefaults);
  const args = [COMPILE, "--defaults", path.join(dir, DEFAULTS), "--out", path.join(dir, SETTINGS)];
  if (fs.existsSync(path.join(dir, LOCAL))) args.push("--local", path.join(dir, LOCAL));
  const r = spawnSync(process.execPath, args, { cwd: dir, env: { ...process.env, CLAUDE_PROJECT_DIR: dir }, encoding: "utf8" });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
}

test("the shipped defaults switch on agent teams", () => {
  assert.strictEqual(JSON.parse(DEFAULTS_BYTES.toString("utf8")).env[KEY], "1");
});

test("a fresh install compiles settings that switch on agent teams", (t) => {
  const dir = project(t);
  write(dir, DEFAULTS, DEFAULTS_BYTES);
  const lines = installSettings(dir);
  const settings = readJson(dir, SETTINGS);
  assert.strictEqual(settings._compiledBy, "mc/settings-compiler/v1", lines.join("\n"));
  assert.strictEqual(settings.env[KEY], "1");
});

test("a fresh install without the defaults layer writes the setting next to the env entries already there", (t) => {
  const dir = project(t);
  installSettings(dir);
  assert.deepStrictEqual(envEntries(dir), [[KEY, "1"]]);

  const own = project(t);
  write(own, SETTINGS, json({ env: { MINE: "a" } }));
  installSettings(own);
  assert.deepStrictEqual(envEntries(own), [["MINE", "a"], [KEY, "1"]]);
});

test("an update from defaults without the setting compiles settings that carry it", (t) => {
  const dir = project(t);
  write(dir, LOCAL, json({ env: { MINE: "a" } }));
  updateSettings(dir, defaultsWith(undefined));
  assert.deepStrictEqual(envEntries(dir), [["MINE", "a"]], "the product before the update");

  updateSettings(dir, DEFAULTS_BYTES);
  assert.deepStrictEqual(Object.fromEntries(envEntries(dir)), { MINE: "a", [KEY]: "1" });
});

for (const [title, local] of [
  ["with no settings of its own", null],
  ["with env entries of its own", { env: { MINE: "a", OTHER: "b" } }],
  ["that sets the switch itself", { env: { [KEY]: "1", MINE: "a" } }],
  ["that turns the switch off itself", { env: { [KEY]: "0" } }],
]) {
  test(`an update of a product that already has the setting, ${title}, leaves the env block entry for entry`, (t) => {
    const dir = project(t);
    if (local) write(dir, LOCAL, json(local));
    updateSettings(dir, defaultsWith("1"));
    const before = envEntries(dir);
    assert.ok(before.some(([k]) => k === KEY), "the product before the update has the setting");

    updateSettings(dir, DEFAULTS_BYTES);
    assert.deepStrictEqual(envEntries(dir), before);
  });
}

for (const [title, env] of [
  ["the switch on", { MINE: "a", [KEY]: "1" }],
  ["the switch off", { [KEY]: "0", MINE: "a" }],
]) {
  test(`setup over settings without the defaults layer, ${title}, leaves the env block entry for entry`, (t) => {
    const dir = project(t);
    write(dir, SETTINGS, json({ env }));
    installSettings(dir);
    assert.deepStrictEqual(envEntries(dir), Object.entries(env));
  });
}
