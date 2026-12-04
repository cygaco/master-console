"use strict";
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const crypto = require("node:crypto");
require("../lib/hermetic-events-home").pin({ realRoot: path.resolve(__dirname, "..", ".."), prefix: "gco-ledger-events-" });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "gco-ledger-"));
require("../hooks/lib/mc-env").setEnv("ATTEST_SECRET_FILE", path.join(TMP, "secret"));
process.env.DISPATCH_LEDGER_DIR = path.join(TMP, "ledger-dir");
const { test } = require("node:test");
const assert = require("node:assert");
const rt = require("./epsilon-runtime");
const gp = require("./gauntlet-package");
const { verifyGauntlet } = require("../dispatch/gauntlet-verify");
const { signRecord } = require("../dispatch/attest-signing");
const pv = require("../dispatch/provenance-verifier");

const sha = (x) => crypto.createHash("sha256").update(x).digest("hex");
const sign = (o) => { const r = { ...o }; r.attest_sig = signRecord(r); return r; };
const SPRINT = "sprint-ledger";
const PRID = "panel-ledger-1";
const PACKET = sha("the security packet");
const INV = "pi-" + "9".repeat(32);
const HUNTER_ID = "d-hunter-ledger1";
const OUT_ID = "d-out-ledger0001";
const LABS = [{ dispatch_id: "d-lab-agy-ledger", provider: "antigravity" }, { dispatch_id: "d-lab-gpt-ledger", provider: "openai" }];
const LABEL = "pass — reviewed by Claude only — no second lab";

const project = (mc) => {
  const root = fs.mkdtempSync(path.join(TMP, "project-"));
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude", "manifest.json"), JSON.stringify(mc === undefined ? {} : { mc }));
  return root;
};
const ROLES = { "security-reviewer": { provider: "antigravity", model: "m", kind: "reviewer", binding_verdict: true, home: "engineering" } };
const REGISTRY = { rows: [{ role: "security-reviewer", step: "gauntlet", condition: "always", mode: "block", order: 40 }] };
const decision = () => ({
  package: "touchpoint",
  focused: { files: ["scripts/x.js"], tests: [] },
  touchpoint: { files: [] },
  trailer: { change: "bugfix", blast: "minor" },
  security: { hit: true, by: ["test"] },
  stages: [
    { stage: 1, name: "sanity", kind: "tests", files: ["scripts/x.test.js"], stop_on_fail: true },
    { stage: 4, name: "review", kind: "agents", stop_on_fail: true, roster: [{ role: "security-reviewer", passes: ["primary"], files: ["scripts/x.js"] }] },
  ],
});

function runStep(projectRoot) {
  const ledger = path.join(fs.mkdtempSync(path.join(TMP, "ledger-")), "dispatch-completions.jsonl");
  const t0 = Date.now();
  const iso = (ms) => new Date(t0 + ms).toISOString();
  const evidence_sha = sha("hunter bytes");
  const hunter = sign({
    dispatch_id: HUNTER_ID, role: "security_claude_hunter", provider: "claude", shape: "in-process-agent", ok: true, fallback: false, verdict: "pass",
    evidence_sha, packet_sha256: PACKET, output_digest: pv.hunterBindingDigest(PACKET, evidence_sha), panel_run_id: PRID, sprint_id: SPRINT, completed_at: iso(-60000),
  });
  fs.writeFileSync(ledger, JSON.stringify(hunter) + "\n");
  const spawn = (a, sprintId, o) => {
    const env = (o && o.env) || {};
    const gauntletRunId = Object.keys(env).filter((k) => /GAUNTLET_RUN_ID$/.test(k)).map((k) => env[k])[0];
    assert.match(String(gauntletRunId), /^g-[0-9a-f]{32}$/, "the step hands its gauntlet run id to the dispatch");
    const at = new Date().toISOString();
    const recs = [
      sign({
        role: pv.PANEL_START_ROLE, shape: pv.PANEL_START_SHAPE, dispatch_id: "d-start-ledger01", panel_run_id: PRID, sprint_id: SPRINT, gauntlet_run_id: gauntletRunId,
        started_at: at, completed_at: at, packet_sha256: PACKET, panel_invocation_id: INV, panel_lanes: LABS,
        panel_hunter_dispatch_ids: [HUNTER_ID], panel_outcome_dispatch_id: OUT_ID,
      }),
      ...LABS.map((l) => sign({
        dispatch_id: l.dispatch_id, role: "security-reviewer", provider: l.provider, tool_id: l.provider === "openai" ? "codex" : "agy", shape: "subprocess-cross-provider",
        ok: false, fallback: false, packet_sha256: PACKET, panel_run_id: PRID, sprint_id: SPRINT, gauntlet_run_id: gauntletRunId, started_at: at, completed_at: at,
      })),
      sign({
        run_id: null, phase_id: null, plan_item_id: null, sprint_id: SPRINT, dispatch_id: OUT_ID, panel_run_id: PRID, gauntlet_run_id: gauntletRunId,
        started_at: at, completed_at: at, packet_sha256: PACKET, panel_invocation_id: INV, verdict: "pass", hunter_dispatch_id: HUNTER_ID,
        signin_snapshot: { claude: true, openai: false, antigravity: false }, role: pv.PANEL_OUTCOME_ROLE, shape: pv.PANEL_OUTCOME_SHAPE,
      }),
    ];
    fs.appendFileSync(ledger, recs.map((r) => JSON.stringify(r)).join("\n") + "\n");
    return { spawned: true, ok: true, recorded: true, route: a.route, review_verdict: "pass" };
  };
  const verifies = [];
  const out = rt.conductGauntletStep({ unit_types: ["backend"], max_risk: "high", domains: [] }, SPRINT, decision(), {
    registry: REGISTRY, roles: ROLES, dispatch: true, logFn: () => {},
    run: () => ({ status: 0, stdout: "ok" }),
    spawn,
    claudeOnlyOptIn: () => false,
    verifyGauntlet: (args) => { const v = verifyGauntlet({ ...args, completionsFile: ledger, projectRoot }); verifies.push({ args, v }); return v; },
  });
  return { out, verifies };
}

test("an accepted Claude-only security review on a real signed ledger reaches the sprint step result with its label", () => {
  const { out, verifies } = runStep(project({ securityClaudeOnlyFallback: true }));
  assert.equal(verifies.length, 1, "the real gauntlet check ran once");
  assert.equal(verifies[0].args.requireSignature, true);
  assert.equal(out.halt_reason, null, JSON.stringify(out.verify));
  assert.equal(out.verify.ok, true);
  const sec = out.verify.roles.find((r) => r.role === "security-reviewer");
  assert.deepStrictEqual([sec.status, sec.satisfied, sec.label], ["claude-only", true, LABEL]);
  assert.deepStrictEqual(out.labels, [{ role: "security-reviewer", text: LABEL, counted: true, dispatch_id: OUT_ID, hunter_dispatch_id: HUNTER_ID }]);
  const { gaps, satisfied } = gp.stageRecordGaps(decision(), { stages: { 1: { ok: true } }, roles: { "security-reviewer": { satisfied: sec.satisfied, status: sec.status, label: sec.label } } }, { evidence: () => ({ ok: true, by: "ran" }) });
  assert.deepStrictEqual(gaps, []);
  assert.strictEqual(satisfied.find((s) => s.stage === 4).by, `completion records: security-reviewer — security-reviewer: ${LABEL}`);
  for (const text of [sec.label, ...out.labels.map((l) => l.text)]) assert.ok(!/multi-lab/i.test(text), text);
});

test("the same ledger with the project's opt-in off leaves the security role unsatisfied, with the reason", () => {
  const { out } = runStep(project(undefined));
  assert.notEqual(out.halt_reason, null);
  assert.equal(out.verify.ok, false);
  const sec = out.verify.roles.find((r) => r.role === "security-reviewer");
  assert.deepStrictEqual([sec.status, sec.satisfied], ["claude-only-refused", false]);
  assert.match(sec.reason, /has not switched on the Claude-only fallback \(mc\.securityClaudeOnlyFallback in \.claude\/manifest\.json\)/);
  assert.deepStrictEqual(out.labels, []);
});
