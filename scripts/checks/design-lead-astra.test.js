"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const req = (rel) => require(path.join(ROOT, rel));
const { COMBOS } = require("./model-resolution");

test("the default preset's first design-lead entry is gpt-6.3-astra at high; the rest of the chain is kept", () => {
  const preset = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude", "agents", "_org", "presets", "default.json"), "utf8"));
  const chains = preset.roles || preset.chains || preset;
  const chain = chains["design-lead"];
  assert.ok(Array.isArray(chain) && chain.length >= 2, "design-lead has a chain");
  assert.deepStrictEqual(chain[0], { provider: "openai", model: "gpt-6.3-astra", effort: "high" });
  assert.deepStrictEqual(chain.slice(1).map((e) => `${e.provider}/${e.model}`), ["openai/gpt-6.2-sol", "antigravity/gemini-4-carbon-high", "claude/claude-opus-5-5"]);
});

test("the registry pin and the role file's provider effort follow the preset's first entry", () => {
  const reg = req(".claude/agents/_org/role-registry.json");
  const row = (reg.roles || reg)["design-lead"];
  assert.strictEqual(row.provider, "openai");
  assert.strictEqual(row.model, "gpt-6.3-astra");
  assert.strictEqual(row.effort, "high");
  const spec = fs.readFileSync(path.join(ROOT, ".claude", "agents", "product", "design-lead.md"), "utf8");
  const head = spec.split(/\r?\n---/)[0];
  assert.match(head, /^provider_reasoning_effort:\s*high\s*$/m);
});

test("the Claude-first overlay still puts Claude first for design-lead (the person chose that preset)", () => {
  const overlay = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude", "agents", "_org", "presets", "spend-more-on-claude.json"), "utf8"));
  const chains = overlay.roles || overlay.chains || overlay;
  assert.strictEqual(chains["design-lead"][0].provider, "claude");
});

test("no preset resolves a security role to gpt-6.3-astra, under any sign-in combination or channel", () => {
  const MR = req("scripts/dispatch/model-resolve.js");
  const presets = req("scripts/dispatch/presets.js");
  const ids = (presets.listPresets({}) || []).filter((p) => p && !p.error).map((p) => p.id);
  assert.ok(ids.length >= 1, "presets listed");
  const signinFor = (c) => ({ state: "known", providers: { claude: { signedIn: c.claude }, openai: { signedIn: c.openai }, antigravity: { signedIn: c.antigravity } } });
  let checked = 0;
  for (const presetId of ids) {
    const chainsView = MR.effectiveChains({ presetId, activePreset: presetId });
    for (const role of ["security-reviewer", "security_claude_hunter", "security-lead"]) {
      for (const combo of COMBOS) {
        for (const channel of ["in-process", "cli"]) {
          let r = null;
          try { r = MR.resolveRole(role, { channel, signin: signinFor(combo), chainsView }); } catch { r = null; }
          checked++;
          assert.ok(!r || r.model !== "gpt-6.3-astra", `${presetId} ${role} ${combo.name} ${channel} resolved to gpt-6.3-astra`);
        }
      }
    }
  }
  assert.ok(checked >= 24, `resolutions checked: ${checked}`);
});
