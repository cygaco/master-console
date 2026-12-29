"use strict";
const mcEnv = require("../hooks/lib/mc-env");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
mcEnv.setEnv(
  "ATTEST_SECRET_FILE",
  path.join(os.tmpdir(), `attest-signing-secret-${Date.now()}-${Math.random().toString(36).slice(2)}`),
);

const test = require("node:test");
const assert = require("node:assert");
const {
  sessionSecret,
  canonicalIdentityString,
  signRecord,
  verifyRecord,
  SIGNED_FIELDS,
} = require("./attest-signing");
const { workOrderDigest } = require("./workorder-schema");

const workorder = {
  schema_version: "1",
  correlation_id: "corr-workorder-001",
  role: "backend-builder",
  provider: "claude",
  model: "opus-4.8",
  base_commit: "base-sha-1",
  result_tree_hash: "tree-sha-1",
  allowed_capabilities: ["read", "write"],
  allowed_paths: ["scripts/dispatch/"],
};

function baseRecord(overrides = {}) {
  return {
    role: "backend-builder",
    shape: "subprocess-claude",
    provider: "claude",
    tool_id: "claude",
    panel_run_id: "panel-1",
    code_sha: "code-sha-1",
    output_digest: "out-1",
    evidence_sha: "ev-1",
    cmdline_checksum: "cmd-1",
    completed_at: "2026-07-19T00:00:00.000Z",
    verdict: "pass",
    ok: true,
    fallback: false,
    sprint_id: "SP-99999999-001",
    started_at: "2026-07-18T23:55:00.000Z",
    ...overrides,
  };
}

function signedRecord(overrides = {}) {
  const r = baseRecord(overrides);
  r.attest_sig = signRecord(r);
  return r;
}

test("SIGNED_FIELDS tail is the panel runner fields, then the packet fields, then a lab record's packet mark, then the served-model fields, after [workorder_digest, dispatch_id, gauntlet_run_id, packet_sha256] (appended at the END, prior order untouched)", () => {
  assert.deepStrictEqual(SIGNED_FIELDS.slice(-17), [
    "workorder_digest",
    "dispatch_id",
    "gauntlet_run_id",
    "packet_sha256",
    "panel_invocation_id",
    "panel_lanes",
    "panel_hunter_dispatch_ids",
    "panel_outcome_dispatch_id",
    "hunter_dispatch_id",
    "signin_snapshot",
    "panel_packets",
    "panel_change_sha256",
    "packet_hunter_dispatch_ids",
    "panel_packet",
    "requested_model",
    "served_model",
    "served_source",
  ]);
});
test("a record without the packet fields keeps the same signature after they were appended", () => {
  const r = baseRecord({
    dispatch_id: "d-x", packet_sha256: "a".repeat(64), panel_invocation_id: "pi-" + "0".repeat(32),
    panel_lanes: [{ dispatch_id: "d-1", provider: "openai" }], panel_hunter_dispatch_ids: ["d-2"], panel_outcome_dispatch_id: "d-3",
    hunter_dispatch_id: "d-2", signin_snapshot: { claude: true, openai: false, antigravity: false },
  });
  const before = signRecord(r);
  const prior = SIGNED_FIELDS.slice(0, SIGNED_FIELDS.indexOf("signin_snapshot") + 1);
  assert.strictEqual(canonicalIdentityString(r), canonicalIdentityString(r, prior));
  assert.strictEqual(verifyRecord({ ...r, attest_sig: before }), true);
});
test("editing a signed packet list or change digest after signing invalidates the signature", () => {
  const packets = [
    { index: 1, packet_sha256: "b".repeat(64), lanes: [{ dispatch_id: "d-1", provider: "openai" }], hunter_dispatch_ids: ["d-2"] },
    { index: 2, packet_sha256: "c".repeat(64), lanes: [{ dispatch_id: "d-3", provider: "openai" }], hunter_dispatch_ids: ["d-4"] },
  ];
  const r = signedRecord({ panel_packets: packets, panel_change_sha256: "d".repeat(64), packet_hunter_dispatch_ids: ["d-2", "d-4"] });
  assert.strictEqual(verifyRecord(r), true, "control: the signed record verifies");
  for (const edit of [
    { panel_packets: [packets[1], packets[0]] },
    { panel_packets: [packets[0]] },
    { panel_packets: [packets[0], { ...packets[1], hunter_dispatch_ids: ["d-9"] }] },
    { panel_change_sha256: "e".repeat(64) },
    { packet_hunter_dispatch_ids: ["d-4", "d-2"] },
  ]) {
    assert.strictEqual(verifyRecord({ ...r, ...edit }), false, JSON.stringify(edit).slice(0, 80));
  }
});
test("a record without the panel runner fields keeps the same signature after they were appended", () => {
  const r = baseRecord({ dispatch_id: "d-x", packet_sha256: "a".repeat(64) });
  const before = signRecord(r);
  const legacy = SIGNED_FIELDS.slice(0, SIGNED_FIELDS.indexOf("packet_sha256") + 1);
  assert.strictEqual(canonicalIdentityString(r), canonicalIdentityString(r, legacy));
  assert.strictEqual(verifyRecord({ ...r, attest_sig: before }), true);
});
test("editing a signed panel lane list after signing invalidates the signature", () => {
  const r = signedRecord({ panel_lanes: [{ dispatch_id: "d-1", provider: "openai" }], panel_invocation_id: "pi-" + "0".repeat(32) });
  assert.strictEqual(verifyRecord(r), true);
  r.panel_lanes = [{ dispatch_id: "d-2", provider: "openai" }];
  assert.strictEqual(verifyRecord(r), false);
});
test("SIGNED_FIELDS retains every pre-existing field in its original relative order", () => {
  const preExisting = [
    "role",
    "shape",
    "provider",
    "tool_id",
    "panel_run_id",
    "code_sha",
    "output_digest",
    "evidence_sha",
    "cmdline_checksum",
    "completed_at",
    "verdict",
    "ok",
    "fallback",
    "sprint_id",
    "started_at",
  ];
  const idxs = preExisting.map((f) => SIGNED_FIELDS.indexOf(f));
  assert.ok(idxs.every((i) => i !== -1), "every pre-existing field must still be present");
  for (let i = 1; i < idxs.length; i++) {
    assert.ok(idxs[i] > idxs[i - 1], `'${preExisting[i]}' must stay AFTER '${preExisting[i - 1]}' (no reorder)`);
  }
  assert.ok(SIGNED_FIELDS.indexOf("workorder_digest") > Math.max(...idxs));
});
test("sessionSecret() returns a usable Buffer under the isolated test secret file", () => {
  const s = sessionSecret();
  assert.ok(Buffer.isBuffer(s) && s.length > 0);
});
test("signRecord + verifyRecord round-trip a well-formed record", () => {
  const r = signedRecord();
  assert.strictEqual(verifyRecord(r), true);
});
test("a record with no attest_sig fails verification (fail-closed)", () => {
  const r = baseRecord();
  assert.strictEqual(verifyRecord(r), false);
});
test("a record with a malformed attest_sig fails verification", () => {
  const r = baseRecord();
  r.attest_sig = "not-hex";
  assert.strictEqual(verifyRecord(r), false);
});
test("tampering ANY pre-existing signed field after signing invalidates the signature", () => {
  const r = signedRecord();
  r.verdict = "fail";
  assert.strictEqual(verifyRecord(r), false);
});
test("KEYSTONE: a post-sign dispatch_id SWAP invalidates the signature — the correlation-key replay is closed", () => {
  const r = signedRecord({ dispatch_id: "d-A", ok: false });
  assert.strictEqual(verifyRecord(r), true, "the genuine signed record verifies");
  r.dispatch_id = "d-B";
  assert.strictEqual(verifyRecord(r), false, "a swapped dispatch_id must break the signature (verified===this-dispatch)");
});
test("dispatch_id is covered by canonicalIdentityString (distinct ids -> distinct canonical)", () => {
  const a = canonicalIdentityString(baseRecord({ dispatch_id: "d-A" }));
  const b = canonicalIdentityString(baseRecord({ dispatch_id: "d-B" }));
  assert.notStrictEqual(a, b, "distinct dispatch_ids must produce distinct canonical strings");
});
test("canonicalIdentityString is TYPE-PRESERVING — numeric 123 and string \"123\" differ", () => {
  const a = canonicalIdentityString(baseRecord({ dispatch_id: 123 }));
  const b = canonicalIdentityString(baseRecord({ dispatch_id: "123" }));
  assert.notStrictEqual(a, b, "String()-coercion aliased 123 and \"123\"; JSON.stringify must keep them distinct");
});
test("a signed NUMERIC field mutated to its STRING form fails verification", () => {
  const r = signedRecord({ dispatch_id: 123 });
  assert.strictEqual(verifyRecord(r), true, "the genuine numeric-signed record verifies");
  r.dispatch_id = "123";
  assert.strictEqual(verifyRecord(r), false, "String(123)===String(\"123\") must NOT let the numeric->string swap verify");
});
test("canonicalIdentityString is FIELD-BOUNDARY injective (a value cannot forge a field boundary)", () => {
  const a = canonicalIdentityString(baseRecord({ role: "ab", shape: "c" }));
  const b = canonicalIdentityString(baseRecord({ role: "a", shape: "bc" }));
  assert.notStrictEqual(a, b, "boundary-ambiguous field vectors must not collide");
  const forge = canonicalIdentityString(baseRecord({ role: "x" + String.fromCharCode(31) + "shape=INJECTED" }));
  const real = canonicalIdentityString(baseRecord({ role: "x", shape: "INJECTED" }));
  assert.notStrictEqual(forge, real, "a value embedding the raw \\x1f must not forge a real field split (JSON escapes it)");
});
test("canonicalIdentityString: trailing absent fields truncate, mid-list absent emit empty (seam invariant, ADR-0025 amend)", () => {
  assert.strictEqual(canonicalIdentityString({}), "", "all-absent record → empty canonical");
  const withRole = canonicalIdentityString({ role: "x" });
  assert.ok(withRole.includes("role="), "a present field is encoded");
  assert.ok(!withRole.includes("ok="), "fields after the last present field are truncated");
  const withTrailing = canonicalIdentityString({ role: "x", gauntlet_run_id: "g-" + "a".repeat(32) });
  assert.ok(withTrailing.includes("ok="), "an interior absent field between two present fields emits an empty segment");
});

test("a record carrying workorder_digest signs + verifies", () => {
  const digest = workOrderDigest(workorder);
  const r = signedRecord({ workorder_digest: digest });
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.strictEqual(verifyRecord(r), true, "a record with a correctly-signed workorder_digest must verify");
});
test("a post-hoc workorder_digest SWAP invalidates the signature", () => {
  const digest = workOrderDigest(workorder);
  const r = signedRecord({ workorder_digest: digest });
  assert.strictEqual(verifyRecord(r), true, "sanity: signs clean before tampering");
  const swappedDigest = workOrderDigest({ ...workorder, base_commit: "attacker-controlled-base" });
  assert.notStrictEqual(swappedDigest, digest, "sanity: the swapped digest really is different");
  r.workorder_digest = swappedDigest;
  assert.strictEqual(verifyRecord(r), false, "a post-hoc workorder_digest swap must invalidate the signature");
});
test("a record with NO workorder_digest still signs/verifies (additive — non-WorkOrder records unaffected)", () => {
  const r = signedRecord();
  assert.strictEqual(verifyRecord(r), true);
});
test("setting workorder_digest on an already-signed (undigested) record invalidates it (no free upgrade)", () => {
  const r = signedRecord();
  r.workorder_digest = workOrderDigest(workorder);
  assert.strictEqual(verifyRecord(r), false, "adding a workorder_digest post-hoc must not silently validate");
});
test("re-signing after legitimately adding workorder_digest verifies again (the correct writer path)", () => {
  const r = baseRecord({ workorder_digest: workOrderDigest(workorder) });
  r.attest_sig = signRecord(r);
  assert.strictEqual(verifyRecord(r), true);
});
