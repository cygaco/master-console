"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const full = require("./full");
const SPRINT = require("./paths");
const yamlLib = require("./fs");
const heartbeat = require("./heartbeat");
const routing = require("./routing");
const epsilonRuntime = require("./epsilon-runtime");
const gauntletDecision = require("./gauntlet-decision");

const ROOT = SPRINT.PROJECT;
const PATHS = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude", "paths.json"), "utf8"));
let seq = 0;
const nextId = () => `SP-TEST-close-${process.pid}-${Date.now()}-${++seq}`;

function patch(obj, key, fn) {
  const orig = obj[key];
  obj[key] = fn;
  return () => { obj[key] = orig; };
}

const EMPTY_LANES = {
  proposed: [], planned: [], designed: [], ready_for_execution: [], in_progress: [], blocked: [], waiting_on_human: [],
  waiting_on_external_service: [], in_review: [], qa_failed: [], redteam_failed: [], done: [], released: [], deferred: [],
  abandoned: [], reopened: [], superseded: [],
};

function withSprint(lanes, fn) {
  const id = nextId();
  const sprintDir = path.join(ROOT, ".claude", "project", "sprint", "sprints", id);
  const reportsDir = path.join(ROOT, PATHS.sprintFullReports, id);
  const offTree = path.join(path.dirname(heartbeat.heartbeatPath(id)), "halts");
  fs.mkdirSync(sprintDir, { recursive: true });
  yamlLib.writeYaml(path.join(sprintDir, "current.yaml"), { schema: "mc/sprint/current-sprint/v1", id, title: "close truth", tickets: { ...EMPTY_LANES, ...lanes } });
  try {
    return fn(id, { reportsDir, offTree });
  } finally {
    for (const d of [sprintDir, reportsDir, offTree]) fs.rmSync(d, { recursive: true, force: true });
  }
}

function plantHalt(dir, ts, phase, reason) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `halt-${ts.replace(/[:.]/g, "-")}.md`);
  fs.writeFileSync(file, `# /sprint:full halt — x\n\n**Phase:** ${phase}\n**Halt reason:** ${reason}\n**Preset:** moderate\n**Timestamp:** ${ts}\n\n## Details\n\nwhy\n`);
}

function stateFor(id, over = {}) {
  return {
    sprintId: id, sprintTitle: "t", mode: "solo", preset: { preset_name: "moderate" }, currentPhase: "retro",
    startedAt: new Date(Date.now() - 5000).toISOString(), timeline: [], autoApprovals: [], betaConsultations: [], betaDirectives: [],
    halts: [], outcome: null, cost: { cumulative: 0.5, threshold: 5, bumpedByAck: false },
    releaseCheck: { release_id: "RL-20261202-001", result: "passed", reason: null },
    retro: { written: true, skeleton: false },
    ...over,
  };
}

const report = (state) => fs.readFileSync(full.writeFinalReport(state), "utf8");

test("a release check that refused is never reported as done, and the exit code says closed with gaps", () => withSprint({ done: ["T-1"] }, (id) => {
  const state = stateFor(id, { releaseCheck: { release_id: "RL-20261202-001", result: "refused", reason: "sprint is missing required routing traces: execution, qa, redteam" } });
  const body = report(state);
  assert.doesNotMatch(body, /\*\*Outcome:\*\* done/);
  assert.match(body, /\*\*Outcome:\*\* closed with gaps/);
  assert.match(body, /the release check refused: sprint is missing required routing traces: execution, qa, redteam/);
  const exits = [full.GAPS_EXIT, 0, 1, 2];
  assert.strictEqual(new Set(exits).size, 4, "the gaps exit code differs from done, halt and bad usage");
  assert.ok(Number.isInteger(full.GAPS_EXIT) && full.GAPS_EXIT > 2);
  const printed = [];
  const orig = process.stdout.write;
  process.stdout.write = (c) => { printed.push(String(c)); return true; };
  let code;
  try { code = full.finishSprint(stateFor(id, { releaseCheck: state.releaseCheck }), { checkpoint: () => {} }); } finally { process.stdout.write = orig; }
  assert.strictEqual(code, full.GAPS_EXIT);
  assert.doesNotMatch(printed.join(""), /sprint:full done\./);
}));

test("a sprint with nothing done and one ticket set aside is not done", () => withSprint({ deferred: ["T-9"] }, (id) => {
  const body = report(stateFor(id));
  assert.match(body, /\*\*Outcome:\*\* closed with gaps/);
  assert.match(body, /nothing shipped: 0 tickets done, 1 set aside/);
}));

test("a ticket still held or set aside next to a done one keeps the sprint from being done", () => {
  withSprint({ done: ["T-1"], deferred: ["T-2"] }, (id) => {
    const body = report(stateFor(id));
    assert.match(body, /closed with gaps/);
    assert.match(body, /1 ticket set aside: T-2/);
  });
  withSprint({ done: ["T-1"], blocked: ["T-3"] }, (id) => {
    const body = report(stateFor(id));
    assert.match(body, /closed with gaps/);
    assert.match(body, /1 ticket blocked: T-3/);
  });
});

test("a release check that never ran is a gap", () => withSprint({ done: ["T-1"] }, (id) => {
  const body = report(stateFor(id, { releaseCheck: null }));
  assert.match(body, /closed with gaps/);
  assert.match(body, /the release check did not run in this sprint/);
}));

test("the halts of every leg are listed from the saved halt files and the report never says clean run", () => withSprint({ done: ["T-1"] }, (id, dirs) => {
  plantHalt(dirs.reportsDir, "2026-12-02T10:00:00.000Z", "execute", "build_handed_to_conductor");
  plantHalt(dirs.offTree, "2026-12-02T11:30:00.000Z", "execute", "security_hunter_required");
  const body = report(stateFor(id));
  assert.match(body, /build_handed_to_conductor/);
  assert.match(body, /security_hunter_required/);
  assert.match(body, /2026-12-02T10:00:00\.000Z/);
  assert.match(body, /2026-12-02T11:30:00\.000Z/);
  assert.doesNotMatch(body, /clean run/);
}));

test("a sprint that really completed is done, exits 0 and says clean run", () => withSprint({ done: ["T-1"] }, (id) => {
  const state = stateFor(id);
  const body = report(state);
  assert.match(body, /\*\*Outcome:\*\* done\n/);
  assert.match(body, /\(none — clean run\)/);
  assert.doesNotMatch(body, /closed with gaps/);
  const orig = process.stdout.write;
  process.stdout.write = () => true;
  let code;
  try { code = full.finishSprint(stateFor(id), { checkpoint: () => {} }); } finally { process.stdout.write = orig; }
  assert.strictEqual(code, 0);
}));

test("the report says plainly whether the retro was written or is still a skeleton, and what its time and cost cover", () => withSprint({ done: ["T-1"] }, (id) => {
  assert.match(report(stateFor(id, { retro: { written: true, skeleton: true } })), /Retro: retro\.md was written but is still a skeleton/);
  assert.match(report(stateFor(id, { retro: { written: true, skeleton: false } })), /Retro: retro\.md was written/);
  const body = report(stateFor(id, { retro: { written: false, skeleton: false } }));
  assert.match(body, /Retro: retro\.md was not written/);
  assert.match(body, /\*\*Started:\*\* [^\n]*this leg only/);
  assert.match(body, /\*\*Cost estimate:\*\* [^\n]*this leg only/);
}));

const PASSED_RECORD = { last_check_result: "passed", last_check_reason: null };

function runPhase4(id, check, record = PASSED_RECORD) {
  const relId = "RL-20261202-077";
  const file = path.join(SPRINT.releases, `${relId}.yaml`);
  assert.ok(!fs.existsSync(file), "the test release id is free");
  const calls = [];
  const state = stateFor(id, { releaseCheck: null, cost: { cumulative: 0, threshold: 50, bumpedByAck: false, add() {}, exceeded: () => false }, timeline: [],
    preset: { preset_name: "moderate", pre_authorized_approval_levels: ["release_approval_required"], release_approval_targets: ["staging"] } });
  const runHelper = (script, args) => {
    calls.push([script, ...args]);
    if (args[0] === "prepare") return { code: 0, stdout: "release prepared: RL-20261202-077\n", stderr: "" };
    if (args[0] === "check") {
      if (record) yamlLib.writeYaml(file, { id: relId, sprint: id, ...record });
      return check;
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  fs.mkdirSync(SPRINT.releases, { recursive: true });
  try {
    const res = full.phase4ReleasePrep(state, { onMain: () => false, runHelper, checkpoint: () => {} });
    return { res, state, calls };
  } finally {
    fs.rmSync(file, { force: true });
  }
}

test("release-prep runs the release check and records a refusal with its own reason, never overriding the routing gate", () => withSprint({ done: ["T-1"] }, (id) => {
  const reason = "/sprint:release: refused — sprint X missing required routing traces: execution, qa, redteam.";
  const { res, state, calls } = runPhase4(id, { code: 1, stdout: "", stderr: reason + "\nfix: record the missing traces\n" });
  assert.strictEqual(res.ok, true, "a refused check is a gap in the close, not a halt");
  const check = calls.find((c) => c[1] === "check");
  assert.ok(check, "release.js check was run");
  assert.deepStrictEqual(check.slice(1, 4), ["check", "--id", "RL-20261202-077"]);
  assert.ok(!calls.some((c) => c.includes("--allow-routing-gap")), "the routing gap override is never passed");
  assert.strictEqual(state.releaseCheck.result, "refused");
  assert.strictEqual(state.releaseCheck.release_id, "RL-20261202-077");
  assert.match(state.releaseCheck.reason, /missing required routing traces: execution, qa, redteam/);
}));

test("release-prep records a passed check", () => withSprint({ done: ["T-1"] }, (id) => {
  const { res, state } = runPhase4(id, { code: 0, stdout: "release RL-20261202-077 status=preparing ready=false\n", stderr: "" });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(state.releaseCheck.result, "passed");
  assert.strictEqual(state.releaseCheck.reason, null);
}));

function closeAfter(state) {
  const body = report(state);
  const orig = process.stdout.write;
  process.stdout.write = () => true;
  let code;
  try { code = full.finishSprint(state, { checkpoint: () => {} }); } finally { process.stdout.write = orig; }
  return { body, code };
}

const EXIT_ZERO = { code: 0, stdout: "release RL-20261202-077 status=preparing ready=false\n", stderr: "" };

test("a check that exits 0 without having fully run is a gap with its reason, never done", () => withSprint({ done: ["T-1"] }, (id) => {
  const { res, state } = runPhase4(id, EXIT_ZERO, { last_check_result: null, last_check_reason: "routing coverage could not be read" });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(state.releaseCheck.result, "incomplete");
  assert.strictEqual(state.releaseCheck.reason, "routing coverage could not be read");
  const { body, code } = closeAfter(state);
  assert.match(body, /\*\*Outcome:\*\* closed with gaps/);
  assert.match(body, /the release check did not fully run: routing coverage could not be read/);
  assert.strictEqual(code, full.GAPS_EXIT);
}));

test("a check that exits 0 and leaves no readable release record is not passed", () => withSprint({ done: ["T-1"] }, (id) => {
  const { state } = runPhase4(id, EXIT_ZERO, null);
  assert.strictEqual(state.releaseCheck.result, "incomplete");
  assert.match(state.releaseCheck.reason, /could not be read/);
}));

test("a check that exits 0 and records passed closes as done", () => withSprint({ done: ["T-1"] }, (id) => {
  const { state } = runPhase4(id, EXIT_ZERO);
  const { body, code } = closeAfter(state);
  assert.match(body, /\*\*Outcome:\*\* done\n/);
  assert.strictEqual(code, 0);
}));

const DECISION = { schema: "x", sprint: "SP", package: "full", stages: [], budget: { wall_ms: 1, dispatches: 1 }, reasons: ["x"] };

function conductGauntlet(id, gauntlet) {
  const traces = [];
  const restores = [
    patch(routing, "recordTrace", (o) => { traces.push(o); return { ok: true, exitCode: 0 }; }),
    patch(gauntletDecision, "resolveGauntletDecision", () => ({ decision: DECISION, halt_reason: null, error: null })),
    patch(epsilonRuntime, "conductStep", (step) => (step === "gauntlet" ? gauntlet : { step, dispatched: [] })),
  ];
  try {
    const res = full.emitPhaseConsults(id, "execute", { epsilon: true, epsilonDispatch: true });
    return { res, traces };
  } finally {
    restores.reverse().forEach((r) => r());
  }
}

test("a gauntlet that halts writes no qa or redteam trace", () => withSprint({ done: ["T-1"] }, (id) => {
  const { res, traces } = conductGauntlet(id, { step: "gauntlet", gauntlet_run_id: "g-" + "1".repeat(32), halt_reason: null, verify: { ok: false }, dispatched: [], stage_results: [], labels: [] });
  assert.strictEqual(res.ok, false);
  assert.deepStrictEqual(traces.filter((t) => t.phase === "qa" || t.phase === "redteam"), []);
}));

test("the trace writer itself writes nothing for a result that says verified but carries a halt", () => withSprint({ done: ["T-1"] }, (id) => {
  const traces = [];
  const restore = patch(routing, "recordTrace", (o) => { traces.push(o); return { ok: true, exitCode: 0 }; });
  const passed = { gauntlet_run_id: "g-" + "5".repeat(32), halt_reason: null, halted_at_stage: null, verify: { ok: true }, dispatched: [] };
  try {
    full.recordGauntletTraces(id, { ...passed, halt_reason: "security_review_held" });
    full.recordGauntletTraces(id, { ...passed, halted_at_stage: 2 });
    assert.deepStrictEqual(traces, []);
    full.recordGauntletTraces(id, passed);
    assert.deepStrictEqual(traces.map((t) => t.phase), ["qa", "redteam"], "the same result without a halt is traced");
  } finally {
    restore();
  }
}));

test("a gauntlet that was verified as passed writes the qa and redteam traces naming its roles and run id", () => withSprint({ done: ["T-1"] }, (id) => {
  const run = "g-" + "2".repeat(32);
  const { res, traces } = conductGauntlet(id, {
    step: "gauntlet", gauntlet_run_id: run, halt_reason: null, halted_at_stage: null, verify: { ok: true }, labels: [], stage_results: [],
    dispatched: [{ role: "qa-lead", spawned: true, ok: true }, { role: "redteam-lead", spawned: true, ok: true }],
  });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  for (const phase of ["qa", "redteam"]) {
    const t = traces.find((x) => x.phase === phase);
    assert.ok(t, `a ${phase} trace is written`);
    assert.strictEqual(t.sprint, id);
    assert.match(t.notes, new RegExp(run));
    assert.match(t.notes, /qa-lead/);
    assert.match(t.notes, /redteam-lead/);
  }
}));

test("the execution trace is written when the tickets are done after the build, and not while one is still open", () => {
  withSprint({ done: ["T-1"] }, (id) => {
    const { traces } = conductGauntlet(id, { step: "gauntlet", gauntlet_run_id: "g-" + "3".repeat(32), halt_reason: null, halted_at_stage: null, verify: { ok: true }, dispatched: [], labels: [], stage_results: [] });
    const t = traces.find((x) => x.phase === "execution");
    assert.ok(t, "an execution trace is written");
    assert.strictEqual(t.artifact_id, "T-1");
  });
  withSprint({ done: ["T-1"], in_progress: ["T-2"] }, (id) => {
    const { traces } = conductGauntlet(id, { step: "gauntlet", gauntlet_run_id: "g-" + "4".repeat(32), halt_reason: null, halted_at_stage: null, verify: { ok: true }, dispatched: [], labels: [], stage_results: [] });
    assert.strictEqual(traces.filter((x) => x.phase === "execution").length, 0);
  });
});

test("a build prompt for an update, minor, auth composition carries the three classification lines exactly", () => {
  const rt = require("./epsilon-runtime");
  const none = () => ({ reqDir: path.join(os.tmpdir(), "x"), chunks: [] });
  const parts = rt.stepPromptParts({ step: "build", role: "backend-builder", route: "DISPATCH_CLAUDE", is_builder: true }, "SP-X", { loadRequirements: none, trailer: { change: "update", blast: "minor", risks: ["auth"] } });
  const text = parts.header + parts.body;
  assert.ok(text.includes("end the message of your newest commit with these three lines"), text);
  assert.ok(text.includes("Change: update\nBlast: minor\nRisks: auth"), text);
  const placeholder = rt.stepPromptParts({ step: "build", role: "backend-builder", route: "DISPATCH_CLAUDE", is_builder: true }, "SP-X", { loadRequirements: none });
  assert.ok((placeholder.header + placeholder.body).includes("Change: update\nBlast: minor\nRisks: none"));
  const reviewer = rt.stepPromptParts({ step: "gauntlet", role: "x", route: "CLAUDE_AGENT", is_reviewer: true }, "SP-X", { loadRequirements: none, trailer: { change: "update", blast: "minor", risks: ["auth"] } });
  assert.ok(!(reviewer.header + reviewer.body).includes("Change:"), "only a build-step builder gets the lines");
});

test("conductStep hands the composition's change, blast and risks to the builder's spawn", () => {
  const rt = require("./epsilon-runtime");
  const seen = [];
  const comp = { unit_types: ["backend"], max_risk: "low", domains: [], change: "update", blast: "minor", risks: ["auth"] };
  try {
    rt.conductStep("build", comp, "SP-X", { dispatch: true, logFn: () => {}, spawn: (a, sid, o) => { seen.push({ role: a.role, trailer: o && o.trailer }); return { spawned: false, ok: false, recorded: false, reason: "requires-orchestrator: x" }; } });
  } catch (e) { assert.fail(e.message); }
  assert.ok(seen.length > 0, "a build role was spawned");
  assert.ok(seen.every((s) => s.trailer && s.trailer.change === "update" && s.trailer.blast === "minor" && s.trailer.risks.includes("auth")), JSON.stringify(seen));
});

test("a release check that refuses writes the time, the word refused and the reason on the release record", () => {
  const { spawnSync } = require("node:child_process");
  const relId = "RL-29991231-001";
  const file = path.join(SPRINT.releases, `${relId}.yaml`);
  fs.mkdirSync(SPRINT.releases, { recursive: true });
  yamlLib.writeYaml(file, { schema: "mc/sprint/release/v1", id: relId, sprint: "SP-29991231-001", status: "preparing", checklist: {}, created_at: "2026-12-02T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z" });
  try {
    const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "sprint", "release.js"), "check", "--id", relId], { cwd: ROOT, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT } });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /refused/);
    const rec = yamlLib.readYamlMaybe(file);
    assert.strictEqual(rec.last_check_result, "refused");
    assert.match(rec.last_check_reason, /missing required routing traces/);
    assert.ok(Number.isFinite(Date.parse(rec.last_check_at)));
  } finally {
    fs.rmSync(file, { force: true });
  }
});

const FAKE_HOME = process.platform === "win32" ? "Q:\\people\\somebody" : "/nonexistent-people/somebody";

function withFakeHome(fn) {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = FAKE_HOME;
  process.env.USERPROFILE = FAKE_HOME;
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function homeMentions() {
  const fwd = FAKE_HOME.split("\\").join("/");
  const forms = [fwd + "/other/a.txt", FAKE_HOME + path.sep + "other", JSON.stringify(FAKE_HOME + path.sep + "b.txt"), fwd.toUpperCase() + "/c"];
  const drive = /^([A-Za-z]):\//.exec(fwd);
  if (drive) forms.push("/" + drive[1].toLowerCase() + "/" + fwd.slice(3) + "/d");
  return forms.join(" and ");
}

const noHome = (body) => assert.doesNotMatch(body, process.platform === "win32" ? /people[\\/]+somebody/i : /people\/somebody/);

test("a halt report naming a path under the home folder outside the project carries no home path", () => withSprint({}, (id) => withFakeHome(() => {
  const file = full.writeHaltReport(stateFor(id), { halt_reason: "x", message: `see ${homeMentions()}`, next_human_action: `open ${homeMentions()}` });
  const body = fs.readFileSync(file, "utf8");
  noHome(body);
  assert.match(body, /~[\\/]+other/);
})));

test("a final report naming a path under the home folder outside the project carries no home path", () => withSprint({ done: ["T-1"] }, (id) => withFakeHome(() => {
  const body = report(stateFor(id, { sprintTitle: `from ${homeMentions()}`, releaseCheck: { release_id: "RL-1", result: "refused", reason: `missing ${homeMentions()}` } }));
  noHome(body);
  assert.match(body, /~[\\/]+other/);
})));

test("a folder whose name only starts with the project folder's name is left alone", () => withSprint({}, (id) => {
  const root = path.resolve(ROOT);
  const sibling = `${root}2${path.sep}file.txt`;
  const file = full.writeHaltReport(stateFor(id), { halt_reason: "x", message: `sibling ${sibling} inside ${root}${path.sep}src`, next_human_action: "n" });
  const body = fs.readFileSync(file, "utf8");
  assert.ok(!/\.2[\\/]file\.txt/.test(body), body);
  assert.match(body, /inside src/);
}));
