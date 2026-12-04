"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const H = require("./hook-entry");

const TOKEN = "$" + "{CLAUDE_PROJECT_DIR}";
const LIST_FILE = path.join(__dirname, "legacy-hook-commands.json");
const LIST = JSON.parse(fs.readFileSync(LIST_FILE, "utf8"));
const REAL = 'node "$CLAUDE_PROJECT_DIR/scripts/hooks/beta-gate.js"';
const REAL_PLAIN = "node scripts/hooks/lint.js";

test("list: 86 sorted unique entries, pinned hash", () => {
  assert.strictEqual(typeof LIST.about, "string");
  assert.strictEqual(LIST.commands.length, 86);
  const cmds = LIST.commands.map((c) => c.command);
  assert.deepStrictEqual(cmds, [...cmds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  assert.strictEqual(new Set(cmds).size, 86);
  assert.strictEqual(
    crypto.createHash("sha256").update(fs.readFileSync(LIST_FILE)).digest("hex"),
    "d8fffd6c5a37e483a53564c2905484c1b1403879fed421d4b938a6f6508e396b"
  );
  assert.deepStrictEqual([...H.LEGACY_FRAMEWORK_COMMANDS], cmds);
  assert.ok(Object.isFrozen(H.LEGACY_FRAMEWORK_COMMANDS));
});

test("list: each command matches its script by shape", () => {
  for (const { command, script } of LIST.commands) {
    let m;
    if ((m = command.match(/^node "\$CLAUDE_PROJECT_DIR\/(scripts\/hooks\/[^"\s]+\.js)"$/))) assert.strictEqual(script, m[1], command);
    else if ((m = command.match(/^node (scripts\/hooks\/\S+\.js)$/))) assert.strictEqual(script, m[1], command);
    else if ((m = command.match(/^node (\.claude\/hooks\/\S+\.js)$/))) assert.strictEqual(script, m[1], command);
    else assert.fail("unknown shape: " + command);
    assert.ok(!script.includes("\\") && !script.includes(".."));
  }
});

test("isLegacyFrameworkEntry: true for every listed string, with extra keys", () => {
  for (const c of H.LEGACY_FRAMEWORK_COMMANDS) {
    assert.strictEqual(H.isLegacyFrameworkEntry({ type: "command", command: c }), true, c);
    assert.strictEqual(H.isLegacyFrameworkEntry({ type: "command", command: c, timeout: 5, onFailure: "block" }), true, c);
  }
});

test("isLegacyFrameworkEntry: near misses are false", () => {
  assert.ok(H.LEGACY_FRAMEWORK_COMMANDS.includes(REAL));
  assert.ok(H.LEGACY_FRAMEWORK_COMMANDS.includes(REAL_PLAIN));
  const near = [
    " " + REAL, REAL + " ", "\t" + REAL, REAL + "\r\n", REAL + "\n",
    REAL.replace("node ", "node  "),
    REAL.replace("node", "Node"),
    REAL.replace(/\//g, "\\"),
    REAL.replace("$CLAUDE_PROJECT_DIR/scripts", "./scripts"),
    REAL.replace("$CLAUDE_PROJECT_DIR", TOKEN),
    REAL.replace(/"/g, "'"),
    REAL.replace(/"/g, ""),
    REAL + " --flag",
    REAL.replace("node", "n\u043ede"),
    REAL.replace("scripts/hooks", "scripts\uFF0Fhooks"),
    REAL.replace("node", "no\u200Dde"),
    REAL.replace("beta-gate", "be\u0301ta-gate"),
    REAL.replace("node ", "\uFF4E\uFF4F\uFF44\uFF45 "),
    REAL.replace("beta-gate", "BETA-GATE"),
    REAL_PLAIN.replace("scripts", "./scripts"),
    REAL_PLAIN + " ",
    "",
  ];
  for (const c of near) {
    assert.strictEqual(H.isLegacyFrameworkEntry({ type: "command", command: c }), false, JSON.stringify(c));
  }
  const ok = { type: "command", command: REAL };
  const bad = [
    { command: REAL },
    { type: "Command", command: REAL },
    { type: "command", command: REAL, args: [] },
    { type: "command", command: REAL, args: undefined },
    { type: "command", command: [REAL] },
    { type: "command" },
    Object.create({ type: "command", command: REAL }),
    Object.assign(Object.create({ command: REAL }), { type: "command" }),
    Object.assign(Object.create({ type: "command" }), { command: REAL }),
    null, undefined, [], [ok], REAL, 5, true,
  ];
  for (const b of bad) assert.strictEqual(H.isLegacyFrameworkEntry(b), false);
  assert.strictEqual(H.isLegacyFrameworkEntry(Object.assign(Object.create({ args: [] }), ok)), true);
});

test("toExecEntry: keeps keys and order, inserts args after command", () => {
  const h = { type: "command", command: REAL, timeout: 10, onFailure: "block" };
  const copy = JSON.parse(JSON.stringify(h));
  const r = H.toExecEntry(h);
  assert.deepStrictEqual(Object.keys(r), ["type", "command", "args", "timeout", "onFailure"]);
  assert.deepStrictEqual(r, { type: "command", command: "node", args: [TOKEN + "/scripts/hooks/beta-gate.js"], timeout: 10, onFailure: "block" });
  assert.deepStrictEqual(h, copy);
  assert.notStrictEqual(r, h);
});

test("toExecEntry: key order when command is not second", () => {
  const r = H.toExecEntry({ timeout: 3, command: REAL_PLAIN, type: "command" });
  assert.deepStrictEqual(Object.keys(r), ["timeout", "command", "args", "type"]);
  assert.deepStrictEqual(r.args, [TOKEN + "/scripts/hooks/lint.js"]);
});

test("toExecEntry: script comes from the mapping for every entry", () => {
  for (const { command, script } of LIST.commands) {
    const r = H.toExecEntry({ type: "command", command });
    assert.deepStrictEqual(r, { type: "command", command: "node", args: [TOKEN + "/" + script] });
  }
});

test("toExecEntry: throws on a non-legacy entry", () => {
  assert.throws(() => H.toExecEntry({ type: "command", command: REAL + " " }));
  assert.throws(() => H.toExecEntry({ type: "command", command: "node", args: ["x"] }));
  assert.throws(() => H.toExecEntry(null));
});

test("execHookEntry: shape, key order, extra", () => {
  const e = H.execHookEntry("scripts/hooks/x.js");
  assert.deepStrictEqual(e, { type: "command", command: "node", args: ["${CLAUDE_PROJECT_DIR}/scripts/hooks/x.js"] });
  const f = H.execHookEntry("a/b.js", { timeout: 5, onFailure: "block" });
  assert.deepStrictEqual(Object.keys(f), ["type", "command", "args", "timeout", "onFailure"]);
});

test("execHookEntry: throws on bad input", () => {
  for (const bad of ["", "/abs.js", "C:/x.js", "c:x.js", "a/../b.js", "..", "a\\b.js", null, undefined, 5]) {
    assert.throws(() => H.execHookEntry(bad), String(bad));
  }
  for (const k of ["type", "command", "args"]) assert.throws(() => H.execHookEntry("a.js", { [k]: 1 }));
});

test("hookEntryText", () => {
  assert.strictEqual(H.hookEntryText({ command: "node", args: ["a", "b"] }), "node a b");
  assert.strictEqual(H.hookEntryText({ command: REAL }), REAL);
  assert.strictEqual(H.hookEntryText({ command: 5, args: "x" }), "");
  assert.strictEqual(H.hookEntryText({ command: "node", args: ["a", 1, null, "b"] }), "node a b");
  assert.strictEqual(H.hookEntryText({ args: ["a"] }), "a");
  for (const v of [null, undefined, [], "str", 3]) assert.strictEqual(H.hookEntryText(v), "");
});

test("hookEntryIdentity", () => {
  const a = { type: "command", command: "node", args: ["x"] };
  assert.strictEqual(H.hookEntryIdentity(a), JSON.stringify(["command", "node", ["x"]]));
  assert.strictEqual(H.hookEntryIdentity({ type: "command", command: "c", timeout: 1 }), JSON.stringify(["command", "c"]));
  assert.strictEqual(H.hookEntryIdentity(a), H.hookEntryIdentity({ ...a, timeout: 9 }));
  assert.notStrictEqual(H.hookEntryIdentity(a), H.hookEntryIdentity({ ...a, args: ["y"] }));
  assert.notStrictEqual(
    H.hookEntryIdentity({ type: "command", command: "node" }),
    H.hookEntryIdentity({ type: "command", command: "node", args: [] })
  );
});

test("projectDirWarning", () => {
  assert.strictEqual(H.projectDirWarning({ type: "command", command: REAL }), "will not run on Windows without Git Bash");
  assert.strictEqual(H.projectDirWarning({ type: "command", command: 'node "' + TOKEN + '/a.js"' }), null);
  assert.strictEqual(H.projectDirWarning({ type: "command", command: "node a.js" }), null);
  assert.strictEqual(
    H.projectDirWarning({ type: "command", command: "node", args: ["$CLAUDE_PROJECT_DIR/a.js"] }),
    "will not run: the exec form does not expand $CLAUDE_PROJECT_DIR"
  );
  assert.notStrictEqual(H.projectDirWarning({ type: "command", command: "$CLAUDE_PROJECT_DIR/n", args: [] }), null);
  assert.strictEqual(H.projectDirWarning(H.execHookEntry("a.js")), null);
  assert.strictEqual(H.projectDirWarning(null), null);
  assert.strictEqual(H.projectDirWarning({ type: "command", command: "bash", args: ["-c", "node $CLAUDE_PROJECT_DIR/a.js"] }), null);
  assert.strictEqual(H.projectDirWarning({ type: "command", command: "/bin/sh", args: ["$CLAUDE_PROJECT_DIR/a.sh"] }), "will not run: the exec form does not expand $CLAUDE_PROJECT_DIR");
  assert.strictEqual(H.projectDirWarning({ type: "command", command: "C:\\Program Files\\Git\\bin\\bash.exe", args: ["-c", "node $CLAUDE_PROJECT_DIR/a.js"] }), null);
  assert.strictEqual(H.projectDirWarning({ type: "command", command: "sh", args: ["-c", "echo hi", "$CLAUDE_PROJECT_DIR/a.sh"] }), "will not run: the exec form does not expand $CLAUDE_PROJECT_DIR");
});

test("checkClaudeCodeVersion", () => {
  const r = (stdout) => () => ({ status: 0, stdout, stderr: "" });
  let v = H.checkClaudeCodeVersion({ run: r("2.1.334 (Claude Code)\n") });
  assert.deepStrictEqual([v.found, v.version, v.ok], [true, "2.1.334", true]);
  v = H.checkClaudeCodeVersion({ run: r("2.1.138 (Claude Code)") });
  assert.deepStrictEqual([v.found, v.version, v.ok], [true, "2.1.138", false]);
  assert.match(v.message, /2\.1\.138/);
  assert.match(v.message, /2\.1\.139 or later/);
  assert.match(v.message, /claude update/);
  for (const s of ["2.1.139", "2.2.0", "10.0.0", "3.0.0"]) assert.strictEqual(H.checkClaudeCodeVersion({ run: r(s) }).ok, true, s);
  for (const s of ["2.0.999", "1.99.99", "2.1.9"]) assert.strictEqual(H.checkClaudeCodeVersion({ run: r(s) }).ok, false, s);
  v = H.checkClaudeCodeVersion({ run: r("\n2.1.334 (Claude Code)\n") });
  assert.deepStrictEqual([v.found, v.version, v.ok], [true, "2.1.334", true]);
  v = H.checkClaudeCodeVersion({ run: r("warning 9.9.9\n2.1.100 (Claude Code)") });
  assert.deepStrictEqual([v.found, v.ok], [false, null]);
  v = H.checkClaudeCodeVersion({ run: r("Claude Code 2.1.334") });
  assert.deepStrictEqual([v.found, v.ok], [false, null]);
  assert.match(v.message, /will not run on Claude Code older than 2\.1\.139/);
  const unread = [
    () => ({ status: null, stdout: "", stderr: "", error: Object.assign(new Error("x"), { code: "ENOENT" }) }),
    () => ({ status: 1, stdout: "2.1.334", stderr: "" }),
    () => ({ status: 0, stdout: "", stderr: "" }),
    () => ({ status: 0, stdout: "garbage", stderr: "" }),
    () => ({ status: null, stdout: null, stderr: null, error: Object.assign(new Error("t"), { code: "ETIMEDOUT" }) }),
    () => { throw new Error("boom"); },
  ];
  for (const run of unread) {
    v = H.checkClaudeCodeVersion({ run });
    assert.deepStrictEqual([v.found, v.version, v.ok], [false, null, null]);
    assert.match(v.message, /2\.1\.139/);
  }
  assert.strictEqual(H.MIN_CLAUDE_CODE_VERSION, "2.1.139");
});
