"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const SCRIPT = path.join(__dirname, "request-approval.js");
const OLD = `
const { writeYaml, nowIso } = require('./scripts/sprint/fs');
const { approvalId } = require('./scripts/sprint/ids');
const SPRINT = require('./scripts/sprint/paths');
const id = approvalId(SPRINT.approvals);
const now = nowIso();
writeYaml(require('path').join(SPRINT.approvals, id + '.yaml'), {
  schema: 'mc/sprint/approval/v1', id, sprint: process.env.SPRINT_ID || 'SP-...', level: 'release_approval_required',
  required_for: 'production deploy of release RL-1', linked_release: 'RL-1', state: 'pending', requested_by: 'alpha',
  decided_by: null, decided_at: null, reason: '', evidence: [], created_at: now, updated_at: now,
});
console.log('approval:', id);
`;

function project(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mc-approval-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.mkdirSync(path.join(d, ".claude"), { recursive: true });
  return d;
}
const env = (d) => ({ ...process.env, CLAUDE_PROJECT_DIR: d, SPRINT_ID: "SP-T" });
const records = (d) => {
  const dir = path.join(d, ".claude", "project", "sprint", "approvals");
  const f = fs.readdirSync(dir).filter((n) => n.endsWith(".yaml"));
  assert.equal(f.length, 1);
  return fs.readFileSync(path.join(dir, f[0]), "utf8").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "T");
};

test("the approval record and the printed line match the old program", (t) => {
  const a = project(t);
  const o = spawnSync(process.execPath, ["-e", OLD], { cwd: REPO, env: env(a), encoding: "utf8" });
  assert.equal(o.status, 0, o.stderr);
  const b = project(t);
  const r = spawnSync(process.execPath, [SCRIPT, "--required-for", "production deploy of release RL-1", "--linked-release", "RL-1"], { cwd: b, env: env(b), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, o.stdout);
  assert.equal(records(b), records(a));
});

test("missing arguments are refused", (t) => {
  const d = project(t);
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: d, env: env(d), encoding: "utf8" });
  assert.equal(r.status, 2);
});

test("there is no --level option: the level is always release_approval_required", (t) => {
  const d = project(t);
  const r = spawnSync(process.execPath, [SCRIPT, "--required-for", "x", "--linked-release", "RL-1", "--level", "other"], { cwd: d, env: env(d), encoding: "utf8" });
  const dir = path.join(d, ".claude", "project", "sprint", "approvals");
  const written = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  for (const f of written) assert.match(fs.readFileSync(path.join(dir, f), "utf8"), /level: release_approval_required/);
  assert.ok(r.status === 0 || r.status === 2, r.stderr);
  assert.ok(!/level: other/.test(written.map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("")));
});

test("a flag whose value is missing is refused with a plain line, and nothing is written", (t) => {
  for (const argv of [
    ["--required-for", "--linked-release", "RL-1"],
    ["--required-for", "x", "--linked-release"],
    ["--required-for", "x", "--linked-release", "RL-1", "--sprint"],
    ["--required-for", "x", "--linked-release", "RL-1", "--sprint", "--other"],
  ]) {
    const d = project(t);
    const r = spawnSync(process.execPath, [SCRIPT, ...argv], { cwd: d, env: env(d), encoding: "utf8" });
    assert.equal(r.status, 2, argv.join(" ") + r.stderr);
    assert.match(r.stderr, /needs a value/, argv.join(" "));
    assert.ok(!fs.existsSync(path.join(d, ".claude", "project", "sprint", "approvals")), argv.join(" "));
  }
});
