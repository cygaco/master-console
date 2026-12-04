"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const SCRIPT = path.join(__dirname, "record.js");
const LOG = [".claude", "project", "events", "events.jsonl"];

function project(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mc-record-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.mkdirSync(path.join(d, ".claude", "project", "events"), { recursive: true });
  return d;
}
const env = (d) => ({ ...process.env, CLAUDE_PROJECT_DIR: d });
const run = (d, argv) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...argv], { cwd: d, env: env(d), encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const old = (d, code, extra = []) => spawnSync(process.execPath, ["-e", code, ...extra], { cwd: REPO, env: env(d), encoding: "utf8" });
const rows = (d) => {
  const f = path.join(d, ...LOG);
  if (!fs.existsSync(f)) return [];
  return fs
    .readFileSync(f, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const { id, ts, ...rest } = JSON.parse(l);
      return rest;
    });
};

test("one finding: the same record as the old program", (t) => {
  const finding = { persona: "x", severity: "high", file: "a.js" };
  const a = project(t);
  old(a, "const {log}=require('./scripts/hooks/lib/logger'); log('qa', JSON.parse(process.argv[1]))", ["--", JSON.stringify(finding)]);
  const b = project(t);
  assert.equal(run(b, ["add", "qa", "--json", JSON.stringify(finding)]).code, 0);
  assert.equal(rows(a).length, 1);
  assert.deepEqual(rows(b), rows(a));
});

test("a list, once from the command line and once from a file in the project: one record each, as before", (t) => {
  const list = [{ n: 1 }, { n: 2 }];
  const a = project(t);
  old(a, "const {log}=require('./scripts/hooks/lib/logger'); const findings=JSON.parse(process.argv[1]); findings.forEach(f => log('qa', f))", ["--", JSON.stringify(list)]);
  const b = project(t);
  run(b, ["add", "qa", "--json", JSON.stringify(list), "--each"]);
  const c = project(t);
  fs.writeFileSync(path.join(c, "f.json"), JSON.stringify(list));
  assert.equal(run(c, ["add", "qa", "--file", "f.json", "--each"]).code, 0);
  assert.equal(rows(a).length, 2);
  assert.deepEqual(rows(b), rows(a));
  assert.deepEqual(rows(c), rows(a));
});

test("a record with a session and the OK line, as before", (t) => {
  const a = project(t);
  const o = old(a, "const {log}=require('./scripts/hooks/lib/logger'); log('inbox', {from:'s', message:'m', files_changed:['f']}, {session:'abc'}); console.log('OK')");
  const b = project(t);
  const r = run(b, ["add", "inbox", "--json", JSON.stringify({ from: "s", message: "m", files_changed: ["f"] }), "--session", "abc", "--say-ok"]);
  assert.equal(r.out, o.stdout);
  assert.deepEqual(rows(b), rows(a));
  assert.equal(rows(b)[0].session, "abc");
});

test("the inbox read prints the same line as the old program", (t) => {
  const d = project(t);
  run(d, ["add", "inbox", "--json", '{"from":"s","message":"m"}']);
  run(d, ["add", "qa", "--json", '{"n":1}']);
  const before = old(d, "const {query}=require('./scripts/hooks/lib/logger'); const msgs=query({cat:'inbox',since:Date.now()-86400000}); console.log(JSON.stringify(msgs))");
  const after = run(d, ["read", "--cat", "inbox", "--since-hours", "24"]);
  assert.equal(after.out, before.stdout);
  assert.equal(JSON.parse(after.out).length, 1);
});

test("a network path or a path outside the project is refused and nothing is written", (t) => {
  const d = project(t);
  const outside = path.join(project(t), "o.json");
  fs.writeFileSync(outside, "{}");
  for (const v of ["\\\\nohost.invalid\\share\\x", "//nohost.invalid/share/x", outside, "../../o.json"]) {
    const r = run(d, ["add", "qa", "--file", v]);
    assert.notEqual(r.code, 0, v);
    assert.ok(/network path is refused|outside the project is refused/.test(r.err), `${v}: ${r.err}`);
  }
  assert.deepEqual(rows(d), []);
});
