"use strict";
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const crypto = require("node:crypto");
require("../lib/hermetic-events-home").pin({ realRoot: path.resolve(__dirname, "..", ".."), prefix: "gv-close-binding-events-" });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "gv-close-binding-"));
const mcEnv = require("../hooks/lib/mc-env");
mcEnv.setEnv("ATTEST_SECRET_FILE", path.join(TMP, "secret"));
mcEnv.setEnv("PANEL_RUN_ID", null);
mcEnv.setEnv("GAUNTLET_RUN_ID", null);
process.env.DISPATCH_LEDGER_DIR = path.join(TMP, "ledger-default");
const { test, after } = require("node:test");
const assert = require("node:assert");
const agent = require("../dispatch-agent");
const { verifyGauntlet } = require("./gauntlet-verify");
const { signRecord } = require("./attest-signing");
const pv = require("./provenance-verifier");
const gp = require("../sprint/gauntlet-package");

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const ROOT = path.resolve(__dirname, "..", "..");
const HEAD = require("./git-head").readGitHead(agent.AGENT_ROOT);
const OTHER = HEAD && HEAD[0] === "a" ? "b".repeat(HEAD.length) : "a".repeat((HEAD && HEAD.length) || 40);
const SPRINT = "sprint-close-binding";
const sha = (x) => crypto.createHash("sha256").update(x).digest("hex");
const PACKET = sha("the security packet");
let seq = 0;
const id = (tag) => `d-${tag}-${(++seq).toString(16).padStart(6, "0")}`;
const inv = () => "pi-" + crypto.randomBytes(16).toString("hex");
const SECURITY = "security-reviewer";

function freshLedger() {
  process.env.DISPATCH_LEDGER_DIR = fs.mkdtempSync(path.join(TMP, "ledger-"));
  return agent.completionsLedgerFile();
}
function write(panelRunId, rec, opts) {
  mcEnv.setEnv("PANEL_RUN_ID", panelRunId);
  try {
    agent.recordCompletion(rec, opts);
  } finally {
    mcEnv.setEnv("PANEL_RUN_ID", null);
  }
}
function signed(panelRunId, rec, head) {
  const r = { ...rec, panel_run_id: panelRunId, code_sha: head, gauntlet_run_id: null };
  r.attest_sig = signRecord(r);
  fs.appendFileSync(agent.completionsLedgerFile(), JSON.stringify(r) + "\n");
}

function panelRun({ head = HEAD, labs, hunterVerdict = "pass", nameHunter = true, writeStart = true, outcome = null, t0 = Date.now() - 5 * 60000 }) {
  const prid = `panel-${crypto.randomBytes(6).toString("hex")}`;
  const put = (rec, opts) => (head === HEAD ? write(prid, rec, opts) : signed(prid, rec, head));
  const iso = (ms) => new Date(t0 + ms).toISOString();
  const hunterId = id("hunter");
  const evidence_sha = sha(`hunter bytes ${prid}`);
  if (hunterVerdict) {
    put({
      dispatch_id: hunterId, role: pv.HUNTER_ROLE, provider: "claude", shape: pv.IN_PROCESS_SHAPE, ok: true, fallback: false, verdict: hunterVerdict,
      evidence_sha, packet_sha256: PACKET, output_digest: pv.hunterBindingDigest(PACKET, evidence_sha), sprint_id: SPRINT,
      started_at: iso(-60000), completed_at: iso(-60000),
    });
  }
  const lanes = labs.map((l) => ({ dispatch_id: id(`lab-${l.provider}`), provider: l.provider }));
  const invocation = inv();
  const outcomeId = id("outcome");
  if (writeStart) {
    put({
      role: pv.PANEL_START_ROLE, shape: pv.PANEL_START_SHAPE, dispatch_id: id("start"), sprint_id: SPRINT, started_at: iso(0), completed_at: iso(0),
      packet_sha256: PACKET, panel_invocation_id: invocation, panel_lanes: lanes, panel_hunter_dispatch_ids: nameHunter && hunterVerdict ? [hunterId] : [],
      panel_outcome_dispatch_id: outcomeId,
    });
  }
  labs.forEach((l, i) => {
    if (l.record === false) return;
    const ok = l.ok !== false;
    const verdict = l.verdict === undefined ? "pass" : l.verdict;
    const output = JSON.stringify({ verdict });
    const rec = {
      dispatch_id: lanes[i].dispatch_id, role: SECURITY, provider: l.provider, tool_id: l.provider === "openai" ? "codex" : "agy",
      shape: pv.CROSS_PROVIDER_SHAPE, ok, fallback: false, cmdline_checksum: "sha256:cmd", packet_sha256: PACKET, sprint_id: SPRINT,
      started_at: iso(1000 + i), completed_at: iso(2000 + i),
    };
    if (head === HEAD) write(prid, rec, ok ? { reviewOutput: output } : {});
    else signed(prid, { ...rec, ...(ok ? { verdict, output_digest: "sha256:" + sha(output).slice(0, 32) } : { verdict: null }) }, head);
  });
  if (outcome) {
    put({
      sprint_id: SPRINT, dispatch_id: outcomeId, started_at: iso(0), completed_at: iso(3000), packet_sha256: PACKET, panel_invocation_id: invocation,
      verdict: outcome.verdict || "pass", hunter_dispatch_id: hunterId, signin_snapshot: { claude: true, openai: false, antigravity: false },
      role: pv.PANEL_OUTCOME_ROLE, shape: pv.PANEL_OUTCOME_SHAPE,
    });
  }
  return prid;
}

function project(optIn) {
  const root = fs.mkdtempSync(path.join(TMP, "project-"));
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude", "manifest.json"), JSON.stringify(optIn ? { mc: { securityClaudeOnlyFallback: true } } : {}));
  return root;
}

function close(ledger, { head = HEAD, reviewHead, projectRoot } = {}) {
  const prior = { ts: new Date(Date.now() - 30 * 60000).toISOString(), data: { sprint: SPRINT, head } };
  const asked = [];
  const out = gp.closeStageRecords(prior, { sprint: SPRINT, root: ROOT, ...(reviewHead ? { reviewHead } : {}) }, {
    verifyGauntlet: (args) => {
      asked.push(args);
      return verifyGauntlet({ ...args, completionsFile: ledger, ...(projectRoot ? { projectRoot } : {}) });
    },
  });
  const row = out.verify.roles.find((r) => r.role === SECURITY);
  return { row, out, asked };
}

const TWO_LABS = [{ provider: "openai" }, { provider: "antigravity" }];

test("setup: this checkout has a readable HEAD for the writer to stamp", () => {
  assert.match(String(HEAD), /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "the writer stamps code_sha from this HEAD");
  assert.notStrictEqual(OTHER, HEAD);
});

test("(a) a signed security pass of the same sprint but another head, inside the window, does NOT satisfy the close", () => {
  const ledger = freshLedger();
  panelRun({ head: OTHER, labs: TWO_LABS });
  const { row } = close(ledger);
  assert.strictEqual(row.satisfied, false, JSON.stringify(row));
  assert.match(String(row.reason), /another commit than the head being closed/);
});

test("(b) a pass with no runner start record does NOT satisfy the close", () => {
  const ledger = freshLedger();
  panelRun({ labs: [{ provider: "openai" }], writeStart: false });
  const { row } = close(ledger);
  assert.strictEqual(row.satisfied, false, JSON.stringify(row));
  assert.match(String(row.reason), /no start record from the runner/);
});

test("(b2) a pass that names no panel run does NOT satisfy the close", () => {
  const ledger = freshLedger();
  const output = JSON.stringify({ verdict: "pass" });
  const at = new Date(Date.now() - 60000).toISOString();
  write(null, {
    dispatch_id: id("lab-alone"), role: SECURITY, provider: "openai", tool_id: "codex", shape: pv.CROSS_PROVIDER_SHAPE, ok: true, fallback: false,
    cmdline_checksum: "sha256:cmd", packet_sha256: PACKET, sprint_id: SPRINT, started_at: at, completed_at: at,
  }, { reviewOutput: output });
  const { row } = close(ledger);
  assert.strictEqual(row.satisfied, false, JSON.stringify(row));
  assert.match(String(row.reason), /names no panel run/);
});

test("(c) one lab's pass while another lab of the same run failed does NOT satisfy the close", () => {
  const ledger = freshLedger();
  panelRun({ labs: [{ provider: "openai" }, { provider: "antigravity", verdict: "fail" }] });
  const { row } = close(ledger);
  assert.strictEqual(row.satisfied, false, JSON.stringify(row));
  assert.match(String(row.reason), /antigravity lab's review does not count/);
});

test("(c2) one lab's pass while another named lane has no record does NOT satisfy the close", () => {
  const ledger = freshLedger();
  panelRun({ labs: [{ provider: "openai" }, { provider: "antigravity", record: false }] });
  const { row } = close(ledger);
  assert.strictEqual(row.satisfied, false, JSON.stringify(row));
  assert.match(String(row.reason), /no record of its lab lane/);
});

test("(c3) every lab passing while the hunter the start names failed does NOT satisfy the close", () => {
  const ledger = freshLedger();
  panelRun({ labs: TWO_LABS, hunterVerdict: "fail" });
  const { row } = close(ledger);
  assert.strictEqual(row.satisfied, false, JSON.stringify(row));
  assert.match(String(row.reason), /hunter record of this run and packet says fail/);
});

test("(d) a proper run at this head (start + every named lab lane passing + the hunter) satisfies the close", () => {
  const ledger = freshLedger();
  panelRun({ labs: TWO_LABS });
  const { row, asked } = close(ledger);
  assert.strictEqual(asked.length, 1);
  assert.strictEqual(asked[0].requireSignature, true);
  assert.deepStrictEqual([row.status, row.satisfied], ["ran", true], JSON.stringify(row));
});

test("(d2) an older head's pass beside a proper run at this head: the close counts this head's run", () => {
  const ledger = freshLedger();
  panelRun({ head: OTHER, labs: TWO_LABS });
  panelRun({ labs: TWO_LABS });
  const { row } = close(ledger);
  assert.deepStrictEqual([row.status, row.satisfied], ["ran", true], JSON.stringify(row));
  assert.strictEqual(row.record.code_sha, HEAD);
});

test("(e) a close that names no head counts no security pass", () => {
  const ledger = freshLedger();
  panelRun({ labs: TWO_LABS });
  const { row } = close(ledger, { head: null });
  assert.strictEqual(row.satisfied, false, JSON.stringify(row));
  assert.match(String(row.reason), /names no commit/);
});

test("(e2) a symbolic close head (HEAD) is resolved to its commit and binds", () => {
  const ledger = freshLedger();
  panelRun({ labs: TWO_LABS });
  const { row, asked } = close(ledger, { head: "HEAD" });
  assert.strictEqual(asked[0].securityHead, HEAD);
  assert.deepStrictEqual([row.status, row.satisfied], ["ran", true], JSON.stringify(row));
});

const PASS_REPLY = '```json\n{"verdict":"pass"}\n```';
test("(e3) other roles are judged as before: the close's head binding does not touch them", () => {
  const ledger = freshLedger();
  const at = new Date(Date.now() - 60000).toISOString();
  write(null, { dispatch_id: id("qa"), role: "qa-reviewer", provider: "openai", ok: true, fallback: false, sprint_id: SPRINT, started_at: at, completed_at: at }, { reviewOutput: PASS_REPLY });
  const { out } = close(ledger, { head: null });
  const qa = out.verify.roles.find((r) => r.role === "qa-reviewer");
  assert.deepStrictEqual([qa.status, qa.satisfied], ["ran", true], JSON.stringify(qa));
});

test("(f) an accepted Claude-only result of another head does NOT satisfy the close; the same at this head does", () => {
  const dead = [{ provider: "openai", ok: false }, { provider: "antigravity", ok: false }];
  const optIn = project(true);
  const ledgerOther = freshLedger();
  panelRun({ head: OTHER, labs: dead, outcome: { verdict: "pass" } });
  const other = close(ledgerOther, { projectRoot: optIn }).row;
  assert.strictEqual(other.satisfied, false, JSON.stringify(other));
  assert.match(String(other.reason), /another commit than the head being closed/);
  const ledgerHere = freshLedger();
  panelRun({ labs: dead, outcome: { verdict: "pass" } });
  const here = close(ledgerHere, { projectRoot: optIn }).row;
  assert.deepStrictEqual([here.status, here.satisfied], ["claude-only", true], JSON.stringify(here));
});
