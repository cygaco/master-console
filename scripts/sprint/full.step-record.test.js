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

const HEAD_A = "a".repeat(40);
const HEAD_B = "b".repeat(40);
const PROMPT = path.resolve(os.tmpdir(), "SP-REC-build-backend-builder.txt");
const DECISION = { schema: "x", sprint: "SP-REC", package: "full", stages: [], budget: { wall_ms: 1, dispatches: 1 }, reasons: ["x"] };
const HANDED = (role, file) => ({ role, route: "dispatch-claude", spawned: false, ok: false, recorded: false, reason: "requires-orchestrator: a build role needs an isolated worktree; the conductor starts it with -w", ...(file ? { prompt_file: file } : {}) });
const RAN_OK = (role) => ({ role, route: "dispatch-claude", spawned: true, ok: true, recorded: true });

function stub(results) {
  const calls = [];
  const restoreResolve = patch(gauntletDecision, "resolveGauntletDecision", () => ({ decision: DECISION, halt_reason: null, error: null }));
  const restoreConduct = patch(epsilonRuntime, "conductStep", (step) => {
    calls.push(step);
    if (step === "gauntlet") return { step, halt_reason: null, verify: { ok: true }, dispatched: [], stage_results: [], labels: [] };
    return results[step] || { step, dispatched: [] };
  });
  return { calls, restore() { restoreConduct(); restoreResolve(); } };
}

function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-step-record-"));
  try { return fn(dir, path.join(dir, "conducted-steps.json")); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const execute = (sid, ledger) => full.emitPhaseConsults(sid, "execute", { epsilon: true, epsilonDispatch: true, conducted: ledger });
const recorded = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).steps : []);

const BAD_BUILDS = {
  "a spawn the wrapper refused (exit 2) that claims it was recorded": { step: "build", dispatched: [{ role: "backend-builder", route: "dispatch-claude", spawned: true, ok: false, recorded: true, exit_code: 2 }] },
  "a reaped spawn (exit 0, no output)": { step: "build", dispatched: [{ role: "backend-builder", route: "dispatch-claude", spawned: true, ok: false, recorded: true, exit_code: 0, output_bytes: 0, reaped: true }] },
  "an unresolved route": { step: "build", dispatched: [{ role: "backend-builder", route: "unresolved", spawned: false, ok: false, recorded: false, reason: "unresolved route (no role-registry row)" }] },
  "a result with no dispatched list": { step: "build" },
};

for (const [name, bad] of Object.entries(BAD_BUILDS)) {
  test(`a refused builder spawn is never recorded as conducted: ${name}`, () => withTmp((dir, file) => {
    const s = stub({ build: bad });
    try {
      const ledger = full.conductedStepsLedger("SP-REC-1", { resume: false, file, head: () => HEAD_A });
      const res = execute("SP-REC-1", ledger);
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.halt_reason, "step_not_conducted:build");
      assert.match(res.next_human_action, /did not run .*Nothing was recorded as built\. Fix that, then run \/sprint:full --sprint SP-REC-1 --resume\./);
      assert.ok(!s.calls.includes("gauntlet"), "the gauntlet is never reached");
      assert.ok(!recorded(file).some((e) => e.step === "build"), "no build entry in the record");
      const resumed = full.conductedStepsLedger("SP-REC-1", { resume: true, file, head: () => HEAD_A });
      assert.strictEqual(resumed.ran("build", true), null);
    } finally { s.restore(); }
  }));
}

test("a handed-off build halts before the gauntlet and is recorded handed_off, never dispatched", () => withTmp((dir, file) => {
  const s = stub({ build: { step: "build", dispatched: [HANDED("backend-builder", PROMPT)] } });
  try {
    const ledger = full.conductedStepsLedger("SP-REC-2", { resume: false, file, head: () => HEAD_A });
    const res = execute("SP-REC-2", ledger);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.halt_reason, "build_handed_to_conductor");
    assert.match(res.next_human_action, /node scripts\/dispatch-claude\.js backend-builder .* --model sonnet -w/);
    assert.ok(res.next_human_action.includes(PROMPT), "the absolute prompt file is named");
    assert.match(res.next_human_action, /bring its commits onto the sprint branch, then run \/sprint:full --sprint SP-REC-2 --resume/);
    assert.ok(!s.calls.includes("gauntlet"));
    const entry = recorded(file).find((e) => e.step === "build");
    assert.strictEqual(entry.outcome, "handed_off");
    assert.deepStrictEqual(entry.roles, ["backend-builder"]);
    assert.strictEqual(entry.head, HEAD_A);
    const same = full.conductedStepsLedger("SP-REC-2", { resume: true, file, head: () => HEAD_A });
    assert.strictEqual(same.ran("build", true), null);
    s.calls.length = 0;
    assert.strictEqual(execute("SP-REC-2", same).halt_reason, "build_handed_to_conductor");
    assert.ok(!s.calls.includes("gauntlet"));
    const moved = full.conductedStepsLedger("SP-REC-2", { resume: true, file, head: () => HEAD_B, filesChanged: () => ["src/app.js"] });
    assert.ok(moved.ran("build", true));
    s.calls.length = 0;
    assert.strictEqual(execute("SP-REC-2", moved).ok, true);
    assert.deepStrictEqual(s.calls, ["gauntlet"]);
  } finally { s.restore(); }
}));

function resumeAfterHandOff(sid, head, files) {
  return withTmp((dir, file) => {
    const s = stub({ build: { step: "build", dispatched: [HANDED("backend-builder", PROMPT)] } });
    try {
      execute(sid, full.conductedStepsLedger(sid, { resume: false, file, head: () => HEAD_A }));
      const resumed = full.conductedStepsLedger(sid, { resume: true, file, head, filesChanged: () => files });
      return resumed.ran("build", true);
    } finally { s.restore(); }
  });
}

test("a handed-off build counts when HEAD is readable and a commit since touched code", () => {
  assert.ok(resumeAfterHandOff("SP-REC-5", () => HEAD_B, [".claude/project/sprint/x.yaml", "src/app.js"]));
});

test("a handed-off build does not count when HEAD cannot be read", () => {
  assert.strictEqual(resumeAfterHandOff("SP-REC-6", () => null, ["src/app.js"]), null);
});

test("a handed-off build does not count when only sprint records changed", () => {
  assert.strictEqual(resumeAfterHandOff("SP-REC-7", () => HEAD_B, [".claude/project/sprint/full-reports/SP-REC-7/conducted-steps.json", ".claude/project/sprint/current-sprint.yaml"]), null);
});

test("a handed-off build does not count when git cannot list the changed files", () => {
  assert.strictEqual(resumeAfterHandOff("SP-REC-8", () => HEAD_B, null), null);
});

function realRepoWithCommit(dir, files) {
  const { execFileSync } = require("node:child_process");
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q");
  fs.writeFileSync(path.join(dir, "base.txt"), "base\n");
  git("add", "base.txt");
  git("commit", "-q", "-m", "base");
  const from = git("rev-parse", "HEAD");
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), "x\n");
    git("add", f);
  }
  git("commit", "-q", "-m", "change");
  return { from, to: git("rev-parse", "HEAD") };
}

function landedThroughRealGit(sid, files) {
  return withTmp((dir, file) => {
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    const { from, to } = realRepoWithCommit(repo, files);
    const s = stub({ build: { step: "build", dispatched: [HANDED("backend-builder", PROMPT)] } });
    try {
      execute(sid, full.conductedStepsLedger(sid, { resume: false, file, head: () => from }));
      const resumed = full.conductedStepsLedger(sid, { resume: true, file, head: () => to, filesChanged: (a, b) => full.gitFilesChanged(repo, a, b) });
      return resumed.ran("build", true);
    } finally { s.restore(); }
  });
}

test("a commit touching only a sprint record with a non-ASCII name is not counted as a build (real git)", () => {
  assert.strictEqual(landedThroughRealGit("SP-REC-9", [".claude/project/sprint/notes-é.md"]), null);
});

test("a commit touching a code file with a non-ASCII name is still counted as a build (real git)", () => {
  assert.ok(landedThroughRealGit("SP-REC-10", ["src/app-é.js"]));
  assert.ok(landedThroughRealGit("SP-REC-11", ["src/app.js"]));
});

test("the changed-files reader returns names unquoted and null when git fails", () => withTmp((dir) => {
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo);
  const { from, to } = realRepoWithCommit(repo, ["src/café.js"]);
  assert.deepStrictEqual(full.gitFilesChanged(repo, from, to), ["src/café.js"]);
  assert.strictEqual(full.gitFilesChanged(repo, "0".repeat(40), to), null);
}));

test("plan/design in-process hand-offs are recorded handed_off", () => withTmp((dir, file) => {
  const handed = (step, role) => ({ step, dispatched: [{ role, route: "claude-agent", spawned: false, ok: false, recorded: false, reason: "requires-orchestrator: in-process Claude teammate" }] });
  const s = stub({ plan: handed("plan", "planner"), design: handed("design", "designer") });
  try {
    const ledger = full.conductedStepsLedger("SP-REC-3", { resume: false, file, head: () => HEAD_A });
    assert.strictEqual(full.emitPhaseConsults("SP-REC-3", "plan", { epsilon: true, epsilonDispatch: true, conducted: ledger }).ok, true);
    assert.strictEqual(full.emitPhaseConsults("SP-REC-3", "design", { epsilon: true, epsilonDispatch: true, conducted: ledger }).ok, true);
    const steps = recorded(file);
    assert.strictEqual(steps.find((e) => e.step === "plan").outcome, "handed_off");
    assert.strictEqual(steps.find((e) => e.step === "design").outcome, "handed_off");
  } finally { s.restore(); }
}));

test("all spawned ok -> dispatched", () => withTmp((dir, file) => {
  const s = stub({ build: { step: "build", dispatched: [RAN_OK("backend-builder")] } });
  try {
    const ledger = full.conductedStepsLedger("SP-REC-4", { resume: false, file, head: () => HEAD_A });
    assert.strictEqual(execute("SP-REC-4", ledger).ok, true);
    assert.strictEqual(recorded(file).find((e) => e.step === "build").outcome, "dispatched");
    assert.ok(s.calls.includes("gauntlet"));
  } finally { s.restore(); }
}));
