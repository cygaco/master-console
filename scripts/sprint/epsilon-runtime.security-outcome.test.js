"use strict";
const mcEnv = require("../hooks/lib/mc-env");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
mcEnv.setEnv("ATTEST_SECRET_FILE", path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ert-outcome-secret-")), "secret"));
require("../lib/hermetic-events-home").pin({ realRoot: path.resolve(__dirname, "..", ".."), prefix: "ert-outcome-events-" });
const { test } = require("node:test");
const assert = require("node:assert");
const rt = require("./epsilon-runtime");

const SPRINT = "SP-OUTCOME-T1";
const ROLES = {
  "backend-reviewer": { provider: "openai", model: "gpt-5.5", kind: "reviewer", binding_verdict: true, home: "engineering" },
  "security-reviewer": { provider: "openai", model: "gpt-5.5", kind: "reviewer", binding_verdict: true, home: "engineering" },
};
const REGISTRY = {
  rows: [
    { role: "backend-reviewer", step: "gauntlet", condition: "always", mode: "block", order: 20 },
    { role: "security-reviewer", step: "gauntlet", condition: "always", mode: "block", order: 40 },
  ],
};
const COMP = { unit_types: ["backend"], max_risk: "low", domains: [] };
const DECISION = {
  package: "touchpoint",
  focused: { files: ["scripts/sprint/x.js"], tests: [] },
  touchpoint: { files: [] },
  trailer: { change: "bugfix", blast: "minor" },
  security: { hit: true, by: ["path"] },
  stages: [
    { stage: 4, name: "review", kind: "agents", stop_on_fail: true, roster: [{ role: "backend-reviewer", passes: ["primary"], files: ["scripts/sprint/x.js"] }] },
    { stage: 5, name: "security-deep", kind: "agents", stop_on_fail: true, roster: [{ role: "security-reviewer", passes: ["primary"], files: ["scripts/sprint/x.js"] }] },
  ],
};
const allSatisfied = (args) => ({ ok: true, roles: args.roles.map((role) => ({ role, satisfied: true, status: "ran" })), labels: [] });

function opts(securityOut) {
  const spawns = [];
  return {
    spawns,
    o: {
      registry: REGISTRY,
      roles: ROLES,
      dispatch: true,
      logFn: () => {},
      run: () => ({ status: 0, stdout: "ok" }),
      spawn: (a) => {
        spawns.push(a.role);
        return a.role === "security-reviewer" ? { route: a.route, ...securityOut } : { spawned: true, ok: true, recorded: true, route: a.route };
      },
      verifyGauntlet: allSatisfied,
      claudeOnlyOptIn: () => false,
    },
  };
}

test("a runner that held the review fails the step even when every role has a signed liveness record", () => {
  const { o } = opts({ spawned: true, ok: false, recorded: true, review_verdict: "error", review_reason: "the review runner returned verdict \"error\": the panel needs two labs" });
  const out = rt.conductGauntletStep(COMP, SPRINT, DECISION, o);
  assert.strictEqual(out.halt_reason, rt.SECURITY_REVIEW_HELD);
  assert.strictEqual(out.verify.ok, false);
  assert.match(out.message, /the security review did not pass: .*the panel needs two labs/);
  const sec = out.dispatched.find((d) => d.role === "security-reviewer");
  assert.match(sec.held, /the panel needs two labs/);
});

test("a runner that exits ok but reports fail, error or blocked fails the step", () => {
  for (const verdict of ["fail", "error", "blocked", "FAIL", "banana"]) {
    const { o } = opts({ spawned: true, ok: true, recorded: true, review_verdict: verdict, review_reason: `the review runner returned verdict "${verdict}"` });
    const out = rt.conductGauntletStep(COMP, SPRINT, DECISION, o);
    assert.strictEqual(out.halt_reason, rt.SECURITY_REVIEW_HELD, verdict);
    assert.strictEqual(out.verify.ok, false, verdict);
  }
});

test("a runner that could not be started fails the step with its reason", () => {
  const { o } = opts({ spawned: false, ok: false, recorded: false, reason: "spawn failed: ENOENT" });
  const out = rt.conductGauntletStep(COMP, SPRINT, DECISION, o);
  assert.strictEqual(out.halt_reason, rt.SECURITY_REVIEW_HELD);
  assert.match(out.message, /spawn failed: ENOENT/);
});

test("a runner that exits ok but reports no verdict, an empty one or an unknown one fails the step", () => {
  for (const extra of [{}, { review_verdict: null }, { review_verdict: "" }, { review_verdict: "   " }, { review_verdict: 1 }, { review_verdict: "passed" }]) {
    const { o } = opts({ spawned: true, ok: true, recorded: true, ...extra });
    const out = rt.conductGauntletStep(COMP, SPRINT, DECISION, o);
    assert.strictEqual(out.halt_reason, rt.SECURITY_REVIEW_HELD, JSON.stringify(extra));
    assert.strictEqual(out.verify.ok, false, JSON.stringify(extra));
    assert.match(out.message, /the security review did not pass: the review runner/, JSON.stringify(extra));
  }
  const plan = { role: "security-reviewer", route: rt.ROUTE.DISPATCH_AGENT };
  assert.match(rt.securityHoldReason(plan, { ok: true }), /reported no verdict/);
  assert.match(rt.securityHoldReason(plan, { ok: true, review_verdict: "" }), /reported no verdict/);
  const bare = opts({ spawned: true, ok: true, recorded: true });
  assert.strictEqual(rt.conductStep("gauntlet", COMP, SPRINT, bare.o).halt_reason, rt.SECURITY_REVIEW_HELD);
});

test("a runner pass leaves the step exactly as before, and still needs the liveness records", () => {
  for (const extra of [{ review_verdict: "pass" }, { review_verdict: "warn" }, { review_verdict: "PASS" }]) {
    const { o } = opts({ spawned: true, ok: true, recorded: true, ...extra });
    const out = rt.conductGauntletStep(COMP, SPRINT, DECISION, o);
    assert.strictEqual(out.halt_reason, null, JSON.stringify(extra));
    assert.strictEqual(out.verify.ok, true);
    assert.strictEqual(out.message, undefined);
    assert.ok(!("held" in out.dispatched.find((d) => d.role === "security-reviewer")));
  }
  const { o } = opts({ spawned: true, ok: true, recorded: true, review_verdict: "pass" });
  o.verifyGauntlet = (args) => ({ ok: false, roles: args.roles.map((role) => ({ role, satisfied: role !== "security-reviewer", status: role === "security-reviewer" ? "no-record" : "ran" })) });
  const out = rt.conductGauntletStep(COMP, SPRINT, DECISION, o);
  assert.notStrictEqual(out.halt_reason, null);
  assert.notStrictEqual(out.verify.ok, true);
});

test("a security role summoned in-process is judged by its records, not as a runner", () => {
  assert.strictEqual(rt.securityHoldReason({ role: "security-reviewer", route: rt.ROUTE.CLAUDE_AGENT }, { spawned: false, ok: false, reason: "requires-orchestrator" }), null);
  assert.strictEqual(rt.securityHoldReason({ role: "backend-reviewer", route: rt.ROUTE.DISPATCH_AGENT }, { spawned: true, ok: false }), null);
  assert.match(rt.securityHoldReason({ role: "security-reviewer", route: rt.ROUTE.DISPATCH_AGENT }, { spawned: true, ok: false }), /did not report a pass/);
});

test("the plain conduct path halts on a security review the runner did not pass", () => {
  const { o } = opts({ spawned: true, ok: false, recorded: true, review_verdict: "fail", review_reason: "the review runner returned verdict \"fail\"" });
  const out = rt.conductStep("gauntlet", COMP, SPRINT, o);
  assert.strictEqual(out.halt_reason, rt.SECURITY_REVIEW_HELD);
  assert.match(out.message, /verdict "fail"/);
  const pass = opts({ spawned: true, ok: true, recorded: true, review_verdict: "pass" });
  const ok = rt.conductStep("gauntlet", COMP, SPRINT, pass.o);
  assert.ok(!("halt_reason" in ok) && !("message" in ok), "a pass adds nothing to the result");
});

test("the runner's verdict and reason are read from what it printed", () => {
  const plan = { role: "security-reviewer", step: "gauntlet", route: rt.ROUTE.DISPATCH_AGENT, provider: "openai", model: "m" };
  const held = rt.interpretSpawn({ status: 1, stdout: "progress\n" + JSON.stringify({ ok: false, verdict: "error", panel: { floor: { reason: "only one family ran" } } }) + "\n" }, plan, true);
  assert.strictEqual(held.review_verdict, "error");
  assert.match(held.review_reason, /verdict "error": only one family ran/);
  const failed = rt.interpretSpawn({ status: 0, stdout: JSON.stringify({ ok: true, verdict: "fail" }) }, plan, true);
  assert.strictEqual(failed.ok, true);
  assert.match(rt.securityHoldReason(plan, failed), /verdict "fail"/);
  const early = rt.interpretSpawn({ status: 2, stdout: "", stderr: JSON.stringify({ ok: false, error: "packet_snapshot_failed", detail: "EACCES" }) }, plan, true);
  assert.strictEqual(early.review_verdict, null);
  assert.match(early.review_reason, /stopped \(exit 2\): packet_snapshot_failed: EACCES/);
  const other = rt.interpretSpawn({ status: 0, stdout: JSON.stringify({ ok: true, verdict: "fail" }) }, { ...plan, role: "backend-reviewer" }, true);
  assert.ok(!("review_verdict" in other) && !("review_reason" in other), "only the security role carries the runner outcome");
});

{
  const { test: t2 } = require("node:test");
  const assert2 = require("node:assert");
  const rt2 = require("./epsilon-runtime");
  const text = require("../dispatch/claude-only-text");
  const stepOf = (extra) => ({ verdict: "error", error: "e".repeat(600), detail: "d".repeat(300), claude_only_declined: "declined", below_bar: true, ...extra });
  t2("the next step comes first in the runner reason and survives a long runner error", () => {
    const out = rt2.securityRunnerOutcome({ stdout: "", stderr: "" }, stepOf({ claude_only_next_step: text.SETTING_OFF }), 1);
    assert2.ok(out.review_reason.includes(text.SETTING_OFF), out.review_reason);
    assert2.ok(out.review_reason.indexOf(text.SETTING_OFF) < out.review_reason.indexOf("eeee"));
    assert2.strictEqual(out.claude_only_next_step, text.SETTING_OFF);
    const held = rt2.securityHoldReason({ role: require("../dispatch/provenance-verifier").PANEL_ROLE, route: "dispatch-agent" }, { ok: false, ...out });
    assert2.ok(held && held.includes(text.SETTING_OFF), String(held));
  });
  t2("a runner reason without a next step is still cut at the cap", () => {
    const out = rt2.securityRunnerOutcome({ stdout: "", stderr: "" }, stepOf({}), 1);
    assert2.ok(out.review_reason.length <= 303, String(out.review_reason.length));
    assert2.ok(!("claude_only_next_step" in out));
  });
  t2("the per-lab lines travel with the outcome for display", () => {
    const labs = { openai: "Codex: not installed — x.", antigravity: "Gemini (agy): signed out — y." };
    const out = rt2.securityRunnerOutcome({ stdout: "", stderr: "" }, stepOf({ claude_only_labs: labs }), 1);
    assert2.deepStrictEqual(out.claude_only_labs, labs);
  });
}
