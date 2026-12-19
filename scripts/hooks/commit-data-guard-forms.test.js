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

const BASE_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "CLAUDE_PROJECT_DIR"));

function git(dir, args) {
  const r = spawnSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
}
function write(dir, rel, body) {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
}
function repo({ commit = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cdgf-"));
  TEMP.push(dir);
  git(dir, ["init", "-q"]);
  write(dir, "README.md", "# Invented app\n");
  if (commit) {
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "init"]);
  }
  return dir;
}
function refusal(project, command, tool = "Bash") {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ tool_name: tool, tool_input: { command }, cwd: project }),
    env: { ...BASE_ENV, CLAUDE_PROJECT_DIR: project },
    cwd: project,
    encoding: "utf8",
    timeout: 30000,
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout).reason : null;
}

test("ordinary commit forms pass", () => {
  const p = repo();
  write(p, "src/a.ts", "export const a = 1;\n");
  write(p, "sub/b.txt", "b\n");
  git(p, ["add", "src/a.ts"]);
  const bash = [
    'git commit -m "add a"',
    'git add -A && git commit -m "add all"',
    'git add . && git commit -qm "x" 2>&1 | tail -3',
    'git add src/a.ts sub/b.txt; git commit -m "two"',
    'cd sub && git add b.txt && git commit -m "b"',
    'git add sub/b.txt && git commit -m "b" sub/b.txt',
    "git commit -m \"$(cat <<'EOF'\nsubject\n\nbody\nEOF\n)\"",
    "git commit -F - <<'EOF'\nsubject\nEOF",
    'git checkout -b topic && git commit -m "x"',
    'git status && git diff --cached --stat && git commit --allow-empty -m "x" > out.log',
    'git commit -m "$MESSAGE"',
    'echo "git commit"',
    "git log --grep commit",
  ];
  for (const c of bash) assert.strictEqual(refusal(p, c), null, c);
  const ps = ['git commit -m "add a"', 'git add .; git commit -m "add config"', "git commit -m @'\nsubject line\n\nbody\n'@", 'git add -A; if ($?) { git commit -m "x" }'];
  for (const c of ps) assert.strictEqual(refusal(p, c, "PowerShell"), null, c);
});

test("a repository with no commit yet", () => {
  const p = repo({ commit: false });
  write(p, ".env", "A=1\n");
  assert.match(refusal(p, 'git add -A && git commit -m "first"'), /\.env/);
});

test("staging and committing in one command is judged before either runs", () => {
  const p = repo();
  write(p, ".env", "A=1\n");
  write(p, "data/app.db", "x");
  for (const c of ['git add .env && git commit -m "x"', 'git add -A && git commit -m "x"', 'git add .; git commit -m "x"', 'git add data && git commit -m "x"', 'bash -c \'git add -A && git commit -m "x"\'']) {
    assert.match(String(refusal(p, c)), /env file or local data/, c);
  }
  assert.match(String(refusal(p, 'git add .env; git commit -m "x"', "PowerShell")), /\.env/);
  assert.strictEqual(refusal(p, 'git commit --allow-empty -m "x"'), null);
  assert.strictEqual(refusal(p, 'git add README.md && git commit --allow-empty -m "x"'), null);
  assert.strictEqual(refusal(p, 'git commit -a --allow-empty -m "x"'), null);
});

test("a form whose contents cannot be told is refused with the way to commit instead", () => {
  const p = repo();
  for (const c of [
    "git commit -p",
    "git commit --interactive",
    "git commit --pathspec-from-file=list.txt",
    'git commit -m "x" "$FILE"',
    'git commit -m "x" no-such-file.txt',
    'git add "$FILE" && git commit -m "x"',
    'git add not-made-yet.txt && git commit -m "x"',
    'git mv README.md NOTES.md && git commit -m "x"',
    'git stash pop && git commit -m "x"',
    'git reset --soft HEAD~1 && git commit -m "x"',
    'git --git-dir=.git commit -m "x"',
    "git -c core.excludesFile=x commit -m m",
    "git -c user.name=x commit --amend --no-edit",
    "git --config-env=a=B commit -m m",
    "GIT_CONFIG_COUNT=1 git commit -m m",
    "git --literal-pathspecs commit -m m",
    'GIT_INDEX_FILE=other git commit -m "x"',
    'cd "$SOMEWHERE" && git commit -m "x"',
  ]) {
    const reason = String(refusal(p, c));
    assert.match(reason, /cannot be told/, c);
    assert.match(reason, /git commit -m/, c);
    assert.match(reason, /themselves, outside this session/, c);
  }
});

test("git options that do not change what is held still pass", () => {
  const p = repo();
  write(p, "src/a.ts", "export const a = 1;\n");
  git(p, ["add", "src/a.ts"]);
  const here = p.replace(/\\/g, "/");
  for (const c of ["git --no-pager commit -m m", `git -C ${here} commit -m m`, "git -P commit -m m", "git --no-optional-locks commit -m m"]) {
    assert.strictEqual(refusal(p, c), null, c);
  }
});
