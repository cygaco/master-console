"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const sets = require("./sets.js");

const SCREEN = path.join(__dirname, "screen.js");
function project(localAllow, allow = sets.askFirstAllow()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "perm-screen-"));
  test.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(root, "_mc", "settings"), { recursive: true });
  fs.writeFileSync(path.join(root, "_mc", "settings", "defaults.json"), "{}\n");
  fs.writeFileSync(path.join(root, ".claude", "framework-installed.json"), "{}\n");
  fs.writeFileSync(path.join(root, ".claude", "settings.json"), JSON.stringify({ permissions: { allow } }));
  if (localAllow) {
    fs.writeFileSync(path.join(root, ".claude", "settings.local.json"), localAllow);
  }
  return root;
}
const local = (rules) => JSON.stringify({ permissions: { allow: rules } });
const runIn = (root, ...args) =>
  spawnSync(process.execPath, [SCREEN, ...args], {
    encoding: "utf8",
    timeout: 20000,
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  });
const PLAIN = project();
const run = (...args) => runIn(PLAIN, ...args);
const flat = (s) => s.replace(/\s+/g, " ");

test("the screen says its parts in order, with the risk directly before the question", () => {
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  const text = flat(r.stdout);
  const at = (needle) => {
    const i = text.indexOf(needle);
    assert.ok(i >= 0, `missing: ${needle}`);
    return i;
  };
  const order = [
    at("The default lets the agent edit this project's files and run git, Master Console's builder command and its bookkeeping commands without asking you first."),
    at("What keeps you covered: commit your work often"),
    at("(auto mode)"),
    at("not every plan"),
    at("/mc:permissions ask-first"),
    at("Would you like to continue with the default?"),
    at("yes continue with the default"),
    at("change see what the default allows"),
    at("ask have the agent ask before"),
  ];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  const lines = r.stdout.split(/\r?\n/);
  assert.deepEqual(lines.slice(2, 4), [
    "The default lets the agent edit this project's files and run git, Master Console's builder",
    "command and its bookkeeping commands without asking you first.",
  ]);
  const yes = lines.findIndex((l) => l.startsWith("  yes "));
  assert.deepEqual(lines.slice(yes, yes + 5), [
    "  yes      continue with the default (Claude Code then asks you once to confirm, unless its auto",
    "           mode or a rule of your own already allows it)",
    "  change   see what the default allows, and leave parts out",
    "  ask      have the agent ask before it edits files or runs any command but its bookkeeping",
    "           commands",
  ]);
  for (const line of lines) if (!line.startsWith("Worth knowing:")) assert.ok(line.length < 100, line);
  const risk = lines.findIndex((l) =>
    l.includes("text the agent reads (web pages, issues, files from others) can mislead it into running a program or throwing away uncommitted work"),
  );
  assert.ok(risk >= 0, "the risk is one line");
  assert.equal(lines[risk + 1], "Would you like to continue with the default?");
  assert.doesNotMatch(r.stdout, /\bsafe\b/i);
});

test("the chart has one entry for each row of the one list", () => {
  const r = run("--chart");
  assert.equal(r.status, 0, r.stderr);
  const text = flat(r.stdout);
  for (const row of [...sets.DEFAULT_ROWS, sets.BOOKKEEPING_ROW]) {
    assert.ok(row.implication && row.implication.toLowerCase() !== "none", row.id);
    assert.ok(text.includes(`${row.id} The agent may: ${row.plain}`), `${row.id} plain words`);
    assert.ok(text.includes(flat(row.implication)), `${row.id} implication`);
  }
  assert.ok(text.includes(`${sets.ENGINE_COMMANDS.length} named commands`));
  assert.ok(text.includes('To leave parts out, say which (for example "leave out R2").'));
  for (const line of r.stdout.split(/\r?\n/)) assert.ok(line.length < 100, line);
  assert.doesNotMatch(r.stdout, /\bsafe\b/i);
});

test("an unknown flag is refused", () => {
  for (const args of [["--root"], ["--chart", "x"], ["somewhere"]]) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(" "));
    assert.equal(r.stdout, "");
  }
});

test("with another rule kept, the screen does not offer 'asking first at any time' and names the rule", () => {
  const r = runIn(project(local(["Bash(git *)"])));
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(flat(r.stdout), /asking first at any time/);
  assert.ok(flat(r.stdout).includes("/mc:permissions ask-first"), r.stdout);
  assert.ok(flat(r.stdout).includes("Allowed now besides the bookkeeping commands: Bash(git *)."), r.stdout);
});

test("with another rule kept, the screen's ask choice does not say the agent will ask", () => {
  const r = runIn(project(local(["Bash(git *)"])));
  assert.doesNotMatch(flat(r.stdout), /have the agent ask|asks? (you )?first/);
  assert.ok(flat(r.stdout).includes("ask take back the permissions Master Console added"), r.stdout);
});

test("with another rule kept, the chart does not say the agent will ask, and names the rule", () => {
  const r = runIn(project(local(["Bash(git *)"])), "--chart");
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(flat(r.stdout), /have the agent ask|asks? (you )?first/);
  assert.ok(flat(r.stdout).includes("Bash(git *)"), r.stdout);
  for (const line of r.stdout.split(/\r?\n/)) assert.ok(line.length < 100, line);
});

test("a rule in settings.json counts too, and settings that cannot be read give no 'ask first' claim", () => {
  const inSettings = project(null, [...sets.askFirstAllow(), "Write"]);
  const broken = project("{ not json");
  for (const args of [[], ["--chart"]]) {
    for (const [root, said] of [[inSettings, "Write"], [broken, "could not be read"]]) {
      const r = runIn(root, ...args);
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(flat(r.stdout), /have the agent ask|asking first at any time/);
      assert.ok(flat(r.stdout).includes(said), r.stdout);
    }
  }
});

test("when a deny rule wins over a listed allow rule, the screen and the chart say so", () => {
  const clause = "Allowed now besides the bookkeeping commands: Bash(git *) (an ask or deny rule of yours still wins over these).";
  const rules = { allow: ["Bash(git *)"] };
  const denied = project(JSON.stringify({ permissions: { ...rules, deny: ["Bash(git push *)"] } }));
  const open = project(JSON.stringify({ permissions: rules }));
  for (const args of [[], ["--chart"]]) {
    const r = runIn(denied, ...args);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(flat(r.stdout).includes(clause), r.stdout);
    for (const line of r.stdout.split(/\r?\n/)) if (!line.startsWith("Worth knowing:")) assert.ok(line.length < 100, line);
    assert.doesNotMatch(flat(runIn(open, ...args).stdout), /still wins/);
  }
});
