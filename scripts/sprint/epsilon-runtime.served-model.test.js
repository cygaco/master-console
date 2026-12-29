"use strict";
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "mc-served-record-"));
process.env.CLAUDE_PROJECT_DIR = ROOT;
require("../lib/hermetic-events-home").pin({ realRoot: ROOT, prefix: "served-record-events-" });
const mcEnv = require("../hooks/lib/mc-env");
mcEnv.setEnv("ATTEST_SECRET_FILE", path.join(TMP, "secret"));
process.env.CLAUDE_CONFIG_DIR = path.join(TMP, "config");

const rt = require("./epsilon-runtime");
const pv = require("../dispatch/provenance-verifier");
const { verifyRecord, signRecord } = require("../dispatch/attest-signing");
const { verifyGauntlet } = require("../dispatch/gauntlet-verify");

const PIN = require("../dispatch/frontmatter").getValue(require("../dispatch/frontmatter").readFile(path.join(ROOT, ".claude/agents/engineering/security/claude-hunter.md")), "model");
const OTHER = "claude-opus-5-5";
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const SESSION = "11111111-2222-3333-4444-555555555555";
const subs = path.join(TMP, "config", "projects", "some-project", SESSION, "subagents");
fs.mkdirSync(subs, { recursive: true });
const REVIEW = JSON.stringify({ verdict: "pass" });
const rows = (id, ...list) => {
  const folder = path.join(path.dirname(path.dirname(subs)), `session-${id}`, "subagents");
  fs.mkdirSync(folder, { recursive: true });
  rowsIn(folder, id, ...list);
};
const rowsIn = (folder, id, ...list) => fs.writeFileSync(path.join(folder, `agent-${id}.jsonl`), list.map((r) => JSON.stringify(r)).join("\n") + "\n");
const reply = (model, ...content) => ({ type: "assistant", message: { model, content } });
const said = (text) => ({ type: "text", text });
const transcript = (id, ...models) => rows(id, ...models.map((model) => reply(model, said(REVIEW))));

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

let ledgers = 0;
function ledger() {
  const dir = path.join(TMP, `ledger-${++ledgers}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "dispatch-completions.jsonl");
  return {
    dir,
    file,
    records: () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []),
    write(plan, opts) {
      const prev = process.env.DISPATCH_LEDGER_DIR;
      process.env.DISPATCH_LEDGER_DIR = dir;
      try {
        const out = rt.recordInProcessCompletion(plan, "SP-SERVED", opts);
        return { out, rec: this.records().slice(-1)[0] };
      } finally {
        if (prev === undefined) delete process.env.DISPATCH_LEDGER_DIR;
        else process.env.DISPATCH_LEDGER_DIR = prev;
      }
    },
  };
}
const file = (name, body) => {
  const f = path.join(TMP, name);
  fs.writeFileSync(f, body);
  return f;
};
const EVIDENCE = file("evidence.json", REVIEW);
const PACKET = file("packet.txt", "the review packet");
const plan = (role = "security_claude_hunter") => ({ role, step: "gauntlet", route: rt.ROUTE.CLAUDE_AGENT, provider: "claude", model: PIN });
const hunter = (agentId) => ({ evidenceFile: EVIDENCE, packetFile: PACKET, ...(agentId ? { agentId } : {}) });

test("with --agent-id and a transcript with another model: requested, served and source are recorded and signed", () => {
  transcript("aaaa000000000001", OTHER, "<synthetic>");
  const { rec, out } = ledger().write(plan(), hunter("aaaa000000000001"));
  assert.deepStrictEqual([rec.requested_model, rec.served_model, rec.served_source], [PIN, OTHER, "transcript"]);
  assert.strictEqual(rec.served_note, `${OTHER}, not the pinned ${PIN}`);
  assert.deepStrictEqual([out.served_model, out.served_source], [OTHER, "transcript"]);
  assert.strictEqual(verifyRecord(rec), true);
  assert.strictEqual(verifyRecord({ ...rec, served_model: PIN }), false, "the served model cannot be edited");
  const { served_model, requested_model, served_source, ...stripped } = rec;
  assert.strictEqual(verifyRecord(stripped), false, "nor taken off to read as an older record");
});

test("without an id, or with nothing to read: served_model \"unknown\", never the pinned name", () => {
  for (const agentId of [undefined, "ffff000000000000", "HELPER_ID"]) {
    const { rec } = ledger().write(plan(), hunter(agentId));
    assert.deepStrictEqual([rec.requested_model, rec.served_model, rec.served_source], [PIN, "unknown", "none"], String(agentId));
    assert.strictEqual(rec.served_note, "served model not verified");
    assert.strictEqual(verifyRecord(rec), true);
  }
  transcript("aaaa000000000002", "<synthetic>");
  assert.strictEqual(ledger().write(plan(), hunter("aaaa000000000002")).rec.served_model, "unknown", "a transcript that names no model");
});

const recorded = (agentId, opts = {}) => {
  const { rec } = ledger().write(plan("product-lead"), { evidenceFile: EVIDENCE, agentId, ...opts });
  return [rec.served_model, rec.served_source];
};

test("the hook's log is no source for a record", () => {
  const log = path.join(TMP, "served-models.jsonl");
  fs.writeFileSync(log, JSON.stringify({ time: "2026-01-01T00:00:00.000Z", session_id: SESSION, type: "gamma", asked: null, named: PIN, served: OTHER, source: "agent result", helper_id: "aaaa000000000003" }) + "\n");
  assert.deepStrictEqual(recorded("aaaa000000000003", { servedLog: log }), ["unknown", "none"]);
});

test("no id, or the placeholder left in: the helper is found by the log's rows of this role and the review it gave", () => {
  const log = path.join(TMP, "found.jsonl");
  const row = (type, helper_id) => JSON.stringify({ type, asked: null, named: PIN, served: PIN, source: "agent result", time: "t", session_id: "s", helper_id }) + "\n";
  const review = JSON.stringify({ verdict: "pass", summary: "the review of the log test" });
  const opts = { evidenceFile: file("found.json", review), servedLog: log };
  rows("dddd000000000001", reply(OTHER, said(`Here it is: ${review}`)));
  rows("dddd000000000002", reply("claude-sonnet-5-6", said(review)));
  rows("dddd000000000003", reply(PIN, said("another review")));
  fs.writeFileSync(log, row("product-lead", "dddd000000000001") + row("beta", "dddd000000000002") + row("product-lead", "dddd000000000003"));
  for (const id of [undefined, "HELPER_ID"]) assert.deepStrictEqual(recorded(id, opts), [OTHER, "transcript"], String(id));
  fs.appendFileSync(log, row("product-lead", "dddd000000000002"));
  assert.deepStrictEqual(recorded(undefined, opts), ["unknown", "none"], "two of this role gave it on different models");
  assert.deepStrictEqual(recorded("dddd000000000003", opts), ["unknown", "none"], "an id that is given is not replaced by another helper");
});

test("a helper that ends on a tool call, or on nothing, delivered no review: its earlier text does not count", () => {
  const read = { type: "tool_use", name: "Read", input: { file_path: "a" } };
  const line = (id, ...content) => ({ type: "assistant", message: { id, model: PIN, content } });
  const cases = {
    "a later reply that is only a tool call": [line("m1", said(REVIEW)), line("m2", read)],
    "text and a tool call in the last reply": [line("m1", said(REVIEW)), line("m1", read)],
    "a last reply with thinking only": [line("m1", said(REVIEW)), line("m2", { type: "thinking", thinking: "more" })],
  };
  Object.entries(cases).forEach(([name, list], i) => {
    rows(`eeee00000000000${i}`, ...list);
    assert.deepStrictEqual(recorded(`eeee00000000000${i}`), ["unknown", "none"], name);
  });
  rows("eeee000000000009", line("m1", read), line("m2", { type: "thinking", thinking: "x" }), line("m2", said(REVIEW)));
  assert.deepStrictEqual(recorded("eeee000000000009"), [PIN, "transcript"], "a tool call before the last reply is no matter");
});

test("the hunter is told to put the whole verdict into its final reply", () => {
  const spec = fs.readFileSync(path.join(ROOT, ".claude/agents/engineering/security/claude-hunter.md"), "utf8");
  const verdict = spec.slice(spec.indexOf("## Verdict"), spec.indexOf("## Diversity"));
  assert.match(verdict, /FINAL reply/);
  assert.match(verdict, /"see above" does not count/);
});

const isPublicCopy = () => {
  const marker = path.join(ROOT, "ci", "GENERATED");
  return fs.existsSync(marker) && fs.readFileSync(marker, "utf8").startsWith("mc/public-repo-generated/");
};
const HEADERS = isPublicCopy() ? [] : ["scripts/dispatch-review.js"];
test("every page and header that gives the hunter's record command names --agent-id", () => {
  for (const rel of [".claude/agents/engineering/security/reviewer.md", ".claude/commands/mode/agile.md", ".claude/agents/president/epsilon.md", ".claude/commands/sprint/full.md", ...HEADERS]) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.ok(text.includes("--agent-id"), rel);
    for (const m of text.matchAll(/record-inprocess[^\n]*(?:\n \*[^\n]*)?--role security_claude_hunter[^\n]*(?:\n \*[^\n]*)?/g)) assert.ok(m[0].includes("--agent-id"), `${rel}: ${m[0].slice(0, 120)}`);
  }
});

test("two helpers of one session gave the same review on different models: it is not told whose it is", () => {
  rowsIn(subs, "cccc000000000001", reply(PIN, said(REVIEW)));
  rowsIn(subs, "cccc000000000002", reply("claude-sonnet-5-6", said(REVIEW)));
  assert.deepStrictEqual(recorded("cccc000000000001"), ["unknown", "none"]);
  rowsIn(subs, "cccc000000000002", reply(PIN, said(REVIEW)));
  assert.deepStrictEqual(recorded("cccc000000000001"), [PIN, "transcript"], "the same model either way");
  rowsIn(subs, "cccc000000000002", reply("claude-sonnet-5-6", said("another review")));
  assert.deepStrictEqual(recorded("cccc000000000001"), [PIN, "transcript"], "only one of them gave it");
});

test("a transcript that does not hold the review names no model for it", () => {
  const review = said(REVIEW);
  const cases = {
    "another review": [reply(OTHER, said('{"verdict":"fail"}'))],
    "no text at all": [reply(OTHER)],
    "only in what it was sent": [{ type: "user", message: { content: [review] } }, reply(OTHER, said("working"))],
    "only in its thinking or another tool's input": [reply(OTHER, { type: "thinking", thinking: REVIEW }, { type: "tool_use", name: "Write", input: { content: REVIEW, message: REVIEW } })],
    "only in a <synthetic> line": [reply("<synthetic>", review), reply(OTHER, said("working"))],
  };
  Object.entries(cases).forEach(([name, list], i) => {
    const id = `bbbb00000000000${i}`;
    rows(id, ...list);
    assert.deepStrictEqual(recorded(id), ["unknown", "none"], name);
  });
});

test("the review is found whatever the white space, across text blocks, or in the hand-back message", () => {
  rows("bbbb000000000010", reply(OTHER, said('Here it is:\n{\n  "verdict":   "pass"\n}\n')));
  assert.deepStrictEqual(recorded("bbbb000000000010"), [OTHER, "transcript"]);
  const block = (text) => ({ type: "assistant", message: { id: "msg_2", model: OTHER, content: [said(text)] } });
  rows("bbbb000000000011", block('{"verdict":'), block('"pass"}'));
  assert.deepStrictEqual(recorded("bbbb000000000011"), [OTHER, "transcript"]);
  rows("bbbb000000000012", reply(PIN, said("done")), reply(OTHER, { type: "tool_use", name: "SubagentHandback", input: { message: `${REVIEW}\n` } }));
  assert.deepStrictEqual(recorded("bbbb000000000012"), [`${PIN}, ${OTHER}`, "transcript"]);
});

test("evidence with nothing but white space names no model", () => {
  transcript("bbbb000000000013", PIN);
  const { rec } = ledger().write(plan("product-lead"), { evidenceFile: file("blank.txt", " \n\t "), agentId: "bbbb000000000013" });
  assert.deepStrictEqual([rec.served_model, rec.served_source], ["unknown", "none"]);
});

test("one reply whose model is missing or is no model text makes the whole answer unknown", () => {
  const bad = [undefined, null, 7, "/opt/some/secret", "sk-abcdef123456", `claude-${"x".repeat(100)}`];
  bad.forEach((model, i) => {
    const id = `cccc00000000000${i}`;
    rows(id, reply(PIN, said(REVIEW)), reply(model, said("one more")));
    assert.deepStrictEqual(recorded(id), ["unknown", "none"], String(model));
  });
});

test("an unknown beside a good model is not lost: the record is not verified", () => {
  const sm = require("../hooks/lib/served-model");
  const record = { requested_model: PIN, served_model: `${PIN}, unknown`, served_source: "transcript" };
  assert.strictEqual(sm.servedProblem(record), sm.NOT_VERIFIED);
  assert.strictEqual(sm.modelNote(record), `pinned ${PIN}; served model unknown`);
});

test("the command line takes --agent-id, and the commands the conductor is given name it", () => {
  transcript("aaaa000000000004", PIN);
  const l = ledger();
  const r = spawnSync(process.execPath, [path.join(__dirname, "epsilon-runtime.js"), "record-inprocess", "--sprint", "SP-SERVED", "--role", "security_claude_hunter", "--step", "gauntlet", "--evidence", EVIDENCE, "--packet", PACKET, "--agent-id", "aaaa000000000004"],
    { encoding: "utf8", env: { ...process.env, DISPATCH_LEDGER_DIR: l.dir } });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(l.records()[0].served_model, PIN);
  const printed = JSON.parse(r.stdout);
  assert.strictEqual(printed.served_model, PIN);
  const src = fs.readFileSync(path.join(__dirname, "epsilon-runtime.js"), "utf8");
  assert.strictEqual((src.match(/"--agent-id", servedModel\.ID_PLACEHOLDER/g) || []).length, 2, "the hunter command and the reader command");
});

const verdictFor = (records, panelRunId) => pv.hunterVerdictFor(records, { panelRunId, sprintId: "SP-SERVED", packetSha: sha(fs.readFileSync(PACKET)), verify: verifyRecord });
function inPanel(panelRunId, fn) {
  const snap = mcEnv.snapshotEnv("PANEL_RUN_ID");
  mcEnv.setEnv("PANEL_RUN_ID", panelRunId);
  try {
    return fn();
  } finally {
    mcEnv.restoreEnv(snap);
  }
}

test("the binding pass: a catalog Claude model counts, the pin or not", () => {
  for (const [id, model] of [["aaaa000000000005", OTHER], ["aaaa000000000006", `${PIN}[1m]`]]) {
    transcript(id, model);
    const l = ledger();
    inPanel("panel-served-a", () => l.write(plan(), hunter(id)));
    assert.strictEqual(verdictFor(l.records(), "panel-served-a").verdict, "pass", model);
  }
});

test("the binding pass: unknown, or a model the catalog does not hold, does not count and says to run again", () => {
  transcript("aaaa000000000007", "claude-something-9");
  transcript("aaaa000000000008", OTHER, "gpt-6.1-sol");
  for (const id of [undefined, "aaaa000000000007", "aaaa000000000008"]) {
    const l = ledger();
    inPanel("panel-served-b", () => l.write(plan(), hunter(id)));
    const v = verdictFor(l.records(), "panel-served-b");
    assert.deepStrictEqual([v.verdict, v.record], ["error", null], String(id));
    assert.match(v.reason, /served model not verified.*again in a fresh session/);
  }
});

test("the binding pass needs the pinned model's tier: an Opus pin is not met by a lighter or another tier", () => {
  const cases = [
    ["aaaa00000000001a", ["claude-sonnet-5-6"], /a lighter model than pinned: claude-sonnet-5-6.*again in a fresh session/],
    ["aaaa00000000001b", ["claude-haiku-5-5"], /a lighter model than pinned: claude-haiku-5-5.*again in a fresh session/],
    ["aaaa00000000001c", [PIN, "claude-haiku-5-5"], /a lighter model than pinned: claude-haiku-5-5.*again in a fresh session/],
    ["aaaa00000000001d", ["claude-fable-5-2"], /another tier than pinned: claude-fable-5-2.*again in a fresh session/],
  ];
  for (const [id, models, reason] of cases) {
    transcript(id, ...models);
    const l = ledger();
    inPanel("panel-served-t", () => l.write(plan(), hunter(id)));
    const v = verdictFor(l.records(), "panel-served-t");
    assert.deepStrictEqual([v.verdict, v.record], ["error", null], models.join());
    assert.match(v.reason, reason);
    assert.match(l.records()[0].served_note, /than pinned: claude-/);
    const res = verifyGauntlet({ sprintId: "SP-SERVED", roles: ["security_claude_hunter"], completionsFile: l.file, requireSignature: true, since: "2000-01-01T00:00:00.000Z" });
    assert.deepStrictEqual([res.roles[0].status, res.roles[0].satisfied], ["not-passed", false], models.join());
    assert.match(res.roles[0].reason, reason);
  }
});

test("any other review on a lighter model still counts, with the served model named", () => {
  transcript("aaaa00000000001e", "claude-sonnet-5-6");
  const l = ledger();
  l.write(plan("product-lead"), { evidenceFile: EVIDENCE, agentId: "aaaa00000000001e" });
  const res = verifyGauntlet({ sprintId: "SP-SERVED", roles: ["product-lead"], completionsFile: l.file, requireSignature: true, since: "2000-01-01T00:00:00.000Z" });
  assert.deepStrictEqual([res.roles[0].satisfied, res.roles[0].model_note], [true, `ran on claude-sonnet-5-6, not the pinned ${PIN}`]);
});

test("the binding pass: a second run with a verified model carries, a signed fail from an unverified one still holds", () => {
  transcript("aaaa000000000009", PIN);
  const l = ledger();
  inPanel("panel-served-c", () => {
    l.write(plan(), hunter());
    l.write(plan(), hunter("aaaa000000000009"));
  });
  assert.strictEqual(verdictFor(l.records(), "panel-served-c").verdict, "pass");
  inPanel("panel-served-c", () => l.write(plan(), { evidenceFile: file("fail.json", JSON.stringify({ verdict: "fail" })), packetFile: PACKET }));
  assert.strictEqual(verdictFor(l.records(), "panel-served-c").verdict, "fail");
});

test("an older record, with no served fields, is judged as before", () => {
  const l = ledger();
  inPanel("panel-served-d", () => l.write(plan(), hunter()));
  const { served_model, served_source, requested_model, served_note, attest_sig, ...old } = l.records()[0];
  old.attest_sig = signRecord(old);
  assert.strictEqual(verdictFor([old], "panel-served-d").verdict, "pass");
  const res = verifyGauntlet({ sprintId: "SP-SERVED", roles: ["security_claude_hunter"], records: [old], requireSignature: true, since: "2000-01-01T00:00:00.000Z" });
  assert.deepStrictEqual([res.ok, res.roles[0].status], [true, "ran"]);
  assert.strictEqual(res.roles[0].model_note, `pinned ${PIN}; served model unknown`);
});

const OLDER_SECRET = Buffer.from("11".repeat(32), "hex");
const OLDER_RECORD = `{
  "role": "security_claude_hunter",
  "shape": "in-process-agent",
  "provider": "claude",
  "model": "claude-opus-5-5",
  "tool_id": "epsilon-runtime",
  "panel_run_id": "panel-older-record",
  "code_sha": "0123456789abcdef0123456789abcdef01234567",
  "output_digest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "evidence_sha": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "completed_at": "2026-12-01T12:00:00.000Z",
  "started_at": "2026-12-01T11:59:00.000Z",
  "verdict": "pass",
  "ok": true,
  "fallback": false,
  "sprint_id": "SP-SERVED",
  "dispatch_id": "older-record-1",
  "packet_sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  "attest_sig": "edc7d0a35b231e748901a86af7127e5cb837bef0b72ae79f23479c37637949a3"
}`;

test("a record signed by the code before served models verifies unchanged, and not with one character changed", () => {
  const rec = JSON.parse(OLDER_RECORD);
  assert.strictEqual(verifyRecord(rec, OLDER_SECRET), true);
  for (const field of ["role", "verdict", "completed_at", "packet_sha256", "attest_sig"]) {
    const v = rec[field];
    const changed = v.slice(0, -1) + (v.endsWith("0") ? "1" : "0");
    assert.strictEqual(verifyRecord({ ...rec, [field]: changed }, OLDER_SECRET), false, field);
  }
});

test("gauntlet-verify prints the served model; only the binding pass is held on an unknown one", () => {
  transcript("aaaa00000000000a", OTHER);
  const l = ledger();
  l.write(plan("product-lead"), { evidenceFile: EVIDENCE, agentId: "aaaa00000000000a" });
  l.write(plan("design-lead"), { evidenceFile: EVIDENCE });
  l.write(plan(), hunter());
  const res = verifyGauntlet({ sprintId: "SP-SERVED", roles: ["product-lead", "design-lead", "security_claude_hunter"], completionsFile: l.file, requireSignature: true, since: "2000-01-01T00:00:00.000Z" });
  assert.deepStrictEqual(res.roles.map((r) => [r.status, r.satisfied, r.model_note]), [
    ["ran", true, `ran on ${OTHER}, not the pinned ${PIN}`],
    ["ran", true, `pinned ${PIN}; served model unknown`],
    ["not-passed", false, `pinned ${PIN}; served model unknown`],
  ]);
  assert.match(res.roles[2].reason, /served model not verified.*again in a fresh session/);
  const cli = spawnSync(process.execPath, [path.join(ROOT, "scripts/dispatch/gauntlet-verify.js"), "--roles", "product-lead,design-lead,security_claude_hunter", "--sprint", "SP-SERVED", "--since", "2000-01-01T00:00:00.000Z", "--completions", l.file], { encoding: "utf8", env: { ...process.env } });
  assert.ok(cli.stdout.includes(`ran on ${OTHER}, not the pinned ${PIN}`), cli.stdout);
  assert.ok(cli.stdout.includes(`pinned ${PIN}; served model unknown`), cli.stdout);
  assert.ok(!cli.stdout.includes(`claude/${PIN}`), "the pinned name is never printed as what ran");
});

test("the hand-off check refuses an unverified hunter before the runner starts", () => {
  const l = ledger();
  inPanel("panel-served-e", () => l.write(plan(), hunter()));
  const rec = l.records()[0];
  const prompt = file("prompt.txt", fs.readFileSync(PACKET, "utf8"));
  const out = rt.checkSecurityHandoffDispatch(prompt, { packet_sha256: sha(fs.readFileSync(PACKET)), code_sha: rec.code_sha, panel_run_id: "panel-served-e" }, "SP-SERVED", {
    readLedger: () => [rec],
    readTreeState: () => ({ code_sha: rec.code_sha, clean: true, changed: [] }),
  });
  assert.strictEqual(out.ok, false);
  assert.match(out.reason, /served model not verified/);
});

const handback = (message) => ({ type: "tool_use", name: "SubagentHandback", input: { message } });
const FINAL_FAIL = JSON.stringify({ verdict: "fail", findings: [1] });
const UNTOLD = ["unknown", "none"];

test("a review that an earlier reply only quoted is not the helper's: only the last reply is", () => {
  rows("eeee000000000001", reply(PIN, said(`the packet shows an example ${REVIEW}`)), reply(PIN, said(FINAL_FAIL)));
  assert.deepStrictEqual(recorded("eeee000000000001"), UNTOLD);
  rows("eeee000000000002", reply(PIN, said(REVIEW)), reply(OTHER, { type: "tool_use", name: "Read", input: {} }));
  assert.deepStrictEqual(recorded("eeee000000000002"), UNTOLD);
});

test("with a handback, its last message is the delivery; an earlier one and the texts are not", () => {
  rows("eeee000000000003", reply(PIN, handback(REVIEW)), reply(PIN, handback(FINAL_FAIL)));
  assert.deepStrictEqual(recorded("eeee000000000003"), UNTOLD, "superseded by a later handback");
  rows("eeee000000000004", reply(PIN, said(REVIEW)), reply(PIN, handback(FINAL_FAIL)));
  assert.deepStrictEqual(recorded("eeee000000000004"), UNTOLD, "said, then another thing handed back");
  rows("eeee000000000005", reply(PIN, handback(REVIEW)), reply(PIN, said("Handed back.")));
  assert.deepStrictEqual(recorded("eeee000000000005"), [PIN, "transcript"]);
});

test("one reply written over several lines is one delivery", () => {
  const part = (content) => ({ type: "assistant", message: { id: "msg_1", model: PIN, content: [content] } });
  rows("eeee000000000006", part(said(REVIEW)), part({ type: "thinking", thinking: "x" }), part(said("That is the review.")));
  assert.deepStrictEqual(recorded("eeee000000000006"), [PIN, "transcript"]);
});

test("another helper of the session is compared by the same rule", () => {
  const folder = path.join(TMP, "config", "projects", "some-project", "session-final-rule", "subagents");
  fs.mkdirSync(folder, { recursive: true });
  rowsIn(folder, "eeee000000000007", reply(PIN, said(REVIEW)));
  rowsIn(folder, "eeee000000000008", reply("claude-sonnet-5-6", said(`quoting ${REVIEW}`)), reply("claude-sonnet-5-6", said(FINAL_FAIL)));
  assert.deepStrictEqual(recorded("eeee000000000007"), [PIN, "transcript"]);
});
