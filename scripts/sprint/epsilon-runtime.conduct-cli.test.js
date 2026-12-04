"use strict";
const mcEnv = require("../hooks/lib/mc-env");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
mcEnv.setEnv("ATTEST_SECRET_FILE", path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ert-cli-secret-")), "secret"));
require("../lib/hermetic-events-home").pin({ realRoot: path.resolve(__dirname, "..", ".."), prefix: "ert-cli-events-" });
const { test } = require("node:test");
const assert = require("node:assert");
const rt = require("./epsilon-runtime");

const SPRINT = "SP-CLI-T1";
const ROLES = {
  "security-reviewer": {
    provider: "openai", model: "gpt-5.5", kind: "reviewer", binding_verdict: true, home: "engineering",
    second_pass: { provider: "antigravity", model: "g" }, third_pass: { provider: "claude", model: "c", route: "in-process" },
  },
};
const REGISTRY = { rows: [{ role: "security-reviewer", step: "gauntlet", condition: "always", mode: "block", order: 40 }] };
const COMP = { unit_types: ["backend"], max_risk: "low", domains: [] };
const DECISION = {
  package: "touchpoint", focused: { files: ["scripts/sprint/x.js"], tests: [] }, touchpoint: { files: [] },
  trailer: { change: "bugfix", blast: "minor" }, security: { hit: true, by: ["path"] },
  stages: [{ stage: 5, name: "security-deep", kind: "agents", stop_on_fail: true, roster: [{ role: "security-reviewer", passes: ["primary"], files: ["scripts/sprint/x.js"] }] }],
};

test("a step counts as halted on a halt reason, a halted stage, or a dispatched gauntlet check that did not pass", () => {
  assert.strictEqual(rt.stepHalted({ halt_reason: "security_review_held" }, true), true);
  assert.strictEqual(rt.stepHalted({ halt_reason: null, halted_at_stage: 1, verify: null }, true), true, "a failed test stage");
  assert.strictEqual(rt.stepHalted({ halt_reason: null, halted_at_stage: 0, verify: null }, false), true, "stage 0 is a stage");
  assert.strictEqual(rt.stepHalted({ halt_reason: null, halted_at_stage: null, verify: { ok: false } }, true), true);
  assert.strictEqual(rt.stepHalted({ halt_reason: null, halted_at_stage: null, verify: { error: "gauntlet-verify unavailable" } }, true), true);
  assert.strictEqual(rt.stepHalted({ halt_reason: null, halted_at_stage: null, verify: { ok: true } }, true), false);
  assert.strictEqual(rt.stepHalted({ halt_reason: null, halted_at_stage: null, verify: null }, true), false, "nothing was verified");
  assert.strictEqual(rt.stepHalted({ step: "build", plan: {}, consulted: [], dispatched: [] }, true), false, "a plain step");
  assert.strictEqual(rt.stepHalted({ halt_reason: null, halted_at_stage: null, verify: { ok: false } }, false), false, "plan-only is not a close");
});

function handoffInAwkwardFolder() {
  const base = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ert-cli-dir-")), "it's a folder");
  const out = rt.conductGauntletStep(COMP, SPRINT, DECISION, {
    registry: REGISTRY, roles: ROLES, dispatch: true, handoffDir: base, logFn: () => {},
    readTreeState: () => ({ code_sha: "a".repeat(40), clean: true }),
    spawn: () => { throw new Error("nothing is dispatched in phase 1"); },
  });
  assert.strictEqual(out.halt_reason, rt.SECURITY_HUNTER_REQUIRED, out.message);
  assert.ok(out.security_handoff.record_command && out.security_handoff.record_command_powershell, "the step result carries both lines");
  return JSON.parse(fs.readFileSync(out.security_handoff.file, "utf8"));
}

const PRINTER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ert-cli-printer-"));
const PRINTER = path.join(PRINTER_DIR, "print-args.js");
fs.writeFileSync(PRINTER, [
  `const d = require(${JSON.stringify(require.resolve("../hooks/lib/mc-env"))}).diagnoseEnvVar("PANEL_RUN_ID");`,
  `process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), panel: d.source === "current" ? d.resolved || null : null }));`,
  "",
].join("\n"));

function expectRunsAsPrinted(r, cmd) {
  assert.strictEqual(r.status, 0, String(r.stderr));
  const got = JSON.parse(String(r.stdout).trim().split("\n").pop());
  assert.deepStrictEqual(got.argv, cmd.argv.slice(1), "every argument arrives exactly as in argv");
  assert.strictEqual(got.panel, cmd.env.MC_PANEL_RUN_ID, "the panel run id reaches the command");
}

test("the record command names this script by its absolute path", () => {
  const cmd = handoffInAwkwardFolder().record_command;
  assert.ok(path.isAbsolute(cmd.argv[1]) && fs.existsSync(cmd.argv[1]), cmd.argv[1]);
  assert.strictEqual(path.basename(cmd.argv[1]), "epsilon-runtime.js");
});

test("the POSIX record line runs as printed", (t) => {
  const probe = spawnSync("sh", ["-c", "exit 0"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return t.skip("no POSIX shell here");
  const cmd = handoffInAwkwardFolder().record_command;
  const q = `'${PRINTER.replace(/'/g, "'\\''")}'`;
  assert.ok(cmd.line.includes(" node "), cmd.line);
  expectRunsAsPrinted(spawnSync("sh", ["-c", cmd.line.replace(" node ", ` node ${q} `)], { encoding: "utf8", env: { ...process.env, MC_PANEL_RUN_ID: "" } }), cmd);
});

test("the PowerShell record line runs as printed and leaves no variable behind", (t) => {
  const shell = process.platform === "win32" ? "powershell" : "pwsh";
  const probe = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return t.skip("no PowerShell here");
  const cmd = handoffInAwkwardFolder().record_command;
  const q = `'${PRINTER.replace(/'/g, "''")}'`;
  assert.ok(cmd.line_powershell.includes("; node "), cmd.line_powershell);
  const line = cmd.line_powershell.replace("; node ", `; node ${q} `) + "; if ($env:MC_PANEL_RUN_ID) { exit 7 }";
  const env = { PATHEXT: ".COM;.EXE;.BAT;.CMD", ...process.env, MC_PANEL_RUN_ID: "" };
  expectRunsAsPrinted(spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", line], { encoding: "utf8", env }), cmd);
});

const WINDIR = process.env.SystemRoot || path.join("C:", "Windows");
function hermeticChildEnv(dir) {
  const bin = path.join(dir, "trap-bin");
  const log = path.join(dir, "launched.log");
  const home = path.join(dir, "home");
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  for (const name of ["claude", "codex", "agy", "gemini"]) {
    const q = String.fromCharCode(34);
    fs.writeFileSync(path.join(bin, name + ".cmd"), ["@echo off", "echo " + name + " %*>> " + q + log + q, "exit /b 3", ""].join(os.EOL));
    fs.writeFileSync(path.join(bin, name), ["#!/bin/sh", "echo " + name + " " + q + "$@" + q + " >> " + q + log + q, "exit 3", ""].join(String.fromCharCode(10)), { mode: 0o755 });
  }
  const sys = process.platform === "win32" ? path.join(WINDIR, "System32") : "/usr/bin" + path.delimiter + "/bin";
  const env = {
    PATH: [bin, path.dirname(process.execPath), sys].join(path.delimiter),
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData"), LOCALAPPDATA: path.join(home, "Local"),
    TMP: dir, TEMP: dir, TMPDIR: dir,
    CODEX_HOME: path.join(home, "no-codex"),
    CLAUDE_PROJECT_DIR: path.resolve(__dirname, "..", ".."),
  };
  if (process.platform === "win32") {
    env.SystemRoot = WINDIR;
    env.ComSpec = path.join(env.SystemRoot, "System32", "cmd.exe");
    env.PATHEXT = ".COM;.EXE;.BAT;.CMD";
  }
  return { env, log };
}

test("conduct --dispatch stops at a build step whose builders did not run, exits 1, and never reaches the gauntlet", () => {
  const script = path.join(__dirname, "epsilon-runtime.js");
  const comp = JSON.stringify({ unit_types: ["backend"], max_risk: "low", domains: [] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ert-cli-hermetic-"));
  try {
    const { env, log } = hermeticChildEnv(dir);
    const r = spawnSync(process.execPath, [script, "conduct", "--dispatch", "--step", "build", "--sprint", "SP-CLI-T5", "--composition", comp, "--json"], { encoding: "utf8", env });
    assert.strictEqual(r.status, 1, String(r.stderr));
    const out = JSON.parse(String(r.stdout));
    const steps = out.steps.map((s) => s.step);
    assert.strictEqual(steps[steps.length - 1], "build", "the run stops at the build step");
    assert.deepStrictEqual(steps, ["build"], "only the build step ran: no plan or design role, and no gauntlet");
    const build = out.steps[out.steps.length - 1];
    assert.ok(build.dispatched.length > 0 && build.dispatched.every((d) => d.spawned === false && d.recorded === false), "no builder was spawned or recorded");
    assert.ok(out.steps.every((st) => (st.dispatched || []).every((d) => d.spawned !== true)), "no step spawned anything");
    assert.ok(!fs.existsSync(log), "no lab CLI or agent program was started: " + (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : ""));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the trap programs would record a launch (the hermetic environment is not vacuous)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ert-cli-trap-"));
  try {
    const { env, log } = hermeticChildEnv(dir);
    const cmd = process.platform === "win32" ? [env.ComSpec, ["/c", "codex", "login", "status"]] : ["/bin/sh", ["-c", "codex login status"]];
    spawnSync(cmd[0], cmd[1], { env, encoding: "utf8" });
    assert.ok(fs.existsSync(log) && /codex/.test(fs.readFileSync(log, "utf8")), "a launch of a lab CLI leaves a line in the log");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed non-gauntlet spawn and a handed-off build halt; a handed-off plan does not", () => {
  const failed = { step: "build", dispatched: [{ role: "backend-builder", spawned: true, ok: false, recorded: true, exit_code: 2 }] };
  const handed = { step: "build", dispatched: [{ role: "backend-builder", spawned: false, ok: false, recorded: false, reason: "requires-orchestrator: x" }] };
  assert.strictEqual(rt.stepHalted(failed, true), true);
  assert.strictEqual(rt.stepHalted(handed, true), true);
  assert.strictEqual(rt.stepHalted({ ...handed, step: "plan" }, true), false);
  assert.strictEqual(rt.stepHalted({ step: "build" }, true), true, "no dispatched list fails closed");
  assert.strictEqual(rt.stepHalted(failed, false), false, "plan-only runs nothing");
});
