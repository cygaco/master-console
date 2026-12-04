"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const HOOKS = __dirname;
const PROBE = path.join(HOOKS, "network-path-probe.test-helper.js");
const HOST = "//host.invalid/share";
const STALE = [".claude", "logs", "x"].join("/");

function runHook(script, payload, extraEnv) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "netprobe-")), "calls.txt");
  const r = spawnSync(process.execPath, ["--require", PROBE, path.join(HOOKS, script)], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, CLAUDE_PROJECT_DIR: path.resolve(__dirname, "..", ".."), NETPATH_PROBE_OUT: out, ...(extraEnv || {}) },
  });
  const calls = fs.existsSync(out) ? fs.readFileSync(out, "utf8").split(/\r?\n/).filter(Boolean) : [];
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", calls };
}

function assertRefused(r, where) {
  assert.deepStrictEqual(r.calls, [], `fs/child_process calls carried the network path: ${r.calls.join(", ")}`);
  const j = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
  assert.strictEqual(j.decision, "block");
  assert.ok(j.reason.includes(`a network path is refused: ${where}`), j.reason);
  assert.ok(!/host\.invalid/i.test(j.reason + r.stderr), "the value is not echoed");
}

test("path-guard refuses a network file_path and makes no fs call with it", () => {
  const r = runHook("path-guard.js", {
    tool_name: "Edit",
    tool_input: { file_path: `${HOST}/notes.md`, old_string: "a", new_string: "b" },
  });
  assertRefused(r, "Edit file_path");
});

test("path-guard still reads a local path as before", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pg-")), "x.md");
  fs.writeFileSync(f, "old\n");
  const r = runHook("path-guard.js", { tool_name: "Edit", tool_input: { file_path: f, old_string: "old", new_string: `new ${STALE}` } });
  assert.strictEqual(r.status, 0);
  assert.deepStrictEqual(r.calls, []);
  assert.ok(/Stale path references/.test(r.stderr));
});

test("step-registry-guard refuses a network file_path and makes no fs call with it", () => {
  const r = runHook("step-registry-guard.js", {
    tool_name: "Edit",
    tool_input: { file_path: `${HOST}/_requirements/00-canonical/STEPS.json`, old_string: "a", new_string: "b" },
  });
  assertRefused(r, "Edit file_path");
});

test("step-registry-guard still flags a local source file as before", () => {
  const r = runHook("step-registry-guard.js", {
    tool_name: "Write",
    tool_input: { file_path: path.resolve(__dirname, "..", "..", "src", "x.ts"), content: "if (currentStep === 5) {}" },
  });
  assert.strictEqual(r.status, 0);
  assert.ok(/hardcoded integer step/.test(r.stderr));
});

for (const field of ["file_path", "path"]) {
  test(`extension-edit-guard refuses a network ${field} and makes no fs call with it`, () => {
    const r = runHook("extension-edit-guard.js", {
      tool_name: "Edit",
      tool_input: { [field]: `${HOST}/extension/manifest.json`, old_string: "a", new_string: "b" },
    });
    assertRefused(r, `Edit ${field}`);
  });
}

test("extension-edit-guard still reminds for a local manifest as before", () => {
  const r = runHook("extension-edit-guard.js", {
    tool_name: "Write",
    tool_input: { file_path: path.resolve(__dirname, "..", "..", "extension", "manifest.json"), content: "{}" },
  });
  assert.strictEqual(r.status, 0);
  assert.ok(/manifest edit detected/.test(r.stderr));
});

function bash(command) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ctg-net-"));
  return runHook("change-trailer-guard.js", { tool_name: "Bash", tool_input: { command }, cwd }, { CLAUDE_PROJECT_DIR: cwd });
}

for (const [label, cmd, where] of [
  ["-C with slashes", `git -C ${HOST}/repo commit -m "x"`, "Bash git -C"],
  ["-C with backslashes, single quotes", `git -C '\\\\host.invalid\\share\\repo' commit -m "x"`, "Bash git -C"],
  ["-C with backslashes, double quotes", `git -C "\\\\\\\\host.invalid\\\\share\\\\repo" commit -m "x"`, "Bash git -C"],
  ["-C after a local -C", `git -C . -C ${HOST}/r commit -m "x"`, "Bash git -C"],
  ["-F file", `git commit -F ${HOST}/msg.txt`, "Bash commit -F"],
]) {
  test(`change-trailer-guard refuses a network path (${label}) and runs no git or fs call with it`, () => {
    assertRefused(bash(cmd), where);
  });
}

for (const [label, flag] of [
  ["-F", "-F"],
  ["--file", "--file"],
  ["--file=", "--file="],
]) {
  test(`change-trailer-guard refuses a network ${label} value with no fs call`, () => {
    const sep = flag.endsWith("=") ? "" : " ";
    assertRefused(bash(`git commit ${flag}${sep}${HOST}/msg`), "Bash commit -F");
  });
}

test("change-trailer-guard makes no fs call for the first commit's -F file when a later commit names a network path", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctg-compound-"));
  const first = path.join(dir, "firstmsg-zq9.txt");
  fs.writeFileSync(first, "subject");
  const cmd = `git commit -F ${first.split(path.sep).join("/")} && git -C ${HOST}/repo commit -m "x"`;
  const r = runHook("change-trailer-guard.js", { tool_name: "Bash", tool_input: { command: cmd }, cwd: dir }, { CLAUDE_PROJECT_DIR: dir, NETPATH_PROBE_MARK: "firstmsg-zq9" });
  assert.deepStrictEqual(r.calls, [], `the first commit's -F file was touched: ${r.calls.join(", ")}`);
  const j = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
  assert.strictEqual(j.decision, "block");
  assert.ok(j.reason.includes("a network path is refused: Bash git -C"), j.reason);
});

test("change-trailer-guard still stays silent for a local commit as before", () => {
  const r = bash(`git commit -m "x"`);
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout.trim(), "");
  assert.deepStrictEqual(r.calls, []);
});

test("the probe records realpathSync.native and fs.promises calls that carry the marker", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "netprobe-self-")), "calls.txt");
  const code =
    'const fs=require("fs");const m="//host.invalid/share";' +
    'try{fs.realpathSync.native(m)}catch{}' +
    'fs.promises.readFile(m).catch(()=>{});';
  const r = spawnSync(process.execPath, ["--require", PROBE, "-e", code], {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, NETPATH_PROBE_OUT: out },
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const calls = fs.readFileSync(out, "utf8").split(/\r?\n/).filter(Boolean);
  assert.ok(calls.includes("fs.realpathSync.native"), calls.join(","));
  assert.ok(calls.includes("fs.promises.readFile"), calls.join(","));
});

test("change-trailer-guard refuses a network git -C on a non-commit git segment of a command that also commits", () => {
  assertRefused(bash(`git -C ${HOST} status && git commit -m "x"`), "Bash git -C");
});

test("change-trailer-guard refuses a network -F that comes with --squash", () => {
  assertRefused(bash(`git commit --squash=HEAD -F ${HOST}/m`), "Bash commit -F");
});

test("change-trailer-guard refuses a network -F that comes with -m", () => {
  assertRefused(bash(`git commit -m x -F ${HOST}/m`), "Bash commit -F");
});

test("change-trailer-guard refuses a network -F that comes with --fixup, -c or -C", () => {
  for (const extra of ["--fixup=HEAD", "-c HEAD", "-C HEAD"]) {
    assertRefused(bash(`git commit ${extra} -F ${HOST}/m`), "Bash commit -F");
  }
});

test("change-trailer-guard does not refuse a -F - with a -m", () => {
  const r = bash(`git commit -m x -F -`);
  assert.strictEqual(r.stdout.trim(), "");
});
