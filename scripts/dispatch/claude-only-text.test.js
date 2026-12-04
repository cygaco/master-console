"use strict";
const test = require("node:test");
const assert = require("node:assert");
const t = require("./claude-only-text");
const sc = require("./security-choice");

const NF = (id) => ({ ok: false, reason: `tool '${id}' not found on PATH` });

test("the label is the one the review runner and the checks use", () => {
  assert.equal(t.LABEL, sc.CLAUDE_ONLY_LINE);
});

test("next step: setting off gives the setting line, whatever the sign-in state", () => {
  for (const optIn of [false, undefined, null, "true", 1]) {
    assert.equal(t.claudeOnlyNextStep({ optIn, signedIn: { openai: false, antigravity: false } }), t.SETTING_OFF);
  }
  assert.equal(t.claudeOnlyNextStep(), t.SETTING_OFF);
});

test("next step: setting on and Gemini (agy) unreadable", () => {
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: { openai: false, antigravity: null } }), t.AGY_UNKNOWN);
});

test("next step: setting on and Codex unreadable, with and without a reason", () => {
  const s = { openai: null, antigravity: false };
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: s }), t.codexUnknown());
  const withReason = t.claudeOnlyNextStep({ optIn: true, signedIn: s, reasons: { openai: "no safe codex candidate" } });
  assert.equal(withReason, t.codexUnknown("no safe codex candidate"));
  assert.match(withReason, /\(no safe codex candidate\)/);
  assert.doesNotMatch(t.codexUnknown(), /\(/);
});

test("next step: setting on and a lab signed in says its review is needed", () => {
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: { openai: true, antigravity: false } }), t.labSignedIn("openai"));
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: { openai: false, antigravity: true } }), t.labSignedIn("antigravity"));
});

test("next step: setting on and both labs known signed out gives none", () => {
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: { openai: false, antigravity: false } }), null);
});

test("next step: a missing sign-in value is unknown, never signed out", () => {
  assert.equal(t.claudeOnlyNextStep({ optIn: true }), t.AGY_UNKNOWN);
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: {} }), t.AGY_UNKNOWN);
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: { antigravity: false } }), t.codexUnknown());
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: { openai: false } }), t.AGY_UNKNOWN);
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: "false" }), t.AGY_UNKNOWN);
});

test("no line a person reads names a provider id", () => {
  const lines = [
    t.SETTING_OFF, t.AGY_UNKNOWN, t.codexUnknown(), t.codexUnknown("a reason"), t.labSignedIn("openai"), t.labSignedIn("antigravity"), t.ON_NOTICE, t.OFF_NOTICE,
  ];
  for (const p of ["openai", "antigravity"]) {
    for (const v of [true, false, null]) {
      for (const presence of ["installed", "not installed", "unreadable"]) lines.push(t.labStatusLine(p, v, { presence, reason: "why" }));
    }
  }
  for (const l of lines) assert.doesNotMatch(l.replace("@openai/codex", "").replace("Antigravity agy tool", ""), /openai|antigravity/i, l);
});

test("labPresence: not found, installed, a refusal and a throw", () => {
  assert.deepStrictEqual(t.labPresence("openai", { resolveTool: NF }), { presence: "not installed", reason: null });
  assert.deepStrictEqual(t.labPresence("antigravity", { resolveTool: () => ({ ok: true, path: "/x/agy" }) }), { presence: "installed", reason: null });
  const refused = t.labPresence("openai", { resolveTool: () => ({ ok: false, reason: "no safe codex candidate (npm-package-unvalidated)" }) });
  assert.equal(refused.presence, "unreadable");
  assert.match(refused.reason, /no safe codex candidate/);
  const thrown = t.labPresence("antigravity", { resolveTool: () => { throw new Error("boom"); } });
  assert.deepStrictEqual(thrown, { presence: "unreadable", reason: "boom" });
  assert.equal(t.labPresence("nope", { resolveTool: NF }).presence, "unreadable");
});

test("labPresence looks up the right tool for each lab", () => {
  const seen = [];
  t.labPresence("openai", { resolveTool: (id) => (seen.push(id), NF(id)) });
  t.labPresence("antigravity", { resolveTool: (id) => (seen.push(id), NF(id)) });
  assert.deepStrictEqual(seen, ["codex", "agy"]);
});

test("labStatusLine: each state reads differently, and unreadable never reads as signed out", () => {
  const np = { presence: "not installed", reason: null };
  assert.match(t.labStatusLine("openai", true, { presence: "installed" }), /^Codex: signed in/);
  assert.match(t.labStatusLine("openai", false, np), /^Codex: not installed/);
  assert.match(t.labStatusLine("antigravity", false, np), /^Gemini \(agy\): not installed/);
  assert.match(t.labStatusLine("openai", false, { presence: "installed" }), /^Codex: signed out/);
  assert.match(t.labStatusLine("antigravity", false), /^Gemini \(agy\): signed out/);
  for (const v of [null, undefined]) {
    assert.doesNotMatch(t.labStatusLine("openai", v, { presence: "unreadable", reason: "r" }), /signed out|not installed/);
    assert.doesNotMatch(t.labStatusLine("antigravity", v, { presence: "not installed" }), /signed out|not installed:/);
    assert.equal(t.labStatusLine("antigravity", v, null), t.AGY_UNKNOWN);
  }
});

test("labRefusalReasons: a refusal or a throw is reported, a clean absence or a found tool is not", () => {
  assert.deepStrictEqual(sc.labRefusalReasons({ resolveTool: NF }), {});
  assert.deepStrictEqual(sc.labRefusalReasons({ resolveTool: (id) => ({ ok: true, path: `/x/${id}` }) }), {});
  const r = sc.labRefusalReasons({ resolveTool: (id) => (id === "codex" ? { ok: false, reason: "unvalidated" } : (() => { throw new Error("bad"); })()) });
  assert.deepStrictEqual(r, { openai: "unvalidated", antigravity: "bad" });
});

const IN = { openai: true, antigravity: true };
test("next step, setting off, nothing known: one line that is true whatever the sign-in state", () => {
  assert.equal(t.claudeOnlyNextStep({ optIn: false, signedIn: { openai: true, antigravity: null } }), t.SETTING_OFF);
  assert.match(t.SETTING_OFF, /both signed out or not installed/);
  assert.match(t.SETTING_OFF, /set mc\.securityClaudeOnlyFallback to true/);
});

test("next step, setting off, with the labs that gave no result: names each with a fix for its presence", () => {
  const missing = ["antigravity", "openai"];
  const presence = { openai: { presence: "not installed" }, antigravity: { presence: "installed" } };
  const line = t.claudeOnlyNextStep({ optIn: false, missing, presence });
  assert.ok(line.startsWith(t.SETTING_OFF.split(" Otherwise")[0]), line);
  assert.match(line, /Gemini \(agy\) gave no result: open agy and sign in, then run the review again/);
  assert.match(line, /Codex gave no result: it is not installed, so install it/);
});

test("next step, setting on: an unreadable lab comes first, even when another lab is signed in", () => {
  const out = t.claudeOnlyNextStep({ optIn: true, signedIn: { openai: null, antigravity: true }, missing: ["openai"] });
  assert.equal(out, t.codexUnknown());
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: { openai: true, antigravity: null } }), t.AGY_UNKNOWN);
});

test("next step, setting on: Gemini signed in and Codex not installed names only Codex, with no off-PATH alternative", () => {
  const out = t.claudeOnlyNextStep({
    optIn: true, signedIn: { openai: false, antigravity: true }, missing: ["openai"], presence: { openai: { presence: "not installed" } },
  });
  assert.match(out, /Codex gave no result: it is not installed, so install it \(npm i -g @openai\/codex\), then run codex login/);
  assert.doesNotMatch(out, /PATH|Gemini/);
});

test("next step, setting on: Codex signed out but installed names the sign-in only", () => {
  const out = t.claudeOnlyNextStep({
    optIn: true, signedIn: { openai: false, antigravity: true }, missing: ["openai"], presence: { openai: { presence: "installed" } },
  });
  assert.match(out, /Codex gave no result: run codex login, then run the review again/);
  assert.doesNotMatch(out, /PATH/);
});

test("next step, setting on: a signed-in lab that gave no result is told to run the review again, with no off-PATH line", () => {
  const out = t.claudeOnlyNextStep({ optIn: true, signedIn: { openai: true, antigravity: false }, missing: ["openai"], presence: { openai: { presence: "installed" } } });
  assert.match(out, /Codex is signed in but gave no result: run the review again/);
  assert.doesNotMatch(out, /off PATH/);
});

test("next step, setting on: both labs known signed out gives none, whatever missing says", () => {
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: { openai: false, antigravity: false }, missing: ["openai", "antigravity"] }), null);
});

test("lookups read own properties only: a prototype key is not a lab, a name, a hint or a refusal reason", () => {
  assert.equal(t.labName("constructor"), "constructor");
  assert.equal(t.labName("toString"), "toString");
  assert.equal(t.labPresence("constructor", { resolveTool: NF }).presence, "unreadable");
  assert.match(t.labStatusLine("__proto__", false, { presence: "not installed" }), /install it and sign in/);
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: Object.create({ openai: false, antigravity: false }) }), t.AGY_UNKNOWN);
  assert.equal(t.claudeOnlyNextStep({ optIn: true, signedIn: { openai: null, antigravity: false }, reasons: Object.create({ openai: "inherited" }) }), t.codexUnknown());
  assert.equal(t.claudeOnlyNextStep({ optIn: false, missing: ["constructor", "__proto__"] }), t.SETTING_OFF);
});

test("a refusal reason is one plain line: control characters stripped, whitespace collapsed, whitespace-only means none", () => {
  const messy = t.codexUnknown("no\u0000 safe\n\tcodex\u001b[31m   candidate\r\n");
  assert.match(messy, /\(no safe codex \[31m candidate\)/);
  assert.doesNotMatch(messy, /[\u0000-\u001f]/);
  for (const blank of ["   ", "\n\t ", "\u0000\u0007", "", null, undefined]) assert.equal(t.codexUnknown(blank), t.codexUnknown(), JSON.stringify(blank));
  const pres = t.labPresence("openai", { resolveTool: () => ({ ok: false, reason: "bad\u0000\n  thing" }) });
  assert.equal(pres.reason, "bad thing");
  assert.equal(t.labPresence("openai", { resolveTool: () => ({ ok: false, reason: "  \n " }) }).presence, "unreadable");
});

test("one test for a tool that is cleanly not on PATH, and security-choice's display helper uses it", () => {
  assert.equal(t.isNotFoundOnPath("tool 'codex' not found on PATH"), true);
  for (const no of ["no safe codex candidate", "tool 'codex' not found on PATH (extra)", "", null, undefined]) assert.equal(t.isNotFoundOnPath(no), false, String(no));
  assert.deepStrictEqual(sc.labRefusalReasons({ resolveTool: (id) => ({ ok: false, reason: `tool '${id}' not found on PATH` }) }), {});
  assert.deepStrictEqual(sc.labRefusalReasons({ resolveTool: (id) => ({ ok: false, reason: id === "codex" ? "no safe codex candidate" : `tool '${id}' not found on PATH` }) }), { openai: "no safe codex candidate" });
});

test("no line suggests that signing in to Gemini alone gets the full review through", () => {
  const lines = [t.SETTING_OFF, t.ON_NOTICE, t.OFF_NOTICE, t.AGY_UNKNOWN, t.codexUnknown(), t.labSignedIn("openai"), t.labSignedIn("antigravity")];
  for (const p of ["openai", "antigravity"]) for (const v of [true, false, null]) for (const presence of ["installed", "not installed", "unreadable"]) lines.push(t.labStatusLine(p, v, { presence }));
  for (const optIn of [true, false]) {
    for (const signedIn of [{ openai: false, antigravity: true }, { openai: true, antigravity: true }, { openai: false, antigravity: false }]) {
      for (const missing of [[], ["openai"], ["antigravity"], ["openai", "antigravity"]]) lines.push(t.claudeOnlyNextStep({ optIn, signedIn, missing, presence: { openai: { presence: "not installed" } } }));
    }
  }
  for (const l of lines.filter(Boolean)) {
    assert.doesNotMatch(l, /Codex or Gemini|Gemini or Codex|two-lab|cross-family/i, l);
    assert.doesNotMatch(l, /sign in to Gemini[^.]*(second lab|review through|counts)/i, l);
    assert.doesNotMatch(l, /Gemini[^.;]*(second lab the full review needs)/, l);
  }
  assert.match(t.ON_NOTICE, /full security review needs Codex as its second lab/);
  assert.match(t.labStatusLine("openai", false, { presence: "installed" }), /full security review needs Codex/);
  assert.match(t.labStatusLine("antigravity", false, { presence: "installed" }), /one-pass review uses Gemini \(agy\); in the full review it is optional/);
});

test("next step, setting on, both labs signed in: no line mentions PATH or says a review by Claude alone can count", () => {
  for (const missing of [undefined, [], ["openai"], ["antigravity"], ["openai", "antigravity"]]) {
    const out = t.claudeOnlyNextStep({ optIn: true, signedIn: IN, missing });
    const text = out === null ? "" : out;
    assert.doesNotMatch(text, /PATH/);
    assert.doesNotMatch(text, /Claude alone can count|to let it count|its own result is needed/);
  }
  assert.doesNotMatch(t.ON_NOTICE, /its own result is needed/);
});
