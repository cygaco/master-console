"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SCRIPT = path.resolve(__dirname, "get.js");

function project(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mc-get-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.mkdirSync(path.join(d, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(d, ".claude", "paths.json"), JSON.stringify({ karpathyRuns: "_docs/runs", eventsFile: "ev/e.jsonl" }));
  return d;
}
const run = (cwd, argv) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...argv], { cwd, env: { ...process.env, CLAUDE_PROJECT_DIR: cwd }, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const old = (cwd, code) => spawnSync(process.execPath, ["-e", code], { cwd, encoding: "utf8" }).stdout;

test("a key prints the same as the old program", (t) => {
  const d = project(t);
  const before = old(d, "console.log(JSON.parse(require('fs').readFileSync('.claude/paths.json','utf8')).karpathyRuns)");
  const after = run(d, ["karpathyRuns"]);
  assert.equal(after.code, 0);
  assert.equal(after.out, before);
  assert.equal(after.out, "_docs/runs\n");
});

test("a manifest path prints the same as the old program, and the default when it has none", (t) => {
  const d = project(t);
  const fallback = ".claude/agents/president/_system/oneshot/retros";
  const oldCode = `console.log(require('./.claude/manifest.json').projectPaths?.retro || '${fallback}')`;
  fs.writeFileSync(path.join(d, ".claude", "manifest.json"), JSON.stringify({ projectPaths: {} }));
  assert.equal(run(d, ["--project-path", "retro", "--default", fallback]).out, old(d, oldCode));
  fs.writeFileSync(path.join(d, ".claude", "manifest.json"), JSON.stringify({ projectPaths: { retro: "my/retros" } }));
  assert.equal(run(d, ["--project-path", "retro", "--default", fallback]).out, old(d, oldCode));
});

test("a network path or a path as the key is refused", (t) => {
  const d = project(t);
  for (const v of ["\\\\nohost.invalid\\share\\x", "//nohost.invalid/share/x", "../x", "a/b"]) {
    const r = run(d, [v]);
    assert.notEqual(r.code, 0, v);
    assert.equal(r.out, "");
  }
});

test("a key that is not there prints what the old program printed, and exits 0", (t) => {
  const d = project(t);
  const code = "console.log(JSON.parse(require('fs').readFileSync('.claude/paths.json','utf8')).nope)";
  const before = old(d, code);
  assert.equal(before, "undefined\n");
  const r = run(d, ["nope"]);
  assert.equal(r.out, before);
  assert.equal(r.code, 0);
});

test("a manifest that cannot be read fails, as the old program did, and prints no default", (t) => {
  const d = project(t);
  const fallback = "my/default";
  const args = ["--project-path", "retro", "--default", fallback];
  const oldCode = `console.log(require('./.claude/manifest.json').projectPaths?.retro || '${fallback}')`;
  assert.notEqual(spawnSync(process.execPath, ["-e", oldCode], { cwd: d }).status, 0);
  const missing = run(d, args);
  assert.notEqual(missing.code, 0);
  assert.equal(missing.out, "");
  fs.writeFileSync(path.join(d, ".claude", "manifest.json"), "{ not json");
  const broken = run(d, args);
  assert.notEqual(broken.code, 0);
  assert.equal(broken.out, "");
});

test("a project-path name is looked up as the object's own property only", (t) => {
  const d = project(t);
  fs.writeFileSync(path.join(d, ".claude", "manifest.json"), JSON.stringify({ projectPaths: { retro: "r" } }));
  for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    const r = run(d, ["--project-path", name, "--default", "fallback/x"]);
    assert.equal(r.out, "fallback/x\n", name);
  }
});
