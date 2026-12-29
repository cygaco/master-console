#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const test = require("node:test");

const GUARD = path.join(__dirname, "secret-guard.js");
const ROOT = path.join(__dirname, "..", "..");
const R = (c, n) => c.repeat(n);

const SAMPLES = [
  ["API key (sk-/pk- prefix)", "sk" + "-" + R("a", 24)],
  ["Anthropic API key assignment", "ANTHROPIC_API_KEY" + "=" + "sk" + "-" + R("b", 6)],
  ["Bright Data API key assignment", "BRIGHTDATA_API_KEY" + "=" + R("c", 16)],
  ["Upstash token assignment", "UPSTASH_REDIS_REST_TOKEN" + "=" + R("d", 16)],
  ["Private key", "-----BEGIN " + "PRIVATE KEY-----"],
  ["Hardcoded password", "pass" + "word" + " = " + '"' + R("e", 12) + '"'],
  ["JWT token", "ey" + "J" + R("f", 24) + "." + R("g", 24)],
  ["GitHub personal access token", "gh" + "p_" + R("h", 36)],
  ["GitHub OAuth token", "gh" + "o_" + R("i", 36)],
  ["GitHub user-to-server token", "gh" + "u_" + R("j", 36)],
  ["Stripe secret key assignment", "STRIPE_SECRET_KEY" + "=" + "sk" + "_" + R("k", 20)],
  ["Stripe webhook secret assignment", "STRIPE_WEBHOOK_SECRET" + "=" + "wh" + "sec_" + R("m", 20)],
  ["JWT secret assignment", "JWT_SECRET" + "=" + R("n", 20)],
  ["Google OAuth client secret", "GOOGLE_CLIENT_SECRET" + "=" + R("q", 20)],
  ["LinkedIn OAuth client secret", "LINKEDIN_CLIENT_SECRET" + "=" + R("r", 20)],
];

const FILE = "src/config.js";
const call = (tool_name, tool_input) => JSON.stringify({ tool_name, tool_input });
const write = (content, file_path = FILE) => call("Write", { file_path, content });
const edit = (new_string, file_path = FILE) => call("Edit", { file_path, old_string: "x", new_string });
const KEY = SAMPLES[0][1];

const CORPUS = [];
for (const [name, sample] of SAMPLES) {
  CORPUS.push([`Write: ${name}`, write(`line one\n${sample}\n`), 2, name]);
  CORPUS.push([`Edit: ${name}`, edit(`const v = 1;\n${sample}`), 2, name]);
}
CORPUS.push(
  ["near miss: short sk prefix", write("sk" + "-" + R("a", 19)), 0, null],
  ["near miss: short GitHub token", write("gh" + "p_" + R("h", 35)), 0, null],
  ["near miss: short Bright Data value", write("BRIGHTDATA_API_KEY" + "=" + R("c", 9)), 0, null],
  ["near miss: short quoted value", write("pass" + "word" + " = " + '"' + R("e", 7) + '"'), 0, null],
  [".env file", write(KEY, ".env"), 0, null],
  [".env.local file", edit(KEY, "app/.env.local"), 0, null],
  ["non-file call", call("Bash", { command: `echo ${KEY}` }), 0, null],
  ["empty content", write(""), 0, null],
  ["no tool_input", JSON.stringify({ tool_name: "Write" }), 0, null],
  ["edits array only", call("MultiEdit", { file_path: FILE, edits: [{ new_string: KEY }] }), 0, null],
  ["ordinary Write", write("const greeting = 'hello';\n"), 0, null],
  ["ordinary Edit", edit("return process.env.API_KEY;"), 0, null],
  ["unparseable payload", "{not json", 2, null],
  ["null payload", "null", 2, null],
  ["empty payload", "", 2, null],
);

function runGuard(guard, payload) {
  const r = spawnSync(process.execPath, [guard], { input: payload, encoding: "utf8", timeout: 30000 });
  return { status: r.status, blocked: r.stderr.split(/\r?\n/).filter((l) => l.startsWith("BLOCKED:")), stderr: r.stderr };
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function guardWith(t, moduleSource) {
  const dir = tempDir(t);
  fs.copyFileSync(GUARD, path.join(dir, "secret-guard.js"));
  fs.mkdirSync(path.join(dir, "lib"));
  if (moduleSource !== null) fs.writeFileSync(path.join(dir, "lib", "secret-patterns.js"), moduleSource);
  return path.join(dir, "secret-guard.js");
}

function guardBeforeTheSharedList() {
  const rel = "scripts/hooks/secret-guard.js";
  const git = (args) => spawnSync("git", ["-C", ROOT, ...args], { encoding: "utf8", timeout: 30000 });
  const history = git(["log", "--format=%H", "-n", "50", "--", rel]);
  if (history.status !== 0) return null;
  for (const sha of history.stdout.split(/\s+/).filter(Boolean)) {
    const shown = git(["show", `${sha}:${rel}`]);
    if (shown.status === 0 && !shown.stdout.includes("lib/secret-patterns")) return shown.stdout;
  }
  return null;
}

test("every case in the corpus gets its expected decision", () => {
  for (const [label, payload, status, name] of CORPUS) {
    const r = runGuard(GUARD, payload);
    assert.strictEqual(r.status, status, `${label}: ${r.stderr}`);
    assert.strictEqual(r.blocked.length, status === 2 ? 1 : 0, label);
    if (name) assert.strictEqual(r.blocked[0], `BLOCKED: File "${FILE}" contains a ${name}. Use environment variables instead.`, label);
  }
});

test("differential: same exit code and BLOCKED line as the guard as it was", (t) => {
  const source = guardBeforeTheSharedList();
  if (source === null) return t.skip("no committed guard with its own list in this tree");
  const old = path.join(tempDir(t), "secret-guard.js");
  fs.writeFileSync(old, source);
  for (const [label, payload] of CORPUS) {
    const was = runGuard(old, payload);
    const now = runGuard(GUARD, payload);
    assert.deepStrictEqual([now.status, now.blocked], [was.status, was.blocked], label);
  }
});

test("the guard decides by the module's list and holds no pattern of its own", (t) => {
  const { SECRET_PATTERNS } = require("./lib/secret-patterns");
  const source = fs.readFileSync(GUARD, "utf8");
  for (const { pattern } of SECRET_PATTERNS) assert.ok(!source.includes(pattern.source), pattern.source);
  const guard = guardWith(t, 'module.exports = { SECRET_PATTERNS: [{ pattern: /zzz-planted-marker/, name: "Planted" }] };\n');
  const planted = runGuard(guard, write("a zzz-planted-marker b"));
  assert.strictEqual(planted.status, 2, planted.stderr);
  assert.ok(planted.blocked[0].includes("contains a Planted."), planted.stderr);
  assert.strictEqual(runGuard(guard, write(KEY)).status, 0);
});

const UNLOADABLE = [
  ["missing", null],
  ["syntax error", "module.exports = {"],
  ["throws on load", 'throw new Error("broken");'],
  ["no list", "module.exports = {};"],
  ["empty list", "module.exports = { SECRET_PATTERNS: [] };"],
  ["not a list", 'module.exports = { SECRET_PATTERNS: "x" };'],
  ["pattern is not a RegExp", 'module.exports = { SECRET_PATTERNS: [{ pattern: "x", name: "y" }] };'],
  ["entry with no name", "module.exports = { SECRET_PATTERNS: [{ pattern: /x/ }] };"],
  ["null entry", "module.exports = { SECRET_PATTERNS: [null] };"],
];

for (const [label, moduleSource] of UNLOADABLE) {
  test(`blocks when its patterns cannot be loaded: ${label}`, (t) => {
    const guard = guardWith(t, moduleSource);
    const r = runGuard(guard, write("ordinary content"));
    assert.strictEqual(r.status, 2, r.stderr);
    assert.ok(r.blocked[0] && r.blocked[0].includes("could not load its patterns"), r.stderr);
    assert.strictEqual(runGuard(guard, call("Bash", { command: "ls" })).status, 0);
  });
}
