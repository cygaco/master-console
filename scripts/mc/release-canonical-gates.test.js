"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const mcEnv = require("../hooks/lib/mc-env");
const { run } = require("./release-canonical");

function canonicalWithStub(t, stubSource, timeoutMs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-gates-"));
  const saved = mcEnv.snapshotEnv("GATES_TIMEOUT_MS");
  t.after(() => {
    mcEnv.restoreEnv(saved);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  mcEnv.setEnv("GATES_TIMEOUT_MS", timeoutMs);
  for (const sub of [".claude", "framework", path.join("scripts", "mc")]) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }
  fs.writeFileSync(path.join(dir, "version.json"), JSON.stringify({ version: "1.0.0" }));
  fs.writeFileSync(path.join(dir, "scripts", "mc", "release-gates.js"), stubSource);
  return dir;
}

async function gateStage(t, stubSource, timeoutMs) {
  const dir = canonicalWithStub(t, stubSource, timeoutMs);
  const result = await run({ canonical: dir, version: "1.0.1", apply: false, noTag: true, resumeFrom: 7 });
  const stage = result.receipts.find((r) => r.stage === 7);
  return { result, stage };
}

function printing(payload, exitCode) {
  return `process.stdout.write(${JSON.stringify(JSON.stringify(payload))}); process.exitCode = ${exitCode};`;
}

function assertNotReported({ result, stage }, reason) {
  assert.strictEqual(stage.ok, false, stage.what);
  assert.strictEqual(result.ok, false);
  assert.match(stage.what, /did not report.*not a pass/);
  assert.match(stage.what, reason);
  assert.ok(!result.receipts.some((r) => r.stage > 7), "no later stage may run");
}

const allGreen = { red: 0, yellow: 0, green: 3, manual: 0, results: [] };

test("a gate run that outlives its time limit is refused", async (t) => {
  assertNotReported(await gateStage(t, "setTimeout(() => {}, 8000);", "1500"), /timed out after/);
});

test("a gate run whose output is not readable is refused", async (t) => {
  assertNotReported(await gateStage(t, "process.stdout.write('not json');"), /output not readable/);
});

test("a clean exit that reports red gates is refused", async (t) => {
  const out = await gateStage(t, printing({ ...allGreen, red: 2 }, 0));
  assertNotReported(out, /exit code and payload disagree/);
});

test("red gates block the release and are named", async (t) => {
  const payload = {
    red: 2,
    yellow: 0,
    green: 1,
    results: [
      { name: "first_gate", severity: "red" },
      { name: "fine_gate", severity: "green" },
      { name: "second_gate", severity: "red" },
    ],
  };
  const { result, stage } = await gateStage(t, printing(payload, 2));
  assert.strictEqual(stage.ok, false);
  assert.strictEqual(result.ok, false);
  assert.match(stage.what, /2 red \(first_gate, second_gate\), 0 yellow/);
  assert.match(stage.what, /RED blocks release/);
});

test("a finished all-green gate run passes", async (t) => {
  const { result, stage } = await gateStage(t, printing(allGreen, 0));
  assert.strictEqual(stage.ok, true, stage.what);
  assert.strictEqual(result.ok, true);
});

test("a finished gate run with only warnings passes", async (t) => {
  const { stage } = await gateStage(t, printing({ ...allGreen, yellow: 1 }, 1));
  assert.strictEqual(stage.ok, true, stage.what);
});

test("an unexpected exit code is refused, even with a green report", async (t) => {
  assertNotReported(await gateStage(t, printing(allGreen, 3)), /exit code 3/);
});

test("a gate run that is killed is refused", async (t) => {
  const out = await gateStage(t, "process.kill(process.pid, 'SIGKILL');");
  assertNotReported(out, /signal|exit code|not readable/);
});

test("a time limit that is not a positive whole number falls back to the default", async (t) => {
  const slowGreen = `setTimeout(() => { ${printing(allGreen, 0)} }, 300);`;
  for (const value of ["0", "-5", "1.5", "soon"]) {
    const { stage } = await gateStage(t, slowGreen, value);
    assert.strictEqual(stage.ok, true, `${value}: ${stage.what}`);
  }
});

test("a blocking exit code with a report of no red gates is refused as a disagreement", async (t) => {
  assertNotReported(await gateStage(t, printing(allGreen, 2)), /exit code and payload disagree/);
});

async function limitApplied(t, value) {
  const childProcess = require("child_process");
  const modulePath = require.resolve("./release-canonical");
  const cached = require.cache[modulePath];
  const seen = [];
  const real = childProcess.spawnSync;
  const spy = t.mock.method(childProcess, "spawnSync", (cmd, args, options) => {
    if (args[0] === "scripts/mc/release-gates.js") seen.push(options.timeout);
    return real(cmd, args, options);
  });
  delete require.cache[modulePath];
  try {
    const fresh = require("./release-canonical");
    const dir = canonicalWithStub(t, printing(allGreen, 0), value);
    await fresh.run({ canonical: dir, version: "1.0.1", apply: false, noTag: true, resumeFrom: 7 });
  } finally {
    spy.mock.restore();
    require.cache[modulePath] = cached;
  }
  return seen[0];
}

test("a time limit above the largest one a process accepts falls back to the default", async (t) => {
  assert.strictEqual(await limitApplied(t, "2147483647"), 2147483647);
  assert.strictEqual(await limitApplied(t, "2147483648"), 30 * 60_000);
});

function stagesOf(result) {
  return result.receipts.filter((r) => !r.stopped).map((r) => r.stage);
}

function dryRun(dir, extra) {
  return run({ canonical: dir, version: "1.0.1", apply: false, noTag: true, resumeFrom: 0, ...extra });
}

test("without a stop request every stage runs", async (t) => {
  const result = await dryRun(canonicalWithStub(t, printing(allGreen, 0)));
  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(stagesOf(result), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(!result.receipts.some((r) => r.stopped));
});

test("a stop request ends the run after that stage and says so", async (t) => {
  const dir = canonicalWithStub(t, printing(allGreen, 0));
  for (const stopAfter of [0, 1, 7, 10]) {
    const result = await dryRun(dir, { stopAfter: String(stopAfter) });
    assert.strictEqual(result.ok, true);
    assert.deepStrictEqual(stagesOf(result), [...Array(stopAfter + 1).keys()]);
    const last = result.receipts[result.receipts.length - 1];
    assert.match(last.what, new RegExp(`Stopped after stage ${stopAfter} on request`));
  }
});

test("a failed stage is not reported as a requested stop", async (t) => {
  const result = await dryRun(canonicalWithStub(t, printing(allGreen, 3)), { stopAfter: "7" });
  assert.strictEqual(result.ok, false);
  assert.ok(!result.receipts.some((r) => r.stopped));
});

const marking = `require("fs").writeFileSync("gates-ran", ""); ${printing(allGreen, 0)}`;

test("a stop stage that is invalid or before the resume stage runs nothing", async (t) => {
  const dir = canonicalWithStub(t, marking);
  await assert.rejects(
    dryRun(dir, { resumeFrom: 8, stopAfter: "7" }),
    /usage: .*below --resume-from.*nothing was run/,
  );
  for (const stopAfter of ["11", "-1", "1.5", "soon", ""]) {
    await assert.rejects(dryRun(dir, { stopAfter }), /usage: --stop-after takes a stage number 0-10/);
  }
  assert.ok(!fs.existsSync(path.join(dir, "gates-ran")));
});

function cli(dir, ...args) {
  const script = path.join(__dirname, "release-canonical.js");
  return spawnSync(
    process.execPath,
    [script, "--canonical", dir, "--version", "1.0.1", "--resume-from", "7", ...args],
    { encoding: "utf8", timeout: 60_000 },
  );
}

test("the command line stops where asked and does not claim a release", (t) => {
  const r = cli(canonicalWithStub(t, printing(allGreen, 0)), "--stop-after", "7", "--apply");
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Stopped after stage 7 on request; later stages did not run/);
  assert.doesNotMatch(r.stdout, /Released|stage 8 /);
});

test("the command line refuses a stop request it cannot read", (t) => {
  const dir = canonicalWithStub(t, marking);
  for (const args of [["--stop-after"], ["--stop-after=7"], ["--stop-after", "6"]]) {
    const r = cli(dir, ...args);
    assert.strictEqual(r.status, 2, args.join(" ") + r.stdout + r.stderr);
    assert.match(r.stderr, /usage: --stop-after/);
  }
  assert.ok(!fs.existsSync(path.join(dir, "gates-ran")));
});
