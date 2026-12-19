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

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cdgl-"));
  TEMP.push(dir);
  const git = (args) => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    assert.strictEqual(r.status, 0, r.stderr);
  };
  git(["init", "-q"]);
  fs.writeFileSync(path.join(dir, ".env"), "GREETING=hello\n");
  git(["add", "--", ".env"]);
  return dir;
}
function block(project, command, tool = "Bash") {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", tool_name: tool, tool_input: { command }, cwd: project }),
    env: { ...BASE_ENV, CLAUDE_PROJECT_DIR: project },
    cwd: project,
    encoding: "utf8",
    timeout: 30000,
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.trim() ? String(JSON.parse(r.stdout).reason) : null;
}

test("a value that cannot be relied on stays 'cannot tell'", () => {
  const p = repo();
  const o = fwd(repo());
  const commit = 'git -C "$W" commit -m "x"';
  for (const cmd of [
    `W=${o}/$(basename x); ${commit}`,
    `W="${o}/$(basename x)"; ${commit}`,
    `W=${o}*; ${commit}`,
    `W='$HOME/x'; ${commit}`,
    `false || W=${o}; ${commit}`,
    `false ||\nW=${o}; ${commit}`,
    `if false; then W=${o}; fi; ${commit}`,
    `false && { W=${o}; }; ${commit}`,
    `(W=${o}); ${commit}`,
    `echo x | W=${o}; ${commit}`,
    `W=${o} true; ${commit}`,
    `W=${o}; unset W; ${commit}`,
    `W=${o}; read W; ${commit}`,
    `W=${o}; W+=x; ${commit}`,
    `W=${o}; bash -c '${commit}'`,
    `W=${o}; git -C "$W/$(basename x)" commit -m "x"`,
  ]) {
    const reason = block(p, cmd);
    assert.ok(reason && /cannot be told/.test(reason), `${cmd}: ${reason}`);
  }
});

test("a plain value is read whatever else the command holds", () => {
  const p = repo();
  const o = fwd(repo());
  const message = "\"$(cat <<'EOF'\nsubject\n\nbody\nEOF\n)\"";
  for (const cmd of [
    `W=${o}; git -C "$W" add -A && git -C "$W" commit -m ${message}`,
    `W="${o}"\ngit -C "$W" commit -m ${message}`,
    `A=${o}; export B="$A"; cd "$B" && git commit -m "x"`,
    `W=${o}; eval 'git -C "$W" commit -m x'`,
  ]) assert.strictEqual(block(p, cmd), null, cmd);
  assert.match(String(block(p, `W=${fwd(p)}; git -C "$W"/. commit -m "x"`)), /\.env/);
});

test("PowerShell text is not read as setting a variable", () => {
  const p = repo();
  assert.match(String(block(p, `W=${fwd(repo())}; git -C "$W" commit -m "x"`, "PowerShell")), /cannot be told/);
});
