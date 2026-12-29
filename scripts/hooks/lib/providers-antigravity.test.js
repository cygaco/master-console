#!/usr/bin/env node
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const mcEnv = require("./mc-env");
const {
  buildProviderArgv, getProviderConfig, suggestFallbackProvider, PROVIDER_FAMILY, runProvider,
  classifyQuotaFailure, classifyAgyError, handleProviderFailure,
} = require("./providers");
const { assertArgs } = require("../../dispatch/safe-spawn");
const breaker = require("../../dispatch/provider-breaker");

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failures.push(`${name}: ${e.message}`); }
}

test("getProviderConfig(antigravity) → cli agy, gemini-4-neon-high, cross-family openai fallback", () => {
  const cfg = getProviderConfig("antigravity");
  assert.ok(cfg, "antigravity config missing");
  assert.equal(cfg.cli, "agy");
  assert.equal(cfg.default_model, "gemini-4-neon-high");
  assert.equal(cfg.fallback, "openai");
  assert.ok(/agy/.test(cfg.syntax) && /-p/.test(cfg.syntax), "syntax must name agy + -p");
});

test("antigravity is google-family + fallback is cross-family openai", () => {
  assert.equal(PROVIDER_FAMILY.antigravity, "google");
  assert.equal(suggestFallbackProvider("antigravity", getProviderConfig("antigravity")), "openai");
});

test("buildProviderArgv(antigravity) → agy --model translates slug→display, -p prompt-in-argv, usesStdin false", () => {
  const built = buildProviderArgv("antigravity", "gemini-4-argon-high", [], { prompt: "review this diff\nfor OWASP issues" });
  assert.ok(!built.fail, "antigravity branch must exist (not fail-closed)");
  assert.equal(built.toolId, "agy");
  assert.equal(built.usesStdin, false);
  const mIdx = built.argv.indexOf("--model");
  assert.ok(mIdx >= 0, "--model flag present");
  assert.equal(built.argv[mIdx + 1], "Gemini 4 Argon (High)", "agy --model must carry the DISPLAY name, not the slug");
  assert.ok(!built.argv.includes("gemini-4-argon-high"), "the raw slug must NEVER reach agy --model");
  const pIdx = built.argv.indexOf("-p");
  assert.ok(pIdx >= 0 && built.argv[pIdx + 1].includes("OWASP"), "prompt must be the -p argv value");
  const check = assertArgs("agy", built.argv);
  assert.ok(check.ok, `agy argv rejected by safe-spawn policy: ${(check.violations || []).join("; ")}`);
});

{
  const { AGY_NO_TOOLS_ARGS, AGY_NO_TOOLS_SETTINGS, CMDLINE_MAX, assembledCmdlineLen } = require("../../dispatch/safe-spawn");
  const { PACKET_COST_MAX } = require("../../dispatch/review-packets");
  const agy = (opts) => buildProviderArgv("antigravity", "gemini-4-argon-high", [], { prompt: "p", ...opts }).argv;
  const noTools = (argv) => {
    const i = argv.indexOf("--sandbox");
    return i >= 0 && JSON.stringify(argv.slice(i, i + AGY_NO_TOOLS_ARGS.length)) === JSON.stringify(AGY_NO_TOOLS_ARGS);
  };

  test("agy argv for a reading role denies commands, file reads and writes, URLs and MCP tools", () => {
    for (const role of ["security-reviewer", "qa-reviewer", "cabinet"]) {
      const argv = agy({ role });
      assert.ok(noTools(argv), role);
      assert.ok(argv.includes("--disable-slash-commands"), role);
      assert.equal(argv[argv.length - 2], "-p", "the prompt stays last");
      assert.ok(assertArgs("agy", argv).ok, role);
    }
    const deny = JSON.parse(AGY_NO_TOOLS_SETTINGS).permissions.deny;
    assert.deepEqual(deny, ["command(*)", "unsandboxed(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)"]);
  });
  test("agy argv for an unknown or missing role is the reading form", () => {
    assert.ok(noTools(agy({ role: "no-such-role" })));
    assert.ok(noTools(agy({})));
  });
  test("agy argv for a writing role keeps its tools, and a caller can only narrow", () => {
    assert.ok(!agy({ role: "backend-builder" }).includes("--settings"));
    assert.ok(noTools(agy({ role: "backend-builder", sandbox: "read-only" })));
    assert.ok(noTools(agy({ role: "qa-reviewer", sandbox: "workspace-write" })));
  });
  test("the agy policy takes only the fixed settings value and still refuses skipping permissions", () => {
    const argv = agy({ role: "qa-reviewer" });
    const at = argv.indexOf("--settings") + 1;
    for (const other of ['{"permissions":{"allow":["command(*)"]}}', "settings.json", AGY_NO_TOOLS_SETTINGS + " "]) {
      const changed = argv.slice();
      changed[at] = other;
      assert.ok(!assertArgs("agy", changed).ok, other);
    }
    assert.ok(!assertArgs("agy", ["--settings"]).ok, "a settings flag with no value is refused");
    assert.ok(!assertArgs("agy", ["--settings=" + AGY_NO_TOOLS_SETTINGS]).ok);
    assert.ok(!assertArgs("agy", ["--mode", "accept-edits", ...argv]).ok);
    for (const flag of ["--dangerously-skip-permissions", "--dangerously-skip-permission", "--yolo", "--skip-permissions", "--allow-all"]) {
      assert.ok(!assertArgs("agy", [flag, ...argv]).ok, flag);
    }
  });
  test("a full-size review packet still fits the command line with the no-tools arguments", () => {
    const argv = agy({ role: "security-reviewer", prompt: "x".repeat(PACKET_COST_MAX) });
    assert.ok(assembledCmdlineLen("C:/Users/" + "a-long-user-name/AppData/Local/agy/bin/agy.exe", argv) < CMDLINE_MAX);
  });
}

{
  const KEYS = ["MC_AGY_PRINT_TIMEOUT", "AGY_PRINT_TIMEOUT", "MC_DISPATCH_BACKGROUND", "DISPATCH_BACKGROUND"];
  const withEnv = (env, fn) => {
    const saved = {};
    for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    Object.assign(process.env, env);
    try { return fn(); } finally { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
  };
  const timeoutOf = (built) => built.argv[built.argv.indexOf("--print-timeout") + 1];
  const agy = (opts) => buildProviderArgv("antigravity", "gemini-4-argon-high", [], { prompt: "p", ...opts });

  test("agy print timeout: every role defaults to 600s when the wrapper may run that long (background)", () => {
    withEnv({}, () => {
      for (const role of ["backend-reviewer", "security-reviewer", undefined]) {
        const b = agy({ role, background: true, timeoutMs: 900000 });
        assert.equal(timeoutOf(b), "600s");
        assert.equal(b.printTimeoutNote, undefined);
        assert.ok(assertArgs("agy", b.argv).ok);
      }
      assert.equal(timeoutOf(agy({ role: "backend-reviewer", background: true })), "600s");
    });
  });
  test("agy print timeout CLAMP: a foreground wrapper bound of 540s pulls any role to 510s and says so", () => {
    withEnv({}, () => {
      for (const role of ["backend-reviewer", "security-reviewer", undefined]) {
        const b = agy({ role, timeoutMs: 540000 });
        assert.equal(timeoutOf(b), "510s", String(role));
        assert.match(b.printTimeoutNote, /clamped to 510s/);
        assert.ok(assertArgs("agy", b.argv).ok);
      }
    });
  });
  test("agy print timeout CLAMP: with no wrapper bound given, a foreground call is clamped to 510s with the note", () => {
    withEnv({}, () => {
      for (const role of ["backend-reviewer", "security-reviewer", undefined]) {
        const b = agy({ role });
        assert.equal(timeoutOf(b), "510s", String(role));
        assert.match(b.printTimeoutNote, /clamped to 510s/);
      }
    });
  });
  test("agy print timeout CLAMP: always below the wrapper bound minus 30s, with a floor of 30s", () => {
    withEnv({}, () => {
      for (const role of ["backend-reviewer", "security-reviewer", undefined]) {
        assert.equal(timeoutOf(agy({ role, timeoutMs: 330000 })), "300s");
        assert.equal(timeoutOf(agy({ role, timeoutMs: 329000 })), "299s");
        const b = agy({ role, timeoutMs: 120000 });
        assert.equal(timeoutOf(b), "90s");
        assert.match(b.printTimeoutNote, /clamped to 90s/);
        assert.equal(timeoutOf(agy({ role, timeoutMs: 20000 })), "30s");
      }
    });
  });
  test("agy print timeout: an explicit env value wins (for the security role too, not clamped)", () => {
    for (const key of ["MC_AGY_PRINT_TIMEOUT"]) {
      withEnv({ [key]: "45s" }, () => assert.equal(timeoutOf(agy({ role: "security-reviewer" })), "45s", key));
      withEnv({ [key]: "900s" }, () => assert.equal(timeoutOf(agy({ role: "security-reviewer" })), "900s", key));
      withEnv({ [key]: "120s" }, () => assert.equal(timeoutOf(agy({ role: "backend-reviewer" })), "120s", key));
    }
  });
  test("agy print timeout: a malformed env value falls back to the default (never reaches argv)", () => {
    withEnv({ MC_AGY_PRINT_TIMEOUT: "ten minutes; rm -rf" }, () => {
      assert.equal(timeoutOf(agy({ role: "backend-reviewer" })), "510s");
      assert.equal(timeoutOf(agy({ role: "security-reviewer" })), "510s");
    });
  });
}

test("catalog.agyModelName: slug→display for antigravity, UNCHANGED otherwise", () => {
  const catalog = require("../../dispatch/catalog");
  const m = catalog.getModel("antigravity", "gemini-3.1-pro-high");
  assert.ok(m, "antigravity model entry present");
  assert.equal(m.agyModelName, "Gemini 3.1 Pro (High)", "agyModelName field present + exact display name");
  assert.equal(catalog.agyModelName("gemini-3.1-pro-high"), "Gemini 3.1 Pro (High)");
  assert.equal(catalog.agyModelName("gemini-4-neon-high"), "Gemini Neon (High)", "the live default resolves to its display name");
  assert.equal(catalog.agyModelName("gpt-5.6-sol"), "gpt-5.6-sol", "non-antigravity id unchanged (zero blast radius)");
  assert.equal(catalog.agyModelName("some-unmapped-id"), "some-unmapped-id", "unmapped id unchanged");
});

{
  const rows = (pairs) => pairs.map(([id, displayName]) => ({ id, displayName }));
  const OLD_ROWS = rows([
    ["gemini-4-neon-high", "Gemini 4 Neon (High)"],
    ["gemini-4-carbon-high", "Gemini 4 Carbon (High)"],
  ]);
  const TODAY_ROWS = rows([
    ["gemini-4-neon-high", "Gemini Neon (High)"],
    ["gemini-4-neon-xhigh", "Gemini Neon (XHigh)"],
    ["gemini-4-neon-medium", "Gemini Neon (Medium)"],
    ["gemini-4-neon-low", "Gemini Neon (Low)"],
    ["gemini-4-carbon-medium", "Gemini Carbon (Medium)"],
    ["gemini-4-carbon-high", "Gemini Carbon (High)"],
    ["gemini-4-carbon-low", "Gemini Carbon (Low)"],
    ["gemini-helium-high", "Gemini Helium (High)"],
    ["gemini-4-hydrogen-high", "Gemini Hydrogen (High)"],
    ["gemini-pro-orchestrator", "Orchestrator (Carbon)"],
    ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"],
  ]);
  const fakeAgy = (served) => (argv) => {
    const name = argv[argv.indexOf("--model") + 1];
    if (served.some((r) => r.displayName === name)) return { ok: true };
    return { ok: false, stderr: `invalid model selection (--model "${name}"): model ${name} is not recognized` };
  };
  const send = (served) => buildProviderArgv("antigravity", "gemini-4-neon-high", [], { prompt: "p", agyServed: served });

  test("today's list: --model carries a name today's agy accepts", () => {
    const built = send(TODAY_ROWS);
    const answer = fakeAgy(TODAY_ROWS)(built.argv);
    assert.ok(answer.ok, answer.stderr);
    assert.equal(built.argv[built.argv.indexOf("--model") + 1], "Gemini Neon (High)");
    assert.ok(assertArgs("agy", built.argv).ok);
  });
  test("the old list: --model keeps the old name, and the old agy accepts it", () => {
    assert.ok(!fakeAgy(OLD_ROWS)(send([]).argv).ok, "the old agy refuses the catalog name");
    const built = send(OLD_ROWS);
    const answer = fakeAgy(OLD_ROWS)(built.argv);
    assert.ok(answer.ok, answer.stderr);
    assert.equal(built.argv[built.argv.indexOf("--model") + 1], "Gemini 4 Neon (High)");
  });
}

test("buildProviderArgv(openai) unchanged — codex stdin", () => {
  const b = buildProviderArgv("openai", "gpt-5.6-sol", ["-c", "model_reasoning_effort=high"]);
  assert.equal(b.toolId, "codex");
  assert.equal(b.usesStdin, true);
  assert.ok(b.argv.includes("exec") && b.argv.includes("-m") && b.argv.includes("gpt-5.6-sol") && b.argv.includes("-"));
});
test("buildProviderArgv(gemini) → FAIL-CLOSED (the individual gemini CLI is retired, ADR-0031)", () => {
  const b = buildProviderArgv("gemini", "gemini-3.1-pro-preview");
  assert.equal(b.fail, true);
  assert.match(b.error, /gemini|ARG_POLICY|safety kernel/i);
});
test("buildProviderArgv(unknown) → fail-closed (no unvetted spawn)", () => {
  const b = buildProviderArgv("mystery-provider", "x");
  assert.ok(b.fail === true && /not covered/.test(b.error));
});

test("runProvider(provider:antigravity) with agy absent → fail-closed fallback (branch wired)", () => {
  const r = runProvider("security-reviewer", "probe", { provider: "antigravity", strict: false, timeoutMs: 5000, cliAvailable: () => false });
  assert.equal(r.ok, false);
  assert.equal(r.fallback, true, "an absent agy must fall back (BLOCKED-ON-OPERATOR), not hard-fail");
  assert.ok(!/custom cfg\.syntax not covered/.test(r.error || ""), "antigravity must NOT hit the unknown-provider branch — its branch is wired");
  assert.ok(/not found/.test(r.error || ""), "the forced-unavailable seam drives the CLI-absent fail-closed reason (seam is load-bearing)");
});

const AGY_PRINT_TIMEOUT_STDERR =
  "[agy] print timeout after 1s with turn in progress; returning partial output\n" +
  "error: print timeout after 1s with the turn still in progress; the response is partial\n" +
  'AGY_ERROR: {"short_error":"print timeout after 1s with the turn still in progress; the response is partial","status":"DEADLINE_EXCEEDED","retryable":false,"reason":"print_timeout"}\n';

function spawnFailure({ stderr = "", exitCode = null, reason }) {
  const e = new Error(String(stderr).trim() || reason || `exit ${exitCode}`);
  e.stderr = stderr;
  e.status = exitCode;
  e.stderrBytes = Buffer.byteLength(stderr, "utf8");
  e.reaped = true;
  e.reason = reason;
  return e;
}
const failureCtx = (providerName, model) => ({ providerName, model, cfg: getProviderConfig(providerName) });

const breakerDir = fs.mkdtempSync(path.join(os.tmpdir(), "providers-agy-breaker-"));
const breakerFile = path.join(breakerDir, "provider-down.json");
const breakerEnvSnapshot = mcEnv.snapshotEnv("PROVIDER_DOWN_FILE");
mcEnv.setEnv("PROVIDER_DOWN_FILE", breakerFile);
fs.writeFileSync(breakerFile, JSON.stringify({ __seam_probe__: { kind: "probe", until: Date.now() + 600000 } }), "utf8");
const seamLive = breaker.isDown("__seam_probe__") === true;
const resetBreaker = () => fs.writeFileSync(breakerFile, "{}", "utf8");
const readBreaker = () => JSON.parse(fs.readFileSync(breakerFile, "utf8"));
const SEAM_MSG = "PROVIDER_DOWN_FILE seam not live — refusing to run a breaker-touching case against real state";

try {
  test("classifyAgyError: parses the real AGY_ERROR line; null when absent / malformed; LAST line wins", () => {
    assert.equal(Buffer.byteLength(AGY_PRINT_TIMEOUT_STDERR, "utf8"), 345, "fixture must stay byte-identical to the captured stderr");
    assert.deepEqual(classifyAgyError(AGY_PRINT_TIMEOUT_STDERR), {
      status: "DEADLINE_EXCEEDED",
      reason: "print_timeout",
      retryable: false,
      short_error: "print timeout after 1s with the turn still in progress; the response is partial",
    });
    assert.equal(classifyAgyError(""), null);
    assert.equal(classifyAgyError(null), null);
    assert.equal(classifyAgyError("error: something else entirely\n"), null);
    assert.equal(classifyAgyError('AGY_ERROR: {"short_error":"print timeout after 1s","status":"DEADLINE_EXC'), null);
    assert.equal(classifyAgyError("AGY_ERROR: not json at all\n"), null);
    assert.equal(classifyAgyError('AGY_ERROR: ["print_timeout"]\n'), null, "a non-object payload is not a verdict");
    assert.equal(classifyAgyError('the log said AGY_ERROR: {"reason":"print_timeout"}\n'), null);
    const two = 'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","reason":"other"}\n' + AGY_PRINT_TIMEOUT_STDERR;
    assert.equal(classifyAgyError(two).reason, "print_timeout");
    assert.deepEqual(classifyAgyError('AGY_ERROR: {"status":7,"reason":{"x":1},"retryable":"no"}'), {
      status: null, reason: null, retryable: null, short_error: null,
    });
  });

  test("agy print timeout (real stderr, exit 3) → failure.kind timeout + real exit code, no quota, breaker untouched", () => {
    assert.ok(seamLive, SEAM_MSG);
    resetBreaker();
    const r = handleProviderFailure(
      spawnFailure({ stderr: AGY_PRINT_TIMEOUT_STDERR, exitCode: 3, reason: "nonzero_exit" }),
      failureCtx("antigravity", "gemini-4-argon-high"),
    );
    assert.equal(r.ok, false);
    assert.equal(r.fallback, true, "a timeout still falls back — dispatch is never weakened");
    assert.equal(r.provider, "antigravity");
    assert.equal(r.model, "gemini-4-argon-high");
    assert.deepEqual(r.failure, { kind: "timeout", exit_code: 3, source: "agy_error" });
    assert.equal(r.quota, undefined, "a timeout carries no quota fragment");
    assert.equal(r.stderrBytes, 345);
    assert.ok(/AGY_ERROR/.test(r.error), "the CLI's own error text is still surfaced");
    assert.deepEqual(readBreaker(), {}, "a timeout must not write the breaker");
    const r2 = handleProviderFailure(
      spawnFailure({ stderr: 'AGY_ERROR: {"short_error":"deadline","status":"DEADLINE_EXCEEDED","retryable":false}\n', exitCode: 3, reason: "nonzero_exit" }),
      failureCtx("antigravity", "gemini-4-argon-high"),
    );
    assert.deepEqual(r2.failure, { kind: "timeout", exit_code: 3, source: "agy_error" });
    assert.deepEqual(readBreaker(), {});
  });

  test("same timeout stderr + quota / 429 / rate-limit words → STILL timeout; breaker file stays empty", () => {
    assert.ok(seamLive, SEAM_MSG);
    resetBreaker();
    const noisy =
      "partial: the 429 handler enforces a per-user quota (rate limit; too many requests; RESOURCE_EXHAUSTED)\n" +
      AGY_PRINT_TIMEOUT_STDERR;
    assert.deepEqual(classifyQuotaFailure(noisy), { kind: "quota_exhausted", recoverable: true });
    const r = handleProviderFailure(
      spawnFailure({ stderr: noisy, exitCode: 3, reason: "nonzero_exit" }),
      failureCtx("antigravity", "gemini-4-argon-high"),
    );
    assert.deepEqual(r.failure, { kind: "timeout", exit_code: 3, source: "agy_error" });
    assert.equal(r.quota, undefined, "the quota classifier must not run over a timeout's stderr");
    assert.deepEqual(readBreaker(), {}, "breaker file must stay empty");
    assert.equal(breaker.isDown("antigravity"), false);
  });

  test("wrapper reap (timeout_reap) on any lane → timeout, exit_code null, quota words in the echo ignored", () => {
    assert.ok(seamLive, SEAM_MSG);
    resetBreaker();
    const echo = "user\nReview the rate limit middleware: it must answer 429 once the quota is spent.\n";
    assert.ok(classifyQuotaFailure(echo), "teeth: the echo trips the raw quota classifier");
    const r = handleProviderFailure(
      spawnFailure({ stderr: echo, exitCode: null, reason: "timeout_reap" }),
      failureCtx("openai", "gpt-5.6-sol"),
    );
    assert.deepEqual(r.failure, { kind: "timeout", exit_code: null, source: "wrapper_reap" });
    assert.equal(r.quota, undefined);
    assert.equal(r.fallback, true);
    assert.deepEqual(readBreaker(), {});
  });

  test("AGY_ERROR status RESOURCE_EXHAUSTED → still quota_exhausted and the breaker IS marked", () => {
    assert.ok(seamLive, SEAM_MSG);
    resetBreaker();
    const exhausted =
      "error: model capacity exhausted\n" +
      'AGY_ERROR: {"short_error":"model capacity exhausted","status":"RESOURCE_EXHAUSTED","retryable":true,"reason":"capacity"}\n';
    const realWrite = process.stderr.write;
    let notice = "";
    let r;
    process.stderr.write = (chunk) => { notice += String(chunk); return true; };
    try {
      r = handleProviderFailure(
        spawnFailure({ stderr: exhausted, exitCode: 1, reason: "nonzero_exit" }),
        failureCtx("antigravity", "gemini-4-argon-high"),
      );
    } finally {
      process.stderr.write = realWrite;
    }
    assert.deepEqual(r.failure, { kind: "quota", exit_code: 1 });
    assert.equal(r.quota && r.quota.kind, "quota_exhausted");
    assert.equal(r.quota.recoverable, true);
    assert.equal(r.quota.suggestFallbackProvider, "openai", "cross-family fallback hint unchanged");
    assert.equal(typeof r.quota.auth_mode, "string");
    assert.ok(/QUOTA: antigravity/.test(notice), "the loud quota notice is still emitted");
    const state = readBreaker();
    assert.ok(state.antigravity, "breaker must be marked for antigravity");
    assert.equal(state.antigravity.kind, "quota_exhausted");
    assert.ok(state.antigravity.until > Date.now(), "marked with a future TTL");
    assert.equal(breaker.isDown("antigravity"), true);
  });

  test("an AGY_ERROR line quoted on a NON-agy lane is not agy's verdict → quota still classified + marked", () => {
    assert.ok(seamLive, SEAM_MSG);
    resetBreaker();
    const echoed = AGY_PRINT_TIMEOUT_STDERR + "stream error: 429 Too Many Requests\n";
    const realWrite = process.stderr.write;
    let r;
    process.stderr.write = () => true;
    try {
      r = handleProviderFailure(
        spawnFailure({ stderr: echoed, exitCode: 1, reason: "nonzero_exit" }),
        failureCtx("openai", "gpt-5.6-sol"),
      );
    } finally {
      process.stderr.write = realWrite;
    }
    assert.deepEqual(r.failure, { kind: "quota", exit_code: 1 });
    assert.equal(r.quota && r.quota.kind, "quota_exhausted");
    assert.ok(readBreaker().openai, "the openai lane's quota failure still marks the breaker");
  });

  test("plain non-zero exit with no timeout / quota signal → failure.kind unknown + real exit code, breaker untouched", () => {
    assert.ok(seamLive, SEAM_MSG);
    resetBreaker();
    const r = handleProviderFailure(
      spawnFailure({ stderr: 'error: model "X" is not recognized\n', exitCode: 2, reason: "nonzero_exit" }),
      failureCtx("antigravity", "gemini-4-argon-high"),
    );
    assert.deepEqual(r.failure, { kind: "unknown", exit_code: 2 });
    assert.equal(r.quota, undefined);
    assert.deepEqual(readBreaker(), {});
    const r2 = handleProviderFailure(new Error("kernel unavailable"), failureCtx("antigravity", "gemini-4-argon-high"));
    assert.deepEqual(r2.failure, { kind: "unknown", exit_code: null });
    assert.equal(r2.stderrBytes, 0);
    assert.equal(r2.error, "kernel unavailable");
  });

  test("failureRecordFields: real non-zero exit code + failure_kind; a failed record never carries exit_code 0", () => {
    const { failureRecordFields } = require("../../dispatch-agent");
    const timeout = handleProviderFailure(
      spawnFailure({ stderr: AGY_PRINT_TIMEOUT_STDERR, exitCode: 3, reason: "nonzero_exit" }),
      failureCtx("antigravity", "gemini-4-argon-high"),
    );
    assert.deepEqual(failureRecordFields(timeout), { exit_code: 3, failure_kind: "timeout" });
    assert.deepEqual(failureRecordFields({ ok: true, output: "PONG" }), { exit_code: 0 }, "success record unchanged");
    assert.deepEqual(failureRecordFields({ ok: true, failure: { kind: "timeout", exit_code: 3 } }), { exit_code: 0 }, "ok wins — no failure fields on a success");
    assert.deepEqual(failureRecordFields({ ok: false, failure: { kind: "timeout", exit_code: null, source: "wrapper_reap" } }), { exit_code: 1, failure_kind: "timeout" });
    assert.deepEqual(failureRecordFields({ ok: false, failure: { kind: "unknown", exit_code: 0 } }), { exit_code: 1, failure_kind: "unknown" }, "exit 0 + failed (zero-byte) must not read as success");
    assert.deepEqual(failureRecordFields({ ok: false, failure: { kind: "quota", exit_code: "3" } }), { exit_code: 1, failure_kind: "quota" }, "a non-integer is not an exit status");
    assert.deepEqual(failureRecordFields({ ok: false, fallback: true, error: 'CLI "agy" not found' }), { exit_code: 1 });
    assert.deepEqual(failureRecordFields(null), { exit_code: 1 });
  });

  test("wiring: runProvider's catch only delegates; dispatch-agent's record uses failureRecordFields", () => {
    const src = runProvider.toString();
    assert.ok(
      /catch \(err\) \{[\s\S]*?return handleProviderFailure\(err, \{ providerName, model, cfg \}\);\s*\} finally/.test(src),
      "runProvider's catch must return handleProviderFailure(...)",
    );
    assert.ok(!/classifyQuotaFailure\(/.test(src), "runProvider must not run the quota classifier itself");
    assert.ok(!/providerBreaker\.markDown\(/.test(src), "runProvider must not mark the breaker itself");
    const dispatchAgentSrc = fs.readFileSync(path.join(__dirname, "..", "..", "dispatch-agent.js"), "utf8");
    assert.ok(dispatchAgentSrc.includes("...failureRecordFields(result),"), "the completion record must spread failureRecordFields(result)");
    assert.ok(!/exit_code:\s*result\.ok\s*\?\s*0\s*:\s*1/.test(dispatchAgentSrc), "the flat `exit_code: result.ok ? 0 : 1` must not come back");
  });

  {
    const safeSpawn = require("../../dispatch/safe-spawn");
    const startSlot = require("../../dispatch/agy-start-slot");
    const { PATHS } = require("./paths");
    const ID = "gemini-4-neon-high";
    const TODAY = [
      { id: "gemini-4-neon-high", displayName: "Gemini Neon (High)" },
      { id: "gemini-4-neon-low", displayName: "Gemini Neon (Low)" },
      { id: "gemini-4-carbon-high", displayName: "Gemini Carbon (High)" },
    ];
    const UNKNOWN_MODEL =
      'invalid model selection (--model "Gemini 4 Neon (High)" ...): model Gemini 4 Neon (High) is not recognized';
    const failed = (stderr) => ({ ok: false, reaped: true, reason: "nonzero_exit", exitCode: 1, stdout: "", stderr });

    function runAgy({ rows = TODAY, source = "fetched", spawned, markStale } = {}) {
      const seen = { spawns: [], listCalls: [], staleCalls: 0 };
      const temp = fs.mkdtempSync(path.join(breakerDir, "run-"));
      const saved = { spawn: safeSpawn.safeSpawnSync, slot: startSlot.takeAgyStartSlot, runtime: PATHS.runtime, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
      safeSpawn.safeSpawnSync = (toolId, argv) => {
        seen.spawns.push({ toolId, argv });
        return spawned || { ok: true, reaped: false, exitCode: 0, stdout: "PROBE OK\n", stderr: "" };
      };
      startSlot.takeAgyStartSlot = () => ({});
      PATHS.runtime = temp;
      process.env.HOME = temp;
      process.env.USERPROFILE = temp;
      const realWrite = process.stderr.write;
      process.stderr.write = () => true;
      try {
        seen.result = runProvider("security-reviewer", "probe", {
          provider: "antigravity", model: ID, strict: false, timeoutMs: 5000, cliAvailable: () => true,
          agyServedList: (o) => { seen.listCalls.push(o); return { rows, source, note: "" }; },
          agyMarkStale: () => { seen.staleCalls++; if (markStale) markStale(); },
        });
      } finally {
        process.stderr.write = realWrite;
        safeSpawn.safeSpawnSync = saved.spawn;
        startSlot.takeAgyStartSlot = saved.slot;
        PATHS.runtime = saved.runtime;
        for (const k of ["HOME", "USERPROFILE"]) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
      }
      assert.ok(["list", "catalog"].includes(seen.result.agy_name_source), `agy_name_source is "list" or "catalog", got ${seen.result.agy_name_source}`);
      return seen;
    }
    const sent = (seen) => seen.spawns[0].argv[seen.spawns[0].argv.indexOf("--model") + 1];

    test("runProvider sends the listed name and reports it with its source", () => {
      const OLD = [{ id: ID, displayName: "Gemini 4 Neon (High)" }];
      for (const [rows, listed] of [[TODAY, "Gemini Neon (High)"], [OLD, "Gemini 4 Neon (High)"]]) {
        for (const [source, expected] of [["fetched", "list"], ["fresh", "list"]]) {
          const s = runAgy({ rows, source });
          assert.equal(s.spawns.length, 1);
          assert.equal(sent(s), listed, source);
          assert.equal(s.result.ok, true, s.result.error);
          assert.equal(s.result.model, ID, "the result's model stays the catalog id");
          assert.equal(s.result.agy_model_name, listed);
          assert.equal(s.result.agy_name_source, expected, source);
          assert.equal(s.listCalls.length, 1);
          assert.equal(s.listCalls[0].wantId, ID);
          assert.equal(s.staleCalls, 0);
        }
      }
    });
    test("runProvider with no list, or a list without the id, sends the catalog name and says so", () => {
      for (const [rows, source] of [[[], "none"], [TODAY.slice(1), "fetched"]]) {
        const s = runAgy({ rows, source });
        assert.equal(sent(s), "Gemini Neon (High)", source);
        assert.equal(s.result.agy_model_name, "Gemini Neon (High)");
        assert.equal(s.result.agy_name_source, "catalog", source);
      }
    });
    test("runProvider with conflicting rows for the id sends the catalog name and says so", () => {
      const rows = [{ id: ID, displayName: "Gemini 4 Neon (High)" }, { id: ID, displayName: "Gemini Neon (High)" }];
      for (const source of ["fetched"]) {
        const s = runAgy({ rows, source });
        assert.equal(sent(s), "Gemini Neon (High)", source);
        assert.equal(s.result.agy_model_name, "Gemini Neon (High)");
        assert.equal(s.result.agy_name_source, "catalog", source);
      }
    });
    test("a rejected model name marks the list stale once, with no retry and the same fallback", () => {
      assert.ok(seamLive, SEAM_MSG);
      for (const stderr of [UNKNOWN_MODEL, "Error: Invalid Model Selection", "model X is not recognized"]) {
        resetBreaker();
        const s = runAgy({ spawned: failed(stderr) });
        assert.equal(s.staleCalls, 1, stderr);
        assert.equal(s.spawns.length, 1, "no retry inside the call");
        assert.equal(s.result.ok, false);
        assert.equal(s.result.fallback, true);
        assert.deepEqual(s.result.failure, { kind: "unknown", exit_code: 1 });
        assert.equal(s.result.quota, undefined);
        assert.equal(s.result.agy_model_name, "Gemini Neon (High)");
        assert.equal(s.result.agy_name_source, "list");
        assert.deepEqual(readBreaker(), {});
      }
    });
    test("another failure does not mark the list; a mark that throws changes nothing", () => {
      assert.ok(seamLive, SEAM_MSG);
      resetBreaker();
      assert.equal(runAgy({ spawned: failed("error: something else") }).staleCalls, 0);
      const s = runAgy({ spawned: failed(UNKNOWN_MODEL), markStale: () => { throw new Error("disk full"); } });
      assert.equal(s.result.ok, false);
      assert.equal(s.result.fallback, true);
      assert.ok(/not recognized/.test(s.result.error), s.result.error);
      assert.deepEqual(readBreaker(), {});
    });
    test("the listing call gets the plain environment (it runs no git)", () => {
      const names = require("../../dispatch/agy-names");
      const saved = { spawn: safeSpawn.safeSpawnSync, slot: startSlot.takeAgyStartSlot };
      let env = null;
      safeSpawn.safeSpawnSync = (toolId, argv, opts) => { env = opts.env; return { ok: true, stdout: `${ID}\tGemini Neon (High)\n` }; };
      startSlot.takeAgyStartSlot = () => ({});
      try {
        names.servedList({ cacheFile: path.join(breakerDir, "agy-models.json"), toolStat: () => null });
      } finally {
        safeSpawn.safeSpawnSync = saved.spawn;
        startSlot.takeAgyStartSlot = saved.slot;
      }
      const changed = Object.keys({ ...env, ...process.env }).filter((k) => env[k] !== process.env[k]);
      assert.deepEqual(changed, []);
    });
  }
} finally {
  mcEnv.restoreEnv(breakerEnvSnapshot);
  try { fs.rmSync(breakerDir, { recursive: true, force: true }); } catch { }
}

if (failures.length) {
  process.stderr.write(`FAIL [providers-antigravity.test] ${failures.length} failure(s):\n${failures.map((f) => `  - ${f}`).join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`OK   [providers-antigravity.test] ${passed} passed (agy seam; liveness operator-owned)\n`);
