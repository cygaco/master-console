"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { scanText, scanFile, scanTree, applyPins, PINNED_ALIAS_LINES, FORBIDDEN } = require("./no-legacy-gemini-cli.js");

const neg = [
  '  gemini: { cli: "gemini", default_model: "x", syntax: "gemini {r} -m {model} -p" },',
  '  redteam: "gemini",',
  '  if (provider === "gemini") { doThing(); }',
  '  const TOOL_IDS = new Set(["claude", "codex", "gemini", "agy"]);',
  '  childEnv.GEMINI_API_KEY = loadKey();',
  '  if (process.env.GOOGLE_API_KEY) { useKey(); }',
  '  childEnv.GEMINI_CLI_TRUST_WORKSPACE = "true";',
  '  const trustArgs = ["--skip-trust"];',
  '  if (hasValidGeminiOAuth()) return;',
  '  const k = loadGeminiApiKey();',
  '  const geminiTrustBypass = env.MC_GEMINI_TRUST_BYPASS === "1";',
  '  execSync("gemini models list");',
  '  const r = runShell(`gemini -m ${model} --prompt ""`);',
  '  const version = execSync("gemini --version");',
].join("\n");
const pos = [
  "const ANTIGRAVITY = {",
  '  id: "antigravity",',
  '  cli: "agy",',
  '  default_model: process.env.ANTIGRAVITY_MODEL || "gemini-3.1-pro-high",',
  '  agyModelName: "Gemini 3.1 Pro (High)",',
  '  fallback: "openai",',
  '  syntax: "agy --model {model} --print-timeout 90s -p",',
  "};",
  'const roles = { "security-reviewer": { provider: "antigravity", model: "gemini-3.1-pro-high", effort: null } };',
  'const passes = [{ provider: "antigravity", model: "gemini-3.1-pro-high", key: "primary" }, { provider: "openai", model: "gpt-5.6-sol", key: "second_pass" }];',
  'const models = ["gemini-3.1-pro-high", "gemini-3.5-flash", "gemini-2.5-flash"];',
].join("\n");

test("negative fixtures: EVERY forbidden form is caught (no-narrow)", () => {
  const vios = scanText(neg);
  assert.ok(vios.length > 0, "negative fixtures produced no violations at all");
  const caught = new Set(vios.map((v) => v.form));
  for (const f of FORBIDDEN) {
    assert.ok(
      caught.has(f.form),
      `form '${f.form}' (${f.desc}) was NOT caught — the enforcer NARROWED. Caught: ${[...caught].join(", ")}`,
    );
  }
});

test("positive fixture: gemini-model-via-agy config is NOT flagged (no-widen)", () => {
  const vios = scanText(pos);
  assert.equal(
    vios.length,
    0,
    `the KEPT gemini-model-via-agy fixture was wrongly flagged (enforcer WIDENED): ${JSON.stringify(vios, null, 2)}`,
  );
});

test("live canonical tree is clean — the gate passes", () => {
  const vios = scanTree();
  assert.equal(
    vios.length,
    0,
    `live tree carries legacy-gemini-CLI wiring:\n${vios.map((v) => `  ${v.file}:${v.line} [${v.form}] ${v.snippet}`).join("\n")}`,
  );
});

test("the retired-name alias pin covers exactly one line in one file", () => {
  const pin = PINNED_ALIAS_LINES[0];
  const hit = (over) => ({ file: pin.file, form: pin.form, snippet: pin.snippet, line: 1, ...over });
  assert.equal(applyPins([hit()]).length, 0);
  assert.equal(applyPins([hit(), hit({ line: 2 })]).length, 1, "a second copy still fails");
  assert.equal(applyPins([hit({ file: "scripts/dispatch/x.js" })]).length, 1, "the same line elsewhere still fails");
  assert.equal(applyPins([hit({ snippet: 'redteam: "gemini",' })]).length, 1, "other wiring in that file still fails");
  assert.equal(applyPins([hit({ form: "gemini-cli-call" })]).length, 1, "another form on that line still fails");
});

test("the pinned alias line is still in the tree (no stale pin)", () => {
  assert.equal(PINNED_ALIAS_LINES.length, 1);
  for (const pin of PINNED_ALIAS_LINES) {
    const raw = scanFile(path.join(__dirname, "..", "..", ...pin.file.split("/")));
    assert.equal(raw.filter((v) => v.form === pin.form && v.snippet === pin.snippet).length, 1, `pin not found once in ${pin.file}`);
  }
});
