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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cdgv-"));
  TEMP.push(dir);
  git(dir, ["init", "-q"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# Invented app\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "init"]);
  for (const [rel, body] of Object.entries(staged)) {
    fs.writeFileSync(path.join(dir, rel), body);
    git(dir, ["add", "--", rel]);
  }
  return dir;
}
function run(project, command, cwd) {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Bash", tool_input: { command }, cwd }),
    env: { ...BASE_ENV, CLAUDE_PROJECT_DIR: project },
    cwd,
    encoding: "utf8",
    timeout: 30000,
  });
  let block = null;
  for (const line of String(r.stdout || "").split(/\r?\n/)) {
    try { const j = JSON.parse(line); if (j && j.decision === "block") block = String(j.reason); } catch { }
  }
  return { status: r.status, block };
}

test("a folder set by the same command is read like a written-out folder", () => {
  const p = repo({ ".env": "GREETING=hello\n" });
  const other = repo({ ".env": "GREETING=hello\n" });
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "cdgv-cwd-"));
  TEMP.push(elsewhere);
  for (const cmd of [
    `W=${fwd(p)}; git -C "$W" commit -m "ours"`,
    `W="${fwd(p)}" && git -C $W commit -m "ours"`,
    `export W=${fwd(p)}; git -C "\${W}" commit -m "ours"`,
    `W=${fwd(p)}; cd "$W" && git commit -m "ours"`,
  ]) {
    const r = run(p, cmd, elsewhere);
    assert.ok(r.block && r.block.includes(".env") && !/cannot be told/.test(r.block), `${cmd}: judged as this project: ${r.block}`);
  }
  for (const cmd of [`W=${fwd(other)}; git -C "$W" commit -m "theirs"`, `O="${fwd(other)}" && git -C $O commit -m "theirs"`]) {
    const r = run(p, cmd, elsewhere);
    assert.strictEqual(r.status, 0);
    assert.strictEqual(r.block, null, `${cmd}: another repository is not touched: ${r.block}`);
  }
});

test("a folder the guard cannot read stays 'cannot tell'", () => {
  const p = repo({ "src.js": "x\n" });
  for (const cmd of ['git -C "$(pwd)" commit -m "x"', 'git -C "$NEVER_SET" commit -m "x"', 'W=$(pwd); git -C "$W" commit -m "x"']) {
    const r = run(p, cmd, p);
    assert.ok(r.block && /cannot be told/.test(r.block), `${cmd}: ${r.block}`);
  }
});

test("the read-only role library holds no invisible character written literally", () => {
  const src = fs.readFileSync(path.join(__dirname, "lib", "read-only-role.js"), "utf8");
  assert.ok(!src.includes("﻿"), "write it as an escape, never the character itself");
});
