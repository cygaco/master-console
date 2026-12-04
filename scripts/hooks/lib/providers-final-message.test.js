#!/usr/bin/env node
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const safeSpawn = require("../../dispatch/safe-spawn");
const { buildProviderArgv, runProvider } = require("./providers");

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failures.push(`${name}: ${e.message}`); }
}

function runWithFakeSpawn(fake, role = "reviewer") {
  const real = safeSpawn.safeSpawnSync;
  const seen = {};
  safeSpawn.safeSpawnSync = (toolId, argv) => {
    const at = argv.indexOf("-o");
    seen.file = at >= 0 ? argv[at + 1] : null;
    seen.fileExistedAtSpawn = !!seen.file && fs.existsSync(seen.file);
    seen.dirExistedAtSpawn = !!seen.file && fs.existsSync(path.dirname(seen.file));
    return fake(seen.file, argv);
  };
  try {
    seen.result = runProvider(role, "probe", { provider: "openai", model: "gpt-test", strict: false, timeoutMs: 5000, cliAvailable: () => true });
  } finally {
    safeSpawn.safeSpawnSync = real;
  }
  return seen;
}
const okSpawn = { ok: true, reaped: false, stdout: "{\"verdict\":\"pass\"}\n", stderr: "", exitCode: 0 };
const timeoutSpawn = { ok: false, reaped: true, reason: "timeout_reap", stdout: "", stderr: "", exitCode: null };
const writing = (body, spawned) => (file) => { fs.writeFileSync(file, body); return spawned; };

test("the openai reading argv carries -o <file> before the final '-' and passes the argument allowlist", () => {
  const file = path.join(os.tmpdir(), "mc-codex-x", "last-message.txt");
  const { argv } = buildProviderArgv("openai", "gpt-test", ["-c", "model_reasoning_effort=high"], { lastMessageFile: file });
  assert.deepStrictEqual(argv.slice(-3), ["-o", file, "-"]);
  const check = safeSpawn.assertArgs("codex", argv);
  assert.strictEqual(check.ok, true, JSON.stringify(check.violations));
});

test("the openai argv without a file is the plain reading form", () => {
  const { argv } = buildProviderArgv("openai", "gpt-test", [], {});
  assert.deepStrictEqual(argv, ["exec", "--disable", "code_mode_host", "--sandbox", "read-only", "-m", "gpt-test", "-"]);
});

test("each reading call gets its own fresh directory under the temp dir, file not pre-created, removed after", () => {
  const a = runWithFakeSpawn(() => okSpawn);
  const b = runWithFakeSpawn(() => okSpawn);
  assert.ok(a.file, "no -o file in the argv");
  assert.strictEqual(path.dirname(path.dirname(a.file)), path.resolve(os.tmpdir()));
  assert.notStrictEqual(path.dirname(a.file), path.dirname(b.file));
  assert.strictEqual(a.dirExistedAtSpawn, true);
  assert.strictEqual(a.fileExistedAtSpawn, false);
  assert.strictEqual(fs.existsSync(path.dirname(a.file)), false, "directory left behind");
});

test("a failed call with a non-empty file stays a failure and says the message was written", () => {
  const s = runWithFakeSpawn(writing("final review\n", timeoutSpawn));
  assert.strictEqual(s.result.ok, false);
  assert.strictEqual(s.result.output, "");
  assert.strictEqual(s.result.failure.kind, "timeout");
  assert.strictEqual(s.result.final_message_written, true);
  assert.strictEqual(fs.existsSync(path.dirname(s.file)), false, "directory left behind");
});

test("a non-zero exit and a thrown spawn are judged the same way", () => {
  const exit1 = { ok: false, reaped: true, reason: "nonzero_exit", stdout: "", stderr: "boom", exitCode: 1 };
  const a = runWithFakeSpawn(writing("final review", exit1)).result;
  const b = runWithFakeSpawn((file) => { fs.writeFileSync(file, "final review"); throw new Error("spawn threw"); }).result;
  for (const r of [a, b]) {
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.final_message_written, true);
  }
});

test("a failed call with an empty, blank, missing, oversize or non-regular file says not written", () => {
  const fakes = {
    empty: writing("", timeoutSpawn),
    blank: writing(" \n\t ", timeoutSpawn),
    missing: () => timeoutSpawn,
    oversize: writing("x".repeat(4 * 1024 * 1024 + 1), timeoutSpawn),
    directory: (file) => { fs.mkdirSync(file); return timeoutSpawn; },
  };
  for (const [name, fake] of Object.entries(fakes)) {
    const { result } = runWithFakeSpawn(fake);
    assert.strictEqual(result.ok, false, name);
    assert.strictEqual(result.final_message_written, false, name);
  }
});

test("an ok call is unchanged: stdout is the output and the file is not judged", () => {
  const { result } = runWithFakeSpawn(writing("from the file", okSpawn));
  assert.strictEqual(result.ok, true, result.error);
  assert.strictEqual(result.output, "{\"verdict\":\"pass\"}");
  assert.strictEqual(result.final_message_written, null);
});

test("a writing role's argv has no -o, even when a file is offered", () => {
  const { argv } = buildProviderArgv("openai", "gpt-test", [], { role: "ops-analyst", lastMessageFile: path.join(os.tmpdir(), "x.txt") });
  assert.strictEqual(argv.includes("-o"), false, argv.join(" "));
});

test("a writing call gets no file, and its failure says null", () => {
  const s = runWithFakeSpawn(() => timeoutSpawn, "ops-analyst");
  assert.strictEqual(s.file, null, "a writing role was given -o");
  assert.strictEqual(s.result.ok, false);
  assert.strictEqual(s.result.failure.kind, "timeout");
  assert.strictEqual(s.result.final_message_written, null);
});

test("a GPT run refused before any spawn carries null; another provider carries no field", () => {
  const refused = runProvider("reviewer", "probe", { provider: "openai", model: "gpt-test", strict: false, cliAvailable: () => false });
  assert.strictEqual(refused.final_message_written, null);
  const other = runProvider("security-reviewer", "probe", { provider: "antigravity", strict: false, timeoutMs: 5000, cliAvailable: () => false });
  assert.strictEqual("final_message_written" in other, false);
});

if (failures.length) {
  process.stderr.write(`FAIL [providers-final-message.test] ${failures.length} failure(s):\n${failures.map((f) => `  - ${f}`).join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`OK   [providers-final-message.test] ${passed} passed\n`);
