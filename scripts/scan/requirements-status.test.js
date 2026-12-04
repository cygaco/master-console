"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SCRIPT = path.join(__dirname, "requirements-status.js");
const REL = [".claude", "project", "events", "requirements-staged.jsonl"];

function project(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mc-reqstatus-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.mkdirSync(path.join(d, ".claude", "project", "events"), { recursive: true });
  return d;
}
const last = (d) => {
  const { ts, reviewed_at, ...rest } = JSON.parse(fs.readFileSync(path.join(d, ...REL), "utf8").trim());
  assert.ok(ts && reviewed_at);
  return rest;
};

test("an approval is the same record as the old program wrote", (t) => {
  const a = project(t);
  const old =
    "const fs=require('fs'); fs.appendFileSync('.claude/project/events/requirements-staged.jsonl', JSON.stringify({id:'ENTRY_ID', ts:new Date().toISOString(), type:'status_update', status:'approved', reviewed_at:new Date().toISOString(), reviewed_by:'user'}) + '\\n')";
  assert.equal(spawnSync(process.execPath, ["-e", old], { cwd: a }).status, 0);
  const b = project(t);
  const r = spawnSync(process.execPath, [SCRIPT, "ENTRY_ID", "approved"], { cwd: b, env: { ...process.env, CLAUDE_PROJECT_DIR: b }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(last(b), last(a));
});

test("a rejection carries the note; a wrong status or a path as the id is refused", (t) => {
  const d = project(t);
  const env = { ...process.env, CLAUDE_PROJECT_DIR: d };
  const run = (...argv) => spawnSync(process.execPath, [SCRIPT, ...argv], { cwd: d, env, encoding: "utf8" });
  assert.equal(run("E1", "rejected", "--note", "too vague").status, 0);
  assert.equal(last(d).review_note, "too vague");
  const before = fs.readFileSync(path.join(d, ...REL), "utf8");
  for (const argv of [["E1", "maybe"], ["../x", "approved"], ["\\\\nohost.invalid\\s", "approved"], ["a/b", "approved"]]) {
    assert.notEqual(run(...argv).status, 0, argv.join(" "));
  }
  assert.equal(fs.readFileSync(path.join(d, ...REL), "utf8"), before);
});

function link(target, at, type) {
  try {
    fs.symlinkSync(target, at, type);
    return null;
  } catch (e) {
    return `this system does not allow links (${e.code})`;
  }
}

test("a linked events folder that leaves the project is refused, nothing is written there", (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mc-reqstatus-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "mc-reqstatus-out-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.mkdirSync(path.join(d, ".claude", "project"), { recursive: true });
  const why = link(outside, path.join(d, ".claude", "project", "events"), "junction");
  if (why) return t.skip(why);
  const r = spawnSync(process.execPath, [SCRIPT, "E1", "approved"], { cwd: d, env: { ...process.env, CLAUDE_PROJECT_DIR: d }, encoding: "utf8" });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /outside the project is refused/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test("a linked staged file is refused, even to a place inside the project", (t) => {
  const d = project(t);
  const real = path.join(d, "elsewhere.jsonl");
  fs.writeFileSync(real, "keep");
  const why = link(real, path.join(d, ...REL), "file");
  if (why) return t.skip(why);
  const r = spawnSync(process.execPath, [SCRIPT, "E1", "approved"], { cwd: d, env: { ...process.env, CLAUDE_PROJECT_DIR: d }, encoding: "utf8" });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /a link is refused/);
  assert.equal(fs.readFileSync(real, "utf8"), "keep");
});
