#!/usr/bin/env node
"use strict";

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const ROADMAP_SEED = [
  "# Roadmap",
  "",
  "## Sprints",
  "",
  "| Sprint | Title | Status | Started | Closed | Release |",
  "|---|---|---|---|---|---|",
  "<!-- ledger:sprints -->",
  "",
].join("\n");
const REGISTRY_REL = path.join(".claude", "project", "sprint", "active-sprints.yaml");
const SPRINT_ID = "SP-99999999-001";

const tempDirs = [];
function tempDir(prefix) {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(d);
  return d;
}

function cleanEnv(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(CLAUDE_PROJECT_DIR|MC_PROJECT_ROOT_DERIVED|GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR|GIT_INDEX_FILE)$/i.test(k)) {
      delete env[k];
    }
    if (/^(MC|WARPOS)_SPRINT_ID$/i.test(k)) delete env[k];
  }
  return { ...env, ...(extra || {}) };
}

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, env: cleanEnv(), encoding: "utf8" });
  assert.strictEqual(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function seedProject(root) {
  for (const rel of ["scripts/sprint", "scripts/trackers", "scripts/hooks/lib", "trackers/templates"]) {
    fs.cpSync(path.join(REPO, rel), path.join(root, rel), { recursive: true });
  }
  fs.mkdirSync(path.join(root, "scripts", "hooks"), { recursive: true });
  for (const name of ["tracker-start-of-work.js", "tracker-completion-gate.js"]) {
    fs.copyFileSync(path.join(REPO, "scripts", "hooks", name), path.join(root, "scripts", "hooks", name));
  }
  fs.mkdirSync(path.join(root, path.dirname(REGISTRY_REL)), { recursive: true });
  fs.copyFileSync(path.join(REPO, ".claude", "paths.json"), path.join(root, ".claude", "paths.json"));
  fs.writeFileSync(
    path.join(root, REGISTRY_REL),
    "schema: mc/sprint/active-sprints/v1\nprimary: null\nsprints: []\n",
    "utf8",
  );
  fs.writeFileSync(path.join(root, "ROADMAP.md"), ROADMAP_SEED, "utf8");
}

function makeCheckouts() {
  const base = tempDir("project-root-");
  const main = path.join(base, "main");
  const wt = path.join(base, "worktrees", "wt-one");
  fs.mkdirSync(main, { recursive: true });
  seedProject(main);
  git(main, ["init", "-q"]);
  git(main, ["config", "user.email", "test@example.invalid"]);
  git(main, ["config", "user.name", "Test"]);
  git(main, ["config", "core.autocrlf", "false"]);
  git(main, ["config", "core.hooksPath", path.join(base, "no-hooks")]);
  git(main, ["add", "--", "scripts", "trackers", ".claude", "ROADMAP.md"]);
  git(main, ["commit", "-q", "-m", "seed"]);
  git(main, ["worktree", "add", "-q", "-b", "side", wt]);
  return { base, main, wt };
}

function snapshot(root) {
  const h = crypto.createHash("sha256");
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === ".git") continue;
      const full = path.join(dir, e.name);
      h.update(`${path.relative(root, full)}\n`);
      if (e.isDirectory()) walk(full);
      else h.update(fs.readFileSync(full));
    }
  })(root);
  return h.digest("hex");
}

function node(args, cwd, extraEnv) {
  return spawnSync(process.execPath, args, {
    cwd,
    env: cleanEnv(extraEnv),
    encoding: "utf8",
    timeout: 60000,
  });
}

function addSprint(scriptTree, cwd, extraEnv) {
  return node(
    [path.join(scriptTree, "scripts", "sprint", "add-sprint.js"), "--id", SPRINT_ID, "--title", "Fixture sprint"],
    cwd,
    extraEnv,
  );
}

const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8");
function assertSprintWritten(root, r) {
  assert.strictEqual(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  assert.ok(read(root, REGISTRY_REL).includes(SPRINT_ID), `registry in ${root} lacks the sprint`);
  assert.ok(read(root, "ROADMAP.md").includes(SPRINT_ID), `ROADMAP.md in ${root} lacks the sprint`);
  assert.ok(
    fs.existsSync(path.join(root, ".claude", "project", "sprint", "sprints", SPRINT_ID, "current.yaml")),
    `tracker files missing in ${root}`,
  );
}
function assertRefused(r, a, b) {
  assert.strictEqual(r.status, 2, `expected exit 2, got ${r.status}: ${r.stdout}${r.stderr}`);
  const msg = r.stderr.replace(/\\/g, "/").toLowerCase();
  for (const p of [a, b]) {
    assert.ok(msg.includes(p.replace(/\\/g, "/").toLowerCase()), `message does not name ${p}: ${r.stderr}`);
  }
  assert.ok(
    /run from that checkout, or set CLAUDE_PROJECT_DIR to this one/.test(r.stderr),
    `message does not give the fix: ${r.stderr}`,
  );
}

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

test("add-sprint in a linked worktree, variable unset, writes only the worktree", () => {
  const { main, wt } = makeCheckouts();
  const before = snapshot(main);
  const r = addSprint(wt, wt);
  assert.strictEqual(snapshot(main), before, "the main checkout changed");
  assertSprintWritten(wt, r);
});

test("add-sprint from a sub-folder of the worktree writes the worktree's top level", () => {
  const { main, wt } = makeCheckouts();
  const before = snapshot(main);
  const r = addSprint(wt, path.join(wt, "scripts", "sprint"));
  assert.strictEqual(snapshot(main), before, "the main checkout changed");
  assertSprintWritten(wt, r);
});

test("the main checkout's copy of add-sprint, run from the worktree, writes the worktree", () => {
  const { main, wt } = makeCheckouts();
  const before = snapshot(main);
  const r = addSprint(main, wt);
  assert.strictEqual(snapshot(main), before, "the main checkout changed");
  assertSprintWritten(wt, r);
});

test("add-sprint refuses when the variable names the main checkout and the cwd is the worktree", () => {
  const { main, wt } = makeCheckouts();
  for (const tree of [wt, main]) {
    const beforeMain = snapshot(main);
    const beforeWt = snapshot(wt);
    const r = addSprint(tree, wt, { CLAUDE_PROJECT_DIR: main });
    assert.strictEqual(snapshot(main), beforeMain, "the main checkout changed");
    assert.strictEqual(snapshot(wt), beforeWt, "the worktree changed");
    assertRefused(r, main, wt);
  }
});

test("add-sprint refuses the other way round too (variable names the worktree, cwd is main)", () => {
  const { main, wt } = makeCheckouts();
  const beforeMain = snapshot(main);
  const beforeWt = snapshot(wt);
  const r = addSprint(main, main, { CLAUDE_PROJECT_DIR: wt });
  assert.strictEqual(snapshot(main), beforeMain, "the main checkout changed");
  assert.strictEqual(snapshot(wt), beforeWt, "the worktree changed");
  assertRefused(r, main, wt);
});

test("add-sprint proceeds when the variable names the worktree it runs in", () => {
  const { main, wt } = makeCheckouts();
  const before = snapshot(main);
  let spelled = wt + path.sep;
  if (process.platform === "win32") {
    const flip = (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase());
    spelled = flip(wt[0]) + wt.slice(1).replace(/\\/g, "/");
  }
  const r = addSprint(wt, wt, { CLAUDE_PROJECT_DIR: spelled });
  assert.strictEqual(snapshot(main), before, "the main checkout changed");
  assertSprintWritten(wt, r);
});

test("a variable naming a folder that is no checkout at all is still honoured", () => {
  const { main, wt } = makeCheckouts();
  const fixture = tempDir("project-root-fixture-");
  seedProject(fixture);
  const beforeMain = snapshot(main);
  const beforeWt = snapshot(wt);
  const r = addSprint(wt, wt, { CLAUDE_PROJECT_DIR: fixture });
  assertSprintWritten(fixture, r);
  assert.strictEqual(snapshot(main), beforeMain, "the main checkout changed");
  assert.strictEqual(snapshot(wt), beforeWt, "the worktree changed");
});

test("outside any git checkout the tools keep using the current folder", () => {
  const plain = tempDir("project-root-plain-");
  seedProject(plain);
  assertSprintWritten(plain, addSprint(plain, plain));
});

test("a root one tool worked out for itself does not make a child in another checkout refuse", () => {
  const { main, wt } = makeCheckouts();
  const before = snapshot(main);
  const script = [
    `require(${JSON.stringify(path.join(main, "scripts", "sprint", "paths.js"))});`,
    `const r = require("child_process").spawnSync(process.execPath,`,
    `  [${JSON.stringify(path.join(wt, "scripts", "sprint", "add-sprint.js"))}, "--id", ${JSON.stringify(SPRINT_ID)}, "--title", "Child"],`,
    `  { cwd: ${JSON.stringify(wt)}, encoding: "utf8" });`,
    `process.stderr.write(r.stderr || ""); process.exit(r.status === null ? 1 : r.status);`,
  ].join("\n");
  const r = node(["-e", script], main);
  assertSprintWritten(wt, r);
  assert.strictEqual(snapshot(main), before, "the main checkout changed");
});

test("every sprint script resolves the worktree top level, whatever it loads first", () => {
  const { wt } = makeCheckouts();
  const sprintDir = path.join(wt, "scripts", "sprint");
  const entries = ["ledger.js", "paths.js", "status.js", "ticket.js", "plan.js", "heartbeat.js", "hook-points.js", "routing.js", "retrospective.js", "checkpoint.js"];
  const wrong = [];
  for (const name of entries) {
    const script =
      `require(${JSON.stringify(path.join(sprintDir, name))});` +
      `process.stdout.write(require(${JSON.stringify(path.join(wt, "scripts", "hooks", "lib", "paths.js"))}).PROJECT);`;
    const r = node(["-e", script], sprintDir);
    if (r.status !== 0 || path.resolve(r.stdout) !== wt) wrong.push(`${name}: exit ${r.status} root ${r.stdout} ${r.stderr}`);
  }
  assert.deepStrictEqual(wrong, []);
});

test("the roadmap ledger refuses a mismatch before it writes", () => {
  const { main, wt } = makeCheckouts();
  const beforeMain = snapshot(main);
  const beforeWt = snapshot(wt);
  const script =
    `require(${JSON.stringify(path.join(wt, "scripts", "sprint", "ledger.js"))})` +
    `.appendSprintRow({ id: ${JSON.stringify(SPRINT_ID)}, title: "x", status: "planning", startedAt: "2026-01-01T00:00:00Z" });`;
  const r = node(["-e", script], wt, { CLAUDE_PROJECT_DIR: main });
  assert.strictEqual(snapshot(main), beforeMain, "the main checkout changed");
  assert.strictEqual(snapshot(wt), beforeWt, "the worktree changed");
  assertRefused(r, main, wt);
});

for (const [name, args] of [
  ["backfill-ledgers.js", []],
  ["backfill-schemas.js", ["--apply"]],
  ["append-decision.js", ["--id", "D-1"]],
]) {
  test(`${name} refuses a mismatch before it writes`, () => {
    const { main, wt } = makeCheckouts();
    const beforeMain = snapshot(main);
    const beforeWt = snapshot(wt);
    const r = node([path.join(wt, "scripts", "sprint", name), ...args], wt, { CLAUDE_PROJECT_DIR: main });
    assert.strictEqual(snapshot(main), beforeMain, "the main checkout changed");
    assert.strictEqual(snapshot(wt), beforeWt, "the worktree changed");
    assertRefused(r, main, wt);
  });
}

for (const [rel, args] of [
  ["epic/plan.js", ["--payload", "none.json"]],
  ["generate-maps.js", []],
  ["manifest/cli.js", ["migrate", "--to", "9.9.9", "--apply"]],
  ["materialize-decisions.js", []],
  ["plain/status.js", ["off"]],
  ["portfolio/bootstrap.js", []],
  ["portfolio/clone.js", []],
  ["sync-run-number.js", []],
  ["turbo/apply.js", ["--off"]],
  ["turbo/install-hook.js", []],
]) {
  test(`${rel} refuses a mismatch before it writes`, () => {
    const { main, wt } = makeCheckouts();
    const beforeMain = snapshot(main);
    const beforeWt = snapshot(wt);
    const r = node([path.join(REPO, "scripts", ...rel.split("/")), ...args], wt, { CLAUDE_PROJECT_DIR: main });
    assert.strictEqual(snapshot(main), beforeMain, "the main checkout changed");
    assert.strictEqual(snapshot(wt), beforeWt, "the worktree changed");
    assertRefused(r, main, wt);
  });
}

test("a one-off script refuses a mismatch before it writes", () => {
  const { main, wt } = makeCheckouts();
  const beforeMain = snapshot(main);
  const beforeWt = snapshot(wt);
  const scriptDir = tempDir("project-root-oneoff-");
  const script = path.join(scriptDir, "one-off-example.js");
  fs.writeFileSync(
    script,
    [
      `require(${JSON.stringify(path.join(REPO, "scripts", "sprint", "project-root.js"))}).requireProjectRoot("one-off-example");`,
      `const { PROJECT } = require(${JSON.stringify(path.join(REPO, "scripts", "hooks", "lib", "paths.js"))});`,
      `require("fs").appendFileSync(require("path").join(PROJECT, "ROADMAP.md"), "one-off line\\n");`,
      "",
    ].join("\n"),
    "utf8",
  );
  const r = node([script], wt, { CLAUDE_PROJECT_DIR: main });
  assert.strictEqual(snapshot(main), beforeMain, "the main checkout changed");
  assert.strictEqual(snapshot(wt), beforeWt, "the worktree changed");
  assertRefused(r, main, wt);
});

test("a tool outside the sprint folder, variable unset, writes the checkout it is run from", () => {
  const { main, wt } = makeCheckouts();
  const before = snapshot(main);
  const r = node([path.join(REPO, "scripts", "sync-run-number.js")], wt);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(wt, ".claude", "runtime", "run.json")), "nothing written in the worktree");
  assert.strictEqual(snapshot(main), before, "the main checkout changed");
});

const trackerScript = (tree, name) => path.join(tree, "scripts", "trackers", name);

test("tracker init from a sub-folder of the worktree scaffolds the worktree's top level", () => {
  const { main, wt } = makeCheckouts();
  const before = snapshot(main);
  const sub = path.join(wt, "scripts");
  const r = node([trackerScript(wt, "init.js")], sub);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(wt, "TRACKER.md")), "no TRACKER.md at the worktree top level");
  assert.ok(!fs.existsSync(path.join(sub, "TRACKER.md")), "TRACKER.md written into the sub-folder");
  assert.strictEqual(snapshot(main), before, "the main checkout changed");
});

test("tracker init refuses a mismatch before it writes", () => {
  const { main, wt } = makeCheckouts();
  const beforeMain = snapshot(main);
  const beforeWt = snapshot(wt);
  const r = node([trackerScript(wt, "init.js")], wt, { CLAUDE_PROJECT_DIR: main });
  assert.strictEqual(snapshot(main), beforeMain, "the main checkout changed");
  assert.strictEqual(snapshot(wt), beforeWt, "the worktree changed");
  assertRefused(r, main, wt);
});

test("the tracker validator reads the checkout it is run from and refuses a mismatch", () => {
  const { main, wt } = makeCheckouts();
  const init = node([trackerScript(wt, "init.js"), "--root", wt], wt);
  assert.strictEqual(init.status, 0, init.stderr);
  const verdict = (r) => {
    try {
      return JSON.parse(r.stdout);
    } catch {
      return null;
    }
  };
  const own = node([trackerScript(main, "validate.js"), "--json"], wt);
  const ownVerdict = verdict(own);
  assert.ok(ownVerdict, `no JSON verdict: ${own.stderr}`);
  assert.strictEqual(path.resolve(ownVerdict.summary.root), wt, "the validator read another tree");

  const agreed = node([trackerScript(wt, "validate.js"), "--json"], wt, { CLAUDE_PROJECT_DIR: wt });
  assert.strictEqual(agreed.status, own.status, `agreeing variable changed the verdict: ${agreed.stderr}`);
  assert.deepStrictEqual(verdict(agreed).checks, ownVerdict.checks);

  assertRefused(node([trackerScript(wt, "validate.js")], wt, { CLAUDE_PROJECT_DIR: main }), main, wt);
});

test("the validator's self-test, help and library import do not depend on the checkout", () => {
  const { main, wt } = makeCheckouts();
  const mismatch = { CLAUDE_PROJECT_DIR: main };
  assert.strictEqual(node([trackerScript(wt, "validate.js"), "--help"], wt, mismatch).status, 0);
  const lib = node(["-e", `require(${JSON.stringify(trackerScript(wt, "validate.js"))}).splitSections("# A\\n")`], wt, mismatch);
  assert.strictEqual(lib.status, 0, lib.stderr);
});

const HOOKS = ["tracker-start-of-work.js", "tracker-completion-gate.js"];
const warningLines = (r) => r.stderr.split(/\r?\n/).filter((l) => /warning, CLAUDE_PROJECT_DIR names another checkout/.test(l));
const slashed = (p) => p.split(path.sep).join("/").toLowerCase();
function assertOneWarning(r, a, b) {
  const lines = warningLines(r);
  assert.strictEqual(lines.length, 1, `expected one warning line: ${r.stderr}`);
  for (const p of [a, b]) {
    assert.ok(slashed(lines[0]).includes(slashed(p)), `warning does not name ${p}: ${lines[0]}`);
  }
}

test("a hook that loads the shared sprint entry is warned and gets the cwd's checkout", () => {
  const { main, wt } = makeCheckouts();
  const hook = path.join(main, "scripts", "hooks", "fixture-hook.js");
  fs.writeFileSync(
    hook,
    'require("../sprint/paths"); require("../sprint/ledger"); ' +
      'process.stdout.write(require("./lib/paths").PROJECT);',
    "utf8",
  );
  const beforeMain = snapshot(main);
  const r = node([hook], path.join(wt, "scripts"), { CLAUDE_PROJECT_DIR: main });
  assert.strictEqual(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  assert.strictEqual(path.resolve(r.stdout), wt);
  assertOneWarning(r, main, wt);
  assert.strictEqual(snapshot(main), beforeMain, "the main checkout changed");
});

for (const name of HOOKS) {
  test(`${name} reads the cwd's checkout, warns once and exits 0 on a mismatch`, () => {
    const { main, wt } = makeCheckouts();
    const init = node([trackerScript(wt, "init.js"), "--root", wt], wt);
    assert.strictEqual(init.status, 0, init.stderr);
    fs.writeFileSync(path.join(wt, "TRACKER.md"), "# Tracker", "utf8");
    const r = node([path.join(main, "scripts", "hooks", name)], wt, { CLAUDE_PROJECT_DIR: main });
    assert.strictEqual(r.status, 0, `exit ${r.status}: ${r.stderr}`);
    assertOneWarning(r, main, wt);
    const said = r.stdout + r.stderr;
    assert.ok(/VALIDATION FAILED|TRACKER.md is RED/.test(said), `did not report the worktree's tracker: ${said}`);
  });

  test(`${name} does not warn when the folder and the variable agree`, () => {
    const { main } = makeCheckouts();
    const r = node([path.join(main, "scripts", "hooks", name)], main, { CLAUDE_PROJECT_DIR: main });
    assert.strictEqual(r.status, 0, `exit ${r.status}: ${r.stderr}`);
    assert.strictEqual(warningLines(r).length, 0, r.stderr);
  });
}

test("a checkout whose name ends in a space is not mistaken for its sibling", () => {
  if (process.platform === "win32") return "Windows cannot run git in a folder whose name ends in a space";
  const base = tempDir("project-root-space-");
  const [sibling, spaced] = ["proj", "proj "].map((name) => {
    const root = path.join(base, name);
    fs.mkdirSync(root);
    seedProject(root);
    git(root, ["init", "-q"]);
    return root;
  });
  const before = snapshot(sibling);
  const r = addSprint(spaced, spaced);
  assert.strictEqual(snapshot(sibling), before, "the sibling checkout changed");
  assertSprintWritten(spaced, r);
});

test("only the line ending is removed from the top level git reports", () => {
  const reported = path.join(tempDir("project-root-eol-"), "proj ");
  for (const eol of ["\n", "\r\n"]) {
    const script =
      `require("child_process").execFileSync = () => ${JSON.stringify(reported + eol)};` +
      `const { resolveProjectRoot } = require(${JSON.stringify(path.join(REPO, "scripts", "sprint", "project-root.js"))});` +
      `process.stdout.write(JSON.stringify(resolveProjectRoot({ env: {} })));`;
    const r = node(["-e", script], REPO);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(JSON.parse(r.stdout).root, reported);
  }
});

test("a git command that cannot run does not turn a mismatch into a pass", () => {
  const { main, wt } = makeCheckouts();
  const { resolveProjectRoot } = require("./project-root");
  const broken = () => {
    throw new Error("git unavailable");
  };
  const r = resolveProjectRoot({ cwd: wt, env: { CLAUDE_PROJECT_DIR: main }, runGit: broken });
  assert.strictEqual(r.ok, false, JSON.stringify(r));
});

test("git variables set by a surrounding git hook do not change the answer", () => {
  const { main, wt } = makeCheckouts();
  const r = addSprint(wt, path.join(wt, "scripts"), { GIT_DIR: path.join(main, ".git") });
  assertSprintWritten(wt, r);
});

let failed = 0;
let skipped = 0;
try {
  for (const c of cases) {
    try {
      const reason = c.fn();
      if (reason) skipped++;
      process.stdout.write(reason ? `  skip  ${c.name} (${reason})\n` : `  ok    ${c.name}\n`);
    } catch (e) {
      failed++;
      process.stdout.write(`  FAIL  ${c.name}\n        ${String(e.message).split("\n").slice(0, 3).join("\n        ")}\n`);
    }
  }
} finally {
  for (const d of tempDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
    }
  }
}
process.stdout.write(`\nproject-root: ${cases.length - failed - skipped}/${cases.length} passed, ${skipped} skipped\n`);
process.exit(failed ? 1 : 0);
