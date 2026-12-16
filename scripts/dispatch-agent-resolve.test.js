#!/usr/bin/env node
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { dispatchTarget, packetSha256, presetDispatchId, panelPacketFlag, makeDispatchId } = require("./dispatch-agent");

const ROOT = __dirname;
const REPO = path.join(ROOT, "..");
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failures.push(`${name}: ${e.message}`); }
}
const known = (claude, openai, antigravity) => ({
  state: "known",
  providers: { claude: { signedIn: claude }, openai: { signedIn: openai }, antigravity: { signedIn: antigravity } },
});
const tmpManifest = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "da-res-"));
  const f = path.join(d, "manifest.json");
  fs.writeFileSync(f, "{}\n");
  return f;
};
const resolveOpts = () => ({ manifestPath: tmpManifest(), toolPresent: () => true });
const pick = (role, extra) => dispatchTarget({ role, providerOverride: null, modelOverride: null, prompt: "hi", needsWorkspace: false, ...extra });

test("codex signed out: beta lands on the next chain entry (agy) and the record fields name the skip", () => {
  const t = pick("beta", { seams: { signin: known(true, false, true), resolveOpts: resolveOpts() } });
  assert.strictEqual(t.ok, true);
  assert.deepStrictEqual(t.runOpts, { provider: "antigravity", model: "gemini-4-carbon-high", effort: null });
  assert.strictEqual(t.recordFields.chain_index, 2);
  assert.strictEqual(t.recordFields.signin_state, "known");
  assert.deepStrictEqual(t.recordFields.skipped.map((s) => [s.index, s.provider, s.reason]), [[0, "openai", "not-signed-in"], [1, "openai", "not-signed-in"]]);
});
test("all signed in: beta runs its pin with the pin's effort passed explicitly", () => {
  const t = pick("beta", { seams: { signin: known(true, true, true), resolveOpts: resolveOpts() } });
  assert.deepStrictEqual(t.runOpts, { provider: "openai", model: "gpt-6.3-astra", effort: "high" });
  assert.strictEqual(t.recordFields.chain_index, 0);
});
test("a prompt over 32,000 characters moves research-lead off agy to codex", () => {
  const t = pick("research-lead", { prompt: "x".repeat(32001), seams: { signin: known(true, true, true), resolveOpts: resolveOpts() } });
  assert.deepStrictEqual([t.provider, t.recordFields.chain_index, t.recordFields.skipped[0].reason], ["openai", 2, "prompt-too-long"]);
});
test("--needs-workspace moves research-lead off agy even when the sign-in record is unknown", () => {
  const t = pick("research-lead", { needsWorkspace: true, seams: { signin: { state: "unknown", reason: "no record" }, resolveOpts: resolveOpts() } });
  assert.deepStrictEqual([t.provider, t.recordFields.signin_state, t.recordFields.skipped[0].reason], ["openai", "unknown", "needs-workspace"]);
});
test("unknown sign-in record: the pin runs (index 0)", () => {
  const t = pick("beta", { seams: { signin: { state: "unknown", reason: "stale" }, resolveOpts: resolveOpts() } });
  assert.deepStrictEqual([t.provider, t.recordFields.chain_index, t.recordFields.signin_state], ["openai", 0, "unknown"]);
});
test("the fail-closed security panel role is refused when the walk leaves its first lab (no override)", () => {
  const t = pick("security-reviewer", { seams: { signin: known(true, true, false), resolveOpts: resolveOpts() } });
  assert.strictEqual(t.ok, false);
  assert.match(t.error, /fails closed on lab-diversity loss.*dispatch-review/);
  const head = pick("security-reviewer", { seams: { signin: known(true, true, true), resolveOpts: resolveOpts() } });
  assert.deepStrictEqual([head.ok, head.provider, head.recordFields.chain_index], [true, "antigravity", 0], "its first lab signed in: runs");
  const over = dispatchTarget({ role: "security-reviewer", providerOverride: "openai", modelOverride: "gpt-5.6-sol", prompt: "hi", seams: { signin: known(true, true, false) } });
  assert.deepStrictEqual([over.ok, over.provider], [true, "openai"], "the panel runner's explicit per-pass override is unaffected");
  const other = pick("research-lead", { seams: { signin: known(true, true, false), resolveOpts: resolveOpts() } });
  assert.deepStrictEqual([other.ok, other.provider], [true, "openai"], "a role without the fail-closed rule still walks");
});
test("an explicit --provider/--model override wins over the resolver", () => {
  const t = dispatchTarget({ role: "beta", providerOverride: "antigravity", modelOverride: "gemini-3.8-flash", prompt: "hi", seams: { signin: known(true, true, true) } });
  assert.deepStrictEqual([t.provider, t.runOpts.provider, t.runOpts.model, t.recordFields.resolve_source], ["antigravity", "antigravity", "gemini-3.8-flash", "override"]);
});
test("a resolver failure falls back to the pin; an unreadable pin still fails closed", () => {
  const boom = { resolveRole() { throw new Error("preset unreadable"); }, readSigninState() { return { state: "unknown" }; } };
  const t = pick("beta", { seams: { modelResolve: boom, providerForRoleStrict: () => "openai" } });
  assert.deepStrictEqual([t.ok, t.provider, t.recordFields.resolve_source], [true, "openai", "pin-resolver-error"]);
  assert.match(t.resolverError, /preset unreadable/);
  const closed = pick("beta", { seams: { modelResolve: boom, providerForRoleStrict: () => { throw new Error("manifest unreadable"); } } });
  assert.strictEqual(closed.ok, false);
  assert.match(closed.error, /manifest unreadable/);
});
test("a role the resolver does not know keeps the old pin path", () => {
  const t = pick("no-such-role", { seams: { signin: known(true, true, true), resolveOpts: resolveOpts(), providerForRoleStrict: () => "openai" } });
  assert.deepStrictEqual([t.provider, t.recordFields.resolve_source], ["openai", "pin-unknown-role"]);
});

test("CLI --resolve-only: a stamped record with Codex signed out routes beta to agy (entry 2) and names the skip", () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "da-res-proj-"));
  const cp = (rel) => {
    const to = path.join(proj, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(REPO, rel), to);
  };
  cp(".claude/paths.json");
  cp(".claude/agents/_org/role-registry.json");
  for (const f of fs.readdirSync(path.join(REPO, ".claude/agents/_org/presets"))) cp(`.claude/agents/_org/presets/${f}`);
  fs.writeFileSync(path.join(proj, ".claude", "manifest.json"), "{}\n");
  const env = { ...process.env, CLAUDE_PROJECT_DIR: proj, DISPATCH_LEDGER_DIR: path.join(proj, "ledger") };
  const where = spawnSync(process.execPath, ["-e", `process.stdout.write(require(${JSON.stringify(path.join(ROOT, "dispatch", "model-resolve.js"))}).signinCachePath({}))`], { env, encoding: "utf8" });
  const cache = where.stdout.trim();
  assert.ok(cache.startsWith(proj), `the sign-in record path is inside the seeded project: ${cache}`);
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, JSON.stringify({
    schema: "mc/model-signin/v1",
    writer: { tool: "scripts/dispatch/signin.js", version: 1 },
    ts: new Date().toISOString(),
    providers: {
      claude: { signedIn: true, method: "claude.ai", exit: 0 },
      openai: { signedIn: false, method: "codex login status", exit: 1 },
      antigravity: { signedIn: true, method: "agy models", exit: 0, served: ["gemini-4-carbon-high"] },
    },
  }));
  const promptFile = path.join(proj, "p.md");
  fs.writeFileSync(promptFile, "hello");
  const r = spawnSync(process.execPath, [path.join(ROOT, "dispatch-agent.js"), "beta", promptFile, "--resolve-only"], { env, encoding: "utf8", timeout: 60000 });
  const line = r.stdout.split("\n").map((l) => l.trim()).find((l) => l.startsWith("{"));
  assert.ok(line, r.stdout + r.stderr);
  const out = JSON.parse(line);
  assert.deepStrictEqual([out.provider, out.model, out.chain_index, out.signin_state], ["antigravity", "gemini-4-carbon-high", 2, "known"]);
  assert.deepStrictEqual(out.skipped.map((s) => [s.provider, s.reason]), [["openai", "not-signed-in"], ["openai", "not-signed-in"]]);
  assert.strictEqual(r.status, 0);
});

test("the completion record carries the FULL sha256 of the prompt bytes it sent (packet_sha256)", () => {
  const text = "review packet é line";
  const want = require("crypto").createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
  assert.equal(packetSha256(text), want);
  assert.equal(packetSha256(Buffer.from(text, "utf8")), want);
  assert.notEqual(packetSha256(text + "x"), want);
  const src = fs.readFileSync(path.join(ROOT, "dispatch-agent.js"), "utf8");
  assert.ok(/packet_sha256:\s*packetSha256\(prompt\)/.test(src), "recordCompletion must write packet_sha256 from the prompt it sent");
});

function runStubbed(extraArgs = [], { role = "security-reviewer", extraEnv = {}, available = "true", run = null, slot = "({})", promptText = "review this", promptPath = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "da-id-"));
  const preload = path.join(dir, "stub.js");
  const lib = (...p) => JSON.stringify(path.join(ROOT, ...p));
  const defaultRun = `() => ({ ok: true, provider: "openai", model: "gpt-6.2-sol", output: '{"verdict":"pass"}' })`;
  fs.writeFileSync(preload, [
    `const providers = require(${lib("hooks", "lib", "providers.js")});`,
    `providers.providerAvailable = () => ${available};`,
    `providers.runProvider = ${run || defaultRun};`,
    `const slots = require(${lib("hooks", "lib", "concurrency-lock.js")});`,
    `slots.acquireSlotSync = () => ${slot};`,
    `slots.releaseSlot = () => {};`,
    `require(${lib("agents", "provider-trace.js")}).record = () => {};`,
  ].join("\n"));
  const prompt = promptPath || path.join(dir, "prompt.txt");
  if (!promptPath) fs.writeFileSync(prompt, promptText);
  const env = { ...process.env, DISPATCH_LEDGER_DIR: path.join(dir, "ledger"), MC_ATTEST_SECRET_FILE: path.join(dir, "secret"), ...extraEnv };
  delete env.CLAUDE_PROJECT_DIR;
  const r = spawnSync(process.execPath, ["-r", preload, path.join(ROOT, "dispatch-agent.js"), role, prompt, "--provider", "openai", "--model", "gpt-6.2-sol", ...extraArgs], { env, encoding: "utf8", timeout: 60000 });
  const ledger = path.join(dir, "ledger", "dispatch-completions.jsonl");
  const rows = fs.existsSync(ledger) ? fs.readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const last = r.stdout.trim().split("\n").filter(Boolean).pop();
  let envelope = null;
  try { envelope = last ? JSON.parse(last) : null; } catch { envelope = null; }
  return { r, rows, envelope, secretFile: env.MC_ATTEST_SECRET_FILE };
}
test("the printed envelope carries the dispatch id that the signed completion record carries", () => {
  const { r, rows, envelope } = runStubbed();
  assert.strictEqual(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  const done = rows.filter((x) => x.phase !== "started");
  assert.strictEqual(done.length, 1);
  assert.ok(typeof envelope.dispatch_id === "string" && envelope.dispatch_id, "the envelope names its dispatch");
  assert.strictEqual(envelope.dispatch_id, done[0].dispatch_id);
  assert.deepStrictEqual([envelope.ok, envelope.provider, envelope.parsed.verdict], [true, "openai", "pass"], "the other envelope fields are unchanged");
});
test("presetDispatchId: absent flag -> null; an id shaped like the ones this script makes -> that id; anything else throws", () => {
  const id = makeDispatchId();
  assert.strictEqual(presetDispatchId(["--provider", "openai"]), null);
  assert.strictEqual(presetDispatchId(undefined), null);
  assert.strictEqual(presetDispatchId(["--dispatch-id", id, "--provider", "openai"]), id);
  for (const bad of [[], ["d-x"], ["d-abc-1234567"], ["d-abc-1234567G"], ["D-abc-12345678"], ["d-abc-12345678 "], ["--provider"], ["d-abc-12345678\nx"]]) {
    assert.throws(() => presetDispatchId(["--dispatch-id", ...bad]), /--dispatch-id/, JSON.stringify(bad));
  }
  assert.throws(() => presetDispatchId(["--dispatch-id", id, "--dispatch-id", id]), /more than once/);
});
test("each lab record carries the dispatch id the runner gave it", () => {
  const id = makeDispatchId();
  const { r, rows, envelope, secretFile } = runStubbed(["--dispatch-id", id]);
  assert.strictEqual(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  assert.ok(rows.length >= 2, "a started row and a completion record");
  assert.ok(rows.every((x) => x.dispatch_id === id), "every row this dispatch wrote names the given id");
  const done = rows.filter((x) => x.phase !== "started");
  assert.strictEqual(done.length, 1);
  assert.strictEqual(envelope.dispatch_id, id);
  const hex = fs.readFileSync(secretFile, "utf8").trim();
  const { verifyRecord } = require("./dispatch/attest-signing");
  assert.strictEqual(verifyRecord(done[0], Buffer.from(hex, "hex")), true, "the completion record with the given id is signed");
});
test("panelPacketFlag: absent -> null; <index>/<count> with a dispatch id -> that packet; anything else throws", () => {
  const id = makeDispatchId();
  assert.strictEqual(panelPacketFlag(["--dispatch-id", id]), null);
  assert.strictEqual(panelPacketFlag(undefined), null);
  assert.deepStrictEqual(panelPacketFlag(["--dispatch-id", id, "--panel-packet", "2/3"]), { index: 2, count: 3 });
  assert.deepStrictEqual(panelPacketFlag(["--panel-packet", "8/8", "--dispatch-id", id]), { index: 8, count: 8 });
  for (const bad of [[], ["0/2"], ["3/2"], ["1/1"], ["01/2"], ["1/02"], [" 1/2"], ["1/2 "], ["1/2\nx"], ["1-2"], ["a/b"], ["1/10000"], ["--provider"]]) {
    assert.throws(() => panelPacketFlag(["--dispatch-id", id, "--panel-packet", ...bad]), /--panel-packet/, JSON.stringify(bad));
  }
  assert.throws(() => panelPacketFlag(["--dispatch-id", id, "--panel-packet", "1/2", "--panel-packet", "1/2"]), /more than once/);
  assert.throws(() => panelPacketFlag(["--dispatch-id", id, "--panel-packet=1/2"]), /next argument/);
  assert.throws(() => panelPacketFlag(["--panel-packet", "1/2"]), /only given with --dispatch-id/);
});
test("a lab child of a run of several packets signs its packet mark on its record; a malformed mark refuses the dispatch with no record", () => {
  const id = makeDispatchId();
  const { r, rows, secretFile } = runStubbed(["--dispatch-id", id, "--panel-packet", "2/3"]);
  assert.strictEqual(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  const done = rows.filter((x) => x.phase !== "started");
  assert.strictEqual(done.length, 1);
  assert.deepStrictEqual(done[0].panel_packet, { index: 2, count: 3 }, "the record says which packet of how many it reviewed");
  const hex = fs.readFileSync(secretFile, "utf8").trim();
  const { verifyRecord } = require("./dispatch/attest-signing");
  assert.strictEqual(verifyRecord(done[0], Buffer.from(hex, "hex")), true, "the marked record is signed");
  const { panel_packet, ...dropped } = done[0];
  assert.ok(panel_packet);
  assert.strictEqual(verifyRecord(dropped, Buffer.from(hex, "hex")), false, "dropping the mark breaks the signature");
  const plain = runStubbed(["--dispatch-id", makeDispatchId()]).rows.filter((x) => x.phase !== "started");
  assert.ok(plain.length === 1 && !("panel_packet" in plain[0]), "a one-packet lab record carries no mark");
  const bad = runStubbed(["--dispatch-id", makeDispatchId(), "--panel-packet", "3/2"]);
  assert.strictEqual(bad.r.status, 2, "a malformed mark refuses the dispatch");
  assert.deepStrictEqual(bad.rows.filter((x) => x.phase !== "started"), [], "and writes no record");
});
test("a lab dispatch never writes a runner start record, whatever role, env or flag it is given", () => {
  const pv = require("./dispatch/provenance-verifier");
  const startEnv = { MC_ROLE: pv.PANEL_START_ROLE, MC_SHAPE: pv.PANEL_START_SHAPE, MC_PANEL_START_ROLE: pv.PANEL_START_ROLE, MC_PANEL_START_SHAPE: pv.PANEL_START_SHAPE, MC_PANEL_RUN_ID: "panel-x" };
  for (const [args, opts] of [[[], { extraEnv: startEnv }], [["--shape", pv.PANEL_START_SHAPE, "--role", pv.PANEL_START_ROLE], { extraEnv: startEnv }], [[], { role: pv.PANEL_START_ROLE, extraEnv: startEnv }]]) {
    const { rows } = runStubbed(args, opts);
    assert.ok(!rows.some((x) => pv.isPanelStartRecord(x)), JSON.stringify([args, opts.role]));
    assert.ok(rows.every((x) => x.shape !== pv.PANEL_START_SHAPE), "the lab writer never stamps the start shape");
  }
  const asStart = runStubbed([], { role: pv.PANEL_START_ROLE });
  const done = asStart.rows.filter((x) => x.phase !== "started");
  if (done.length === 0) assert.notStrictEqual(asStart.r.status, 0, "no record means the dispatch was refused");
  assert.ok(done.every((x) => x.shape === pv.CROSS_PROVIDER_SHAPE), "a lab record given the start role keeps the cross-provider shape");
  const withEnv = runStubbed([], { extraEnv: startEnv }).rows.filter((x) => x.phase !== "started");
  assert.equal(withEnv.length, 1);
  assert.deepStrictEqual([withEnv[0].role, withEnv[0].shape], ["security-reviewer", pv.CROSS_PROVIDER_SHAPE]);
});
test("a malformed --dispatch-id is refused with exit 2 and no record", () => {
  for (const bad of [["--dispatch-id", "not-an-id"], ["--dispatch-id"], ["--dispatch-id", "d-abc-12345678", "--dispatch-id", "d-abc-87654321"]]) {
    const { r, rows } = runStubbed(bad);
    assert.strictEqual(r.status, 2, `${JSON.stringify(bad)} exit ${r.status}`);
    assert.match(r.stderr, /dispatch_id_malformed/);
    assert.deepStrictEqual(rows, [], "no record is written");
  }
});

test("presetDispatchId refuses the --dispatch-id=<id> form, alone or beside the spaced form", () => {
  const id = makeDispatchId();
  for (const args of [["--dispatch-id=" + id], ["--dispatch-id="], ["--dispatch-id", id, "--dispatch-id=" + id], ["--dispatch-id=" + id, "--dispatch-id", id]]) {
    assert.throws(() => presetDispatchId(args), /--dispatch-id/, JSON.stringify(args));
  }
  const { r, rows } = runStubbed(["--dispatch-id=" + id]);
  assert.strictEqual(r.status, 2, "exit " + r.status);
  assert.match(r.stderr, /dispatch_id_malformed/);
  assert.deepStrictEqual(rows, [], "refused before any record, and no id is minted in its place");
});
test("a dispatch handed an id leaves one signed ok:false record for it on every way it stops before its review", () => {
  const { verifyRecord } = require("./dispatch/attest-signing");
  const cases = [
    ["the lab CLI is not available", { available: "false" }, 1],
    ["no concurrency slot", { slot: "null" }, 1],
    ["the provider call throws", { run: "() => { throw new Error('provider call failed'); }" }, 1],
    ["an empty prompt", { promptText: "   " }, 2],
    ["a missing prompt file", { promptPath: path.join(os.tmpdir(), "da-id-no-such-prompt-" + process.pid + ".txt") }, 2],
  ];
  for (const [why, opts, status] of cases) {
    const id = makeDispatchId();
    const { r, rows, secretFile } = runStubbed(["--dispatch-id", id], { ...opts, extraEnv: { MC_PANEL_RUN_ID: "panel-stop-1" } });
    assert.strictEqual(r.status, status, why + ": exit " + r.status + ": " + r.stderr);
    const done = rows.filter((x) => x.phase !== "started");
    assert.strictEqual(done.length, 1, why + ": exactly one record for the id");
    const rec = done[0];
    assert.deepStrictEqual([rec.dispatch_id, rec.ok, rec.failure_kind, rec.shape, rec.panel_run_id], [id, false, "stopped_before_review", "subprocess-cross-provider", "panel-stop-1"], why);
    assert.notStrictEqual(rec.exit_code, 0, why);
    const hex = fs.readFileSync(secretFile, "utf8").trim();
    assert.strictEqual(verifyRecord(rec, Buffer.from(hex, "hex")), true, why + ": the record is signed");
  }
  const plain = runStubbed([], { available: "false" });
  assert.strictEqual(plain.r.status, 1);
  assert.deepStrictEqual(plain.rows.filter((x) => x.phase !== "started"), []);
  const id = makeDispatchId();
  const normal = runStubbed(["--dispatch-id", id]);
  assert.strictEqual(normal.r.status, 0, normal.r.stderr);
  assert.strictEqual(normal.rows.filter((x) => x.phase !== "started").length, 1, "one record, the review's own");
});
test("an id the runner named whose lab stopped early cannot be filled in later: a second record for it refuses the run", () => {
  const pv = require("./dispatch/provenance-verifier");
  const { signRecord, verifyRecord } = require("./dispatch/attest-signing");
  const id = makeDispatchId();
  const { rows, secretFile } = runStubbed(["--dispatch-id", id], { available: "false", extraEnv: { MC_PANEL_RUN_ID: "panel-stop-2" } });
  const stopped = rows.find((x) => x.phase !== "started");
  assert.ok(stopped, "the stopped dispatch left its record");
  const key = Buffer.from(fs.readFileSync(secretFile, "utf8").trim(), "hex");
  const sign = (o) => { const c = { ...o }; delete c.attest_sig; return { ...c, attest_sig: signRecord(c, key) }; };
  const t = new Date(Date.parse(stopped.started_at) - 1000).toISOString();
  const start = sign({
    role: pv.PANEL_START_ROLE, shape: pv.PANEL_START_SHAPE, dispatch_id: makeDispatchId(), panel_run_id: "panel-stop-2", started_at: t, completed_at: t,
    packet_sha256: stopped.packet_sha256, panel_invocation_id: "pi-" + "c".repeat(32), panel_lanes: [{ dispatch_id: id, provider: "openai" }],
    panel_hunter_dispatch_ids: [], panel_outcome_dispatch_id: makeDispatchId(),
  });
  const verify = (r) => verifyRecord(r, key);
  const before = pv.selectPanelInvocation([start, stopped], { panelRunId: "panel-stop-2", verify });
  assert.deepStrictEqual([before.ok, before.labRecords.length, before.lanes[0].record && before.lanes[0].record.ok], [true, 1, false], "the stopped lane is a dead lane: " + JSON.stringify(before.rejected));
  const later = sign({ ...stopped, ok: true, fallback: false, output_digest: "sha256:late", completed_at: new Date().toISOString() });
  const after = pv.selectPanelInvocation([start, stopped, later], { panelRunId: "panel-stop-2", verify });
  assert.strictEqual(after.ok, false, "a later record carrying the named id refuses the run");
  assert.match(after.reason, /two signed records carry one dispatch id the runner start names/);
});

test("the retired role name \"reviewer\" is refused by name, with the names to use instead", () => {
  const t = pick("reviewer", { seams: { signin: known(true, true, true), resolveOpts: resolveOpts() } });
  assert.strictEqual(t.ok, false);
  assert.strictEqual(t.code, "retired-role-name");
  assert.match(t.error, /"reviewer" is a retired role name/);
  assert.match(t.error, /backend-reviewer/);
  const forced = pick("reviewer", { providerOverride: "openai", modelOverride: "gpt-6.2-sol", seams: { signin: known(true, true, true), resolveOpts: resolveOpts() } });
  assert.strictEqual(forced.ok, false);
  assert.strictEqual(forced.code, "retired-role-name");
});
test("the real command refuses \"reviewer\" and prints no provider/model pair", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "da-ret-"));
  try {
    const prompt = path.join(dir, "p.txt");
    fs.writeFileSync(prompt, "hi\n");
    const r = spawnSync(process.execPath, [path.join(ROOT, "dispatch-agent.js"), "reviewer", prompt, "--resolve-only"], { encoding: "utf8" });
    assert.notStrictEqual(r.status, 0);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.code, "retired-role-name");
    assert.ok(!("provider" in out) && !("model" in out), r.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

if (failures.length) {
  console.error(failures.join("\n"));
  console.error(`FAIL [dispatch-agent-resolve.test] ${failures.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`OK   [dispatch-agent-resolve.test] ${passed} passed`);
