#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const WRAPPER = path.join(__dirname, "..", "dispatch-claude.js");

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.error(`  FAIL ${name}\n       ${e && e.message ? e.message : e}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || "assertion failed");
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "dispatch-claude-paths-"));
process.on("exit", () => {
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch {
  }
});

const marker = path.join(scratch, "started.marker");
const fake = path.join(scratch, "fake.js");
fs.writeFileSync(fake, `require("fs").writeFileSync(${JSON.stringify(marker)}, "x");process.stdout.write("ok");\n`);
const promptFile = path.join(scratch, "prompt.txt");
fs.writeFileSync(promptFile, "Build the thing per spec.\n");

let n = 0;
function run(args) {
  fs.rmSync(marker, { force: true });
  const ledger = path.join(scratch, `ledger-${++n}`);
  fs.mkdirSync(ledger);
  const res = spawnSync(process.execPath, [WRAPPER, "builder", ...args], {
    env: {
      ...process.env,
      DISPATCH_LEDGER_DIR: ledger,
      DISPATCH_CLAUDE_BIN: process.execPath,
      DISPATCH_CLAUDE_BIN_ARGS: JSON.stringify([fake]),
    },
    encoding: "utf8",
    timeout: 60000,
  });
  return { res, ledger };
}
function refused({ res, ledger }) {
  assert(res.status === 2, `expected exit 2, got ${res.status}: ${(res.stderr || "").slice(0, 300)}`);
  assert((res.stderr || "").includes("a network path is refused"), `missing refusal text: ${(res.stderr || "").slice(0, 300)}`);
  assert(!fs.existsSync(marker), "the builder binary was started");
  assert(!fs.existsSync(path.join(ledger, "dispatch-completions.jsonl")), "a record was written");
}

test("control: a local prompt file starts the fake binary", () => {
  const { res } = run([promptFile, "-w"]);
  assert(res.status === 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
  assert(fs.existsSync(marker), "marker absent in the control run");
});

const FORMS = {
  "UNC": "\\\\host.invalid\\share\\x",
  "//host": "//host.invalid/share/x",
  "\\\\?\\": "\\\\?\\" + promptFile,
  "\\\\.\\": "\\\\.\\" + promptFile,
};
for (const [label, value] of Object.entries(FORMS)) {
  test(`prompt-file argument, ${label} form: refused`, () => refused(run([value, "-w"])));
  test(`--worktree value, ${label} form: refused`, () => refused(run([promptFile, "-w", "--worktree", value])));
}
test("a later --worktree value that is a network path is refused too", () =>
  refused(run([promptFile, "-w", "--worktree", scratch, "--worktree", "//host.invalid/share"])));

console.log(`\ndispatch-claude-paths.test.js — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
