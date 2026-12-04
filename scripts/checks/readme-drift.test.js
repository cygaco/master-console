"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const SCRIPT = path.join(__dirname, "readme-drift.js");
const FIX = path.join(__dirname, "fixtures", "readme-drift");
const { parseReadme, countHooks, evaluate, expectedFromTree } = require("./readme-drift");

const EXPECT = ["--expect-version", "1.2.0", "--expect-skills", "237", "--expect-hooks", "75"];

function run(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
}

test("known-answer: the PASS fixture exits 0 against matching expectations", () => {
  const r = run(["--readme", path.join(FIX, "pass.md"), ...EXPECT]);
  assert.strictEqual(r.code, 0, r.out);
});

test("RED proof: the FAIL fixture (stale 0.8.0 / 140 / 57) exits 1 and prints expected vs found", () => {
  const r = run(["--readme", path.join(FIX, "fail.md"), ...EXPECT]);
  assert.strictEqual(r.code, 1, r.out);
  assert.match(r.out, /version: expected "1\.2\.0", found "0\.8\.0"/);
  assert.match(r.out, /skills: expected 237, found 140/);
  assert.match(r.out, /hooks: expected 75, found 57/);
});

test("RED proof: a missing line is a failure, not a pass", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "readme-drift-"));
  const f = path.join(dir, "README.md");
  fs.writeFileSync(f, "# x\n\n**Version:** 1.2.0\n**Skills:** 237 slash commands\n");
  const r = run(["--readme", f, ...EXPECT]);
  assert.strictEqual(r.code, 1, r.out);
  assert.match(r.out, /hooks: expected 75, found MISSING line/);
});

test("line form is exact: near-misses (bold missing, extra words) do not count", () => {
  const found = parseReadme("Version: 1.2.0\n**Skills:** 237 slash commands total\n**Hooks:** 75 automated hooks\n");
  assert.strictEqual(found.version, null);
  assert.strictEqual(found.skills, null);
  assert.strictEqual(found.hooks, 75);
});

test("evaluate(): string/number comparison and problem kinds", () => {
  const r = evaluate({ version: "1.2.0", skills: 237, hooks: 74 }, { version: "1.2.0", skills: 237, hooks: 75 });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.problems, [{ field: "hooks", expected: 75, found: 74, kind: "drift" }]);
  assert.strictEqual(evaluate({ version: "1.2.0", skills: 237, hooks: 75 }, { version: "1.2.0", skills: 237, hooks: 75 }).ok, true);
});

test("countHooks() sums hooks[].length over every event and group", () => {
  const settings = { hooks: { PreToolUse: [{ hooks: [{}, {}] }, { hooks: [{}] }], Stop: [{ hooks: [{}] }] } };
  assert.strictEqual(countHooks(settings), 4);
  assert.strictEqual(countHooks({}), 0);
});

test("expected values derive from the live tree (version string, positive skill + hook counts)", () => {
  const e = expectedFromTree(ROOT);
  assert.match(e.version, /^\d+\.\d+\.\d+/);
  assert.ok(e.skills > 100, `skills=${e.skills}`);
  assert.ok(e.hooks > 10, `hooks=${e.hooks}`);
});

test("fail-closed: an unreadable README exits 2", () => {
  const r = run(["--readme", path.join(FIX, "does-not-exist.md"), ...EXPECT]);
  assert.strictEqual(r.code, 2, r.out);
});

const hookSettings = (n) => JSON.stringify({ hooks: { Stop: [{ hooks: Array.from({ length: n }, () => ({})) }] } });

function gitFixture(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "readme-drift-tree-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  for (const args of [["init", "-q"], ["add", "-f", "--", ...Object.keys(files)]]) {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.strictEqual(r.status, 0, r.stderr);
  }
  return dir;
}

const SHARED = {
  "package.json": JSON.stringify({ version: "1.2.0" }),
  ".claude/commands/a/one.md": "one\n",
  ".claude/commands/a/two.md": "two\n",
};

const privateFiles = (allow = [".claude/commands/a/one.md", ".claude/commands/a/two.md", ".claude/settings.json", "package.json"]) => ({
  ...SHARED,
  ".claude/commands/a/private.md": "private\n",
  ".claude/settings.json": hookSettings(5),
  "scripts/public-repo/allowlist.txt": "# header\n" + allow.join("\n") + "\n",
  "scripts/public-repo/policy.json": JSON.stringify({
    schema: "mc/public-repo-policy/v1",
    exclude: [],
    seeds: { ".claude/settings.json": ".claude/settings.json" },
  }),
  "scripts/public-repo/seeds/.claude/settings.json": hookSettings(2),
});
const publicFiles = () => ({ ...SHARED, ".claude/settings.json": hookSettings(2) });

function runTree(dir, skills, hooks) {
  fs.writeFileSync(
    path.join(dir, "README.md"),
    `**Version:** 1.2.0\n**Skills:** ${skills} slash commands\n**Hooks:** ${hooks} automated hooks\n`,
  );
  return run(["--root", dir]);
}

test("with a publish allowlist, a README stating the public copy's counts passes", (t) => {
  const r = runTree(gitFixture(t, privateFiles()), 2, 2);
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /public copy/);
});

test("with a publish allowlist, a README stating the full checkout's counts fails", (t) => {
  const r = runTree(gitFixture(t, privateFiles()), 3, 5);
  assert.strictEqual(r.code, 1, r.out);
  assert.match(r.out, /skills: expected 2, found 3/);
  assert.match(r.out, /hooks: expected 2, found 5/);
});

test("without a publish allowlist, the tracked tree is what gets counted", (t) => {
  const dir = gitFixture(t, publicFiles());
  fs.writeFileSync(path.join(dir, ".claude", "commands", "a", "untracked.md"), "x\n");
  const r = runTree(dir, 2, 2);
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /tracked tree/);
});

test("a README one skill off fails with and without a publish allowlist", (t) => {
  for (const files of [privateFiles(), publicFiles()]) {
    const dir = gitFixture(t, files);
    for (const wrong of [1, 3]) {
      const r = runTree(dir, wrong, 2);
      assert.strictEqual(r.code, 1, r.out);
      assert.match(r.out, new RegExp(`skills: expected 2, found ${wrong}`));
    }
  }
});

test("fail-closed: publish files without the allowlist exit 2 instead of counting the full tree", (t) => {
  const files = privateFiles();
  delete files["scripts/public-repo/allowlist.txt"];
  const r = runTree(gitFixture(t, files), 3, 5);
  assert.strictEqual(r.code, 2, r.out);
});

test("fail-closed: an allowlisted skill that is not tracked exits 2", (t) => {
  const dir = gitFixture(t, privateFiles([".claude/commands/a/one.md", ".claude/commands/a/gone.md", ".claude/settings.json"]));
  const r = runTree(dir, 2, 2);
  assert.strictEqual(r.code, 2, r.out);
  assert.match(r.out, /gone\.md/);
});

test("fail-closed: an allowlist that leaves out the settings file exits 2", (t) => {
  const dir = gitFixture(t, privateFiles([".claude/commands/a/one.md", ".claude/commands/a/two.md"]));
  const r = runTree(dir, 2, 2);
  assert.strictEqual(r.code, 2, r.out);
});
