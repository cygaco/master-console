#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const test = require("node:test");

const HOOK = path.join(__dirname, "prompt-logger.js");
const BODY = "a".repeat(24);
const KEY = "sk" + "-" + BODY;

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pl-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function hookWith(t, moduleSource) {
  const dir = tempDir(t);
  fs.copyFileSync(HOOK, path.join(dir, "prompt-logger.js"));
  fs.cpSync(path.join(__dirname, "lib"), path.join(dir, "lib"), { recursive: true });
  const target = path.join(dir, "lib", "secret-patterns.js");
  if (moduleSource === null) fs.rmSync(target, { force: true });
  else fs.writeFileSync(target, moduleSource);
  return path.join(dir, "prompt-logger.js");
}

function logPrompt(t, prompt, hook = HOOK) {
  const project = tempDir(t);
  fs.mkdirSync(path.join(project, ".claude", "runtime"), { recursive: true });
  fs.writeFileSync(path.join(project, ".claude", "manifest.json"), "{}");
  const r = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ prompt }),
    cwd: project,
    env: { ...process.env, CLAUDE_PROJECT_DIR: project },
    encoding: "utf8",
    timeout: 30000,
  });
  const file = path.join(project, ".claude", "project", "events", "events.jsonl");
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const rows = text.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.cat === "prompt");
  return { status: r.status, text, rows };
}

function assertWithheld(data, prompt, count = 1) {
  assert.strictEqual(data.raw, null);
  assert.strictEqual(data.stripped, null);
  assert.strictEqual(data.withheld, true);
  assert.strictEqual(data.redacted, count);
  assert.strictEqual(data.length, prompt.length);
}

function assertKept(data, prompt) {
  assert.strictEqual(data.raw, prompt);
  assert.strictEqual(data.stripped, prompt.replace(/\n/g, " ").slice(0, 500));
  assert.ok(!("withheld" in data));
  assert.strictEqual(data.redacted, 0);
  assert.strictEqual(data.length, prompt.length);
}

test("a prompt holding a key-shaped string is logged with no text", (t) => {
  const prompt = `please use ${KEY} for the call\nthanks`;
  const r = logPrompt(t, prompt);
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.rows.length, 1);
  assertWithheld(r.rows[0].data, prompt);
  assert.ok(!r.text.includes(BODY));
  assert.ok(!r.text.includes("for the call"));
});

test("a key that straddles the 500-character cut leaves no part of itself", (t) => {
  const prompt = "x".repeat(490) + " " + KEY;
  const r = logPrompt(t, prompt);
  assert.strictEqual(r.status, 0);
  assertWithheld(r.rows[0].data, prompt);
  assert.ok(!r.text.includes("sk" + "-"));
});

test("an ordinary prompt is logged unchanged with redacted 0", (t) => {
  const prompt = "<system-reminder>note</system-reminder>\n/plan the next phase";
  const r = logPrompt(t, prompt);
  assert.strictEqual(r.status, 0);
  const { data } = r.rows[0];
  assert.strictEqual(data.raw, prompt);
  assert.strictEqual(data.stripped, "/plan the next phase");
  assert.strictEqual(data.length, prompt.length);
  assert.strictEqual(data.is_slash, true);
  assert.strictEqual(data.redacted, 0);
});

for (const [label, moduleSource] of [
  ["the module is missing", null],
  ["the check throws", 'module.exports = { matchesAny() { throw new Error("broken"); } };'],
  ["the module has no check", "module.exports = {};"],
  ["the check gives no answer", "module.exports = { matchesAny() {} };"],
  ["the count throws", 'module.exports = { matchesAny: () => true, countMatches() { throw new Error("broken"); } };'],
]) {
  test(`no prompt text at all is logged when ${label}`, (t) => {
    const prompt = `unique-prompt-marker ${KEY}`;
    const r = logPrompt(t, prompt, hookWith(t, moduleSource));
    assert.strictEqual(r.status, 0);
    assert.strictEqual(r.rows.length, 1);
    const { data } = r.rows[0];
    assert.strictEqual(data.raw, null);
    assert.strictEqual(data.stripped, null);
    assert.strictEqual(data.redacted, "unavailable");
    assert.strictEqual(data.length, prompt.length);
    assert.strictEqual(data.is_slash, false);
    assert.ok(!r.text.includes("unique-prompt-marker"));
    assert.ok(!r.text.includes(BODY));
  });
}

const EQ = "=";
const VALUE = "v".repeat(16);
const PROSE = "then rename the button and run the tests";

for (const name of ["JWT", "GOOGLE_CLIENT", "LINKEDIN_CLIENT"].map((head) => head + "_SECRET")) {
  for (const [label, prompt] of [
    ["unquoted value then prose", `note ${name}${EQ}${VALUE} ${PROSE}`],
    ["unquoted value then a second line", `${name}${EQ}${VALUE}\n${PROSE}`],
    ["short value then prose", `${name}${EQ}abc ${PROSE}`],
    ["empty assignment then instructions", `${name}${EQ} ${PROSE}`],
    ["empty assignment then instructions on the next line", `${name}${EQ}\n${PROSE}`],
    ["a U+0085 break after the value", `${name}${EQ}${VALUE}\u0085${PROSE}`],
    ["a U+0085 break after an empty assignment", `${name}${EQ}\u0085${PROSE}`],
  ]) {
    test(`${name}, ${label}: the entry is withheld`, (t) => {
      const r = logPrompt(t, prompt);
      assert.strictEqual(r.status, 0);
      assertWithheld(r.rows[0].data, prompt);
      assert.ok(!r.text.includes("rename the button"));
    });
  }

  test(`${name}, named with no match: every word is kept`, (t) => {
    for (const prompt of [`note ${name} is unset ${PROSE}`, `${name}\n${PROSE}`, `${name}\u0085${PROSE}`]) {
      const r = logPrompt(t, prompt);
      assert.strictEqual(r.status, 0);
      assertKept(r.rows[0].data, prompt);
    }
  });
}

test("a key joined by removing a system block does not reach stripped", (t) => {
  const prompt = "use s<system-reminder>note</system-reminder>k-" + BODY + " now";
  const r = logPrompt(t, prompt);
  assert.strictEqual(r.status, 0);
  assertWithheld(r.rows[0].data, prompt, 0);
  assert.ok(!r.text.includes(BODY));
});

test("a multibyte character split across stdin chunks cannot hide an assignment", async (t) => {
  const project = tempDir(t);
  fs.mkdirSync(path.join(project, ".claude", "runtime"), { recursive: true });
  fs.writeFileSync(path.join(project, ".claude", "manifest.json"), "{}");
  const signal = path.join(project, "signal.js");
  fs.writeFileSync(signal, 'process.stdin.once("data", () => process.stderr.write("got-first"));\n');
  const nbsp = "\u00a0";
  const prompt = "JWT_SECRET" + nbsp + EQ + nbsp + VALUE + " " + PROSE;
  const bytes = Buffer.from(JSON.stringify({ prompt }), "utf8");
  const split = bytes.indexOf(Buffer.from(nbsp, "utf8")) + 1;

  const child = spawn(process.execPath, ["-r", signal, HOOK], {
    cwd: project,
    env: { ...process.env, CLAUDE_PROJECT_DIR: project },
    timeout: 30000,
  });
  let sent = false;
  child.stderr.on("data", (d) => {
    if (sent || !String(d).includes("got-first")) return;
    sent = true;
    child.stdin.end(bytes.subarray(split));
  });
  child.stdin.write(bytes.subarray(0, split));
  const status = await new Promise((resolve) => child.on("close", resolve));

  assert.strictEqual(status, 0);
  assert.ok(sent, "the second chunk was sent after the first was read");
  const file = path.join(project, ".claude", "project", "events", "events.jsonl");
  const row = JSON.parse(fs.readFileSync(file, "utf8").trim());
  assertWithheld(row.data, prompt);
  assert.ok(!fs.readFileSync(file, "utf8").includes(VALUE));
});

const fill = (n) => "word ".repeat(Math.ceil(n / 5)).slice(0, n - 1) + " ";

function longPrompt(at, key) {
  const upTo = fill(at) + key + " ";
  return upTo + fill(300000 - upTo.length);
}

for (const [label, at] of [["past the cut", 262200], ["across the cut", 262130]]) {
  test(`a very long prompt with a key ${label} is written cut at a whitespace and marked truncated`, (t) => {
    const prompt = longPrompt(at, KEY);
    assert.strictEqual(prompt.length, 300000);

    const started = Date.now();
    const r = logPrompt(t, prompt);
    assert.ok(Date.now() - started < 10000);
    assert.strictEqual(r.status, 0);
    const { data } = r.rows[0];
    assert.strictEqual(data.raw, prompt.slice(0, prompt.lastIndexOf(" ", 262144)));
    assert.strictEqual(data.stripped, prompt.slice(0, 500));
    assert.ok(!("withheld" in data));
    assert.strictEqual(data.redacted, 0);
    assert.strictEqual(data.truncated, true);
    assert.strictEqual(data.length, 300000);
    assert.ok(!r.text.includes(BODY));
  });
}

test("a very long prompt with a key before the cut is withheld", (t) => {
  const prompt = longPrompt(100, KEY);
  const r = logPrompt(t, prompt);
  assert.strictEqual(r.status, 0);
  assertWithheld(r.rows[0].data, prompt);
  assert.strictEqual(r.rows[0].data.truncated, true);
  assert.ok(!r.text.includes(BODY));
});

test("a very long prompt with no whitespace to cut at is withheld", (t) => {
  const prompt = "z".repeat(262200);
  const r = logPrompt(t, prompt);
  assert.strictEqual(r.status, 0);
  assertWithheld(r.rows[0].data, prompt);
  assert.strictEqual(r.rows[0].data.truncated, true);
});

test("a short prompt's row carries no truncated field", (t) => {
  const r = logPrompt(t, "plan it");
  assert.ok(!("truncated" in r.rows[0].data));
});

function smartContextLog(t, prompt, enriched) {
  const project = tempDir(t);
  fs.mkdirSync(path.join(project, ".claude", "runtime"), { recursive: true });
  const stub = path.join(project, "stub.js");
  const answer = JSON.stringify({ content: [{ text: JSON.stringify({ prompt: enriched, learnings: [], traces: [], decisions: [], state: [], inbox: [] }) }] });
  fs.writeFileSync(stub, `const https = require("https"); const { EventEmitter } = require("events");
https.request = (options, done) => {
  const req = new EventEmitter(); req.write = () => {}; req.destroy = () => {};
  req.end = () => { const res = new EventEmitter(); done(res); res.emit("data", ${JSON.stringify(answer)}); res.emit("end"); };
  return req;
};
const sources = require(${JSON.stringify(path.join(__dirname, "lib", "context-sources"))});
sources.getSystemState = () => [{ ts: "t", content: "one item, so that there is context to send" }];
`);
  const r = spawnSync(process.execPath, ["-r", stub, path.join(__dirname, "smart-context.js")], {
    input: JSON.stringify({ prompt }),
    cwd: project,
    env: { ...process.env, CLAUDE_PROJECT_DIR: project, HOME: project, USERPROFILE: project, ANTHROPIC_API_KEY: "not-a-key", DISABLE_SMART_CONTEXT: "" },
    encoding: "utf8",
    timeout: 30000,
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const logs = fs.readdirSync(project, { recursive: true }).filter((f) => path.basename(String(f)) === "smart-context.log");
  assert.strictEqual(logs.length, 1, "one log");
  return fs.readFileSync(path.join(project, String(logs[0])), "utf8");
}

test("smart-context: a withheld prompt takes the enriched text with it", (t) => {
  const log = smartContextLog(t, `please use ${KEY} for the call`, `use the value ${BODY} for the call`);
  assert.match(log, /RAW: \(text withheld\)\n  OUT: \(text withheld\)\n/);
  assert.ok(!log.includes(BODY));
});

test("smart-context: a clean prompt is logged with its enriched text", (t) => {
  const log = smartContextLog(t, "please look at the call", "look at the call and its test");
  assert.match(log, /RAW: please look at the call\n  OUT: look at the call and its test\n/);
});
