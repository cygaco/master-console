#!/usr/bin/env node
"use strict";
const assert = require("assert");
const g = require("./provenance-invariants");

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failures.push(`${name}: ${e.message}`); }
}

test("catches the label-only vector — sanctioned_lane_id, NO .shape in sight", () => {
  assert.equal(g.hasLocalIdentityDecision(`m = recs.find(r => r.sanctioned_lane_id === "security_claude_hunter");`), true);
});
test("catches a NEW/renamed label field (blocklist would miss it)", () => {
  assert.equal(g.hasLocalIdentityDecision(`if (r.record_source === "security_claude_hunter") ok = true;`), true);
  assert.equal(g.hasLocalIdentityDecision(`if (rec.lane_marker === "in-process-agent") ...`), true);
});
test("catches an ALIASED var (const s = r.field; s === value)", () => {
  const code = `const s = r.sanctioned_lane_id;\nif (s === "security_claude_hunter") accept();`;
  assert.equal(g.hasLocalIdentityDecision(code), true);
});
test("catches a local const holding the identity value (to compare via the const)", () => {
  assert.equal(g.hasLocalIdentityDecision(`const HUNTER = "security_claude_hunter";`), true);
});
test("catches REVERSED operands", () => {
  assert.equal(g.hasLocalIdentityDecision(`if ("in-process-agent" === rec.shape) ...`), true);
  assert.equal(g.hasLocalIdentityDecision(`if ("security_claude_hunter" === r.role) ...`), true);
});
test("clean: a pv delegate has no local identity decision", () => {
  assert.equal(g.hasLocalIdentityDecision(`m = recs.find(r => pv.isHunterRecord(r) && r.output_digest);`), false);
});
test("clean: the identity value inside a DIAGNOSTIC message string is NOT a decision", () => {
  assert.equal(g.hasLocalIdentityDecision(`reason: "no same-run in-process HUNTER record (shape in-process-agent + role security_claude_hunter, with evidence)"`), false);
});

test("a constant-ref to the role (=== pv.HUNTER_ROLE) is flagged (regex-evasion closed)", () => {
  assert.equal(g.hasLocalIdentityDecision(`if (rec.role === pv.HUNTER_ROLE) accept();`), true);
});
test("Object.is with the role constant is flagged", () => {
  assert.equal(g.hasLocalIdentityDecision(`if (Object.is(rec.role, HUNTER_ROLE)) accept();`), true);
});
test("a destructured role constant (const {HUNTER_ROLE}=pv) is flagged", () => {
  assert.equal(g.hasLocalIdentityDecision(`const { HUNTER_ROLE } = pv;\nif (r.role === HUNTER_ROLE) ok();`), true);
});
test("a renamed destructure whose line still names HUNTER_ROLE is flagged", () => {
  assert.equal(g.hasLocalIdentityDecision(`const { HUNTER_ROLE: R } = require("./provenance-verifier");\nif (r.role === R) ok();`), true);
});
test("carve-out: a shape-constant ref (lane.shape === IN_PROCESS_SHAPE) is CLEAN (manifest validation)", () => {
  assert.equal(g.hasLocalIdentityDecision(`if (lane.shape === IN_PROCESS_SHAPE) violations.push(...);`), false);
  assert.equal(g.hasLocalIdentityDecision(`const expectShape = provider === "claude" ? pv.IN_PROCESS_SHAPE : pv.CROSS_PROVIDER_SHAPE;`), false);
});

test("importsVerifier: detects the require (relative + path.join)", () => {
  assert.equal(g.importsVerifier(`const pv = require("../dispatch/provenance-verifier");`), true);
  assert.equal(g.importsVerifier(`const pv = require(path.join(x, "dispatch", "provenance-verifier"));`), true);
  assert.equal(g.importsVerifier(`const x = require("./something-else");`), false);
});

test("flags a readPackedRef that does NOT SHA-validate", () => {
  const leak = ["function readGitHead(root) {", "  if (/^[0-9a-f]{7,40}$/i.test(x)) return x;", "  if (/^[0-9a-f]{7,40}$/i.test(y)) return y;", "}", "function readPackedRef(p, ref) {", "  return t.slice(0, sp);", "}"].join("\n");
  assert.equal(g.gitHeadTokenValidated(leak), false);
});
test("a fully SHA-validating git-head is clean", () => {
  const clean = ["function readGitHead(root) {", "  if (/^[0-9a-f]{7,40}$/i.test(x)) return x;", "  if (/^[0-9a-f]{7,40}$/i.test(y)) return y;", "}", "function readPackedRef(p, ref) {", "  const s = t.slice(0, sp);", "  return /^[0-9a-f]{7,40}$/i.test(s) ? s : '';", "}"].join("\n");
  assert.equal(g.gitHeadTokenValidated(clean), true);
});

test("live: cert-attest + dispatch-review delegate identity to the verifier (0 violations)", () => {
  const v = g.run();
  assert.equal(v.length, 0, `guard must be green on the delegated consumers: ${v.map((x) => `[${x.inv}] ${x.file}: ${x.msg}`).join(" | ")}`);
});

test("member-compare with a RECONSTRUCTED role value is FLAGGED", () => {
  assert.equal(g.readsRecordRoleForDecision(`if (rec.role === ["security","claude","hunter"].join("_")) accept();`), true);
});
test("concat-built value in a .role compare is FLAGGED (value-detector would miss it)", () => {
  assert.equal(g.readsRecordRoleForDecision(`if (r.role === "security_claude_" + "hunter") ok();`), true);
});
test("reversed member-compare is FLAGGED", () => {
  assert.equal(g.readsRecordRoleForDecision(`if (HUNTER === record.role) {}`), true);
});
test("computed access r[\"role\"] compare is FLAGGED", () => {
  assert.equal(g.readsRecordRoleForDecision(`if (rec["role"] === recon) {}`), true);
});
test("destructure {role} from a record is FLAGGED", () => {
  assert.equal(g.readsRecordRoleForDecision(`const { role } = rec; if (role === recon) {}`), true);
});
test("alias assign (const x = rec.role) is FLAGGED", () => {
  assert.equal(g.readsRecordRoleForDecision(`const rr = record.role; if (rr === recon) {}`), true);
});
test("no over-block: contract.role in a message string is NOT flagged", () => {
  assert.equal(g.readsRecordRoleForDecision("return `no record (contract ${contract.shape}/${contract.role}, panel_run_id)`;"), false);
});
test("no over-block: an opts-param destructure ({...role...} = {}) is NOT flagged", () => {
  assert.equal(g.readsRecordRoleForDecision(`function f({ runId, role = "security-reviewer" } = {}) {}`), false);
});
test("no over-block: object-literal role field + bare role var in a string are NOT flagged", () => {
  assert.equal(g.readsRecordRoleForDecision(`const out = { agent: role, verdict: v }; const dir = \`reviews/${"$"}{role}-${"$"}{ts}\`;`), false);
});
test("live: consumers delegate under the .role-access detector (0 violations)", () => {
  assert.equal(g.run().length, 0, "the hardened guard must stay green on the delegated consumers");
});

test("a SYNTHETIC third reader inlining rec.provider === 'antigravity' is CAUGHT (regression fixture)", () => {
  const thirdReader = `function attestSomethingNew(rec) {\n  if (rec.provider === "antigravity") return { attested: false };\n  return liveness(rec);\n}`;
  assert.equal(g.hasInlineAgyRecordProviderCheck(thirdReader), true, "a new reader inlining the agy record check must be caught");
});
test("the reversed and lane-object forms are also caught", () => {
  assert.equal(g.hasInlineAgyRecordProviderCheck(`if ("antigravity" === r.provider) block();`), true);
  assert.equal(g.hasInlineAgyRecordProviderCheck(`if (l.provider === "antigravity") { hasEvidence = false; }`), true);
});
test("the raw-CLI evaluator (providerId PARAM) is EXEMPT — a different evidence class, permitted", () => {
  assert.equal(g.hasInlineAgyRecordProviderCheck(`if (providerId === "antigravity") return { honestCeiling: true };`), false, "the log evaluator's providerId param must NOT be flagged (no .provider member access)");
});
test("the choke-point INVOCATION detector (call, not a bare mention)", () => {
  assert.equal(g.invokesServedModelChokePoint(`if (pv.servedModelUnverifiableFromRecord(l.provider)) return blocked();`), true);
  assert.equal(g.invokesServedModelChokePoint(`// mentions servedModelUnverifiableFromRecord in a comment only`), false, "stripped comments must not count as an invocation");
  assert.equal(g.invokesServedModelChokePoint(`return r.ok === true && r.fallback === false;`), false, "an inline liveness computation is not the choke-point");
});
test("live: the served-model ledger readers route through the choke-point (0 served-model violations)", () => {
  const v = g.run().filter((x) => x.inv === "SERVED-MODEL-CHOKEPOINT" || x.inv === "NO-INLINE-AGY-SERVED-MODEL");
  assert.equal(v.length, 0, `attestLane + buildObserved must invoke the choke-point with no inline agy check: ${JSON.stringify(v)}`);
});

test("a panel-run reader that calls hunterVerdictFor directly is caught", () => {
  const direct = `const sel = pv.selectPanelInvocation(records, opts);\nconst hunter = pv.hunterVerdictFor(records, { panelRunId, packetSha, verify });`;
  assert.deepEqual(g.selectionBypassCalls(direct), ["hunterVerdictFor"]);
  assert.deepEqual(g.selectionBypassCalls(`const w = pv.hunterWindowFor(cli, null);`), ["hunterWindowFor"]);
  assert.deepEqual(g.selectionBypassCalls(`// the hunter verdict comes from hunterVerdictFor( inside the selection`), [], "a mention in a comment is not a call");
  assert.deepEqual(g.selectionBypassCalls(`const sel = pv.selectPanelInvocation(records, opts); const h = sel.hunter;`), []);
});
test("a panel-run reader that does not call selectPanelInvocation is caught (a mention is not a call)", () => {
  assert.equal(g.invokesSelectionChokePoint(`const sel = pv.selectPanelInvocation(records, { panelRunId, verify });`), true);
  assert.equal(g.invokesSelectionChokePoint(`// selectPanelInvocation( is the one selection`), false);
  assert.equal(g.invokesSelectionChokePoint(`const records = readLedger(); const h = pv.hunterVerdictFor(records, {});`), false);
});
test("the guard fails a consumer that calls hunterVerdictFor directly (a copied checkout with one seeded call)", () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const { spawnSync } = require("child_process");
  const repo = path.resolve(__dirname, "..", "..");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-selection-"));
  for (const rel of ["scripts/checks/provenance-invariants.js", "scripts/checks/cert-attest.js", "scripts/dispatch-review.js", "scripts/dispatch/panel-lanes.js", "scripts/dispatch/git-head.js"]) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.copyFileSync(path.join(repo, rel), path.join(root, rel));
  }
  const runGuard = () => spawnSync(process.execPath, [path.join(root, "scripts/checks/provenance-invariants.js"), "--json"], { encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
  const green = runGuard();
  assert.equal(green.status, 0, `control: the copied readers pass the guard: ${green.stdout}${green.stderr}`);
  const file = path.join(root, "scripts/dispatch-review.js");
  fs.appendFileSync(file, `\nfunction bypass(records) { return require("./dispatch/provenance-verifier").hunterVerdictFor(records, {}); }\n`);
  const red = runGuard();
  assert.equal(red.status, 1, "a reader that decides the hunter itself fails the guard");
  const found = JSON.parse(red.stdout).violations.filter((v) => v.inv === "NO-PANEL-SELECTION-BYPASS");
  assert.deepEqual(found.map((v) => v.file), ["scripts/dispatch-review.js"]);
  fs.copyFileSync(path.join(repo, "scripts/checks/cert-attest.js"), path.join(root, "scripts/checks/cert-attest.js"));
  const certFile = path.join(root, "scripts/checks/cert-attest.js");
  fs.writeFileSync(certFile, fs.readFileSync(certFile, "utf8").split("selectPanelInvocation(").join("selectPanelInvocationNot("));
  fs.copyFileSync(path.join(repo, "scripts/dispatch-review.js"), file);
  const noSelect = runGuard();
  assert.equal(noSelect.status, 1, "a reader that never calls the selection fails the guard");
  assert.ok(JSON.parse(noSelect.stdout).violations.some((v) => v.inv === "PANEL-SELECTION-CHOKEPOINT" && v.file === "scripts/checks/cert-attest.js"));
});
test("a panel-run reader that pools the hunter records with boundHunterRecordsFor is caught; only the start-record writer may", () => {
  assert.ok(g.BYPASS_CALLS.includes("boundHunterRecordsFor"));
  assert.deepEqual(g.selectionBypassCalls(`const pool = pv.boundHunterRecordsFor(records, { panelRunId, packetSha, verify });`), ["boundHunterRecordsFor"]);
  const writer = `function recordPanelStart(ctx = {}, deps = {}) {\n  const ids = pv.boundHunterRecordsFor(before, { panelRunId, packetSha, verify });\n  return ids;\n}\n`;
  const reader = `function applyPanelGate(lanes, ctx) {\n  const pool = pv.boundHunterRecordsFor(records, {});\n  return pool;\n}\n`;
  assert.deepEqual(g.selectionBypassCalls(g.withoutStartWriter(writer)), [], "the writer names the hunter records it puts in the start record");
  assert.deepEqual(g.selectionBypassCalls(g.withoutStartWriter(writer + reader)), ["boundHunterRecordsFor"], "a reader after the writer is still scanned");
  assert.deepEqual(g.selectionBypassCalls(g.withoutStartWriter(reader + writer)), ["boundHunterRecordsFor"], "a reader before the writer is still scanned");
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const { spawnSync } = require("child_process");
  const repo = path.resolve(__dirname, "..", "..");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-pool-"));
  for (const rel of ["scripts/checks/provenance-invariants.js", "scripts/checks/cert-attest.js", "scripts/dispatch-review.js", "scripts/dispatch/panel-lanes.js", "scripts/dispatch/git-head.js"]) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.copyFileSync(path.join(repo, rel), path.join(root, rel));
  }
  const runGuard = () => spawnSync(process.execPath, [path.join(root, "scripts/checks/provenance-invariants.js"), "--json"], { encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
  assert.equal(runGuard().status, 0, "control: the copied readers, writer included, pass the guard");
  for (const rel of ["scripts/checks/cert-attest.js", "scripts/dispatch-review.js"]) {
    const file = path.join(root, rel);
    const original = fs.readFileSync(file, "utf8");
    fs.appendFileSync(file, `\nfunction pool(records) { return require("./dispatch/provenance-verifier").boundHunterRecordsFor(records, {}); }\n`);
    const red = runGuard();
    assert.equal(red.status, 1, `a reader in ${rel} that pools the hunter records itself fails the guard`);
    assert.deepEqual(JSON.parse(red.stdout).violations.filter((v) => v.inv === "NO-PANEL-SELECTION-BYPASS").map((v) => v.file), [rel]);
    fs.writeFileSync(file, original);
  }
});
test("a panel-run reader that never combines a run's packets through allPacketsPass is caught (a mention is not a call)", () => {
  assert.equal(g.invokesPacketsCombine(`const all = pv.allPacketsPass(sel, per);`), true);
  assert.equal(g.invokesPacketsCombine(`// a run is combined with allPacketsPass( only`), false, "a mention in a comment is not a call");
  assert.equal(g.invokesPacketsCombine(`const ok = per.every((p) => p.ok);`), false, "combining packets by hand is not the rule");
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const { spawnSync } = require("child_process");
  const repo = path.resolve(__dirname, "..", "..");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-combine-"));
  for (const rel of ["scripts/checks/provenance-invariants.js", "scripts/checks/cert-attest.js", "scripts/dispatch-review.js", "scripts/dispatch/panel-lanes.js", "scripts/dispatch/git-head.js"]) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.copyFileSync(path.join(repo, rel), path.join(root, rel));
  }
  const runGuard = () => spawnSync(process.execPath, [path.join(root, "scripts/checks/provenance-invariants.js"), "--json"], { encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
  assert.equal(runGuard().status, 0, "control: the copied readers pass the guard");
  for (const rel of ["scripts/checks/cert-attest.js", "scripts/dispatch-review.js"]) {
    const file = path.join(root, rel);
    const original = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, original.split("allPacketsPass(").join("everyPacketByHand("));
    const red = runGuard();
    assert.equal(red.status, 1, `a reader in ${rel} that does not combine through allPacketsPass fails the guard`);
    assert.deepEqual(JSON.parse(red.stdout).violations.filter((v) => v.inv === "PANEL-PACKETS-COMBINE").map((v) => v.file), [rel]);
    fs.writeFileSync(file, original);
  }
});
test("a panel-run reader that judges a lab record against a packet itself (labRecordProblem) is caught", () => {
  assert.ok(g.BYPASS_CALLS.includes("labRecordProblem"));
  assert.deepEqual(g.selectionBypassCalls(`const why = pv.labRecordProblem(r, lane, start, startMs, null, digest);`), ["labRecordProblem"]);
  assert.deepEqual(g.selectionBypassCalls(`// the selection applies labRecordProblem( to each lane`), [], "a mention in a comment is not a call");
});
test("live: both panel-run readers select through selectPanelInvocation and decide no hunter themselves (0 selection violations)", () => {
  assert.deepEqual(g.SELECTION_READERS, ["scripts/checks/cert-attest.js", "scripts/dispatch-review.js"]);
  const v = g.run().filter((x) => x.inv === "PANEL-SELECTION-CHOKEPOINT" || x.inv === "NO-PANEL-SELECTION-BYPASS" || x.inv === "PANEL-PACKETS-COMBINE");
  assert.equal(v.length, 0, JSON.stringify(v));
});

if (failures.length) {
  process.stderr.write(`FAIL [provenance-invariants.test] ${failures.length} failure(s):\n${failures.map((f) => `  - ${f}`).join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`OK   [provenance-invariants.test] ${passed} passed (value-detector + .role-ACCESS hardening; served-model choke-point enforcer; message/opts-param safe; honest-ceiling; live consumers delegate)\n`);
