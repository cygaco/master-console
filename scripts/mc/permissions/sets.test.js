"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const sets = require("./sets.js");

const REPO = path.resolve(__dirname, "..", "..", "..");

const ASK_FIRST = [
  "Bash(node scripts/mode-set.js *)",
  "Bash(node scripts/checks/adhoc-team-hygiene.js *)",
  "Bash(node scripts/dispatch/harness-spawn-model.js *)",
  "Bash(node scripts/trackers/validate.js *)",
  "Bash(node scripts/skills/skill-hook-points.js *)",
  "Bash(node scripts/hooks/first-run.js *)",
  "Bash(node scripts/mc/permissions/screen.js *)",
  "Bash(node scripts/sprint/ticket.js *)",
  "Bash(node scripts/sprint/add-sprint.js *)",
  "Bash(node scripts/sprint/validate-autonomy-config.js *)",
];
const DEFAULT = [
  ...ASK_FIRST,
  "Edit(./**)",
  "Bash(git *)",
  "Bash(node scripts/dispatch-claude.js *)",
  "Bash(MC_DISPATCH_BACKGROUND=1 node scripts/dispatch-claude.js *)",
];
const BUILDER_RULES = DEFAULT.slice(-2);

function allows(rule, command) {
  const m = /^Bash\(([\s\S]*)\)$/.exec(rule);
  if (!m) return false;
  const body = m[1];
  if (!body.endsWith(" *")) return body === command;
  const prefix = body.slice(0, -2);
  return command === prefix || command.startsWith(`${prefix} `);
}

function allScripts(dir = path.join(REPO, "scripts"), out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) allScripts(p, out);
    else if (/\.[cm]?js$/.test(e.name)) out.push(path.relative(REPO, p).replace(/\\/g, "/"));
  }
  return out;
}

const NEVER = [
  ...new Set([
    ...sets.FORBIDDEN_SCRIPTS,
    ...allScripts().filter((s) => /release|publish|install|update/i.test(path.basename(s))),
  ]),
];

test("the ask-first list is exactly the pinned rules", () => {
  assert.deepEqual(sets.askFirstAllow(), ASK_FIRST);
});

test("the default list is exactly the pinned rules", () => {
  assert.deepEqual(sets.defaultAllow(), DEFAULT);
  assert.deepEqual(sets.defaultAllow({ without: [] }), DEFAULT);
});

test("leaving a row out removes its rules only; an unknown row is refused", () => {
  const less = sets.defaultAllow({ without: ["R2"] });
  assert.ok(!less.includes("Bash(git *)"));
  assert.deepEqual(less, DEFAULT.filter((r) => r !== "Bash(git *)"));
  assert.deepEqual(sets.defaultAllow({ without: ["R1", "R2", "R3"] }), ASK_FIRST);
  assert.throws(() => sets.defaultAllow({ without: ["R9"] }));
});

test("no rule allows the command that grants more", () => {
  const command = `node ${sets.GRANT_SCRIPT} default`;
  assert.equal(sets.GRANT_SCRIPT, "scripts/mc/permissions/grant.js");
  for (const rule of [...sets.askFirstAllow(), ...sets.defaultAllow()]) assert.equal(allows(rule, command), false, rule);
});

test("the prefix check itself matches a rule's own command, bare and with arguments", () => {
  assert.equal(allows("Bash(git *)", "git"), true);
  assert.equal(allows("Bash(git *)", "git push"), true);
  assert.equal(allows("Bash(git *)", "gitk"), false);
});

test("no rule allows a never-listed script, except the builder command in its own row", () => {
  assert.ok(NEVER.length > sets.FORBIDDEN_SCRIPTS.length, "release, publish, install and update scripts were found");
  for (const script of NEVER) {
    for (const command of [`node ${script}`, `node ${script} --apply`, `MC_DISPATCH_BACKGROUND=1 node ${script} x`]) {
      for (const rule of sets.defaultAllow()) {
        if (script === "scripts/dispatch-claude.js" && BUILDER_RULES.includes(rule)) continue;
        assert.equal(allows(rule, command), false, `${rule} allows ${command}`);
      }
      for (const rule of sets.askFirstAllow()) assert.equal(allows(rule, command), false, `${rule} allows ${command}`);
    }
  }
});

test("no rule runs inline node code, and none is broader than meant", () => {
  for (const rule of sets.defaultAllow()) {
    const words = rule.replace(/^\w+\(|\)$/g, "").split(/\s+/);
    for (const flag of ["-e", "-p", "--eval", "--print", "-r", "--require"]) {
      assert.ok(!words.some((w) => w === flag || w.startsWith(`${flag}=`)), `${rule} has ${flag}`);
    }
    if (rule.startsWith("Bash(")) {
      assert.match(rule, /^Bash\([^*]* \*\)$/, `${rule}: one wildcard, at the end`);
    } else {
      assert.match(rule, /^Edit\([^*]*\*\*\)$/, `${rule}: an edit rule limited to a folder`);
    }
    assert.ok(rule !== "Write" && !rule.startsWith("Write("), rule);
    assert.ok(rule !== "Bash(node *)" && rule !== "Bash(*)", rule);
  }
});

test("every listed command is a script on disk and none is on the never list", () => {
  assert.equal(sets.ENGINE_COMMANDS.length, 10);
  for (const c of sets.ENGINE_COMMANDS) {
    if (c.script !== sets.SCREEN_SCRIPT) assert.ok(fs.existsSync(path.join(REPO, c.script)), c.script);
    assert.ok(!NEVER.includes(c.script), c.script);
    assert.ok(typeof c.why === "string" && c.why.length > 0, c.script);
  }
});

test("the screen script is on disk", () => {
  assert.ok(fs.existsSync(path.join(REPO, sets.SCREEN_SCRIPT)), sets.SCREEN_SCRIPT);
});
