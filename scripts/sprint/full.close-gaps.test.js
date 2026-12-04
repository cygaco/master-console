"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const full = require("./full");
const SPRINT = require("./paths");
const yamlLib = require("./fs");
const heartbeat = require("./heartbeat");

const ROOT = SPRINT.PROJECT;
const PATHS = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude", "paths.json"), "utf8"));
let seq = 0;

function withSprint(lanes, fn) {
  const id = `SP-TEST-gaps-${process.pid}-${Date.now()}-${++seq}`;
  const sprintDir = path.join(ROOT, ".claude", "project", "sprint", "sprints", id);
  const reportsDir = path.join(ROOT, PATHS.sprintFullReports, id);
  const runtimeDir = path.dirname(heartbeat.heartbeatPath(id));
  fs.mkdirSync(sprintDir, { recursive: true });
  yamlLib.writeYaml(path.join(sprintDir, "current.yaml"), { schema: "mc/sprint/current-sprint/v1", id, title: "close gaps", tickets: { done: ["T-1"], ...lanes } });
  try {
    return fn(id);
  } finally {
    for (const d of [sprintDir, reportsDir, runtimeDir]) fs.rmSync(d, { recursive: true, force: true });
  }
}

function stateFor(id, over = {}) {
  return {
    sprintId: id, sprintTitle: "t", mode: "solo", preset: { preset_name: "moderate" }, currentPhase: "retro",
    startedAt: new Date(Date.now() - 5000).toISOString(), timeline: [], autoApprovals: [], betaConsultations: [], betaDirectives: [],
    halts: [], outcome: null, cost: { cumulative: 0.5, threshold: 50, bumpedByAck: false, add() {}, exceeded: () => false },
    releaseCheck: { release_id: "RL-29990101-001", result: "passed", reason: null },
    retro: { written: true, skeleton: false },
    ...over,
  };
}

const report = (state) => fs.readFileSync(full.writeFinalReport(state), "utf8");
const refused = { release_id: "RL-29990101-001", result: "refused", reason: "a trace is missing" };

function quietly(fn) {
  const orig = process.stdout.write;
  process.stdout.write = () => true;
  try { return fn(); } finally { process.stdout.write = orig; }
}

function withHome(home, fn) {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = home;
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("a report with gaps and no halt files never says clean run", () => withSprint({}, (id) => {
  const body = report(stateFor(id, { releaseCheck: refused }));
  assert.doesNotMatch(body, /clean run/);
  assert.match(body, /## Halts \(recoverable\)\n\n\(no halts recorded\)/);
  assert.match(body, /the release check refused: a trace is missing/);
}));

test("a close with gaps never stamps the heartbeat or the checkpoint as done or completed", () => {
  withSprint({}, (id) => {
    const statuses = [];
    quietly(() => full.finishSprint(stateFor(id, { releaseCheck: refused }), { checkpoint: (s, status) => statuses.push(status) }));
    assert.deepStrictEqual(statuses, ["closed_with_gaps"]);
    const beat = JSON.parse(fs.readFileSync(heartbeat.heartbeatPath(id), "utf8"));
    assert.strictEqual(beat.status, "closed_with_gaps");
    assert.strictEqual(heartbeat.check(id, 0, Date.now() + 3600000).stale, false, "a closed run is not a hung run");
  });
  withSprint({}, (id) => {
    const statuses = [];
    quietly(() => full.finishSprint(stateFor(id), { checkpoint: (s, status) => statuses.push(status) }));
    assert.deepStrictEqual(statuses, ["completed"]);
    assert.strictEqual(JSON.parse(fs.readFileSync(heartbeat.heartbeatPath(id), "utf8")).status, "done");
  });
});

for (const lane of ["abandoned", "blocked", "waiting_on_human", "qa_failed", "in_progress", "some_new_lane"]) {
  test(`a ticket in the ${lane} lane is a gap that names the lane`, () => withSprint({ [lane]: ["T-7"] }, (id) => {
    const facts = full.closeFacts(stateFor(id));
    assert.strictEqual(facts.outcome, "closed with gaps");
    assert.deepStrictEqual(facts.gaps, [`1 ticket ${lane.split("_").join(" ")}: T-7`]);
  }));
}

test("released and superseded tickets are finished, not gaps", () => withSprint({ released: ["T-2"], superseded: ["T-3"] }, (id) => {
  assert.strictEqual(full.closeFacts(stateFor(id)).outcome, "done");
}));

const WAITING = /a decision is still waiting for the operator/;
const JUDGE_WHY = "The publish step needs the operator because it opens a new public surface for this project.";
const JUDGE_ANSWER = "The operator approved the publish step for this project, so the sprint can close because that is settled.";

function consult(id, verdict, message) {
  const args = { betaVerdict: verdict, betaMessage: message, pendingPhase: "before_retro", resume: true };
  return quietly(() => full.runPhaseLoop(stateFor(id, { mode: "adhoc" }), args, {
    pendingIdx: full.PHASES.indexOf("retro"),
    phaseFns: full.PHASES.map(() => () => ({ ok: true })),
    conductedFile: path.join(os.tmpdir(), `gaps-${process.pid}-${++seq}.json`),
    emitConsults: () => ({ ok: true }),
    io: { heartbeat() {}, checkpoint() {}, writeHaltReport: () => "" },
  }));
}

test("a judge ESCALATE in this run is a gap until a later answer for that boundary", () => withSprint({}, (id) => {
  const state = stateFor(id, { mode: "adhoc" });
  quietly(() => full.maybeConsultBeta(state, "before_retro", { betaVerdict: "ESCALATE", betaMessage: JUDGE_WHY }));
  assert.match(full.closeFacts(state).gaps.join("\n"), WAITING);
  quietly(() => full.maybeConsultBeta(state, "before_retro", { betaVerdict: "DECIDE", betaMessage: JUDGE_ANSWER }));
  assert.doesNotMatch(full.closeFacts(state).gaps.join("\n"), WAITING);
}));

test("an ESCALATE stays a gap on a later leg until the boundary record holds an answer", () => withSprint({}, (id) => {
  consult(id, "ESCALATE", JUDGE_WHY);
  assert.match(full.closeFacts(stateFor(id)).gaps.join("\n"), WAITING);
  consult(id, "DECIDE", JUDGE_ANSWER);
  assert.doesNotMatch(full.closeFacts(stateFor(id)).gaps.join("\n"), WAITING);
}));

function phase4(id, prepareOut, checkResult) {
  const calls = [];
  const state = stateFor(id, { releaseCheck: null, preset: { preset_name: "moderate", pre_authorized_approval_levels: ["release_approval_required"], release_approval_targets: ["staging"] } });
  const runHelper = (script, args) => {
    calls.push(args);
    if (args[0] === "prepare") return { code: 0, stdout: prepareOut, stderr: "" };
    if (args[0] === "check") return checkResult;
    return { code: 0, stdout: "", stderr: "" };
  };
  quietly(() => full.phase4ReleasePrep(state, { onMain: () => false, runHelper, checkpoint: () => {} }));
  return { state, calls };
}

test("the prepared release id is read only from the prepare command's own output line", () => withSprint({}, (id) => {
  const out = "note: an earlier run said release prepared: RL-29990101-001\nrelease prepared: RL-29990101-002\n";
  const { calls } = phase4(id, out, { code: 0, stdout: "", stderr: "" });
  assert.deepStrictEqual(calls.find((a) => a[0] === "check"), ["check", "--id", "RL-29990101-002"]);
}));

test("the recorded refusal reason carries no home path", () => withSprint({}, (id) => {
  const home = process.platform === "win32" ? "Q:\\people\\somebody" : "/nonexistent-people/somebody";
  withHome(home, () => {
    const stderr = `refused — cannot read ${home.split("\\").join("/")}/x.yaml and ${home}${path.sep}y.\n`;
    const { state } = phase4(id, "release prepared: RL-29990101-002\n", { code: 1, stdout: "", stderr });
    assert.doesNotMatch(state.releaseCheck.reason, /somebody/i);
    assert.match(state.releaseCheck.reason, /~[\\/]x\.yaml/);
  });
}));

test("report stripping replaces every occurrence even when a matcher has no global flag", () => withSprint({}, (id) => {
  const privacy = require("../check/privacy");
  const orig = privacy.machineHomeMatchers;
  privacy.machineHomeMatchers = () => [/\/fake\/somebody/];
  try {
    const body = report(stateFor(id, { sprintTitle: "/fake/somebody/a and /fake/somebody/b" }));
    assert.match(body, /~\/a and ~\/b/);
  } finally {
    privacy.machineHomeMatchers = orig;
  }
}));

test("a halt body naming a path under a one-folder home carries no home path", () => withSprint({}, (id) => withHome("/root", () => {
  const file = full.writeHaltReport(stateFor(id), { halt_reason: "x", message: "see /root/.cache/x and /rootless/y", next_human_action: "n" });
  const body = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(body, /\/root\//);
  assert.match(body, /~\/\.cache\/x and \/rootless\/y/);
})));

test("a release check refused by the cited tests records refused, never passed, and exits non-zero", () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "release-refusal-"));
  try {
    const env = { ...process.env, CLAUDE_PROJECT_DIR: proj };
    const probe = `const S=require(${JSON.stringify(path.join(ROOT, "scripts", "sprint", "paths"))});console.log(JSON.stringify({c:S.current,r:S.releases}))`;
    const where = JSON.parse(spawnSync(process.execPath, ["-e", probe], { cwd: proj, env, encoding: "utf8" }).stdout);
    fs.writeFileSync(path.join(proj, "ac.md"), "# acceptance criteria with no cited test\n");
    yamlLib.writeYaml(path.join(proj, "plan.yaml"), { goal_verification: { reproduction: "executable" } });
    yamlLib.writeYaml(where.c, { schema: "mc/sprint/current-sprint/v1", id: "SP-29990101-001", plan_contract: "plan.yaml", requirements: { prd: "ac.md", acceptance_criteria: "ac.md" }, tickets: { done: ["T-1"] } });
    const record = path.join(where.r, "RL-29990101-009.yaml");
    yamlLib.writeYaml(record, { schema: "mc/sprint/release/v1", id: "RL-29990101-009", sprint: "SP-29990101-001", status: "preparing", checklist: {} });
    const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "sprint", "release.js"), "check", "--id", "RL-29990101-009"], { cwd: proj, env, encoding: "utf8" });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.doesNotMatch(r.stderr, /routing traces/);
    const rec = yamlLib.readYamlMaybe(record);
    assert.strictEqual(rec.last_check_result, "refused");
    assert.match(rec.last_check_reason, /verified_by/);
    assert.match(r.stderr.split("\n").find((l) => l.trim()), /refused.*verified_by/);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
  }
});
