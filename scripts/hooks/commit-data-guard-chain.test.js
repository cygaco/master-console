"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const HOOK = path.join(__dirname, "commit-data-guard.js");
const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
const BASE_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MC_|WARPOS_)/i.test(k) && k !== "CLAUDE_PROJECT_DIR"));
const fwd = (p) => p.replace(/\\/g, "/");

function git(dir, args) {
  const r = spawnSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, r.stderr);
}
function repo(staged) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cdgc-"));
  TEMP.push(dir);
  git(dir, ["init", "-q"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# Invented app\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "init"]);
  for (const [rel, body] of Object.entries(staged)) { fs.writeFileSync(path.join(dir, rel), body); git(dir, ["add", "--", rel]); }
  return dir;
}
function block(project, command, cwd) {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Bash", tool_input: { command }, cwd }),
    env: { ...BASE_ENV, CLAUDE_PROJECT_DIR: project }, cwd, encoding: "utf8", timeout: 30000,
  });
  for (const line of String(r.stdout || "").split(/\r?\n/)) {
    try { const j = JSON.parse(line); if (j && j.decision === "block") return String(j.reason); } catch { }
  }
  return null;
}

test("an assignment after && does not outlive its chain", () => {
  const p = repo({ ".env": "GREETING=hello\n" });
  const other = repo({});
  const cwd = p;
  for (const cmd of [
    `W=${fwd(p)}; false && W=${fwd(other)}; git -C "$W" commit -m "x"`,
    `false && W=${fwd(other)}; git -C "$W" commit -m "x"`,
    `W=${fwd(p)}; test -d /nowhere && W=${fwd(other)}\ngit -C "$W" commit -m "x"`,
  ]) {
    const r = block(p, cmd, cwd);
    assert.ok(r, `refused, never read as the other repository: ${cmd}`);
  }
});

test("inside its own && chain the assignment is read", () => {
  const p = repo({ ".env": "GREETING=hello\n" });
  const other = repo({ ".env": "GREETING=hello\n" });
  const r1 = block(p, `cd "${fwd(p)}" && W=${fwd(p)} && git -C "$W" commit -m "x"`, p);
  assert.ok(r1 && r1.includes(".env") && !/cannot be told/.test(r1), `this project, judged: ${r1}`);
  const r2 = block(p, `cd "${fwd(p)}" && W=${fwd(other)} && git -C "$W" commit -m "x"`, p);
  assert.strictEqual(r2, null, `another repository, untouched: ${r2}`);
});
