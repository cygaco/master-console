"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const { runPostflight, clearExternalChecks } = require("./postflight");
const { runPreflight, GATES } = require("./preflight");

function tmp(t, tag) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `mc-src-only-${tag}-`)));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const marker = (file) => `require("fs").writeFileSync(${JSON.stringify(file)}, "ran");\n`;

test("postflight does not run a scripts/check/mc-health.js that only the project holds", (t) => {
  const project = tmp(t, "post");
  const mark = path.join(tmp(t, "marks"), "mc-health.txt");
  assert.ok(!fs.existsSync(path.join(ROOT, "scripts", "check", "mc-health.js")), "precondition: this version does not ship mc-health.js");
  write(path.join(project, "scripts", "check", "mc-health.js"), marker(mark));
  clearExternalChecks();
  const r = runPostflight({ targetRoot: project, txId: "gate-test" });
  assert.ok(!fs.existsSync(mark), "the project's own mc-health.js ran");
  const health = r.checks.find((c) => c.name === "mc-health");
  assert.strictEqual(health.status, "degraded");
  assert.strictEqual(health.reason, "not run: no health rollup script is part of this version");
});

test("self-update layout: the project's own postflight.js does not run a project-only scripts/check/mc-health.js", (t) => {
  const project = tmp(t, "selfup");
  const mark = path.join(tmp(t, "marks-selfup"), "mc-health.txt");
  for (const rel of ["scripts/mc/postflight.js", "scripts/mc/lib/update-events.js"]) {
    write(path.join(project, rel), fs.readFileSync(path.join(ROOT, rel), "utf8"));
  }
  fs.cpSync(path.join(ROOT, "scripts", "hooks", "lib"), path.join(project, "scripts", "hooks", "lib"), { recursive: true });
  write(path.join(project, "scripts", "check", "mc-health.js"), marker(mark));
  const pf = require(path.join(project, "scripts", "mc", "postflight.js"));
  pf.clearExternalChecks();
  const r = pf.runPostflight({ targetRoot: project, txId: "t", txDir: path.join(project, ".mc", "transactions", "t") });
  assert.ok(!fs.existsSync(mark), "the project's own mc-health.js ran in the self-update layout");
  const health = r.checks.find((c) => c.name === "mc-health");
  assert.strictEqual(health.status, "degraded");
  assert.strictEqual(health.reason, "not run: no health rollup script is part of this version");
});

test("postflight does not run a built-in check script from the project when the engine lacks it", (t) => {
  const project = tmp(t, "post2");
  const marks = tmp(t, "marks2");
  const { runBuiltinCheck } = require("./postflight");
  const planted = path.join(project, "scripts", "checks", "mc-manifest-honesty.js");
  write(planted, marker(path.join(marks, "honesty.txt")));
  runBuiltinCheck("manifest-honesty", project);
  assert.ok(!fs.existsSync(path.join(marks, "honesty.txt")), "the project's copy of a built-in check ran");
});

test("preflight does not run a gate script that only the project holds; the line says so", (t) => {
  const project = tmp(t, "pre");
  const source = tmp(t, "src");
  const marks = tmp(t, "marks3");
  for (const g of GATES) write(path.join(project, g.script), marker(path.join(marks, `${g.name}.txt`)));
  const report = runPreflight({ targetRoot: project, sourceTreeRoot: source, toVersion: "0.0.0" });
  assert.deepStrictEqual(fs.readdirSync(marks), [], "a project-only gate script ran");
  assert.ok(report.gates.length > 0, "no gate results");
  for (const g of report.gates) {
    assert.strictEqual(g.status, "degraded");
    assert.match(g.reason, /^not run: scripts\/checks\/.* is not part of this version/);
  }
});

test("preflight still runs a gate script in a self-update, where the source tree is the project", (t) => {
  const project = tmp(t, "self");
  for (const g of GATES) {
    write(path.join(project, g.script), `process.stdout.write(JSON.stringify({ name: ${JSON.stringify(g.name)}, status: "green", reason: "self" }));\n`);
  }
  const report = runPreflight({ targetRoot: project, toVersion: "0.0.0" });
  assert.ok(report.gates.length > 0, "no gate results");
  for (const g of report.gates) assert.strictEqual(g.status, "green", JSON.stringify(g));
});
