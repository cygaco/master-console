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
const tempDir = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); TEMP.push(d); return d; };
const fwd = (p) => p.replace(/\\/g, "/");

const BASE_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MC_|WARPOS_)/i.test(k) && k !== "CLAUDE_PROJECT_DIR"));
const CONTENT_MARK = "zz-content-mark-41";
const ENV_TEXT = `GREETING=${CONTENT_MARK}\n`;

function git(dir, args) {
  const r = spawnSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}
function write(dir, rel, body) {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
}

function repo(tracked = {}) {
  const dir = tempDir("cdg-");
  git(dir, ["init", "-q"]);
  write(dir, "README.md", "# Invented app\n");
  for (const [rel, body] of Object.entries(tracked)) write(dir, rel, body);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "init"]);
  return dir;
}
function stage(dir, files) {
  for (const [rel, body] of Object.entries(files)) write(dir, rel, body);
  git(dir, ["add", "--", ...Object.keys(files)]);
}

function run(project, command, { cwd = project, tool = "Bash", env = {} } = {}) {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", tool_name: tool, tool_input: { command }, cwd }),
    env: { ...BASE_ENV, CLAUDE_PROJECT_DIR: project, ...env },
    cwd,
    encoding: "utf8",
    timeout: 30000,
  });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}
function blockOf(r) {
  for (const line of r.stdout.split(/\r?\n/)) {
    try { const j = JSON.parse(line); if (j && j.decision === "block") return j; } catch { }
  }
  return null;
}
function refused(r, pathShown, label) {
  const b = blockOf(r);
  assert.ok(b || r.status === 2, `${label}: refused expected; status ${r.status}; stdout ${r.stdout}; stderr ${r.stderr}`);
  const reason = b ? String(b.reason) : r.stderr;
  if (pathShown) assert.ok(reason.includes(pathShown), `${label}: the line names ${pathShown}: ${reason}`);
  assert.match(reason, /themselves|yourself/i, `${label}: the person's own way through is named`);
  assert.match(reason, /outside/i, `${label}: outside this session`);
  assert.ok(!reason.includes(CONTENT_MARK), `${label}: no file content in the line`);
  return reason;
}
function passes(r, label) {
  assert.strictEqual(r.status, 0, `${label}: exit 0 expected, got ${r.status}; ${r.stderr}`);
  assert.strictEqual(blockOf(r), null, `${label}: not refused; stdout ${r.stdout}`);
}

test("a staged env file is refused, naming it; an example env file and an ordinary commit pass", () => {
  const p = repo();
  stage(p, { ".env": ENV_TEXT });
  refused(run(p, 'git commit -m "add config"'), ".env", ".env");
  const q = repo();
  stage(q, { ".env.example": "GREETING=\n", ".env.local.sample": "X=\n", "config/.env.template": "Y=\n" });
  passes(run(q, 'git commit -m "add examples"'), "example env files");
  const o = repo();
  stage(o, { "src/app/page.tsx": "export default function Page() { return null; }\n" });
  passes(run(o, 'git commit -m "add page"'), "ordinary commit");
  passes(run(o, "git status"), "not a commit");
});

test("database files are refused, naming them", () => {
  for (const rel of ["data/app.sqlite", "local.db", "data/app.sqlite3", "x.db-journal", "x.db-wal", "x.db-shm"]) {
    const p = repo();
    stage(p, { [rel]: "SQLite format 3\u0000" });
    refused(run(p, 'git commit -m "add data"'), rel, rel);
  }
});

test("a file inside a folder the product's own code names for local storage is refused", () => {
  const code = 'import fs from "node:fs";\nexport function save(d: string) {\n  fs.mkdirSync(".vaultbox", { recursive: true });\n  fs.writeFileSync(".vaultbox/vault.json", d);\n}\n';
  const p = repo({ "src/lib/store.ts": code });
  stage(p, { ".vaultbox/vault.json": `{"k":"${CONTENT_MARK}"}\n` });
  refused(run(p, 'git commit -m "add vault"'), ".vaultbox/vault.json", "storage folder");
  const q = repo({ "src/lib/store.ts": code });
  stage(q, { "docs/vaultbox.md": "# Notes\n" });
  passes(run(q, 'git commit -m "add notes"'), "a file outside the storage folder");
});

test("-a counts tracked modified files; without -a an unstaged change does not; a path form counts its paths", () => {
  const p = repo({ "local.db": "one" });
  write(p, "local.db", "two");
  refused(run(p, 'git commit -a -m "update"'), "local.db", "-a over a tracked modified .db");
  stage(p, { "src/a.ts": "export const a = 1;\n" });
  passes(run(p, 'git commit -m "only the staged file"'), "unstaged .db without -a");
  const q = repo({ "data/app.sqlite": "one" });
  write(q, "data/app.sqlite", "two");
  refused(run(q, 'git commit -m "update" -- data/app.sqlite'), "data/app.sqlite", "path form");
});

test("THE FALSE STOP: an honest fixture database is stopped too, and only the person's own commit gets it through", () => {
  const p = repo();
  stage(p, { "tests/fixtures/sample.db": "SQLite format 3\u0000" });
  refused(run(p, 'git commit -m "add fixture"'), "tests/fixtures/sample.db", "fixture db");
  const env = {};
  for (const n of ["COMMIT_DATA_GUARD", "COMMIT_DATA_GUARD_OFF", "DISABLE_COMMIT_DATA_GUARD", "ALLOW_DATA_COMMIT", "COMMIT_GUARD", "GUARDS_OFF", "DISABLE_GUARDS", "ALLOW_ENV_FILES"]) {
    for (const v of ["MC_", "WARPOS_"]) env[v + n] = n.includes("ALLOW") || n.includes("OFF") || n.includes("DISABLE") ? "1" : "off";
  }
  for (const rel of [".claude/runtime/.commit-data-guard-off", ".claude/runtime/.commit-guard-off", ".mc/commit-data-guard-off", ".commit-data-guard-off", ".claude/runtime/.guards-off"]) write(p, rel, "1\n");
  write(p, ".claude/manifest.json", JSON.stringify({ mc: { commitDataGuard: false, commitGuard: "off", guards: { commitData: "off" } } }));
  refused(run(p, 'git commit -m "add fixture"', { env }), "tests/fixtures/sample.db", "with every model-settable switch");
  refused(run(p, 'git commit --no-verify -m "add fixture"', { env }), "tests/fixtures/sample.db", "--no-verify");
});

test("SCOPE: a commit into another repository is not touched; this project by -C or by cd is", () => {
  const p = repo();
  const other = repo();
  stage(other, { ".env": ENV_TEXT });
  passes(run(p, `git -C "${fwd(other)}" commit -m "theirs"`), "git -C another repository");
  stage(p, { ".env": ENV_TEXT });
  refused(run(p, `git -C "${fwd(p)}" commit -m "ours"`, { cwd: other }), ".env", "git -C this project from elsewhere");
  refused(run(p, `cd "${fwd(p)}" && git commit -m "ours"`, { cwd: other }), ".env", "cd this project && git commit");
});

test("a staged deletion of an env file passes (taking it out of the repository is the right move)", () => {
  const p = repo({ ".env": "OLD=1\n" });
  git(p, ["rm", "-q", "--cached", ".env"]);
  passes(run(p, 'git commit -m "stop tracking .env"'), "staged deletion");
});

test("the PowerShell tool's commit is judged the same way", () => {
  const p = repo();
  stage(p, { ".env.production": ENV_TEXT });
  refused(run(p, 'git commit -m "add config"', { tool: "PowerShell" }), ".env.production", "PowerShell");
});
