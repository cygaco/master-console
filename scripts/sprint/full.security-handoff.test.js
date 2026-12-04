"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const full = require("./full");
const epsilonRuntime = require("./epsilon-runtime");
const gauntletDecision = require("./gauntlet-decision");

function patch(obj, key, fn) {
  const orig = obj[key];
  obj[key] = fn;
  return () => { obj[key] = orig; };
}

const DECISION = {
  schema: "x", sprint: "SP-HO", package: "full",
  stages: [{ stage: 5, name: "security-deep", kind: "agents", roster: [{ role: "security-reviewer", passes: "all" }] }],
  budget: { wall_ms: 1, dispatches: 1 }, reasons: ["x"],
};

test("a gauntlet step that stops for the Claude hunter halts the sprint with the step's instruction, not as unverified", () => {
  const restoreResolve = patch(gauntletDecision, "resolveGauntletDecision", () => ({ decision: DECISION, halt_reason: null, error: null }));
  for (const halt of ["security_hunter_required", "security_handoff_refused"]) {
    const restoreConduct = patch(epsilonRuntime, "conductStep", (step) => ({
      step, halt_reason: halt, message: `instruction for ${halt}`, verify: { ok: false, halt_reason: halt, roles: [] }, dispatched: [], stage_results: [],
      ...(halt === "security_hunter_required" ? { security_handoff: { file: "/tmp/h/handoff.json" } } : {}),
    }));
    try {
      const res = full.emitPhaseConsults("SP-HO-1", "execute", { epsilon: true, epsilonDispatch: true });
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.halt_reason, halt);
      const base = `instruction for ${halt}`;
      assert.strictEqual(res.message, halt === "security_hunter_required" ? `${base} This stop wrote nothing into the checkout. Do not commit before you resume.` : base);
      assert.strictEqual(res.findings[0].kind, halt);
      if (halt === "security_hunter_required") assert.strictEqual(res.findings[0].handoff, "/tmp/h/handoff.json");
    } finally { restoreConduct(); }
  }
  restoreResolve();
});

test("--security-handoff reaches the gauntlet step as an absolute path; without it the step gets no hand-off option", () => {
  const restoreResolve = patch(gauntletDecision, "resolveGauntletDecision", () => ({ decision: DECISION, halt_reason: null, error: null }));
  const calls = [];
  const restoreConduct = patch(epsilonRuntime, "conductStep", (step, comp, sid, o) => {
    if (step === "gauntlet") calls.push(o);
    return { step, halt_reason: null, verify: { ok: true }, dispatched: [], stage_results: [] };
  });
  try {
    full.emitPhaseConsults("SP-HO-2", "execute", { epsilon: true, epsilonDispatch: true, securityHandoff: "rel/handoff.json" });
    full.emitPhaseConsults("SP-HO-2", "execute", { epsilon: true, epsilonDispatch: true, gauntletPackage: "full", securityHandoff: "rel/handoff.json" });
    full.emitPhaseConsults("SP-HO-2", "execute", { epsilon: true, epsilonDispatch: true });
    assert.strictEqual(calls.length, 3);
    assert.strictEqual(calls[0].securityHandoff, path.resolve("rel/handoff.json"));
    assert.strictEqual(calls[1].securityHandoff, path.resolve("rel/handoff.json"));
    assert.ok(!("securityHandoff" in calls[2]), "no hand-off option without the flag");
  } finally { restoreConduct(); restoreResolve(); }
});

test("parseArgs reads --security-handoff and refuses it without a value", () => {
  assert.strictEqual(full.parseArgs(["node", "full.js", "--security-handoff", "h.json"]).securityHandoff, "h.json");
  assert.strictEqual(full.parseArgs(["node", "full.js"]).securityHandoff, null);
  assert.ok(full.parseArgs(["node", "full.js", "--security-handoff"]).securityHandoffError);
  assert.ok(full.parseArgs(["node", "full.js", "--security-handoff", "--resume"]).securityHandoffError);
});

const fs = require("node:fs");
const os = require("node:os");

const HEAD_A = "a".repeat(40);
const HEAD_B = "b".repeat(40);
const LABEL = "security reviewed by Claude only";

function stubbedSprint(handoffFile) {
  const calls = [];
  const restoreResolve = patch(gauntletDecision, "resolveGauntletDecision", () => ({ decision: DECISION, halt_reason: null, error: null }));
  const restoreConduct = patch(epsilonRuntime, "conductStep", (step, comp, sid, o) => {
    calls.push({ step, handoff: o.securityHandoff || null, dispatch: o.dispatch });
    if (step !== "gauntlet") return { step, dispatched: [] };
    if (!o.securityHandoff) {
      return { step, halt_reason: "security_hunter_required", message: "summon the hunter, record it, run again with the hand-off", verify: { ok: false, roles: [] }, dispatched: [], stage_results: [], labels: [], security_handoff: { file: handoffFile } };
    }
    return { step, halt_reason: null, verify: { ok: true }, dispatched: [], stage_results: [], labels: [{ text: LABEL, role: "security-reviewer" }] };
  });
  return { calls, restore() { restoreConduct(); restoreResolve(); } };
}

function runOnce(sprintId, args, deps) {
  const state = {
    sprintId, mode: "solo", currentPhase: "boot", preset: { preset_name: "moderate" }, halts: [], timeline: [],
    epsilon: true, epsilonDispatch: true, gauntletPackage: "auto", securityHandoff: args.securityHandoff || null,
  };
  const halts = [];
  const haltDirs = [];
  const checkpoints = [];
  const code = full.runPhaseLoop(state, { betaVerdict: null, pendingPhase: null, ...args }, {
    pendingIdx: -1,
    phaseFns: full.PHASES.map((p) => () => { state.currentPhase = p; return { ok: true }; }),
    io: {
      writeHaltReport: (st, h, d) => { halts.push(h); haltDirs.push(d); return path.join(deps.dir, "halt.md"); },
      checkpoint: (...a) => checkpoints.push(a),
      heartbeat: () => {},
    },
    conductedFile: path.join(deps.dir, "conducted-steps.json"),
    head: deps.head || (() => HEAD_A),
  });
  return { code, state, halts, haltDirs, checkpoints };
}

const count = (calls, step) => calls.filter((c) => c.step === step).length;

test("the hunter stop and its hand-off resume conduct build once in total and the gauntlet once per run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-resume-conduct-"));
  const handoffFile = path.join(dir, "handoff.json");
  const sprint = stubbedSprint(handoffFile);
  try {
    const first = runOnce("test-sprint-resume-1", { resume: false }, { dir });
    assert.strictEqual(first.code, 1);
    assert.deepStrictEqual(sprint.calls.map((c) => c.step), ["plan", "design", "build", "gauntlet"]);
    assert.strictEqual(sprint.calls[3].handoff, null);

    const second = runOnce("test-sprint-resume-1", { resume: true, securityHandoff: handoffFile }, { dir });
    assert.strictEqual(second.code, 0, JSON.stringify(second.halts));
    const secondCalls = sprint.calls.slice(4);
    assert.deepStrictEqual(secondCalls.map((c) => c.step), ["gauntlet", "release", "retro"], "the hand-off run conducts only the steps that have not run");
    assert.strictEqual(secondCalls[0].handoff, path.resolve(handoffFile));
    assert.strictEqual(count(sprint.calls, "build"), 1, "build is conducted once in total");
    assert.strictEqual(count(sprint.calls, "plan"), 1);
    assert.strictEqual(count(sprint.calls, "design"), 1);
    assert.strictEqual(count(sprint.calls, "gauntlet"), 2, "the gauntlet once per run");
    assert.ok(second.state.findings.some((f) => f.kind === "security_review_claude_only" && f.detail === LABEL));

    const third = runOnce("test-sprint-resume-1", { resume: true }, { dir });
    assert.strictEqual(third.code, 1);
    assert.deepStrictEqual(sprint.calls.slice(7).map((c) => c.step), ["gauntlet"], "only the gauntlet is conducted again");
    assert.strictEqual(third.state.halts[0].halt_reason, "security_hunter_required");

    const fourth = runOnce("test-sprint-resume-1", { resume: true }, { dir, head: () => HEAD_B });
    assert.strictEqual(fourth.code, 1);
    assert.deepStrictEqual(sprint.calls.slice(8).map((c) => c.step), ["gauntlet"]);
  } finally {
    sprint.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a plain --resume after the hunter stop skips plan, design and build and runs only the gauntlet step", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-resume-plain-"));
  const sprint = stubbedSprint(path.join(dir, "handoff.json"));
  try {
    assert.strictEqual(runOnce("test-sprint-resume-2", { resume: false }, { dir }).code, 1);
    const again = runOnce("test-sprint-resume-2", { resume: true }, { dir });
    assert.strictEqual(again.code, 1);
    assert.deepStrictEqual(sprint.calls.slice(4).map((c) => c.step), ["gauntlet"]);
    assert.strictEqual(again.state.halts[0].halt_reason, "security_hunter_required");
  } finally {
    sprint.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the hunter stop's resume command carries the hand-off in the halt record, halt report, event and checkpoint", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-resume-cmd-"));
  const handoffFile = path.join(dir, "handoff.json");
  const sprint = stubbedSprint(handoffFile);
  try {
    const run = runOnce("test-sprint-resume-3", { resume: false }, { dir });
    assert.strictEqual(run.code, 1);
    const expected = `/sprint:full --sprint test-sprint-resume-3 --resume --security-handoff ${path.resolve(handoffFile)}`;
    assert.strictEqual(full.securityHandoffResumeCommand("test-sprint-resume-3", handoffFile), expected);
    assert.strictEqual(run.state.halts[0].resume_command, expected, "halt record");
    assert.strictEqual(run.halts[0].resume_command, expected, "halt report and event");
    assert.strictEqual(run.checkpoints[0][4], expected, "checkpoint");
    const argv = full.checkpointArgs(run.state, ...run.checkpoints[0].slice(1));
    assert.strictEqual(argv[argv.indexOf("--resume-command") + 1], expected);
    const plain = full.checkpointArgs({ sprintId: "x", currentPhase: "plan", preset: { preset_name: "moderate" } }, "halted", "n", "r");
    assert.strictEqual(plain[plain.indexOf("--resume-command") + 1], "/sprint:full --sprint x --resume");
    assert.ok(full.securityHandoffResumeCommand("x", path.join(dir, "a b", "handoff.json")).endsWith(`"${path.resolve(dir, "a b", "handoff.json")}"`));
  } finally {
    sprint.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the conducted-step record never skips a step it cannot vouch for", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-conducted-"));
  const file = path.join(dir, "conducted-steps.json");
  const head = () => HEAD_A;
  try {
    const fresh = full.conductedStepsLedger("test-sprint-ledger", { resume: false, file, head });
    fresh.record("build", false);
    fresh.record("gauntlet", true, [{ kind: "security_review_claude_only", detail: LABEL }], HEAD_A);
    const resumed = full.conductedStepsLedger("test-sprint-ledger", { resume: true, file, head });
    assert.ok(resumed.ran("build", false));
    assert.strictEqual(resumed.ran("build", true), null, "a plan-only conduct does not cover a dispatched one");
    assert.ok(resumed.ran("gauntlet", true));
    assert.strictEqual(full.conductedStepsLedger("test-sprint-ledger", { resume: true, file, head: () => HEAD_B }).ran("gauntlet", true), null, "a pass on another commit");
    assert.strictEqual(full.conductedStepsLedger("test-sprint-ledger", { resume: true, file, head: () => null }).ran("gauntlet", true), null, "no commit to check");
    assert.strictEqual(full.conductedStepsLedger("another-sprint", { resume: true, file, head }).ran("build", false), null, "another sprint's record");

    const noHead = full.conductedStepsLedger("test-sprint-ledger", { resume: false, file, head: () => null });
    noHead.record("gauntlet", true, [], HEAD_A);
    assert.strictEqual(full.conductedStepsLedger("test-sprint-ledger", { resume: true, file, head }).ran("gauntlet", true), null, "a pass with no commit is not recorded");

    fs.writeFileSync(file, "{ not json");
    assert.strictEqual(full.conductedStepsLedger("test-sprint-ledger", { resume: true, file, head }).ran("plan", true), null, "an unreadable record");
    fs.writeFileSync(file, JSON.stringify({ sprint: "test-sprint-ledger", steps: [{ step: "deploy", dispatch: true }, { step: "plan", dispatch: "yes" }] }));
    const odd = full.conductedStepsLedger("test-sprint-ledger", { resume: true, file, head });
    assert.strictEqual(odd.ran("deploy", true), null);
    assert.strictEqual(odd.ran("plan", true), null, "an entry of the wrong shape");

    full.conductedStepsLedger("test-sprint-ledger", { resume: false, file, head });
    assert.ok(!fs.existsSync(file), "a fresh run starts the record empty");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function captureStderr(fn) {
  const lines = [];
  const orig = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => { lines.push(String(chunk)); return true; };
  try { fn(); } finally { process.stderr.write = orig; }
  return lines.join("");
}

test("a gauntlet pass is bound to the commit the review started on; a commit made during the review is not counted", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-conducted-moved-"));
  const file = path.join(dir, "conducted-steps.json");
  try {
    let now = HEAD_B;
    const moved = full.conductedStepsLedger("test-sprint-moved", { resume: false, file, head: () => now });
    const said = captureStderr(() => moved.record("gauntlet", true, [{ kind: "security_review_claude_only", detail: LABEL }], HEAD_A));
    assert.match(said, new RegExp(`started on commit ${HEAD_A}.*${HEAD_B}`));
    for (const h of [HEAD_B, HEAD_A]) {
      let entry;
      const why = captureStderr(() => { entry = full.conductedStepsLedger("test-sprint-moved", { resume: true, file, head: () => h }).ran("gauntlet", true); });
      assert.strictEqual(entry, null, `HEAD ${h[0]}: a review that saw the commit move is not counted`);
      assert.match(why, /HEAD moved .* before it ended/, `HEAD ${h[0]}: the resume says why`);
    }
    now = HEAD_A;
    full.conductedStepsLedger("test-sprint-moved", { resume: false, file, head: () => now }).record("gauntlet", true, [], HEAD_A);
    assert.ok(full.conductedStepsLedger("test-sprint-moved", { resume: true, file, head: () => HEAD_A }).ran("gauntlet", true));
    assert.strictEqual(full.conductedStepsLedger("test-sprint-moved", { resume: true, file, head: () => HEAD_B }).ran("gauntlet", true), null);
    full.conductedStepsLedger("test-sprint-moved", { resume: false, file, head: () => now }).record("gauntlet", true);
    assert.strictEqual(full.conductedStepsLedger("test-sprint-moved", { resume: true, file, head: () => HEAD_A }).ran("gauntlet", true), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a commit made while the gauntlet runs is not treated as reviewed by a later resume", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-resume-moved-"));
  let head = HEAD_A;
  const calls = [];
  const restoreResolve = patch(gauntletDecision, "resolveGauntletDecision", () => ({ decision: DECISION, halt_reason: null, error: null }));
  const restoreConduct = patch(epsilonRuntime, "conductStep", (step) => {
    calls.push(step);
    if (step !== "gauntlet") return { step, dispatched: [] };
    head = HEAD_B;
    return { step, halt_reason: null, verify: { ok: true }, dispatched: [], stage_results: [], labels: [] };
  });
  try {
    let first;
    const said = captureStderr(() => { first = runOnce("test-sprint-resume-moved", { resume: false }, { dir, head: () => head }); });
    assert.strictEqual(first.code, 0, JSON.stringify(first.halts));
    assert.strictEqual(calls.filter((s) => s === "gauntlet").length, 1);
    assert.match(said, new RegExp(`started on commit ${HEAD_A}.*HEAD moved to ${HEAD_B}`));
    let again;
    const why = captureStderr(() => { again = runOnce("test-sprint-resume-moved", { resume: true }, { dir, head: () => head }); });
    assert.strictEqual(again.code, 0);
    assert.strictEqual(calls.filter((s) => s === "gauntlet").length, 2, "the gauntlet runs again for the new commit");
    assert.match(why, /the gauntlet step runs again on resume: a saved note that it ran is not proof that it passed/);
  } finally {
    restoreConduct();
    restoreResolve();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a security review the runner held halts /sprint:full with security_review_held and the runner's reason, not as unverified", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-review-held-"));
  const reason = "the security review did not pass: runner verdict fail (two high findings in scripts/x.js)";
  const restoreResolve = patch(gauntletDecision, "resolveGauntletDecision", () => ({ decision: DECISION, halt_reason: null, error: null }));
  const restoreConduct = patch(epsilonRuntime, "conductStep", (step) => (step !== "gauntlet" ? { step, dispatched: [] } : {
    step, halt_reason: epsilonRuntime.SECURITY_REVIEW_HELD, message: reason, halted_at_stage: null,
    verify: { ok: false, halt_reason: epsilonRuntime.SECURITY_REVIEW_HELD, roles: [] }, dispatched: [], stage_results: [], labels: [],
  }));
  try {
    const run = runOnce("test-sprint-review-held", { resume: false }, { dir });
    assert.strictEqual(run.code, 1);
    assert.strictEqual(run.state.halts[0].halt_reason, "security_review_held", "the halt record");
    assert.strictEqual(run.halts[0].halt_reason, "security_review_held", "the halt report");
    assert.strictEqual(run.halts[0].message, reason, "the halt report carries the runner's reason");
    assert.strictEqual(run.checkpoints[0][2], reason, "the checkpoint carries the runner's reason");
  } finally {
    restoreConduct();
    restoreResolve();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a held security review's next step becomes the halt report's next human action; without one the message stays", () => {
  for (const next of ["Turn on the setting, or sign in to a lab.", null]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-review-next-"));
    const reason = "the security review did not pass: runner verdict error";
    const restoreResolve = patch(gauntletDecision, "resolveGauntletDecision", () => ({ decision: DECISION, halt_reason: null, error: null }));
    const restoreConduct = patch(epsilonRuntime, "conductStep", (step) => (step !== "gauntlet" ? { step, dispatched: [] } : {
      step, halt_reason: epsilonRuntime.SECURITY_REVIEW_HELD, message: reason, halted_at_stage: null,
      ...(next ? { claude_only_next_step: next } : {}),
      verify: { ok: false, halt_reason: epsilonRuntime.SECURITY_REVIEW_HELD, roles: [] }, dispatched: [], stage_results: [], labels: [],
    }));
    try {
      const run = runOnce("test-sprint-review-next", { resume: false }, { dir });
      assert.strictEqual(run.halts[0].halt_reason, "security_review_held");
      assert.strictEqual(run.halts[0].message, reason, "the details keep the runner's reason");
      assert.strictEqual(run.halts[0].next_human_action, next || undefined);
    } finally {
      restoreConduct();
      restoreResolve();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("a red gauntlet stage halts /sprint:full naming the stage, not as unverified", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-stage-red-"));
  const restoreResolve = patch(gauntletDecision, "resolveGauntletDecision", () => ({ decision: DECISION, halt_reason: null, error: null }));
  const restoreConduct = patch(epsilonRuntime, "conductStep", (step) => (step !== "gauntlet" ? { step, dispatched: [] } : {
    step, halt_reason: null, verify: null, dispatched: [], labels: [], halted_at_stage: 1,
    stage_results: [{ stage: 1, name: "sanity", ok: false, exit_code: 1, failed_cmd: "node scripts/x.test.js", output: "FAIL scripts/x.test.js: boom" }],
  }));
  try {
    let run;
    captureStderr(() => { run = runOnce("test-sprint-stage-red", { resume: false }, { dir }); });
    assert.strictEqual(run.code, 1);
    assert.notStrictEqual(run.state.halts[0].halt_reason, "gauntlet_not_verified");
    assert.match(run.state.halts[0].halt_reason, /gauntlet_stage_failed/, "the halt record");
    assert.match(run.halts[0].message, /gauntlet stage 1 \(sanity\) failed \[node scripts\/x\.test\.js\] exit 1/, "the halt names the stage");
    assert.match(run.halts[0].message, /FAIL scripts\/x\.test\.js: boom/, "and carries its output");
  } finally {
    restoreConduct();
    restoreResolve();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("main() refuses --security-handoff without --resume", () => {
  const argv = process.argv;
  const write = process.stderr.write;
  let err = "";
  process.argv = ["node", "full.js", "a request that is long enough", "--security-handoff", "h.json", "--autonomy", "no-such-preset"];
  process.stderr.write = (s) => { err += s; return true; };
  try {
    assert.strictEqual(full.main(), 2);
  } finally {
    process.argv = argv;
    process.stderr.write = write;
  }
  assert.match(err, /--security-handoff continues a halted run/);
});

const { spawnSync } = require("node:child_process");
const heartbeat = require("./heartbeat");

test("a hunter halt writes nothing into the checkout", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-hunter-offtree-"));
  const sprint = stubbedSprint(path.join(dir, "handoff.json"));
  try {
    const sid = "test-sprint-offtree-1";
    const run = runOnce(sid, { resume: false }, { dir });
    assert.strictEqual(run.code, 1);
    const target = path.join(path.dirname(heartbeat.heartbeatPath(sid)), "halts");
    assert.strictEqual(run.haltDirs[0], target, "the halt report goes under the runtime folder");
    assert.strictEqual(run.checkpoints[0][5], target, "the checkpoint goes under the runtime folder");
    assert.ok(path.relative(path.resolve(__dirname, "..", ".."), target).split(path.sep).slice(0, 2).join("/") === ".claude/runtime", target);
    assert.match(run.halts[0].message, /This stop wrote nothing into the checkout\. Do not commit before you resume\./);
    const argv = full.checkpointArgs(run.state, ...run.checkpoints[0].slice(1));
    assert.strictEqual(argv[argv.indexOf("--out-dir") + 1], target);
    assert.ok(!full.checkpointArgs(run.state, "halted", "n", "r").includes("--out-dir"), "every other halt keeps the tracked records");
  } finally {
    sprint.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a hunter halt really leaves the checkout's git status unchanged", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-hunter-repo-"));
  const git = (...args) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  const status = () => git("status", "--porcelain").stdout;
  const sid = "made-up-hunter-sprint";
  const target = path.join(repo, ".claude", "runtime", "sprint", sid, "halts");
  try {
    assert.strictEqual(git("init", "-q").status, 0);
    fs.writeFileSync(path.join(repo, ".gitignore"), [".claude/runtime/", ""].join(os.EOL));
    fs.writeFileSync(path.join(repo, "README.md"), "x");
    const registry = path.join(repo, ".claude", "project", "sprint", "active-sprints.yaml");
    fs.mkdirSync(path.dirname(registry), { recursive: true });
    fs.writeFileSync(registry, ["primary: " + sid, "sprints:", "  - id: " + sid, "    status: running", ""].join(os.EOL));
    git("add", ".gitignore", "README.md", ".claude/project/sprint/active-sprints.yaml");
    assert.strictEqual(git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first").status, 0);
    const before = status();
    const state = { sprintId: sid, currentPhase: "execute", preset: { preset_name: "moderate" } };
    const report = full.writeHaltReport(state, { halt_reason: "security_hunter_required", message: "m" }, target);
    assert.ok(report.startsWith(target), report);
    const checkpoint = path.resolve(__dirname, "checkpoint.js");
    const r = spawnSync(process.execPath, [checkpoint, ...full.checkpointArgs(state, "halted", "n", "r", undefined, target)], { encoding: "utf8", cwd: repo, env: { ...process.env, CLAUDE_PROJECT_DIR: repo } });
    assert.strictEqual(r.status, 0, String(r.stderr));
    assert.ok(fs.existsSync(path.join(target, "progress.yaml")), "the progress file is in the runtime folder");
    assert.ok(fs.readdirSync(path.join(target, "checkpoints")).some((f) => f.startsWith(sid)), "so is its frozen copy");
    assert.strictEqual(status(), before, "git status is the same after the halt");
    assert.strictEqual(before, "", "the temp repo started clean");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
