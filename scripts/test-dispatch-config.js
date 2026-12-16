#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const GHOST = /gemini-3-pro-preview\b|gemini-3\.1-flash-lite-preview\b|gemini-2\.5-flash-lite-preview-09-2025\b|gemini-2\.0-flash-exp\b|gemini-3-flash\b/;

let failures = 0;
const fail = (msg) => {
  failures++;
  console.error("  FAIL: " + msg);
};
const ok = (msg) => console.log("  ok: " + msg);

function check(label, fn) {
  try {
    fn();
  } catch (e) {
    fail(`${label} — ${e.message}`);
  }
}

check("providers.js", () => {
  const src = read("scripts/hooks/lib/providers.js");
  const codexArgv = src.match(/argv[:=]\s*\["exec",[^\]]*\]/);
  if (!codexArgv)
    throw new Error("could not locate the codex exec argv array");
  if (/--full-auto/.test(codexArgv[0]))
    throw new Error("codex argv still uses DEPRECATED --full-auto");
  if (!/\.\.\.sandboxArgs/.test(codexArgv[0]) || !/sandboxArgs = codexSandboxArgs\(opts\)/.test(src))
    throw new Error("codex argv does not take its sandbox from codexSandboxArgs");
  if (!/safeSpawn\.safeSpawnSync\(toolId, argv/.test(src))
    throw new Error("providers.js no longer routes dispatch through the safe-spawn kernel");
  ok("codex argv picks its sandbox per role and goes through safe-spawn (not --full-auto)");
  if (!/opts\.provider\b/.test(src))
    throw new Error("runProvider lost the opts.provider override");
  if (/GEMINI_DEFAULT|loadGeminiApiKey|GEMINI_CLI_TRUST_WORKSPACE/.test(src))
    throw new Error("providers.js still carries SUNSET-gemini wiring (GEMINI_DEFAULT / loadGeminiApiKey / GEMINI_CLI_TRUST_WORKSPACE)");
  ok("provider-override present; no SUNSET-gemini wiring in providers.js");
});

check("catalog.js", () => {
  const src = read("scripts/dispatch/catalog.js");
  src.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*\/\//.test(line)) return;
    if (GHOST.test(line))
      throw new Error(`ghost model in non-comment line ${i + 1}: ${line.trim()}`);
  });
  ok("no ghost model ids in catalog code");
});

check(".claude/manifest.json", () => {
  const m = JSON.parse(read(".claude/manifest.json"));
  if (/--full-auto/.test(m.providers.openai.syntax))
    throw new Error("manifest openai.syntax still uses --full-auto");
  if (m.providers.gemini)
    throw new Error("manifest.providers still carries a SUNSET gemini provider block");
  if (!m.providers.antigravity || m.providers.antigravity.cli !== "agy")
    throw new Error("manifest.providers.antigravity (cli:agy) missing");
  if (GHOST.test(m.providers.antigravity.default_model))
    throw new Error(`manifest antigravity.default_model is a ghost: ${m.providers.antigravity.default_model}`);
  ok(`manifest clean (antigravity→${m.providers.antigravity.default_model}, no gemini block)`);
});

check("scaffold-core.js", () => {
  const src = read("scripts/mc/scaffold-core.js");
  const block = src.match(/openai:\s*\{[\s\S]*?antigravity:\s*\{[\s\S]*?\}/);
  if (!block) throw new Error("could not locate generated providers block (expected antigravity)");
  if (/cli:\s*"gemini"/.test(src))
    throw new Error("scaffold still emits a gemini provider block for new products");
  if (/--full-auto/.test(block[0]) && !/DEPRECATED/.test(block[0]))
    throw new Error("scaffold still emits --full-auto for new products");
  if (GHOST.test(block[0].replace(/\/\/[^\n]*/g, "")))
    throw new Error("scaffold emits a ghost antigravity default for new products");
  ok("scaffold-core emits antigravity (agy) dispatch config for new products");
});

for (const spec of [
  ".claude/agents/engineering/security/reviewer.md",
]) {
  check(spec, () => {
    const src = read(spec);
    const pm = src.match(/provider_model:\s*(\S+)/);
    if (!pm) throw new Error("no provider_model in frontmatter");
    if (GHOST.test(pm[1])) throw new Error(`security-reviewer provider_model is a ghost: ${pm[1]}`);
    const prov = src.match(/\nprovider:\s*(\S+)/);
    if (!prov || prov[1] !== "antigravity")
      throw new Error(`security-reviewer provider should be antigravity, got ${prov ? prov[1] : "none"}`);
    ok(`security-reviewer provider=antigravity, provider_model real: ${pm[1]}`);
  });
}

check("dispatch-agent.js", () => {
  const src = read("scripts/dispatch-agent.js");
  if (!/--provider/.test(src) || !/providerOverride/.test(src))
    throw new Error("dispatch-agent lost the --provider override");
  ok("dispatch-agent supports --provider/--model override");
});

check("antigravity primary-model agreement", () => {
  const grab = (file, re, label) => {
    const m = read(file).match(re);
    if (!m) throw new Error(`could not read antigravity model from ${label}`);
    return { label, model: m[1] };
  };
  const points = [
    grab("scripts/hooks/lib/providers.js",
      /antigravity:\s*\{[\s\S]*?default_model:\s*process\.env\.ANTIGRAVITY_MODEL\s*\|\|\s*"([^"]+)"/, "providers.antigravity.default_model"),
    grab("scripts/dispatch/catalog.js",
      /id:\s*"antigravity",[\s\S]*?defaultModel:\s*"([^"]+)"/, "catalog.antigravity.defaultModel"),
    grab("scripts/mc/scaffold-core.js",
      /const SHIPPED_PROVIDER_DEFAULTS = Object\.freeze\(\{[\s\S]*?antigravity:\s*Object\.freeze\(\{\s*default_model:\s*"([^"]+)"/, "scaffold.SHIPPED_PROVIDER_DEFAULTS.antigravity.default_model"),
    grab(".claude/agents/engineering/security/reviewer.md",
      /provider_model:\s*(\S+)/, "security-reviewer.provider_model"),
  ];
  const manifest = JSON.parse(read(".claude/manifest.json"));
  points.push({ label: "manifest.antigravity.default_model", model: manifest.providers.antigravity.default_model });
  const pf = JSON.parse(read(".claude/agents/president/_system/policy/provider-fallback.json"));
  const secPolicy = pf.policies["security-reviewer"] || pf.policies.redteam;
  points.push({ label: "provider-fallback.security.primary", model: String(secPolicy.primary).split(":").pop() });

  const distinct = [...new Set(points.map((p) => p.model))];
  if (distinct.length !== 1) {
    const detail = points.map((p) => `${p.label}=${p.model}`).join(", ");
    throw new Error(`antigravity primary model DRIFT across dispatch points: ${detail}`);
  }
  ok(`antigravity primary model agrees everywhere: ${distinct[0]}`);
});

check("openai default-model agreement", () => {
  const grab = (file, re, label) => {
    const m = read(file).match(re);
    if (!m) throw new Error(`could not read the openai model from ${label}`);
    return { label, model: m[1] };
  };
  const points = [
    grab("scripts/hooks/lib/providers.js",
      /const OPENAI_DEFAULT = process\.env\.OPENAI_FLAGSHIP_MODEL \|\| "([^"]+)"/, "providers.OPENAI_DEFAULT"),
    grab("scripts/dispatch/catalog.js",
      /id:\s*"openai",[\s\S]*?defaultModel:\s*"([^"]+)"/, "catalog.openai.defaultModel"),
    grab("scripts/mc/scaffold-core.js",
      /const SHIPPED_PROVIDER_DEFAULTS = Object\.freeze\(\{[\s\S]*?openai:\s*Object\.freeze\(\{\s*default_model:\s*"([^"]+)"/, "scaffold.SHIPPED_PROVIDER_DEFAULTS.openai.default_model"),
    grab("scripts/delta-canonical-dispatch-smoke.js",
      /process\.env\.OPENAI_FLAGSHIP_MODEL \|\| "([^"]+)"/, "delta-canonical-dispatch-smoke.OPENAI_FLAGSHIP_MODEL"),
    grab("scripts/delta-final-gauntlet.js",
      /env\.OPENAI_FLAGSHIP_MODEL = "([^"]+)"/, "delta-final-gauntlet.OPENAI_FLAGSHIP_MODEL"),
  ];
  const manifest = JSON.parse(read(".claude/manifest.json"));
  points.push({ label: "manifest.openai.default_model", model: manifest.providers.openai.default_model });
  const reg = JSON.parse(read(".claude/agents/_org/role-registry.json"));
  const sec = (reg.roles || reg)["security-reviewer"];
  if (!sec || !sec.second_pass || sec.second_pass.provider !== "openai")
    throw new Error("role registry: security-reviewer has no openai second_pass");
  points.push({ label: "registry.security-reviewer.second_pass", model: sec.second_pass.model });
  const pol = reg.model_policy && reg.model_policy.security_2nd_pass;
  if (!pol || pol.provider !== "openai") throw new Error("role registry: model_policy.security_2nd_pass is not openai");
  points.push({ label: "registry.model_policy.security_2nd_pass", model: pol.model });

  const distinct = [...new Set(points.map((p) => p.model))];
  if (distinct.length !== 1) {
    const detail = points.map((p) => `${p.label}=${p.model}`).join(", ");
    throw new Error(`openai default model DRIFT (it must equal the security panel's GPT pass model): ${detail}`);
  }
  ok(`openai default model agrees everywhere, security GPT pass included: ${distinct[0]}`);
});

console.log("");
if (failures) {
  console.error(`test-dispatch-config: ${failures} FAILURE(S)`);
  process.exit(1);
}
console.log("test-dispatch-config: all dispatch-config invariants hold");
process.exit(0);
