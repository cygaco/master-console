"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const gate = require("./test-sealed-capsule-gate");

const REPO_ROOT = path.resolve(__dirname, "..", "..");

function probeRecord(overrides = {}) {
  const p = gate.telemetryProbe();
  const now = Date.now();
  return {
    dispatch_id: "d-test-0001",
    role: p.role,
    provider: p.provider,
    model: p.model,
    started_at: new Date(now - 5000).toISOString(),
    completed_at: new Date(now).toISOString(),
    exit_code: 0,
    fallback: false,
    ok: true,
    shape: "subprocess-cross-provider",
    tool_id: "codex",
    ...overrides,
  };
}

function withLedger(lines, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-telemetry-test-"));
  const ledgerPath = path.join(dir, "dispatch-completions.jsonl");
  if (lines !== null) fs.writeFileSync(ledgerPath, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
  try {
    return fn(ledgerPath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const windowAroundNow = () => ({ since: Date.now() - 60_000, until: Date.now() + 60_000 });

test("the probe dispatch resolves to a lane the cross-provider bridge runs, not Claude", () => {
  const probe = gate.telemetryProbe();
  const promptDir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-telemetry-probe-"));
  const promptFile = path.join(promptDir, "prompt.txt");
  try {
    fs.writeFileSync(promptFile, "Reply with exactly: OK");
    const argv = gate.telemetryProbeArgv(path.join(REPO_ROOT, "scripts", "dispatch-agent.js"), promptFile);
    const r = spawnSync(process.execPath, [...argv, "--resolve-only"], {
      cwd: REPO_ROOT,
      env: { ...process.env, CLAUDE_PROJECT_DIR: REPO_ROOT },
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.strictEqual(r.status, 0, `resolve-only exited ${r.status}: ${r.stderr}`);
    const out = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
    assert.notStrictEqual(out.provider, "claude", "the bridge refuses Claude lanes, so the probe could never record: " + r.stdout);
    assert.ok(["openai", "antigravity"].includes(out.provider), "unexpected provider " + out.provider);
    assert.strictEqual(out.role, probe.role);
  } finally {
    fs.rmSync(promptDir, { recursive: true, force: true });
  }
});

test("the probe role is a live registry role and its model is a current catalog entry", () => {
  const probe = gate.telemetryProbe();
  const reg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, ".claude", "agents", "_org", "role-registry.json"), "utf8").replace(/^﻿/, ""));
  assert.ok(reg.roles && reg.roles[probe.role], `probe role '${probe.role}' is not a registry role`);
  assert.ok(!(reg.scrapped && Object.prototype.hasOwnProperty.call(reg.scrapped, probe.role)), `probe role '${probe.role}' is retired`);
  const catalog = require("../dispatch/catalog");
  const ids = ((catalog.PROVIDERS[probe.provider] || {}).models || []).map((m) => m.id);
  assert.ok(ids.includes(probe.model), `probe model '${probe.model}' is not in the ${probe.provider} catalog: ${ids.join(", ")}`);
});

test("telemetry verify passes on a real well-formed probe record in the window", () => {
  withLedger([{ phase: "started", dispatch_id: "d-test-0001", role: gate.telemetryProbe().role, provider: "openai", ok: false, started_at: new Date().toISOString() }, probeRecord()], (ledgerPath) => {
    const r = gate.verifyTelemetry({ ledgerPath, window: windowAroundNow() });
    assert.strictEqual(r.ok, true, JSON.stringify(r.roles));
  });
});

test("telemetry verify fails when there is no record", () => {
  withLedger(null, (ledgerPath) => {
    const r = gate.verifyTelemetry({ ledgerPath, window: windowAroundNow() });
    assert.strictEqual(r.ok, false, "a missing ledger must fail");
  });
  withLedger([], (ledgerPath) => {
    const r = gate.verifyTelemetry({ ledgerPath, window: windowAroundNow() });
    assert.strictEqual(r.ok, false, "an empty ledger must fail");
  });
  withLedger([{ phase: "started", dispatch_id: "d-test-0001", role: gate.telemetryProbe().role, provider: "openai", ok: false, started_at: new Date().toISOString() }], (ledgerPath) => {
    const r = gate.verifyTelemetry({ ledgerPath, window: windowAroundNow() });
    assert.strictEqual(r.ok, false, "a started row alone must fail");
  });
  withLedger([probeRecord({ started_at: "2020-01-01T00:00:00Z", completed_at: "2020-01-01T00:00:05Z" })], (ledgerPath) => {
    const r = gate.verifyTelemetry({ ledgerPath, window: windowAroundNow() });
    assert.strictEqual(r.ok, false, "a record outside the window must fail");
  });
});

test("telemetry verify fails on a malformed or wrong-role record", () => {
  withLedger([probeRecord({ provider: "" })], (ledgerPath) => {
    const r = gate.verifyTelemetry({ ledgerPath, window: windowAroundNow() });
    assert.strictEqual(r.ok, false, "an ok:true record without a provider must fail");
  });
  withLedger([probeRecord(), "{not json"], (ledgerPath) => {
    const r = gate.verifyTelemetry({ ledgerPath, window: windowAroundNow() });
    assert.strictEqual(r.ok, false, "a corrupt ledger line must fail");
    assert.strictEqual(r.malformedTainted, true);
  });
  withLedger([probeRecord({ ok: false, exit_code: 1 })], (ledgerPath) => {
    const r = gate.verifyTelemetry({ ledgerPath, window: windowAroundNow() });
    assert.strictEqual(r.ok, false, "an ok:false record must fail");
  });
  withLedger([probeRecord({ role: "ops-analyst" })], (ledgerPath) => {
    const r = gate.verifyTelemetry({ ledgerPath, window: windowAroundNow() });
    assert.strictEqual(r.ok, false, "another role's record must not satisfy the probe");
  });
});
