"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const GUARD = path.join(__dirname, "merge-guard.js");

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "merge-guard-test-"));
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, ".claude", "paths.json"), path.join(dir, ".claude", "paths.json"));
  return dir;
}

function run(command, cycleStep) {
  const dir = project();
  if (cycleStep) {
    fs.mkdirSync(path.join(dir, ".claude", "agents"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".claude", "agents", "store.json"), JSON.stringify({ heartbeat: { cycleStep } }));
  }
  const r = spawnSync(process.execPath, [GUARD], {
    cwd: dir,
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
  });
  const out = r.stdout || "";
  return { status: r.status, stdout: out, stderr: r.stderr || "", blocked: /"decision"\s*:\s*"block"/.test(out) };
}

test("node -e with an fs write is not blocked and prints the warning", () => {
  for (const cmd of [
    `node -e "const fs=require('fs'); fs.writeFileSync('out.txt','x')"`,
    `node -e "const fs=require('fs'); fs.appendFileSync('log.jsonl','{}\\n')"`,
    `node -e "fs.mkdirSync('d')"`,
  ]) {
    const r = run(cmd);
    assert.strictEqual(r.status, 0, cmd);
    assert.ok(!r.blocked, `not blocked: ${cmd} -> ${r.stdout}`);
    assert.ok(/WARNING: node -e with fs write/.test(r.stderr), `warning printed: ${cmd} -> ${r.stderr}`);
  }
});

test("read-only node -e gets no warning", () => {
  const r = run(`node -e "console.log(require('fs').readFileSync('a.txt','utf8'))"`);
  assert.ok(!r.blocked);
  assert.ok(!/node -e with fs write/.test(r.stderr), r.stderr);
});

test("a node -e write chained with a blocked command is still blocked by that command's rule", () => {
  const r = run(`node -e "require('fs').writeFileSync('x','y')" && git push -f origin main`);
  assert.ok(r.blocked, r.stdout);
  assert.ok(/force-push/.test(r.stdout), r.stdout);
});

test("the other rules still block", () => {
  for (const [cmd, re] of [
    ["git reset --hard HEAD~1", /git reset --hard blocked/],
    ["git push --force origin main", /force-push blocked/],
    ["git push origin +main", /force-push blocked/],
    ["rm -rf src/app", /rm on src\/ or _docs\/ blocked/],
    ["git branch -D backup-2026", /backup branches are protected/],
  ]) {
    const r = run(cmd);
    assert.ok(r.blocked, `blocked: ${cmd} -> ${r.stdout}`);
    assert.ok(re.test(r.stdout), `${cmd} -> ${r.stdout}`);
  }
});

test("an approved agent merge is still allowed on its own", () => {
  for (const cmd of ["git merge agent/x", "git -C . merge agent/x", "git merge agent/x && git push origin main"]) {
    const r = run(cmd, "review-complete");
    assert.strictEqual(r.status, 0, cmd);
    assert.ok(!r.blocked, `not blocked: ${cmd} -> ${r.stdout}`);
  }
});

test("an approved agent merge does not skip the later deny rules on the same command", () => {
  for (const [cmd, re] of [
    ["git merge agent/x && git reset --hard HEAD~3", /git reset --hard blocked/],
    ["git -C . merge agent/x && git push --force origin main", /force-push blocked/],
    ["git merge agent/x; git checkout agent/x", /git checkout agent\/\* blocked/],
    ["git merge agent/x && rm -rf src/app", /rm on src\/ or _docs\/ blocked/],
    ["git merge agent/x && git push origin karpathy-run/a", /experiment-only/],
  ]) {
    const r = run(cmd, "review-complete");
    assert.ok(r.blocked, `blocked: ${cmd} -> ${r.stdout}`);
    assert.ok(re.test(r.stdout), `${cmd} -> ${r.stdout}`);
  }
});

test("a force word anywhere in a push is a force push", () => {
  for (const cmd of [
    "git push -f",
    "git push origin -f",
    "git push origin main -f",
    "git push origin main --force",
    "git push origin main --force-with-lease",
    "git push origin main --force-with-lease=main:abc123",
    "git push -u origin main -f",
    "git push -uf origin main",
    "git push origin +main",
    "git push origin main +dev",
    "git push origin +HEAD:main",
    "git push origin main 2>&1 -f",
    "git push -o 'a;b' origin main -f",
    "git -C some/dir push origin main -f",
    "git status && git push origin main -f",
    "echo $(git push origin main -f)",
    'bash -c "git push origin main -f"',
  ]) {
    const r = run(cmd);
    assert.ok(r.blocked, `blocked: ${JSON.stringify(cmd)} -> ${r.stdout}`);
    assert.ok(/force-push blocked/.test(r.stdout), `${cmd} -> ${r.stdout}`);
  }
});

test("a push with no force word stays allowed, and a force word of the next command is not the push's", () => {
  for (const cmd of [
    "git push origin main",
    "git push -u origin feature",
    "git push --follow-tags origin main",
    "git push origin f-branch",
    "git push origin main --dry-run",
    "git push origin main && rm -f notes.txt",
    "git push origin main; tail -f log.txt",
    "git push origin main | grep -f patterns.txt",
    "git push origin main\nrm -f notes.txt",
    "git push origin main # not -f",
    "git push -o 'say -f' origin main",
  ]) {
    const r = run(cmd);
    assert.strictEqual(r.status, 0, cmd);
    assert.ok(!r.blocked, `not blocked: ${JSON.stringify(cmd)} -> ${r.stdout}`);
  }
});

test("a leading cd into the project does not skip the block rules", () => {
  for (const [cmd, re] of [
    ["cd . && git push --force origin main", /force-push blocked/],
    ["cd . && git push origin main -f", /force-push blocked/],
    ["cd . && git reset --hard HEAD~3", /git reset --hard blocked/],
    ["cd ./ && git checkout agent/x", /git checkout agent\/\* blocked/],
    ["cd . && rm -rf src/app", /rm on src\/ or _docs\/ blocked/],
    ["cd . && git merge agent/x", /Cannot read store\.json/],
  ]) {
    const r = run(cmd);
    assert.ok(r.blocked, `blocked: ${cmd} -> ${r.stdout}`);
    assert.ok(re.test(r.stdout), `${cmd} -> ${r.stdout}`);
    assert.ok(!/updatedInput/.test(r.stdout), `no rewrite of a refused tail: ${cmd} -> ${r.stdout}`);
  }
});

test("a leading cd into the project is still stripped from a harmless tail", () => {
  for (const tail of ["git status", "git push origin main"]) {
    const r = run(`cd . && ${tail}`);
    assert.strictEqual(r.status, 0, tail);
    assert.deepStrictEqual(JSON.parse(r.stdout), {
      hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { command: tail } },
    });
  }
});

test("an agent merge before review-complete, or with no store, is blocked", () => {
  for (const [step, re] of [
    ["building", /must be \\"review-complete\\"/],
    [undefined, /Cannot read store\.json/],
  ]) {
    const r = run("git merge agent/x", step);
    assert.ok(r.blocked, `blocked at ${step} -> ${r.stdout}`);
    assert.ok(re.test(r.stdout), r.stdout);
  }
});
