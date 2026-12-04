#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const sets = require("../mc/permissions/sets");

const REPO = path.resolve(__dirname, "..", "..");
const UNREAD = "the project's settings could not be read, so the builder got only the rules in its own copy";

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

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "dispatch-claude-settings-"));
process.on("exit", () => {
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch {
  }
});

let n = 0;
function project(shared, local, { base = true } = {}) {
  const root = path.join(scratch, `p${++n}`);
  for (const rel of ["scripts", ".claude/agents", ".claude/kernel", ".claude/paths.json", "framework/paths.registry.json"]) {
    const from = path.join(REPO, rel);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(root, rel), { recursive: true });
  }
  const put = (name, v) => {
    if (v !== undefined) fs.writeFileSync(path.join(root, ".claude", name), typeof v === "string" ? v : JSON.stringify(v));
  };
  put("settings.json", shared);
  put("settings.local.json", local);
  if (base) {
    git(root, "init", "-q");
    git(root, "commit", "-q", "--no-verify", "--allow-empty", "-m", "base");
  }
  return root;
}

function run(root, { extraArgs = [], binArgs = [], role = "builder", isolation = ["-w"] } = {}) {
  const dir = path.join(scratch, `run${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const argvFile = path.join(dir, "argv.json");
  const fake = path.join(dir, "fake.js");
  fs.writeFileSync(
    fake,
    `require("fs").writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));process.stdout.write("ok");\n`,
  );
  const prompt = path.join(dir, "prompt.txt");
  fs.writeFileSync(prompt, "Build the thing per spec.\n");
  const res = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "dispatch-claude.js"), role, prompt, ...isolation, ...extraArgs],
    {
      cwd: root,
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: root,
        DISPATCH_LEDGER_DIR: dir,
        DISPATCH_CLAUDE_BIN: process.execPath,
        DISPATCH_CLAUDE_BIN_ARGS: JSON.stringify([fake, ...binArgs]),
      },
      encoding: "utf8",
      timeout: 120000,
    },
  );
  const argv = fs.existsSync(argvFile) ? JSON.parse(fs.readFileSync(argvFile, "utf8")) : null;
  const ledger = path.join(dir, "dispatch-completions.jsonl");
  const records = fs.existsSync(ledger)
    ? fs.readFileSync(ledger, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.phase !== "started")
    : [];
  return { res, argv, records };
}

function handed(out) {
  assert.strictEqual(out.res.status, 0, `exit ${out.res.status}: ${(out.res.stderr || "").slice(-600)}`);
  const at = out.argv.indexOf("--settings");
  if (at < 0) return null;
  assert.strictEqual(out.argv.lastIndexOf("--settings"), at, "--settings given more than once");
  return JSON.parse(out.argv[at + 1]);
}

const putSettings = (dir, v) => {
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".claude", "settings.json"), JSON.stringify(v));
};
function checkout(allow) {
  const dir = path.join(scratch, `wt${++n}`);
  putSettings(dir, { permissions: { allow } });
  fs.writeFileSync(path.join(dir, ".git"), "gitdir: elsewhere\n");
  return dir;
}
const inWorktree = (root, allow) => handed(run(root, { isolation: ["--worktree", checkout(allow)] }));
function git(root, ...args) {
  const res = spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });
  assert.strictEqual(res.status, 0, `git ${args[0]}: ${res.stderr}`);
}
function commitAllow(root, allow) {
  putSettings(root, { permissions: { allow } });
  git(root, "add", "-f", ".claude/settings.json");
  git(root, "commit", "-q", "--no-verify", "-m", "settings");
}

const union = (a = [], b = []) => [...new Set([...a, ...b])];
const DENY = "Read(./.env)";
const ASK = "Bash(git push *)";
const defaultRules = sets.DEFAULT_ROWS.flatMap((r) => r.rules);
const CHOICES = {
  "ask first": [{ allow: sets.askFirstAllow(), deny: [DENY], ask: [ASK] }, undefined],
  "default after the OK": [{ allow: sets.askFirstAllow(), deny: [DENY], ask: [ASK] }, { allow: defaultRules }],
  "ask first again": [{ allow: sets.askFirstAllow(), deny: [DENY], ask: [ASK] }, { allow: [] }],
};
for (const [label, [shared, local]] of Object.entries(CHOICES)) {
  test(`${label}: the builder gets the union of the two files and no other allow rule`, () => {
    const root = project({ permissions: shared, env: { X: "1" } }, local && { permissions: local });
    const got = handed(run(root));
    const l = local || {};
    assert.deepStrictEqual(got, {
      permissions: { allow: union(shared.allow, l.allow), deny: union(shared.deny, l.deny), ask: union(shared.ask, l.ask) },
    });
    const held = new Set([...shared.allow, ...(l.allow || [])]);
    assert.deepStrictEqual(got.permissions.allow.filter((r) => !held.has(r)), []);
    assert.ok(got.permissions.deny.includes(DENY) && got.permissions.ask.includes(ASK));
  });
  test(`${label}: a builder in a worktree committed with the default rules can use no rule the project's files lack`, () => {
    const root = project({ permissions: shared }, local && { permissions: local });
    const committed = union(sets.askFirstAllow(), defaultRules);
    const { allow, deny, ask } = inWorktree(root, committed).permissions;
    const held = new Set([...shared.allow, ...((local || {}).allow || [])]);
    const effective = union(committed, allow).filter((r) => !ask.includes(r) && !deny.includes(r));
    assert.deepStrictEqual(effective.filter((r) => !held.has(r)), []);
  });
}

const GIT = "Bash(git *)";
test("an allow rule only the worktree's committed settings hold is handed over as ask", () => {
  const root = project({ permissions: { allow: sets.askFirstAllow() } });
  const { allow, ask } = inWorktree(root, [GIT, GIT]).permissions;
  assert.deepStrictEqual(ask, [GIT]);
  assert.ok(!allow.includes(GIT));
});
test("worktree and project agree: no extra ask rule", () => {
  const root = project({ permissions: { allow: [GIT], ask: [ASK] } });
  assert.deepStrictEqual(inWorktree(root, [GIT]).permissions, { allow: [GIT], deny: [], ask: [ASK] });
});
test("a project with no rules still hands over ask for what the worktree allows", () => {
  const got = inWorktree(project({ model: "m" }), [GIT]);
  assert.deepStrictEqual(got, { permissions: { allow: [], deny: [], ask: [GIT] } });
});
test("-w: allow rules committed at HEAD or on the remote default branch, and not in the project's files, go over as ask", () => {
  const root = project({ permissions: { allow: [] } });
  commitAllow(root, ["Bash(remote *)"]);
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  commitAllow(root, ["Bash(head *)"]);
  putSettings(root, { permissions: { allow: [] } });
  assert.deepStrictEqual(handed(run(root)).permissions.ask.sort(), ["Bash(head *)", "Bash(remote *)"]);
});

test("no rule at all: no --settings", () => {
  const out = run(project({ model: "m" }));
  assert.strictEqual(handed(out), null);
  assert.ok(!out.res.stderr.includes(UNREAD));
});
test("malformed settings: no --settings, one plain line in stderr and in the completion record", () => {
  const out = run(project({ permissions: { allow: ["Bash(git *)"] } }, "{ nope"));
  assert.strictEqual(handed(out), null);
  assert.strictEqual(out.res.stderr.split(UNREAD).length, 2, out.res.stderr.slice(-600));
  assert.strictEqual(out.records[0].settings_note, UNREAD);
});
test("rules too long to hand over: no --settings, and the record says so", () => {
  const out = run(project({ permissions: { allow: ["x".repeat(17000)] } }));
  assert.strictEqual(handed(out), null);
  assert.match(out.records[0].settings_note, /could not be handed over/);
});
function refused(out, why) {
  assert.strictEqual(out.argv, null, "the binary was started");
  assert.strictEqual(out.res.status, 2, `exit ${out.res.status}: ${(out.res.stderr || "").slice(-600)}`);
  assert.strictEqual(out.records.length, 1, "one completion record");
  const [record] = out.records;
  assert.strictEqual(record.ok, false);
  assert.match(record.settings_note, why);
  const lines = out.res.stderr.split(String.fromCharCode(10)).filter((l) => l.includes(record.settings_note));
  assert.strictEqual(lines.length, 1, out.res.stderr.slice(-600));
}

const PUSH = "Bash(git push *)";
const LONG = ["x".repeat(17000)];
const LACKS = /not started: the project has ask or deny rules its copy lacks, and .*could not be handed over/;
const longProject = (kind) => project({ permissions: { allow: LONG } }, { permissions: { [kind]: [PUSH] } });
function checkoutWith(permissions) {
  const dir = checkout([]);
  putSettings(dir, { permissions });
  return dir;
}
for (const kind of ["deny", "ask"]) {
  test(`rules too long to hand over and a project ${kind} rule the copy lacks: refused`, () => {
    refused(run(longProject(kind), { isolation: ["--worktree", checkoutWith({})] }), LACKS);
  });
  test(`rules too long to hand over and the ${kind} rule in the copy's committed settings: starts`, () => {
    const out = run(longProject(kind), { isolation: ["--worktree", checkoutWith({ [kind]: [PUSH] })] });
    assert.strictEqual(handed(out), null);
    assert.match(out.records[0].settings_note, /could not be handed over/);
  });
}
test("-w: a project deny rule no base holds is refused; held by the base, the builder starts", () => {
  const root = longProject("deny");
  refused(run(root), LACKS);
  putSettings(root, { permissions: { deny: [PUSH] } });
  git(root, "add", "-f", ".claude/settings.json");
  git(root, "commit", "-q", "--no-verify", "-m", "deny");
  putSettings(root, { permissions: { allow: LONG } });
  assert.strictEqual(handed(run(root)), null);
});
test("-w: a project deny rule held at HEAD but not on the remote default branch is refused", () => {
  const root = longProject("deny");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  putSettings(root, { permissions: { deny: [PUSH] } });
  git(root, "add", "-f", ".claude/settings.json");
  git(root, "commit", "-q", "--no-verify", "-m", "deny");
  putSettings(root, { permissions: { allow: LONG } });
  refused(run(root), LACKS);
});

test("rules too long to hand over and a committed rule they lack: refused", () => {
  const root = project({ permissions: { allow: ["x".repeat(17000)] } });
  refused(run(root, { isolation: ["--worktree", checkout([GIT])] }), /not started.*could not be handed over/);
});
test("-w: rules too long to hand over and a committed rule they lack: refused", () => {
  const root = project(undefined, undefined);
  commitAllow(root, [GIT]);
  putSettings(root, { permissions: { allow: ["x".repeat(17000)] } });
  refused(run(root), /not started.*could not be handed over/);
});
test("unreadable project settings and committed rules beyond the ask-first list: refused", () => {
  const isolation = ["--worktree", checkout([...sets.askFirstAllow(), GIT])];
  refused(run(project("{ nope"), { isolation }), /not started.*could not be read/);
});
test("unreadable project settings and only the ask-first list committed: starts, and the record says so", () => {
  const out = run(project("{ nope"), { isolation: ["--worktree", checkout(sets.askFirstAllow())] });
  assert.strictEqual(handed(out), null);
  assert.strictEqual(out.records[0].settings_note, UNREAD);
});
test("--worktree: a rule only its settings.local.json holds is handed over as ask", () => {
  const root = project({ permissions: { allow: sets.askFirstAllow() } });
  const dir = checkout(sets.askFirstAllow());
  fs.writeFileSync(path.join(dir, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: [GIT] } }));
  assert.deepStrictEqual(handed(run(root, { isolation: ["--worktree", dir] })).permissions.ask, [GIT]);
});
test("-w with no readable base: refused", () => {
  const root = project({ permissions: { allow: [] } }, undefined, { base: false });
  git(root, "init", "-q");
  refused(run(root), /not started.*--worktree <path>/);
});

function breakSettingsOf(root, ref) {
  const res = spawnSync("git", ["-C", root, "rev-parse", `${ref}:.claude/settings.json`], { encoding: "utf8" });
  assert.strictEqual(res.status, 0, res.stderr);
  const id = res.stdout.trim();
  fs.rmSync(path.join(root, ".git", "objects", id.slice(0, 2), id.slice(2)), { force: true });
}
const unreadBase = (ref) =>
  new RegExp(`not started: the settings of a base it may be cut from \\(${ref}\\) could not be read, use --worktree <path>`);
const uncheckedBase = (ref) =>
  new RegExp(`not started: whether a base it may be cut from \\(${ref}\\) exists could not be checked, use --worktree <path>`);
test("-w: the remote base's settings cannot be read, so its extra allow rule could slip through: refused", () => {
  const root = project({ permissions: { allow: [] } });
  commitAllow(root, ["Bash(remote *)"]);
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  commitAllow(root, []);
  putSettings(root, { permissions: { allow: [], deny: [DENY] } });
  breakSettingsOf(root, "origin/main");
  refused(run(root), unreadBase("origin/main"));
});
test("-w: no hand-over, and the remote base that may lack a deny rule cannot be read: refused", () => {
  const root = longProject("deny");
  commitAllow(root, []);
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  putSettings(root, { permissions: { deny: [PUSH] } });
  git(root, "add", "-f", ".claude/settings.json");
  git(root, "commit", "-q", "--no-verify", "-m", "deny");
  putSettings(root, { permissions: { allow: LONG } });
  breakSettingsOf(root, "origin/HEAD");
  refused(run(root), unreadBase("origin/HEAD"));
});
test("-w: HEAD's settings cannot be read while the remote base reads: refused", () => {
  const root = project({ permissions: { allow: [] } });
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  commitAllow(root, [GIT]);
  breakSettingsOf(root, "HEAD");
  refused(run(root), unreadBase("HEAD"));
});
test("-w: git cannot say whether a base exists: refused", () => {
  const root = project({ permissions: { allow: [] } });
  fs.writeFileSync(path.join(root, ".git", "config"), "[broken\n");
  refused(run(root), uncheckedBase("HEAD"));
});
function remoteHeadOnItsOwnCommit() {
  const root = project({ permissions: { allow: [] } });
  commitAllow(root, [GIT]);
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  const made = spawnSync(
    "git",
    ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "remote head"],
    { encoding: "utf8" },
  );
  assert.strictEqual(made.status, 0, made.stderr);
  const id = made.stdout.trim();
  git(root, "update-ref", "refs/remotes/origin/HEAD", id);
  putSettings(root, { permissions: { allow: [] } });
  return { root, file: path.join(root, ".git", "objects", id.slice(0, 2), id.slice(2)) };
}
test("-w: origin/HEAD reads fine, so the builder starts", () => {
  const { root } = remoteHeadOnItsOwnCommit();
  assert.deepStrictEqual(handed(run(root)).permissions.ask, [GIT]);
});
test("-w: origin/HEAD exists but its commit is damaged, while origin/main and HEAD read: refused as unreadable", () => {
  const { root, file } = remoteHeadOnItsOwnCommit();
  fs.chmodSync(file, 0o644);
  fs.writeFileSync(file, Buffer.from("this is not a zlib stream, only garbage bytes"));
  refused(run(root), unreadBase("origin/HEAD"));
});
test("-w: a local branch named origin/main is not read in place of the remote one", () => {
  const root = project({ permissions: { allow: [] } });
  commitAllow(root, ["Bash(remote *)"]);
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  commitAllow(root, ["Bash(lookalike *)"]);
  git(root, "update-ref", "refs/heads/origin/main", "HEAD");
  commitAllow(root, []);
  const ask = handed(run(root)).permissions.ask;
  assert.ok(ask.includes("Bash(remote *)"), "the remote base was not read");
  assert.ok(!ask.includes("Bash(lookalike *)"), "the look-alike branch was read");
});
test("-w with no remote at all: starts on HEAD alone", () => {
  const root = project({ permissions: { allow: [] } });
  commitAllow(root, [GIT]);
  putSettings(root, { permissions: { allow: [] } });
  assert.deepStrictEqual(handed(run(root)).permissions.ask, [GIT]);
});
test("-w with no origin/HEAD and a readable origin/main: starts, and both bases are read", () => {
  const root = project({ permissions: { allow: [] } });
  commitAllow(root, ["Bash(remote *)"]);
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  commitAllow(root, []);
  assert.deepStrictEqual(handed(run(root)).permissions.ask, ["Bash(remote *)"]);
});

test("a role that is not a builder gets no --settings", () => {
  const root = project({ permissions: { allow: ["Bash(git *)"] } });
  const out = run(root, { role: "qa-reviewer", extraArgs: ["--review-fallback"] });
  assert.strictEqual(out.res.status, 1, `exit ${out.res.status}`);
  assert.match(out.res.stderr, /dispatch-contract VIOLATION/);
  assert.strictEqual(out.argv, null, "the binary was started");
});

const root = project({ permissions: { allow: ["Bash(git *)"] } });
const GIVEN = '{"permissions":{"allow":["Bash"]}}';
const CALLER = {
  "in the arguments": { extraArgs: ["--settings", GIVEN] },
  "in the arguments, = form": { extraArgs: [`--settings=${GIVEN}`] },
  "in DISPATCH_CLAUDE_BIN_ARGS": { binArgs: ["--settings", GIVEN] },
  "in DISPATCH_CLAUDE_BIN_ARGS, = form": { binArgs: [`--settings=${GIVEN}`] },
};
for (const [label, opts] of Object.entries(CALLER)) {
  test(`a caller's --settings ${label} is refused and nothing starts`, () => {
    const out = run(root, opts);
    assert.strictEqual(out.res.status, 2, `exit ${out.res.status}`);
    assert.match(out.res.stderr, /--settings is refused/);
    assert.strictEqual(out.argv, null, "the binary was started");
    assert.strictEqual(out.records.length, 0);
  });
}

console.log(`\ndispatch-claude-settings.test.js — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
