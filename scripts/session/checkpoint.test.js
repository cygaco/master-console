"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const SCRIPT = path.join(__dirname, "checkpoint.js");
const OLD =
  "const fs=require('fs'),p=require('path'),{query}=require('./scripts/hooks/lib/logger');const t=(e)=>new Date(e.ts).toISOString().slice(0,19);const prompts=query({cat:'prompt',limit:30}).map((e)=>'['+t(e)+'] '+String((e.data&&e.data.stripped)||'').slice(0,200));const tools=query({cat:'tool',limit:10}).map((e)=>(t(e)+' '+((e.data&&e.data.tool)||'?')+' '+(e.data&&e.data.success?'ok':'ERR')+' '+((e.data&&e.data.file)||'')).trim());const rt=p.join('.claude','runtime');fs.mkdirSync(rt,{recursive:true});const ts=new Date().toISOString();fs.writeFileSync(p.join(rt,'.session-checkpoint.json'),JSON.stringify({timestamp:ts,reason:'manual',promptLog:prompts.join('\\n'),recentTools:tools},null,2));fs.writeFileSync(p.join('.claude','.last-checkpoint'),String(Date.now()));console.log('Checkpoint saved at '+ts+' | prompts '+prompts.length+' | tool calls '+tools.length)";

function project(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mc-checkpoint-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const ev = path.join(d, ".claude", "project", "events");
  fs.mkdirSync(ev, { recursive: true });
  const line = (cat, data, n) => JSON.stringify({ id: "e" + n, ts: `2026-01-01T00:00:0${n}.000Z`, cat, actor: "x", session: "s", data });
  fs.writeFileSync(
    path.join(ev, "events.jsonl"),
    [line("prompt", { stripped: "hello" }, 1), line("tool", { tool: "Edit", success: true, file: "a.js" }, 2), line("tool", { tool: "Bash", success: false }, 3)].join("\n") + "\n",
  );
  return d;
}
const env = (d) => ({ ...process.env, CLAUDE_PROJECT_DIR: d });
const read = (d) => {
  const j = JSON.parse(fs.readFileSync(path.join(d, ".claude", "runtime", ".session-checkpoint.json"), "utf8"));
  delete j.timestamp;
  return j;
};

test("the checkpoint file and the printed line match the old program", (t) => {
  const a = project(t);
  fs.mkdirSync(path.join(a, "scripts", "hooks"), { recursive: true });
  fs.cpSync(path.join(REPO, "scripts", "hooks", "lib"), path.join(a, "scripts", "hooks", "lib"), { recursive: true });
  const o2 = spawnSync(process.execPath, ["-e", OLD], { cwd: a, env: env(a), encoding: "utf8" });
  assert.equal(o2.status, 0, o2.stderr);
  const expected = read(a);
  const expectedLine = o2.stdout.replace(/at \S+ \|/, "at T |");
  const b = project(t);
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: b, env: env(b), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(read(b), expected);
  assert.equal(r.stdout.replace(/at \S+ \|/, "at T |"), expectedLine);
  assert.ok(fs.existsSync(path.join(b, ".claude", ".last-checkpoint")));
  assert.equal(expected.recentTools.length, 2);
});

function link(target, at, type) {
  try {
    fs.symlinkSync(target, at, type);
    return null;
  } catch (e) {
    return `this system does not allow links (${e.code})`;
  }
}
const nothingWritten = (outside) => assert.deepEqual(fs.readdirSync(outside), []);

test("a linked runtime folder that leaves the project is refused, nothing is written there", (t) => {
  const d = project(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "mc-checkpoint-out-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const why = link(outside, path.join(d, ".claude", "runtime"), "junction");
  if (why) return t.skip(why);
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: d, env: env(d), encoding: "utf8" });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /outside the project is refused/);
  nothingWritten(outside);
});

test("a linked checkpoint file is refused, even to a place inside the project", (t) => {
  const d = project(t);
  const real = path.join(d, "elsewhere.json");
  fs.writeFileSync(real, "keep");
  fs.mkdirSync(path.join(d, ".claude", "runtime"), { recursive: true });
  const why = link(real, path.join(d, ".claude", "runtime", ".session-checkpoint.json"), "file");
  if (why) return t.skip(why);
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: d, env: env(d), encoding: "utf8" });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /a link is refused/);
  assert.equal(fs.readFileSync(real, "utf8"), "keep");
});

test("with the project variable pointing elsewhere, the old program and the script write in the working folder only", (t) => {
  const other = project(t);
  const mk = (cwdDir) => {
    fs.mkdirSync(path.join(cwdDir, "scripts", "hooks"), { recursive: true });
    fs.cpSync(path.join(REPO, "scripts", "hooks", "lib"), path.join(cwdDir, "scripts", "hooks", "lib"), { recursive: true });
  };
  const a = project(t);
  mk(a);
  const o = spawnSync(process.execPath, ["-e", OLD], { cwd: a, env: env(other), encoding: "utf8" });
  assert.equal(o.status, 0, o.stderr);
  assert.ok(fs.existsSync(path.join(a, ".claude", "runtime", ".session-checkpoint.json")));
  assert.ok(fs.existsSync(path.join(a, ".claude", ".last-checkpoint")));

  const b = project(t);
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: b, env: env(other), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(b, ".claude", "runtime", ".session-checkpoint.json")));
  assert.ok(fs.existsSync(path.join(b, ".claude", ".last-checkpoint")));
  assert.ok(!fs.existsSync(path.join(other, ".claude", "runtime")));
  assert.ok(!fs.existsSync(path.join(other, ".claude", ".last-checkpoint")));
});
