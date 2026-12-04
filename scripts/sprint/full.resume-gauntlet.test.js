"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const full = require("./full");
const epsilonRuntime = require("./epsilon-runtime");
const gauntletDecision = require("./gauntlet-decision");

function patch(obj, key, fn) {
  const orig = obj[key];
  obj[key] = fn;
  return () => { obj[key] = orig; };
}

const HEAD = "c".repeat(40);
const DECISION = {
  schema: "x", sprint: "SP-RG", package: "full",
  stages: [{ stage: 5, name: "security-deep", kind: "agents", roster: [{ role: "security-reviewer", passes: "all" }] }],
  budget: { wall_ms: 1, dispatches: 1 }, reasons: ["x"],
};
const RAN_AGAIN = /the gauntlet step runs again on resume: a saved note that it ran is not proof that it passed/;

function stubbedSprint() {
  const calls = [];
  const restoreResolve = patch(gauntletDecision, "resolveGauntletDecision", () => ({ decision: DECISION, halt_reason: null, error: null }));
  const restoreConduct = patch(epsilonRuntime, "conductStep", (step, comp, sid, o) => {
    calls.push({ step, dispatch: o && o.dispatch, handoff: (o && o.securityHandoff) || null, decision: (o && o.gauntletDecision) || null });
    if (step !== "gauntlet") return { step, dispatched: [] };
    return { step, halt_reason: null, verify: { ok: true }, dispatched: [], stage_results: [], labels: [] };
  });
  return { calls, restore() { restoreConduct(); restoreResolve(); } };
}

function plant(file, sprintId, steps) {
  fs.writeFileSync(file, JSON.stringify({
    schema: "mc/sprint-full/conducted-steps/v1", sprint: sprintId,
    steps: steps.map((step) => ({ step, dispatch: true, at: "2026-11-28T00:00:00.000Z", ...(step === "gauntlet" ? { head: HEAD } : {}) })),
  }));
}

function resume(sprintId, dir, extra = {}) {
  const state = {
    sprintId, mode: "solo", currentPhase: "boot", preset: { preset_name: "moderate" }, halts: [], timeline: [],
    epsilon: true, epsilonDispatch: true, gauntletPackage: "auto", securityHandoff: extra.securityHandoff || null,
  };
  const lines = [];
  const orig = process.stderr.write;
  process.stderr.write = (chunk) => { lines.push(String(chunk)); return true; };
  let code;
  try {
    code = full.runPhaseLoop(state, { betaVerdict: null, pendingPhase: null, resume: true, ...extra }, {
      pendingIdx: -1,
      phaseFns: full.PHASES.map((p) => () => { state.currentPhase = p; return { ok: true }; }),
      io: { writeHaltReport: () => path.join(dir, "halt.md"), checkpoint: () => {}, heartbeat: () => {} },
      conductedFile: path.join(dir, "conducted-steps.json"),
      head: () => HEAD,
    });
  } finally {
    process.stderr.write = orig;
  }
  return { code, state, stderr: lines.join("") };
}

test("(a) a saved note that the gauntlet ran on this commit does not skip it on resume: the gauntlet is conducted again", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-resume-gauntlet-a-"));
  const sprint = stubbedSprint();
  try {
    plant(path.join(dir, "conducted-steps.json"), "test-sprint-rg-a", ["gauntlet"]);
    const run = resume("test-sprint-rg-a", dir);
    assert.strictEqual(run.code, 0, JSON.stringify(run.state.halts));
    const gauntlet = sprint.calls.filter((c) => c.step === "gauntlet");
    assert.strictEqual(gauntlet.length, 1, `the gauntlet step is conducted, not skipped: ${JSON.stringify(sprint.calls.map((c) => c.step))}`);
    assert.strictEqual(gauntlet[0].dispatch, true);
    assert.match(run.stderr, RAN_AGAIN, "the resume says why the gauntlet runs again");
    assert.doesNotMatch(run.stderr, /the gauntlet step already ran/);
  } finally {
    sprint.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("(b) --resume --security-handoff with a saved gauntlet note hands the hand-off to the gauntlet step and starts its review", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-resume-gauntlet-b-"));
  const handoffFile = path.join(dir, "handoff.json");
  const sprint = stubbedSprint();
  try {
    plant(path.join(dir, "conducted-steps.json"), "test-sprint-rg-b", ["plan", "design", "build", "gauntlet"]);
    const run = resume("test-sprint-rg-b", dir, { securityHandoff: handoffFile });
    assert.strictEqual(run.code, 0, JSON.stringify(run.state.halts));
    const gauntlet = sprint.calls.filter((c) => c.step === "gauntlet");
    assert.strictEqual(gauntlet.length, 1, `the gauntlet step is conducted: ${JSON.stringify(sprint.calls.map((c) => c.step))}`);
    assert.strictEqual(gauntlet[0].handoff, path.resolve(handoffFile), "the gauntlet step is given the hand-off");
    assert.strictEqual(gauntlet[0].dispatch, true, "the review runner is dispatched, not planned only");
    assert.ok(gauntlet[0].decision && gauntlet[0].decision.stages.some((s) => s.roster.some((r) => r.role === "security-reviewer")), "the security review is in the conducted package");
    assert.match(run.stderr, RAN_AGAIN);
  } finally {
    sprint.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("(c) a saved note for a step with no security meaning still skips that step on resume", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-resume-gauntlet-c-"));
  const sprint = stubbedSprint();
  try {
    plant(path.join(dir, "conducted-steps.json"), "test-sprint-rg-c", ["plan", "design", "build"]);
    const run = resume("test-sprint-rg-c", dir);
    assert.strictEqual(run.code, 0, JSON.stringify(run.state.halts));
    assert.deepStrictEqual(sprint.calls.map((c) => c.step), ["gauntlet", "release", "retro"], "plan, design and build are skipped as before");
    assert.match(run.stderr, /the build step already ran for sprint test-sprint-rg-c/);
  } finally {
    sprint.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
