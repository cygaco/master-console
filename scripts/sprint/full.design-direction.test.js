"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const full = require("./full");
const SPRINT = require("./paths");
const yamlLib = require("./fs");

const DIRECTION = path.join(SPRINT.PROJECT, "_requirements", "01-design-system", "DIRECTION.md");
const LANES = {
  proposed: [], planned: [], designed: [], ready_for_execution: [], in_progress: [], blocked: [], waiting_on_human: [],
  waiting_on_external_service: [], in_review: [], qa_failed: [], redteam_failed: [], done: [], released: [], deferred: [],
  abandoned: [], reopened: [], superseded: [],
};
let n = 0;

function withUiTicket(fn) {
  const id = `SP-TEST-direction-${process.pid}-${Date.now()}-${++n}`;
  const ticketId = `T-DIR${n}${process.pid}`;
  const dir = path.join(SPRINT.PROJECT, ".claude", "project", "sprint", "sprints", id);
  const ticketFile = path.join(SPRINT.tickets, `${ticketId}.yaml`);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(SPRINT.tickets, { recursive: true });
  yamlLib.writeYaml(path.join(dir, "current.yaml"), { schema: "mc/sprint/current-sprint/v1", id, title: "t", tickets: { ...LANES, ready_for_execution: [ticketId] } });
  yamlLib.writeYaml(ticketFile, { id: ticketId, sprint: id, title: "The first screen", type: "feature", unit_type: "ui", risk: "low", status: "ready_for_execution" });
  try {
    const state = { sprintId: id, mode: "solo", preset: { preset_name: "moderate", stop_condition_policy: {} }, halts: [], timeline: [], cost: { add() {}, exceeded: () => false, cumulative: 0, threshold: 9 } };
    return fn(state, id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(ticketFile, { force: true });
  }
}

test("the design phase runs the design step before the requirements scaffold", () => {
  const src = fs.readFileSync(path.join(__dirname, "full.js"), "utf8");
  const start = src.indexOf("function phase2Design(");
  assert.ok(start >= 0);
  const end = src.indexOf("\nfunction ", start + 10);
  const body = src.slice(start, end > 0 ? end : undefined);
  const direction = body.indexOf("scripts/first-build/design.js");
  const scaffold = body.indexOf("scripts/sprint/design.js");
  assert.ok(direction >= 0, "phase2Design runs scripts/first-build/design.js");
  assert.ok(body.slice(direction, direction + 200).includes("--sprint"), "with its sprint entry");
  assert.ok(scaffold >= 0 && direction < scaffold, "before the requirements scaffold");
});

test("a UI unit is not handed to a builder while the direction file is absent: a halt with its reason", { skip: fs.existsSync(DIRECTION) && "this checkout holds a direction file" }, () => {
  withUiTicket((state, id) => {
    const res = full.phase3Execute(state);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.halt_reason, "design_direction_missing");
    const text = `${res.message || ""} ${res.next_human_action || ""}`;
    assert.match(text, /DIRECTION\.md/);
    assert.ok(text.includes(`scripts/first-build/design.js --sprint ${id}`), `names the command that writes it: ${text}`);
  });
});

test("with the direction file present the UI unit is not held by that rule", { skip: fs.existsSync(DIRECTION) && "this checkout holds a direction file" }, () => {
  fs.mkdirSync(path.dirname(DIRECTION), { recursive: true });
  fs.writeFileSync(DIRECTION, "Direction: test fixture\n\nEND OF DIRECTION\n");
  try {
    withUiTicket((state) => {
      const res = full.phase3Execute(state);
      assert.notStrictEqual(res.halt_reason, "design_direction_missing");
    });
  } finally {
    fs.rmSync(DIRECTION, { force: true });
  }
});
