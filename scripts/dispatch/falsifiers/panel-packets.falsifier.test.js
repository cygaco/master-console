"use strict";
// FALSIFIER: panel-packets — a security review too large for one lab runs as several packets, and only the runner's
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const os = require("os");
const path = require("path");
require("../../hooks/lib/mc-env").setEnv("ATTEST_SECRET_FILE", path.join(os.tmpdir(), `panel-packets-falsifier-${process.pid}-${Date.now()}`));
const { signRecord, verifyRecord, canonicalIdentityString, SIGNED_FIELDS } = require("../attest-signing");
const pv = require("../provenance-verifier");
const rp = require("../review-packets");
const dr = require("../../dispatch-review");
const ca = require("../../checks/cert-attest");
const sc = require("../security-choice");
const panelLanes = require("../panel-lanes");

const sha = (x) => crypto.createHash("sha256").update(x).digest("hex");
const RUN = "panel-packets-run-1";
const SPRINT = "sprint-p";
const CODE = "abc1234";
const T0 = Date.parse("2000-01-01T12:00:00.000Z");
const at = (ms) => new Date(T0 + ms).toISOString();
const INV = "pi-" + "e".repeat(32);
const DIGEST_ONE = sha("packet one");
const DIGEST_TWO = sha("packet two");
const LIST = rp.packetsDigest([DIGEST_ONE, DIGEST_TWO]);
const CHANGE = sha("the whole change");
const ID = {
  start: "d-start-pppppppp", out: "d-out-pppppppp",
  gpt1: "d-gpt-11111111", agy1: "d-agy-11111111", hunt1: "d-hunt-11111111",
  gpt2: "d-gpt-22222222", agy2: "d-agy-22222222", hunt2: "d-hunt-22222222",
};
const sign = (r) => { const o = { ...r }; delete o.attest_sig; o.attest_sig = signRecord(o); return o; };

const MARK = (index, count = 2) => ({ index, count });
const markFor = (packetSha) => (packetSha === DIGEST_ONE ? MARK(1) : packetSha === DIGEST_TWO ? MARK(2) : undefined);
const lab = (packetSha, id, provider = "openai", over = {}) => sign(Object.fromEntries(Object.entries({
  dispatch_id: id, role: "security-reviewer", provider, tool_id: provider === "openai" ? "codex" : "agy", shape: "subprocess-cross-provider",
  ok: true, fallback: false, verdict: "pass", output_digest: "sha256:out", cmdline_checksum: "sha256:cmd", packet_sha256: packetSha,
  panel_run_id: RUN, sprint_id: SPRINT, code_sha: CODE, started_at: at(1000), completed_at: at(9000), panel_packet: markFor(packetSha), ...over,
}).filter(([, v]) => v !== undefined)));
const bareLab = (packetSha, id, provider = "openai", over = {}) => lab(packetSha, id, provider, { panel_packet: undefined, ...over });
const hunter = (packetSha, id, over = {}) => {
  const ev = sha(`returned bytes of ${id}`);
  return sign({
    dispatch_id: id, role: pv.HUNTER_ROLE, provider: "claude", shape: pv.IN_PROCESS_SHAPE, ok: true, fallback: false, verdict: "pass",
    evidence_sha: ev, packet_sha256: packetSha, output_digest: pv.hunterBindingDigest(packetSha, ev), cmdline_checksum: "sha256:hunt",
    panel_run_id: RUN, sprint_id: SPRINT, code_sha: CODE, completed_at: at(-60000), ...over,
  });
};
const entry = (index, packetSha, gpt, agy, hunt) => ({
  index, packet_sha256: packetSha,
  lanes: [{ dispatch_id: agy, provider: "antigravity" }, { dispatch_id: gpt, provider: "openai" }],
  hunter_dispatch_ids: [hunt],
});
const PACKETS = () => [entry(1, DIGEST_ONE, ID.gpt1, ID.agy1, ID.hunt1), entry(2, DIGEST_TWO, ID.gpt2, ID.agy2, ID.hunt2)];
const startFields = (over = {}) => ({
  role: pv.PANEL_START_ROLE, shape: pv.PANEL_START_SHAPE, dispatch_id: ID.start, panel_run_id: RUN, sprint_id: SPRINT, code_sha: CODE,
  started_at: at(0), completed_at: at(0), packet_sha256: LIST, panel_invocation_id: INV, panel_outcome_dispatch_id: ID.out,
  panel_packets: PACKETS(), panel_change_sha256: CHANGE, ...over,
});
const start = (over = {}) => sign(startFields(over));
const ONE_RECORDS = (count = 2) => [hunter(DIGEST_ONE, ID.hunt1), lab(DIGEST_ONE, ID.agy1, "antigravity", { panel_packet: MARK(1, count) }), lab(DIGEST_ONE, ID.gpt1, "openai", { panel_packet: MARK(1, count) })];
const ONE_PACKET_RECORDS = () => [hunter(DIGEST_ONE, ID.hunt1), bareLab(DIGEST_ONE, ID.agy1, "antigravity"), bareLab(DIGEST_ONE, ID.gpt1)];
const TWO_RECORDS = (count = 2) => [hunter(DIGEST_TWO, ID.hunt2), lab(DIGEST_TWO, ID.agy2, "antigravity", { panel_packet: MARK(2, count) }), lab(DIGEST_TWO, ID.gpt2, "openai", { panel_packet: MARK(2, count) })];
const CLEAN = () => [start(), ...ONE_RECORDS(), ...TWO_RECORDS()];

const select = (ledger, o = {}) => pv.selectPanelInvocation(ledger, { panelRunId: RUN, verify: verifyRecord, sprintId: SPRINT, ...o });
const judgePacket = (p) => {
  if (p.missingLaneIds.length) return { index: p.index, ok: false, reason: `no record of lane ${p.missingLaneIds.join(", ")}` };
  if (p.rejected.length) return { index: p.index, ok: false, reason: p.rejected.map((x) => x.reason).join("; ") };
  if (!p.lanes.length || !p.labRecords.every((r) => r.ok === true && r.verdict === "pass")) return { index: p.index, ok: false, reason: "a lab lane did not pass" };
  if (p.hunter.verdict !== "pass" && p.hunter.verdict !== "warn") return { index: p.index, ok: false, reason: p.hunter.reason };
  return { index: p.index, ok: true, reason: null };
};
const runResult = (ledger) => {
  const s = select(ledger);
  return { s, all: pv.allPacketsPass(s, s.packets.map(judgePacket)) };
};
function assertControl(ledger = CLEAN()) {
  const { s, all } = runResult(ledger);
  assert.equal(s.ok, true, `control: the run is selected: ${s.reason}`);
  assert.equal(s.packet_count, 2, "control: the start record names two packets");
  assert.deepStrictEqual([all.ok, all.packet_count, all.failing], [true, 2, []], `control: every packet passes: ${all.reason}`);
  return s;
}

const gateLanes = (gptId, agyId) => [
  { pass: "primary", provider: "antigravity", model: null, ok: true, verdict: "pass", laneId: "agy", observedProvider: "antigravity", fallback: false, hasEvidence: true, lane_out: null, dispatch_id: agyId },
  { pass: "second_pass", provider: "openai", model: null, ok: true, verdict: "pass", laneId: "gpt", observedProvider: "openai", fallback: false, hasEvidence: true, lane_out: null, dispatch_id: gptId },
  dr.notRunGateLane({ key: "third_pass", provider: "claude", model: null }),
];
const RELEASE_LANES = [{ laneId: "gpt", provider: "openai", tool_id: "codex" }, { laneId: "claude", provider: "claude", tool_id: "claude" }];
const gate = (ledger, packetSha, ctx = {}) =>
  dr.applyPanelGate(panelLanes, gateLanes(ID.gpt1, ID.agy1), { readLedger: () => ledger, panelRunId: RUN, invocationId: INV, packetSha, sprintId: SPRINT, ...ctx });
const release = (ledger) =>
  ca.attestPanelRun({ runId: RUN, sprintId: SPRINT, codeSha: CODE, profile: { name: "panel-2family" }, lanes: RELEASE_LANES, records: ledger });
const fallbackEvidence = (ledger, packetSha) =>
  dr.claudeHunterEvidence({ readLedger: () => ledger, panelRunId: RUN, invocationId: INV, packetSha, sprintId: SPRINT });
const oneStart = (over = {}) => sign({
  role: pv.PANEL_START_ROLE, shape: pv.PANEL_START_SHAPE, dispatch_id: ID.start, panel_run_id: RUN, sprint_id: SPRINT, code_sha: CODE,
  started_at: at(0), completed_at: at(0), packet_sha256: DIGEST_ONE, panel_invocation_id: INV,
  panel_lanes: [{ dispatch_id: ID.agy1, provider: "antigravity" }, { dispatch_id: ID.gpt1, provider: "openai" }],
  panel_hunter_dispatch_ids: [ID.hunt1], panel_outcome_dispatch_id: ID.out, ...over,
});

test("a lab record claiming to be packet one of one cannot make a run of two packets pass", () => {
  assertControl();
  const withoutTwoLabs = [start(), ...ONE_RECORDS(), hunter(DIGEST_TWO, ID.hunt2)];
  const claims = [
    lab(LIST, ID.gpt2, "openai", { panel_packet_count: 1, panel_packet_index: 1 }),
    lab(DIGEST_ONE, ID.gpt2),
    lab(LIST, "d-gpt-99999999", "openai", { panel_packets: [{ index: 1, packet_sha256: LIST }], panel_packet_count: 1 }),
  ];
  for (const claim of claims) {
    const ledger = [...withoutTwoLabs, lab(DIGEST_TWO, ID.agy2, "antigravity"), claim];
    const { s, all } = runResult(ledger);
    assert.equal(s.packet_count, 2, "MUST-BLOCK: the packet count comes from the start record alone");
    assert.equal(all.ok, false, `MUST-BLOCK: ${JSON.stringify(claim).slice(0, 80)}`);
    assert.match(all.reason, /^packet 2 of 2: /);
    assert.equal(s.packets[1].labRecords.some((r) => r.dispatch_id === claim.dispatch_id), false, "the claim fills no lane of packet two");
  }
  const s = select([...withoutTwoLabs, claims[0]]);
  const one = pv.allPacketsPass(s, [judgePacket(s.packets[0])]);
  assert.equal(one.ok, false, "MUST-BLOCK: one result for a run of two packets");
  assert.match(one.reason, /^packet 2 of 2: it was not judged/);
  const second = sign({ ...startFields(), dispatch_id: "d-start-qqqqqqqq", panel_invocation_id: "pi-" + "f".repeat(32) });
  assert.match(select([...CLEAN(), second]).reason, /more than one runner start names this panel run id/);
});

test("a run missing packet i's records fails, and the reason names packet i", () => {
  assertControl();
  const noTwoLabs = runResult([start(), ...ONE_RECORDS(), hunter(DIGEST_TWO, ID.hunt2)]).all;
  assert.deepStrictEqual([noTwoLabs.ok, noTwoLabs.failing], [false, [2]]);
  assert.match(noTwoLabs.reason, /^packet 2 of 2: no record of lane /);
  const noOneHunter = runResult([start(), lab(DIGEST_ONE, ID.agy1, "antigravity"), lab(DIGEST_ONE, ID.gpt1), ...TWO_RECORDS()]).all;
  assert.deepStrictEqual([noOneHunter.ok, noOneHunter.failing], [false, [1]]);
  assert.match(noOneHunter.reason, /^packet 1 of 2: no live signed hunter pass or warn/);
  const oneLabOfOne = runResult([start(), hunter(DIGEST_ONE, ID.hunt1), lab(DIGEST_ONE, ID.gpt1), ...TWO_RECORDS()]).all;
  assert.match(oneLabOfOne.reason, new RegExp(`^packet 1 of 2: no record of lane ${ID.agy1}$`));
});

test("two signed records carrying one dispatch id the start names for a packet refuse the run", () => {
  assertControl();
  for (const extra of [lab(DIGEST_TWO, ID.gpt2, "openai", { verdict: "warn" }), hunter(DIGEST_TWO, ID.hunt2, { completed_at: at(-30000) }), lab(DIGEST_ONE, ID.agy1, "antigravity", { completed_at: at(9500) })]) {
    const s = select([...CLEAN(), extra]);
    assert.equal(s.ok, false, `MUST-BLOCK: ${extra.dispatch_id}`);
    assert.match(s.reason, /two signed records carry one dispatch id the runner start names/);
    assert.equal(pv.allPacketsPass(s, []).ok, false);
  }
});

test("a lab or hunter record of packet one named under packet two does not count for packet two", () => {
  assertControl();
  const s = select([start(), ...ONE_RECORDS(), hunter(DIGEST_ONE, ID.hunt2), lab(DIGEST_ONE, ID.agy2, "antigravity"), lab(DIGEST_ONE, ID.gpt2)]);
  assert.equal(s.ok, true);
  assert.deepStrictEqual(s.packets[1].labRecords, []);
  assert.deepStrictEqual(s.packets[1].rejected.map((x) => x.reason), Array(2).fill("the lab record reviewed another packet than the runner start names"));
  assert.deepStrictEqual([s.packets[1].hunter.verdict, s.packets[1].hunterRecord], ["error", null], "packet one's hunter is not packet two's");
  assert.equal(s.packets[0].labRecords.length, 2, "packet one still has its own records");
});

test("two packets with one digest are refused at the start check", () => {
  assertControl();
  const same = [entry(1, DIGEST_ONE, ID.gpt1, ID.agy1, ID.hunt1), entry(2, DIGEST_ONE, ID.gpt2, ID.agy2, ID.hunt2)];
  const fields = startFields({ panel_packets: same, packet_sha256: rp.packetsDigest([DIGEST_ONE, DIGEST_ONE]) });
  assert.equal(pv.panelStartProblem(fields), "the runner start record names one packet digest for two packets");
  const s = select([sign(fields), ...ONE_RECORDS(), hunter(DIGEST_ONE, ID.hunt2), lab(DIGEST_ONE, ID.agy2, "antigravity"), lab(DIGEST_ONE, ID.gpt2)]);
  assert.equal(s.ok, false, "MUST-BLOCK: one digest for two packets");
  assert.match(s.reason, /one packet digest for two packets/);
});

test("a start whose packets are reordered, removed, added or duplicated after signing no longer verifies; re-signed, the start check refuses it", () => {
  assertControl();
  const signed = start();
  const [e1, e2] = PACKETS();
  const e3 = entry(3, sha("packet three"), "d-gpt-33333333", "d-agy-33333333", "d-hunt-33333333");
  const edits = {
    reordered: { panel_packets: [{ ...e2, index: 1 }, { ...e1, index: 2 }] },
    removed: { panel_packets: [e1] },
    added: { panel_packets: [e1, e2, e3] },
    duplicated: { panel_packets: [e1, e2, { ...e2, index: 3 }] },
    "hunter id swapped": { panel_packets: [e1, { ...e2, hunter_dispatch_ids: ["d-hunt-99999999"] }] },
    "change digest swapped": { panel_change_sha256: sha("another change") },
  };
  for (const [what, edit] of Object.entries(edits)) {
    const s = select([{ ...signed, ...edit }, ...ONE_RECORDS(), ...TWO_RECORDS()]);
    assert.equal(s.ok, false, `MUST-BLOCK (${what})`);
    assert.match(s.reason, /not signed by this checkout/, what);
  }
  const resigned = {
    "reordered, indexes kept": [[e2, e1], rp.packetsDigest([DIGEST_TWO, DIGEST_ONE]), /packet 1 of 2 says it is packet 2/],
    removed: [[e1], rp.packetsDigest([DIGEST_ONE]), /names 1 packet\(s\)/],
    added: [[e1, e2, e3], LIST, /not the digest of its list of packets/],
    "added, digest recomputed": [[e1, e2, e3], rp.packetsDigest([DIGEST_ONE, DIGEST_TWO, e3.packet_sha256]), null],
    duplicated: [[e1, e2, { ...e2, index: 3 }], rp.packetsDigest([DIGEST_ONE, DIGEST_TWO, DIGEST_TWO]), /one packet digest for two packets/],
  };
  for (const [what, [packets, digest, why]] of Object.entries(resigned)) {
    const problem = pv.panelStartProblem(startFields({ panel_packets: packets, packet_sha256: digest }));
    if (why) {
      assert.match(String(problem), why, what);
      continue;
    }
    assert.equal(problem, null, what);
    const { s, all } = runResult([start({ panel_packets: packets, packet_sha256: digest }), ...ONE_RECORDS(3), ...TWO_RECORDS(3)]);
    assert.equal(s.packet_count, 3);
    assert.equal(all.ok, false, `MUST-BLOCK (${what})`);
    assert.match(all.reason, /^packet 3 of 3: /);
    const of2 = runResult([start({ panel_packets: packets, packet_sha256: digest }), ...ONE_RECORDS(), ...TWO_RECORDS()]);
    assert.match(of2.all.reason, /^packet 1 of 3: the lab record does not say it is packet 1 of 3/);
  }
  const renumbered = select([start({ panel_packets: [{ ...e2, index: 1 }, { ...e1, index: 2 }], packet_sha256: rp.packetsDigest([DIGEST_TWO, DIGEST_ONE]) }), ...ONE_RECORDS(), ...TWO_RECORDS()]);
  assert.equal(renumbered.ok, true, renumbered.reason);
  for (const p of renumbered.packets) {
    assert.deepStrictEqual([p.labRecords.length, p.rejected.map((x) => x.reason)], [0, Array(2).fill(`the lab record does not say it is packet ${p.index} of 2, as the runner start names it`)], `packet ${p.index}`);
    assert.equal(p.hunterRecord.packet_sha256, p.packet_sha256);
  }
  assert.equal(pv.allPacketsPass(renumbered, renumbered.packets.map(judgePacket)).ok, false, "MUST-BLOCK: renumbered packets");
  const renumberedRecords = [hunter(DIGEST_TWO, ID.hunt2), lab(DIGEST_TWO, ID.agy2, "antigravity", { panel_packet: MARK(1) }), lab(DIGEST_TWO, ID.gpt2, "openai", { panel_packet: MARK(1) }),
    hunter(DIGEST_ONE, ID.hunt1), lab(DIGEST_ONE, ID.agy1, "antigravity", { panel_packet: MARK(2) }), lab(DIGEST_ONE, ID.gpt1, "openai", { panel_packet: MARK(2) })];
  const re = select([start({ panel_packets: [{ ...e2, index: 1 }, { ...e1, index: 2 }], packet_sha256: rp.packetsDigest([DIGEST_TWO, DIGEST_ONE]) }), ...renumberedRecords]);
  assert.equal(pv.allPacketsPass(re, re.packets.map(judgePacket)).ok, true, "records marked with their new places count");
  const swapped = [{ ...e1, packet_sha256: DIGEST_TWO }, { ...e2, packet_sha256: DIGEST_ONE }];
  const sw = runResult([start({ panel_packets: swapped, packet_sha256: rp.packetsDigest([DIGEST_TWO, DIGEST_ONE]) }), ...ONE_RECORDS(), ...TWO_RECORDS()]);
  assert.equal(sw.s.ok, true, sw.s.reason);
  assert.deepStrictEqual(sw.s.packets.map((p) => [p.labRecords.length, p.rejected.length, p.hunter.verdict]), [[0, 2, "error"], [0, 2, "error"]]);
  assert.equal(sw.all.ok, false, "MUST-BLOCK: digests moved between packets");
});

test("a signed start whose list digest does not match its packets is refused", () => {
  assertControl();
  for (const digest of [sha("not the list"), rp.packetsDigest([DIGEST_TWO, DIGEST_ONE]), rp.packetsDigest([DIGEST_ONE, DIGEST_TWO, DIGEST_TWO]), DIGEST_ONE]) {
    const s = select([start({ packet_sha256: digest }), ...ONE_RECORDS(), ...TWO_RECORDS()]);
    assert.equal(s.ok, false, `MUST-BLOCK: ${digest}`);
    assert.match(s.reason, /not the digest of its list of packets|names its list digest as one of its packets/);
  }
});

test("a one-packet start is byte for byte today's record, and a start written before packets existed reads as one packet", () => {
  const written = [];
  const ledger = [];
  const res = dr.recordPanelStart(
    { panelRunId: "run-g", packetSha: "a".repeat(64), invocationId: "pi-" + "c".repeat(32), lanes: [{ dispatch_id: "d-gpt-g", provider: "openai" }, { dispatch_id: "d-agy-g", provider: "antigravity" }], outcomeDispatchId: "d-out-g" },
    {
      readLedger: () => ledger.slice(), recordCompletion: (r) => { written.push(JSON.stringify(r)); ledger.push(sign(r)); },
      makeDispatchId: () => "d-start-g", runContext: () => ({ run_id: "r-g", phase_id: null, plan_item_id: null, sprint_id: "s-g" }),
      now: () => T0, verify: verifyRecord,
    },
  );
  assert.equal(res.ok, true, res.detail);
  assert.equal(
    written[0],
    '{"run_id":"r-g","phase_id":null,"plan_item_id":null,"sprint_id":"s-g","panel_run_id":"run-g","dispatch_id":"d-start-g",' +
      '"started_at":"2000-01-01T12:00:00.000Z","completed_at":"2000-01-01T12:00:00.000Z","packet_sha256":"' + "a".repeat(64) + '",' +
      '"panel_invocation_id":"pi-' + "c".repeat(32) + '","panel_lanes":[{"dispatch_id":"d-gpt-g","provider":"openai"},' +
      '{"dispatch_id":"d-agy-g","provider":"antigravity"}],"panel_hunter_dispatch_ids":[],"panel_outcome_dispatch_id":"d-out-g",' +
      '"role":"security-panel-start","shape":"panel-runner-start"}',
  );
  const TODAY = [
    "role", "shape", "provider", "tool_id", "panel_run_id", "code_sha", "output_digest", "evidence_sha", "cmdline_checksum",
    "completed_at", "verdict", "ok", "fallback", "sprint_id", "started_at", "auth_fallback", "workorder_digest", "dispatch_id",
    "gauntlet_run_id", "packet_sha256", "panel_invocation_id", "panel_lanes", "panel_hunter_dispatch_ids",
    "panel_outcome_dispatch_id", "hunter_dispatch_id", "signin_snapshot",
  ];
  assert.deepStrictEqual(SIGNED_FIELDS.slice(0, TODAY.length), TODAY);
  for (const r of [JSON.parse(written[0]), oneStart()]) {
    assert.equal(canonicalIdentityString(r), canonicalIdentityString(r, TODAY));
  }
  assert.equal(
    canonicalIdentityString(JSON.parse(written[0])),
    [
      'role="security-panel-start"', 'shape="panel-runner-start"', "provider=", "tool_id=", 'panel_run_id="run-g"', "code_sha=",
      "output_digest=", "evidence_sha=", "cmdline_checksum=", 'completed_at="2000-01-01T12:00:00.000Z"', "verdict=", "ok=", "fallback=",
      'sprint_id="s-g"', 'started_at="2000-01-01T12:00:00.000Z"', "auth_fallback=", "workorder_digest=", 'dispatch_id="d-start-g"',
      "gauntlet_run_id=", `packet_sha256="${"a".repeat(64)}"`, `panel_invocation_id="pi-${"c".repeat(32)}"`,
      'panel_lanes=[{"dispatch_id":"d-gpt-g","provider":"openai"},{"dispatch_id":"d-agy-g","provider":"antigravity"}]',
      "panel_hunter_dispatch_ids=[]", 'panel_outcome_dispatch_id="d-out-g"',
    ].join("\x1f"),
  );
  const ledger1 = [oneStart(), ...ONE_PACKET_RECORDS()];
  const s = select(ledger1);
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.packet_count, 1);
  assert.equal(s.packets[0].index, 1);
  assert.equal(s.packets[0].packet_sha256, DIGEST_ONE);
  assert.equal(s.packets[0].lanes, s.lanes);
  assert.equal(s.packets[0].labRecords, s.labRecords);
  assert.equal(s.packets[0].hunter, s.hunter);
  assert.equal(s.hunterRecord.dispatch_id, ID.hunt1);
  assert.deepStrictEqual(s.labRecords.map((r) => r.dispatch_id), [ID.agy1, ID.gpt1]);
  const sum = pv.summarizeSelection(s);
  assert.deepStrictEqual(sum.packets, [{ index: 1, packet_sha256: DIGEST_ONE, lab_dispatch_ids: sum.lab_dispatch_ids, hunter_dispatch_id: sum.hunter_dispatch_id }]);
  assert.equal(pv.allPacketsPass(s, s.packets.map(judgePacket)).ok, true);
});

test("a reader of only the one-packet fields cannot pass a run of two packets", () => {
  const one = [oneStart(), ...ONE_PACKET_RECORDS()];
  const g1 = gate(one, DIGEST_ONE);
  const r1 = release(one);
  assert.deepStrictEqual([g1.floor_pass, r1.ok], [true, true], `control: ${g1.floor.reason} / ${r1.reason}`);
  assert.equal(fallbackEvidence(one, DIGEST_ONE).verdict, "pass");
  const s = assertControl();
  assert.deepStrictEqual([s.lanes, s.labRecords, s.missingLaneIds, s.rejected, s.hunterRecord], [[], [], [], [], null]);
  assert.equal(s.hunter.verdict, "error");
  assert.match(s.hunter.reason, /a run of 2 packets is judged packet by packet/);
  const sum = pv.summarizeSelection(s);
  assert.deepStrictEqual([sum.lab_dispatch_ids, sum.hunter_dispatch_id, sum.packet_count], [[], null, 2]);
  assert.deepStrictEqual(sum.packets.map((p) => p.hunter_dispatch_id), [ID.hunt1, ID.hunt2]);
  const ledger = CLEAN();
  const g = gate(ledger, LIST);
  assert.equal(g.floor_pass, false, "MUST-BLOCK: the live gate");
  assert.equal(gate(ledger, LIST, { tier: "primary" }).floor_pass, false, "MUST-BLOCK: the one-pass tier");
  const sel2 = select(ledger);
  for (const lane of RELEASE_LANES) {
    const a = ca.attestLane(lane, ledger, { runId: RUN, sprintId: SPRINT, codeSha: CODE, selection: sel2 });
    assert.equal(a.attested, false, `MUST-BLOCK: the release attestation's ${lane.laneId} lane read on the top level`);
    assert.match(a.reason, /attested packet by packet, and no packet of it was named/);
  }
  assert.equal(fallbackEvidence(ledger, LIST).verdict, "error", "MUST-BLOCK: the Claude-only fallback finds no hunter");
  const judged = sc.judgeClaudeOnly(s, { optIn: true, signedIn: { claude: true, openai: false, antigravity: false } });
  assert.equal(judged.accept, false, "MUST-BLOCK: the Claude-only rule");
});

test("one lab or hunter id named under two packets refuses the run", () => {
  assertControl();
  const twiceLab = [entry(1, DIGEST_ONE, ID.gpt1, ID.agy1, ID.hunt1), entry(2, DIGEST_TWO, ID.gpt1, ID.agy2, ID.hunt2)];
  const twiceHunter = [entry(1, DIGEST_ONE, ID.gpt1, ID.agy1, ID.hunt1), entry(2, DIGEST_TWO, ID.gpt2, ID.agy2, ID.hunt1)];
  const laneIsHunter = [entry(1, DIGEST_ONE, ID.gpt1, ID.agy1, ID.hunt1), entry(2, DIGEST_TWO, ID.gpt2, ID.agy2, ID.gpt1)];
  const outcomeIsLane = startFields({ panel_outcome_dispatch_id: ID.gpt2 });
  for (const fields of [startFields({ panel_packets: twiceLab }), startFields({ panel_packets: twiceHunter }), startFields({ panel_packets: laneIsHunter }), outcomeIsLane]) {
    assert.equal(pv.panelStartProblem(fields), "the runner start record names one dispatch id twice");
    const s = select([sign(fields), ...ONE_RECORDS(), ...TWO_RECORDS()]);
    assert.equal(s.ok, false, "MUST-BLOCK");
    assert.match(s.reason, /names one dispatch id twice/);
  }
});

test("constructed start records of several packets are refused", () => {
  assertControl();
  const [e1, e2] = PACKETS();
  const cases = [
    [{ panel_packets: [e1], packet_sha256: rp.packetsDigest([DIGEST_ONE]) }, /names 1 packet\(s\); a run of several packets names 2 to 8/],
    [{ panel_lanes: e1.lanes }, /both for the whole run and per packet/],
    [{ panel_hunter_dispatch_ids: [] }, /both for the whole run and per packet/],
    [{ panel_change_sha256: undefined }, /names no digest of the change/],
    [{ panel_change_sha256: "abc" }, /names no digest of the change/],
    [{ panel_packets: "two" }, /no readable list of packets/],
    [{ panel_packets: [e1, { ...e2, lanes: [e2.lanes[1]] }] }, /packet 2 of 2 is not reviewed by the labs of packet 1/],
    [{ panel_packets: [e1, { ...e2, extra: 1 }] }, /packet 2 of 2 is not exactly/],
    [{ panel_packets: [e1, { lanes: e2.lanes, index: 2, packet_sha256: DIGEST_TWO, hunter_dispatch_ids: [ID.hunt2] }] }, /packet 2 of 2 is not exactly/],
    [{ panel_packets: [e1, { ...e2, index: "2" }] }, /packet 2 of 2 says it is packet "2"/],
    [{ panel_packets: [e1, { ...e2, packet_sha256: "not-a-digest" }] }, /packet 2 of 2 names no packet digest/],
    [{ panel_packets: [e1, { ...e2, lanes: [e2.lanes[0], { ...e2.lanes[1], model: "x" }] }] }, /not exactly a dispatch id and a provider/],
    [{ panel_packets: [e1, { ...e2, hunter_dispatch_ids: "d-hunt" }] }, /packet 2 of 2 has no readable list of hunter records/],
    [{ panel_packets: [e1, { ...e2, packet_sha256: LIST }] }, /names its list digest as one of its packets/],
    [{ panel_outcome_dispatch_id: undefined }, /names no outcome record id/],
  ];
  const nine = Array.from({ length: 9 }, (_, i) => entry(i + 1, sha(`p${i}`), `d-gpt-9${i}`, `d-agy-9${i}`, `d-hunt-9${i}`));
  cases.push([{ panel_packets: nine, packet_sha256: rp.packetsDigest(nine.map((e) => e.packet_sha256)) }, /names 9 packet\(s\); a run of several packets names 2 to 8/]);
  for (const [over, why] of cases) {
    const problem = pv.panelStartProblem(startFields(over));
    assert.match(String(problem), why, JSON.stringify(over).slice(0, 100));
    assert.equal(select([start(over), ...ONE_RECORDS(), ...TWO_RECORDS()]).ok, false, JSON.stringify(over).slice(0, 100));
  }
  const { panel_packets, panel_change_sha256, ...asOld } = startFields();
  assert.match(String(pv.panelStartProblem(asOld)), /no readable list of lab lanes/);
  const eight = nine.slice(0, 8);
  assert.equal(pv.panelStartProblem(startFields({ panel_packets: eight, packet_sha256: rp.packetsDigest(eight.map((e) => e.packet_sha256)) })), null, "eight packets are well formed");
  const noLabs = [{ ...e1, lanes: [] }, { ...e2, lanes: [] }];
  assert.equal(pv.panelStartProblem(startFields({ panel_packets: noLabs })), null, "packets that name no lab lane, all alike, are well formed");
});

const gv = require("../gauntlet-verify");
const gauntlet = (ledger) => gv.verifyGauntlet({ roles: ["security-reviewer"], records: ledger, requireSignature: true, requireMultiLabRoles: ["security-reviewer"] });
const securityRow = (ledger) => gauntlet(ledger).roles.find((r) => r.role === "security-reviewer");
function assertGauntletControl() {
  const row = securityRow(CLEAN());
  assert.deepStrictEqual([row.status, row.satisfied, row.diversity], ["ran", true, "multi-lab"], `control: the whole two-packet run counts: ${row.reason}`);
  const one = securityRow([oneStart(), ...ONE_PACKET_RECORDS()]);
  assert.deepStrictEqual([one.status, one.satisfied], ["ran", true], "control: a one-packet run counts as before");
}

test("the gauntlet check: a lab record claiming to be packet one of one of a two-packet run does not satisfy it", () => {
  assertGauntletControl();
  const withoutTwoGpt = [start(), ...ONE_RECORDS(), hunter(DIGEST_TWO, ID.hunt2), lab(DIGEST_TWO, ID.agy2, "antigravity")];
  for (const claim of [
    lab(LIST, ID.gpt2, "openai", { panel_packet_count: 1, panel_packet_index: 1 }),
    lab(LIST, "d-gpt-99999999", "openai", { panel_packets: [{ index: 1, packet_sha256: LIST }], panel_packet_count: 1 }),
  ]) {
    const row = securityRow([...withoutTwoGpt, claim]);
    assert.equal(row.satisfied, false, `MUST-BLOCK: ${JSON.stringify(claim).slice(0, 80)}`);
    assert.notEqual(row.status, "ran");
    assert.match(String(row.reason), /packet 2 of 2: |does not name it/);
  }
  const alone = securityRow([start(), lab(LIST, ID.gpt2, "openai", { panel_packet_count: 1 })]);
  assert.equal(alone.satisfied, false, "MUST-BLOCK: a record of a run of several packets read alone");
});

test("the gauntlet check: a run with packet i's record missing does not satisfy it, and the reason names packet i", () => {
  assertGauntletControl();
  const noTwoGpt = CLEAN().filter((r) => r.dispatch_id !== ID.gpt2);
  const row = securityRow(noTwoGpt);
  assert.equal(row.satisfied, false, "MUST-BLOCK");
  assert.equal(row.status, "not-passed");
  assert.match(row.reason, /packet 2 of 2: no record of its lab lane d-gpt-22222222/);
  const noOneHunter = securityRow(CLEAN().filter((r) => r.dispatch_id !== ID.hunt1));
  assert.equal(noOneHunter.satisfied, false, "MUST-BLOCK: packet one has no Claude review");
  assert.match(noOneHunter.reason, /packet 1 of 2: /);
  const failTwo = securityRow([...CLEAN().filter((r) => r.dispatch_id !== ID.agy2), lab(DIGEST_TWO, ID.agy2, "antigravity", { verdict: "fail" })]);
  assert.equal(failTwo.satisfied, false, "MUST-BLOCK: a lab fail in packet two");
});

test("the gauntlet check: two records with one dispatch id in a run of several packets are refused", () => {
  assertGauntletControl();
  for (const extra of [lab(DIGEST_TWO, ID.gpt2, "openai", { completed_at: at(9500) }), lab(DIGEST_ONE, ID.agy1, "antigravity", { verdict: "warn" })]) {
    const row = securityRow([...CLEAN(), extra]);
    assert.equal(row.satisfied, false, "MUST-BLOCK");
    assert.match(row.reason, /two signed records carry one dispatch id/);
  }
});

const SIGNED_OUT = { claude: true, openai: false, antigravity: false };
const claudeOnly = (ledger, over = {}) => sc.judgeClaudeOnly(select(ledger), { optIn: true, signedIn: SIGNED_OUT, otherLabReview: null, ...over });
const HUNTERS_ONLY = () => [start(), hunter(DIGEST_ONE, ID.hunt1), hunter(DIGEST_TWO, ID.hunt2)];
test("Claude-only across packets: accepted only with each packet's own hunter pass and every lab of every packet dead", () => {
  const ok = claudeOnly(HUNTERS_ONLY());
  assert.deepStrictEqual([ok.accept, ok.verdict], [true, "pass"], `control: ${ok.reason}`);
  const warn = claudeOnly([start(), hunter(DIGEST_ONE, ID.hunt1), hunter(DIGEST_TWO, ID.hunt2, { verdict: "warn" })]);
  assert.deepStrictEqual([warn.accept, warn.verdict], [true, "warn"], "warn when any packet's hunter says warn");
  const noTwo = claudeOnly([start(), hunter(DIGEST_ONE, ID.hunt1)]);
  assert.equal(noTwo.accept, false, "MUST-BLOCK: packet two has no Claude review");
  assert.match(noTwo.reason, /^packet 2 of 2: no verified Claude review of this packet exists/);
  const labOnOne = claudeOnly([...HUNTERS_ONLY(), lab(DIGEST_ONE, ID.gpt1)]);
  assert.equal(labOnOne.accept, false, "MUST-BLOCK: a lab success on one packet");
  assert.match(labOnOne.reason, /^packet 1 of 2: the openai lane finished/);
  const firedLive = claudeOnly(HUNTERS_ONLY(), { firedLanes: [{ provider: "openai", ok: true, verdict: "pass", packet: 2 }] });
  assert.match(firedLive.reason, /^packet 2 of 2: the openai lane finished/, "what the runner saw of packet two holds packet two");
  const noPacket = claudeOnly(HUNTERS_ONLY(), { firedLanes: [{ provider: "openai", ok: false, verdict: "error" }] });
  assert.equal(noPacket.accept, false, "MUST-BLOCK: a fired lane that names no packet");
  const topOnly = sc.judgeClaudeOnly({ ...select(HUNTERS_ONLY()), packets: [] }, { optIn: true, signedIn: SIGNED_OUT });
  assert.equal(topOnly.accept, false, "MUST-BLOCK: without its packets the run is never Claude-only");
});

const outcome = (over = {}) => sign(Object.fromEntries(Object.entries({
  role: pv.PANEL_OUTCOME_ROLE, shape: pv.PANEL_OUTCOME_SHAPE, dispatch_id: ID.out, panel_run_id: RUN, sprint_id: SPRINT, code_sha: CODE,
  panel_invocation_id: INV, packet_sha256: LIST, started_at: at(0), completed_at: at(20000), verdict: "pass",
  packet_hunter_dispatch_ids: [ID.hunt1, ID.hunt2], signin_snapshot: SIGNED_OUT, ...over,
}).filter(([, v]) => v !== undefined)));
const judgeOutcome = (o, ledger) => sc.judgeClaudeOnlyOutcome(o, [...ledger, o], { verify: verifyRecord, manifestSnapshot: { data: { mc: { securityClaudeOnlyFallback: true } } } });
test("the outcome record of a Claude-only run of several packets names each packet's hunter in order, and nothing else counts", () => {
  const good = judgeOutcome(outcome(), HUNTERS_ONLY());
  assert.deepStrictEqual([good.accept, good.kind, good.verdict], [true, "accepted", "pass"], `control: ${good.reason}`);
  const cases = [
    [outcome({ packet_hunter_dispatch_ids: [ID.hunt2, ID.hunt1] }), /other Claude review records than the ones/],
    [outcome({ packet_hunter_dispatch_ids: [ID.hunt1] }), /not one id for each packet/],
    [outcome({ packet_hunter_dispatch_ids: undefined, hunter_dispatch_id: ID.hunt1 }), /does not name the Claude review record of each packet/],
    [outcome({ hunter_dispatch_id: ID.hunt1 }), /both for the whole run and per packet/],
  ];
  for (const [o, why] of cases) {
    const j = judgeOutcome(o, HUNTERS_ONLY());
    assert.equal(j.accept, false, `MUST-BLOCK: ${JSON.stringify(o.packet_hunter_dispatch_ids)}`);
    assert.match(j.reason, why);
  }
  const noTwo = judgeOutcome(outcome(), [start(), hunter(DIGEST_ONE, ID.hunt1)]);
  assert.equal(noTwo.accept, false, "MUST-BLOCK: packet two's hunter is missing");
  const onePacket = judgeOutcome(outcome({ packet_sha256: DIGEST_ONE }), [oneStart(), hunter(DIGEST_ONE, ID.hunt1)]);
  assert.equal(onePacket.accept, false);
  assert.match(onePacket.reason, /per packet, but its runner invocation is one packet/);
});

const packetGateLanes = () => [
  ...gateLanes(ID.gpt1, ID.agy1).slice(0, 2).map((l) => ({ ...l, packet: 1 })),
  ...gateLanes(ID.gpt2, ID.agy2).slice(0, 2).map((l) => ({ ...l, packet: 2 })),
  dr.notRunGateLane({ key: "third_pass", provider: "claude", model: null }),
];
const CLEAN_MERGES = [{ index: 1, ok: true, verdict: "pass" }, { index: 2, ok: true, verdict: "pass" }];
const packetGate = (ledger, merges = CLEAN_MERGES) =>
  dr.applyPanelGate(panelLanes, packetGateLanes(), { readLedger: () => ledger, panelRunId: RUN, invocationId: INV, packetSha: LIST, sprintId: SPRINT, packetMerges: merges });
test("the live gate passes a run of several packets only when every packet's floor passes and its lanes merged clean", () => {
  const g = packetGate(CLEAN());
  assert.deepStrictEqual([g.floor_pass, g.packet_count, g.packets.map((p) => p.ok)], [true, 2, [true, true]], `control: ${g.floor.reason}`);
  const mergedBad = packetGate(CLEAN(), [CLEAN_MERGES[0], { index: 2, ok: false, verdict: "error" }]);
  assert.equal(mergedBad.floor_pass, false, "MUST-BLOCK: packet two's lanes did not merge clean");
  assert.match(mergedBad.floor.reason, /packet 2 of 2: its lanes merged to error/);
  const noMerges = packetGate(CLEAN(), null);
  assert.equal(noMerges.floor_pass, false, "MUST-BLOCK: no merge per packet");
  const liftless = packetGate(CLEAN().filter((r) => r.dispatch_id !== ID.gpt2));
  assert.equal(liftless.floor_pass, false, "MUST-BLOCK");
  assert.deepStrictEqual(liftless.packets.map((p) => p.ok), [true, false]);
  const hunted = packetGate([...CLEAN().filter((r) => r.dispatch_id !== ID.hunt2), hunter(DIGEST_TWO, ID.hunt2, { verdict: "fail" })]);
  const merged = dr.applyGateOutcome({ ok: true, verdict: "pass", mergedVerdict: "pass", parsed: { verdict: "pass" } }, hunted);
  assert.deepStrictEqual([merged.ok, merged.verdict, merged.parsed.verdict], [false, "fail", "fail"], "MUST-BLOCK: a hunter fail on any packet is a fail");
});

test("cross-part reports are read only from the one final block of a lab's output", () => {
  const block = (o) => "```json\n" + JSON.stringify(o) + "\n```";
  assert.deepStrictEqual(dr.crossPartReports(block({ verdict: "pass", cross_part: ["see part 2"] })), ["see part 2"], "control");
  assert.deepStrictEqual(dr.crossPartReports(`{"verdict": "pass", "cross_part": [{"path": "a.js"}]}`), [{ path: "a.js" }], "control: a bare final object");
  assert.deepStrictEqual(dr.crossPartReports("text " + block({ cross_part: ["x"] }) + "\nmore text"), [], "no proven final block");
  assert.deepStrictEqual(dr.crossPartReports(block({ cross_part: ["x"] })), [], "a block with no verdict is not the review's block");
  assert.equal(dr.crossPartReports(block({ verdict: "pass", cross_part: Array.from({ length: 80 }, (_, i) => `r${i}`) })).length, 50, "at most 50");
  assert.equal(dr.crossPartReports(block({ verdict: "pass", cross_part: ["y".repeat(5000)] }))[0].length, 2000, "each at most 2,000 characters");
});

test("the merge of a run of several packets: each packet alone, so a lab alive only in packet one cannot lift packet two", () => {
  const lane = (provider, ok, verdict, packet) => ({ pass: provider, provider, ok, verdict, laneId: provider, observedProvider: provider, fallback: false, hasEvidence: ok, dispatch_id: ok ? `d-${provider}-${packet}` : null, packet });
  const two = (p2) => [
    { index: 1, lanes: [lane("antigravity", true, "pass", 1), lane("openai", true, "pass", 1)] },
    { index: 2, lanes: p2 },
  ];
  const clean = dr.mergePacketRun("security-reviewer", two([lane("antigravity", true, "pass", 2), lane("openai", true, "pass", 2)]), { declaredPasses: 3 });
  assert.deepStrictEqual([clean.ok, clean.verdict, clean.below_bar], [true, "pass", false], "control");
  const lifted = dr.mergePacketRun("security-reviewer", two([lane("antigravity", false, "error", 2), lane("openai", true, "pass", 2)]), { declaredPasses: 3 });
  assert.equal(lifted.ok, false, "MUST-BLOCK: packet two has one live lab");
  assert.equal(lifted.below_bar, true, "packet two is below the bar on its own, whatever packet one had");
  assert.deepStrictEqual(lifted.packet_merges.map((m) => m.ok), [true, false]);
  const failTwo = dr.mergePacketRun("security-reviewer", two([lane("antigravity", true, "pass", 2), lane("openai", true, "fail", 2)]), { declaredPasses: 3 });
  assert.deepStrictEqual([failTwo.ok, failTwo.verdict], [false, "fail"], "the run's verdict is the worst packet's");
});

test("the gauntlet check: a lab record of the run that its start does not name adds no lab, even when the run passes", () => {
  const gptOnly = PACKETS().map((e) => ({ ...e, lanes: e.lanes.filter((l) => l.provider === "openai") }));
  const st = start({ panel_packets: gptOnly });
  const ledger = [st, hunter(DIGEST_ONE, ID.hunt1), lab(DIGEST_ONE, ID.gpt1), hunter(DIGEST_TWO, ID.hunt2), lab(DIGEST_TWO, ID.gpt2)];
  const control = securityRow(ledger);
  assert.equal(control.satisfied, false, "control: one lab is not a multi-lab review");
  assert.equal(control.diversity, "single-lab");
  const stray = securityRow([...ledger, lab(DIGEST_ONE, "d-agy-stray0000", "antigravity"), lab(DIGEST_TWO, "d-agy-stray0001", "antigravity")]);
  assert.equal(stray.satisfied, false, "MUST-BLOCK: records the start does not name make no second lab");
  assert.notEqual(stray.diversity, "multi-lab");
});

const GPT_ONE = () => ONE_RECORDS().find((r) => r.dispatch_id === ID.gpt1);
const OPT_IN = { data: { mc: { securityClaudeOnlyFallback: true } } };
const everyReader = (ledger, { since = null } = {}) => {
  const row = gv.verifyGauntlet({ roles: ["security-reviewer"], records: ledger, requireSignature: true, requireMultiLabRoles: ["security-reviewer"], ...(since ? { since } : {}) })
    .roles.find((r) => r.role === "security-reviewer");
  const judgedLab = sc.judgeClaudeOnlyOutcome(GPT_ONE(), ledger, { verify: verifyRecord });
  const lone = sc.judgeClaudeOnlyOutcome(GPT_ONE(), [], { verify: verifyRecord });
  const s = select(ledger);
  const onePacketOutcome = outcome({ packet_sha256: DIGEST_ONE, packet_hunter_dispatch_ids: undefined, hunter_dispatch_id: ID.hunt1 });
  return {
    gauntlet: row.satisfied === true,
    "judge, the lab record": judgedLab.accept === true,
    "judge, the lab record alone": lone.accept === true,
    "live gate, as two packets": packetGate(ledger).floor_pass === true,
    "live gate, as one packet": gate(ledger, DIGEST_ONE).floor_pass === true,
    "one-pass tier, as one packet": gate(ledger, DIGEST_ONE, { tier: "primary" }).floor_pass === true,
    release: release(ledger).ok === true,
    "Claude-only rule": sc.judgeClaudeOnly(s, { optIn: true, signedIn: SIGNED_OUT }).accept === true,
    "Claude-only outcome, as one packet": sc.judgeClaudeOnlyOutcome(onePacketOutcome, [...ledger, onePacketOutcome], { verify: verifyRecord, manifestSnapshot: OPT_IN }).accept === true,
    reasons: { gauntlet: row.reason, judge: judgedLab.reason, lone: lone.reason },
  };
};
const passing = (answers) => Object.keys(answers).filter((k) => k !== "reasons" && answers[k] === true);
test("a passing lab record of packet one of a two-packet run, its start record not found, satisfies no reader", () => {
  const control = everyReader(CLEAN());
  assert.deepStrictEqual(passing(control), ["gauntlet", "judge, the lab record", "live gate, as two packets", "release"], `control: ${JSON.stringify(control.reasons)}`);
  assert.deepStrictEqual(GPT_ONE().panel_packet, { index: 1, count: 2 }, "control: the lab record carries its signed packet mark");
  const noStart = CLEAN().filter((r) => !pv.isPanelStartRecord(r));
  const gone = everyReader(noStart);
  assert.deepStrictEqual(passing(gone), [], `MUST-BLOCK (start removed): ${JSON.stringify(gone)}`);
  assert.match(gone.reasons.judge, /says it is one packet of a run of several, and that run's start record cannot be selected, so it counts for nothing/);
  assert.match(String(gone.reasons.gauntlet), /counts for nothing/);
  const windowed = CLEAN().filter((r) => Date.parse(r.completed_at) >= T0 + 500);
  assert.ok(!windowed.some((r) => pv.isPanelStartRecord(r)) && windowed.some((r) => r.dispatch_id === ID.gpt1), "the window holds the lab records but not the start");
  const outside = everyReader(windowed, { since: at(500) });
  assert.deepStrictEqual(passing(outside), [], `MUST-BLOCK (start outside the window): ${JSON.stringify(outside)}`);
  const onlyOne = [start(), ...ONE_RECORDS()];
  const row = gv.verifyGauntlet({ roles: ["security-reviewer"], records: onlyOne, requireSignature: true, requireMultiLabRoles: ["security-reviewer"], since: at(500) })
    .roles.find((r) => r.role === "security-reviewer");
  assert.equal(row.satisfied, false, "MUST-BLOCK: packet one alone, start before the window");
  assert.match(String(row.reason), /packet 2 of 2: /);
  const { panel_packet, ...dropped } = GPT_ONE();
  assert.ok(panel_packet);
  assert.equal(verifyRecord(dropped), false, "a lab record with its packet mark dropped is not signed");
  const underOne = [oneStart(), hunter(DIGEST_ONE, ID.hunt1), lab(DIGEST_ONE, ID.agy1, "antigravity"), lab(DIGEST_ONE, ID.gpt1)];
  assert.deepStrictEqual(select(underOne).rejected.map((x) => x.reason), Array(2).fill("the lab record says it is one packet of a run of several, but the runner start names one packet"));
  assert.match(sc.judgeClaudeOnlyOutcome(GPT_ONE(), underOne, { verify: verifyRecord }).reason, /names one packet, so it counts for nothing/);
});
test("today's one-packet lab records, which carry no packet mark, are read exactly as before", () => {
  const withStart = [oneStart(), ...ONE_PACKET_RECORDS()];
  assert.equal(securityRow(withStart).satisfied, true);
  assert.equal(gate(withStart, DIGEST_ONE).floor_pass, true);
  assert.equal(release(withStart).ok, true);
  const bare = ONE_PACKET_RECORDS().filter((r) => !pv.isHunterRecord(r));
  assert.ok(bare.every((r) => !("panel_packet" in r)), "a one-packet lab record carries no packet mark");
  assert.deepStrictEqual([securityRow(bare).status, securityRow(bare).satisfied], ["ran", true]);
  assert.equal(sc.judgeClaudeOnlyOutcome(bare[1], [], { verify: verifyRecord }).kind, "lab-pass");
  const before = SIGNED_FIELDS.slice(0, SIGNED_FIELDS.indexOf("panel_packet"));
  for (const r of bare) assert.equal(canonicalIdentityString(r), canonicalIdentityString(r, before));
});

const D3 = [sha("packet a"), sha("packet b"), sha("packet c")];
const L3 = rp.packetsDigest(D3);
const ID3 = (i) => ({ gpt: `d-gpt-3333333${i}`, agy: `d-agy-3333333${i}`, hunt: `d-hunt-3333333${i}` });
const start3 = () => sign(startFields({
  packet_sha256: L3,
  panel_packets: D3.map((d, i) => entry(i + 1, d, ID3(i + 1).gpt, ID3(i + 1).agy, ID3(i + 1).hunt)),
}));
const records3 = (i, over = {}) => {
  const d = D3[i - 1];
  const id = ID3(i);
  const m = { panel_packet: MARK(i, 3) };
  return [
    hunter(d, id.hunt, over.hunt || {}),
    lab(d, id.agy, "antigravity", { ...m, ...(over.agy || {}) }),
    lab(d, id.gpt, "openai", { ...m, ...(over.gpt || {}) }),
  ].filter((r) => !(over.drop || []).includes(r.dispatch_id));
};
const CLEAN3 = () => [start3(), ...records3(1), ...records3(2), ...records3(3)];
const lanes3 = (ledger) => {
  const laneOf = (id, provider, packet, pass) => {
    const r = ledger.find((x) => x.dispatch_id === id && !pv.isPanelStartRecord(x));
    const alive = !!r && r.ok === true && r.fallback === false;
    return { pass, provider, model: null, ok: alive, verdict: r ? r.verdict : "error", laneId: provider === "openai" ? "gpt" : "agy", observedProvider: provider, fallback: !!r && r.fallback === true, hasEvidence: alive, lane_out: null, dispatch_id: id, packet };
  };
  return [1, 2, 3].map((i) => ({ index: i, lanes: [laneOf(ID3(i).agy, "antigravity", i, "primary"), laneOf(ID3(i).gpt, "openai", i, "second_pass")] }));
};
const gate3 = (ledger) => {
  const per = lanes3(ledger);
  const merges = dr.mergePacketRun("security-reviewer", per, { declaredPasses: 3 }).packet_merges;
  return dr.applyPanelGate(panelLanes, [...per.flatMap((p) => p.lanes), dr.notRunGateLane({ key: "third_pass", provider: "claude", model: null })], {
    readLedger: () => ledger, panelRunId: RUN, invocationId: INV, packetSha: L3, sprintId: SPRINT, packetMerges: merges,
  });
};
test("three packets pass only when every packet has every lab's pass and its own Claude pass", () => {
  const g = gate3(CLEAN3());
  const r = release(CLEAN3());
  const row = securityRow(CLEAN3());
  assert.deepStrictEqual([g.floor_pass, g.packet_count, r.ok, r.packet_count, row.satisfied], [true, 3, true, 3, true], `control: ${g.floor.reason} / ${r.reason} / ${row.reason}`);
  assert.match(ca.selectionLine(r.selection), /packets: 3 \(packet 1 [0-9a-f]{12} lab records \[d-agy-33333331, d-gpt-33333331\] hunter record d-hunt-33333331; packet 2 .*; packet 3 .*\)$/);
  for (const i of [1, 2, 3]) {
    const id = ID3(i);
    const cases = {
      "its GPT record missing": { drop: [id.gpt] },
      "its GPT lab says fail": { gpt: { verdict: "fail" } },
      "its Google lab says fail": { agy: { verdict: "fail" } },
      "its own Claude record missing": { drop: [id.hunt] },
      "its Claude review says fail": { hunt: { verdict: "fail" } },
    };
    for (const [what, over] of Object.entries(cases)) {
      const ledger = [start3(), ...[1, 2, 3].flatMap((j) => records3(j, j === i ? over : {}))];
      const gi = gate3(ledger);
      const ri = release(ledger);
      const rowi = securityRow(ledger);
      const where = `packet ${i}, ${what}`;
      assert.equal(gi.floor_pass, false, `MUST-BLOCK live gate: ${where}`);
      assert.equal(ri.ok, false, `MUST-BLOCK release: ${where}`);
      assert.equal(rowi.satisfied, false, `MUST-BLOCK gauntlet: ${where}`);
      assert.deepStrictEqual(gi.packets.map((p) => p.ok), [1, 2, 3].map((j) => j !== i), `live gate names ${where}`);
      assert.deepStrictEqual(ri.packets.map((p) => p.ok), [1, 2, 3].map((j) => j !== i), `release names ${where}`);
      assert.match(ri.reason, new RegExp(`packet ${i} of 3: `), `release reason: ${where}`);
    }
  }
  const borrowed = [start3(), ...records3(1), ...records3(2), ...records3(3, { drop: [ID3(3).hunt] }), hunter(D3[0], ID3(3).hunt)];
  assert.deepStrictEqual(release(borrowed).packets.map((p) => p.ok), [true, true, false], "MUST-BLOCK: a Claude pass of packet one is not packet three's");
});

test("the live gate and the release attestation agree packet by packet", () => {
  const table = [
    ["nothing", {}, [true, true, true], [true, true, true]],
    ["packet 2: GPT record missing", { 2: { drop: [ID3(2).gpt] } }, [true, false, true], [true, false, true]],
    ["packet 1: GPT says fail", { 1: { gpt: { verdict: "fail" } } }, [false, true, true], [false, true, true]],
    ["packet 3: GPT says warn", { 3: { gpt: { verdict: "warn" } } }, [true, true, true], [true, true, true]],
    ["packet 1: Google lab says fail", { 1: { agy: { verdict: "fail" } } }, [false, true, true], [false, true, true]],
    ["packet 2: Claude record missing", { 2: { drop: [ID3(2).hunt] } }, [true, false, true], [true, false, true]],
    ["packet 3: Claude says fail", { 3: { hunt: { verdict: "fail" } } }, [true, true, false], [true, true, false]],
    ["packets 1 and 3: GPT fell back", { 1: { gpt: { fallback: true } }, 3: { gpt: { fallback: true } } }, [false, true, false], [false, true, false]],
    ["packet 2: Google record missing", { 2: { drop: [ID3(2).agy] } }, [true, false, true], [true, true, true]],
  ];
  for (const [what, overs, gateWant, releaseWant] of table) {
    const ledger = [start3(), ...[1, 2, 3].flatMap((i) => records3(i, overs[i] || {}))];
    const g = gate3(ledger);
    const r = release(ledger);
    assert.deepStrictEqual(g.packets.map((p) => p.ok), gateWant, `live gate, ${what}: ${g.floor.reason}`);
    assert.deepStrictEqual(r.packets.map((p) => p.ok), releaseWant, `release, ${what}: ${r.reason}`);
    assert.equal(g.floor_pass, gateWant.every(Boolean), `live gate whole run, ${what}`);
    assert.equal(r.ok, releaseWant.every(Boolean), `release whole run, ${what}`);
    assert.deepStrictEqual(g.selection.packets, r.selection.packets, `the same selection, ${what}`);
  }
  const one = [oneStart(), hunter(DIGEST_ONE, ID.hunt1), bareLab(DIGEST_ONE, ID.gpt1)];
  const oneLanes = [{ ...gateLanes(ID.gpt1, ID.agy1)[0], ok: false, verdict: "error", hasEvidence: false }, gateLanes(ID.gpt1, ID.agy1)[1]];
  const merged = dr.mergeLanes("security-reviewer", oneLanes, { declaredPasses: 3 });
  assert.deepStrictEqual([merged.ok, release(one).ok], [false, true], "one packet: the same split between the two readers");
});

test("the release check refuses a hand-edited selection that moves one packet's record under another", () => {
  const ledger = CLEAN();
  const sel = select(ledger);
  const gptLane = RELEASE_LANES[0];
  const control = ca.attestLane(gptLane, ledger, { runId: RUN, sprintId: SPRINT, codeSha: CODE, selection: sel, packet: 2 });
  assert.equal(control.attested, true, `control: packet two's GPT lane attests on its own record: ${control.reason}`);
  const moved = { ...sel, packets: [sel.packets[0], { ...sel.packets[1], lanes: sel.packets[0].lanes, labRecords: sel.packets[0].labRecords }] };
  const a = ca.attestLane(gptLane, ledger, { runId: RUN, sprintId: SPRINT, codeSha: CODE, selection: moved, packet: 2 });
  assert.equal(a.attested, false, "MUST-BLOCK: packet one's GPT record attested for packet two");
  assert.match(a.reason, /not the one this run's own records give/);
  assert.match(ca.attestLane(gptLane, ledger, { runId: RUN, sprintId: SPRINT, codeSha: CODE, selection: sel, packet: 3 }).reason, /no packet of it was named/);
});
test("a reader judging packet by packet counts a lab record only when its own selection of that run took it", () => {
  const sel = select(CLEAN());
  const judge = (r, selection) => sc.judgeClaudeOnlyOutcome(r, [], { verify: verifyRecord, selection });
  assert.equal(judge(GPT_ONE(), sel).kind, "lab-pass", "control: a record the selection took counts");
  const stray = lab(DIGEST_ONE, "d-gpt-stray0001");
  assert.match(judge(stray, sel).reason, /does not name it/, "MUST-BLOCK: a record the selection did not take");
  assert.match(judge(GPT_ONE(), undefined).reason, /start record was not selected/);
  assert.match(judge(GPT_ONE(), select([])).reason, /start record was not selected/);
  assert.match(judge(GPT_ONE(), { ...sel, start: { ...sel.start, attest_sig: "0".repeat(64) } }).reason, /not a signed start of its own run/);
  const oneSel = select([oneStart(), ...ONE_PACKET_RECORDS()]);
  assert.match(judge(GPT_ONE(), oneSel).reason, /names one packet, so it counts for nothing/);
  assert.equal(judge(ONE_PACKET_RECORDS()[2], oneSel).kind, "lab-pass");
  assert.equal(judge(ONE_PACKET_RECORDS()[2], undefined).kind, "lab-pass");
});
