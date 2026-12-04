"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const tp = require("./test-places");

const guard = tp.leakGuard();
const iso = tp.isolate();
test.after(() => { iso.restore(); guard.check(); });

const ROOT = path.resolve(__dirname, "..", "..", "..");
const DOC = fs.readFileSync(path.join(ROOT, ".claude", "commands", "portfolio", "move.md"), "utf8");
const sets = require("../../mc/permissions/sets.js");
const files = require("../../mc/permissions/settings-files.js");
const turbo = require("../../turbo/apply.js");

test("the steps run in order: dry run shown, wait for the person, then --apply", () => {
  const steps = DOC.split(/^\d\. /m).slice(1);
  assert.strictEqual(steps.length, 4);
  assert.match(steps[0], /scripts\/portfolio\/move\.js <project> <new place>`/);
  assert.match(steps[0], /dry run/);
  assert.match(steps[1], /move-backup\.js <project>`/);
  assert.match(steps[2], /^Wait for the person/);
  assert.match(steps[2], /No answer, or an unclear one, changes nothing/);
  assert.match(steps[2], /no person, stop after the two dry runs/);
  assert.match(steps[3], /On the person's clear yes/);
});

test("--apply appears only after the wait step, backup before the move, and never ahead of the answer", () => {
  const waitAt = DOC.indexOf("3. Wait for the person");
  const first = DOC.indexOf("--apply");
  assert.ok(waitAt > 0 && first > waitAt, "the first --apply comes after the wait step");
  const stepFour = DOC.slice(DOC.indexOf("4. On the person's clear yes"));
  assert.ok(stepFour.indexOf("move-backup.js <project> --apply") < stepFour.indexOf("move.js <project> <new place> --apply"));
  for (const line of DOC.split("\n")) {
    if (/--apply/.test(line)) assert.ok(DOC.indexOf(line) > waitAt, line);
  }
  assert.match(DOC, /Do not combine them and do not run any of them ahead of the answer/);
});

test("the text holds no raw push line, and no word that deletes", () => {
  assert.ok(!/git\s+push/i.test(DOC));
  const description = /^description:\s*(.*)$/m.exec(DOC)[1];
  assert.ok(!/delet|drop|purge/i.test(description));
});

test("the command is model-startable: no typed-only flag, and the text says what the person must know", () => {
  assert.ok(!/disable-model-invocation/.test(DOC));
  assert.match(DOC, /cannot move its own project/);
  assert.match(DOC, /another project's session, or from a terminal/);
  assert.match(DOC, /proven on Windows only/);
  assert.match(DOC, /Renaming the repository on GitHub is not done/);
  assert.match(DOC, /--save-as-is/);
});

test("the shipped text is free of anything personal or machine-specific", () => {
  const texts = [DOC, ...["host.js", "push.js", "../move-backup.js"].map((f) => fs.readFileSync(path.join(__dirname, f), "utf8"))];
  for (const t of texts) {
    assert.ok(!/warpos/i.test(t));
    assert.ok(!/[A-Za-z]:[\\/]Users[\\/]/.test(t));
    assert.ok(!/\/Users\/[A-Za-z]/.test(t));
  }
});

function covers(rule, command) {
  const m = typeof rule === "string" && /^(?:Bash|PowerShell)(?:\(([\s\S]*)\))?$/.exec(rule.trim());
  if (!m) return false;
  if (m[1] === undefined) return true;
  return files.rulePattern(m[1]).test(command);
}

const SCRIPTS = ["scripts/portfolio/move.js", "scripts/portfolio/move-backup.js"];
const ABS = path.join(ROOT, "scripts", "portfolio").replace(/\\/g, "/");
function commandLines() {
  const out = [];
  for (const s of SCRIPTS) {
    const base = path.basename(s);
    for (const p of [s, `./${s}`, `${ABS}/${base}`, `${ABS}/${base}`.replace(/\//g, "\\"), s.replace(/\//g, "\\")]) {
      for (const q of [p, `"${p}"`]) {
        out.push(`node ${q} proj C:/new/place`);
        out.push(`node ${q} proj C:/new/place --apply --plan abc123`);
        out.push(`node ${q} --undo C:/a C:/b`);
        out.push(`node ${q} proj --apply --plan abc123`);
      }
    }
  }
  return out;
}
const covering = (rules) => rules.filter((r) => commandLines().some((c) => covers(r, c)));

function preApproved() {
  const speed = Object.values(turbo.SCOPE_PERMISSIONS).flat();
  return {
    "default rows (all of them)": sets.defaultAllow(),
    "ask-first set": sets.askFirstAllow(),
    "speed profile": speed,
  };
}

test("the matcher used here agrees with the permissions code on the grant command", () => {
  const rules = ["Bash(node *)", "Bash(node scripts/*)", "Bash(node scripts/mc/*)", "Bash(git *)", "Bash(node scripts/mode-set.js *)", "Bash", "Edit(./**)", "Bash(node scripts/portfolio/*)", "Bash(node scripts/mc/permissions/gr*.js default)"];
  const commands = files.grantCommands(ROOT);
  for (const rule of rules) {
    const named = /grant\.js/.test(rule);
    if (named) continue;
    assert.strictEqual(files.coversGrant(rule, ROOT), commands.some((c) => covers(rule, c)), rule);
  }
});

test("no pre-approved set (default rows, ask-first, speed profile) covers move.js or move-backup.js", () => {
  for (const [name, rules] of Object.entries(preApproved())) {
    assert.ok(rules.length > 0, name);
    assert.deepStrictEqual(covering(rules), [], `${name} must not let the move commands run without asking`);
  }
});

test("the pin has teeth: planted covering rules are found in every set, and a harmless one is not", () => {
  const planted = ["Bash(node scripts/portfolio/move.js *)", "Bash(node scripts/portfolio/*)", "Bash(node *)", "Bash(node scripts/portfolio/move-backup.js *)", "Bash", "Bash(node scripts/portfolio/move*)"];
  for (const [name, rules] of Object.entries(preApproved())) {
    for (const rule of planted) assert.deepStrictEqual(covering([...rules, rule]), [rule], `${name} + ${rule}`);
  }
  assert.deepStrictEqual(covering(["Bash(node scripts/portfolio/register.js *)", "Edit(./**)", "Bash(node scripts/portfolio/mover.js *)"]), []);
  assert.ok(!covers("Bash(node scripts/portfolio/move.js *)", "node scripts/portfolio/move.jsx x"));
});

const move = require("../move");
const backup = require("../move-backup");

const accepts = (parse, argv) => { try { return !parse(argv).error; } catch (e) { return false; } };
const moveAccepts = (argv) => accepts(move.parseArgs, argv);
const backupAccepts = (argv) => accepts(backup.parseArgs, argv);

function shownCommands() {
  const fill = (t) => t.replace(/<backup plan id>|<plan id>/g, "abc123").replace(/<new place>/g, "dest").replace(/<project>/g, "proj");
  const re = /`(node scripts\/portfolio\/(move|move-backup)\.js[^`]*)`/g;
  return [...DOC.matchAll(re)].map((m) => ({ script: m[2], argv: fill(m[1]).split(/\s+/).slice(2) }));
}

test("every command the text shows is accepted by the script it names", () => {
  const shown = shownCommands();
  assert.ok(shown.some((c) => c.script === "move" && c.argv.includes("--apply")));
  assert.ok(shown.some((c) => c.script === "move-backup" && c.argv.includes("--apply")));
  for (const { script, argv } of shown) {
    if (script === "move") {
      const a = move.parseArgs(argv);
      assert.ok(!a.error, argv.join(" "));
      assert.strictEqual(a.pos.length, 2, `${argv.join(" ")}: the project and the new place`);
      assert.strictEqual(a.apply, a.plan !== null, `${argv.join(" ")}: --apply goes with --plan`);
    } else {
      const o = backup.parseArgs(argv);
      assert.strictEqual(o.target, "proj");
      assert.strictEqual(o.apply, o.plan !== null);
    }
  }
});

test("every flag the text names is accepted by a script, and a flag no script knows is not", () => {
  const named = [...new Set(DOC.match(/--[a-z][a-z-]*/g))];
  assert.ok(named.length >= 3, named.join(" "));
  for (const flag of named) {
    const moveOk = moveAccepts(["p", "q", flag, "v"]) || moveAccepts(["p", "q", flag]);
    const backupOk = [["p", flag], ["p", flag, "v"], ["p", "--apply", flag, "v"], ["p", flag, "--plan", "v"]].some(backupAccepts);
    assert.ok(moveOk || backupOk, `${flag} is accepted by neither script`);
  }
  assert.ok(!moveAccepts(["p", "q", "--no-such-flag"]) && !backupAccepts(["p", "--no-such-flag"]));
});

test("the lines the text relies on are printed by the scripts", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
  assert.match(DOC, /prints a plan id and the exact line/);
  assert.match(read("../move.js"), /Plan id: \$\{id\}/);
  assert.match(read("../move.js"), /To do it, run:/);
  assert.match(read("../move-backup.js"), /Plan id: \$\{id\}/);
  assert.match(read("../move-backup.js"), /To do it, run: node/);
  assert.match(DOC, /the one undo line it ends with/);
  assert.match(read("engine.js"), /To undo, run:/);
  assert.match(DOC, /offers a backup to GitHub/);
  assert.match(read("inspect.js"), /"BACKUP_PUSH"/);
});

test("nothing the scripts print or the text says tells a person to prune", () => {
  for (const f of ["../move.js", "../move-backup.js", "engine.js", "plan-text.js", "inspect.js", "push.js"]) {
    assert.ok(!/prune/i.test(fs.readFileSync(path.join(__dirname, f), "utf8")), `${f} mentions prune`);
  }
  assert.ok(!/prune/i.test(DOC));
});
