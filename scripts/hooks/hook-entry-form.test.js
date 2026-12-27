"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const PREFIX = "${CLAUDE_PROJECT_DIR}/";
const SEED = "scripts/public-repo/seeds/.claude/settings.json";
const FILES = ["_mc/settings/defaults.json", ".claude/settings.json", SEED].filter((rel) => rel !== SEED || fs.existsSync(path.join(ROOT, rel)));

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
}

function entriesOf(rel) {
  const s = readJson(rel);
  const out = [];
  for (const [event, groups] of Object.entries(s.hooks || {})) {
    for (const g of groups) for (const hook of g.hooks) out.push({ where: `${event} ${g.matcher || "(no matcher)"}`, hook });
  }
  for (const [name, v] of Object.entries(s._disabled_hooks || {})) {
    out.push({ where: `switched off: ${name}`, hook: v.hook });
  }
  return out;
}

function registryHandlers() {
  const reg = readJson("framework/hooks.registry.json");
  const byScript = new Map();
  for (const h of reg.hooks) if (h.handler) byScript.set(h.script, h.handler);
  return byScript;
}

const scriptOf = (hook) => String(hook.args[0]).slice(PREFIX.length);

for (const rel of FILES) {
  test(`${rel}: every hook entry starts node directly with a project-relative script`, () => {
    const entries = entriesOf(rel);
    assert.ok(entries.length > 0, "the file holds no hook entries");
    for (const { where, hook } of entries) {
      const label = `${rel} ${where}`;
      assert.strictEqual(hook.type, "command", `${label}: type`);
      assert.strictEqual(hook.command, "node", `${label}: command must be exactly "node", got ${JSON.stringify(hook.command)}`);
      assert.ok(Array.isArray(hook.args) && hook.args.length >= 1, `${label}: args must list the script`);
      assert.ok(typeof hook.args[0] === "string" && hook.args[0].startsWith(PREFIX), `${label}: first arg must start with ${PREFIX}`);
      assert.ok(!hook.args[0].includes('"') && !/\$CLAUDE_PROJECT_DIR/.test(hook.args[0].replace("${CLAUDE_PROJECT_DIR}", "")), `${label}: no bare variable or quotes in the script path`);
    }
  });

  test(`${rel}: every hook entry names a script that exists in the repo`, () => {
    for (const { where, hook } of entriesOf(rel)) {
      const script = scriptOf(hook);
      assert.ok(fs.existsSync(path.join(ROOT, script)), `${rel} ${where}: ${script} does not exist`);
    }
  });

  test(`${rel}: entries keep the timeout and onFailure the hook registry gives their script`, () => {
    const handlers = registryHandlers();
    for (const { where, hook } of entriesOf(rel)) {
      const want = handlers.get(scriptOf(hook));
      if (!want) continue;
      for (const [k, v] of Object.entries(want)) {
        assert.strictEqual(hook[k], v, `${rel} ${where}: ${scriptOf(hook)} must carry ${k}=${JSON.stringify(v)}`);
      }
    }
  });
}

test("the hook registry has at least one script with a timeout or onFailure, and each is present in the defaults layer", () => {
  const handlers = registryHandlers();
  assert.ok(handlers.size > 0, "no registry hook sets a handler field; this test would check nothing");
  const present = new Set(entriesOf("_mc/settings/defaults.json").map((e) => scriptOf(e.hook)));
  for (const script of handlers.keys()) assert.ok(present.has(script), `${script} has handler fields in the registry but no entry in the defaults layer`);
});
