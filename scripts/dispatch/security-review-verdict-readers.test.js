#!/usr/bin/env node
"use strict";
const assert = require("assert");
const cp = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const mcEnv = require("../hooks/lib/mc-env");
const SECRET = path.join(os.tmpdir(), `attest-secret-verdict-readers-${process.pid}-${Date.now()}`);
mcEnv.setEnv("ATTEST_SECRET_FILE", SECRET);
const { signRecord, verifyRecord } = require("./attest-signing");
const sc = require("./security-choice");
const { verifyGauntlet } = require("./gauntlet-verify");

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failures.push(`${name}: ${e.message}`); }
}

const NOW = new Date().toISOString();
const SINCE = Date.now() - 60_000;
let seq = 0;
const unsignedLab = (o = {}) => ({
  dispatch_id: `d-lab-${(0x10000000 + ++seq).toString(16)}`, role: "security-reviewer", provider: "openai", model: "m",
  tool_id: "codex", shape: "subprocess-cross-provider", ok: true, fallback: false, completed_at: NOW, cmdline_checksum: "c",
  output_digest: "sha256:out", ...o,
});
const signed = (r) => ({ ...r, attest_sig: signRecord(r) });
const lab = (o) => signed(unsignedLab(o));
const oldLab = (o = {}) => { const r = unsignedLab(o); delete r.verdict; return signed(r); };
const judge = (r) => sc.judgeClaudeOnlyOutcome(r, [], { verify: verifyRecord });
const check = (records, extra = {}) => verifyGauntlet({ roles: ["security-reviewer"], since: SINCE, records, requireSignature: true, ...extra });
const row = (res) => res.roles[0];

const NOT_RECORDED = "the review ran; its verdict was not recorded";
const UNREADABLE = "the review ran but gave no verdict that could be read";

test("a signed pass or warn is a pass, with no label", () => {
  for (const v of ["pass", "warn"]) {
    const j = judge(lab({ verdict: v }));
    assert.deepStrictEqual([j.accept, j.kind, j.verdict, j.label, j.reason], [true, "lab-pass", v, null, null], v);
  }
});
test("a signed fail, an unreadable verdict and an older record without one are not a pass, each with its reason", () => {
  assert.deepStrictEqual([judge(lab({ verdict: "fail" })).accept, judge(lab({ verdict: "fail" })).reason], [false, 'the review ran and its verdict is "fail"']);
  assert.deepStrictEqual([judge(lab({ verdict: null })).accept, judge(lab({ verdict: null })).reason], [false, UNREADABLE]);
  assert.deepStrictEqual([judge(lab({ verdict: "error" })).accept, judge(lab({ verdict: "error" })).reason], [false, 'the review ran and its verdict is "error"']);
  const old = oldLab();
  assert.equal(verifyRecord(old), true, "control: the older record still verifies");
  assert.deepStrictEqual([judge(old).accept, judge(old).kind, judge(old).reason], [false, "not-passed", NOT_RECORDED]);
});
test("an unsigned, edited, unfinished or fell-back review is not a pass", () => {
  assert.equal(judge(lab({ verdict: "pass" })).accept, true, "control");
  assert.equal(judge(unsignedLab({ verdict: "pass" })).kind, "unsigned");
  assert.equal(judge({ ...lab({ verdict: "fail" }), verdict: "pass" }).kind, "unsigned", "a signed fail edited to pass");
  const { verdict, ...removed } = lab({ verdict: "pass" });
  void verdict;
  assert.equal(judge(removed).kind, "unsigned", "a new record with its verdict removed");
  assert.equal(judge(lab({ verdict: "pass", ok: false })).reason, "the review did not finish");
  assert.equal(judge(lab({ verdict: "pass", fallback: true })).accept, false);
});
test("the old name of the security review is judged by the same rule", () => {
  assert.equal(judge(lab({ role: "redteam", verdict: "pass" })).accept, true);
  assert.equal(judge(oldLab({ role: "redteam" })).reason, NOT_RECORDED);
});

test("the gauntlet check counts a signed pass or warn as ran", () => {
  for (const v of ["pass", "warn"]) {
    const res = check([lab({ verdict: v })]);
    assert.deepStrictEqual([res.ok, row(res).status, row(res).satisfied], [true, "ran", true], v);
  }
});
test("the gauntlet check does not count a signed fail, and says why", () => {
  const res = check([lab({ verdict: "fail" })]);
  assert.deepStrictEqual([res.ok, row(res).status, row(res).satisfied], [false, "not-passed", false]);
  assert.equal(row(res).reason, 'the review ran and its verdict is "fail"');
  assert.deepStrictEqual(res.missingRoles, ["security-reviewer"]);
});
test("the gauntlet check does not count a review that gave no readable verdict", () => {
  const res = check([lab({ verdict: null })]);
  assert.deepStrictEqual([res.ok, row(res).status, row(res).reason], [false, "not-passed", UNREADABLE]);
});
test("the gauntlet check does not count an older record without the field: it ran, its verdict was not recorded", () => {
  const old = oldLab();
  assert.equal(verifyRecord(old), true, "control: the older record still verifies");
  const res = check([old]);
  assert.deepStrictEqual([res.ok, row(res).status, row(res).reason, row(res).record], [false, "not-passed", NOT_RECORDED, old]);
});
test("a signed fail edited to pass is refused as unsigned", () => {
  const res = check([{ ...lab({ verdict: "fail" }), verdict: "pass" }]);
  assert.deepStrictEqual([res.ok, row(res).status], [false, "unsigned"]);
});
test("a later review that passed counts beside earlier reviews that did not (each is its own panel run)", () => {
  const res = check([lab({ verdict: "fail", panel_run_id: "p-first" }), oldLab({ panel_run_id: "p-older" }), lab({ verdict: "pass", panel_run_id: "p-again" })]);
  assert.deepStrictEqual([res.ok, row(res).status, row(res).record.verdict], [true, "ran", "pass"]);
});
test("without the signature requirement the rule still reads the verdict", () => {
  const res = verifyGauntlet({ roles: ["security-reviewer"], since: SINCE, records: [unsignedLab({ verdict: "fail" })] });
  assert.deepStrictEqual([res.ok, row(res).status], [false, "not-passed"]);
  assert.equal(verifyGauntlet({ roles: ["security-reviewer"], since: SINCE, records: [unsignedLab({ verdict: "pass" })] }).ok, true);
});
test("another role's record is counted as before, verdict or not", () => {
  const res = verifyGauntlet({ roles: ["design-quality"], since: SINCE, records: [signed({ ...unsignedLab(), role: "design-quality" })], requireSignature: true });
  assert.deepStrictEqual([res.ok, row(res).status], [true, "ran"]);
});
test("the gauntlet check's printed row says why in plain words", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-verdict-readers-"));
  try {
    const file = path.join(dir, "ledger.jsonl");
    fs.writeFileSync(file, JSON.stringify(oldLab()) + "\n");
    const env = { ...process.env };
    delete env.CLAUDE_PROJECT_DIR;
    const r = cp.spawnSync(process.execPath, [path.join(__dirname, "gauntlet-verify.js"), "--roles", "security-reviewer", "--since", new Date(SINCE).toISOString(), "--completions", file], { encoding: "utf8", env });
    assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /not-passed/);
    assert.ok(r.stdout.includes(NOT_RECORDED), r.stdout);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { }
  }
});

const multi = (records) => check(records, { requireMultiLabRoles: ["security-reviewer"] });
const second = (o = {}) => lab({ provider: "antigravity", tool_id: "agy", panel_run_id: "p-two", ...o });
const first = (o = {}) => lab({ provider: "openai", panel_run_id: "p-two", ...o });
test("control: two labs of one review that both passed meet the two-lab requirement", () => {
  const res = multi([first({ verdict: "pass" }), second({ verdict: "warn" })]);
  assert.deepStrictEqual([res.ok, row(res).status, row(res).satisfied, row(res).diversity], [true, "ran", true, "multi-lab"]);
});
test("one lab passed and the other lab's record has no verdict: the two-lab requirement is not met, and the row names it", () => {
  for (const [other, why] of [[second({ verdict: null }), UNREADABLE], [oldLab({ provider: "antigravity", tool_id: "agy", panel_run_id: "p-two" }), NOT_RECORDED]]) {
    const res = multi([first({ verdict: "pass" }), other]);
    assert.deepStrictEqual([res.ok, row(res).satisfied, row(res).status, row(res).diversity], [false, false, "single-lab", "single-lab"], why);
    assert.deepStrictEqual(res.missingRoles, ["security-reviewer"]);
    assert.equal(row(res).reason, `the antigravity lab's review does not count toward the labs that reviewed: ${why}`);
  }
});
test("one lab passed and the other lab's review failed: the two-lab requirement is not met", () => {
  const res = multi([first({ verdict: "pass" }), second({ verdict: "fail" })]);
  assert.deepStrictEqual([res.ok, row(res).satisfied, row(res).status], [false, false, "single-lab"]);
  assert.equal(row(res).reason, `the antigravity lab's review does not count toward the labs that reviewed: the review ran and its verdict is "fail"`);
});
test("a lab review that did not pass does not count toward two labs even without the requirement's own flag", () => {
  const res = check([first({ verdict: "pass", diversity: "multi-lab" }), second({ verdict: "fail", diversity: "multi-lab" })]);
  assert.deepStrictEqual([row(res).status, row(res).diversity], ["ran", "single-lab"]);
});

test("both readers decide a lab record through the one acceptance function and read no lab verdict themselves", () => {
  for (const rel of ["../checks/cert-attest.js", "./gauntlet-verify.js"]) {
    const src = fs.readFileSync(path.join(__dirname, rel), "utf8");
    assert.ok(/securityChoice\.judgeClaudeOnlyOutcome\(/.test(src), `${rel} calls the acceptance function`);
    assert.ok(!/\b(?:match|okRec|rec|r|record|labRecord)\.verdict\b/.test(src), `${rel} reads a record's verdict itself`);
  }
  const cert = fs.readFileSync(path.join(__dirname, "..", "checks", "cert-attest.js"), "utf8");
  assert.ok(/function labVerdictProblem\(lab, record, selection\) \{\n\s+const judged = securityChoice\.judgeClaudeOnlyOutcome\(record/.test(cert));
});

try { fs.rmSync(SECRET, { force: true }); } catch { }
if (failures.length) {
  process.stderr.write(`FAIL [security-review-verdict-readers.test] ${failures.length} failure(s):\n${failures.map((f) => `  - ${f}`).join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`OK   [security-review-verdict-readers.test] ${passed} passed\n`);
