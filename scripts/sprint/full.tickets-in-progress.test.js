"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const full = require("./full");
const SPRINT = require("./paths");
const yamlLib = require("./fs");
const epsilonRuntime = require("./epsilon-runtime");
const gauntletDecision = require("./gauntlet-decision");

const LANES = {
  proposed: [], planned: [], designed: [], ready_for_execution: [], in_progress: [], blocked: [], waiting_on_human: [],
  waiting_on_external_service: [], in_review: [], qa_failed: [], redteam_failed: [], done: [], released: [], deferred: [],
  abandoned: [], reopened: [], superseded: [],
};
let n = 0;

function phase3(lanes) {
  const id = `SP-TEST-inprog-${process.pid}-${Date.now()}-${++n}`;
  const dir = path.join(SPRINT.PROJECT, ".claude", "project", "sprint", "sprints", id);
  fs.mkdirSync(dir, { recursive: true });
  yamlLib.writeYaml(path.join(dir, "current.yaml"), { schema: "mc/sprint/current-sprint/v1", id, title: "t", tickets: { ...LANES, ...lanes } });
  try {
    const state = { sprintId: id, mode: "solo", preset: { preset_name: "moderate", stop_condition_policy: {} }, halts: [], timeline: [], cost: { add() {}, exceeded: () => false, cumulative: 0, threshold: 9 } };
    return { id, res: full.phase3Execute(state) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a ticket left in progress with nothing ready stops as tickets_in_progress, never no_tickets_ready", () => {
  const { id, res } = phase3({ in_progress: ["T-AAA", "T-BBB"] });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.halt_reason, "tickets_in_progress");
  const text = res.next_human_action || "";
  for (const t of ["T-AAA", "T-BBB"]) {
    assert.ok(text.includes(`node scripts/sprint/ticket.js update --sprint ${id} --id ${t} --status done --add-commit <sha>`), text);
  }
  assert.match(text, /commits are on the sprint branch, mark each ticket done/);
  assert.match(text, new RegExp(`/sprint:full --sprint ${id} --resume`));
});

test("a sprint with no tickets at all still stops as no_tickets_ready", () => {
  const { res } = phase3({});
  assert.strictEqual(res.halt_reason, "no_tickets_ready");
});

test("the build hand-off's next step says to mark the ticket done", () => {
  const id = "SP-TEST-inprog-handoff";
  const restores = [];
  const patch = (o, k, f) => { const orig = o[k]; o[k] = f; restores.push(() => { o[k] = orig; }); };
  patch(gauntletDecision, "resolveGauntletDecision", () => ({ decision: null, error: "x" }));
  patch(epsilonRuntime, "conductStep", (step) => (step === "build"
    ? { step, dispatched: [{ role: "backend-builder", route: "dispatch-claude", spawned: false, ok: false, recorded: false, reason: "requires-orchestrator: x", prompt_file: "/tmp/p.txt" }] }
    : { step, dispatched: [] }));
  try {
    const res = full.emitPhaseConsults(id, "execute", { epsilon: true, epsilonDispatch: true });
    assert.strictEqual(res.halt_reason, "build_handed_to_conductor");
    assert.match(res.next_human_action, /ticket\.js update --sprint SP-TEST-inprog-handoff --id <ticket> --status done --add-commit <sha>/);
  } finally {
    restores.reverse().forEach((r) => r());
  }
});
