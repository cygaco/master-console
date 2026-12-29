"use strict";
const mcEnv = require("../hooks/lib/mc-env");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
mcEnv.setEnv("ATTEST_SECRET_FILE", path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ert-handoff-secret-")), "secret"));
require("../lib/hermetic-events-home").pin({ realRoot: path.resolve(__dirname, "..", ".."), prefix: "ert-handoff-events-" });
const { test } = require("node:test");
const assert = require("node:assert");
const rt = require("./epsilon-runtime");
const pv = require("../dispatch/provenance-verifier");
const { signRecord, verifyRecord } = require("../dispatch/attest-signing");

const SPRINT = "SP-HANDOFF-T1";
const ROLES = {
  "backend-reviewer": { provider: "openai", model: "gpt-5.5", kind: "reviewer", binding_verdict: true, home: "engineering" },
  "security-reviewer": {
    provider: "openai", model: "gpt-5.5", kind: "reviewer", binding_verdict: true, home: "engineering",
    second_pass: { provider: "antigravity", model: "g" }, third_pass: { provider: "claude", model: "c", route: "in-process" },
  },
};
const PASSES_WHEN = { default: ["primary"], "risk_surface:security": ["primary", "second_pass", "third_pass"] };
const REGISTRY = {
  rows: [
    { role: "backend-reviewer", step: "gauntlet", condition: "always", mode: "block", order: 20 },
    { role: "security-reviewer", step: "gauntlet", condition: "always", mode: "block", order: 40, passes_when: PASSES_WHEN },
  ],
};
const COMP = { unit_types: ["backend"], max_risk: "low", domains: [] };
const ALL_PASSES = ["primary", "second_pass", "third_pass"];
function decision({ securityPasses = ALL_PASSES, securityFiles = ["scripts/sprint/x.js"], securityHit = true } = {}) {
  return {
    package: "touchpoint",
    focused: { files: ["scripts/sprint/x.js"], tests: ["scripts/sprint/x.test.js"] },
    touchpoint: { files: [] },
    trailer: { change: "bugfix", blast: "minor" },
    security: { hit: securityHit, by: securityHit ? ["path"] : [] },
    stages: [
      { stage: 1, name: "sanity", kind: "tests", files: ["scripts/sprint/x.test.js"], stop_on_fail: true },
      { stage: 4, name: "review", kind: "agents", stop_on_fail: true, roster: [{ role: "backend-reviewer", passes: ["primary"], scope: "focused+touchpoint", files: ["scripts/sprint/x.js"] }] },
      { stage: 5, name: "security-deep", kind: "agents", stop_on_fail: true, roster: [{ role: "security-reviewer", passes: securityPasses, scope: "focused+touchpoint", files: securityFiles }] },
    ],
  };
}
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const HANDOFF_BASE = tmp("ert-handoff-dir-");
const CODE = "a".repeat(40);
const cleanTree = () => ({ code_sha: CODE, clean: true });

function harness(extra = {}) {
  const runs = [];
  const spawns = [];
  const verifies = [];
  const consults = [];
  const opts = {
    registry: REGISTRY,
    roles: ROLES,
    dispatch: true,
    handoffDir: HANDOFF_BASE,
    readTreeState: cleanTree,
    logFn: (c, d) => consults.push({ c, d }),
    run: (...a) => { runs.push(a); return { status: 0, stdout: "ok" }; },
    spawn: (a, sid, o) => { spawns.push({ role: a.role, promptFile: o.promptFile, env: o.env }); return { spawned: true, ok: true, recorded: true, route: a.route, review_verdict: "pass" }; },
    verifyGauntlet: (args) => { verifies.push(args); return { ok: true, roles: args.roles.map((role) => ({ role, satisfied: true, status: "ran" })), labels: [] }; },
    claudeOnlyOptIn: () => false,
    checkSignedIn: () => { throw new Error("the sign-in check must not run here"); },
    ...extra,
  };
  return { opts, runs, spawns, verifies, consults };
}

function phaseOne(dec = decision()) {
  const h = harness();
  const out = rt.conductGauntletStep(COMP, SPRINT, dec, h.opts);
  assert.strictEqual(out.halt_reason, rt.SECURITY_HUNTER_REQUIRED, JSON.stringify(out.halt_reason));
  const file = out.security_handoff.file;
  return { out, file, handoff: JSON.parse(fs.readFileSync(file, "utf8")), h };
}

function hunterRecord(handoff, over = {}) {
  const evidenceSha = sha("hunter return bytes");
  const packetSha = over.packet_sha256 || handoff.packet_sha256;
  const r = {
    dispatch_id: "d-hunter-1", role: pv.HUNTER_ROLE, provider: "claude", shape: pv.IN_PROCESS_SHAPE, ok: true, fallback: false,
    verdict: "pass", sprint_id: SPRINT, panel_run_id: handoff.panel_run_id, completed_at: new Date().toISOString(),
    started_at: new Date().toISOString(), evidence_sha: evidenceSha, packet_sha256: packetSha, code_sha: CODE,
    output_digest: pv.hunterBindingDigest(packetSha, evidenceSha), ...over,
  };
  if (over.unsigned !== true) r.attest_sig = signRecord(r);
  delete r.unsigned;
  return r;
}

test("phase 1: a step that needs the hunter writes the packet copy and the hand-off, runs no stage and dispatches nothing", () => {
  const h = harness();
  const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
  assert.strictEqual(out.halt_reason, rt.SECURITY_HUNTER_REQUIRED);
  assert.deepStrictEqual(h.runs, [], "no stage ran");
  assert.deepStrictEqual(h.spawns, [], "nothing was dispatched");
  assert.deepStrictEqual(h.verifies, [], "nothing was verified");
  assert.deepStrictEqual(h.consults, [], "no consult was emitted");
  assert.deepStrictEqual(out.stage_results, []);
  assert.deepStrictEqual(out.dispatched, []);
  assert.strictEqual(out.verify.ok, false);
  const handoff = JSON.parse(fs.readFileSync(out.security_handoff.file, "utf8"));
  assert.strictEqual(handoff.sprint_id, SPRINT);
  assert.strictEqual(handoff.role, "security-reviewer");
  assert.match(handoff.panel_run_id, /^panel-[0-9a-z]+-[0-9a-z]{8}$/);
  assert.ok(Number.isFinite(Date.parse(handoff.created_at)));
  assert.strictEqual(handoff.code_sha, CODE, "the commit of the reviewed checkout");
  assert.strictEqual(handoff.tree_clean, true);
  assert.strictEqual(path.dirname(path.dirname(out.security_handoff.file)), HANDOFF_BASE);
  const copy = fs.readFileSync(handoff.packet_file);
  assert.strictEqual(sha(copy), handoff.packet_sha256, "the digest is the copy's");
  assert.ok(/REVIEW SCOPE/.test(copy.toString("utf8")), "the copy is the security step's review packet");
  assert.throws(() => fs.writeFileSync(handoff.packet_file, "edited", { flag: "wx" }), "the copy is never overwritten");
  const cmd = handoff.record_command;
  assert.deepStrictEqual(cmd.env, { MC_PANEL_RUN_ID: handoff.panel_run_id });
  const at = (flag) => cmd.argv[cmd.argv.indexOf(flag) + 1];
  assert.strictEqual(at("--role"), pv.HUNTER_ROLE);
  assert.strictEqual(at("--sprint"), SPRINT);
  assert.strictEqual(at("--packet"), handoff.packet_file);
  assert.ok(cmd.argv.includes("record-inprocess"));
  assert.strictEqual(cmd.argv[1], path.join(__dirname, "epsilon-runtime.js"), "the script path is absolute");
  assert.ok(out.message.includes(handoff.packet_file) && out.message.includes("--security-handoff") && out.message.includes(out.security_handoff.file));
});

const NOT_BOTH_OUT = [
  { claude: true, openai: true, antigravity: false },
  { claude: true, openai: false, antigravity: true },
  { openai: null, antigravity: false },
  { openai: false, antigravity: null },
  {},
  null,
];
const BOTH_OUT = () => ({ claude: true, openai: false, antigravity: false });

test("phase 1: the primary tier needs the hunter when the opt-in is on and both other labs are known signed out", () => {
  const primary = () => decision({ securityPasses: ALL_PASSES, securityHit: false });
  const h = harness({ claudeOnlyOptIn: () => true, checkSignedIn: BOTH_OUT });
  const out = rt.conductGauntletStep(COMP, SPRINT, primary(), h.opts);
  assert.strictEqual(out.halt_reason, rt.SECURITY_HUNTER_REQUIRED, out.message);
  assert.deepStrictEqual(h.runs, [], "no stage ran");
  assert.deepStrictEqual(h.spawns, [], "nothing was dispatched");
  assert.deepStrictEqual(h.consults, [], "no consult was emitted");
  const handoff = JSON.parse(fs.readFileSync(out.security_handoff.file, "utf8"));
  assert.strictEqual(handoff.role, "security-reviewer");
  assert.strictEqual(sha(fs.readFileSync(handoff.packet_file)), handoff.packet_sha256);
});

test("phase 1: the primary tier does not stop for the hunter when a lab is signed in or unknown, or the opt-in is off", () => {
  const primary = () => decision({ securityPasses: ALL_PASSES, securityHit: false });
  for (const signedIn of NOT_BOTH_OUT) {
    const h = harness({ claudeOnlyOptIn: () => true, checkSignedIn: () => signedIn });
    const out = rt.conductGauntletStep(COMP, SPRINT, primary(), h.opts);
    assert.strictEqual(out.halt_reason, null, `sign-in ${JSON.stringify(signedIn)}: ${out.message}`);
    assert.deepStrictEqual(h.spawns.map((s) => s.role), ["backend-reviewer", "security-reviewer"]);
    assert.strictEqual(h.spawns[1].env.MC_PANEL_RUN_ID, undefined);
  }
  const off = harness();
  assert.strictEqual(rt.conductGauntletStep(COMP, SPRINT, primary(), off.opts).halt_reason, null);
  assert.deepStrictEqual(off.spawns.map((s) => s.role), ["backend-reviewer", "security-reviewer"]);
  const single = harness({ passesForRole: () => [{ key: "primary", provider: "openai" }], claudeOnlyOptIn: () => true });
  assert.strictEqual(rt.conductGauntletStep(COMP, SPRINT, primary(), single.opts).halt_reason, null);
  assert.strictEqual(rt.conductGauntletStep(COMP, SPRINT, decision(), single.opts).halt_reason, null);
});

test("phase 2 on the primary tier: a bound signed hunter starts the runner on the packet copy under the hand-off's panel run id", () => {
  const primary = () => decision({ securityPasses: ALL_PASSES, securityHit: false });
  const first = harness({ claudeOnlyOptIn: () => true, checkSignedIn: BOTH_OUT });
  const stop = rt.conductGauntletStep(COMP, SPRINT, primary(), first.opts);
  assert.strictEqual(stop.halt_reason, rt.SECURITY_HUNTER_REQUIRED, stop.message);
  const handoff = JSON.parse(fs.readFileSync(stop.security_handoff.file, "utf8"));
  const h = harness({ securityHandoff: stop.security_handoff.file, readLedger: () => [hunterRecord(handoff)], verifyRecord });
  const out = rt.conductGauntletStep(COMP, SPRINT, primary(), h.opts);
  assert.strictEqual(out.halt_reason, null, out.message);
  const sec = h.spawns.find((s) => s.role === "security-reviewer");
  assert.strictEqual(sec.promptFile, handoff.packet_file, "the runner reviews the read-only copy");
  assert.strictEqual(sec.env.MC_PANEL_RUN_ID, handoff.panel_run_id);
});

test("phase 1: a multi-pass tier without the hunter's pass needs it only with the opt-in on and both other labs known signed out", () => {
  const labsOnly = () => [{ key: "primary", provider: "openai" }, { key: "second_pass", provider: "antigravity" }];
  const both = harness({ passesForRole: labsOnly, claudeOnlyOptIn: () => true, checkSignedIn: () => ({ claude: true, openai: false, antigravity: false }) });
  assert.strictEqual(rt.conductGauntletStep(COMP, SPRINT, decision(), both.opts).halt_reason, rt.SECURITY_HUNTER_REQUIRED);
  assert.deepStrictEqual(both.spawns, []);
  for (const signedIn of [{ openai: null, antigravity: false }, { openai: false, antigravity: null }, { openai: true, antigravity: false }, null]) {
    const h = harness({ passesForRole: labsOnly, claudeOnlyOptIn: () => true, checkSignedIn: () => signedIn });
    const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
    assert.strictEqual(out.halt_reason, null, `sign-in ${JSON.stringify(signedIn)} does not need the hunter`);
    assert.deepStrictEqual(h.spawns.map((s) => s.role), ["backend-reviewer", "security-reviewer"]);
  }
  const off = harness({ passesForRole: labsOnly });
  assert.strictEqual(rt.conductGauntletStep(COMP, SPRINT, decision(), off.opts).halt_reason, null);
});

test("phase 1: a real full package whose security tier is primary stops for the hunter only when the Claude-only fallback can apply", () => {
  const gp = require("./gauntlet-package");
  const input = (hit) => ({
    trailer: { change: "update", blast: "major", risks: [] },
    composition: COMP,
    focused: { files: ["scripts/sprint/x.js"], tests: [] },
    touchpoint: { files: [], tests: [], depth: 1, unmapped: false, unmapped_files: [], unresolved_hits: [] },
    security: { hit, by: hit ? ["path"] : [] },
    sprintOrdinal: 4,
    fullRoster: [{ role: "backend-reviewer", mode: "block" }, { role: "security-reviewer", mode: "block" }],
  });
  const full = gp.selectPackage(input(false));
  assert.strictEqual(full.package, "full");
  const stage4 = full.stages.find((st) => st.stage === 4);
  assert.strictEqual(stage4.roster.find((r) => r.role === "security-reviewer").passes, "all");
  const h = harness({ claudeOnlyOptIn: () => true, checkSignedIn: () => ({ claude: true, openai: true, antigravity: false }) });
  const sec = rt.planStep("gauntlet", rt.enrichCompositionForGauntlet(COMP, full), h.opts).agents.find((a) => a.role === "security-reviewer");
  assert.strictEqual(sec.review_passes, "primary");
  const out = rt.conductGauntletStep(COMP, SPRINT, full, h.opts);
  assert.strictEqual(out.halt_reason, null, out.message);
  assert.ok(h.spawns.some((s) => s.role === "security-reviewer"), "the security review is dispatched");
  const bothOut = harness({ claudeOnlyOptIn: () => true, checkSignedIn: BOTH_OUT });
  assert.strictEqual(rt.conductGauntletStep(COMP, SPRINT, full, bothOut.opts).halt_reason, rt.SECURITY_HUNTER_REQUIRED);
  assert.deepStrictEqual(bothOut.spawns, []);
  assert.strictEqual(rt.conductGauntletStep(COMP, SPRINT, gp.selectPackage(input(true)), harness().opts).halt_reason, rt.SECURITY_HUNTER_REQUIRED);
});

test("the plain conduct path stops before dispatching anything when the security review needs the hunter", () => {
  const spawns = [];
  const consults = [];
  const base = { registry: REGISTRY, roles: ROLES, dispatch: true, logFn: (c) => consults.push(c), spawn: (a) => { spawns.push(a.role); return { spawned: true, ok: true, recorded: true, route: a.route, review_verdict: "pass" }; } };
  const out = rt.conductStep("gauntlet", COMP, SPRINT, base);
  assert.strictEqual(out.halt_reason, rt.SECURITY_HUNTER_REQUIRED);
  assert.match(out.message, /--gauntlet-package/);
  assert.deepStrictEqual(spawns, []);
  assert.deepStrictEqual(consults, []);
  const single = { ...ROLES, "security-reviewer": { provider: "openai", model: "gpt-5.5", kind: "reviewer", binding_verdict: true, home: "engineering" } };
  const plain = rt.conductStep("gauntlet", COMP, SPRINT, { ...base, roles: single });
  assert.ok(!("halt_reason" in plain));
  assert.deepStrictEqual(spawns, ["backend-reviewer", "security-reviewer"]);
  assert.ok(!("halt_reason" in rt.conductStep("gauntlet", COMP, SPRINT, { ...base, dispatch: false })));
});

test("phase 2: a checkout that changes while the security review runs holds the step", () => {
  for (const changed of [{ code_sha: CODE, clean: false }, { code_sha: "b".repeat(40), clean: true }, { code_sha: null, clean: null }]) {
    const { file, handoff } = phaseOne();
    const rec = hunterRecord(handoff);
    let tree = cleanTree();
    const h = harness({ securityHandoff: file, readLedger: () => [rec], verifyRecord, readTreeState: () => tree });
    const spawnOne = h.opts.spawn;
    h.opts.spawn = (a, sid, o) => {
      const r = spawnOne(a, sid, o);
      if (a.role === "security-reviewer") tree = changed;
      return r;
    };
    const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
    assert.strictEqual(out.halt_reason, rt.SECURITY_REVIEW_HELD, JSON.stringify(changed));
    assert.strictEqual(out.verify.ok, false, JSON.stringify(changed));
    assert.match(out.message, /the checkout changed while the security review ran/, JSON.stringify(changed));
  }
});

test("phase 2: a checkout change after a passing review carries no next step or per-lab lines; a review the runner held does", () => {
  const display = { claude_only_next_step: "NEXT-STEP-TEXT", claude_only_labs: { openai: "LAB-LINE-X", antigravity: "LAB-LINE-Y" } };
  const run = (heldByRunner) => {
    const { file, handoff } = phaseOne();
    const rec = hunterRecord(handoff);
    let tree = cleanTree();
    const h = harness({ securityHandoff: file, readLedger: () => [rec], verifyRecord, readTreeState: () => tree });
    const spawnOne = h.opts.spawn;
    h.opts.spawn = (a, sid, o) => {
      const r = spawnOne(a, sid, o);
      if (a.role !== "security-reviewer") return r;
      tree = { code_sha: "b".repeat(40), clean: true };
      return heldByRunner ? { ...r, ok: false, review_verdict: "error", review_reason: "no lab gave a result", ...display } : { ...r, review_verdict: "pass", ...display };
    };
    return rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
  };
  const passing = run(false);
  assert.strictEqual(passing.halt_reason, rt.SECURITY_REVIEW_HELD);
  assert.match(passing.message, /the checkout changed while the security review ran/);
  assert.ok(!("claude_only_next_step" in passing), JSON.stringify(passing));
  assert.ok(!("claude_only_labs" in passing));
  assert.ok(!passing.message.includes("LAB-LINE-X"), passing.message);
  const sec = passing.dispatched.find((d) => d.role === "security-reviewer");
  assert.ok(!("claude_only_next_step" in sec) && !("claude_only_labs" in sec), JSON.stringify(sec));
  const heldOut = run(true);
  assert.strictEqual(heldOut.halt_reason, rt.SECURITY_REVIEW_HELD);
  assert.strictEqual(heldOut.claude_only_next_step, "NEXT-STEP-TEXT");
  assert.ok(heldOut.message.includes("LAB-LINE-X"), heldOut.message);
});

test("phase 2: a bound signed hunter starts the runner on the packet copy under the hand-off's panel run id", () => {
  const { file, handoff, out: first } = phaseOne();
  const rec = hunterRecord(handoff);
  let ledgerAsk = null;
  const h = harness({ securityHandoff: file, readLedger: (s, p) => { ledgerAsk = [s, p]; return [rec]; }, verifyRecord });
  const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
  assert.strictEqual(out.halt_reason, null, out.message);
  assert.deepStrictEqual(ledgerAsk, [SPRINT, handoff.panel_run_id]);
  assert.deepStrictEqual(h.spawns.map((s) => s.role), ["backend-reviewer", "security-reviewer"], "each role dispatched exactly once");
  const sec = h.spawns.find((s) => s.role === "security-reviewer");
  assert.strictEqual(sec.promptFile, handoff.packet_file, "the runner reviews the read-only copy");
  assert.strictEqual(sec.env.MC_PANEL_RUN_ID, handoff.panel_run_id);
  assert.strictEqual(sec.env.MC_GAUNTLET_RUN_ID, out.gauntlet_run_id);
  assert.notStrictEqual(out.gauntlet_run_id, first.gauntlet_run_id, "the gauntlet run id is minted fresh, never taken from the hand-off");
  const be = h.spawns.find((s) => s.role === "backend-reviewer");
  assert.strictEqual(be.env.MC_PANEL_RUN_ID, undefined, "other roles get no panel run id");
  assert.notStrictEqual(be.promptFile, handoff.packet_file);
  assert.strictEqual(out.verify.ok, true);
});

test("phase 2: a packet that changed since the hunter reviewed it is refused before any consult, stage or dispatch", () => {
  const { file, handoff } = phaseOne();
  const h = harness({ securityHandoff: file, readLedger: () => [hunterRecord(handoff)], verifyRecord });
  const out = rt.conductGauntletStep(COMP, SPRINT, decision({ securityFiles: ["scripts/sprint/x.js", "scripts/sprint/y.js"] }), h.opts);
  assert.strictEqual(out.halt_reason, rt.SECURITY_HANDOFF_REFUSED);
  assert.match(out.message, /packet changed since the Claude hunter reviewed it/);
  assert.deepStrictEqual(h.runs, [], "no stage ran");
  assert.deepStrictEqual(h.spawns, [], "no reviewer was dispatched");
  assert.deepStrictEqual(h.consults, [], "no consult was emitted");
  assert.strictEqual(out.verify.ok, false);
});

test("phase 2: a missing, unsigned, unbound, other-commit or too-old hunter record is refused before any stage runs", () => {
  const { file, handoff } = phaseOne();
  const old = new Date(Date.now() - (pv.HUNTER_WINDOW_MS - 60 * 1000)).toISOString();
  const cases = [
    ["no record", () => [], /no Claude hunter record exists/],
    ["another panel run", () => [hunterRecord(handoff, { panel_run_id: "panel-zz-aaaaaaaa" })], /no Claude hunter record exists/],
    ["another sprint", () => [hunterRecord(handoff, { sprint_id: "SP-OTHER" })], /no Claude hunter record exists/],
    ["unsigned", () => [hunterRecord(handoff, { unsigned: true })], /is not signed/],
    ["edited after signing", () => [{ ...hunterRecord(handoff), verdict: "warn" }], /is not signed/],
    ["code commit edited after signing", () => [{ ...hunterRecord(handoff), code_sha: "b".repeat(40) }], /is not signed/],
    ["bound to another packet", () => [hunterRecord(handoff, { packet_sha256: "f".repeat(64) })], /not bound to the packet/],
    ["made on another commit", () => [hunterRecord(handoff, { code_sha: "b".repeat(40) })], /was made on commit "b{40}", not a{40}/],
    ["made on no commit", () => [hunterRecord(handoff, { code_sha: null })], /was made on commit null/],
    ["older than the runner's window", () => [hunterRecord(handoff, { completed_at: old })], /older than the 55 minutes/],
    ["no completion time", () => [hunterRecord(handoff, { completed_at: "not a time" })], /older than the 55 minutes/],
    ["not the hunter", () => [{ ...hunterRecord(handoff), shape: "subprocess-claude" }], /no Claude hunter record exists/],
  ];
  for (const [name, readLedger, why] of cases) {
    const h = harness({ securityHandoff: file, readLedger, verifyRecord });
    const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
    assert.strictEqual(out.halt_reason, rt.SECURITY_HANDOFF_REFUSED, name);
    assert.match(out.message, why, name);
    assert.deepStrictEqual(h.runs, [], `${name}: no stage ran`);
    assert.deepStrictEqual(h.spawns, [], `${name}: nothing was dispatched`);
  }
  const fresh = new Date(Date.now() - (pv.HUNTER_WINDOW_MS - 10 * 60 * 1000)).toISOString();
  const ok = harness({ securityHandoff: file, readLedger: () => [hunterRecord(handoff, { completed_at: fresh })], verifyRecord });
  assert.strictEqual(rt.conductGauntletStep(COMP, SPRINT, decision(), ok.opts).halt_reason, null);
});

test("the hunter review is bound to a clean checkout of one commit", () => {
  for (const [tree, why] of [[{ code_sha: CODE, clean: false }, /uncommitted or untracked changes/], [{ code_sha: CODE, clean: null }, /could not be checked/], [{ code_sha: null, clean: true }, /commit could not be read/]]) {
    const before = fs.readdirSync(HANDOFF_BASE).length;
    const h = harness({ readTreeState: () => tree });
    const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
    assert.strictEqual(out.halt_reason, rt.SECURITY_HANDOFF_REFUSED, JSON.stringify(tree));
    assert.match(out.message, why);
    assert.strictEqual(fs.readdirSync(HANDOFF_BASE).length, before, "no hand-off was written");
    assert.deepStrictEqual(h.spawns, []);
  }
  const { file, handoff } = phaseOne();
  for (const [tree, why] of [[{ code_sha: "c".repeat(40), clean: true }, /checked-out commit is c{40}, not a{40}/], [{ code_sha: CODE, clean: false }, /uncommitted or untracked changes/]]) {
    const h = harness({ securityHandoff: file, readTreeState: () => tree, readLedger: () => [hunterRecord(handoff)], verifyRecord });
    const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
    assert.strictEqual(out.halt_reason, rt.SECURITY_HANDOFF_REFUSED, JSON.stringify(tree));
    assert.match(out.message, why);
    assert.deepStrictEqual(h.runs, []);
    assert.deepStrictEqual(h.spawns, []);
  }
});

test("phase 2: the hand-off is checked again at the security dispatch", () => {
  const { file, handoff } = phaseOne();
  let calls = 0;
  const h = harness({ securityHandoff: file, readTreeState: () => (++calls === 1 ? cleanTree() : { code_sha: "d".repeat(40), clean: true }), readLedger: () => [hunterRecord(handoff)], verifyRecord });
  const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
  assert.strictEqual(out.halt_reason, rt.SECURITY_HANDOFF_REFUSED);
  assert.match(out.message, /the security review was not started: the checked-out commit is d{40}/);
  assert.strictEqual(h.runs.filter((r) => r[0] !== "git").length, 1, "the stages ran");
  assert.deepStrictEqual(h.spawns.map((s) => s.role), ["backend-reviewer"], "the runner is not started");
});

let variants = 0;
function variant(file, edit = (h) => h, { base = HANDOFF_BASE, packetBytes = null, name = null } = {}) {
  const oldDir = path.dirname(file);
  const dir = path.join(base, name || `${SPRINT}-gauntlet-security-v${++variants}-${crypto.randomBytes(4).toString("hex")}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "packet.snapshot.txt"), packetBytes || fs.readFileSync(path.join(oldDir, "packet.snapshot.txt")));
  const esc = (p) => JSON.stringify(p).slice(1, -1);
  const moved = JSON.parse(fs.readFileSync(file, "utf8").split(esc(oldDir)).join(esc(dir)));
  const out = path.join(dir, "handoff.json");
  fs.writeFileSync(out, typeof edit === "string" ? edit : JSON.stringify(edit(moved)));
  return out;
}

test("phase 2: a hand-off that is not exactly what phase 1 wrote, where it wrote it, is refused before any stage runs", () => {
  const { file, handoff } = phaseOne();
  const elsewhere = tmp("ert-handoff-elsewhere-");
  const otherCopy = path.join(elsewhere, "same-bytes.txt");
  fs.writeFileSync(otherCopy, fs.readFileSync(handoff.packet_file));
  const without = (k) => (h) => { delete h[k]; return h; };
  const cases = [
    ["another sprint", file, "SP-SOMEONE-ELSE", /belongs to sprint/],
    ["not JSON", variant(file, "{nope"), SPRINT, /cannot be read as JSON/],
    ["wrong kind", variant(file, (h) => ({ ...h, kind: "something-else" })), SPRINT, /not a security hand-off/],
    ["bad digest", variant(file, (h) => ({ ...h, packet_sha256: "xyz" })), SPRINT, /no valid packet digest/],
    ["bad panel run id", variant(file, (h) => ({ ...h, panel_run_id: "g-123" })), SPRINT, /no valid panel run id/],
    ["no creation time", variant(file, without("created_at")), SPRINT, /missing created_at/],
    ["bad creation time", variant(file, (h) => ({ ...h, created_at: "yesterday" })), SPRINT, /no valid creation time/],
    ["no record command", variant(file, without("record_command")), SPRINT, /missing record_command/],
    ["an unexpected field", variant(file, (h) => ({ ...h, note: "x" })), SPRINT, /unexpected "note"/],
    ["no commit", variant(file, (h) => ({ ...h, code_sha: "HEAD" })), SPRINT, /no valid commit/],
    ["a dirty checkout", variant(file, (h) => ({ ...h, tree_clean: false })), SPRINT, /uncommitted changes/],
    ["record command for another role", variant(file, (h) => { h.record_command.argv[h.record_command.argv.indexOf("--role") + 1] = "security-reviewer"; return h; }), SPRINT, /record command is not the one/],
    ["record command line edited", variant(file, (h) => ({ ...h, record_command: { ...h.record_command, line: "echo hi" } })), SPRINT, /record command is not the one/],
    ["record command env edited", variant(file, (h) => ({ ...h, record_command: { ...h.record_command, env: { MC_PANEL_RUN_ID: "panel-zz-aaaaaaaa" } } })), SPRINT, /record command is not the one/],
    ["a packet copy elsewhere with the same bytes", variant(file, (h) => ({ ...h, packet_file: otherCopy })), SPRINT, /packet copy is not the packet\.snapshot\.txt in its own folder/],
    ["copy edited", variant(file, (h) => h, { packetBytes: "other bytes" }), SPRINT, /no longer matches/],
    ["outside the hand-off folder", variant(file, (h) => h, { base: elsewhere }), SPRINT, /not a handoff\.json in its own folder under the hand-off folder/],
    ["a folder of another sprint", variant(file, (h) => h, { name: `SP-OTHER-gauntlet-security-zz-${"0".repeat(8)}` }), SPRINT, /is not a hand-off folder of sprint/],
    ["missing file", path.join(HANDOFF_BASE, "absent", "handoff.json"), SPRINT, /cannot be read/],
  ];
  for (const [name, f, sprint, why] of cases) {
    const h = harness({ securityHandoff: f, readLedger: () => [hunterRecord(handoff)], verifyRecord });
    const out = rt.conductGauntletStep(COMP, sprint, decision(), h.opts);
    assert.strictEqual(out.halt_reason, rt.SECURITY_HANDOFF_REFUSED, name);
    assert.match(out.message, why, name);
    assert.deepStrictEqual(h.runs, [], `${name}: no stage ran`);
    assert.deepStrictEqual(h.spawns, [], `${name}: nothing dispatched`);
  }
  const moved = variant(file);
  const h = harness({ securityHandoff: moved, readLedger: () => [hunterRecord(handoff)], verifyRecord });
  const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
  assert.strictEqual(out.halt_reason, null, out.message);
  assert.strictEqual(h.spawns.find((s) => s.role === "security-reviewer").promptFile, fs.realpathSync.native(path.join(path.dirname(moved), "packet.snapshot.txt")));
});

test("no hunter needed: a primary-tier step with a lab signed in or unknown dispatches with the same arguments, env and result as with the opt-in off", () => {
  const primary = () => decision({ securityPasses: ["primary"], securityHit: false });
  const off = harness();
  const b = rt.conductGauntletStep(COMP, SPRINT, primary(), off.opts);
  const norm = (spawns, out) => spawns.map((s) => ({ ...s, env: JSON.parse(JSON.stringify(s.env).split(out.gauntlet_run_id).join("<g>")) }));
  const strip = (o) => JSON.parse(JSON.stringify(o).split(o.gauntlet_run_id).join("<g>"));
  for (const answer of NOT_BOTH_OUT) {
    const signedIn = harness({ claudeOnlyOptIn: () => true, checkSignedIn: () => answer });
    const a = rt.conductGauntletStep(COMP, SPRINT, primary(), signedIn.opts);
    const label = JSON.stringify(answer);
    assert.deepStrictEqual(norm(signedIn.spawns, a), norm(off.spawns, b), label);
    for (const s of signedIn.spawns) {
      assert.deepStrictEqual(Object.keys(s.env).sort(), Object.keys(mcEnv.envPair("GAUNTLET_RUN_ID", "x")).sort(), label);
      assert.ok(s.promptFile.endsWith(`${SPRINT}-gauntlet-${s.role}.txt`), label);
    }
    assert.deepStrictEqual(strip(a), strip(b), label);
    assert.strictEqual(a.halt_reason, null, label);
    assert.strictEqual(a.security_handoff, undefined, label);
    assert.strictEqual(a.message, undefined, label);
  }
});

test("plan-only conduct never stops for the hunter", () => {
  const h = harness({ dispatch: false });
  const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
  assert.strictEqual(out.halt_reason, null);
  assert.deepStrictEqual(h.spawns, []);
});

test("the passes the review fires: the primary pass for the primary tier, every pass otherwise", () => {
  const opts = { roles: ROLES };
  assert.deepStrictEqual(rt.securityReviewPasses({ review_passes: "primary" }, opts).map((p) => p.key), ["primary"]);
  for (const tier of ["all", null, undefined]) {
    assert.deepStrictEqual(rt.securityReviewPasses({ review_passes: tier }, opts).map((p) => p.key), ALL_PASSES, String(tier));
  }
  const route = rt.resolveRoute("security-reviewer", ROLES).route;
  assert.strictEqual(rt.securityNeedsHunter({ route, review_passes: "all" }, opts), true);
  assert.strictEqual(rt.securityNeedsHunter({ route, review_passes: "primary" }, { ...opts, claudeOnlyOptIn: () => false }), false);
  assert.strictEqual(rt.securityNeedsHunter({ route, review_passes: "primary" }, { ...opts, claudeOnlyOptIn: () => true, checkSignedIn: BOTH_OUT }), true);
  for (const answer of NOT_BOTH_OUT) {
    assert.strictEqual(rt.securityNeedsHunter({ route, review_passes: "primary" }, { ...opts, claudeOnlyOptIn: () => true, checkSignedIn: () => answer }), false, JSON.stringify(answer));
  }
  assert.strictEqual(rt.securityNeedsHunter({ route: rt.ROUTE.CLAUDE_AGENT, review_passes: "all" }, opts), false, "no runner is started on an in-process route");
  assert.strictEqual(rt.securityNeedsHunter({ route: rt.ROUTE.CLAUDE_AGENT, review_passes: "primary" }, { ...opts, claudeOnlyOptIn: () => true, checkSignedIn: BOTH_OUT }), false, "no runner is started on an in-process route");
});

const bigRequirements = (salt = "") => () => ({
  reqDir: path.join(os.tmpdir(), "ert-handoff-requirements"),
  chunks: Array.from({ length: 40 }, (_, i) => `===== prd.md part ${i} =====\n${`requirement ${i}${salt}: the service keeps every user's data apart. `.repeat(18)}\n\n${"acceptance line. ".repeat(20)}`),
});
const PACKETS_KEYS = ["kind", "role", "sprint_id", "reads", "packets_file", "packets", "packets_digest", "change_sha256", "panel_run_id", "created_at", "code_sha", "tree_clean", "record_commands"];
function phaseOnePackets(salt = "") {
  const h = harness({ loadRequirements: bigRequirements(salt) });
  const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
  assert.strictEqual(out.halt_reason, rt.SECURITY_HUNTER_REQUIRED, out.message);
  const file = out.security_handoff.file;
  return { out, file, handoff: JSON.parse(fs.readFileSync(file, "utf8")), h };
}
const packetHunter = (handoff, i, over = {}) =>
  hunterRecord(handoff, { dispatch_id: `d-hunter-${i}`, packet_sha256: handoff.packets[i - 1].packet_sha256, ...over });
const everyHunter = (handoff) => handoff.packets.map((p) => packetHunter(handoff, p.index));
function packetsHarness(file, records, extra = {}) {
  const h = harness({ securityHandoff: file, loadRequirements: bigRequirements(), readLedger: () => records, verifyRecord, ...extra });
  h.opts.spawn = (a, sid, o) => {
    h.spawns.push({ role: a.role, promptFile: o.promptFile, packetsManifest: o.packetsManifest, env: o.env });
    return { spawned: true, ok: true, recorded: true, route: a.route, review_verdict: "pass" };
  };
  return h;
}

test("phase 1: a packet that fits one lab gets today's hand-off, unchanged", () => {
  const { handoff } = phaseOne();
  assert.strictEqual(handoff.kind, "security-hunter-handoff");
  assert.deepStrictEqual(Object.keys(handoff).sort(), ["code_sha", "created_at", "kind", "packet_file", "packet_sha256", "panel_run_id", "record_command", "role", "sprint_id", "tree_clean"]);
  const parts = rt.securityPacketParts({ role: "security-reviewer", step: "gauntlet", route: rt.ROUTE.DISPATCH_AGENT }, SPRINT, decision(), { files: ["scripts/sprint/x.js"] });
  assert.strictEqual(rt.securityPacketFits(parts), true, "control: the small packet fits one lab");
  assert.strictEqual(fs.readFileSync(handoff.packet_file, "utf8"), parts.text, "today's packet is the step prompt as one text");
});

test("phase 1: a packet too large for one lab writes the packet set and one hand-off with one record command per packet, and runs nothing", () => {
  const { out, file, handoff, h } = phaseOnePackets();
  const n = handoff.packets.length;
  assert.ok(n >= 2 && n <= pv.MAX_PANEL_PACKETS, `two to eight packets, got ${n}`);
  assert.match(out.message, new RegExp(`summon the Claude security hunter once for each of the ${n} packets, record each with its command in .*handoff\\.json, then run the gauntlet step again with --security-handoff `));
  assert.match(out.message, /every lab will read requirements and paths, not the diff/);
  assert.deepStrictEqual([h.runs, h.spawns, h.consults], [[], [], []], "no stage, dispatch or consult");
  assert.deepStrictEqual(Object.keys(handoff).sort(), PACKETS_KEYS.slice().sort(), "exactly the hand-off's keys");
  assert.strictEqual(handoff.kind, rt.SECURITY_PACKETS_HANDOFF_KIND);
  assert.strictEqual(handoff.reads, "read requirements and paths, not the diff", "it says on its face what the labs read");
  assert.strictEqual(out.security_handoff.reads, handoff.reads);
  assert.strictEqual(out.security_handoff.packet_count, n);
  const dir = path.dirname(file);
  const manifest = JSON.parse(fs.readFileSync(handoff.packets_file, "utf8"));
  assert.deepStrictEqual(manifest.packets.map((p) => p.sha256), handoff.packets.map((p) => p.packet_sha256));
  assert.strictEqual(manifest.packets_digest, handoff.packets_digest);
  assert.strictEqual(manifest.change_kind, "text");
  assert.equal(handoff.record_commands.length, n, "one record command per packet");
  for (const [i, p] of handoff.packets.entries()) {
    const nn = String(i + 1).padStart(2, "0");
    assert.strictEqual(p.index, i + 1);
    assert.strictEqual(p.file, path.join(dir, `packet-${nn}.txt`));
    assert.strictEqual(p.evidence_file, path.join(dir, `hunter-return-${nn}.json`));
    const bytes = fs.readFileSync(p.file);
    assert.strictEqual(sha(bytes), p.packet_sha256, `packet ${i + 1}'s digest is the digest of its bytes`);
    const text = bytes.toString("utf8");
    assert.match(text, new RegExp(`Part ${i + 1} of ${n} of one security review`), "each packet names its part");
    assert.match(text, /REVIEW SCOPE[\s\S]*"scripts\/sprint\/x\.js"/, "every packet carries the review scope's paths");
    assert.ok(rt.securityPacketFits({ text }), `packet ${i + 1} fits one lab`);
    const rc = handoff.record_commands[i];
    assert.deepStrictEqual(rc.env, { MC_PANEL_RUN_ID: handoff.panel_run_id }, "one panel run id for every packet");
    assert.deepStrictEqual(rc.argv.slice(rc.argv.indexOf("--evidence")), ["--evidence", p.evidence_file, "--packet", p.file, "--agent-id", "HELPER_ID"]);
    assert.ok(rc.line.includes(p.file) && rc.line_powershell.includes(p.file));
    assert.strictEqual(out.security_handoff.packets[i].record_command, rc.line);
  }
});

test("phase 1: every packet of the set is written read-only", {
  skip: typeof process.getuid === "function" && process.getuid() === 0
    ? "a permission test cannot fail for root: root writes a read-only file"
    : false,
}, () => {
  const { handoff } = phaseOnePackets();
  assert.ok(handoff.packets.length >= 2, "control: a packet set");
  for (const [i, p] of handoff.packets.entries()) {
    assert.throws(() => fs.writeFileSync(p.file, "x", { flag: "w" }), /EPERM|EACCES/, `packet ${i + 1} is read-only`);
  }
});

test("phase 2: with a fresh signed hunter record bound to every packet, the runner starts on the packet set under the hand-off's panel run id", () => {
  const { file, handoff } = phaseOnePackets();
  const h = packetsHarness(file, everyHunter(handoff));
  const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
  assert.strictEqual(out.halt_reason, null, out.message);
  const sec = h.spawns.find((s) => s.role === "security-reviewer");
  assert.strictEqual(sec.packetsManifest, handoff.packets_file, "the runner takes the packet set");
  assert.strictEqual(sec.promptFile, undefined, "and no single prompt");
  assert.strictEqual(sec.env.MC_PANEL_RUN_ID, handoff.panel_run_id);
  assert.strictEqual(out.security_handoff.packet_count, handoff.packets.length);
  assert.strictEqual(out.security_handoff.reads, "read requirements and paths, not the diff");
  const be = h.spawns.find((s) => s.role === "backend-reviewer");
  assert.strictEqual(be.packetsManifest, undefined, "other roles get their own prompt");
});

test("phase 2 refuses, naming the packet, when any packet's Claude record is missing, unsigned, unbound, on another commit or too old", () => {
  const { file, handoff } = phaseOnePackets();
  const n = handoff.packets.length;
  const control = packetsHarness(file, everyHunter(handoff));
  assert.strictEqual(rt.conductGauntletStep(COMP, SPRINT, decision(), control.opts).halt_reason, null, "control: every packet has its hunter");
  const old = new Date(Date.now() - (pv.HUNTER_WINDOW_MS - 60 * 1000)).toISOString();
  for (const i of [1, n]) {
    const others = everyHunter(handoff).filter((r) => r.dispatch_id !== `d-hunter-${i}`);
    const cases = [
      ["missing", others, /no Claude hunter record of panel run .* is bound to it/],
      ["another packet's hunter in its place", [...others, packetHunter(handoff, i, { packet_sha256: handoff.packets[i === 1 ? 1 : 0].packet_sha256, dispatch_id: "d-hunter-x" })], /no Claude hunter record of panel run .* is bound to it/],
      ["unsigned", [...others, packetHunter(handoff, i, { unsigned: true })], /is not signed/],
      ["made on another commit", [...others, packetHunter(handoff, i, { code_sha: "b".repeat(40) })], /was made on commit "b{40}"/],
      ["too old", [...others, packetHunter(handoff, i, { completed_at: old })], /older than the 55 minutes/],
    ];
    for (const [what, records, why] of cases) {
      const h = packetsHarness(file, records);
      const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
      assert.strictEqual(out.halt_reason, rt.SECURITY_HANDOFF_REFUSED, `packet ${i}, ${what}`);
      assert.match(out.message, new RegExp(`packet ${i} of ${n}: `), `the refusal names packet ${i} (${what})`);
      assert.match(out.message, why, `packet ${i}, ${what}`);
      assert.deepStrictEqual([h.runs, h.spawns], [[], []], `packet ${i}, ${what}: nothing ran`);
    }
  }
});

test("phase 2 refuses an edited list of packets, an edited packet and a packet that changed since the hunters reviewed it", () => {
  const records = (handoff) => everyHunter(handoff);
  const refused = (file, handoff, why, extra = {}) => {
    const h = packetsHarness(file, records(handoff), extra);
    const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
    assert.strictEqual(out.halt_reason, rt.SECURITY_HANDOFF_REFUSED, String(why));
    assert.match(out.message, why);
    assert.deepStrictEqual([h.runs, h.spawns], [[], []], `nothing ran: ${why}`);
  };
  const edits = [
    ["packets reordered", (h) => ({ ...h, packets: [{ ...h.packets[1], index: 1 }, { ...h.packets[0], index: 2 }, ...h.packets.slice(2)] }), /packet 1 of \d+ does not name its own files|no longer matches the digest/],
    ["a packet removed", (h) => ({ ...h, packets: h.packets.slice(1).map((p, i) => ({ ...p, index: i + 1 })) }), /does not name its own files|does not list 2 to 8 packets|list digest/],
    ["a packet's digest changed", (h) => ({ ...h, packets: [h.packets[0], { ...h.packets[1], packet_sha256: "f".repeat(64) }, ...h.packets.slice(2)] }), /packet 2 of \d+ no longer matches the digest/],
    ["the list digest changed", (h) => ({ ...h, packets_digest: "f".repeat(64) }), /list digest is not the digest of its packets/],
    ["the change digest changed", (h) => ({ ...h, change_sha256: "f".repeat(64) }), /packet set of the security hand-off is not the one the step wrote|change .* no longer matches/],
    ["packet 2's record command changed", (h) => ({ ...h, record_commands: [h.record_commands[0], h.record_commands[0], ...h.record_commands.slice(2)] }), /record command of packet 2 of \d+ is not the one/],
    ["one record command dropped", (h) => ({ ...h, record_commands: h.record_commands.slice(1) }), /one record command per packet/],
    ["what the labs read left out", (h) => ({ ...h, reads: "read the diff" }), /does not say what the labs read/],
    ["an extra key", (h) => ({ ...h, note: "x" }), /does not hold exactly the fields/],
  ];
  for (const [what, edit, why] of edits) {
    const { file, handoff } = phaseOnePackets();
    fs.writeFileSync(file, JSON.stringify(edit(handoff), null, 2) + "\n");
    refused(file, handoff, why);
    assert.ok(what);
  }
  {
    const { file, handoff } = phaseOnePackets();
    fs.chmodSync(handoff.packets[1].file, 0o644);
    fs.appendFileSync(handoff.packets[1].file, "\nmore\n");
    refused(file, handoff, /the read-only copy of packet 2 of \d+ no longer matches the digest/);
  }
  {
    const { file, handoff } = phaseOnePackets();
    fs.chmodSync(handoff.packets_file, 0o644);
    const m = JSON.parse(fs.readFileSync(handoff.packets_file, "utf8"));
    fs.writeFileSync(handoff.packets_file, JSON.stringify({ ...m, packets: m.packets.slice().reverse() }));
    refused(file, handoff, /packet set of the security hand-off is not the one the step wrote/);
  }
  {
    const { file, handoff } = phaseOnePackets();
    refused(file, handoff, /security packet changed since the Claude hunters reviewed it.*\(packet 1 of \d+ is not the one in the hand-off\)/, { loadRequirements: bigRequirements("X") });
    const again = phaseOnePackets();
    refused(again.file, again.handoff, /security packet changed since the Claude hunters reviewed it.*\(it now splits into \d+ packets, not \d+\)/, { loadRequirements: bigRequirements(" (edited, and edited again)") });
  }
  {
    const { file, handoff } = phaseOnePackets();
    refused(file, handoff, /security packet changed since the Claude hunters reviewed it.*\(it now splits into 1 packets/, { loadRequirements: undefined });
  }
});

test("spawnAgent hands the review runner the packet set with --packets, and refuses one to any other dispatch", () => {
  const calls = [];
  const run = (exe, args) => { calls.push(args); return { status: 0, stdout: JSON.stringify({ ok: true, verdict: "pass" }) }; };
  const plan = { role: "security-reviewer", step: "gauntlet", route: rt.ROUTE.DISPATCH_AGENT, provider: "openai", model: "x" };
  const out = rt.spawnAgent(plan, SPRINT, { run, packetsManifest: "/h/packets.json" });
  assert.strictEqual(out.spawned, true);
  assert.deepStrictEqual(calls[0].slice(1), ["security-reviewer", "--packets", "/h/packets.json"]);
  assert.ok(calls[0][0].endsWith(path.join("scripts", "dispatch-review.js")));
  rt.spawnAgent(plan, SPRINT, { run, promptFile: __filename });
  assert.deepStrictEqual(calls[1].slice(1), ["security-reviewer", __filename]);
  const single = rt.spawnAgent({ role: "backend-reviewer", step: "gauntlet", route: rt.ROUTE.DISPATCH_AGENT, provider: "openai", model: "x" }, SPRINT, { run, packetsManifest: "/h/packets.json" });
  assert.deepStrictEqual([single.spawned, calls.length], [false, 2], "a single-pass role is never handed a packet set");
  assert.match(single.reason, /only through the review runner/);
  const claude = rt.spawnAgent({ ...plan, route: rt.ROUTE.DISPATCH_CLAUDE }, SPRINT, { run, packetsManifest: "/h/packets.json" });
  assert.deepStrictEqual([claude.spawned, calls.length], [false, 2], "nor another route");
});

{
  const SETTING_OFF = require("../dispatch/claude-only-text").SETTING_OFF;
  const NO_PROBE = () => { throw new Error("the setting-off note must not run a sign-in check"); };
  test("phase 1 with the setting off: the hunter stop carries the setting line and runs no sign-in check", () => {
    for (const signedIn of [{ claude: true, openai: false, antigravity: false }, { claude: true, openai: false, antigravity: null }, { claude: true, openai: true, antigravity: false }, {}]) {
      const h = harness({ claudeOnlyOptIn: () => false, checkSignedIn: NO_PROBE });
      const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
      assert.strictEqual(out.halt_reason, rt.SECURITY_HUNTER_REQUIRED, JSON.stringify(signedIn));
      assert.ok(out.message.includes(SETTING_OFF), out.message);
      assert.match(out.message, /^summon the Claude security hunter/);
    }
  });
  test("phase 1 with the setting on: the hunter stop does not carry the setting line", () => {
    const h = harness({ claudeOnlyOptIn: () => true, checkSignedIn: () => ({ claude: true, openai: false, antigravity: false }) });
    const out = rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts);
    assert.ok(!out.message.includes(SETTING_OFF), out.message);
  });
}

const { spawnSync: gitSpawn } = require("node:child_process");
const git = (repo, ...args) => {
  const r = gitSpawn("git", ["-C", repo, ...args], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
const PROGRESS = ".claude/project/sprint/sprints/SP-HANDOFF-T1/progress.yaml";
function realRepo() {
  const repo = tmp("ert-handoff-repo-");
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "commit.gpgsign", "false");
  for (const [f, body] of [["src/login.js", "module.exports = 1;\n"], [PROGRESS, "status: running\n"]]) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), body);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  return repo;
}
function handoffOnRepo(repo) {
  const first = harness({ readTreeState: () => rt.readTreeStateAt(repo) });
  const stop = rt.conductGauntletStep(COMP, SPRINT, decision(), first.opts);
  assert.strictEqual(stop.halt_reason, rt.SECURITY_HUNTER_REQUIRED, stop.message);
  const handoff = JSON.parse(fs.readFileSync(stop.security_handoff.file, "utf8"));
  assert.strictEqual(handoff.code_sha, rt.readTreeStateAt(repo).code_sha);
  const phaseTwo = () => {
    const h = harness({ securityHandoff: stop.security_handoff.file, readLedger: () => [hunterRecord(handoff, { code_sha: handoff.code_sha })], verifyRecord, readTreeState: () => rt.readTreeStateAt(repo) });
    return { h, out: rt.conductGauntletStep(COMP, SPRINT, decision(), h.opts) };
  };
  return { handoff, phaseTwo };
}

test("a changed reviewed file is still refused: an edited committed file, an edited tracked progress file, an untracked new file, a moved HEAD", () => {
  const cases = {
    "an edited committed source file": { change: (repo) => fs.writeFileSync(path.join(repo, "src/login.js"), "module.exports = 2;\n"), names: "src/login.js" },
    "an edited tracked progress file": { change: (repo) => fs.writeFileSync(path.join(repo, PROGRESS), "status: halted\n"), names: "progress.yaml" },
    "an untracked new file": { change: (repo) => fs.writeFileSync(path.join(repo, "extra.js"), "x\n"), names: "extra.js" },
    "a moved HEAD": { change: (repo) => { fs.writeFileSync(path.join(repo, "src/other.js"), "y\n"); git(repo, "add", "src/other.js"); git(repo, "commit", "-q", "-m", "move"); }, names: null },
  };
  for (const [name, c] of Object.entries(cases)) {
    const repo = realRepo();
    const { phaseTwo } = handoffOnRepo(repo);
    assert.strictEqual(phaseTwo().out.halt_reason, null, `${name}: an untouched checkout is accepted`);
    c.change(repo);
    const { h, out } = phaseTwo();
    assert.notStrictEqual(out.halt_reason, null, `${name}: refused`);
    assert.deepStrictEqual(h.spawns, [], `${name}: nothing was dispatched`);
    if (c.names) assert.ok(out.message.includes(c.names), `${name}: the refusal names the file: ${out.message}`);
    if (c.names) assert.match(out.message, /These files changed after the security review was handed off: .*Undo them and run the same command again\. If you meant the change, commit it and resume without --security-handoff to get a new hand-off\./);
  }
});

test("a refusal names at most the first ten changed paths", () => {
  const repo = realRepo();
  for (let i = 0; i < 14; i++) fs.writeFileSync(path.join(repo, `f${String(i).padStart(2, "0")}.js`), "x\n");
  const t = rt.readTreeStateAt(repo);
  assert.strictEqual(t.clean, false);
  assert.strictEqual(t.changed.length, 10);
});

test("phase 2 after a phase-1 halt is not refused for the halt's own records", () => {
  const repo = realRepo();
  fs.writeFileSync(path.join(repo, ".gitignore"), ".claude/runtime/\n");
  git(repo, "add", ".gitignore");
  git(repo, "commit", "-q", "-m", "ignore runtime");
  const { phaseTwo } = handoffOnRepo(repo);
  const halts = path.join(repo, ".claude", "runtime", "sprint", SPRINT, "halts");
  fs.mkdirSync(path.join(halts, "checkpoints"), { recursive: true });
  fs.writeFileSync(path.join(halts, "halt-x.md"), "halt\n");
  fs.writeFileSync(path.join(halts, "progress.yaml"), "status: halted\n");
  fs.writeFileSync(path.join(halts, "checkpoints", `${SPRINT}-0001.yaml`), "status: halted\n");
  assert.strictEqual(git(repo, "status", "--porcelain").trim(), "");
  assert.strictEqual(phaseTwo().out.halt_reason, null);
});
