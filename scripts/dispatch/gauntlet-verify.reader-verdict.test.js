"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { test, after } = require("node:test");
const assert = require("node:assert");
const mcEnv = require("../hooks/lib/mc-env");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "reader-verdict-gate-"));
mcEnv.setEnv("ATTEST_SECRET_FILE", path.join(TMP, "secret"));
process.env.DISPATCH_LEDGER_DIR = path.join(TMP, "ledger");
const { recordCompletion } = require("../dispatch-agent");
const { signRecord } = require("./attest-signing");
const { verifyGauntlet, readCompletions } = require("./gauntlet-verify");
const rv = require("./reader-verdict");
const rt = require("../sprint/epsilon-runtime");

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const FIX = path.join(__dirname, "fixtures", "reader-replies");
const RUN = "g-" + "a".repeat(32);
const OTHER_RUN = "g-" + "b".repeat(32);
const SPRINT = "SP-READER-GATE";
const LEDGER = path.join(TMP, "ledger", "dispatch-completions.jsonl");
const fence = (o) => "```json\n" + JSON.stringify(o, null, 2) + "\n```";
const withNonce = (role, run, o) => ({ ...o, nonce: rv.readerNonce(run, role) });

let n = 0;
function resetLedger() {
  fs.rmSync(path.dirname(LEDGER), { recursive: true, force: true });
}
const baseRecord = (role, o = {}) => ({
  dispatch_id: `d-reader-${(0x20000000 + ++n).toString(16)}`, role, provider: "claude", model: "m", tool_id: "claude",
  shape: "in-process-agent", started_at: new Date().toISOString(), completed_at: new Date().toISOString(),
  cmdline_checksum: "c", fallback: false, ok: true, sprint_id: SPRINT, ...o,
});
function writeCli(role, output, { run = RUN, record = {} } = {}) {
  const snap = mcEnv.snapshotEnv("GAUNTLET_RUN_ID");
  mcEnv.setEnv("GAUNTLET_RUN_ID", run);
  try { recordCompletion(baseRecord(role, record), { reviewOutput: output }); } finally { mcEnv.restoreEnv(snap); }
}
function writeInProcess(role, text, { run = RUN, record = {} } = {}) {
  const file = path.join(TMP, `evidence-${++n}.txt`);
  fs.writeFileSync(file, text);
  const snap = mcEnv.snapshotEnv("GAUNTLET_RUN_ID");
  mcEnv.setEnv("GAUNTLET_RUN_ID", run);
  try {
    return rt.recordInProcessCompletion({ role, provider: "claude", route: rt.ROUTE.CLAUDE_AGENT, step: "gauntlet" }, SPRINT, { evidenceFile: file, ...record });
  } finally { mcEnv.restoreEnv(snap); }
}
const lastRecord = () => readCompletions(LEDGER).records.pop();
const check = (roles, extra = {}) =>
  verifyGauntlet({ roles, sprintId: SPRINT, gauntletRunId: RUN, since: Date.now() - 120000, completionsFile: LEDGER, requireSignature: true, ...extra });
const row = (res, role) => res.roles.find((r) => r.role === role);

test("a caller's verdict 'pass' on a FAIL reply is dropped: the record says fail (CLI route)", () => {
  resetLedger();
  const fail = fence(withNonce("backend-reviewer", RUN, { verdict: "FAIL", blocking_issues: ["a defect"] }));
  writeCli("backend-reviewer", fail, { record: { verdict: "pass" } });
  assert.strictEqual(lastRecord().verdict, "fail");
});
test("a caller's verdict 'pass' on a FAIL reply is dropped: the record says fail (in-process route)", () => {
  resetLedger();
  const fail = "REVIEWED S b..h\n" + fence(withNonce("qa-reviewer", RUN, { verdict: "fail" }));
  writeInProcess("qa-reviewer", fail, { record: { verdict: "pass" } });
  assert.strictEqual(lastRecord().verdict, "fail");
});
test("a reply with no final block records a null verdict with a reason (both routes)", () => {
  resetLedger();
  writeCli("backend-reviewer", "REVIEWED S b..h\nverdict: pass\nAll good.");
  assert.strictEqual(lastRecord().verdict, null);
  assert.match(lastRecord().verdict_reason, /no final json block/);
  writeInProcess("qa-reviewer", "REVIEWED S b..h\nverdict: pass\nAll good.");
  assert.strictEqual(lastRecord().verdict, null);
});
test("the right nonce with pass records pass; another run's or another role's nonce records null", () => {
  resetLedger();
  writeInProcess("backend-reviewer", fence(withNonce("backend-reviewer", RUN, { verdict: "pass" })));
  assert.strictEqual(lastRecord().verdict, "pass");
  writeInProcess("backend-reviewer", fence(withNonce("backend-reviewer", OTHER_RUN, { verdict: "pass" })));
  assert.strictEqual(lastRecord().verdict, null);
  assert.strictEqual(lastRecord().verdict_reason, rv.NOT_NONCE_REASON);
  writeInProcess("backend-reviewer", fence(withNonce("qa-reviewer", RUN, { verdict: "pass" })));
  assert.strictEqual(lastRecord().verdict, null);
  writeInProcess("backend-reviewer", fence({ verdict: "pass" }));
  assert.strictEqual(lastRecord().verdict, null);
});
test("the signed record's verdict cannot be flipped after the fact", () => {
  resetLedger();
  writeInProcess("backend-reviewer", fence(withNonce("backend-reviewer", RUN, { verdict: "fail" })));
  const rec = lastRecord();
  fs.writeFileSync(LEDGER, JSON.stringify({ ...rec, verdict: "pass" }) + "\n");
  const res = check(["backend-reviewer"]);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(row(res, "backend-reviewer").satisfied, false);
});
test("the hunter's own verdict handling is unchanged (whole-file JSON, 'error' when unreadable)", () => {
  resetLedger();
  const packet = path.join(TMP, "packet.txt");
  fs.writeFileSync(packet, "packet");
  const run = (text) => {
    const file = path.join(TMP, `hunter-${++n}.json`);
    fs.writeFileSync(file, text);
    return rt.recordInProcessCompletion({ role: "security_claude_hunter", provider: "claude", route: rt.ROUTE.CLAUDE_AGENT, step: "gauntlet" }, SPRINT, { evidenceFile: file, packetFile: packet });
  };
  run('{"verdict":"warn"}');
  assert.strictEqual(lastRecord().verdict, "warn");
  run("not json at all");
  assert.strictEqual(lastRecord().verdict, "error");
});

const cases = [
  ["a FAIL reader", fence(withNonce("backend-reviewer", RUN, { verdict: "FAIL" })), /backend-reviewer answered FAIL/],
  ["a reader with no verdict", "REVIEWED S b..h\nlooks fine", /backend-reviewer's verdict could not be read: .*no final json block/],
  ["a reader with a malformed verdict", fence(withNonce("backend-reviewer", RUN, { verdict: "maybe" })), /could not be read/],
  ["a reader answering not_applicable", fence(withNonce("backend-reviewer", RUN, { verdict: "not_applicable" })), /not_applicable/],
];
for (const [name, text, why] of cases) {
  test(`${name} makes the gauntlet check fail, with the reader named`, () => {
    resetLedger();
    writeInProcess("backend-reviewer", text);
    const res = check(["backend-reviewer"]);
    assert.strictEqual(res.ok, false);
    const r = row(res, "backend-reviewer");
    assert.strictEqual(r.status, "not-passed");
    assert.strictEqual(r.satisfied, false);
    assert.match(r.reason, why);
  });
}
test("a caller-supplied pass on a FAIL reply still holds in the gauntlet check", () => {
  resetLedger();
  writeCli("qa-reviewer", fence(withNonce("qa-reviewer", RUN, { verdict: "fail" })), { record: { verdict: "pass" } });
  const res = check(["qa-reviewer"]);
  assert.strictEqual(res.ok, false);
  assert.match(row(res, "qa-reviewer").reason, /qa-reviewer answered FAIL/);
});
test("pass and warn replies are counted", () => {
  for (const v of ["pass", "warn"]) {
    resetLedger();
    writeInProcess("backend-reviewer", fence(withNonce("backend-reviewer", RUN, { verdict: v })));
    const res = check(["backend-reviewer"]);
    assert.strictEqual(res.ok, true, v);
    assert.strictEqual(row(res, "backend-reviewer").status, "ran");
  }
});
test("every blocking reader row is held on a FAIL, and the report-only designer is not", () => {
  for (const role of ["frontend-reviewer", "backend-reviewer", "qa-reviewer", "visual-review"]) {
    resetLedger();
    writeInProcess(role, fence(withNonce(role, RUN, { verdict: "fail" })));
    assert.strictEqual(check([role]).ok, false, role);
  }
  resetLedger();
  writeInProcess("design-quality", fence({ verdict: "fail" }));
  assert.strictEqual(check(["design-quality"]).ok, true);
});
test("a signed record from before readers carried a verdict is held, not counted", () => {
  resetLedger();
  const r = baseRecord("backend-reviewer", { gauntlet_run_id: RUN, panel_run_id: null, code_sha: null });
  fs.mkdirSync(path.dirname(LEDGER), { recursive: true });
  fs.writeFileSync(LEDGER, JSON.stringify({ ...r, attest_sig: signRecord(r) }) + "\n");
  const res = check(["backend-reviewer"]);
  assert.strictEqual(res.ok, false);
  assert.match(row(res, "backend-reviewer").reason, /verdict was not recorded/);
});
test("a held reader is shown with its reason, not as ran, in the text output", () => {
  resetLedger();
  writeInProcess("backend-reviewer", fence(withNonce("backend-reviewer", RUN, { verdict: "fail" })));
  const { spawnSync } = require("child_process");
  const out = spawnSync(process.execPath, [path.join(__dirname, "gauntlet-verify.js"), "--roles", "backend-reviewer", "--run", SPRINT, "--gauntlet-run", RUN, "--since", new Date(Date.now() - 120000).toISOString(), "--completions", LEDGER], {
    encoding: "utf8", env: { ...process.env, DISPATCH_LEDGER_DIR: path.dirname(LEDGER), ATTEST_SECRET_FILE: path.join(TMP, "secret"), CLAUDE_PROJECT_DIR: path.join(TMP, "proj") },
  });
  assert.notStrictEqual(out.status, 0);
  assert.match(out.stdout, /backend-reviewer answered FAIL/);
  assert.doesNotMatch(out.stdout, /ok\s+backend-reviewer\s+ran/);
});
test("when the hook-points registry cannot be read every binding reviewer is still held on a FAIL", () => {
  resetLedger();
  writeInProcess("design-quality", fence({ verdict: "fail" }));
  const res = check(["design-quality"], { readerRoleSeams: { hookPointsFile: path.join(TMP, "missing.json") } });
  assert.strictEqual(res.ok, false);
});
test("the security review is judged as before: a signed fail is not-passed, a pass is ran", () => {
  resetLedger();
  const lab = (verdict) => {
    const r = baseRecord("security-reviewer", { provider: "openai", tool_id: "codex", shape: "subprocess-cross-provider", gauntlet_run_id: RUN, verdict, output_digest: "sha256:x" });
    return { ...r, attest_sig: signRecord(r) };
  };
  fs.mkdirSync(path.dirname(LEDGER), { recursive: true });
  fs.writeFileSync(LEDGER, JSON.stringify(lab("fail")) + "\n");
  assert.strictEqual(row(check(["security-reviewer"]), "security-reviewer").status, "not-passed");
  fs.writeFileSync(LEDGER, JSON.stringify(lab("pass")) + "\n");
  assert.strictEqual(row(check(["security-reviewer"]), "security-reviewer").status, "ran");
});

const reply = (verdict) => fence(withNonce("backend-reviewer", RUN, { verdict }));
const mixes = [
  ["a primary FAIL and a fallback PASS", [["fail", false], ["pass", true]]],
  ["a fallback FAIL and a primary PASS", [["pass", false], ["fail", true]]],
  ["an earlier PASS and a later FAIL", [["pass", false], ["fail", false]]],
  ["an earlier FAIL and a later PASS", [["fail", false], ["pass", false]]],
  ["a PASS and an unreadable fallback", [["pass", false], ["maybe", true]]],
];
for (const [name, records] of mixes) {
  test(`${name} holds the reader`, () => {
    resetLedger();
    for (const [v, fallback] of records) writeCli("backend-reviewer", reply(v), { record: { fallback } });
    const res = check(["backend-reviewer"]);
    assert.strictEqual(res.ok, false);
    const r = row(res, "backend-reviewer");
    assert.strictEqual(r.status, "not-passed");
    assert.strictEqual(r.satisfied, false);
    assert.match(r.reason, records.some(([v]) => v === "fail") ? /answered FAIL/ : /could not be read/);
  });
}
test("a signed unfinished record that says FAIL holds over a later pass; one with no verdict does not", () => {
  resetLedger();
  writeCli("backend-reviewer", reply("fail"), { record: { ok: false } });
  writeCli("backend-reviewer", reply("pass"));
  assert.strictEqual(check(["backend-reviewer"]).ok, false);
  resetLedger();
  writeCli("backend-reviewer", "", { record: { ok: false } });
  writeCli("backend-reviewer", reply("pass"));
  assert.strictEqual(check(["backend-reviewer"]).ok, true);
});
test("two PASS records are counted", () => {
  resetLedger();
  writeCli("backend-reviewer", reply("pass"));
  writeCli("backend-reviewer", reply("pass"), { record: { fallback: true } });
  const res = check(["backend-reviewer"]);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(row(res, "backend-reviewer").status, "ran");
});

test("a writer whose hook-points read is empty still records the reply's verdict, not the caller's", () => {
  const { PATHS } = require("../hooks/lib/paths");
  const real = PATHS.sprintHookPoints;
  const empty = path.join(TMP, "no-rows.json");
  fs.writeFileSync(empty, JSON.stringify({ rows: [] }));
  PATHS.sprintHookPoints = empty;
  try {
    assert.strictEqual(rv.readerRoles().size, 0, "the read really is empty");
    resetLedger();
    writeCli("backend-reviewer", reply("fail"), { record: { verdict: "pass" } });
    assert.strictEqual(lastRecord().verdict, "fail");
    writeInProcess("backend-reviewer", reply("fail"));
    assert.strictEqual(lastRecord().verdict, "fail");
  } finally { PATHS.sprintHookPoints = real; }
});
test("recordAgentDispatch never stores a caller's verdict for a reader", () => {
  const agent = { role: "backend-reviewer", provider: "claude", route: rt.ROUTE.CLAUDE_AGENT, step: "gauntlet" };
  const snap = mcEnv.snapshotEnv("GAUNTLET_RUN_ID");
  mcEnv.setEnv("GAUNTLET_RUN_ID", RUN);
  try {
    resetLedger();
    rt.recordAgentDispatch(agent, SPRINT, { ok: true, verdict: "pass", reviewOutput: reply("fail") });
    assert.strictEqual(lastRecord().verdict, "fail");
    rt.recordAgentDispatch(agent, SPRINT, { ok: true, verdict: "pass" });
    assert.strictEqual(lastRecord().verdict, null);
  } finally { mcEnv.restoreEnv(snap); }
});
test("the writers' reader set covers every binding reader and everything a check gates, and no security role", () => {
  const set = rv.writerReaderRoles();
  const roles = require("./registry-roles").loadRoles();
  const security = ["security-reviewer", "security_claude_hunter"];
  for (const [r, v] of Object.entries(roles)) if (v.binding_verdict === true && !security.includes(r)) assert.ok(set.has(r), r);
  for (const r of rv.readerRoles()) assert.ok(set.has(r), r);
  for (const r of rv.readerRoles({ hookPointsFile: path.join(TMP, "absent.json") })) assert.ok(set.has(r), r);
  for (const r of security) assert.ok(!set.has(r), r);
  const unreadableRegistry = rv.writerReaderRoles({ roles: null, loadRoles: () => { throw new Error("unreadable"); } });
  assert.ok(unreadableRegistry.has("backend-reviewer"));
});

test("a satisfied reader is shown by its latest accepted record, so a later warn's findings are listed", () => {
  const at = (s) => new Date(Date.now() - s * 1000).toISOString();
  const warn = fence(withNonce("backend-reviewer", RUN, { verdict: "warn", findings: ["a later note"] }));
  for (const [first, second] of [[false, false], [false, true], [true, true]]) {
    for (const reversed of [false, true]) {
      resetLedger();
      const writes = [
        () => writeCli("backend-reviewer", reply("pass"), { record: { fallback: first, completed_at: at(30) } }),
        () => writeCli("backend-reviewer", warn, { record: { fallback: second, completed_at: at(10) } }),
      ];
      for (const w of reversed ? writes.reverse() : writes) w();
      const r = row(check(["backend-reviewer"]), "backend-reviewer");
      assert.strictEqual(r.satisfied, true);
      assert.strictEqual(r.record.verdict, "warn", `fallback ${first}/${second}, reversed ${reversed}`);
      assert.deepStrictEqual(r.record.verdict_findings, ["a later note"]);
    }
  }
});
