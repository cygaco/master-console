"use strict";
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "claude-only-outcome-"));
const SECRET = path.join(TMP, "secret");
require("../hooks/lib/mc-env").setEnv("ATTEST_SECRET_FILE", SECRET);
process.env.DISPATCH_LEDGER_DIR = path.join(TMP, "ledger-dir");
const { test } = require("node:test");
const assert = require("node:assert");
const { signRecord, verifyRecord } = require("./attest-signing");
const pv = require("./provenance-verifier");
const sc = require("./security-choice");
const { verifyGauntlet } = require("./gauntlet-verify");

const sha = (x) => crypto.createHash("sha256").update(x).digest("hex");
const PRID = "panel-co-1";
const SPRINT = "sprint-co";
const PACKET = sha("the packet under review");
const INV = "pi-" + "a".repeat(32);
const GRUN = "g-" + "b".repeat(32);
const START = Date.now() - 5000;
const at = (ms) => new Date(START + ms).toISOString();
const sign = (o) => { const r = { ...o }; delete r.attest_sig; r.attest_sig = signRecord(r); return r; };
const SIGNED_OUT = { claude: true, openai: false, antigravity: false };
const LAB_IDS = { antigravity: "d-lab-agy00001", openai: "d-lab-gpt00001" };
const HUNTER_ID = "d-hunter-00001";
const OUT_ID = "d-out-0000001";

const hunter = (over = {}) => {
  const packet = over.packet_sha256 || PACKET;
  const evidence_sha = sha("returned bytes");
  return sign({
    dispatch_id: HUNTER_ID, role: "security_claude_hunter", provider: "claude", shape: "in-process-agent", ok: true, fallback: false,
    verdict: "pass", evidence_sha, packet_sha256: packet, output_digest: pv.hunterBindingDigest(packet, evidence_sha),
    panel_run_id: PRID, sprint_id: SPRINT, completed_at: at(-60000), ...over,
  });
};
const start = (over = {}) => sign({
  role: pv.PANEL_START_ROLE, shape: pv.PANEL_START_SHAPE, dispatch_id: "d-start-000001", panel_run_id: PRID, sprint_id: SPRINT,
  started_at: at(0), completed_at: at(0), packet_sha256: PACKET, panel_invocation_id: INV,
  panel_lanes: [{ dispatch_id: LAB_IDS.antigravity, provider: "antigravity" }, { dispatch_id: LAB_IDS.openai, provider: "openai" }],
  panel_hunter_dispatch_ids: [HUNTER_ID], panel_outcome_dispatch_id: OUT_ID, ...over,
});
const deadLab = (provider, over = {}) => sign({
  dispatch_id: LAB_IDS[provider], role: "security-reviewer", provider, tool_id: provider === "openai" ? "codex" : "agy",
  shape: "subprocess-cross-provider", ok: false, fallback: false, packet_sha256: PACKET, panel_run_id: PRID, sprint_id: SPRINT,
  gauntlet_run_id: GRUN, started_at: at(10), completed_at: at(20), ...over,
});
const outcome = (over = {}) => sign({
  run_id: null, phase_id: null, plan_item_id: null, sprint_id: SPRINT,
  dispatch_id: OUT_ID, panel_run_id: PRID, gauntlet_run_id: GRUN, started_at: at(0), completed_at: at(30), packet_sha256: PACKET,
  panel_invocation_id: INV, verdict: "pass", hunter_dispatch_id: HUNTER_ID, signin_snapshot: { ...SIGNED_OUT },
  role: pv.PANEL_OUTCOME_ROLE, shape: pv.PANEL_OUTCOME_SHAPE, ...over,
});
const ledger = (over = {}) => [
  over.hunter || hunter(), over.start || start(), deadLab("antigravity"), deadLab("openai"), over.outcome || outcome(), ...(over.extra || []),
];
const project = (mc) => {
  const root = fs.mkdtempSync(path.join(TMP, "project-"));
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude", "manifest.json"), JSON.stringify(mc === undefined ? {} : { mc }));
  return root;
};
const ON = project({ securityClaudeOnlyFallback: true });
const OFF = project(undefined);
const judge = (records, root = ON, o) => sc.judgeClaudeOnlyOutcome(o || records.find((r) => pv.isPanelOutcomeRecord(r)), records, { projectRoot: root });
const verify = (records, extra = {}) =>
  verifyGauntlet({ roles: ["security-reviewer"], sprintId: SPRINT, since: at(-1000), records, requireSignature: true, projectRoot: ON, ...extra });
const row = (res) => res.roles.find((r) => r.role === "security-reviewer");
const LABEL = "pass — reviewed by Claude only — no second lab";
const neverMultiLab = (text) => assert.ok(!/multi-lab/i.test(text) || /NOT a multi-lab/.test(text), `never shown as multi-lab: ${text}`);

test("the judge accepts the runner's signed outcome of an accepted run, with the label rebuilt from the signed verdict", () => {
  const j = judge(ledger());
  assert.deepStrictEqual([j.accept, j.kind, j.verdict, j.label, j.reason], [true, "accepted", "pass", LABEL, null]);
  const warn = judge(ledger({ hunter: hunter({ verdict: "warn" }), outcome: outcome({ verdict: "warn" }) }));
  assert.deepStrictEqual([warn.accept, warn.label], [true, "warn — reviewed by Claude only — no second lab"]);
});
test("an outcome record with no signature, or with a signed field edited after signing, does not count", () => {
  const unsigned = { ...outcome() };
  delete unsigned.attest_sig;
  const edited = { ...outcome({ signin_snapshot: { claude: true, openai: true, antigravity: false } }), signin_snapshot: { ...SIGNED_OUT } };
  for (const o of [unsigned, edited, { ...outcome(), verdict: "warn" }]) {
    const j = judge(ledger({ outcome: o }));
    assert.deepStrictEqual([j.accept, j.kind], [false, "unsigned"], JSON.stringify(o));
  }
});
test("the opt-in off at check time refuses it (written while on), and the reason names the setting", () => {
  const j = judge(ledger(), OFF);
  assert.deepStrictEqual([j.accept, j.kind], [false, "refused"]);
  assert.match(j.reason, /mc\.securityClaudeOnlyFallback in \.claude\/manifest\.json/);
  for (const value of ["true", 1, false]) assert.equal(judge(ledger(), project({ securityClaudeOnlyFallback: value })).accept, false, String(value));
});
test("a sign-in snapshot with a lab unknown, a missing key, keys out of order or not an object does not count", () => {
  for (const snap of [{ claude: true, openai: null, antigravity: false }, { claude: true, openai: false }, { openai: false, claude: true, antigravity: false }, "signed out", null]) {
    const j = judge(ledger({ outcome: outcome({ signin_snapshot: snap }) }));
    assert.equal(j.accept, false, JSON.stringify(snap));
  }
  const unknown = judge(ledger({ outcome: outcome({ signin_snapshot: { claude: true, openai: null, antigravity: false } }) }));
  assert.match(unknown.reason, /openai is not known to be signed out, so a review by Claude alone does not count/);
});
test("a snapshot showing another lab signed in does not count", () => {
  for (const lab of ["openai", "antigravity"]) {
    const j = judge(ledger({ outcome: outcome({ signin_snapshot: { ...SIGNED_OUT, [lab]: true } }) }));
    assert.equal(j.accept, false, lab);
    assert.match(j.reason, new RegExp(lab));
  }
});
test("a signed hunter fail of the same run and packet, or a hunter error, refuses it", () => {
  const fail = hunter({ dispatch_id: "d-hunter-fail01", verdict: "fail", completed_at: at(-1000) });
  assert.match(judge(ledger({ extra: [fail] })).reason, /the Claude review failed/);
  const error = hunter({ dispatch_id: "d-hunter-err001", ok: false, verdict: "error", completed_at: at(-1000) });
  assert.equal(judge(ledger({ extra: [error] })).accept, false);
});
test("a hunter record that is not live, has no verdict, or completed outside the start's window refuses it", () => {
  for (const over of [{ ok: false }, { verdict: undefined }, { completed_at: at(1) }, { completed_at: at(-60 * 60 * 1000 - 1) }, { fallback: true }]) {
    assert.equal(judge(ledger({ hunter: hunter(over) })).accept, false, JSON.stringify(over));
  }
});
test("an outcome naming another hunter record than the one the start record's hunter rule picks does not count", () => {
  const j = judge(ledger({ outcome: outcome({ hunter_dispatch_id: "d-hunter-other1" }) }));
  assert.equal(j.accept, false);
  assert.match(j.reason, /another Claude review record/);
});
test("an outcome whose signed verdict differs from the hunter's does not count", () => {
  const j = judge(ledger({ outcome: outcome({ verdict: "warn" }) }));
  assert.equal(j.accept, false);
  assert.match(j.reason, /signed verdict/);
});
test("an outcome carrying provider, ok, fallback or diversity fields is ill-typed and never counts", () => {
  for (const over of [{ provider: "claude" }, { ok: true }, { fallback: false }, { diversity: "claude-only" }, { diversity: "multi-lab" }]) {
    const j = judge(ledger({ outcome: outcome(over) }));
    assert.deepStrictEqual([j.accept, j.kind], [false, "ill-typed"], JSON.stringify(over));
  }
});
test("an outcome of another panel run, another invocation, one the start does not name, or with no start record does not count", () => {
  assert.equal(judge(ledger({ outcome: outcome({ panel_run_id: "panel-other" }) })).accept, false);
  assert.equal(judge(ledger({ outcome: outcome({ panel_invocation_id: "pi-" + "c".repeat(32) }) })).accept, false);
  assert.equal(judge(ledger({ outcome: outcome({ dispatch_id: "d-out-unnamed" }) })).accept, false);
  assert.equal(judge(ledger().filter((r) => !pv.isPanelStartRecord(r)), ON, outcome()).accept, false);
  assert.equal(judge([...ledger(), start({ dispatch_id: "d-start-000002", panel_invocation_id: "pi-" + "d".repeat(32) })]).accept, false, "two start records");
  assert.equal(judge(ledger({ outcome: outcome({ started_at: at(1) }) })).accept, false, "a start time that is not the start record's");
});
test("a signed successful other-lab record anywhere in the panel run refuses it", () => {
  const other = sign({ dispatch_id: "d-gpt-earlier1", role: "security-reviewer", provider: "openai", ok: true, fallback: false, panel_run_id: PRID, completed_at: at(-30000) });
  const j = judge(ledger({ extra: [other] }));
  assert.equal(j.accept, false);
  assert.match(j.reason, /another lab reviewed this run/);
  const alive = judge([hunter(), start(), deadLab("antigravity"), deadLab("openai", { ok: true }), outcome()]);
  assert.equal(alive.accept, false, "a lab lane the start names that finished");
});
test("the judge refuses anything that is not the runner's outcome record", () => {
  const fb = sign({ dispatch_id: "d-fb-0000001", role: "security-reviewer", provider: "claude", shape: "subprocess-claude", ok: true, fallback: true, panel_run_id: PRID, completed_at: at(40) });
  for (const r of [fb, hunter(), start(), deadLab("openai"), null, {}]) {
    const j = sc.judgeClaudeOnlyOutcome(r, ledger(), { projectRoot: ON });
    const kind = r && r.role === "security-reviewer" ? "not-passed" : "refused";
    assert.deepStrictEqual([j.accept, j.kind, j.label], [false, kind, null]);
  }
});
test("the runner's own decision and the readers' judge apply one rule to one selection", () => {
  const records = ledger();
  const sel = pv.selectPanelInvocation(records, { panelRunId: PRID, invocationId: INV, packetSha: PACKET, verify: verifyRecord });
  const live = sc.judgeClaudeOnly(sel, { optIn: true, signedIn: SIGNED_OUT, otherLabReview: null });
  assert.deepStrictEqual([live.accept, live.label], [true, LABEL]);
  const noLabRecords = records.filter((r) => r.role !== "security-reviewer");
  assert.equal(sc.judgeClaudeOnly(pv.selectPanelInvocation(noLabRecords, { panelRunId: PRID, verify: verifyRecord }), { optIn: true, signedIn: SIGNED_OUT }).accept, true);
  const failed = [hunter(), start(), deadLab("antigravity", { verdict: "fail" }), deadLab("openai"), outcome()];
  assert.match(sc.judgeClaudeOnly(pv.selectPanelInvocation(failed, { panelRunId: PRID, verify: verifyRecord }), { optIn: true, signedIn: SIGNED_OUT }).reason, /reported fail/);
  assert.equal(sc.judgeClaudeOnly(sel, { optIn: true, signedIn: SIGNED_OUT, firedLanes: [{ provider: "openai", ok: true, verdict: "pass" }] }).accept, false, "what the runner saw of a fired lane can refuse");
  assert.equal(sc.judgeClaudeOnly({ ...sel, ok: false, reason: "x" }, { optIn: true, signedIn: SIGNED_OUT }).accept, false);
  assert.equal(sc.judgeClaudeOnly(sel, { optIn: "true", signedIn: SIGNED_OUT }).accept, false);
});

test("the gauntlet check counts an accepted outcome as a labelled Claude-only pass, and says so", () => {
  const res = verify(ledger());
  assert.equal(res.ok, true, JSON.stringify(row(res)));
  assert.deepStrictEqual([row(res).status, row(res).satisfied, row(res).label, row(res).diversity], ["claude-only", true, LABEL, "claude-only"]);
  assert.deepStrictEqual(res.labels, [{ role: "security-reviewer", text: LABEL, counted: true, dispatch_id: OUT_ID, hunter_dispatch_id: HUNTER_ID }]);
});
test("with the opt-in off at check time the gauntlet check refuses it with the reason", () => {
  const res = verify(ledger(), { projectRoot: OFF });
  assert.equal(res.ok, false);
  assert.deepStrictEqual([row(res).status, row(res).satisfied], ["claude-only-refused", false]);
  assert.match(row(res).reason, /has not switched on the Claude-only fallback/);
  assert.deepStrictEqual(res.labels, []);
});
test("an unsigned or ill-typed outcome is refused by the gauntlet check too, with or without the signature flag", () => {
  const unsigned = { ...outcome() };
  delete unsigned.attest_sig;
  for (const o of [unsigned, outcome({ diversity: "multi-lab" }), outcome({ provider: "claude", ok: true })]) {
    for (const requireSignature of [true, false]) {
      const res = verify(ledger({ outcome: o }), { requireSignature });
      assert.equal(row(res).satisfied, false, JSON.stringify(o));
      assert.equal(row(res).status, "claude-only-refused");
      assert.deepStrictEqual(res.labels, []);
    }
  }
});
test("a role that must be multi-lab is not satisfied by an accepted Claude-only result; the label still shows, not counted", () => {
  const res = verify(ledger(), { requireMultiLabRoles: ["security-reviewer"] });
  assert.equal(res.ok, false);
  assert.deepStrictEqual([row(res).status, row(res).satisfied, row(res).label], ["claude-only", false, LABEL]);
  assert.equal(res.labels[0].counted, false);
});
test("an edited free-text verdict on the outcome does not change the printed label", () => {
  const res = verify(ledger({ outcome: { ...outcome(), verdict_text: "pass — reviewed by three labs" } }));
  assert.equal(row(res).label, LABEL);
  assert.equal(res.labels[0].text, LABEL);
});
test("on a bound gauntlet run an outcome of another gauntlet run is excluded and counted as foreign", () => {
  const res = verify(ledger({ outcome: outcome({ gauntlet_run_id: "g-" + "f".repeat(32) }) }), { gauntletRunId: GRUN });
  assert.equal(res.ok, false);
  assert.equal(row(res).status, "failed", "only the dead labs of this run are seen");
  assert.ok(res.foreignRunExcluded >= 1);
  assert.equal(verify(ledger(), { gauntletRunId: GRUN }).ok, true, "control: the same run's outcome counts");
});
test("a lab review that counted leaves the outcome unread: the role is ran, with no label", () => {
  const lab = sign({ dispatch_id: "d-gpt-live0001", role: "security-reviewer", provider: "openai", model: "m", ok: true, fallback: false, panel_run_id: "panel-other", sprint_id: SPRINT, completed_at: at(50), verdict: "pass" });
  const res = verify(ledger({ extra: [lab] }));
  assert.deepStrictEqual([row(res).status, res.labels], ["ran", []]);
});
test("the CLI header and row name the label on a pass and never call it multi-lab; a refusal says why", () => {
  const file = path.join(TMP, "cli-ledger.jsonl");
  fs.writeFileSync(file, ledger().map((r) => JSON.stringify(r)).join("\n") + "\n");
  const cli = (root) => spawnSync(process.execPath, [path.join(__dirname, "gauntlet-verify.js"), "--roles", "security-reviewer", "--sprint", SPRINT, "--since", at(-1000), "--completions", file], {
    encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: root, MC_ATTEST_SECRET_FILE: SECRET }, timeout: 60000,
  });
  const pass = cli(ON);
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  const header = pass.stdout.split("\n")[0];
  assert.match(header, /PASS \(security-reviewer: pass — reviewed by Claude only — no second lab\)/);
  neverMultiLab(header);
  const line = pass.stdout.split("\n").find((l) => /claude-only/.test(l));
  assert.match(line, /reviewed by Claude only — no second lab; counted because this project switched on the Claude-only fallback/);
  neverMultiLab(line);
  const refused = cli(OFF);
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /claude-only-refused/);
  assert.match(refused.stdout, /does not count — this project has not switched on the Claude-only fallback/);
  const help = spawnSync(process.execPath, [path.join(__dirname, "gauntlet-verify.js"), "--help"], { encoding: "utf8" }).stdout;
  for (const status of ["claude-only", "claude-only-refused", "fell-back-refused"]) assert.ok(help.includes(status), status);
});

const fellBack = (over = {}) => sign({
  dispatch_id: "d-fb-0000001", role: "security-reviewer", provider: "claude", model: "m", tool_id: "claude", shape: "subprocess-claude",
  ok: true, fallback: true, sprint_id: SPRINT, panel_run_id: PRID, started_at: at(40), completed_at: at(41), ...over,
});
test("with no opt-in a signed fell-back security record is not counted, and says why", () => {
  const res = verify([fellBack()], { projectRoot: OFF });
  assert.equal(res.ok, false);
  assert.deepStrictEqual([row(res).status, row(res).satisfied], ["fell-back-refused", false]);
  assert.match(row(res).reason, /counts only as the review runner's labelled Claude-only result, which needs this project's opt-in and both other labs signed out/);
});
test("with the opt-in on and both labs out, a fell-back record and no runner outcome is still not counted", () => {
  const res = verify([hunter(), start(), deadLab("antigravity"), deadLab("openai"), fellBack()]);
  assert.deepStrictEqual([row(res).status, row(res).satisfied, res.labels], ["fell-back-refused", false, []]);
  const quota = fellBack({ provider: "claude", shape: "subprocess-cross-provider", quota_fallback_from: "openai" });
  assert.equal(row(verify([quota], { projectRoot: OFF })).status, "fell-back-refused");
});
test("a fell-back record beside an accepted runner outcome: only the outcome counts, labelled", () => {
  const res = verify([...ledger(), fellBack()]);
  assert.deepStrictEqual([row(res).status, row(res).satisfied, row(res).label], ["claude-only", true, LABEL]);
});
test("another role's fell-back record and --strict-fallback behave as before", () => {
  const qa = sign({ role: "qa-reviewer", provider: "claude", model: "m", ok: true, fallback: true, sprint_id: SPRINT, completed_at: at(40), verdict: "pass" });
  const res = verifyGauntlet({ roles: ["qa-reviewer"], sprintId: SPRINT, since: at(-1000), records: [qa], requireSignature: true });
  assert.deepStrictEqual([res.ok, res.roles[0].status, res.roles[0].satisfied], [true, "fell-back", true]);
  const strict = verifyGauntlet({ roles: ["qa-reviewer"], sprintId: SPRINT, since: at(-1000), records: [qa], requireSignature: true, strictFallback: true });
  assert.deepStrictEqual([strict.ok, strict.roles[0].status], [false, "fell-back"]);
});
test("signed-in lab records of the security role are unchanged: a live lab record is ran", () => {
  const live = sign({ role: "security-reviewer", provider: "openai", model: "m", ok: true, fallback: false, sprint_id: SPRINT, completed_at: at(40), verdict: "pass" });
  const res = verify([live, fellBack()]);
  assert.deepStrictEqual([res.ok, row(res).status], [true, "ran"]);
});

test("no lab-lane contract matches the outcome record, in either profile, for any provider", () => {
  for (const profile of pv.RECOGNIZED_PROFILES) {
    for (const provider of ["claude", "openai", "antigravity"]) {
      assert.equal(pv.recordMatchesLane(outcome(), pv.laneContract(profile, provider), provider), false, `${profile}/${provider}`);
    }
  }
  assert.equal(pv.isHunterRecord(outcome()), false);
});
test("the live panel gate gains no lane from the outcome record", () => {
  const { applyPanelGate } = require("../dispatch-review");
  const panelLanes = require("./panel-lanes");
  const lanes = [
    { pass: "primary", provider: "antigravity", ok: false, verdict: "error", laneId: "agy", observedProvider: "antigravity", fallback: false, hasEvidence: false, dispatch_id: LAB_IDS.antigravity },
    { pass: "second_pass", provider: "openai", ok: false, verdict: "error", laneId: "gpt", observedProvider: "openai", fallback: false, hasEvidence: false, dispatch_id: LAB_IDS.openai },
    { pass: "third_pass", provider: "claude", ok: false, verdict: "error", laneId: "claude", observedProvider: "claude", fallback: false, hasEvidence: false },
  ];
  const gate = applyPanelGate(panelLanes, lanes, { readLedger: () => ledger(), panelRunId: PRID, invocationId: INV, packetSha: PACKET });
  assert.equal(gate.floor_pass, false);
  assert.notEqual(gate.floor.laneStatus && gate.floor.laneStatus.gpt, "pass");
});
test("the release lane attestation never attests a lane with it, and its stamps give no diversity", () => {
  const ca = require("../checks/cert-attest");
  const records = ledger();
  const sel = pv.selectPanelInvocation(records, { panelRunId: PRID, verify: verifyRecord });
  const LANES = [
    { laneId: "gpt", provider: "openai", tool_id: "codex" }, { laneId: "agy", provider: "antigravity", tool_id: "agy" }, { laneId: "claude", provider: "claude", tool_id: "claude" },
  ];
  for (const lane of LANES) {
    for (const profileName of pv.RECOGNIZED_PROFILES) {
      assert.equal(ca.attestLane(lane, records, { runId: PRID, sprintId: SPRINT, profileName, selection: sel }).attested, false, `${lane.laneId}/${profileName}`);
    }
  }
  assert.equal(sc.deriveDiversity(records.filter((r) => r.ok === true && r.fallback === false).map((r) => r.provider)), "claude-only", "the outcome adds no stamp: only the hunter's");
});
test("security-pass-count counts no pass from the outcome record and raises no claim warning", () => {
  const spc = require("../checks/security-pass-count");
  const withOutcome = spc.evaluateRuntime(ledger(), 2, null, ["antigravity", "openai"]);
  const without = spc.evaluateRuntime(ledger().filter((r) => !pv.isPanelOutcomeRecord(r)), 2, null, ["antigravity", "openai"]);
  assert.deepStrictEqual(withOutcome, without);
  assert.ok(!withOutcome.some((w) => /claim refused/.test(w)));
});
test("a verified liveness read never takes the outcome record as a live dispatch", () => {
  const { isVerifiedLivenessRecord } = require("./verified-liveness-read");
  assert.equal(verifyRecord(outcome()), true, "control: it is signed");
  assert.equal(isVerifiedLivenessRecord(outcome()), false);
});
test("the gauntlet check never puts a runner record in a role bucket or its diversity", () => {
  const res = verifyGauntlet({ roles: [pv.PANEL_OUTCOME_ROLE, pv.PANEL_START_ROLE], sprintId: SPRINT, since: at(-1000), records: ledger(), requireSignature: true, projectRoot: ON });
  assert.deepStrictEqual(res.roles.map((r) => r.status), ["no-record", "no-record"]);
  const live = sign({ role: "security-reviewer", provider: "openai", model: "m", ok: true, fallback: false, panel_run_id: PRID, sprint_id: SPRINT, completed_at: at(50), verdict: "pass" });
  const multi = verify([...ledger(), live], { requireMultiLabRoles: ["security-reviewer"] });
  assert.deepStrictEqual([row(multi).status, row(multi).diversity], ["single-lab", "single-lab"], "the outcome adds no Claude stamp to the run");
});
