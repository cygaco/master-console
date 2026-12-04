"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const sets = require("./sets.js");

const REPO = path.resolve(__dirname, "..", "..", "..");
const GRANT = path.join(__dirname, "grant.js");
const ASK = path.join(__dirname, "ask-first.js");

const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const settings = (root) => path.join(root, ".claude", "settings.json");
const local = (root) => path.join(root, ".claude", "settings.local.json");
const record = (root) => path.join(root, ".claude", "runtime", "permissions-choice.jsonl");
const allowOf = (f) => (fs.existsSync(f) ? (readJson(f).permissions || {}).allow || [] : []);
const lines = (f) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const ROW_RULES = sets.DEFAULT_ROWS.flatMap((r) => r.rules);
const effective = (root) => [...new Set([...allowOf(settings(root)), ...allowOf(local(root))])];

const USER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "perm-user-"));
test.after(() => fs.rmSync(USER_DIR, { recursive: true, force: true }));

process.env.GIT_CONFIG_GLOBAL = path.join(USER_DIR, "gitconfig");
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, "");
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.XDG_CONFIG_HOME = USER_DIR;

function run(script, args, input = "", userDir = USER_DIR) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: userDir };
  delete env.CLAUDE_PROJECT_DIR;
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env, input, timeout: 60000 });
}
const ok = (r) => assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);

function snapshot(dir, base = dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) snapshot(p, base, out);
    else out[path.relative(base, p)] = fs.readFileSync(p, "utf8");
  }
  return out;
}

function project(t, ownLocal) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "perm-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(root, "_mc", "settings"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude", "framework-installed.json"), "{}\n");
  const defaults = readJson(path.join(REPO, "_mc", "settings", "defaults.json"));
  defaults.permissions = { ...defaults.permissions, allow: sets.askFirstAllow() };
  const defaultsFile = path.join(root, "_mc", "settings", "defaults.json");
  fs.writeFileSync(defaultsFile, JSON.stringify(defaults, null, 2) + "\n");
  if (ownLocal) fs.writeFileSync(local(root), JSON.stringify(ownLocal, null, 2) + "\n");
  ok(
    spawnSync(
      process.execPath,
      [path.join(REPO, "scripts/mc/settings/compile.js"), "--defaults", defaultsFile, "--local", local(root),
        "--out", settings(root), "--no-carry", "--json"],
      { encoding: "utf8", cwd: root },
    ),
  );
  return root;
}

test("default grants every row, records what it added and keeps a named copy", (t) => {
  const root = project(t);
  const before = fs.readFileSync(settings(root), "utf8");
  const r = run(GRANT, ["default", "--root", root]);
  ok(r);
  assert.deepEqual(effective(root), sets.defaultAllow());
  assert.deepEqual(allowOf(local(root)), ROW_RULES);
  const [entry] = lines(record(root));
  assert.equal(entry.choice, "default");
  assert.deepEqual(entry.added, ROW_RULES);
  const copy = /(\.mc-backup\/[^\s]+)/.exec(r.stdout);
  assert.ok(copy, `the copy's path is printed: ${r.stdout}`);
  const stamp = copy[1].split("/")[1];
  assert.equal(fs.readFileSync(path.join(root, ".mc-backup", stamp, ".claude", "settings.json"), "utf8"), before);
  for (const row of sets.DEFAULT_ROWS) assert.ok(r.stdout.includes(row.plain), row.plain);
});

test("leaving a row out grants the others only", (t) => {
  const root = project(t);
  ok(run(GRANT, ["default", "--without", "R2", "--root", root]));
  assert.deepEqual(effective(root), sets.defaultAllow({ without: ["R2"] }));
  assert.ok(!allowOf(local(root)).includes("Bash(git *)"));
});

test("asking first removes what was added, by name, and keeps the person's own rule", (t) => {
  const root = project(t, { env: { MINE: "1" }, permissions: { allow: ["Bash(git *)"] } });
  ok(run(GRANT, ["default", "--root", root]));
  const added = ROW_RULES.filter((x) => x !== "Bash(git *)");
  assert.deepEqual(lines(record(root))[0].added, added);
  const r = run(ASK, ["--root", root]);
  ok(r);
  for (const rule of added) assert.ok(r.stdout.includes(rule), rule);
  assert.deepEqual(allowOf(local(root)), ["Bash(git *)"]);
  assert.equal(readJson(local(root)).env.MINE, "1");
  assert.deepEqual(effective(root), [...sets.askFirstAllow(), "Bash(git *)"]);
  const last = lines(record(root)).at(-1);
  assert.equal(last.choice, "ask-first");
  assert.deepEqual(last.removed, added);
  assert.match(r.stdout, /\.mc-backup\//);
});

test("a rule typed straight into settings.json is kept by the grant and by asking first", (t) => {
  const root = project(t);
  const typed = ["Bash(npm test *)", "Bash(git *)"];
  const doc = readJson(settings(root));
  doc.permissions.allow.push(...typed);
  doc.env = { ...doc.env, TYPED_BY_HAND: "1" };
  fs.writeFileSync(settings(root), JSON.stringify(doc, null, 2) + "\n");

  ok(run(GRANT, ["default", "--root", root]));
  for (const rule of [...typed, ...ROW_RULES]) assert.ok(effective(root).includes(rule), rule);
  for (const rule of typed) assert.ok(allowOf(local(root)).includes(rule), rule);
  const added = ROW_RULES.filter((x) => !typed.includes(x));
  assert.deepEqual(lines(record(root))[0].added, added);

  const after = readJson(settings(root));
  after.permissions.allow.push("Bash(npm run build *)");
  fs.writeFileSync(settings(root), JSON.stringify(after, null, 2) + "\n");

  ok(run(ASK, ["--root", root]));
  const kept = [...typed, "Bash(npm run build *)"];
  assert.deepEqual(allowOf(local(root)).sort(), [...kept].sort());
  assert.deepEqual(effective(root).sort(), [...sets.askFirstAllow(), ...kept].sort());
  assert.deepEqual(lines(record(root)).at(-1).removed, added);
  assert.equal(readJson(settings(root)).env.TYPED_BY_HAND, "1");
});

test("asking first after a plain grant is back to the ask-first list exactly", (t) => {
  const root = project(t);
  ok(run(GRANT, ["default", "--root", root]));
  ok(run(ASK, ["--root", root]));
  assert.deepEqual(effective(root), sets.askFirstAllow());
});

test("asking first on a fresh install removes nothing and records the choice", (t) => {
  const root = project(t);
  const before = fs.readFileSync(settings(root), "utf8");
  const r = run(ASK, ["--root", root]);
  ok(r);
  assert.match(r.stdout, /already asks/);
  assert.equal(r.stdout.trim().split("\n").length, 1);
  assert.equal(fs.readFileSync(settings(root), "utf8"), before);
  assert.ok(!fs.existsSync(local(root)));
  assert.deepEqual(lines(record(root)).map((l) => [l.choice, l.removed]), [["ask-first", []]]);
});

test("a dry run writes nothing", (t) => {
  const root = project(t);
  const before = snapshot(root);
  ok(run(GRANT, ["default", "--dry-run", "--root", root]));
  assert.deepEqual(snapshot(root), before);
  ok(run(GRANT, ["default", "--root", root]));
  const granted = snapshot(root);
  ok(run(ASK, ["--dry-run", "--root", root]));
  assert.deepEqual(snapshot(root), granted);
});

test("a network path or a folder without an install is refused with no write", (t) => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "perm-empty-"));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  for (const [script, first] of [[GRANT, ["default"]], [ASK, []]]) {
    for (const bad of ["\\\\nohost.invalid\\share\\x", "//nohost.invalid/share/x"]) {
      const r = run(script, [...first, "--root", bad]);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /a network path is refused/);
    }
    const r = run(script, [...first, "--root", empty]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /no Master Console install/);
    assert.deepEqual(fs.readdirSync(empty), []);
  }
});

test("--yes, unknown flags and unknown rows are refused with no write", (t) => {
  const root = project(t);
  const before = snapshot(root);
  for (const [script, args] of [
    [GRANT, ["default", "--yes"]],
    [GRANT, ["default", "--force"]],
    [GRANT, ["default", "--without", "R9"]],
    [GRANT, ["ask-first"]],
    [GRANT, []],
    [ASK, ["--yes"]],
    [ASK, ["default"]],
  ]) {
    const r = run(script, [...args, "--root", root]);
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
  }
  assert.deepEqual(snapshot(root), before);
});

test("the grant does not run from a hook", (t) => {
  const root = project(t);
  const before = snapshot(root);
  const r = run(GRANT, ["default", "--root", root], JSON.stringify({ hook_event_name: "SessionStart" }));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /hook/);
  assert.deepEqual(snapshot(root), before);
});

test("settings that cannot be read are left as they are and nothing is granted", (t) => {
  const root = project(t);
  fs.writeFileSync(local(root), "{ not json");
  const before = snapshot(root);
  const r = run(GRANT, ["default", "--root", root]);
  assert.notEqual(r.status, 0);
  assert.deepEqual(snapshot(root), before);
});

test("the grant script never reads the record", () => {
  const src = fs.readFileSync(GRANT, "utf8");
  assert.ok(!src.includes("permissions-choice"));
  assert.ok(!src.includes("readAdded"));
  assert.doesNotMatch(src, /require\([^)]*ask-first/);
});

test("neither script that changes permissions can be on a list", () => {
  assert.ok(sets.FORBIDDEN_SCRIPTS.includes("scripts/mc/permissions/ask-first.js"));
  assert.ok(sets.FORBIDDEN_SCRIPTS.includes(sets.GRANT_SCRIPT));
});

const COVERING = [
  "Bash(node scripts/mc/permissions/grant.js default)",
  "Bash(node *)",
  "Bash(node scripts/*)",
  "Bash(node scripts/mc/permissions/grant.js:*)",
  "Bash(node scripts/mc/permissions/grant.js *)",
  "Bash",
  "Bash(*)",
  "Bash(* default)",
  "PowerShell(node *)",
  'Bash(node "scripts/mc/permissions/grant.js" default)',
  'Bash(node "./scripts/mc/permissions/grant.js" default)',
  "Bash(FOO=1 node scripts/mc/permissions/grant.js default)",
  "Bash(node.exe scripts/mc/permissions/grant.js:*)",
  "Bash(node --no-warnings scripts/mc/permissions/grant.js *)",
  "Bash(node /c/work/app/scripts/mc/permissions/grant.js:*)",
  "Bash(node scripts\\mc\\permissions\\Grant.js default)",
  "PowerShell(& node .\\scripts\\mc\\permissions\\grant.js default)",
  "Bash(node ./scripts/*)",
  'Bash(node "scripts/*)',
  "Bash(node scripts\\mc\\*)",
  "Bash(node:*)",
  "Bash(* R2)",
];
const NOT_COVERING = ["Bash(npm *)", "Bash(node scripts/mc/permissions/screen.js *)", "Bash(node scripts/mc/permissions/grant.json)", "Read",
  "Bash(n* foo)", "Bash(node -e *fs.writeFileSync*)", "Bash(npm test *)"];

const ASKS_AGAIN =
  "Claude Code will ask you again next time, unless its auto mode or another rule of your own allows it.";

function plant(file, rules) {
  const doc = fs.existsSync(file) ? readJson(file) : {};
  doc.permissions = { ...doc.permissions, allow: [...((doc.permissions || {}).allow || []), ...rules] };
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n");
}

const gone = (root, rule) => {
  assert.ok(!allowOf(local(root)).includes(rule), `${rule} is still in settings.local.json`);
  assert.ok(!allowOf(settings(root)).includes(rule), `${rule} is still in settings.json`);
};

for (const rule of ["Bash(node scripts/mc/permissions/grant.js default)", "Bash(node *)"]) {
  for (const [name, file] of [["settings.local.json", local], ["settings.json", settings]]) {
    test(`granting removes ${rule} from ${name} and names it`, (t) => {
      const root = project(t);
      plant(file(root), [rule]);
      const before = fs.readFileSync(file(root), "utf8");
      const r = run(GRANT, ["default", "--root", root]);
      assert.equal(r.status, 2, `${r.stdout}
${r.stderr}`);
      gone(root, rule);
      assert.ok(r.stdout.includes(`${rule}. ${ASKS_AGAIN}`), r.stdout);
      assert.ok(r.stderr.includes("Nothing was granted"), r.stderr);
      assert.deepEqual(effective(root), sets.askFirstAllow());
      assert.ok(!fs.existsSync(path.join(root, ".claude", "runtime", "permissions-choice.jsonl")));
      ok(run(GRANT, ["default", "--root", root]));
      assert.deepEqual(effective(root), sets.defaultAllow());
      const stamp = /\.mc-backup\/([^\s]+)/.exec(r.stdout)[1];
      const copy = path.join(root, ".mc-backup", stamp, ".claude", name);
      assert.equal(fs.readFileSync(copy, "utf8"), before);
    });
  }

  test(`asking first removes ${rule}, with or without an earlier grant`, (t) => {
    for (const granted of [false, true]) {
      const root = project(t);
      if (granted) ok(run(GRANT, ["default", "--root", root]));
      plant(local(root), [rule]);
      const r = run(ASK, ["--root", root]);
      ok(r);
      gone(root, rule);
      assert.ok(r.stdout.includes(`${rule}. ${ASKS_AGAIN}`), r.stdout);
      assert.match(r.stdout, /\.mc-backup\//);
      assert.deepEqual(effective(root), sets.askFirstAllow());
    }
  });
}

test("every rule form that covers the grant command is removed, and no other rule is", (t) => {
  const root = project(t, { permissions: { allow: [...COVERING, ...NOT_COVERING] } });
  const dry = run(ASK, ["--dry-run", "--root", root]);
  ok(dry);
  for (const rule of COVERING) assert.ok(dry.stdout.includes(`Would remove: ${rule}`), rule);
  for (const rule of NOT_COVERING) assert.ok(!dry.stdout.includes(`Would remove: ${rule}`), rule);
  ok(run(ASK, ["--root", root]));
  assert.deepEqual(allowOf(local(root)), NOT_COVERING);
});

test("a rule in the person's user-level settings stops the grant and is only reported by asking first", (t) => {
  const root = project(t);
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "perm-own-user-"));
  t.after(() => fs.rmSync(userDir, { recursive: true, force: true }));
  const userFile = path.join(userDir, "settings.json");
  const bytes = JSON.stringify({ permissions: { allow: ["Bash(node *)", "Bash(npm *)"] } });
  fs.writeFileSync(userFile, bytes);
  const before = snapshot(root);
  const g = run(GRANT, ["default", "--root", root], "", userDir);
  assert.equal(g.status, 2, `${g.stdout}\n${g.stderr}`);
  assert.ok(g.stderr.includes("Nothing was granted") && g.stderr.includes(userFile), g.stderr);
  assert.ok(g.stderr.includes("Bash(node *)") && !g.stderr.includes("Bash(npm *)"), g.stderr);
  assert.deepEqual(snapshot(root), before);
  for (const [script, args] of [[ASK, []]]) {
    const r = run(script, [...args, "--root", root], "", userDir);
    ok(r);
    const warnings = r.stdout.split("\n").filter((l) => l.includes(userFile));
    assert.equal(warnings.length, 1, r.stdout);
    assert.ok(warnings[0].includes("Bash(node *)"), warnings[0]);
    assert.ok(!r.stdout.includes("Bash(npm *)"), r.stdout);
    assert.equal(fs.readFileSync(userFile, "utf8"), bytes);
  }
});

const STILL = "Settings in your own Claude Code user folder, and its auto mode, still apply.";
const lastLine = (r) => r.stdout.trim().split("\n").at(-1).trim();

test("the grant's last line names every allow rule beyond the bookkeeping ones", (t) => {
  const root = project(t, { permissions: { allow: ["Write", "Bash(npm test *)"] } });
  const r = run(GRANT, ["default", "--without", "R1,R2,R3", "--root", root]);
  ok(r);
  assert.ok(lastLine(r).includes("Write") && lastLine(r).includes("Bash(npm test *)"), r.stdout);
  assert.ok(lastLine(r).endsWith(STILL), r.stdout);
});

test("asking first says the agent asks first only when nothing else is allowed", (t) => {
  const plain = project(t);
  ok(run(GRANT, ["default", "--root", plain]));
  const clean = run(ASK, ["--root", plain]);
  ok(clean);
  assert.ok(lastLine(clean).startsWith("The agent now asks first"), clean.stdout);
  assert.ok(lastLine(clean).endsWith(STILL), clean.stdout);

  for (const granted of [true, false]) {
    const root = project(t, { permissions: { allow: ["Write", "Bash(npm test *)"] } });
    if (granted) ok(run(GRANT, ["default", "--root", root]));
    const r = run(ASK, ["--root", root]);
    ok(r);
    assert.doesNotMatch(r.stdout, /asks first|already asks/);
    assert.match(lastLine(r), /allowed by rules already in your settings (.*), left as they are/i);
    assert.ok(lastLine(r).includes("Write") && lastLine(r).includes("Bash(npm test *)"), r.stdout);
    assert.ok(lastLine(r).endsWith(STILL), r.stdout);
  }
});

const WINS = "(an ask or deny rule of yours still wins over these)";

test("asking first with nothing to remove names what either project file still allows", (t) => {
  for (const file of [local, settings]) {
    const root = project(t);
    plant(file(root), ["Bash(npm test:*)"]);
    const r = run(ASK, ["--root", root]);
    ok(r);
    assert.doesNotMatch(r.stdout, /asks first|already asks/);
    assert.ok(lastLine(r).includes("left as they are: Bash(npm test:*)."), r.stdout);
    assert.ok(!r.stdout.includes(WINS), r.stdout);
  }
});

test("a list of allow rules says an ask or deny rule still wins, when either project file has one", (t) => {
  for (const [kind, file] of [["ask", local], ["deny", settings]]) {
    for (const [script, args, granted] of [
      [GRANT, ["default"], false],
      [ASK, [], false],
      [ASK, [], true],
    ]) {
      const root = project(t, { permissions: { allow: ["Bash(npm test *)"] } });
      if (granted) ok(run(GRANT, ["default", "--root", root]));
      const doc = readJson(file(root));
      doc.permissions[kind] = [...(doc.permissions[kind] || []), "Bash(git push *)"];
      fs.writeFileSync(file(root), JSON.stringify(doc, null, 2) + "\n");
      const r = run(script, [...args, "--root", root]);
      ok(r);
      assert.ok(lastLine(r).includes(WINS), r.stdout);
      assert.ok(lastLine(r).indexOf(WINS) > lastLine(r).indexOf("Bash(npm test *)"), r.stdout);
      assert.ok(lastLine(r).endsWith(STILL), r.stdout);
    }
  }
  const plain = project(t);
  const r = run(GRANT, ["default", "--root", plain]);
  ok(r);
  assert.ok(!r.stdout.includes(WINS), r.stdout);
});

const files = require("./settings-files.js");
const snapshotOf = (root) => path.join(root, ".claude", "runtime", "settings-pre-turbo.json");
const git = (root, ...args) => ok(spawnSync("git", ["-C", root, ...args], { encoding: "utf8" }));
const bytesOf = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null);
const both = (root) => [bytesOf(settings(root)), bytesOf(local(root))];
const NOT_IGNORED = 'add "/.claude/settings.local.json" to .gitignore, then run /mc:permissions again';

function refusedUnignored(root, r) {
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.ok(r.stderr.includes(NOT_IGNORED), r.stderr);
  assert.equal(r.stderr.trim().split("\n").length, 1, r.stderr);
}

test("in a git work tree that does not ignore the local settings file, nothing is granted or written", (t) => {
  const root = project(t, { permissions: { allow: ["Bash(npm test *)"] } });
  git(root, "init", "-q");
  const before = snapshot(root);
  const files0 = both(root);
  for (const extra of [[], ["--dry-run"]]) refusedUnignored(root, run(GRANT, ["default", ...extra, "--root", root]));
  assert.deepEqual(both(root), files0);
  assert.deepEqual(snapshot(root), before);
});

test("a local settings file git already tracks is not ignored", (t) => {
  const root = project(t, { permissions: { allow: [] } });
  git(root, "init", "-q");
  git(root, "add", "-f", ".claude/settings.local.json");
  fs.writeFileSync(path.join(root, ".gitignore"), "/.claude/settings.local.json\n");
  const files0 = both(root);
  refusedUnignored(root, run(GRANT, ["default", "--root", root]));
  assert.deepEqual(both(root), files0);
});

test("in a git work tree that ignores the local settings file, the default is granted", (t) => {
  const root = project(t);
  git(root, "init", "-q");
  fs.writeFileSync(path.join(root, ".gitignore"), "/.claude/settings.local.json\n");
  ok(run(GRANT, ["default", "--root", root]));
  assert.deepEqual(allowOf(local(root)), ROW_RULES);
});

test("outside a git work tree the default is granted", (t) => {
  const root = project(t);
  ok(run(GRANT, ["default", "--root", root]));
  assert.deepEqual(allowOf(local(root)), ROW_RULES);
});

test("a git error, or no git while .git is there, refuses the grant", (t) => {
  const broken = project(t);
  fs.writeFileSync(path.join(broken, ".git"), "not a git folder\n");
  const files0 = both(broken);
  refusedUnignored(broken, run(GRANT, ["default", "--root", broken]));
  assert.deepEqual(both(broken), files0);

  const root = project(t);
  git(root, "init", "-q");
  fs.writeFileSync(path.join(root, ".gitignore"), "/.claude/settings.local.json\n");
  const env = { CLAUDE_CONFIG_DIR: USER_DIR, SystemRoot: process.env.SystemRoot || "", PATH: USER_DIR };
  const r = spawnSync(process.execPath, [GRANT, "default", "--root", root], { encoding: "utf8", env, input: "", timeout: 60000 });
  refusedUnignored(root, r);
  assert.deepEqual(allowOf(local(root)), []);
});

test("asking first removes what a grant added from both project files", (t) => {
  for (const where of [[local, settings], [settings], [local]]) {
    const root = project(t);
    ok(run(GRANT, ["default", "--root", root]));
    for (const file of [local, settings]) {
      const doc = fs.existsSync(file(root)) ? readJson(file(root)) : {};
      const rest = ((doc.permissions || {}).allow || []).filter((x) => !ROW_RULES.includes(x));
      doc.permissions = { ...doc.permissions, allow: [...rest, ...(where.includes(file) ? ROW_RULES : [])] };
      fs.writeFileSync(file(root), JSON.stringify(doc, null, 2) + "\n");
    }
    ok(run(ASK, ["--root", root]));
    for (const rule of ROW_RULES) gone(root, rule);
  }
});

test("asking first removes what was added from the speed profile's snapshot too", (t) => {
  const covering = "Bash(node *)";
  for (const inProject of [true, false]) {
    const root = project(t);
    ok(run(GRANT, ["default", "--root", root]));
    const snap = { env: { KEPT: "1" }, permissions: { allow: ["Bash(npm test *)", ...ROW_RULES, covering] } };
    fs.mkdirSync(path.dirname(snapshotOf(root)), { recursive: true });
    fs.writeFileSync(snapshotOf(root), JSON.stringify(snap, null, 2) + "\n");
    if (!inProject) {
      for (const file of [local, settings]) {
        const doc = readJson(file(root));
        doc.permissions.allow = doc.permissions.allow.filter((x) => !ROW_RULES.includes(x));
        fs.writeFileSync(file(root), JSON.stringify(doc, null, 2) + "\n");
      }
    }
    const before = bytesOf(snapshotOf(root));
    ok(run(ASK, ["--dry-run", "--root", root]));
    assert.equal(bytesOf(snapshotOf(root)), before);
    const r = run(ASK, ["--root", root]);
    ok(r);
    assert.deepEqual(readJson(snapshotOf(root)), { env: { KEPT: "1" }, permissions: { allow: ["Bash(npm test *)"] } });
    for (const rule of ROW_RULES) assert.ok(r.stdout.includes(`Removed: ${rule}`), r.stdout);
    assert.ok(r.stdout.includes(`${covering}. ${ASKS_AGAIN}`), r.stdout);
    const stamp = /\.mc-backup\/([^\s]+)/.exec(r.stdout)[1];
    assert.equal(bytesOf(path.join(root, ".mc-backup", stamp, ".claude", "runtime", "settings-pre-turbo.json")), before);
  }
});

test("nothing is written through a link that leads out of the project", (t) => {
  for (const [script, args] of [[GRANT, ["default"]], [ASK, []], [ASK, ["--dry-run"]]]) {
    const root = project(t);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "perm-outside-"));
    t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
    const snap = JSON.stringify({ permissions: { allow: ["Bash(node *)"] } });
    fs.writeFileSync(path.join(outside, "settings-pre-turbo.json"), snap);
    const runtime = path.join(root, ".claude", "runtime");
    fs.rmSync(runtime, { recursive: true, force: true });
    try {
      fs.symlinkSync(outside, runtime, "junction");
    } catch (err) {
      t.skip(`this platform cannot make a folder link (${err.code})`);
      return;
    }
    const files0 = both(root);
    const r = run(script, [...args, "--root", root]);
    fs.rmSync(runtime, { force: true, recursive: false });
    assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /outside the project.*nothing was changed/);
    assert.deepEqual(both(root), files0);
    assert.deepEqual(snapshot(outside), { "settings-pre-turbo.json": snap });
    assert.ok(!fs.existsSync(path.join(root, ".mc-backup")));
  }
});

test("rows allowed only by settings.local.json are reported allowed", (t) => {
  const root = project(t);
  plant(local(root), ROW_RULES);
  assert.ok(!allowOf(settings(root)).includes(ROW_RULES[0]));
  assert.deepEqual(files.rowsAllowed(root, sets.DEFAULT_ROWS).map((r) => r.id), sets.DEFAULT_ROWS.map((r) => r.id));
});

test("with another rule kept in settings.local.json, asking first names it and says no 'asks first'", (t) => {
  for (const granted of [false, true]) {
    const root = project(t);
    if (granted) ok(run(GRANT, ["default", "--without", "R2", "--root", root]));
    plant(local(root), ["Bash(git *)"]);
    for (const extra of [["--dry-run"], [], []]) {
      const r = run(ASK, [...extra, "--root", root]);
      ok(r);
      assert.doesNotMatch(r.stdout, /asks first|already asks/);
      if (!extra.length) assert.ok(lastLine(r).includes("left as they are: Bash(git *)"), r.stdout);
    }
  }
});
