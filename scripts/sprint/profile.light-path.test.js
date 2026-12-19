"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const full = require("./full");
const SPRINT = require("./paths");
const yamlLib = require("./fs");
const hookPoints = require("./hook-points");
const runtime = require("./epsilon-runtime");
const gauntletPackage = require("./gauntlet-package");
const { PATHS } = require("../hooks/lib/paths");

let n = 0;
const newId = () => `SP-TEST-light-${process.pid}-${Date.now()}-${++n}`;

function runLoop(verdict, message) {
  const id = newId();
  const ran = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "light-loop-"));
  const state = { sprintId: id, mode: "adhoc", profile: "light", halts: [], betaConsultations: [], betaDirectives: [], findings: [], currentPhase: "boot", epsilon: false };
  const args = { resume: true, pendingPhase: "before_plan", betaVerdict: verdict, betaMessage: message };
  try {
    const code = full.runPhaseLoop(state, args, {
      pendingIdx: 0,
      conductedFile: path.join(tmp, "conducted.json"),
      io: { writeHaltReport: () => "halt.md", checkpoint: () => {}, heartbeat: () => {} },
      phaseFns: full.PHASES.map((p) => () => { ran.push(p); return { ok: true }; }),
    });
    return { code, state, ran };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(path.join(PATHS.sprintFullReports, id), { recursive: true, force: true });
  }
}

test("light asks the judge once: the later boundaries are recorded as folded into the plan consult", () => {
  const r = runLoop("DECIDE", "DECIDE: the sprint is local and reversible, per the rubric.");
  assert.strictEqual(r.code, 0);
  assert.deepStrictEqual(r.ran, [...full.PHASES]);
  assert.deepStrictEqual(r.state.betaConsultations.map((c) => c.verdict), ["DECIDE", "FOLDED", "FOLDED", "FOLDED", "FOLDED"]);
});

test("light stops on an ESCALATE to that one question", () => {
  const r = runLoop("ESCALATE", "ESCALATE: this opens a new public surface, per the rubric.");
  assert.strictEqual(r.code, 1);
  assert.deepStrictEqual(r.ran, ["plan"]);
  assert.strictEqual(r.state.halts[0].halt_reason, "beta_escalate");
});

test("a light first sprint skips the release step and says why; no release command runs", () => {
  const id = newId();
  const dir = path.join(SPRINT.PROJECT, ".claude", "project", "sprint", "sprints", id);
  fs.mkdirSync(dir, { recursive: true });
  yamlLib.writeYaml(path.join(dir, "current.yaml"), { id, tickets: { done: ["T-1"] } });
  try {
    const state = { sprintId: id, profile: "light", firstSprint: true, timeline: [], preset: {}, cost: { cumulative: 0, add() {} } };
    const res = full.phase4ReleasePrep(state, { runHelper: () => assert.fail("no release command"), checkpoint: () => {} });
    assert.strictEqual(res.reason, "light_first_sprint");
    assert.strictEqual(state.releaseCheck.result, "not_needed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the light gauntlet package names exactly the roles the registry starts, one primary pass each", () => {
  const composition = { unit_types: ["frontend", "backend", "ui"], max_risk: "high", domains: [], profile: "light" };
  const rows = hookPoints.agentsForStep("gauntlet", composition);
  for (const [change, blast] of [["bugfix", "minor"], ["update", "major"], ["release", "major"]]) {
    const d = gauntletPackage.selectPackage({ trailer: { change, blast, risks: ["security"] }, composition, fullRoster: rows, security: { hit: true, by: [] } });
    const review = d.stages.find((s) => s.name === "review");
    assert.deepStrictEqual(review.roster.map((r) => r.role), ["qa-reviewer", "security-reviewer", "visual-review"]);
    assert.ok(review.roster.every((r) => r.passes.join() === "primary"));
    assert.ok(!d.stages.some((s) => s.name === "security-deep"));
  }
  const planned = runtime.planStep("gauntlet", { ...composition, change: "release", blast: "major", surfaces: ["security"] });
  assert.strictEqual(planned.agents.find((a) => a.role === "security-reviewer").review_passes, "primary");
});

test("a composition with no profile is the full one", () => {
  const comp = { unit_types: ["frontend", "backend", "security"], max_risk: "high", domains: ["copy"] };
  for (const step of hookPoints.STEPS) {
    const roles = (c) => hookPoints.agentsForStep(step, c).map((r) => r.role);
    assert.deepStrictEqual(roles(comp), roles({ ...comp, profile: "full" }), step);
  }
  assert.deepStrictEqual(hookPoints.agentsForStep("build", comp).map((r) => r.role), ["frontend-builder", "backend-builder", "security-builder"]);
  assert.deepStrictEqual(hookPoints.agentsForStep("build", { unit_types: ["backend", "security"], profile: "light" }).map((r) => r.role), ["backend-builder"]);
});

test("the screen builder's brief names the direction file; a light sprint's builder is told it is the only one", () => {
  const load = () => ({ reqDir: SPRINT.PROJECT, chunks: [] });
  const brief = (role, extra) => runtime.stepPromptParts({ role, step: "build", route: "x", is_builder: true }, "SP-X", { loadRequirements: load, ...extra }).header;
  assert.match(brief("frontend-builder"), /DIRECTION\.md/);
  assert.doesNotMatch(brief("backend-builder"), /DIRECTION\.md|only builder/);
  assert.match(brief("frontend-builder", { oneBuilder: true }), /only builder/);
});
