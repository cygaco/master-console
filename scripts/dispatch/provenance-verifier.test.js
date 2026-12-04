#!/usr/bin/env node
"use strict";
const assert = require("assert");
const pv = require("./provenance-verifier");

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failures.push(`${name}: ${e.message}`); }
}

test("RECOGNIZED_PROFILES is exactly [panel-3lab, panel-2family] and frozen", () => {
  assert.deepEqual([...pv.RECOGNIZED_PROFILES].sort(), ["panel-2family", "panel-3lab"]);
  assert.ok(Object.isFrozen(pv.RECOGNIZED_PROFILES), "the whitelist must be immutable");
});

test("panel-3lab + claude → in-process hunter contract (BINDING)", () => {
  const c = pv.laneContract("panel-3lab", "claude");
  assert.deepEqual(c, { shape: pv.IN_PROCESS_SHAPE, role: pv.HUNTER_ROLE, isHunter: true });
});

test("panel-2family + claude → the same in-process hunter contract (one Claude lane everywhere)", () => {
  const c = pv.laneContract("panel-2family", "claude");
  assert.deepEqual(c, { shape: pv.IN_PROCESS_SHAPE, role: pv.HUNTER_ROLE, isHunter: true });
  assert.deepEqual(c, pv.laneContract("panel-3lab", "claude"));
});
test("a subprocess-claude security-reviewer record does not match the floor's claude lane", () => {
  const c = pv.laneContract("panel-2family", "claude");
  assert.equal(pv.recordMatchesLane({ provider: "claude", shape: "subprocess-claude", role: "security-reviewer" }, c, "claude"), false);
});

const H = (c) => c.repeat(64);
test("hunterPacketBound: matches only when packet digest equals expected and output_digest recomputes", () => {
  const rec = { packet_sha256: H("a"), evidence_sha: H("b"), output_digest: pv.hunterBindingDigest(H("a"), H("b")) };
  assert.equal(pv.hunterPacketBound(rec, H("a")), true);
  assert.equal(pv.hunterPacketBound(rec, H("c")), false, "other packet");
  assert.equal(pv.hunterPacketBound({ ...rec, packet_sha256: H("c") }, H("c")), false, "re-pointed packet digest breaks the bound output_digest");
  assert.equal(pv.hunterPacketBound({ ...rec, evidence_sha: H("d") }, H("a")), false, "swapped evidence");
  assert.equal(pv.hunterPacketBound({ ...rec, output_digest: "d" }, H("a")), false, "unbound output_digest");
  assert.equal(pv.hunterPacketBound(rec, null), false, "no expected digest");
  assert.equal(pv.hunterPacketBound(rec, "short"), false);
  assert.equal(pv.hunterPacketBound(null, H("a")), false);
});

const T0 = Date.parse("2000-01-01T12:00:00.000Z");
const at = (ms) => new Date(T0 + ms).toISOString();
const verify = (r) => r.sig !== false;
const hunter = (over = {}) => {
  const packet = over.packet_sha256 || H("a");
  return { role: pv.HUNTER_ROLE, provider: "claude", shape: pv.IN_PROCESS_SHAPE, ok: true, fallback: false, verdict: "pass",
    panel_run_id: "run-1", sprint_id: "sprint-a", packet_sha256: packet, evidence_sha: H("b"),
    output_digest: pv.hunterBindingDigest(packet, H("b")), completed_at: at(-1000), ...over };
};
const opts = { panelRunId: "run-1", sprintId: "sprint-a", packetSha: H("a"), verify };
const windowed = { ...opts, sinceMs: T0 - 60000, untilMs: T0 };
const verdictFor = (records, o = opts) => pv.hunterVerdictFor(records, o).verdict;
const emptyError = (over = {}) => hunter({ ok: false, verdict: "error", ...over });

const HOUR = 60 * 60 * 1000;

test("hunterVerdictFor: no record -> error with no carrying record", () => {
  const out = pv.hunterVerdictFor([], opts);
  assert.equal(out.verdict, "error");
  assert.equal(out.record, null);
});
test("hunterVerdictFor: a single live pass -> pass; any warn -> warn", () => {
  const rec = hunter();
  const out = pv.hunterVerdictFor([rec], opts);
  assert.equal(out.verdict, "pass");
  assert.equal(out.record, rec);
  assert.equal(verdictFor([rec, hunter({ verdict: "warn" })]), "warn");
});
test("hunterVerdictFor: a live pass beside a signed not-ok error -> error, in either order", () => {
  assert.equal(verdictFor([hunter(), emptyError()]), "error");
  assert.equal(verdictFor([emptyError(), hunter()]), "error");
});
test("hunterVerdictFor: a not-live record binds even when it says pass; alone it never passes", () => {
  assert.equal(verdictFor([hunter(), hunter({ fallback: true })]), "error");
  assert.equal(verdictFor([hunter(), hunter({ ok: false })]), "error");
  assert.equal(verdictFor([hunter({ ok: false })]), "error");
});
test("hunterVerdictFor: a live pass beside a signed fail -> fail; a not-live fail is still a fail", () => {
  assert.equal(verdictFor([hunter(), hunter({ verdict: "fail" })]), "fail");
  assert.equal(verdictFor([hunter(), emptyError(), hunter({ verdict: "fail", ok: false })]), "fail");
});
test("hunterVerdictFor: another run, packet or identity, or a bad signature, neither binds nor counts", () => {
  const strays = [
    { panel_run_id: "run-2" }, { packet_sha256: H("c") }, { sig: false }, { shape: pv.SUBPROCESS_CLAUDE_SHAPE },
  ];
  for (const over of strays) {
    assert.equal(verdictFor([hunter(), hunter({ verdict: "fail", ...over })]), "pass", `must not bind: ${JSON.stringify(over)}`);
    assert.equal(verdictFor([hunter(over)]), "error", `must not count: ${JSON.stringify(over)}`);
  }
});
test("hunterVerdictFor: a signed fail or error of the run and packet under another sprint still holds; it never carries the lane", () => {
  assert.equal(verdictFor([hunter(), hunter({ verdict: "fail", sprint_id: "sprint-b" })]), "fail", "a fail recorded under another sprint is not hidden");
  assert.equal(verdictFor([hunter(), hunter({ ok: false, sprint_id: "sprint-b" })]), "error", "an error recorded under another sprint is not hidden");
  assert.equal(verdictFor([hunter({ sprint_id: "sprint-b" })]), "error", "a pass of another sprint does not carry the lane");
  assert.equal(verdictFor([hunter(), hunter({ verdict: "warn", sprint_id: "sprint-b" })]), "warn", "a warn of another sprint still counts");
  assert.equal(verdictFor([hunter({ sprint_id: "sprint-b" })], { ...opts, sprintId: null }), "pass", "with no sprint given, any sprint's pass can carry");
});
test("hunterVerdictFor: no run id, no packet digest or no signature check -> error", () => {
  assert.equal(verdictFor([hunter({ panel_run_id: null })], { ...opts, panelRunId: null }), "error");
  assert.equal(verdictFor([hunter({ panel_run_id: "" })], { ...opts, panelRunId: "" }), "error");
  assert.equal(verdictFor([hunter()], { ...opts, packetSha: null }), "error");
  assert.equal(verdictFor([hunter()], { ...opts, verify: undefined }), "error");
});
test("hunterVerdictFor: a live pass outside the time bounds -> error; both bounds are inclusive", () => {
  assert.equal(verdictFor([hunter({ completed_at: at(1) })], windowed), "error", "after the upper bound");
  assert.equal(verdictFor([hunter({ completed_at: at(-60001) })], windowed), "error", "before the lower bound");
  assert.equal(verdictFor([hunter({ completed_at: "not a time" })], windowed), "error");
  assert.equal(verdictFor([hunter({ completed_at: at(0) })], windowed), "pass");
  assert.equal(verdictFor([hunter({ completed_at: at(-60000) })], windowed), "pass");
});
test("hunterVerdictFor: a signed error or fail outside the window still binds a pass inside it", () => {
  assert.equal(verdictFor([hunter(), emptyError({ completed_at: at(5000) })], windowed), "error");
  assert.equal(verdictFor([hunter(), emptyError({ completed_at: at(-7200000) })], windowed), "error");
  assert.equal(verdictFor([hunter(), hunter({ verdict: "fail", completed_at: at(5000) })], windowed), "fail");
});

test("hunterVerdictFor: with carrierIds, a named live pass carries the lane and an unnamed one cannot", () => {
  const named = hunter({ dispatch_id: "d-h-1" });
  const unnamed = hunter({ dispatch_id: "d-h-2" });
  assert.equal(pv.hunterVerdictFor([named], { ...opts, carrierIds: ["d-h-1"] }).record, named);
  const out = pv.hunterVerdictFor([unnamed], { ...opts, carrierIds: ["d-h-1"] });
  assert.deepEqual([out.verdict, out.record], ["error", null]);
  assert.equal(pv.hunterVerdictFor([hunter()], { ...opts, carrierIds: [] }).verdict, "error", "an empty list lets nothing carry the lane");
  assert.equal(pv.hunterVerdictFor([named], { ...opts, carrierIds: "d-h-1" }).verdict, "error", "a list that is not an array lets nothing carry the lane");
});
test("hunterVerdictFor: with carrierIds, an unnamed signed fail or error of the run and packet still holds the lane", () => {
  const named = hunter({ dispatch_id: "d-h-1" });
  assert.equal(verdictFor([named, hunter({ dispatch_id: "d-h-9", verdict: "fail" })], { ...opts, carrierIds: ["d-h-1"] }), "fail");
  assert.equal(verdictFor([named, emptyError({ dispatch_id: "d-h-9" })], { ...opts, carrierIds: ["d-h-1"] }), "error");
});
test("boundHunterRecordsFor: the signed hunter records of the run and packet, any sprint unless one is given", () => {
  const a = hunter({ dispatch_id: "d-h-1" });
  const b = hunter({ dispatch_id: "d-h-2", sprint_id: "sprint-b" });
  const strays = [hunter({ panel_run_id: "run-2" }), hunter({ packet_sha256: H("c") }), hunter({ sig: false }), { ...a, shape: pv.SUBPROCESS_CLAUDE_SHAPE }];
  const all = [a, b, ...strays];
  assert.deepEqual(pv.boundHunterRecordsFor(all, { panelRunId: "run-1", packetSha: H("a"), verify }), [a, b]);
  assert.deepEqual(pv.boundHunterRecordsFor(all, { panelRunId: "run-1", sprintId: "sprint-a", packetSha: H("a"), verify }), [a]);
  assert.deepEqual(pv.boundHunterRecordsFor(all, { panelRunId: null, packetSha: H("a"), verify }), []);
  assert.deepEqual(pv.boundHunterRecordsFor(all, { panelRunId: "run-1", packetSha: H("a") }), []);
});

const { signRecord, verifyRecord } = require("./attest-signing");
const SECRET_A = Buffer.alloc(32, 1);
const SECRET_B = Buffer.alloc(32, 2);
const sverify = (r) => verifyRecord(r, SECRET_A);
const sign = (r, secret = SECRET_A) => ({ ...r, attest_sig: signRecord(r, secret) });
const INV = "pi-" + "1".repeat(32);
const GPT_ID = "d-gpt-11111111";
const AGY_ID = "d-agy-44444444";
const HUNT_ID = "d-hunt-22222222";
const OUT_ID = "d-out-33333333";
const startRec = (over = {}) => ({
  role: pv.PANEL_START_ROLE, shape: pv.PANEL_START_SHAPE, dispatch_id: "d-start-00000000", panel_run_id: "run-1",
  code_sha: "c0de", sprint_id: "sprint-a", started_at: at(0), completed_at: at(0), packet_sha256: H("a"),
  panel_invocation_id: INV, panel_lanes: [{ dispatch_id: GPT_ID, provider: "openai" }],
  panel_hunter_dispatch_ids: [HUNT_ID], panel_outcome_dispatch_id: OUT_ID, ...over,
});
const labRec = (over = {}) => ({
  role: pv.PANEL_ROLE, shape: pv.CROSS_PROVIDER_SHAPE, provider: "openai", tool_id: "codex", ok: true, fallback: false,
  verdict: "pass", panel_run_id: "run-1", code_sha: "c0de", sprint_id: "sprint-a", dispatch_id: GPT_ID,
  packet_sha256: H("a"), started_at: at(1000), completed_at: at(5000), ...over,
});
const huntRec = (over = {}) => {
  const { sig, ...h } = hunter({ dispatch_id: HUNT_ID, ...over });
  return h;
};
const fixture = () => [sign(startRec()), sign(huntRec()), sign(labRec())];
const sel = (records, o = {}) => pv.selectPanelInvocation(records, { panelRunId: "run-1", verify: sverify, ...o });
const NOWHERE = { sinceMs: Infinity, untilMs: -Infinity };

test("selection control: one signed start, its named lab record and its named hunter record are selected", () => {
  const records = fixture();
  const s = sel(records, { invocationId: INV, packetSha: H("a") });
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.invocationId, INV);
  assert.equal(s.start, records[0]);
  assert.deepEqual(s.window, { sinceMs: T0 - HOUR, untilMs: T0 });
  assert.deepEqual(s.labRecords, [records[2]]);
  assert.deepEqual(s.lanes, [{ dispatch_id: GPT_ID, provider: "openai", record: records[2] }]);
  assert.deepEqual([s.missingLaneIds, s.rejected], [[], []]);
  assert.equal(s.hunter.verdict, "pass");
  assert.equal(s.hunterRecord, records[1]);
  assert.equal(s.outcomeRecord, null, "nothing writes an outcome record in this fixture");
});
test("a refused selection is a window nothing can fall in, with no records and a hunter error", () => {
  const s = sel([]);
  assert.equal(s.ok, false);
  assert.deepEqual(s.window, NOWHERE);
  assert.deepEqual([s.labRecords, s.lanes, s.missingLaneIds, s.rejected, s.hunterRecord, s.outcomeRecord], [[], [], [], [], null, null]);
  assert.equal(s.hunter.verdict, "error");
});
test("a run with no start record is refused, with a plain reason", () => {
  const s = sel([sign(huntRec()), sign(labRec())]);
  assert.equal(s.ok, false);
  assert.match(s.reason, /no start record from the runner/);
  assert.match(s.reason, /run the panel again/);
  assert.equal(sel(fixture(), { panelRunId: "run-2" }).ok, false, "another run id has no start");
  assert.equal(sel(fixture(), { panelRunId: null }).ok, false, "no run id");
  assert.equal(sel(fixture(), { verify: undefined }).ok, false, "no signature check");
});
test("two runner invocations sharing one run id: two start records refuse the run", () => {
  assert.equal(sel(fixture()).ok, true, "control: one start is selected");
  const second = sign(startRec({ dispatch_id: "d-start-99999999", panel_invocation_id: "pi-" + "2".repeat(32), started_at: at(120000), completed_at: at(120000) }));
  for (const records of [[...fixture(), second], [second, ...fixture()]]) {
    const s = sel(records);
    assert.equal(s.ok, false);
    assert.match(s.reason, /more than one runner start names this panel run id/);
    assert.deepEqual(s.window, NOWHERE);
  }
  assert.equal(sel([...fixture(), startRec({ dispatch_id: "d-start-99999999" })]).ok, false);
});
test("a lab record that carries the run id and a start time of its own, but whose dispatch id the start does not name, is not selected", () => {
  const base = sel(fixture());
  assert.equal(base.ok, true, "control");
  const stranger = sign(labRec({ dispatch_id: "d-other-55555555", started_at: at(-30 * 60000), completed_at: at(-29 * 60000), panel_runner_started_at: at(-30 * 60000) }));
  const s = sel([...fixture(), stranger]);
  assert.equal(s.ok, true);
  assert.deepEqual(s.window, base.window, "the window is the start record's");
  assert.equal(s.labRecords.length, 1);
  assert.ok(!s.labRecords.includes(stranger));
  assert.equal(s.hunter.verdict, "pass");
});
test("an unrelated signed successful same-run, same-packet dispatch of another role neither moves nor empties the window, nor adds a lab", () => {
  const base = sel(fixture());
  assert.equal(base.ok, true, "control");
  const unrelated = sign(labRec({ role: "redteam", provider: "antigravity", tool_id: "agy", dispatch_id: "d-red-66666666", started_at: at(-10 * 60000), completed_at: at(-9 * 60000) }));
  const unrelatedNoStart = sign(labRec({ role: "redteam", dispatch_id: "d-red-77777777", started_at: undefined }));
  for (const extra of [unrelated, unrelatedNoStart]) {
    const s = sel([...fixture(), extra]);
    assert.equal(s.ok, true);
    assert.deepEqual(s.window, base.window);
    assert.deepEqual(s.labRecords, base.labRecords);
    assert.deepEqual([s.hunter.verdict, s.hunterRecord && s.hunterRecord.dispatch_id], ["pass", HUNT_ID]);
  }
});
test("an unsigned, badly signed, or edited-after-signing start record is refused", () => {
  const signed = sign(startRec());
  const edits = [
    { started_at: at(-1000), completed_at: at(-1000) },
    { panel_lanes: [{ dispatch_id: "d-gpt-99999999", provider: "openai" }] },
    { panel_lanes: [{ dispatch_id: GPT_ID, provider: "antigravity" }] },
    { panel_hunter_dispatch_ids: ["d-hunt-99999999"] },
    { packet_sha256: H("c") },
    { panel_invocation_id: "pi-" + "9".repeat(32) },
    { panel_outcome_dispatch_id: "d-out-99999999" },
  ];
  const variants = [startRec(), { ...startRec(), attest_sig: "not-hex" }, { ...startRec(), attest_sig: "0".repeat(64) }, ...edits.map((e) => ({ ...signed, ...e }))];
  for (const start of variants) {
    const s = sel([start, sign(huntRec()), sign(labRec())]);
    assert.equal(s.ok, false, JSON.stringify(start).slice(0, 120));
    assert.match(s.reason, /not signed/);
  }
});
test("a record signed under another checkout's secret is never selected", () => {
  const foreignStart = sel([sign(startRec(), SECRET_B), sign(huntRec()), sign(labRec())]);
  assert.equal(foreignStart.ok, false);
  assert.match(foreignStart.reason, /not signed by this checkout/);
  const s = sel([sign(startRec()), sign(huntRec(), SECRET_B), sign(labRec(), SECRET_B)]);
  assert.equal(s.ok, true);
  assert.deepEqual(s.missingLaneIds, [GPT_ID], "a foreign-signed lab record is no record");
  assert.deepEqual([s.hunter.verdict, s.hunterRecord], ["error", null], "a foreign-signed hunter record is no record");
});
test("a start-shaped record from a writer that stamps another shape is not a start", () => {
  const wrongShape = sign(startRec({ shape: pv.CROSS_PROVIDER_SHAPE }));
  assert.equal(pv.isPanelStartRecord(wrongShape), false);
  assert.equal(pv.isPanelStartRecord({ role: pv.PANEL_ROLE, shape: pv.PANEL_START_SHAPE }), false, "the shape alone is not a start");
  assert.equal(pv.isPanelStartRecord(startRec()), true);
  const s = sel([wrongShape, sign(huntRec()), sign(labRec())]);
  assert.equal(s.ok, false);
  assert.match(s.reason, /no start record from the runner/);
});
test("a malformed signed start record is refused", () => {
  const bad = [
    { panel_invocation_id: "pi-short" }, { panel_invocation_id: undefined }, { started_at: "2000-01-01" }, { completed_at: at(1) },
    { packet_sha256: "abc" }, { panel_lanes: "d-gpt" }, { panel_lanes: undefined }, { panel_lanes: [{ dispatch_id: GPT_ID }] },
    { panel_lanes: [{ dispatch_id: GPT_ID, provider: "openai" }, { dispatch_id: GPT_ID, provider: "antigravity" }] },
    { panel_hunter_dispatch_ids: undefined }, { panel_hunter_dispatch_ids: [HUNT_ID, HUNT_ID] }, { panel_hunter_dispatch_ids: [GPT_ID] },
    { panel_outcome_dispatch_id: undefined }, { panel_outcome_dispatch_id: HUNT_ID }, { dispatch_id: GPT_ID },
  ];
  for (const over of bad) {
    const s = sel([sign(startRec(over)), sign(huntRec()), sign(labRec())]);
    assert.equal(s.ok, false, JSON.stringify(over));
    assert.deepEqual(s.window, NOWHERE);
  }
  assert.equal(sel([sign(startRec({ panel_hunter_dispatch_ids: [] })), sign(labRec())]).ok, true, "an empty hunter list is well formed");
  const noLab = sel([sign(startRec({ panel_lanes: [] })), sign(huntRec()), sign(labRec())]);
  assert.deepEqual([noLab.ok, noLab.lanes, noLab.labRecords], [true, [], []], "an empty lab lane list is well formed and names no lab record");
  assert.equal(pv.panelStartProblem(startRec({ panel_lanes: [] })), null);
  assert.match(pv.panelStartProblem(startRec({ panel_lanes: [{ dispatch_id: GPT_ID, provider: " openai" }] })), /without a dispatch id and a provider/);
  assert.match(pv.panelStartProblem(null), /no runner start record/);
});
test("a start record whose packet differs from a lab record's leaves that lane uncounted", () => {
  const s = sel([sign(startRec()), sign(huntRec()), sign(labRec({ packet_sha256: H("c") }))]);
  assert.equal(s.ok, true);
  assert.deepEqual(s.labRecords, []);
  assert.deepEqual(s.rejected.map((x) => x.dispatch_id), [GPT_ID]);
  assert.match(s.rejected[0].reason, /another packet/);
  assert.deepEqual(s.lanes, [{ dispatch_id: GPT_ID, provider: "openai", record: null }]);
});
test("a named lab record of another run, another shape, another sprint or with no start time is rejected", () => {
  const cases = [
    [{ panel_run_id: "run-2" }, /another panel run/, {}],
    [{ shape: pv.SUBPROCESS_CLAUDE_SHAPE }, /cross-provider/, {}],
    [{ started_at: "not a time" }, /readable start time/, {}],
    [{ sprint_id: "sprint-b" }, /another sprint/, { sprintId: "sprint-a" }],
  ];
  for (const [over, why, o] of cases) {
    const s = sel([sign(startRec()), sign(huntRec()), sign(labRec(over))], o);
    assert.equal(s.ok, true);
    assert.deepEqual(s.labRecords, [], JSON.stringify(over));
    assert.match(s.rejected[0].reason, why);
  }
});
test("the selection owns the lab-lane rule: a named record of another role, another provider or without a full ISO start time is rejected", () => {
  const cases = [
    [{ role: "backend-reviewer" }, /not a security review/],
    [{ role: undefined }, /not a security review/],
    [{ provider: "antigravity", tool_id: "agy" }, /another provider than the runner start declares/],
    [{ provider: "claude" }, /another provider than the runner start declares/],
    [{ started_at: "2000-01-01T12:00:01Z" }, /readable start time/],
    [{ started_at: "2000-01-01 12:00:01" }, /readable start time/],
    [{ started_at: Date.parse(at(1000)) }, /readable start time/],
  ];
  assert.equal(sel(fixture()).labRecords.length, 1, "control: the named openai security review counts");
  for (const [over, why] of cases) {
    const s = sel([sign(startRec()), sign(huntRec()), sign(labRec(over))]);
    assert.equal(s.ok, true);
    assert.deepEqual([s.labRecords, s.lanes[0].record], [[], null], JSON.stringify(over));
    assert.match(s.rejected[0].reason, why, JSON.stringify(over));
    assert.deepEqual(pv.summarizeSelection(s).lab_dispatch_ids, [], "the summary names no lab record either");
  }
});
test("a hunter record the start record does not name cannot carry the Claude lane", () => {
  const unnamedPass = sign(huntRec({ dispatch_id: "d-hunt-88888888" }));
  const s = sel([sign(startRec()), unnamedPass, sign(labRec())]);
  assert.equal(s.ok, true);
  assert.deepEqual([s.hunter.verdict, s.hunterRecord], ["error", null]);
  const failing = sel([...fixture(), sign(huntRec({ dispatch_id: "d-hunt-88888888", verdict: "fail" }))]);
  assert.equal(failing.hunter.verdict, "fail", "an unnamed signed fail of the run and packet still makes it fail");
});
test("a named hunter record completed after the runner start or more than the window before it cannot carry the lane", () => {
  for (const ms of [1, -HOUR - 1]) {
    const s = sel([sign(startRec()), sign(huntRec({ completed_at: at(ms) })), sign(labRec())]);
    assert.deepEqual([s.hunter.verdict, s.hunterRecord], ["error", null], String(ms));
  }
  for (const ms of [0, -HOUR, -5000]) {
    assert.equal(sel([sign(startRec()), sign(huntRec({ completed_at: at(ms) })), sign(labRec())]).hunter.verdict, "pass", String(ms));
  }
});
test("a lab record started before the start record does not count", () => {
  const s = sel([sign(startRec()), sign(huntRec()), sign(labRec({ started_at: at(-1) }))]);
  assert.equal(s.ok, true);
  assert.deepEqual(s.labRecords, []);
  assert.match(s.rejected[0].reason, /started before the runner start/);
  assert.equal(sel([sign(startRec()), sign(labRec({ started_at: at(0) }))]).labRecords.length, 1, "a lab start equal to the runner start counts");
});
test("a named lane with no record is a missing lane, never a pass", () => {
  const two = startRec({ panel_lanes: [{ dispatch_id: GPT_ID, provider: "openai" }, { dispatch_id: AGY_ID, provider: "antigravity" }] });
  const s = sel([sign(two), sign(huntRec()), sign(labRec())]);
  assert.equal(s.ok, true);
  assert.deepEqual(s.missingLaneIds, [AGY_ID]);
  assert.deepEqual(s.lanes[1], { dispatch_id: AGY_ID, provider: "antigravity", record: null });
  const unsignedOnly = sel([sign(startRec()), sign(huntRec()), labRec()]);
  assert.deepEqual(unsignedOnly.missingLaneIds, [GPT_ID], "an unsigned row with the lane's id is no record");
});
test("a second signed record carrying the start record's own dispatch id refuses the run", () => {
  assert.equal(sel(fixture()).ok, true, "control");
  const s = sel([...fixture(), sign(labRec({ dispatch_id: "d-start-00000000" }))]);
  assert.equal(s.ok, false);
  assert.match(s.reason, /two signed records carry one dispatch id the runner start names/);
  assert.equal(sel([...fixture(), labRec({ dispatch_id: "d-start-00000000" })]).ok, true, "an unsigned row with that id is no record");
});
test("two signed records carrying one named dispatch id refuse the run", () => {
  for (const id of [GPT_ID, HUNT_ID, OUT_ID]) {
    const extra = id === OUT_ID ? [sign(labRec({ dispatch_id: id })), sign(labRec({ dispatch_id: id, verdict: "warn" }))] : [sign(labRec({ dispatch_id: id, verdict: "warn" }))];
    const s = sel([...fixture(), ...extra]);
    assert.equal(s.ok, false, id);
    assert.match(s.reason, /two signed records carry one dispatch id/);
  }
});
test("the selection does not take another invocation's or another packet's start record", () => {
  const other = sel(fixture(), { invocationId: "pi-" + "2".repeat(32) });
  assert.equal(other.ok, false);
  assert.match(other.reason, /another runner invocation/);
  const packet = sel(fixture(), { packetSha: H("c") });
  assert.equal(packet.ok, false);
  assert.match(packet.reason, /another packet/);
});
test("the outcome record is the one signed outcome record the start pre-minted, of this invocation, completed at or after the start", () => {
  const outcome = (over = {}) => sign({
    role: pv.PANEL_OUTCOME_ROLE, shape: pv.PANEL_OUTCOME_SHAPE, dispatch_id: OUT_ID, panel_run_id: "run-1",
    panel_invocation_id: INV, packet_sha256: H("a"), started_at: at(0), completed_at: at(9000), verdict: "pass", ...over,
  });
  const good = outcome();
  assert.equal(sel([...fixture(), good]).outcomeRecord, good);
  for (const over of [{ panel_invocation_id: "pi-" + "2".repeat(32) }, { completed_at: at(-1) }, { shape: pv.PANEL_START_SHAPE }, { role: pv.PANEL_ROLE }, { dispatch_id: "d-out-99999999" }]) {
    assert.equal(sel([...fixture(), outcome(over)]).outcomeRecord, null, JSON.stringify(over));
  }
  const { attest_sig, ...unsigned } = good;
  assert.equal(sel([...fixture(), unsigned]).outcomeRecord, null, "an unsigned outcome record is not selected");
  assert.equal(pv.isPanelOutcomeRecord(good), true);
  assert.equal(pv.isPanelOutcomeRecord({ ...good, shape: pv.CROSS_PROVIDER_SHAPE }), false);
});

test("recognized profiles + a cross-provider lane → cross-provider contract", () => {
  for (const profile of ["panel-3lab", "panel-2family"]) {
    for (const provider of ["openai", "antigravity"]) {
      const c = pv.laneContract(profile, provider);
      assert.deepEqual(c, { shape: pv.CROSS_PROVIDER_SHAPE, role: pv.PANEL_ROLE, isHunter: false }, `${profile}/${provider}`);
    }
  }
});

test("claudeLaneContract resolves both recognized profiles directly", () => {
  assert.equal(pv.claudeLaneContract("panel-3lab").isHunter, true);
  assert.equal(pv.claudeLaneContract("panel-2family").isHunter, true);
});

test("a typo'd profile + claude THROWS (does NOT resolve to the floor)", () => {
  assert.throws(() => pv.laneContract("panel-2famly", "claude"), /unrecognized panel profile|fail closed/i);
  let resolved = null;
  try { resolved = pv.laneContract("panel-2famly", "claude"); } catch { }
  assert.equal(resolved, null, "a typo'd profile must never resolve to a contract");
});

test("a typo'd profile + a cross-provider lane ALSO throws (no partial false-green)", () => {
  assert.throws(() => pv.laneContract("panel-2famly", "openai"), /unrecognized panel profile/i);
  assert.throws(() => pv.laneContract("panel-3lab-typo", "antigravity"), /unrecognized panel profile/i);
});

test("an unknown profile throws", () => {
  assert.throws(() => pv.laneContract("floor", "claude"), /unrecognized panel profile/i);
  assert.throws(() => pv.laneContract("panel-4lab", "claude"), /unrecognized panel profile/i);
});

test("an absent profile (undefined/null/empty) throws", () => {
  for (const bad of [undefined, null, ""]) {
    assert.throws(() => pv.laneContract(bad, "claude"), /unrecognized panel profile/i, `laneContract(${JSON.stringify(bad)})`);
    assert.throws(() => pv.claudeLaneContract(bad), /unrecognized panel profile/i, `claudeLaneContract(${JSON.stringify(bad)})`);
  }
});

test("claudeLaneContract fails closed on a typo (exported entry is guarded too)", () => {
  assert.throws(() => pv.claudeLaneContract("panel-2famly"), /unrecognized panel profile/i);
});

test("the fail-closed error names the offending profile and the recognized set", () => {
  try {
    pv.laneContract("bogus-profile", "claude");
    assert.fail("should have thrown");
  } catch (e) {
    assert.ok(/bogus-profile/.test(e.message), "error names the offending profile");
    assert.ok(/panel-3lab/.test(e.message) && /panel-2family/.test(e.message), "error lists the recognized profiles");
  }
});

test("summarizeSelection names the start record, the invocation, the window and the selected lab and hunter records", () => {
  const records = fixture();
  assert.deepStrictEqual(pv.summarizeSelection(sel(records)), {
    ok: true, reason: "one signed runner start names this panel run's records", panel_invocation_id: INV,
    start_dispatch_id: "d-start-00000000", started_at: at(0), lab_dispatch_ids: [GPT_ID], hunter_dispatch_id: HUNT_ID,
    window: { sinceMs: T0 - HOUR, untilMs: T0 },
    packet_count: 1,
    packets: [{ index: 1, packet_sha256: H("a"), lab_dispatch_ids: [GPT_ID], hunter_dispatch_id: HUNT_ID }],
  });
});
test("a refused selection names nothing it did not select, and carries its reason", () => {
  for (const s of [sel([sign(startRec()), sign(startRec({ dispatch_id: "d-start-99999999" }))]), sel([]), pv.refusedSelection("why"), null, undefined]) {
    const out = pv.summarizeSelection(s);
    assert.deepStrictEqual(
      [out.ok, out.panel_invocation_id, out.start_dispatch_id, out.started_at, out.lab_dispatch_ids, out.hunter_dispatch_id, out.window],
      [false, null, null, null, [], null, { sinceMs: null, untilMs: null }],
    );
    assert.equal(typeof out.reason, "string");
  }
  const r = pv.refusedSelection("the reason", { dispatch_id: "x" });
  assert.deepStrictEqual([r.ok, r.reason, r.start.dispatch_id, r.labRecords, r.hunterRecord, r.window], [false, "the reason", "x", [], null, NOWHERE]);
  assert.deepStrictEqual(r.hunter, { verdict: "error", record: null, reason: "the reason" });
});
const selOf = (n) => ({ ok: true, packets: Array.from({ length: n }, (_, i) => ({ index: i + 1 })), packet_count: n });
const pass = (index) => ({ index, ok: true, reason: null });
test("the combine rule passes a run only when every packet of the selection passes, in order", () => {
  assert.deepStrictEqual(pv.allPacketsPass(selOf(3), [pass(1), pass(2), pass(3)]), { ok: true, reason: "every one of the 3 packet(s) passes", packet_count: 3, failing: [] });
  assert.equal(pv.allPacketsPass(selOf(1), [pass(1)]).ok, true, "a one-packet run");
  assert.equal(pv.allPacketsPass(sel(fixture()), [pass(1)]).ok, true, "a selection of a start written before packets existed has its one packet");
});
test("the combine rule fails a list with a packet missing or out of order", () => {
  assert.equal(pv.allPacketsPass(selOf(3), [pass(1), pass(2), pass(3)]).ok, true, "control");
  const cases = [
    [[pass(1), pass(2)], /^packet 3 of 3: it was not judged$/, [3]],
    [[pass(1), pass(3)], /^packet 2 of 3: its result is not in its place in the list$/, [2, 3]],
    [[pass(2), pass(1), pass(3)], /^packet 1 of 3: its result is not in its place/, [1, 2]],
    [[pass(1), pass(1), pass(3)], /^packet 2 of 3: its result is not in its place/, [2]],
    [[pass(1), { index: 2, ok: false, reason: "a lab lane did not pass" }, pass(3)], /^packet 2 of 3: a lab lane did not pass$/, [2]],
    [[pass(1), { index: 2, ok: "true" }, pass(3)], /^packet 2 of 3: it did not pass$/, [2]],
    [[pass(1), null, pass(3)], /^packet 2 of 3: it was not judged$/, [2]],
    [[pass(1), pass(2), pass(3), pass(4)], /^4 results were given for a run of 3 packets$/, []],
    [[], /^packet 1 of 3: it was not judged$/, [1, 2, 3]],
    ["all", /^packet 1 of 3: it was not judged$/, [1, 2, 3]],
  ];
  for (const [results, why, failing] of cases) {
    const out = pv.allPacketsPass(selOf(3), results);
    assert.equal(out.ok, false, JSON.stringify(results));
    assert.match(out.reason, why);
    assert.deepStrictEqual([out.packet_count, out.failing], [3, failing], JSON.stringify(results));
  }
  assert.equal(pv.allPacketsPass({ ok: true, packets: [{ index: 2 }, { index: 1 }] }, [pass(2), pass(1)]).ok, false);
  for (const s of [pv.refusedSelection("why"), { ok: true, packets: [] }, { ok: false, packets: [{ index: 1 }] }, null, undefined, "x"]) {
    const out = pv.allPacketsPass(s, [pass(1)]);
    assert.deepStrictEqual([out.ok, out.packet_count], [false, 0], JSON.stringify(s));
    assert.match(out.reason, /^no packet of this run was selected/);
  }
  assert.match(pv.allPacketsPass(pv.refusedSelection("the start is unsigned"), []).reason, /: the start is unsigned$/);
});
test("a refused selection has no packet; every selection names its packets and their count", () => {
  assert.deepStrictEqual([pv.refusedSelection("why").packets, pv.refusedSelection("why").packet_count], [[], 0]);
  const s = sel(fixture());
  assert.deepStrictEqual([s.packet_count, s.packets.length, s.packets[0].index, s.packets[0].packet_sha256], [1, 1, 1, H("a")]);
  assert.equal(pv.summarizeSelection(pv.refusedSelection("why")).packet_count, 0);
  assert.deepStrictEqual(pv.summarizeSelection(pv.refusedSelection("why")).packets, []);
  assert.equal(pv.MAX_PANEL_PACKETS, 8);
});
test("the old pooled window helper is gone: no reader can compute a hunter window from lab start times", () => {
  assert.equal("hunterWindowFor" in pv, false);
});

if (failures.length) {
  process.stderr.write(`FAIL [provenance-verifier.test] ${failures.length} failure(s):\n${failures.map((f) => `  - ${f}`).join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`OK   [provenance-verifier.test] ${passed} passed (unrecognized/absent profile fails closed; recognized floor+binding still resolve)\n`);
