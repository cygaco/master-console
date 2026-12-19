"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");

function fixture({ git = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "paths-gate-test-"));
  fs.mkdirSync(path.join(dir, "scripts", "paths"), { recursive: true });
  fs.mkdirSync(path.join(dir, "framework"), { recursive: true });
  fs.copyFileSync(path.join(__dirname, "gate.js"), path.join(dir, "scripts", "paths", "gate.js"));
  fs.mkdirSync(path.join(dir, "scripts", "hooks", "lib"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "scripts", "hooks", "lib", "tool-path.js"), path.join(dir, "scripts", "hooks", "lib", "tool-path.js"));
  fs.copyFileSync(path.join(ROOT, "framework", "paths.registry.json"), path.join(dir, "framework", "paths.registry.json"));
  fs.writeFileSync(path.join(dir, "good.md"), "Events go to paths.eventsFile.\n");
  if (git) {
    spawnSync("git", ["init", "-q"], { cwd: dir });
    spawnSync("git", ["add", "-A"], { cwd: dir });
  }
  return dir;
}

function gate(dir, ...args) {
  const r = spawnSync(process.execPath, [path.join(dir, "scripts", "paths", "gate.js"), "--check", "docs-tokens", "--json", ...args], {
    cwd: dir,
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
  });
  let report = null;
  try {
    report = JSON.parse(r.stdout);
  } catch {
  }
  return { status: r.status, report, out: r.stdout + r.stderr };
}

test("an untracked stray with a bad token does not fail --tracked", () => {
  const dir = fixture();
  fs.writeFileSync(path.join(dir, "stray.md"), "Old note: paths.notARealKey here.\n");
  const r = gate(dir, "--tracked");
  assert.strictEqual(r.status, 0, r.out);
});

test("the same untracked stray still fails the standalone gate", () => {
  const dir = fixture();
  fs.writeFileSync(path.join(dir, "stray.md"), "Old note: paths.notARealKey here.\n");
  const r = gate(dir);
  assert.strictEqual(r.status, 1, r.out);
  assert.ok(r.report.findings.some((f) => f.file === "stray.md"), r.out);
});

test("a tracked file with a bad token still fails --tracked", () => {
  const dir = fixture();
  fs.writeFileSync(path.join(dir, "bad.md"), "See paths.notARealKey.\n");
  spawnSync("git", ["add", "bad.md"], { cwd: dir });
  const r = gate(dir, "--tracked");
  assert.strictEqual(r.status, 1, r.out);
  assert.ok(r.report.findings.some((f) => f.file === "bad.md"), r.out);
});

function caseRenamedFixture() {
  const dir = fixture();
  fs.writeFileSync(path.join(dir, "bad.md"), "See paths.notARealKey.\n");
  spawnSync("git", ["add", "bad.md"], { cwd: dir });
  fs.renameSync(path.join(dir, "bad.md"), path.join(dir, "Bad.md"));
  return dir;
}
const flagsBad = (r) => r.status === 1 && r.report.findings.some((f) => f.file === "Bad.md");

test("--tracked folds case when asked: a file renamed by case only still fails", () => {
  const r = gate(caseRenamedFixture(), "--tracked", "--path-case=fold");
  assert.ok(flagsBad(r), r.out);
});

test("--tracked compares exactly when asked: another spelling is not the tracked file", () => {
  const r = gate(caseRenamedFixture(), "--tracked", "--path-case=exact");
  assert.strictEqual(r.status, 0, r.out);
});

test("--tracked takes the case rule from core.ignorecase", () => {
  const dir = caseRenamedFixture();
  spawnSync("git", ["config", "core.ignorecase", "true"], { cwd: dir });
  const folded = gate(dir, "--tracked");
  assert.ok(flagsBad(folded), folded.out);
  spawnSync("git", ["config", "core.ignorecase", "false"], { cwd: dir });
  const exact = gate(dir, "--tracked");
  assert.strictEqual(exact.status, 0, exact.out);
});

test("--tracked outside a git repo fails closed", () => {
  const dir = fixture({ git: false });
  const r = gate(dir, "--tracked");
  assert.strictEqual(r.status, 1, r.out);
  assert.ok(/git ls-files failed/.test(r.out), r.out);
});

test("a file name with a hyphen before 'paths.test' in a code span is not a token", () => {
  const dir = fixture();
  fs.writeFileSync(
    path.join(dir, "names.md"),
    "Tests: `scripts/hooks/lib/storage-paths.test.js` and `scripts/mc/hand-run-record-paths.test.js`.\n",
  );
  const r = gate(dir);
  assert.strictEqual(r.status, 0, r.out);
  assert.ok(!r.report.findings.some((f) => f.file === "names.md"), r.out);
});

test("a real unknown token in prose is still a finding", () => {
  const dir = fixture();
  fs.writeFileSync(path.join(dir, "prose.md"), "Events go to paths.notARegisteredKey today.\n");
  const r = gate(dir);
  assert.strictEqual(r.status, 1, r.out);
  assert.ok(r.report.findings.some((f) => f.file === "prose.md"), r.out);
});
