"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { compile, olderBroadRulesSentence, endingWith } = require("./compile.js");
const { writeProductSettings } = require("../scaffold-core");

const ROOT = path.resolve(__dirname, "../../..");
const LOCAL = ".claude/settings.local.json";
const SETTINGS = ".claude/settings.json";
const OLDER = [
  "Bash(npm run *)", "Bash(node *)", "Bash(git *)", "Bash(ls *)", "Bash(pwd)", "Bash(which *)", "Bash(cat *)",
  "Bash(head *)", "Read", "Edit", "Write", "Glob", "Grep", "Agent",
];
const START = "Older broad allow rules are in ";
const START_DRY = "Older broad allow rules would be kept in ";

const json = (v) => JSON.stringify(v, null, 2) + "\n";
function write(root, rel, value) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, json(value));
}
const allowOf = (root, rel) => JSON.parse(fs.readFileSync(path.join(root, rel), "utf8")).permissions.allow;

function product(t, allow) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mc-broad-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, "_mc/settings/defaults.json", { permissions: { allow: ["Bash(node scripts/mode-set.js *)"], deny: [], ask: [] } });
  write(root, SETTINGS, { permissions: { allow } });
  return root;
}
const run = (root, extra = {}) => {
  const r = compile({ root, ...extra });
  assert.ok(r.ok, r.error);
  return r.report.lines;
};
const sentences = (lines) => lines.filter((l) => l.includes(START));
const named = (s) => [...s.matchAll(/"([^"]+)"/g)].map((m) => m[1]);

test("all of the older rules: one closing sentence names them all and how to be asked again", (t) => {
  const root = product(t, OLDER);
  const lines = run(root);
  const found = sentences(lines);
  assert.strictEqual(found.length, 1, lines.join("\n"));
  assert.strictEqual(lines[lines.length - 1], found[0]);
  assert.deepStrictEqual(named(found[0]), OLDER);
  assert.match(found[0], /run, without asking, any command they match, for example any node program or any git command;/);
  assert.match(found[0], /deleting those lines from \.claude\/settings\.local\.json takes them away\.$/);
  assert.ok(!/\bask(s|ed)? before|\bsafe/i.test(found[0]), found[0]);
  assert.deepStrictEqual(allowOf(root, LOCAL), OLDER);
});

test("only some of them: the sentence names exactly those", (t) => {
  const lines = run(product(t, ["Edit", "Bash(make test)", "Bash(git *)"]));
  const [s] = sentences(lines);
  assert.ok(s, lines.join("\n"));
  assert.deepStrictEqual(named(s), ["Bash(git *)", "Edit"]);
  assert.match(s, /for example any git command/);
  assert.ok(!s.includes("node program"), s);
});

test("none of them: no such sentence", (t) => {
  const lines = run(product(t, ["Bash(make test)", "Bash(git status)"]));
  assert.match(lines.join("\n"), /Bash\(make test\)/);
  assert.strictEqual(sentences(lines).length, 0, lines.join("\n"));
});

test("a deny of one of those strings is not named as an allow", (t) => {
  const root = product(t, []);
  write(root, SETTINGS, { permissions: { deny: ["Edit"] } });
  assert.strictEqual(sentences(run(root)).length, 0);
});

test("a second compile does not say it again", (t) => {
  const root = product(t, OLDER);
  run(root);
  assert.strictEqual(sentences(run(root)).length, 0);
});

test("a dry run writes nothing, and the sentence names the file the rules would go to", (t) => {
  const root = product(t, ["Bash(git *)"]);
  const [s] = run(root, { dryRun: true }).filter((l) => l.includes(START_DRY));
  assert.ok(s);
  assert.ok(s.startsWith(`${START_DRY}${LOCAL}: `), s);
  assert.ok(!s.includes(" are in "), s);
  assert.ok(!fs.existsSync(path.join(root, LOCAL)));
});

test("the sentence names whichever file it is given, and offers neither a command nor a promise", () => {
  for (const file of [SETTINGS, LOCAL]) {
    const s = olderBroadRulesSentence(OLDER, file);
    assert.strictEqual(s.split(file).length - 1, 2, s);
    assert.ok(!/ask-first|\bsafe/i.test(s), s);
    assert.ok(!s.includes("\n"), s);
  }
  assert.strictEqual(olderBroadRulesSentence(["Bash(make test)"], LOCAL), null);
});

test("lines added after the compile's leave the sentence last, once", () => {
  assert.deepStrictEqual(endingWith(["a", "S", "note"], "S"), ["a", "note", "S"]);
  assert.deepStrictEqual(endingWith(["a", "note"], null), ["a", "note"]);
});

test("the settings step of an install prints the sentence once over its two writes", (t) => {
  const root = product(t, OLDER);
  const lines = [];
  const log = (status, msg) => lines.push(msg);
  const carried = path.join(root, "before.json");
  fs.copyFileSync(path.join(root, SETTINGS), carried);
  const carry = { ownFrom: carried, priorDefaults: null, cleanup: () => {} };
  const say = console.log;
  console.log = () => {};
  try {
    writeProductSettings({ target: root, mcRoot: ROOT, log, carry });
    writeProductSettings({ target: root, mcRoot: ROOT, log, carry, updateLocalHooks: true });
  } finally {
    console.log = say;
  }
  assert.strictEqual(sentences(lines).length, 1, lines.join("\n"));
});
