"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REAL_ROOT = path.resolve(__dirname, "..", "..");
const RUNNER = path.join(REAL_ROOT, "scripts", "checks", "run-tests.js");
const DECL = require(RUNNER);
const PASSING = 'const test = require("node:test");\ntest("dummy passes", () => {});\n';
const FAILING = 'const test = require("node:test");\nconst assert = require("node:assert");\ntest("dummy fails", () => { assert.strictEqual(1, 2, "planted failure"); });\n';
const CRASHING = "process.exit(7);\n";
const COUNTING = 'const test = require("node:test");\ntest("one", () => {});\ntest("two", () => {});\ntest("three", () => {});\n';
const ID = "RM-FIXTURE-1";
const ROADMAP = `# Roadmap\n\n- ${ID} a fixture row\n`;

function env() {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (k.startsWith("GIT_") || k === "NODE_TEST_CONTEXT") delete e[k];
  return e;
}
function git(dir, args) {
  const g = spawnSync("git", ["-c", "user.name=f", "-c", "user.email=f@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env: env(), encoding: "utf8" });
  if (g.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${g.stderr || g.stdout}`);
  return g.stdout.trim();
}

function withRepo({ files, alone, quarantined = [] }, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rtaln-"));
  try {
    const all = { "ROADMAP.md": ROADMAP, ...files };
    for (const [rel, content] of Object.entries(all)) {
      const abs = path.join(dir, ...rel.split("/"));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf8");
    }
    git(dir, ["init", "-q"]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "--no-verify", "--allow-empty", "-m", "base"]);
    const base = git(dir, ["rev-parse", "HEAD"]);
    const q = {
      entries: quarantined.map((file) => ({
        file, causeLines: ["1 !== 2", "planted failure"], failCount: 1, cause: "fixture", filedUnder: "FIXTURE-1",
        expiry: "later", expiryVersion: "99.0.0", observedOn: DECL.currentStamp(),
      })),
      $floor: 1, base, $normalizer: DECL.NORMALIZER_DECLARATION, $dropClass: DECL.DROP_CLASS_DECLARATION, $ceilings: DECL.CEILINGS,
    };
    fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
    fs.writeFileSync(path.join(dir, "tests", "quarantine.json"), JSON.stringify(q, null, 2) + "\n", "utf8");
    if (alone !== undefined) {
      fs.writeFileSync(path.join(dir, "tests", "run-alone.json"), typeof alone === "string" ? alone : JSON.stringify({ entries: alone }), "utf8");
    }
    git(dir, ["add", "-A"]);
    return fn(dir);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { }
  }
}

function run(dir, args) {
  const r = spawnSync(process.execPath, [RUNNER, "--root", dir, ...(args || [])], { cwd: dir, env: env(), encoding: "utf8", timeout: 120000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  assert.strictEqual(r.error, undefined, String(r.error));
  assert.notStrictEqual(r.status, null);
  return { status: r.status, out: `${r.stdout || ""}\n${r.stderr || ""}` };
}
const item = (file, over) => ({ file, reason: "measures timing a crowded batch inflates", roadmap: ID, ...(over || {}) });
const OK = { "tests/ok/pass.test.js": PASSING };

test("a planted failing file on the list turns the run red and is named", () => {
  withRepo({ files: { ...OK, "tests/t/slow.test.js": FAILING }, alone: [item("tests/t/slow.test.js")] }, (dir) => {
    const r = run(dir);
    assert.notStrictEqual(r.status, 0, r.out);
    assert.match(r.out, /run-tests: FAIL — /, r.out);
    assert.match(r.out, /alone: tests\/t\/slow\.test\.js \(fail\)/, r.out);
  });
});

test("a planted crashing file (non-zero exit, no 'not ok') turns the run red", () => {
  withRepo({ files: { ...OK, "tests/t/crash.test.js": CRASHING }, alone: [item("tests/t/crash.test.js")] }, (dir) => {
    const r = run(dir);
    assert.notStrictEqual(r.status, 0, r.out);
    assert.match(r.out, /run-tests: FAIL — /, r.out);
    assert.match(r.out, /alone: tests\/t\/crash\.test\.js \(fail\)/, r.out);
  });
});

test("a planted passing file on the list runs exactly once, alone, and is named as passing", () => {
  const marker = 'require("fs").appendFileSync(require("path").join(__dirname, "runs.log"), "x");\n';
  withRepo({ files: { ...OK, "tests/t/once.test.js": marker + PASSING }, alone: [item("tests/t/once.test.js")] }, (dir) => {
    const r = run(dir);
    assert.strictEqual(r.status, 0, r.out);
    assert.match(r.out, /run-tests: PASS — /, r.out);
    assert.match(r.out, /alone: tests\/t\/once\.test\.js \(pass\)/, r.out);
    assert.strictEqual(fs.readFileSync(path.join(dir, "tests", "t", "runs.log"), "utf8"), "x");
    assert.match(r.out, /primary: 1 file\(s\) in 1 batch/, r.out);
  });
});

test("totals equal the batch tests plus the alone tests", () => {
  withRepo({ files: { ...OK, "tests/t/three.test.js": COUNTING }, alone: [item("tests/t/three.test.js")] }, (dir) => {
    const r = run(dir);
    assert.strictEqual(r.status, 0, r.out);
    assert.match(r.out, /\(tests 4, pass 4, fail 0/, r.out);
  });
});

test("a missing run-alone.json means none", () => {
  withRepo({ files: OK }, (dir) => {
    const r = run(dir);
    assert.strictEqual(r.status, 0, r.out);
    assert.match(r.out, /alone: none/, r.out);
  });
});

test("an alone file that is the only requested file runs in focused mode; one not requested is not run", () => {
  withRepo({ files: { ...OK, "tests/t/solo.test.js": PASSING }, alone: [item("tests/t/solo.test.js")] }, (dir) => {
    const a = run(dir, ["--files", "tests/t/solo.test.js"]);
    assert.strictEqual(a.status, 0, a.out);
    assert.match(a.out, /alone: tests\/t\/solo\.test\.js \(pass\)/, a.out);
    const b = run(dir, ["--files", "tests/ok/pass.test.js"]);
    assert.strictEqual(b.status, 0, b.out);
    assert.match(b.out, /alone: none/, b.out);
  });
});

function failsClosed(name, spec, expected) {
  test(`fails closed: ${name}`, () => {
    withRepo(spec, (dir) => {
      const r = run(dir);
      assert.strictEqual(r.status, 1, r.out);
      assert.match(r.out, /run-tests: FAIL — /, r.out);
      assert.match(r.out, expected, r.out);
    });
  });
}
failsClosed("a list naming a missing file", { files: OK, alone: [item("tests/t/gone.test.js")] }, /does not exist on disk/);
failsClosed("a file in both the list and the quarantine register", { files: { ...OK, "tests/t/both.test.js": FAILING }, alone: [item("tests/t/both.test.js")], quarantined: ["tests/t/both.test.js"] }, /also in the quarantine register/);
failsClosed("malformed JSON", { files: OK, alone: "{ not json" }, /not valid JSON/);
failsClosed("a duplicate entry", { files: OK, alone: [item("tests/ok/pass.test.js"), item("tests/ok/pass.test.js")] }, /listed more than once/);
failsClosed("an entry without a reason", { files: OK, alone: [item("tests/ok/pass.test.js", { reason: "" })] }, /missing a non-empty "reason"/);
failsClosed("an entry without a roadmap id", { files: OK, alone: [{ file: "tests/ok/pass.test.js", reason: "r" }] }, /missing a non-empty "roadmap"/);
failsClosed("a roadmap id that is not in ROADMAP.md", { files: OK, alone: [item("tests/ok/pass.test.js", { roadmap: "RM-NOPE-9" })] }, /not in ROADMAP\.md/);

const INSTALL_RECORD = JSON.stringify({
  $schema: "mc/framework-installed/v2",
  source: "https://example.com/mc.git",
  assets: ["scripts/fw/a.test.js", "scripts/fw/x.js"].map((dest) => ({ dest, owner: "framework", installedHash: "0".repeat(64) })),
}, null, 2);
const INSTALLED = {
  ".claude/framework-installed.json": INSTALL_RECORD,
  "scripts/fw/a.test.js": FAILING,
  "scripts/fw/x.js": "module.exports = 1;\n",
  "test/login.test.js": PASSING,
};
function runInstalled(dir) {
  return run(dir, ["--base", git(dir, ["rev-parse", "HEAD"])]);
}

test("installed project: a listed file that is not a discoverable test fails the run and is named", () => {
  withRepo({ files: { ...INSTALLED, ".gitignore": "tests/t/ignored.test.js\n", "tests/t/ignored.test.js": PASSING }, alone: [item("tests/t/ignored.test.js")] }, (dir) => {
    const r = runInstalled(dir);
    assert.strictEqual(r.status, 1, r.out);
    assert.match(r.out, /run-tests: FAIL — run-alone file\(s\) exist but are not discovered test files: tests\/t\/ignored\.test\.js/, r.out);
  });
});

test("installed project: a listed file the scope leaves out is named in the log and nothing else changes", () => {
  withRepo({ files: INSTALLED, alone: [item("scripts/fw/a.test.js")] }, (dir) => {
    const r = runInstalled(dir);
    assert.strictEqual(r.status, 0, r.out);
    assert.match(r.out, /run-alone file left out with the unchanged framework self-tests \(installed project\): scripts\/fw\/a\.test\.js/, r.out);
    assert.match(r.out, /left out 1 unchanged framework self-tests \(installed project\)/, r.out);
    assert.match(r.out, /alone: none/, r.out);
    assert.doesNotMatch(r.out, /planted failure/, r.out);
  });
});

test("installed project: a listed file that runs, runs alone once and is not counted as left out", () => {
  const marker = 'require("fs").appendFileSync(require("path").join(__dirname, "runs.log"), "x");\n';
  withRepo({ files: { ...INSTALLED, "tests/t/once.test.js": marker + PASSING }, alone: [item("tests/t/once.test.js")] }, (dir) => {
    const r = runInstalled(dir);
    assert.strictEqual(r.status, 0, r.out);
    assert.match(r.out, /alone: tests\/t\/once\.test\.js \(pass\)/, r.out);
    assert.strictEqual(fs.readFileSync(path.join(dir, "tests", "t", "runs.log"), "utf8"), "x");
    assert.match(r.out, /left out 1 unchanged framework self-tests \(installed project\)/, r.out);
    assert.doesNotMatch(r.out, /run-alone file left out/, r.out);
  });
});
