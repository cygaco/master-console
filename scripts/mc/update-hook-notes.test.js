"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const { compile } = require("./settings/compile.js");
const cHash = require("./lib/content-hash");
const { execHookEntry } = require("../hooks/lib/hook-entry.js");

const SETTINGS = ".claude/settings.json";
const LOCAL = ".claude/settings.local.json";
const UPDATE_JS = path.join(__dirname, "update.js");
const USER_SHELL = { type: "command", command: 'node "$CLAUDE_PROJECT_DIR/tools/my-hook.js"' };
const USER_EXEC_BARE = { type: "command", command: "node", args: ["$CLAUDE_PROJECT_DIR/tools/my-exec.js"] };
const USER_FINE = { type: "command", command: "node", args: ["${CLAUDE_PROJECT_DIR}/tools/fine.js"] };
const FRAMEWORK_OLD = { type: "command", command: 'node "$CLAUDE_PROJECT_DIR/scripts/hooks/merge-guard.js"' };

const DEFAULTS = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [execHookEntry("scripts/hooks/merge-guard.js")] }] } };
const json = (v) => JSON.stringify(v, null, 2) + "\n";
const hashText = (t) => cHash.contentHash(Buffer.from(t), { text: true });
function write(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}
const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8");

function product(t, edit) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-hook-notes-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const target = path.join(base, "t");
  const source = path.join(base, "s");
  const capsule = "framework/releases/2.0.1";
  write(source, "version.json", JSON.stringify({ version: "2.0.1" }));
  write(source, "docs/a.md", "a from 2.0.1\n");
  write(source, ".claude/commands/c.md", "c\n");
  write(source, "scripts/mc/views/populate-source.js", `module.exports = require(${JSON.stringify(path.join(__dirname, "views/populate-source.js"))});\n`);
  write(source, `${capsule}/release.json`, JSON.stringify({ version: "2.0.1", migrations: [], postUpdateChecks: [] }));
  write(source, `${capsule}/framework-manifest.json`, JSON.stringify({
    version: "2.0.1",
    assets: { doc: [{ id: "a", dest: "docs/a.md", src: "docs/a.md", owner: "framework", sha256: hashText("a from 2.0.1\n") }] },
  }));
  write(source, `${capsule}/checksums.json`, JSON.stringify({ entries: {} }));
  write(target, "docs/a.md", "a from 2.0.0\n");
  write(target, ".claude/framework-installed.json", JSON.stringify({
    installedVersion: "2.0.0",
    assets: [{ id: "a", kind: "doc", dest: "docs/a.md", owner: "framework", installedHash: hashText("a from 2.0.0\n") }],
  }) + "\n");
  write(target, "_mc/settings/defaults.json", json(DEFAULTS));
  const first = compile({
    root: target,
    defaultsPath: path.join(target, "_mc/settings/defaults.json"),
    localPath: path.join(target, LOCAL),
    outPath: path.join(target, SETTINGS),
    noCarry: true,
  });
  assert.ok(first.ok, first.error);
  const s = JSON.parse(read(target, SETTINGS));
  edit(s);
  write(target, SETTINGS, json(s));
  return { target, source };
}

const CLAUDE_STUB = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-hook-notes-claude-"));
  fs.writeFileSync(path.join(dir, "claude.cmd"), "@echo 2.1.200 (Claude Code)\r\n");
  fs.writeFileSync(path.join(dir, "claude"), "#!/bin/sh\necho '2.1.200 (Claude Code)'\n", { mode: 0o755 });
  process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
})();

function update(fx) {
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
  env[pathKey] = CLAUDE_STUB + path.delimiter + (env[pathKey] || "");
  delete env.CLAUDE_PROJECT_DIR;
  for (const k of Object.keys(env)) if (/EVENTS_FILE/.test(k)) delete env[k];
  return spawnSync(
    process.execPath,
    [UPDATE_JS, "--to", "2.0.1", "--source", fx.source, "--target", fx.target, "--no-handoff", "--no-discover",
      "--skip-preflight", "--skip-postflight", "--apply"],
    { cwd: fx.target, env, encoding: "utf8", timeout: 180000 },
  );
}

const count = (text, re) => (text.match(re) || []).length;

test("a kept hook that will not run is named once with its reason, and nothing about it is changed", (t) => {
  const fx = product(t, (s) => {
    s.hooks.UserPromptSubmit = [{ matcher: "*", hooks: [USER_SHELL, USER_EXEC_BARE, USER_FINE] }];
  });
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(count(r.stdout, /tools\/my-hook\.js[^\n]*will not run on Windows without Git Bash/g), 1, r.stdout);
  assert.strictEqual(count(r.stdout, /tools\/my-exec\.js[^\n]*will not run: the exec form does not expand \$CLAUDE_PROJECT_DIR/g), 1, r.stdout);
  assert.ok(!/fine\.js[^\n]*will not run/.test(r.stdout), r.stdout);
  for (const f of [SETTINGS, LOCAL]) {
    const text = read(fx.target, f);
    assert.ok(text.includes(JSON.stringify(USER_SHELL.command)), f);
  }
});

test("one line says how many framework hooks now start without a shell", (t) => {
  const fx = product(t, (s) => {
    s.hooks.PreToolUse = [{ matcher: "Bash", hooks: [FRAMEWORK_OLD] }];
  });
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(count(r.stdout, /framework hooks? now starts? without a shell/g), 1, r.stdout);
  assert.match(r.stdout, /1 framework hook now starts without a shell/);
  const s = JSON.parse(read(fx.target, SETTINGS));
  assert.deepStrictEqual(s.hooks.PreToolUse[0].hooks, [execHookEntry("scripts/hooks/merge-guard.js")]);
});

test("no hook notes when nothing was rewritten and every kept hook runs", (t) => {
  const fx = product(t, (s) => {
    s.hooks.UserPromptSubmit = [{ matcher: "*", hooks: [USER_FINE] }];
  });
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(!/without a shell|will not run/.test(r.stdout), r.stdout);
});

test("the count of hooks that now start without a shell is taken from the compiled settings, not from the earlier entries", (t) => {
  const fx = product(t, (s) => {
    s.hooks.PreToolUse = [{ matcher: "Bash", hooks: [FRAMEWORK_OLD, { ...FRAMEWORK_OLD }] }];
  });
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /1 framework hook now starts without a shell/, r.stdout);
  assert.ok(!/2 framework hooks now start/.test(r.stdout), r.stdout);
});
