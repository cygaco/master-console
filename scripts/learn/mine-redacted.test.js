#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const test = require("node:test");

const HOOKS = path.join(__dirname, "..", "hooks");
const NEW_BODY = "c".repeat(24);
const OLD_BODY = "d".repeat(24);
const key = (body) => "sk" + "-" + body;

test("a withheld row, an old unredacted row and an ordinary row all come back without a key", (t) => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "mine-"));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  fs.mkdirSync(path.join(project, ".claude", "runtime"), { recursive: true });
  fs.writeFileSync(path.join(project, ".claude", "manifest.json"), "{}");
  const run = (args, input) => {
    const r = spawnSync(process.execPath, args, {
      input,
      cwd: project,
      env: { ...process.env, CLAUDE_PROJECT_DIR: project },
      encoding: "utf8",
      timeout: 30000,
    });
    assert.strictEqual(r.status, 0, r.stderr);
    return r.stdout;
  };

  run([path.join(HOOKS, "prompt-logger.js")], JSON.stringify({ prompt: `first ${key(NEW_BODY)}` }));
  const file = path.join(project, ".claude", "project", "events", "events.jsonl");
  const row = (text, n) =>
    ({ id: `e${n}`, ts: `2026-01-01T00:00:0${n}.000Z`, cat: "prompt", actor: "user", session: "s", data: { raw: text, stripped: text } });
  const plain = row("fix the build", 2);
  fs.appendFileSync(file, [row(`second ${key(OLD_BODY)}`, 1), plain].map((r) => JSON.stringify(r) + "\n").join(""));

  const code =
    "const { query } = require(process.argv[1]);" +
    'process.stdout.write(JSON.stringify(query({ cat: "prompt", limit: 100 })));';
  const out = run(["-e", code, path.join(HOOKS, "lib", "logger.js")]);
  const rows = JSON.parse(out);
  assert.strictEqual(rows.length, 3);
  assert.deepStrictEqual(rows.map((r) => r.data.stripped), [null, null, "fix the build"]);
  assert.deepStrictEqual(rows.map((r) => r.data.raw), [null, null, "fix the build"]);
  assert.deepStrictEqual(rows.map((r) => r.data.withheld), [true, true, undefined]);
  assert.strictEqual(rows[0].data.redacted, 1);
  assert.strictEqual(rows[0].data.length, `first ${key(NEW_BODY)}`.length);
  assert.ok(!out.includes(NEW_BODY));
  assert.ok(!out.includes(OLD_BODY));
  assert.deepStrictEqual(rows[2], plain);
});
