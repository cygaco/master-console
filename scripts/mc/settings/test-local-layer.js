"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { compile, convertLocalHooks } = require("./compile.js");
const { execHookEntry } = require("../../hooks/lib/hook-entry.js");

const LOCAL = ".claude/settings.local.json";
const SETTINGS = ".claude/settings.json";
const ex = (name) => execHookEntry(`scripts/hooks/${name}.js`);
const legacyCmd = (name) => `node "$CLAUDE_PROJECT_DIR/scripts/hooks/${name}.js"`;
const block = (matcher, ...hooks) => ({ matcher, hooks });
const DEFAULTS = {
  hooks: {
    PreToolUse: [block("Bash", ex("merge-guard"), ex("path-guard")), block("Edit|Write", ex("secret-guard"))],
    Stop: [block("", ex("session-stop"))],
  },
};
const USER = { type: "command", command: "node my-own.js" };

function root(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "mc-local-layer-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, "project");
  fs.mkdirSync(dir);
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(dir, "_mc/settings"), { recursive: true });
  fs.writeFileSync(path.join(dir, "_mc/settings/defaults.json"), JSON.stringify(DEFAULTS, null, 2));
  return dir;
}
const put = (dir, rel, text) => fs.writeFileSync(path.join(dir, rel), text);
const get = (dir, rel) => fs.readFileSync(path.join(dir, rel));
const run = (dir, extra = {}) => compile({ root: dir, noCarry: true, updateLocalHooks: true, ...extra });
const backups = (dir) => {
  const base = path.join(dir, ".mc-backup");
  return fs.existsSync(base) ? fs.readdirSync(base).sort() : [];
};

const LOCAL_TEXT = `{
  "model": "opus",
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {"type": "command", "command": ${JSON.stringify(legacyCmd("secret-guard"))}, "timeout": 7},
          {
            "type": "command",
            "command": ${JSON.stringify(legacyCmd("beta-gate"))},
            "onFailure": "block"
          },
          { "type": "command", "command": "node my-own.js" }
        ]
      }
    ]
  },
  "permissions": { "allow": ["Read"] }
}
`;

test("an earlier framework hook is converted in place and every other byte stays", (t) => {
  const dir = root(t);
  put(dir, LOCAL, LOCAL_TEXT);
  const r = run(dir);
  assert.ok(r.ok, r.error);
  const text = get(dir, LOCAL).toString("utf8");
  const expected = LOCAL_TEXT
    .replace(JSON.stringify(legacyCmd("secret-guard")), `"node", "args": ["\${CLAUDE_PROJECT_DIR}/scripts/hooks/secret-guard.js"]`)
    .replace(JSON.stringify(legacyCmd("beta-gate")), `"node",\n            "args": ["\${CLAUDE_PROJECT_DIR}/scripts/hooks/beta-gate.js"]`);
  assert.strictEqual(text, expected);
  const parsed = JSON.parse(text);
  assert.deepStrictEqual(parsed.hooks.PreToolUse[0].hooks[0], { type: "command", command: "node", args: [ex("secret-guard").args[0]], timeout: 7 });
  assert.deepStrictEqual(Object.keys(parsed.hooks.PreToolUse[0].hooks[0]), ["type", "command", "args", "timeout"]);
  assert.deepStrictEqual(parsed.hooks.PreToolUse[0].hooks[2], USER);
  assert.match(r.report.lines.join("\n"), /Replaced an earlier framework hook in settings\.local\.json: scripts\/hooks\/secret-guard\.js/);
  assert.match(r.report.lines.join("\n"), /scripts\/hooks\/beta-gate\.js/);
});

test("the file is copied into .mc-backup first, and a second run changes nothing and makes no second copy", (t) => {
  const dir = root(t);
  put(dir, LOCAL, LOCAL_TEXT);
  assert.ok(run(dir).ok);
  const b = backups(dir);
  assert.strictEqual(b.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(dir, ".mc-backup", b[0], LOCAL), "utf8"), LOCAL_TEXT);
  assert.ok(fs.existsSync(path.join(dir, ".mc-backup", b[0], "BACKUP_MANIFEST.json")));
  const after = get(dir, LOCAL);
  const again = run(dir);
  assert.ok(again.ok);
  assert.ok(get(dir, LOCAL).equals(after));
  assert.deepStrictEqual(backups(dir), b);
});

test("a backup never overwrites an older one", (t) => {
  const dir = root(t);
  put(dir, LOCAL, LOCAL_TEXT);
  assert.ok(run(dir).ok);
  const first = backups(dir);
  const firstText = fs.readFileSync(path.join(dir, ".mc-backup", first[0], LOCAL), "utf8");
  put(dir, LOCAL, LOCAL_TEXT.replace("opus", "sonnet"));
  assert.ok(run(dir).ok);
  const both = backups(dir);
  assert.strictEqual(both.length, 2);
  assert.strictEqual(fs.readFileSync(path.join(dir, ".mc-backup", first[0], LOCAL), "utf8"), firstText);
});

test("a CRLF file keeps its line endings", (t) => {
  const dir = root(t);
  const crlf = LOCAL_TEXT.replace(/\n/g, "\r\n");
  put(dir, LOCAL, crlf);
  assert.ok(run(dir).ok);
  const text = get(dir, LOCAL).toString("utf8");
  assert.ok(!/[^\r]\n/.test(text), "no bare line feed");
  const parsed = JSON.parse(text);
  assert.strictEqual(parsed.hooks.PreToolUse[0].hooks[1].command, "node");
  assert.ok(text.includes('"onFailure": "block"\r\n'));
});

test("a file with a byte-order mark keeps it", (t) => {
  const dir = root(t);
  put(dir, LOCAL, "\ufeff" + LOCAL_TEXT);
  assert.ok(run(dir).ok);
  const bytes = get(dir, LOCAL);
  assert.deepStrictEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.strictEqual(JSON.parse(bytes.subarray(3).toString("utf8")).hooks.PreToolUse[0].hooks[0].command, "node");
});

test("a file that does not parse is left untouched and no backup is made", (t) => {
  const dir = root(t);
  const bad = `{ "hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": ${JSON.stringify(legacyCmd("session-stop"))} } ] ` + "\n";
  put(dir, LOCAL, bad);
  const r = run(dir);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(get(dir, LOCAL).toString("utf8"), bad);
  assert.deepStrictEqual(backups(dir), []);
});

test("a converted hook the defaults already hold is removed, with its comma, and the result still parses", (t) => {
  const dir = root(t);
  const text = `{
  "hooks": {
    "PreToolUse": [
      { "matcher": "Bash", "hooks": [ { "type": "command", "command": ${JSON.stringify(legacyCmd("merge-guard"))} }, ${JSON.stringify(USER)}, { "type": "command", "command": ${JSON.stringify(legacyCmd("path-guard"))} } ] },
      { "matcher": "Edit|Write", "hooks": [ { "type": "command", "command": ${JSON.stringify(legacyCmd("secret-guard"))} } ] }
    ],
    "Stop": [ { "matcher": "", "hooks": [ { "type": "command", "command": ${JSON.stringify(legacyCmd("session-stop"))} } ] } ]
  }
}
`;
  put(dir, LOCAL, text);
  const r = run(dir);
  assert.ok(r.ok, r.error);
  const parsed = JSON.parse(get(dir, LOCAL).toString("utf8"));
  assert.deepStrictEqual(parsed.hooks.PreToolUse, [block("Bash", USER)]);
  assert.deepStrictEqual(parsed.hooks.Stop, []);
  const compiled = JSON.parse(get(dir, SETTINGS).toString("utf8"));
  const bash = compiled.hooks.PreToolUse.find((b) => b.matcher === "Bash").hooks;
  assert.deepStrictEqual(bash.map((h) => h.args && h.args[0] || h.command), [ex("merge-guard").args[0], ex("path-guard").args[0], "node my-own.js"]);
  assert.match(r.report.lines.join("\n"), /Removed an earlier framework hook from settings\.local\.json that the defaults already hold: scripts\/hooks\/merge-guard\.js/);
});

test("a converted hook the defaults hold with other fields is kept, not removed", () => {
  const text = `{"hooks":{"Stop":[{"hooks":[{"type":"command","command":${JSON.stringify(legacyCmd("session-stop"))},"timeout":99}]}]}}`;
  const r = convertLocalHooks(text, DEFAULTS);
  assert.strictEqual(r.refused, null);
  assert.deepStrictEqual(JSON.parse(r.text).hooks.Stop[0].hooks, [{ type: "command", command: "node", args: [ex("session-stop").args[0]], timeout: 99 }]);
  assert.deepStrictEqual(r.removed, []);
});

test("hooks that will not run are reported with their reason and never changed", (t) => {
  const dir = root(t);
  const text = `{
  "hooks": {
    "Stop": [
      { "hooks": [
        { "type": "command", "command": "node", "args": ["$CLAUDE_PROJECT_DIR/tools/a.js"] },
        { "type": "command", "command": "node \\"$CLAUDE_PROJECT_DIR/tools/b.js\\"" }
      ] }
    ]
  }
}
`;
  put(dir, LOCAL, text);
  const r = run(dir);
  assert.ok(r.ok, r.error);
  assert.strictEqual(get(dir, LOCAL).toString("utf8"), text);
  assert.deepStrictEqual(backups(dir), []);
  const lines = r.report.lines.join("\n");
  assert.match(lines, /tools\/a\.js — will not run: the exec form does not expand \$CLAUDE_PROJECT_DIR/);
  assert.match(lines, /tools\/b\.js"? — will not run on Windows without Git Bash/);
});

test("a compile into a scratch file leaves settings.local.json alone unless the caller asks for the edit", (t) => {
  const dir = root(t);
  put(dir, LOCAL, LOCAL_TEXT);
  const scratch = path.join(dir, "scratch", "out.json");
  const r = compile({ root: dir, noCarry: true, outPath: scratch });
  assert.ok(r.ok, r.error);
  assert.strictEqual(get(dir, LOCAL).toString("utf8"), LOCAL_TEXT);
  assert.deepStrictEqual(backups(dir), []);
  for (const flags of [{ check: true }, { dryRun: true }]) {
    compile({ root: dir, noCarry: true, updateLocalHooks: true, outPath: scratch, ...flags });
    assert.strictEqual(get(dir, LOCAL).toString("utf8"), LOCAL_TEXT);
    assert.deepStrictEqual(backups(dir), []);
  }
  const asked = compile({ root: dir, noCarry: true, updateLocalHooks: true, outPath: scratch });
  assert.ok(asked.ok, asked.error);
  assert.notStrictEqual(get(dir, LOCAL).toString("utf8"), LOCAL_TEXT);
  assert.strictEqual(backups(dir).length, 1);
});

test("a check and a dry run work out the result without writing", (t) => {
  const dir = root(t);
  put(dir, LOCAL, LOCAL_TEXT);
  const d = compile({ root: dir, noCarry: true, dryRun: true, updateLocalHooks: true });
  assert.ok(d.ok, d.error);
  assert.strictEqual(get(dir, LOCAL).toString("utf8"), LOCAL_TEXT);
  assert.deepStrictEqual(backups(dir), []);
  assert.match(d.report.lines.join("\n"), /Would replace an earlier framework hook/);
});

test("a check or a dry run without the flag does not convert settings.local.json in memory", (t) => {
  const dir = root(t);
  put(dir, LOCAL, LOCAL_TEXT);
  const plain = compile({ root: dir, noCarry: true });
  assert.ok(plain.ok, plain.error);
  const c = compile({ root: dir, noCarry: true, check: true });
  assert.strictEqual(c.stale, false, "a check right after a plain compile is not stale");
  const d = compile({ root: dir, noCarry: true, dryRun: true });
  assert.deepStrictEqual(d.report.localLayer, []);
  assert.strictEqual(get(dir, LOCAL).toString("utf8"), LOCAL_TEXT);
});

test("an unknown-origin settings.json full of earlier framework entries ends with the new defaults and the user's hook", (t) => {
  const dir = root(t);
  const legacySettings = {
    hooks: {
      PreToolUse: [
        block("Bash", { type: "command", command: legacyCmd("merge-guard") }, { type: "command", command: legacyCmd("path-guard") }, USER),
        block("Edit|Write", { type: "command", command: legacyCmd("secret-guard") }),
      ],
      Stop: [block("", { type: "command", command: legacyCmd("session-stop") })],
    },
  };
  put(dir, SETTINGS, JSON.stringify(legacySettings, null, 2));
  const r = compile({ root: dir, updateLocalHooks: true });
  assert.ok(r.ok, r.error);
  const compiled = JSON.parse(get(dir, SETTINGS).toString("utf8"));
  const names = (b) => b.hooks.map((h) => (h.args ? h.args[0] : h.command));
  assert.deepStrictEqual(compiled.hooks.PreToolUse.find((b) => b.matcher === "Bash").hooks.filter((h) => h.command !== "node"), [USER]);
  assert.deepStrictEqual(names(compiled.hooks.PreToolUse.find((b) => b.matcher === "Bash")).sort(), [ex("merge-guard").args[0], ex("path-guard").args[0], "node my-own.js"].sort());
  assert.deepStrictEqual(compiled.hooks.PreToolUse.find((b) => b.matcher === "Edit|Write").hooks, [ex("secret-guard")]);
  assert.deepStrictEqual(compiled.hooks.Stop.map(names), [[ex("session-stop").args[0]]]);
  const local = JSON.parse(get(dir, LOCAL).toString("utf8"));
  assert.deepStrictEqual(local, { hooks: { PreToolUse: [block("Bash", USER)] } });
  assert.ok(!get(dir, LOCAL).toString("utf8").includes("CLAUDE_PROJECT_DIR"));
  assert.match(r.report.lines.join("\n"), /Replaced an earlier framework hook: scripts\/hooks\/merge-guard\.js/);
});

test("the copy of settings.local.json is saved inside the project that holds it, whatever folder the compile starts in", (t) => {
  const dir = root(t);
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "mc-local-layer-cwd-"));
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
  put(dir, LOCAL, LOCAL_TEXT);
  const before = fs.readdirSync(path.dirname(dir)).sort();
  const { spawnSync } = require("child_process");
  const args = [
    path.join(__dirname, "compile.js"),
    "--defaults", path.join(dir, "_mc/settings/defaults.json"),
    "--out", path.join(dir, SETTINGS),
    "--local", path.join(dir, LOCAL),
    "--no-carry", "--update-local-hooks", "--json",
  ];
  const r = spawnSync(process.execPath, args, { cwd: elsewhere, encoding: "utf8" });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const made = backups(dir);
  assert.strictEqual(made.length, 1);
  assert.strictEqual(get(dir, `.mc-backup/${made[0]}/.claude/settings.local.json`).toString("utf8"), LOCAL_TEXT);
  assert.deepStrictEqual(fs.readdirSync(elsewhere), [], "nothing is created in the folder the compile started in");
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), ".mc-backup")));
  assert.ok(fs.readdirSync(path.dirname(dir)).sort().join() === before.join(), "nothing is created next to the project");
});

test("a settings.local.json that is not at <project>/.claude/settings.local.json is not edited and no copy is made", (t) => {
  const dir = root(t);
  const odd = path.join(dir, "elsewhere", "settings.local.json");
  fs.mkdirSync(path.dirname(odd), { recursive: true });
  fs.writeFileSync(odd, LOCAL_TEXT);
  const r = compile({ root: dir, noCarry: true, updateLocalHooks: true, localPath: odd });
  assert.ok(r.ok, r.error);
  assert.strictEqual(fs.readFileSync(odd, "utf8"), LOCAL_TEXT);
  assert.deepStrictEqual(backups(dir), []);
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), ".mc-backup")));
  assert.match(r.report.lines.join("\n"), /settings\.local\.json: its earlier framework hooks were not converted \(it is not at <project>\/\.claude\/settings\.local\.json/);
});
