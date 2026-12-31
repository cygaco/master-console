"use strict";
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const ROOT = path.resolve(__dirname, "..", "..");
process.env.CLAUDE_PROJECT_DIR = ROOT;
require("../lib/hermetic-events-home").pin({ realRoot: ROOT, prefix: "ert-inproc-readers-events-" });
require("../hooks/lib/mc-env").setEnv("ATTEST_SECRET_FILE", path.join(os.tmpdir(), `attest-secret-inproc-readers-${process.pid}-${Date.now()}`));
const readerVerdict = require("../dispatch/reader-verdict");
const { test, after } = require("node:test");
const assert = require("node:assert");
const rt = require("./epsilon-runtime");
const SECURITY_ROLE = require("../dispatch/provenance-verifier").PANEL_ROLE;

const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(ROOT, ...p), "utf8").replace(/^﻿/, ""));
const HOOK_POINTS = readJson(".claude", "agents", "_org", "sprint-hook-points.json");
const ROLE_FILE = readJson(".claude", "agents", "_org", "role-registry.json");
const ROLES = ROLE_FILE.roles || ROLE_FILE;
const REVIEWERS = [...new Set(HOOK_POINTS.rows.filter((r) => r.step === "gauntlet").map((r) => r.role))]
  .filter((role) => ROLES[role] && ROLES[role].kind === "reviewer" && role !== SECURITY_ROLE);
const IN_PROCESS = [rt.ROUTE.CLAUDE_AGENT, rt.ROUTE.AGENT_TOOL];
const IN_PROCESS_REVIEWERS = REVIEWERS.filter((role) => IN_PROCESS.includes(rt.resolveRoute(role, ROLES, false).route));
const [ROLE_A, ROLE_B] = REVIEWERS;

const SPRINT = `SP-INPROC-READERS-T${process.pid}`;
const BASE = "b".repeat(40);
const HEAD = "c".repeat(40);
const REVIEWED = `REVIEWED ${SPRINT} ${BASE}..${HEAD}`;
const COMP = { unit_types: ["backend"], max_risk: "low", domains: [] };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ert-inproc-"));
const PROMPTS = path.join(ROOT, ".claude", "runtime", "epsilon-prompts");
const INPUTS = path.join(ROOT, ".claude", "runtime", "epsilon-review-inputs");
const DEFAULT_HANDOFFS = path.join(ROOT, ".claude", "runtime", "epsilon-handoffs");

after(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
  for (const dir of [PROMPTS, INPUTS, DEFAULT_HANDOFFS]) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { }
    for (const n of names) if (n.startsWith(SPRINT)) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
  }
});

const noRequirements = () => ({ reqDir: path.join(ROOT, "no-such-requirements"), chunks: [] });
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const finalBlock = (o) => "```json\n" + JSON.stringify(o, null, 2) + "\n```";
const replyText = (verdict = "pass", extra = {}) => `${REVIEWED}\nI read the change.\n${finalBlock({ verdict, ...extra })}\n`;
const rows = (...roles) => ({ rows: roles.map((role, i) => ({ role, step: "gauntlet", condition: "always", mode: "block", order: 10 + i })) });

function decision(roles) {
  return {
    package: "touchpoint", base: BASE, head: HEAD,
    trailer: { change: "bugfix", blast: "minor" }, security: { hit: false, by: [] },
    stages: [
      { stage: 1, name: "sanity", kind: "tests", files: [], stop_on_fail: true },
      { stage: 4, name: "review", kind: "agents", stop_on_fail: true, roster: roles.map((role) => ({ role, files: ["scripts/x.js"] })) },
    ],
  };
}

function setup(roles, { onPoll = () => {}, waitMs = 60000, extra = {} } = {}) {
  const handoffDir = fs.mkdtempSync(path.join(TMP, "h-"));
  const START = Date.now();
  const state = { start: START, now: START, polls: 0, ledger: [], verifyCalls: [], runId: null };
  const opts = {
    registry: rows(...roles), roles: ROLES, dispatch: true, loadRequirements: noRequirements, logFn: () => {},
    handoffDir, readersWaitMs: waitMs,
    readersClock: () => state.now,
    readersSleep: (ms) => { state.now += ms; state.polls += 1; onPoll(state, handoffDir); },
    run: (bin, args) => {
      if (bin !== "git") return { status: 0, stdout: "ok\n", stderr: "" };
      if (args[0] === "diff") return { status: 0, stdout: args.includes("--name-status") ? "M\0a.js\0" : "diff --git a/a.js b/a.js\n" };
      if (args[0] === "rev-parse") return { status: 0, stdout: "work/topic\n" };
      if (args[0] === "worktree") return { status: 0, stdout: "/checkout cccccccc [work/topic]\n" };
      if (args[0] === "ls-files") return { status: 0, stdout: "scripts/x.js\n" };
      return { status: 1, stdout: "", stderr: "unexpected" };
    },
    spawn: (a) => ({ spawned: false, ok: false, recorded: false, route: a.route, reason: "requires-orchestrator: in-process Claude teammate" }),
    readLedger: () => state.ledger.slice(),
    verifyRecord: (r) => r.signed === true,
    isWellFormedOkRecord: () => true,
    verifyGauntlet: (args) => {
      state.verifyCalls.push(args);
      const rs = args.roles.map((role) => {
        const rec = state.ledger.find((r) => r.role === role && r.ok === true && r.signed === true && r.gauntlet_run_id === args.gauntletRunId);
        if (!rec) return { role, satisfied: false, status: "no-record" };
        const v = rec.verdict === undefined ? "pass" : rec.verdict;
        if (v === "pass" || v === "warn") return { role, satisfied: true, status: "ran", record: rec };
        return { role, satisfied: false, status: "not-passed", record: rec, reason: v === "fail" ? `${role} answered FAIL` : `${role}'s verdict could not be read: no final json block` };
      });
      return { ok: rs.every((r) => r.satisfied), roles: rs, labels: [] };
    },
    ...extra,
  };
  return { opts, state, handoffDir };
}

const requestFiles = (dir) => fs.readdirSync(dir).filter((n) => /-gauntlet-readers-.*\.json$/.test(n));
const readRequest = (dir) => JSON.parse(fs.readFileSync(path.join(dir, requestFiles(dir)[0]), "utf8"));

function replyAndRecord(state, req, role, { atMs = null, text = replyText("pass", { reviewer: role }), verdict, shape = "in-process-agent", findings, runId = req.gauntlet_run_id, signed = true, ok = true, recordSha = null, mtimeShiftMs = 0, extraRecords = [] } = {}) {
  const entry = req.readers.find((r) => r.role === role);
  fs.mkdirSync(path.dirname(entry.evidence_file), { recursive: true });
  fs.writeFileSync(entry.evidence_file, text);
  if (mtimeShiftMs) {
    const t = new Date(Date.now() + mtimeShiftMs);
    fs.utimesSync(entry.evidence_file, t, t);
  }
  state.ledger.push({ role, ok, signed, shape, ...(verdict === undefined ? {} : { verdict }), ...(findings ? { verdict_findings: findings } : {}), gauntlet_run_id: runId, sprint_id: SPRINT, evidence_sha: recordSha || sha(Buffer.from(text)), completed_at: new Date(atMs ?? state.now).toISOString() });
  for (const r of extraRecords) state.ledger.push(r);
}

const run2 = (roles, o) => {
  const h = setup(roles, o);
  const out = rt.conductGauntletStep(COMP, SPRINT, decision(roles), h.opts);
  return { ...h, out };
};

test("the registry names at least two reviewers", () => {
  assert.ok(ROLE_A && ROLE_B);
});

test("T1 two in-process readers: a request file is written and the step goes on once both are recorded", () => {
  const roles = [ROLE_A, ROLE_B];
  let req = null;
  const h = run2(roles, {
    onPoll: (state, dir) => {
      req = req || readRequest(dir);
      if (state.polls === 3) for (const r of roles) replyAndRecord(state, req, r);
    },
  });
  assert.strictEqual(h.state.polls, 3);
  assert.notStrictEqual(h.out.halt_reason, "inprocess_readers_not_recorded");
  assert.strictEqual(h.out.verify.ok, true);
  assert.deepStrictEqual(req.readers.map((r) => r.role).sort(), roles.slice().sort());
  assert.strictEqual(req.sprint, SPRINT);
  assert.strictEqual(req.gauntlet_run_id, h.out.gauntlet_run_id);
  const requestMs = fs.statSync(path.join(h.handoffDir, requestFiles(h.handoffDir)[0])).mtimeMs;
  assert.strictEqual(h.state.ledger.length, 2);
  for (const rec of h.state.ledger) assert.ok(Date.parse(rec.completed_at) >= requestMs, "a record is stamped after the request file");
  for (const r of req.readers) {
    assert.ok(path.isAbsolute(r.prompt_file) && fs.existsSync(r.prompt_file), r.prompt_file);
    assert.ok(r.record_command.includes(`--gauntlet-run ${h.out.gauntlet_run_id}`));
    assert.ok(r.record_command.includes(`--role ${r.role}`));
    assert.ok(r.record_command.includes(`--evidence ${r.evidence_file}`));
    assert.ok(r.record_command.includes("record-inprocess"));
  }
});

test("T2 the bound passes: the step halts, names the missing role, and passes nothing", () => {
  const roles = [ROLE_A, ROLE_B];
  const h = run2(roles, { onPoll: (state, dir) => { if (state.polls === 1) replyAndRecord(state, readRequest(dir), ROLE_A); } });
  assert.strictEqual(h.out.halt_reason, "inprocess_readers_not_recorded");
  assert.ok(h.out.message.includes(ROLE_B) && !h.out.message.includes(`${ROLE_A},`));
  assert.ok(/Run the gauntlet step again/.test(h.out.message));
  assert.notStrictEqual(h.out.verify.ok, true);
  assert.ok(h.state.now - h.state.start >= 60000, "the clock reached the bound");
});

test("T2b a verification that crosses the bound and then reports ok halts, never passes", () => {
  let moved = false;
  let stateRef = null;
  const h = setup([ROLE_A], { waitMs: 60000 });
  stateRef = h.state;
  const inner = h.opts.verifyGauntlet;
  h.opts.verifyGauntlet = (args) => {
    if (!moved) {
      moved = true;
      replyAndRecord(stateRef, readRequest(h.handoffDir), ROLE_A);
      stateRef.now += 61000;
    }
    return inner(args);
  };
  const out = rt.conductGauntletStep(COMP, SPRINT, decision([ROLE_A]), h.opts);
  assert.ok(moved, "the stub ran");
  assert.strictEqual(out.halt_reason, "inprocess_readers_not_recorded");
  assert.notStrictEqual(out.verify.ok, true);
});

test("T3 a record for the same role with another run id never satisfies the wait", () => {
  const h = run2([ROLE_A], { onPoll: (state, dir) => replyAndRecord(state, readRequest(dir), ROLE_A, { runId: "g-" + "0".repeat(32) }) });
  assert.strictEqual(h.out.halt_reason, "inprocess_readers_not_recorded");
});

test("T4 an unsigned or not-ok record never satisfies the wait, and the wait asks for signatures", () => {
  for (const bad of [{ signed: false }, { ok: false }]) {
    const h = run2([ROLE_A], { onPoll: (state, dir) => replyAndRecord(state, readRequest(dir), ROLE_A, bad) });
    assert.strictEqual(h.out.halt_reason, "inprocess_readers_not_recorded", JSON.stringify(bad));
    assert.ok(h.state.verifyCalls.length > 0 && h.state.verifyCalls.every((c) => c.requireSignature === true));
  }
});

test("T7 a stale file, a reused digest, a missing or foreign first line, or a digest of other bytes never satisfies", () => {
  const cases = {
    "evidence older than the request": { mtimeShiftMs: -3_600_000 },
    "first line missing": { text: finalBlock({ verdict: "pass" }) + "\n" },
    "first line names another head": { text: `REVIEWED ${SPRINT} ${BASE}..${"d".repeat(40)}\n${finalBlock({ verdict: "pass" })}\n` },
    "first line names another sprint": { text: `REVIEWED SP-OTHER ${BASE}..${HEAD}\n` },
    "record digest is not the file's bytes": { recordSha: "e".repeat(64) },
  };
  for (const [name, c] of Object.entries(cases)) {
    const h = run2([ROLE_A], { onPoll: (state, dir) => replyAndRecord(state, readRequest(dir), ROLE_A, c) });
    assert.strictEqual(h.out.halt_reason, "inprocess_readers_not_recorded", name);
  }
  const text = replyText("pass");
  const h = run2([ROLE_A], {
    onPoll: (state, dir) => replyAndRecord(state, readRequest(dir), ROLE_A, {
      text, extraRecords: [{ role: "someone-else", ok: true, signed: true, gauntlet_run_id: "g-" + "1".repeat(32), sprint_id: "SP-OLD", evidence_sha: sha(Buffer.from(text)) }],
    }),
  });
  assert.strictEqual(h.out.halt_reason, "inprocess_readers_not_recorded", "digest reused");
});

test("T8 a planted request file is never read: the step's own roles, paths and run id decide", () => {
  const roles = [ROLE_A];
  const planted = {
    sprint: SPRINT, gauntlet_run_id: "g-" + "f".repeat(32), created_at: new Date().toISOString(),
    readers: [{ role: ROLE_B, prompt_file: path.join(TMP, "planted.txt"), evidence_file: path.join(TMP, "planted.reply.txt"), record_command: "echo planted" }],
  };
  let ownFile = null;
  let req = null;
  const lines = [];
  const realWrite = process.stderr.write.bind(process.stderr);
  const h = setup(roles, {
    onPoll: (state, dir) => {
      const names = requestFiles(dir);
      ownFile = names.find((n) => !n.includes("f".repeat(32)));
      req = JSON.parse(fs.readFileSync(path.join(dir, names.find((n) => !n.includes("f".repeat(32)))), "utf8"));
      replyAndRecord(state, req, ROLE_A);
    },
  });
  fs.writeFileSync(path.join(h.handoffDir, `${SPRINT}-gauntlet-readers-${planted.gauntlet_run_id}.json`), JSON.stringify(planted));
  process.stderr.write = (s) => { lines.push(String(s)); return true; };
  let out;
  try { out = rt.conductGauntletStep(COMP, SPRINT, decision(roles), h.opts); } finally { process.stderr.write = realWrite; }
  assert.notStrictEqual(out.halt_reason, "inprocess_readers_not_recorded");
  assert.deepStrictEqual(req.readers.map((r) => r.role), [ROLE_A]);
  assert.strictEqual(req.gauntlet_run_id, out.gauntlet_run_id);
  assert.ok(!fs.existsSync(path.join(TMP, "planted.reply.txt")));
  const waiting = lines.find((l) => l.includes("Waiting up to"));
  assert.ok(waiting && waiting.includes(out.gauntlet_run_id) && waiting.includes(`${SPRINT}-gauntlet-readers-${out.gauntlet_run_id}.json`), waiting);
  assert.ok(!waiting.includes("f".repeat(32)));
  assert.ok(ownFile);
  assert.strictEqual(ownFile, `${SPRINT}-gauntlet-readers-${out.gauntlet_run_id}.json`);
  assert.ok(!ownFile.includes(planted.gauntlet_run_id));
});

test("T5 no in-process reader: no request file and no wait", () => {
  const h = setup([ROLE_A], {
    extra: { spawn: (a) => ({ spawned: true, ok: true, recorded: true, route: a.route }) },
  });
  const out = rt.conductGauntletStep(COMP, SPRINT, decision([ROLE_A]), h.opts);
  assert.strictEqual(h.state.polls, 0);
  assert.deepStrictEqual(requestFiles(h.handoffDir), []);
  assert.notStrictEqual(out.halt_reason, "inprocess_readers_not_recorded");
});

test("T6 the request file sits under the ignored runtime folder", () => {
  const h = setup([ROLE_A], { waitMs: 10000 });
  delete h.opts.handoffDir;
  const out = rt.conductGauntletStep(COMP, SPRINT, decision([ROLE_A]), h.opts);
  const file = path.join(DEFAULT_HANDOFFS, `${SPRINT}-gauntlet-readers-${out.gauntlet_run_id}.json`);
  assert.ok(fs.existsSync(file), file);
  const r = spawnSync("git", ["-C", ROOT, "check-ignore", "-q", path.relative(ROOT, file)]);
  assert.strictEqual(r.status, 0, "git ignores the request file");
});

test("T9 only an in-process gauntlet reader's prompt gains the REVIEWED line, only a build-step builder gains the test sentence", () => {
  assert.ok(IN_PROCESS_REVIEWERS.length > 0);
  const role = IN_PROCESS_REVIEWERS[0];
  const h = setup([role], { waitMs: 10000 });
  rt.conductGauntletStep(COMP, SPRINT, decision([role]), h.opts);
  const prompt = fs.readFileSync(path.join(PROMPTS, `${SPRINT}-gauntlet-${role}.txt`), "utf8");
  assert.ok(prompt.includes(`Begin your reply with this exact line: ${REVIEWED}`), prompt.slice(-300));
  assert.ok(/End your reply with ONE json block/.test(prompt) && /top-level "verdict" is pass, warn or fail/.test(prompt), prompt.slice(-400));
  const gauntletId = fs.readdirSync(h.handoffDir).map((n) => /-gauntlet-readers-(g-[0-9a-f]{32})\.json$/.exec(n)).filter(Boolean)[0][1];
  assert.ok(prompt.includes(`"nonce": "${readerVerdict.readerNonce(gauntletId, role)}"`), "the prompt carries this run's nonce for this role");

  const plan = (over) => ({ step: "plan", role: "x", route: "CLAUDE_AGENT", ...over });
  const o = { loadRequirements: noRequirements };
  const cat = (p) => p.header + p.body + p.scope + (p.inputs || "") + (p.reply || "");
  const plain = cat(rt.stepPromptParts(plan({}), SPRINT, o));
  assert.ok(!plain.includes("Begin your reply") && !plain.includes("node --test"));
  const build = cat(rt.stepPromptParts(plan({ step: "build", is_builder: true }), SPRINT, o));
  assert.ok(build.includes("Every change comes with at least one test of the product that runs with node --test (for example test/<name>.test.js)."));
  assert.ok(build.includes("end the message of your newest commit with these three lines (Change, Blast, Risks):\nChange: update\nBlast: minor\nRisks: none"), "a builder's brief carries the classification lines");
  const classified = cat(rt.stepPromptParts(plan({ step: "build", is_builder: true }), SPRINT, { ...o, trailer: { change: "bugfix", blast: "major", risks: ["auth", "secrets"] } }));
  assert.ok(classified.includes("Change: bugfix\nBlast: major\nRisks: auth,secrets"));
  assert.strictEqual(cat(rt.stepPromptParts(plan({ step: "build" }), SPRINT, o)), plain.replace('step "plan"', 'step "build"').replace("plan-step", "build-step"));
  assert.strictEqual(cat(rt.stepPromptParts(plan({ step: "gauntlet", is_reviewer: true }), SPRINT, o)), plain.replace('step "plan"', 'step "gauntlet"').replace("plan-step", "gauntlet-step"));
});

test("T10 a signed record for another reply never combines with an unsigned, not-ok or other-run record carrying the right digest", () => {
  const other = `${REVIEWED}
verdict: pass (an earlier reply)
`;
  const mine = `${REVIEWED}
verdict: pass (this reply)
`;
  const bad = {
    unsigned: { signed: false },
    "not ok": { ok: false },
    "other run": { runId: "g-" + "2".repeat(32) },
  };
  for (const [name, over] of Object.entries(bad)) {
    const h = run2([ROLE_A], {
      onPoll: (state, dir) => {
        const req = readRequest(dir);
        replyAndRecord(state, req, ROLE_A, { text: other });
        replyAndRecord(state, req, ROLE_A, { text: mine, ...over });
      },
    });
    assert.strictEqual(h.out.halt_reason, "inprocess_readers_not_recorded", name);
  }
});

test("T11 two records with the same identity and the same digest never satisfy the wait", () => {
  const h = run2([ROLE_A], {
    onPoll: (state, dir) => {
      const req = readRequest(dir);
      const text = `${REVIEWED}
verdict: pass
`;
      replyAndRecord(state, req, ROLE_A, { text });
      replyAndRecord(state, req, ROLE_A, { text });
    },
  });
  assert.strictEqual(h.out.halt_reason, "inprocess_readers_not_recorded");
});

test("T12 a record written after the bound never counts, and the window ends at the bound", () => {
  const roles = [ROLE_A, ROLE_B];
  const h = run2(roles, {
    waitMs: 30000,
    onPoll: (state, dir) => {
      const req = readRequest(dir);
      if (state.polls === 1) replyAndRecord(state, req, ROLE_A);
      if (state.now >= state.start + 30000) replyAndRecord(state, req, ROLE_B, { atMs: state.start + 30001 });
    },
  });
  assert.strictEqual(h.out.halt_reason, "inprocess_readers_not_recorded");
  assert.ok(h.out.message.includes(ROLE_B));
  const untils = h.state.verifyCalls.slice(0, h.state.polls + 1).map((c) => c.until);
  assert.ok(untils.every((u) => u === new Date(h.state.start + 30000).toISOString()), untils.join(","));
});

test("T13 a record written before the request file never satisfies the wait", () => {
  const h = run2([ROLE_A], { onPoll: (state, dir) => replyAndRecord(state, readRequest(dir), ROLE_A, { atMs: state.start - 3_600_000 }) });
  assert.strictEqual(h.out.halt_reason, "inprocess_readers_not_recorded");
});

test("T14 a build-chain role in a gauntlet roster is never put into the wait", () => {
  const builder = Object.keys(ROLES).find((r) => ROLES[r].kind === "builder" && rt.resolveRoute(r, ROLES, false).route === rt.ROUTE.DISPATCH_CLAUDE);
  assert.ok(builder);
  const h = setup([builder], { waitMs: 10000 });
  rt.conductGauntletStep(COMP, SPRINT, decision([builder]), h.opts);
  assert.strictEqual(h.state.polls, 0);
  assert.deepStrictEqual(requestFiles(h.handoffDir), []);
});

test("T15 a reader recorded with a FAIL verdict ends the wait at once and the step halts naming it", () => {
  const h = run2([ROLE_A, ROLE_B], {
    waitMs: 30 * 60000,
    onPoll: (state, dir) => replyAndRecord(state, readRequest(dir), ROLE_A, { text: replyText("fail", { blocking_issues: ["a defect"] }), verdict: "fail" }),
  });
  assert.strictEqual(h.out.halt_reason, "inprocess_reader_verdict_held");
  assert.ok(h.out.message.includes(`${ROLE_A} answered FAIL`), h.out.message);
  assert.strictEqual(h.out.verify.ok, false);
  assert.strictEqual(h.state.polls, 1, "it did not wait out the bound");
  assert.ok(h.state.now - h.state.start < 60000);
});

test("T16 a reader whose verdict could not be read holds the step at once, with its reason", () => {
  const h = run2([ROLE_A], { onPoll: (state, dir) => replyAndRecord(state, readRequest(dir), ROLE_A, { text: `${REVIEWED}\nall fine\n`, verdict: null }) });
  assert.strictEqual(h.out.halt_reason, "inprocess_reader_verdict_held");
  assert.ok(/could not be read/.test(h.out.message), h.out.message);
  assert.strictEqual(h.state.polls, 1);
});

test("T17 a held reader's record of another run still never ends the wait", () => {
  const h = run2([ROLE_A], { onPoll: (state, dir) => replyAndRecord(state, readRequest(dir), ROLE_A, { verdict: "fail", runId: "g-" + "0".repeat(32) }) });
  assert.strictEqual(h.out.halt_reason, "inprocess_readers_not_recorded");
});

test("T18 pass goes on; warn goes on with its findings as rows; the Claude-only wording is on a pass only; fail halts", () => {
  const pass = run2([ROLE_A], { onPoll: (state, dir) => replyAndRecord(state, readRequest(dir), ROLE_A, { verdict: "pass" }) });
  assert.strictEqual(pass.out.halt_reason, null);
  assert.strictEqual(pass.out.verify.ok, true);
  const claudeOnly = pass.out.labels.filter((l) => l.kind === "readers_claude_only");
  assert.strictEqual(claudeOnly.length, 1);
  assert.strictEqual(claudeOnly[0].text, "Passed on the conductor's saved copy of Claude reviewers' replies; the record binds the verdict to those bytes but cannot show the reviewer wrote them; no second lab read these readers' part of the review.");
  assert.strictEqual(pass.out.reader_findings, undefined);

  const warn = run2([ROLE_A], { onPoll: (state, dir) => replyAndRecord(state, readRequest(dir), ROLE_A, { text: replyText("warn"), verdict: "warn", findings: ["a loose end", "another one"] }) });
  assert.strictEqual(warn.out.halt_reason, null);
  assert.deepStrictEqual(warn.out.reader_findings, [{ role: ROLE_A, verdict: "warn", items: ["a loose end", "another one"] }]);

  const fail = run2([ROLE_A], { onPoll: (state, dir) => replyAndRecord(state, readRequest(dir), ROLE_A, { verdict: "fail" }) });
  assert.strictEqual(fail.out.halt_reason, "inprocess_reader_verdict_held");
  assert.strictEqual(fail.out.labels.filter((l) => l.kind === "readers_claude_only").length, 0);
});

test("a warn reader counted on a fallback record still sends its findings out as rows", () => {
  const warn = run2([ROLE_A], {
    onPoll: (state, dir) => replyAndRecord(state, readRequest(dir), ROLE_A, { text: replyText("warn"), verdict: "warn", findings: ["a loose end"] }),
    extra: {
      verifyGauntlet: (args) => ({
        ok: true, labels: [],
        roles: args.roles.map((role) => ({ role, satisfied: true, status: "fell-back", record: { role, verdict: "warn", verdict_findings: ["a loose end"], shape: "in-process-agent", fallback: true } })),
      }),
    },
  });
  assert.deepStrictEqual(warn.out.reader_findings, [{ role: ROLE_A, verdict: "warn", items: ["a loose end"] }]);
});
