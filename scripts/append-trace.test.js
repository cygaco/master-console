"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const ENTRY = { id: "RT-9", ts: "2026-01-01T00:00:00.000Z", problem: "p" };

function project(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mc-trace-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.mkdirSync(path.join(d, ".claude", "project", "memory"), { recursive: true });
  fs.copyFileSync(path.join(REPO, ".claude", "paths.json"), path.join(d, ".claude", "paths.json"));
  return d;
}
const file = (d) => path.join(d, ".claude", "project", "memory", "traces.jsonl");

test("the trace line is the same as the old program wrote", (t) => {
  const a = project(t);
  const old = `const {PATHS}=require('./scripts/hooks/lib/paths'); const fs=require('fs'); fs.appendFileSync(PATHS.tracesFile, JSON.stringify(${JSON.stringify(ENTRY)})+'\\n')`;
  const o = spawnSync(process.execPath, ["-e", old], { cwd: REPO, env: { ...process.env, CLAUDE_PROJECT_DIR: a }, encoding: "utf8" });
  assert.equal(o.status, 0, o.stderr);
  const b = project(t);
  const r = spawnSync(process.execPath, [path.join(REPO, "scripts", "append-trace.js"), JSON.stringify(ENTRY)], { cwd: REPO, env: { ...process.env, CLAUDE_PROJECT_DIR: b }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(file(b), "utf8"), fs.readFileSync(file(a), "utf8"));
});

test("an entry with no time gets the current time, filled by the script; one with a time keeps it", (t) => {
  const d = project(t);
  const run = (entry) => spawnSync(process.execPath, [path.join(REPO, "scripts", "append-trace.js"), JSON.stringify(entry)], { cwd: d, env: { ...process.env, CLAUDE_PROJECT_DIR: d }, encoding: "utf8" });
  const before = Date.now();
  assert.equal(run({ id: "RT-1", problem: "p" }).status, 0);
  assert.equal(run(ENTRY).status, 0);
  const [a, b] = fs.readFileSync(file(d), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(Date.parse(a.ts) >= before - 1000 && Date.parse(a.ts) <= Date.now() + 1000, String(a.ts));
  assert.equal(a.ts, new Date(a.ts).toISOString());
  assert.equal(b.ts, ENTRY.ts);
});
