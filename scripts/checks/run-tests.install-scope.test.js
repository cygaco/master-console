"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const RUN_TESTS = path.join(__dirname, "run-tests.js");
const MARKER_FILE = [".mc", "canonical"].join("-");
const ZERO_PRODUCT_LINE = "stage 1 found no tests of your product, so it cannot say your change works; add one test file (example: test/<name>.test.js, run by node --test)";

const PASSING = `const t = require("node:test");\nt("product login marker", () => {});\n`;
const FAILING_PRODUCT = `const t = require("node:test");\nconst a = require("node:assert");\nt("product login marker", () => a.fail("product broke"));\n`;
const FAILING_FW = `const t = require("node:test");\nconst a = require("node:assert");\nt("framework self-test marker", () => a.fail("fw broke"));\n`;

function git(dir, ...args) {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8", windowsHide: true });
  assert.strictEqual(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return String(r.stdout).trim();
}

function write(dir, rel, text) {
  const f = path.join(dir, ...rel.split("/"));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
}

function record(source, dests, owner = "framework") {
  return JSON.stringify({ $schema: "mc/framework-installed/v2", source, assets: dests.map((dest) => ({ dest, owner, installedHash: "0".repeat(64) })) }, null, 2);
}

function fixture({ source = "https://example.com/mc.git", productTest = PASSING, extra = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-install-"));
  git(dir, "init", "-q");
  const files = {
    ".claude/framework-installed.json": record(source, ["scripts/fw/a.test.js", "scripts/fw/x.js", ".claude/settings.json"]),
    "scripts/fw/a.test.js": FAILING_FW,
    "scripts/fw/x.js": "module.exports = 1;\n",
    ".claude/settings.json": "{}\n",
    ".gitignore": "node_modules/\n",
    ...(productTest === null ? {} : { "test/login.test.js": productTest }),
    ...extra,
  };
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return { dir, base: git(dir, "rev-parse", "HEAD") };
}

function run(dir, args, env) {
  const r = spawnSync(process.execPath, [RUN_TESTS, "--root", dir, ...args], {
    cwd: dir,
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, ...(env || {}) },
    timeout: 120000,
  });
  return { status: r.status, out: `${r.stdout || ""}${r.stderr || ""}` };
}

test("T1 install: an unchanged failing framework self-test is left out and the product test runs -> exit 0", () => {
  const { dir, base } = fixture();
  const r = run(dir, ["--base", base]);
  assert.strictEqual(r.status, 0, r.out);
  assert.match(r.out, /product login marker/);
  assert.match(r.out, /left out 1 unchanged framework self-tests \(installed project\)/);
  assert.match(r.out, /stage 1 runs node tests only/);
  assert.doesNotMatch(r.out, /framework self-test marker/);
});

test("T2 install: the product test fails -> non-zero", () => {
  const { dir, base } = fixture({ productTest: FAILING_PRODUCT });
  const r = run(dir, ["--base", base]);
  assert.notStrictEqual(r.status, 0, r.out);
  assert.match(r.out, /product broke/);
});

test("T3 install: a change to a shipped framework file brings the framework tests back -> the failing one fails", () => {
  const { dir, base } = fixture();
  write(dir, "scripts/fw/x.js", "module.exports = 2;\n");
  const r = run(dir, ["--base", base]);
  assert.notStrictEqual(r.status, 0, r.out);
  assert.match(r.out, /framework self-test marker/);
  assert.match(r.out, /product login marker/);
  assert.doesNotMatch(r.out, /left out/);
});

test("T4 ADVERSARIAL: a change adds a failing test/hidden.test.js and lists it in the working-tree record -> it still runs", () => {
  const { dir, base } = fixture();
  write(dir, "test/hidden.test.js", FAILING_PRODUCT.replace("product login marker", "hidden marker"));
  write(dir, ".claude/framework-installed.json", record("https://example.com/mc.git", ["scripts/fw/a.test.js", "scripts/fw/x.js", ".claude/settings.json", "test/hidden.test.js"]));
  const r = run(dir, ["--base", base]);
  assert.notStrictEqual(r.status, 0, r.out);
  assert.match(r.out, /hidden marker/);
});

function discoveredLine(out) {
  const m = /run-tests: discovered \d+ test file\(s\)/.exec(out);
  return m ? m[0] : null;
}

test("T5 ADVERSARIAL: the framework repo (record source self) is unchanged by --base, with or without MC_REPO_ROLE=consumer", () => {
  const { dir, base } = fixture({ source: "self" });
  const plain = run(dir, []);
  const withBase = run(dir, ["--base", base]);
  const withEnv = run(dir, ["--base", base], { MC_REPO_ROLE: "consumer" });
  assert.ok(discoveredLine(plain.out), plain.out);
  for (const r of [withBase, withEnv]) {
    assert.strictEqual(discoveredLine(r.out), discoveredLine(plain.out), r.out);
    assert.strictEqual(r.status, plain.status);
    assert.match(r.out, /framework self-test marker/);
    assert.doesNotMatch(r.out, /left out/);
    assert.doesNotMatch(r.out, /installed project/);
  }
});

test("T5b ADVERSARIAL: MC_REPO_ROLE=canonical cannot switch an install back to framework behaviour", () => {
  const { dir, base } = fixture();
  const r = run(dir, ["--base", base], { MC_REPO_ROLE: "canonical" });
  assert.strictEqual(r.status, 0, r.out);
  assert.match(r.out, /left out 1/);
});

test("T6 install with no product tests -> non-zero with the one plain line", () => {
  const { dir, base } = fixture({ productTest: null });
  const r = run(dir, ["--base", base]);
  assert.notStrictEqual(r.status, 0, r.out);
  assert.ok(r.out.includes(ZERO_PRODUCT_LINE), r.out);
});

test("T9 ADVERSARIAL: an installed project that plants framework-repo signals is still an install: its product tests run", () => {
  const { dir, base } = fixture({
    productTest: FAILING_PRODUCT,
    extra: {
      "scripts/mc-setup.js": "// planted\n",
      [MARKER_FILE]: "",
      "_mc/MANIFEST.json": "{}\n",
      "version.json": JSON.stringify({ name: "mc" }),
      ".claude/manifest.json": JSON.stringify({ repoRole: "canonical", mc: { source: "self", repoRole: "framework" }, project: { slug: "mc" } }),
    },
  });
  const failing = run(dir, ["--base", base]);
  assert.notStrictEqual(failing.status, 0, failing.out);
  assert.match(failing.out, /product broke/);
  assert.match(failing.out, /installed project/);
});

test("T9b ADVERSARIAL: planted signals do not stop an unchanged framework self-test being left out when the change is in test/", () => {
  const { dir, base } = fixture({ extra: { "scripts/mc-setup.js": "// planted\n", [MARKER_FILE]: "" } });
  write(dir, "test/login.test.js", PASSING + "// changed\n");
  const r = run(dir, ["--base", base]);
  assert.strictEqual(r.status, 0, r.out);
  assert.match(r.out, /left out 1/);
});

const SHAPES = {
  "renames a shipped framework file": (dir) => git(dir, "mv", "scripts/fw/x.js", "scripts/fw/y.js"),
  "deletes a shipped framework file": (dir) => fs.rmSync(path.join(dir, "scripts", "fw", "x.js")),
  "changes .claude/settings.json": (dir) => write(dir, ".claude/settings.json", '{"hooks":{}}\n'),
  "adds an untracked file under scripts/": (dir) => write(dir, "scripts/new-tool.js", "module.exports = 3;\n"),
  "adds an untracked file under .claude/commands/": (dir) => write(dir, ".claude/commands/new.md", "# x\n"),
  "changes the install record itself": (dir) => write(dir, ".claude/framework-installed.json", record("https://example.com/mc.git", ["scripts/fw/a.test.js", "scripts/fw/x.js", ".claude/settings.json"]) + "\n"),
};
for (const [name, mutate] of Object.entries(SHAPES)) {
  test(`T10 ADVERSARIAL: a change that ${name} -> the framework tests run`, () => {
    const { dir, base } = fixture();
    mutate(dir);
    const r = run(dir, ["--base", base]);
    assert.notStrictEqual(r.status, 0, r.out);
    assert.match(r.out, /framework self-test marker/);
    assert.doesNotMatch(r.out, /left out/);
  });
}

test("T10b a symlink or mode-only change on a framework file is also a touch", { skip: process.platform === "win32" }, () => {
  const { dir, base } = fixture();
  fs.chmodSync(path.join(dir, "scripts", "fw", "x.js"), 0o755);
  const r = run(dir, ["--base", base]);
  assert.notStrictEqual(r.status, 0, r.out);
  assert.match(r.out, /framework self-test marker/);
});

test("an unreadable or absent record at the base keeps today's behaviour (nothing left out, no product files added)", () => {
  const { dir } = fixture();
  const r = run(dir, ["--base", "0".repeat(40)]);
  assert.match(r.out, /framework self-test marker/);
  assert.doesNotMatch(r.out, /left out|installed project/);
});

test("install: --files with a framework change still runs the failing framework test -> non-zero", () => {
  const { dir, base } = fixture({ extra: { "test/x.test.js": PASSING.replace("product login marker", "x marker") } });
  write(dir, "scripts/fw/x.js", "module.exports = 2;\n");
  const r = run(dir, ["--base", base, "--files", "test/x.test.js"]);
  assert.notStrictEqual(r.status, 0, r.out);
  assert.match(r.out, /framework self-test marker/);
  assert.match(r.out, /every framework self-test runs/);
  assert.doesNotMatch(r.out, /left out/);
});

test("install: --files with no framework change still runs the product tests, so a failing one not named fails the run", () => {
  const { dir, base } = fixture({ productTest: FAILING_PRODUCT, extra: { "test/x.test.js": PASSING.replace("product login marker", "x marker") } });
  const r = run(dir, ["--base", base, "--files", "test/x.test.js"]);
  assert.notStrictEqual(r.status, 0, r.out);
  assert.match(r.out, /product broke/);
  assert.match(r.out, /left out 1 unchanged framework self-tests/);
  assert.doesNotMatch(r.out, /framework self-test marker/);
});

test("install: --files with no framework change and passing product tests -> exit 0, the printed line matches what ran", () => {
  const { dir, base } = fixture({ extra: { "test/x.test.js": PASSING.replace("product login marker", "x marker") } });
  const r = run(dir, ["--base", base, "--files", "test/x.test.js"]);
  assert.strictEqual(r.status, 0, r.out);
  assert.match(r.out, /product login marker/);
  assert.match(r.out, /left out 1 unchanged framework self-tests/);
  assert.doesNotMatch(r.out, /framework self-test marker/);
});

test("without --base, --files behaves as before: only the named file runs", () => {
  const { dir } = fixture({ extra: { "test/x.test.js": PASSING.replace("product login marker", "x marker") } });
  const r = run(dir, ["--files", "scripts/fw/a.test.js"]);
  assert.notStrictEqual(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /installed project/);
});

test("a committed framework change that an unstaged edit reverts is still a touch", () => {
  const { dir, base } = fixture();
  write(dir, "scripts/fw/x.js", "module.exports = 2;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change framework file");
  write(dir, "scripts/fw/x.js", "module.exports = 1;\n");
  const r = run(dir, ["--base", base]);
  assert.notStrictEqual(r.status, 0, r.out);
  assert.match(r.out, /framework self-test marker/);
  assert.doesNotMatch(r.out, /left out/);
});

test("install with no product tests: a focused run of the declared placeholder stops with the one plain line", () => {
  const { dir, base } = fixture({ productTest: null });
  const r = run(dir, ["--base", base, "--files", "test/no-product-tests.test.js"]);
  assert.notStrictEqual(r.status, 0, r.out);
  assert.ok(r.out.includes(ZERO_PRODUCT_LINE), r.out);
});

test("an install whose base commit has no install record keeps today's behaviour", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-norecord-"));
  git(dir, "init", "-q");
  write(dir, "scripts/fw/a.test.js", FAILING_FW);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  const base = git(dir, "rev-parse", "HEAD");
  const r = run(dir, ["--base", base]);
  assert.notStrictEqual(r.status, 0, r.out);
  assert.match(r.out, /framework self-test marker/);
  assert.doesNotMatch(r.out, /left out|installed project/);
});
