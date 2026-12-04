"use strict";
// FALSIFIER: panel-start-record — the security panel runner's signed start record decides, for BOTH readers, which
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
require("../../hooks/lib/mc-env").setEnv("ATTEST_SECRET_FILE", path.join(os.tmpdir(), `panel-start-falsifier-${process.pid}-${Date.now()}`));
const { signRecord, verifyRecord } = require("../attest-signing");
const pv = require("../provenance-verifier");
const dr = require("../../dispatch-review");
const ca = require("../../checks/cert-attest");
const panelLanes = require("../panel-lanes");

const sha = (x) => crypto.createHash("sha256").update(x).digest("hex");
const RUN = "panel-falsifier-run-1";
const SPRINT = "sprint-f";
const CODE = "abc1234";
const PACKET = sha("the packet under review");
const T0 = Date.parse("2000-01-01T12:00:00.000Z");
const at = (ms) => new Date(T0 + ms).toISOString();
const HOUR = 60 * 60 * 1000;
const INV_A = "pi-" + "a".repeat(32);
const INV_B = "pi-" + "b".repeat(32);
const GPT_ID = "d-gpt-aaaaaaaa";
const AGY_ID = "d-agy-aaaaaaaa";
const HUNT_ID = "d-hunt-aaaaaaaa";
const sign = (r) => { const o = { ...r }; delete o.attest_sig; o.attest_sig = signRecord(o); return o; };

const lab = (over = {}) => sign({
  dispatch_id: GPT_ID, role: "security-reviewer", provider: "openai", tool_id: "codex", shape: "subprocess-cross-provider",
  ok: true, fallback: false, verdict: "pass", output_digest: "sha256:out", cmdline_checksum: "sha256:cmd", packet_sha256: PACKET,
  panel_run_id: RUN, sprint_id: SPRINT, code_sha: CODE, started_at: at(1000), completed_at: at(9000), ...over,
});
const hunter = (over = {}) => {
  const ev = sha("returned bytes");
  return sign({
    dispatch_id: HUNT_ID, role: pv.HUNTER_ROLE, provider: "claude", shape: pv.IN_PROCESS_SHAPE, ok: true, fallback: false, verdict: "pass",
    evidence_sha: ev, packet_sha256: PACKET, output_digest: pv.hunterBindingDigest(PACKET, ev), cmdline_checksum: "sha256:hunt",
    panel_run_id: RUN, sprint_id: SPRINT, code_sha: CODE, completed_at: at(-60000), ...over,
  });
};
const start = (over = {}) => sign({
  role: pv.PANEL_START_ROLE, shape: pv.PANEL_START_SHAPE, dispatch_id: "d-start-aaaaaaaa", panel_run_id: RUN, sprint_id: SPRINT, code_sha: CODE,
  started_at: at(0), completed_at: at(0), packet_sha256: PACKET, panel_invocation_id: INV_A,
  panel_lanes: [{ dispatch_id: AGY_ID, provider: "antigravity" }, { dispatch_id: GPT_ID, provider: "openai" }],
  panel_hunter_dispatch_ids: [HUNT_ID], panel_outcome_dispatch_id: "d-out-aaaaaaaa", ...over,
});
const CLEAN = () => [hunter(), start(), lab()];

const gateLanes = (gptId = GPT_ID, agyId = AGY_ID) => [
  { pass: "primary", provider: "antigravity", model: null, ok: false, verdict: "error", laneId: "agy", observedProvider: null, fallback: false, hasEvidence: false, lane_out: null, dispatch_id: agyId },
  { pass: "second_pass", provider: "openai", model: null, ok: true, verdict: "pass", laneId: "gpt", observedProvider: "openai", fallback: false, hasEvidence: true, lane_out: null, dispatch_id: gptId },
  dr.notRunGateLane({ key: "third_pass", provider: "claude", model: null }),
];
const RELEASE_LANES = [{ laneId: "gpt", provider: "openai", tool_id: "codex" }, { laneId: "claude", provider: "claude", tool_id: "claude" }];

const gate = (ledger, ctx = {}, lanes = gateLanes()) =>
  dr.applyPanelGate(panelLanes, lanes, { readLedger: () => ledger, panelRunId: RUN, invocationId: INV_A, packetSha: PACKET, sprintId: SPRINT, ...ctx });
const fallbackEvidence = (ledger, ctx = {}) =>
  dr.claudeHunterEvidence({ readLedger: () => ledger, panelRunId: RUN, invocationId: INV_A, packetSha: PACKET, sprintId: SPRINT, ...ctx });
const release = (ledger) =>
  ca.attestPanelRun({ runId: RUN, sprintId: SPRINT, codeSha: CODE, profile: { name: "panel-2family" }, lanes: RELEASE_LANES, records: ledger });
const select = (ledger) => pv.selectPanelInvocation(ledger, { panelRunId: RUN, verify: verifyRecord, sprintId: SPRINT });
const outcome = (over = {}) => sign({
  dispatch_id: "d-out-aaaaaaaa", role: pv.PANEL_OUTCOME_ROLE, shape: pv.PANEL_OUTCOME_SHAPE, panel_run_id: RUN, sprint_id: SPRINT, code_sha: CODE,
  panel_invocation_id: INV_A, packet_sha256: PACKET, started_at: at(0), completed_at: at(10000), verdict: "pass", hunter_dispatch_id: HUNT_ID,
  signin_snapshot: { claude: true, openai: false, antigravity: false }, ...over,
});
const OPT_IN_ROOT = (() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "panel-start-optin-"));
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude", "manifest.json"), JSON.stringify({ mc: { securityClaudeOnlyFallback: true } }));
  return root;
})();
const releaseOptIn = (ledger) =>
  ca.attestPanelRun({ runId: RUN, sprintId: SPRINT, codeSha: CODE, profile: { name: "panel-2family" }, lanes: RELEASE_LANES, records: ledger, projectRoot: OPT_IN_ROOT });
function readBoth(ledger) {
  const g = gate(ledger);
  const r = release(ledger);
  const h = fallbackEvidence(ledger);
  return {
    g, r, h,
    gateGpt: g.floor.laneStatus.gpt === "alive-clean",
    gateClaude: g.floor.laneStatus.claude === "alive-clean",
    releaseGpt: r.lanes.find((l) => l.laneId === "gpt").attested,
    releaseClaude: r.lanes.find((l) => l.laneId === "claude").attested,
  };
}
const START_WINDOW = { sinceMs: T0 - HOUR, untilMs: T0 };
function assertControl(ledger, why) {
  const b = readBoth(ledger);
  assert.deepStrictEqual([b.g.floor_pass, b.r.ok], [true, true], `control (${why}): both readers pass the clean run: ${b.g.floor.reason} / ${b.r.reason}`);
  assert.deepStrictEqual([b.h.verdict, b.h.record && b.h.record.dispatch_id], ["pass", HUNT_ID], "control: the fallback reads the same hunter");
  assert.deepStrictEqual(b.g.selection, b.r.selection, "control: the two readers name the same selection");
  assert.deepStrictEqual(b.g.selection.window, START_WINDOW, "control: the window is the start record's");
  return b;
}

test("two runner invocations sharing one run id: both readers refuse the run and agree", () => {
  assertControl(CLEAN(), "one invocation");
  const second = start({
    dispatch_id: "d-start-bbbbbbbb", panel_invocation_id: INV_B, started_at: at(120000), completed_at: at(120000),
    panel_lanes: [{ dispatch_id: "d-gpt-bbbbbbbb", provider: "openai" }], panel_outcome_dispatch_id: "d-out-bbbbbbbb",
  });
  const ledger = [...CLEAN(), second, lab({ dispatch_id: "d-gpt-bbbbbbbb", started_at: at(121000), completed_at: at(125000) })];
  const asA = gate(ledger);
  const asB = gate(ledger, { invocationId: INV_B }, gateLanes("d-gpt-bbbbbbbb"));
  const rel = release(ledger);
  const fb = fallbackEvidence(ledger);
  assert.equal(asA.floor_pass, false, "MUST-BLOCK: the first invocation's gate refuses a run id two runners started");
  assert.equal(asB.floor_pass, false, "MUST-BLOCK: the second invocation's gate refuses it too");
  assert.equal(rel.ok, false, "MUST-BLOCK: the release attestation refuses it");
  assert.equal(fb.verdict, "error", "MUST-BLOCK: the fallback finds no Claude evidence in it");
  for (const reason of [asA.floor.reason, asB.floor.reason, rel.reason, fb.reason]) assert.match(reason, /more than one runner start names this panel run id/);
  assert.equal(rel.lanes.some((l) => l.attested), false, "no lane of the refused run attests");
  assert.deepStrictEqual([asA.selection.ok, asB.selection.ok, rel.selection.ok], [false, false, false], "the readers agree: nothing is selected");
});

test("a lab record with the run id and a start time of its own that the start record does not name: neither reader counts it, both windows unchanged", () => {
  assertControl(CLEAN(), "the named lab record");
  const stranger = lab({ dispatch_id: "d-gpt-stranger", started_at: at(-30 * 60000), completed_at: at(-29 * 60000) });
  const alone = readBoth([hunter(), start(), stranger]);
  assert.deepStrictEqual([alone.gateGpt, alone.releaseGpt], [false, false], "MUST-BLOCK: an unnamed lab record carries no lane");
  assert.equal(alone.g.floor.laneStatus.gpt, "missing-evidence");
  assert.deepStrictEqual(select([hunter(), start(), stranger]).labRecords, [], "the selection takes no unnamed record");
  const during = lab({ dispatch_id: "d-gpt-during01", started_at: at(2000), completed_at: at(8000) });
  const duringAlone = readBoth([hunter(), start(), during]);
  assert.deepStrictEqual([duringAlone.gateGpt, duringAlone.releaseGpt], [false, false], "MUST-BLOCK: an unnamed record started during the run carries no lane");
  assert.deepStrictEqual([duringAlone.g.selection.lab_dispatch_ids, duringAlone.r.selection.lab_dispatch_ids], [[], []]);
  for (const order of [[hunter(), start(), lab(), stranger], [stranger, hunter(), start(), lab()], [hunter(), start(), during, lab()]]) {
    const b = readBoth(order);
    assert.deepStrictEqual([b.gateClaude, b.releaseClaude], [true, true], "MUST-BLOCK: an unnamed record's earlier start does not end the window early");
    assert.deepStrictEqual([b.g.floor_pass, b.r.ok], [true, true]);
    assert.deepStrictEqual(b.g.selection.window, START_WINDOW);
    assert.deepStrictEqual(b.r.selection.window, START_WINDOW);
    assert.deepStrictEqual(b.g.selection.lab_dispatch_ids, [GPT_ID]);
    assert.deepStrictEqual(b.r.selection.lab_dispatch_ids, [GPT_ID]);
  }
});
test("a named lab record's own start time does not move the window either, and one started before the start is not counted", () => {
  assertControl(CLEAN(), "a lab started after the start");
  const lateLab = lab({ started_at: at(20 * 60000), completed_at: at(21 * 60000) });
  const late = readBoth([hunter({ completed_at: at(-1000) }), start(), lateLab]);
  assert.deepStrictEqual([late.gateClaude, late.releaseClaude], [true, true], "a later lab start does not stretch or shrink the window");
  assert.deepStrictEqual([late.g.selection.window, late.r.selection.window], [START_WINDOW, START_WINDOW]);
  const early = readBoth([hunter(), start(), lab({ started_at: at(-5000), completed_at: at(9000) })]);
  assert.deepStrictEqual([early.gateGpt, early.releaseGpt], [false, false], "MUST-BLOCK: a lab record started before the runner start is not this invocation's");
  assert.deepStrictEqual([early.g.selection.window, early.r.selection.window], [START_WINDOW, START_WINDOW], "and it does not move the window");
});

test("an unrelated signed successful same-run dispatch moves no window, empties none, adds no lab, and a Claude-only run stays Claude-only at the release check", () => {
  assertControl(CLEAN(), "no unrelated dispatch");
  const unrelated = (over = {}) => sign({
    dispatch_id: "d-qa-unrelated", role: "qa-reviewer", provider: "openai", tool_id: "codex", shape: "subprocess-cross-provider", ok: true, fallback: false,
    output_digest: "sha256:qa", cmdline_checksum: "sha256:qa", packet_sha256: PACKET, panel_run_id: RUN, sprint_id: SPRINT, code_sha: CODE,
    started_at: at(-10 * 60000), completed_at: at(-9 * 60000), ...over,
  });
  const strays = [
    unrelated(), unrelated({ started_at: "not a time" }), unrelated({ started_at: at(3000), completed_at: at(4000) }),
    unrelated({ role: "security-reviewer", dispatch_id: "d-gpt-unrelated" }), unrelated({ role: "security-reviewer", dispatch_id: "d-gpt-unrelated", started_at: at(3000) }),
  ];
  for (const stray of strays) {
    const b = readBoth([...CLEAN(), stray]);
    assert.deepStrictEqual([b.g.floor_pass, b.r.ok, b.gateClaude, b.releaseClaude], [true, true, true, true], `MUST-BLOCK: ${stray.role} ${stray.started_at} changes nothing`);
    assert.deepStrictEqual([b.g.selection.window, b.r.selection.window], [START_WINDOW, START_WINDOW], "the window neither moves nor empties");
    assert.deepStrictEqual([b.g.selection.lab_dispatch_ids, b.r.selection.lab_dispatch_ids], [[GPT_ID], [GPT_ID]], "no lab is added");
    assert.deepStrictEqual([b.h.verdict, b.h.record.dispatch_id], ["pass", HUNT_ID], "the hunter decision is unchanged");
  }
  const deadGpt = lab({ ok: false, verdict: "error", output_digest: null });
  const deadAgy = lab({ dispatch_id: AGY_ID, provider: "antigravity", tool_id: "agy", ok: false, verdict: "error", output_digest: null });
  const claudeOnly = [hunter(), start(), deadGpt, deadAgy, outcome()];
  const control = releaseOptIn(claudeOnly);
  assert.deepStrictEqual([control.diversity, control.ok], ["claude-only", false], "control: a Claude-only run says so");
  const withStray = releaseOptIn([...claudeOnly, unrelated()]);
  assert.equal(withStray.ok, false, "MUST-BLOCK: the Claude-only run is never a multi-lab attestation");
  assert.notEqual(withStray.diversity, "multi-lab", "MUST-BLOCK: an unrelated other-lab success never makes it multi-lab");
  assert.equal(withStray.claude_only.accepted, false);
  assert.match(withStray.claude_only.reason, /another lab reviewed this run/);
});

test("a reused run id is refused at the runner and at both readers", () => {
  const ledger = [hunter()];
  const writes = [];
  let n = 0;
  const deps = {
    readLedger: () => ledger.slice(),
    recordCompletion: (rec) => { writes.push(rec); const r = sign({ ...rec, panel_run_id: RUN, code_sha: CODE }); ledger.push(r); },
    makeDispatchId: () => `d-${(++n).toString(36)}-${(0x10000000 + n).toString(16)}`,
    runContext: () => ({ run_id: null, phase_id: null, plan_item_id: null, sprint_id: SPRINT }),
    now: () => T0,
  };
  const ctx = (inv, gptId) => ({ panelRunId: RUN, packetSha: PACKET, invocationId: inv, lanes: [{ dispatch_id: gptId, provider: "openai" }], outcomeDispatchId: `d-out-${inv.slice(3, 11)}` });
  const first = dr.recordPanelStart(ctx(INV_A, GPT_ID), deps);
  assert.equal(first.ok, true, `control: the first runner starts: ${first.detail}`);
  ledger.push(lab());
  const b = readBoth(ledger.slice());
  assert.deepStrictEqual([b.g.floor_pass, b.r.ok], [true, true], "control: both readers pass the first invocation");
  const second = dr.recordPanelStart(ctx(INV_B, "d-gpt-bbbbbbbb"), deps);
  assert.deepStrictEqual([second.ok, second.error, writes.length], [false, "panel_run_id_reused", 1], "MUST-BLOCK: the runner refuses a reused run id and writes nothing");
  const raced = [...ledger, sign({ ...first.start, dispatch_id: "d-start-raced001", panel_invocation_id: INV_B })];
  const g = gate(raced, { invocationId: first.start.panel_invocation_id });
  const r = release(raced);
  assert.deepStrictEqual([g.floor_pass, r.ok], [false, false], "MUST-BLOCK: both readers refuse a run id with two runner starts");
  assert.match(g.floor.reason, /more than one runner start/);
  assert.match(r.reason, /more than one runner start/);
});

test("both readers return the same window and the same hunter decision for one fixture, for every hunter offset", () => {
  assertControl(CLEAN(), "the clean run");
  const cases = [[-HOUR - 1, false], [-HOUR, true], [-5000, true], [0, true], [1, false], [1000, false]];
  for (const [ms, inside] of cases) {
    const ledger = [hunter({ completed_at: at(ms) }), start(), lab()];
    const b = readBoth(ledger);
    const sel = select(ledger);
    const inWindow = T0 + ms >= sel.window.sinceMs && T0 + ms <= sel.window.untilMs;
    assert.deepStrictEqual([b.gateClaude, b.releaseClaude, inWindow], [inside, inside, inside], `hunter completed at ${ms}`);
    assert.equal(b.h.verdict === "pass", inside, `the fallback agrees at ${ms}`);
    assert.deepStrictEqual(b.g.selection, b.r.selection, `the readers name the same selection at ${ms}`);
  }
});

test("a lab record whose own provider is not the one the start declared for its id is not counted as that lane's lab", () => {
  assertControl(CLEAN(), "the gpt lane's own openai record");
  const coerced = lab({ provider: "antigravity" });
  const b = readBoth([hunter(), start(), coerced]);
  assert.deepStrictEqual([b.gateGpt, b.releaseGpt], [false, false], "MUST-BLOCK: the gpt lane is not counted through another lab's record");
  assert.deepStrictEqual([b.g.floor_pass, b.r.ok], [false, false]);
  assert.equal(b.r.lanes.find((l) => l.laneId === "claude").attested, false, "and it attests no packet for the Claude lane");
});

test("the start record is never counted as a review: no other-lab review, no gauntlet pass, no diversity stamp", () => {
  const deadGpt = lab({ ok: false, verdict: "error", output_digest: null });
  const ledger = [hunter(), start(), deadGpt];
  assert.equal(pv.liveOtherLabRecordFor(ledger, { panelRunId: RUN, verify: verifyRecord }), null, "the start is not another lab's review");
  assert.equal(pv.liveOtherLabRecordFor([start()], { panelRunId: RUN, verify: verifyRecord }), null);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "start-ledger-")), "ledger.jsonl");
  fs.writeFileSync(file, ledger.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const { verifyGauntlet } = require("../gauntlet-verify");
  const v = verifyGauntlet({ sprintId: SPRINT, roles: ["security-reviewer"], completionsFile: file, requireSignature: true });
  assert.equal(v.roles[0].satisfied, false, "the gauntlet does not count the start record for security-reviewer");
  const withStart = release(ledger);
  assert.equal("diversity" in withStart, false, "the start adds no provider stamp and no label: with no runner outcome, no Claude-only label");
  const accepted = releaseOptIn([...ledger, outcome()]);
  assert.equal(accepted.diversity, "claude-only", "the start adds no lab: with the runner's accepted outcome the run stays Claude-only");
  const passCount = require("../../checks/security-pass-count");
  assert.deepStrictEqual(passCount.evaluateRuntime(ledger, 2, null, ["antigravity", "openai"]), passCount.evaluateRuntime([hunter(), deadGpt], 2, null, ["antigravity", "openai"]), "the pass count reads the same with or without the start");
});

test("the live readers and the release attestation read one ledger file whole: one selection for a ledger holding other runs and sprints", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "panel-one-ledger-"));
  const file = path.join(dir, "dispatch-completions.jsonl");
  const saved = process.env.DISPATCH_LEDGER_DIR;
  process.env.DISPATCH_LEDGER_DIR = dir;
  try {
    const write = (records) => fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
    const OTHER_RUN = "panel-falsifier-run-other";
    const others = [
      hunter({ dispatch_id: "d-hunt-otherrun", panel_run_id: OTHER_RUN }),
      start({
        dispatch_id: "d-start-otherrun", panel_run_id: OTHER_RUN, panel_invocation_id: INV_B,
        panel_lanes: [{ dispatch_id: "d-gpt-otherrun", provider: "openai" }], panel_hunter_dispatch_ids: ["d-hunt-otherrun"],
        panel_outcome_dispatch_id: "d-out-otherrun",
      }),
      lab({ dispatch_id: "d-gpt-otherrun", panel_run_id: OTHER_RUN }),
      lab({ dispatch_id: "d-qa-othersprint", role: "qa-reviewer", sprint_id: "sprint-other" }),
      hunter({ dispatch_id: "d-hunt-othersprint", sprint_id: "sprint-other", completed_at: at(-2 * HOUR) }),
    ];
    const readers = () => ({
      gate: dr.applyPanelGate(panelLanes, gateLanes(), { panelRunId: RUN, invocationId: INV_A, packetSha: PACKET, sprintId: SPRINT }).selection,
      fallback: dr.claudeHunterEvidence({ panelRunId: RUN, invocationId: INV_A, packetSha: PACKET, sprintId: SPRINT }).selection,
      release: ca.attestPanelRunLive({ runId: RUN, sprintId: SPRINT }).selection,
    });
    write([...others, ...CLEAN()]);
    const clean = readers();
    assert.equal(clean.release.ok, true, `control: the release attestation selects the run from the writer's file: ${clean.release.reason}`);
    assert.deepStrictEqual(clean.gate, clean.release, "the live gate and the release attestation name the same selection");
    assert.deepStrictEqual(clean.fallback, clean.release, "the Claude-only fallback names the same selection");
    assert.deepStrictEqual([clean.release.lab_dispatch_ids, clean.release.hunter_dispatch_id], [[GPT_ID], HUNT_ID]);
    write([...others, ...CLEAN(), lab({ panel_run_id: OTHER_RUN, started_at: at(3000), completed_at: at(4000) })]);
    const dup = readers();
    assert.deepStrictEqual([dup.gate.ok, dup.fallback.ok, dup.release.ok], [false, false, false], "MUST-BLOCK: no reader selects a run whose named id another run's record carries");
    assert.match(dup.release.reason, /two signed records carry one dispatch id the runner start names/);
    assert.deepStrictEqual(dup.gate, dup.release, "the readers refuse for the same reason");
    assert.deepStrictEqual(dup.fallback, dup.release);
  } finally {
    if (saved === undefined) delete process.env.DISPATCH_LEDGER_DIR;
    else process.env.DISPATCH_LEDGER_DIR = saved;
  }
});

test("a signed hunter fail of this run and packet recorded under another sprint holds the run at both readers", () => {
  assertControl(CLEAN(), "one hunter pass");
  const failElsewhere = hunter({ dispatch_id: "d-hunt-failother", verdict: "fail", sprint_id: "sprint-other", completed_at: at(-120000) });
  for (const named of [[HUNT_ID, "d-hunt-failother"], [HUNT_ID]]) {
    const ledger = [hunter(), failElsewhere, start({ panel_hunter_dispatch_ids: named }), lab()];
    const b = readBoth(ledger);
    assert.deepStrictEqual([b.g.floor_pass, b.r.ok], [false, false], `MUST-BLOCK: the other sprint's fail is counted (start names ${named.join(", ")})`);
    assert.equal(b.g.floor.laneStatus.claude, "fail", "the live gate reads the Claude lane as failed");
    assert.equal(b.releaseClaude, false, "the release attestation does not attest the Claude lane");
    assert.equal(b.h.verdict, "fail", "the Claude-only fallback reads the fail");
    assert.equal(select(ledger).hunter.verdict, "fail");
  }
});

test("a record of another role under a named lane id counts at neither reader, and a lane whose envelope named another id is not counted at the gate", () => {
  assertControl(CLEAN(), "the named security review");
  for (const over of [{ role: "backend-reviewer" }, { started_at: "2000-01-01T12:00:01Z" }]) {
    const b = readBoth([hunter(), start(), lab(over)]);
    assert.deepStrictEqual([b.gateGpt, b.releaseGpt, b.g.floor_pass, b.r.ok], [false, false, false, false], `MUST-BLOCK: ${JSON.stringify(over)} carries no lane`);
    assert.deepStrictEqual([b.g.selection.lab_dispatch_ids, b.r.selection.lab_dispatch_ids], [[], []], "neither summary names it");
    assert.deepStrictEqual(b.g.selection, b.r.selection);
  }
  const settled = (envelopeId) => dr.laneFromSettled({
    pass: { key: "second_pass", provider: "openai", model: null },
    result: { ok: true, provider: "openai", dispatch_id: envelopeId, parsed: { verdict: "pass" } }, presetDispatchId: GPT_ID,
  });
  const lanesWith = (gpt) => [gateLanes()[0], gpt, gateLanes()[2]];
  assert.equal(gate(CLEAN(), {}, lanesWith(settled(GPT_ID))).floor_pass, true, "control: the envelope naming its own id counts");
  for (const envelopeId of ["d-gpt-99999999", undefined]) {
    const g = gate(CLEAN(), {}, lanesWith(settled(envelopeId)));
    assert.equal(g.floor_pass, false, `MUST-BLOCK: an envelope naming ${envelopeId || "no id"} does not carry the lane`);
    assert.notEqual(g.floor.laneStatus.gpt, "alive-clean");
  }
});

test("the live readers refuse unless the runner gives its own well-formed invocation id: none, empty or malformed never selects any invocation", () => {
  assertControl(CLEAN(), "the runner's own invocation id");
  for (const invocationId of [undefined, null, "", 0, false, "pi-short", "pi-" + "A".repeat(32), " " + INV_A]) {
    const g = gate(CLEAN(), { invocationId });
    const h = fallbackEvidence(CLEAN(), { invocationId });
    assert.equal(g.floor_pass, false, "MUST-BLOCK: the gate refuses invocation id " + JSON.stringify(invocationId));
    assert.equal(h.verdict, "error", "MUST-BLOCK: the fallback finds no evidence for invocation id " + JSON.stringify(invocationId));
    for (const reason of [g.floor.reason, h.reason]) assert.match(reason, /no well-formed invocation id of its own/);
    assert.deepStrictEqual([g.selection.ok, h.selection.ok], [false, false]);
  }
});
