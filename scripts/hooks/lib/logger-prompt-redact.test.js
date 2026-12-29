#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const test = require("node:test");

const HOOK = path.join(__dirname, "..", "prompt-logger.js");
const BODY = "b".repeat(24);
const KEY = "sk" + "-" + BODY;

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lpr-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const row = (cat, data, n) =>
  ({ id: `e${n}`, ts: `2026-01-01T00:00:0${n}.000Z`, cat, actor: "user", session: "s", data });

function project(t, rows) {
  const dir = tempDir(t);
  const events = path.join(dir, ".claude", "project", "events");
  fs.mkdirSync(events, { recursive: true });
  fs.mkdirSync(path.join(dir, ".claude", "runtime"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".claude", "manifest.json"), "{}");
  const file = path.join(events, "events.jsonl");
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));
  return { dir, file };
}

function query(dir, filters, lib = __dirname) {
  const code =
    "const { query } = require(process.argv[1]);" +
    "process.stdout.write(JSON.stringify(query(JSON.parse(process.argv[2]))));";
  const r = spawnSync(process.execPath, ["-e", code, path.join(lib, "logger.js"), JSON.stringify(filters)], {
    cwd: dir,
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    encoding: "utf8",
    timeout: 30000,
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

function libWith(t, moduleSource) {
  const lib = path.join(tempDir(t), "lib");
  fs.cpSync(__dirname, lib, { recursive: true });
  const target = path.join(lib, "secret-patterns.js");
  if (moduleSource === null) fs.rmSync(target, { force: true });
  else fs.writeFileSync(target, moduleSource);
  return lib;
}

const OLD = row("prompt", { raw: `use ${KEY} now\nplease`, stripped: `use ${KEY} now please`, length: 40 }, 1);
const TOOL = row("tool", { tool: "Bash", raw: `echo ${KEY}`, stripped: `echo ${KEY}` }, 2);
const PLAIN = row("prompt", { raw: "plan the next phase", stripped: "plan the next phase", length: 19 }, 3);

const withheld = (data) => ({ ...data, raw: null, stripped: null, withheld: true });

test("an old unredacted prompt row is returned without its text; the file is not touched", (t) => {
  const p = project(t, [OLD, TOOL, PLAIN]);
  const before = fs.readFileSync(p.file);
  const rows = query(p.dir, { cat: "prompt" });
  assert.strictEqual(rows.length, 2);
  assert.deepStrictEqual(rows[0].data, withheld(OLD.data));
  assert.ok(!JSON.stringify(rows).includes(BODY));
  assert.deepStrictEqual(rows[1], PLAIN);
  assert.deepStrictEqual(query(p.dir, { cat: "tool" }), [TOOL]);
  const all = query(p.dir, {});
  assert.deepStrictEqual(all[0].data, withheld(OLD.data), "no category filter");
  assert.deepStrictEqual(all[1], TOOL);
  assert.ok(fs.readFileSync(p.file).equals(before));
});

test("a prompt row gains no text field it did not have, and a null field stays null", (t) => {
  const onlyStripped = row("prompt", { stripped: `use ${KEY}` }, 1);
  const already = row("prompt", { raw: null, stripped: null, redacted: "unavailable" }, 2);
  const rows = query(project(t, [onlyStripped, already]).dir, { cat: "prompt" });
  assert.deepStrictEqual(rows[0].data, { stripped: null, withheld: true });
  assert.deepStrictEqual(rows[1], already);
});

test("an old row whose raw matches but whose clipped stripped does not is withheld whole", (t) => {
  const raw = "word ".repeat(120) + KEY;
  const clipped = row("prompt", { raw, stripped: raw.slice(0, 500), length: raw.length }, 1);
  const [queried] = query(project(t, [clipped]).dir, { cat: "prompt" });
  assert.deepStrictEqual(queried.data, withheld(clipped.data));
});

for (const [label, moduleSource] of [
  ["the module is missing", null],
  ["the check throws", 'module.exports = { matchesAny() { throw new Error("broken"); } };'],
  ["the module has no check", "module.exports = {};"],
  ["the check gives no answer", "module.exports = { matchesAny() {} };"],
]) {
  test(`prompt rows come back with no text when ${label}`, (t) => {
    const p = project(t, [OLD, TOOL, PLAIN]);
    const lib = libWith(t, moduleSource);
    const rows = query(p.dir, { cat: "prompt" }, lib);
    assert.strictEqual(rows.length, 2);
    for (const r of rows) {
      assert.strictEqual(r.data.raw, null);
      assert.strictEqual(r.data.stripped, null);
    }
    assert.strictEqual(rows[0].data.length, 40);
    assert.deepStrictEqual(query(p.dir, { cat: "tool" }, lib), [TOOL]);
  });
}

test("a row the check cannot read loses its text; the other rows keep theirs", (t) => {
  const odd = row("prompt", { raw: { key: KEY }, stripped: `use ${KEY}` }, 1);
  const rows = query(project(t, [odd, PLAIN]).dir, { cat: "prompt" });
  assert.strictEqual(rows[0].data.raw, null);
  assert.strictEqual(rows[0].data.stripped, null);
  assert.deepStrictEqual(rows[1], PLAIN);
});

test("a skill name and a key in one token: no text is logged or queried", (t) => {
  const p = project(t, []);
  const prompt = "run /deploy" + "=" + KEY + " today";
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ prompt }),
    cwd: p.dir,
    env: { ...process.env, CLAUDE_PROJECT_DIR: p.dir },
    encoding: "utf8",
    timeout: 30000,
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const logged = JSON.parse(fs.readFileSync(p.file, "utf8").trim());
  const [queried] = query(p.dir, { cat: "prompt" });
  for (const data of [logged.data, queried.data]) {
    assert.strictEqual(data.raw, null);
    assert.strictEqual(data.stripped, null);
    assert.strictEqual(data.withheld, true);
    assert.strictEqual(data.redacted, 1);
    assert.strictEqual(data.length, prompt.length);
  }
});

test("an old row with a field over the size limit is withheld; one at the limit is kept", (t) => {
  const words = (n) => "word ".repeat(Math.ceil(n / 5)).slice(0, n);
  const long = row("prompt", { raw: words(262145), stripped: "word word", length: 262145 }, 1);
  const atLimit = row("prompt", { raw: words(262144), stripped: "word word", length: 262144 }, 2);
  const rows = query(project(t, [long, atLimit]).dir, { cat: "prompt" });
  assert.deepStrictEqual(rows[0].data, withheld(long.data));
  assert.deepStrictEqual(rows[1], atLimit);
});

const SCRIPTS = path.join(__dirname, "..", "..");

test("redactPromptRow: a matched old row loses its text; the row passed in is not changed", () => {
  const { redactPromptRow } = require("./logger");
  const out = redactPromptRow(OLD);
  assert.deepStrictEqual(out.data, withheld(OLD.data));
  assert.ok(OLD.data.raw.includes(KEY));
  assert.strictEqual(redactPromptRow(TOOL), TOOL);
  assert.strictEqual(redactPromptRow(PLAIN), PLAIN);
});

test("redactPromptRow covers text, message and user_input, and fails closed on all of them", () => {
  const { redactPromptRow } = require("./logger");
  for (const field of ["text", "message", "user_input"]) {
    const data = { text: "a", message: "b", user_input: "c", [field]: `d ${KEY}` };
    const out = redactPromptRow(row("prompt", data, 1));
    assert.deepStrictEqual(out.data, { text: null, message: null, user_input: null, withheld: true }, field);
  }
  const bad = redactPromptRow(row("prompt", { raw: { key: KEY }, message: `b ${KEY}` }, 2));
  assert.deepStrictEqual(bad.data, { raw: null, stripped: null, message: null });
});

const recent = () => {
  const text = `worktree leak still broken ${KEY} today`;
  return { ...row("prompt", { raw: text, stripped: text, length: text.length }, 1), ts: new Date().toISOString() };
};

function copied(dir, script) {
  const target = path.join(dir, "scripts", script);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(SCRIPTS, script), target);
  fs.cpSync(__dirname, path.join(dir, "scripts", "hooks", "lib"), { recursive: true });
  return target;
}

function run(dir, script, args = []) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: dir,
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    encoding: "utf8",
    timeout: 30000,
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout + r.stderr;
}

const showsWithheld = (out, mark) => {
  assert.ok(!out.includes(BODY), "the key is in the output");
  assert.ok(!out.includes("still broken"), "the row's text is in the output");
  assert.match(out, mark, "the row was not read at all");
};

test("session-recap.js shows no key", (t) => {
  const p = project(t, [recent()]);
  showsWithheld(run(p.dir, path.join(SCRIPTS, "session-recap.js")), /### Turn -1/);
});

const isPublicCopy = () => {
  const marker = path.join(SCRIPTS, "..", "ci", "GENERATED");
  return fs.existsSync(marker) && fs.readFileSync(marker, "utf8").startsWith("mc/public-repo-generated/");
};
const PUBLIC_COPY = isPublicCopy() && "a generated public copy (ci/GENERATED): it does not carry scripts/learn-events-analyze.js";
test("learn-events-analyze.js shows no key", { skip: PUBLIC_COPY }, (t) => {
  const p = project(t, [recent()]);
  showsWithheld(run(p.dir, copied(p.dir, "learn-events-analyze.js")), /TOTAL events: 1/);
});

test("timeline/check.js shows no key", (t) => {
  const p = project(t, [recent()]);
  showsWithheld(run(p.dir, copied(p.dir, path.join("timeline", "check.js"))), /"withheld": true/);
});

for (const [label, args] of [
  ["tail", ["tail"]],
  ["query --json", ["query", "--json"]],
  ["query --archive --json", ["query", "--archive", "--json"]],
]) {
  test(`events/cli.js ${label} shows no key`, (t) => {
    const p = project(t, [recent()]);
    showsWithheld(run(p.dir, path.join(SCRIPTS, "events", "cli.js"), [...args, "--source", p.file]), /"withheld":true/);
  });
}

test("events/cli.js tail -n shows the last rows of the window, checked", (t) => {
  const p = project(t, [PLAIN, recent()]);
  const out = run(p.dir, path.join(SCRIPTS, "events", "cli.js"), ["tail", "-n", "1", "--source", p.file]);
  showsWithheld(out, /"withheld":true/);
  assert.ok(!out.includes("plan the next phase"));
});

test("events/cli.js query --grep does not answer a search for the key", (t) => {
  const p = project(t, [recent()]);
  const out = run(p.dir, path.join(SCRIPTS, "events", "cli.js"), ["query", "--grep", BODY, "--source", p.file]);
  assert.ok(out.includes("# 0 match(es)"), out);
});
