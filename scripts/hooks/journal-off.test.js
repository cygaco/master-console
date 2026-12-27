#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync, spawnSync } = require("child_process");
const test = require("node:test");

const H = __dirname;
const NODE = process.execPath;

function sh(cmd, cwd) {
  return execSync(cmd, { cwd, stdio: ["pipe", "pipe", "pipe"] }).toString().trim();
}
function mkRepo(t, mc) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jo-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  sh("git init -q", dir);
  sh("git config user.email t@example.com", dir);
  sh("git config user.name t", dir);
  fs.mkdirSync(path.join(dir, ".claude", "runtime"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".claude", "manifest.json"), JSON.stringify({ mc }));
  fs.writeFileSync(path.join(dir, "seed.txt"), "seed\n");
  sh("git add seed.txt", dir);
  sh("git commit -q -m seed", dir);
  return dir;
}
function run(script, repo, event, extraEnv = {}) {
  return spawnSync(NODE, [path.join(H, script)], {
    input: JSON.stringify(event),
    env: { ...process.env, CLAUDE_PROJECT_DIR: repo, ...extraEnv },
    encoding: "utf8",
    timeout: 30000,
  });
}
function files(dir) {
  const out = [];
  (function walk(d) {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out.push(f);
    }
  })(dir);
  return out;
}
function eventsText(repo) {
  return files(path.join(repo, ".claude")).filter((f) => f.endsWith(".jsonl")).map((f) => fs.readFileSync(f, "utf8")).join("\n");
}

for (const [label, mc, writes] of [["off", { journal: "off" }, false], ["absent", {}, true], ["on", { journal: "on" }, true]]) {
  test(`prompt-logger: journal ${label} ${writes ? "records the prompt" : "writes no prompt line"}`, (t) => {
    const repo = mkRepo(t, mc);
    run("prompt-logger.js", repo, { prompt: "unique-prompt-marker hello" });
    assert.strictEqual(eventsText(repo).includes("unique-prompt-marker"), writes);
  });

  test(`session-tracker: journal ${label} ${writes ? "records the tool line and a checkpoint" : "writes no tool line, plan copy or checkpoint"}`, (t) => {
    const repo = mkRepo(t, mc);
    const planFile = path.join(repo, ".claude", "runtime", "plans", "p.md");
    run("session-tracker.js", repo, { tool_name: "Write", tool_input: { file_path: planFile, content: "plan-marker" }, tool_response: {} });
    assert.strictEqual(eventsText(repo).includes("\"tool\""), writes);
    assert.strictEqual(eventsText(repo).includes("plan-marker"), writes);
    assert.strictEqual(fs.existsSync(path.join(repo, ".claude", "runtime", ".session-checkpoint.json")), writes);
    assert.strictEqual(files(path.join(repo, ".claude")).some((f) => f.includes("archive")), writes);
  });

  test(`compact-saver: journal ${label} ${writes ? "keeps the compaction summary" : "writes no summary"}`, (t) => {
    const repo = mkRepo(t, mc);
    run("compact-saver.js", repo, { tool_response: { summary: "summary-marker" } });
    const found = files(path.join(repo, ".claude")).some((f) => fs.readFileSync(f, "utf8").includes("summary-marker"));
    assert.strictEqual(found, writes);
  });

  test(`handoff-live: journal ${label} ${writes ? "writes the live snapshot" : "writes no live snapshot"}`, (t) => {
    const repo = mkRepo(t, mc);
    run("handoff-live.js", repo, { session_id: "s1", hook_event_name: "Stop" });
    const live = files(path.join(repo, ".claude", "runtime")).filter((f) => path.basename(f).startsWith("handoff-live-"));
    assert.strictEqual(live.length > 0, writes);
  });

  test(`session-stop: journal ${label} ${writes ? "writes the handoff" : "writes no handoff and no retro reminder"}`, (t) => {
    const repo = mkRepo(t, { ...mc, sessionClipboard: false });
    const r = run("session-stop.js", repo, { hook_event_name: "SessionEnd" });
    const handoffs = files(path.join(repo, ".claude")).filter((f) => /handoff/.test(path.basename(f)) && f.endsWith(".md"));
    assert.strictEqual(handoffs.length > 0, writes, r.stderr);
    if (!writes) {
      assert.ok(!/retro/i.test(r.stderr));
      assert.ok(!eventsText(repo).includes("inbox"));
    }
  });
}

test("secret guard still refuses a planted secret with the journal off", (t) => {
  const repo = mkRepo(t, { journal: "off" });
  const r = run("secret-guard.js", repo, {
    tool_name: "Write",
    tool_input: { file_path: path.join(repo, "src", "config.js"), content: "const key = 'sk-abcdefghijklmnopqrstuvwxyz0123456789';" },
  });
  assert.notStrictEqual(r.status, 0, "guard must block");
});

function stubPath(t, withClip) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jo-path-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (withClip) {
    if (process.platform === "win32") fs.writeFileSync(path.join(dir, "clip.cmd"), "@echo off\r\nmore >nul\r\n");
    else for (const n of ["pbcopy", "xclip"]) { fs.writeFileSync(path.join(dir, n), "#!/bin/sh\nwhile IFS= read -r _line; do :; done\nexit 0\n"); fs.chmodSync(path.join(dir, n), 0o755); }
  }
  return withClip && process.platform === "win32" ? dir + path.delimiter + path.join(process.env.SystemRoot || "C:\Windows", "System32") : dir;
}
test("session-stop: copy fails -> no 'copied' claim", (t) => {
  const repo = mkRepo(t, {});
  const r = run("session-stop.js", repo, { hook_event_name: "SessionEnd" }, { PATH: stubPath(t, false) });
  assert.ok(/saved/.test(r.stderr), r.stderr);
  assert.ok(!/copied/.test(r.stderr), r.stderr);
});
test("session-stop: copy works -> says copied (stubbed tool, never the real clipboard)", (t) => {
  const repo = mkRepo(t, {});
  const r = run("session-stop.js", repo, { hook_event_name: "SessionEnd" }, { PATH: stubPath(t, true) });
  assert.ok(/saved \+ copied to clipboard/.test(r.stderr), r.stderr);
});
test("session-stop: sessionClipboard false -> no copy, says saved", (t) => {
  const repo = mkRepo(t, { sessionClipboard: false });
  const r = run("session-stop.js", repo, { hook_event_name: "SessionEnd" }, { PATH: stubPath(t, true) });
  assert.ok(/saved/.test(r.stderr) && !/copied/.test(r.stderr), r.stderr);
});

test("handoff-live prints the on-main line once per landed unit", (t) => {
  const repo = mkRepo(t, {});
  const origin = fs.mkdtempSync(path.join(os.tmpdir(), "jo-origin-"));
  t.after(() => fs.rmSync(origin, { recursive: true, force: true }));
  sh("git init -q --bare", origin);
  sh("git branch -M main", repo);
  sh(`git remote add origin "${origin.replace(/\\/g, "/")}"`, repo);
  sh("git push -q origin main", repo);
  sh("git rev-parse HEAD > .claude/.session-start-commit", repo);
  const stop = () => run("handoff-live.js", repo, { session_id: "sess-1", hook_event_name: "Stop" }).stdout;
  const commit = (n) => { fs.writeFileSync(path.join(repo, n), n); sh(`git add ${n}`, repo); sh(`git commit -q -m ${n}`, repo); };

  commit("a.txt");
  assert.strictEqual(stop(), "", "no line before the push");
  sh("git push -q origin main", repo);
  const out = stop();
  const msg = JSON.parse(out).systemMessage;
  assert.ok(msg.includes("This work is on main") && msg.includes("/session:end --full"), msg);
  assert.strictEqual(stop(), "", "none on the next Stop");
  commit("b.txt");
  assert.strictEqual(stop(), "", "not again before the second push");
  sh("git push -q origin main", repo);
  assert.ok(stop().includes("This work is on main"), "again after a second landed commit");
});
test("on-main line is silent without an origin", (t) => {
  const repo = mkRepo(t, {});
  assert.strictEqual(run("handoff-live.js", repo, { session_id: "s2", hook_event_name: "Stop" }).stdout, "");
});
test("a tag named origin/main at HEAD does not trigger the on-main line", (t) => {
  const repo = mkRepo(t, {});
  sh("git rev-parse HEAD > .claude/.session-start-commit", repo);
  fs.writeFileSync(path.join(repo, "c.txt"), "c");
  sh("git add c.txt", repo);
  sh("git commit -q -m c", repo);
  sh("git tag origin/main HEAD", repo);
  assert.strictEqual(run("handoff-live.js", repo, { session_id: "sess-tag", hook_event_name: "Stop" }).stdout, "");
});
test("a tag literally named refs/remotes/origin/main at HEAD, with no remote-tracking ref, gives no line", (t) => {
  const repo = mkRepo(t, {});
  sh("git rev-parse HEAD > .claude/.session-start-commit", repo);
  fs.writeFileSync(path.join(repo, "d.txt"), "d");
  sh("git add d.txt", repo);
  sh("git commit -q -m d", repo);
  sh("git tag refs/remotes/origin/main HEAD", repo);
  assert.strictEqual(run("handoff-live.js", repo, { session_id: "sess-tag2", hook_event_name: "Stop" }).stdout, "");
});
test("session-stop: a non-boolean sessionClipboard still copies; only false stops it", (t) => {
  for (const v of ["false", 0, null, "no"]) {
    const repo = mkRepo(t, { sessionClipboard: v });
    const r = run("session-stop.js", repo, { hook_event_name: "SessionEnd" }, { PATH: stubPath(t, true) });
    assert.ok(/saved \+ copied to clipboard/.test(r.stderr), `${JSON.stringify(v)}: ${r.stderr}`);
  }
});
