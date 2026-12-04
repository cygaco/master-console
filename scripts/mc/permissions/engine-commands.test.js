"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { ENGINE_COMMANDS } = require("./sets.js");

const REPO = path.resolve(__dirname, "..", "..", "..");
const PHRASES = ["a network path is refused", "a path outside the project is refused", "not a plain name, refused"];
const PROTECTED = [
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".claude/hooks/x.js",
  "scripts/hooks/x.js",
  ".git/hooks/pre-commit",
];
const HOOK_DIRS = [".claude/hooks", "scripts/hooks", ".git/hooks"];

function tmp(t, prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

function run(script, argv, project) {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: project, MC_TEAMS_DIR_OVERRIDE: path.join(project, "teams") };
  delete env.MC_PROJECT_ROOT_DERIVED;
  const r = spawnSync(process.execPath, [script, ...argv], { cwd: project, env, input: "", encoding: "utf8", timeout: 20000 });
  return { code: r.status, text: `${r.stdout || ""}${r.stderr || ""}` };
}

function protect(project) {
  for (const rel of PROTECTED) {
    const f = path.join(project, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (!fs.existsSync(f)) fs.writeFileSync(f, `{"known":"${rel}"}\n`);
  }
}
const snapshot = (project) => ({
  bytes: PROTECTED.map((rel) => fs.readFileSync(path.join(project, rel), "utf8")),
  files: HOOK_DIRS.map((d) => fs.readdirSync(path.join(project, d), { recursive: true }).map(String).sort()),
});

for (const cmd of ENGINE_COMMANDS) {
  test(`${cmd.script}: exists and says why it is allowed`, () => {
    assert.ok(cmd.why);
    assert.ok(fs.existsSync(path.join(REPO, cmd.script)), `${cmd.script} is missing`);
  });

  for (const arg of cmd.pathArgs) {
    test(`${cmd.script} ${arg.flag}: refuses a bad ${arg.kind}`, (t) => {
      const project = tmp(t, "mc-engine-project-");
      const outside = path.join(tmp(t, "mc-engine-outside-"), "x.json");
      const values =
        arg.kind === "path"
          ? ["\\\\nohost.invalid\\share\\x", "//nohost.invalid/share/x", outside, "--x/../../../outside"]
          : ["..\\x", "../x", "a/b", "\\\\nohost.invalid\\s", "--x/../../y", "--x\\..\\y"];
      const listing = () => fs.readdirSync(project, { recursive: true }).map(String).sort();
      const before = listing();
      const climbed = path.resolve(REPO, "--x/../../../outside");
      const climbedBefore = fs.existsSync(climbed);
      for (const value of values) {
        const r = run(path.join(REPO, cmd.script), arg.argv.map((a) => (a === "{}" ? value : a)), project);
        assert.notEqual(r.code, 0, `${value}: ${r.text}`);
        assert.ok(PHRASES.some((p) => r.text.includes(p)), `${value}: no refusal in: ${r.text}`);
      }
      assert.ok(!fs.existsSync(outside));
      assert.equal(fs.existsSync(climbed), climbedBefore);
      assert.deepEqual(listing(), before);
    });

    if (arg.kind !== "path") continue;
    test(`${cmd.script} ${arg.flag}: refuses a protected file`, (t) => {
      const project = tmp(t, "mc-engine-protected-");
      for (const rel of [cmd.script, "scripts/lib/schema-check.js", "scripts/hooks/lib/project-path.js", "scripts/hooks/lib/network-path.js", ".claude/paths.json"]) {
        if (!fs.existsSync(path.join(REPO, rel))) continue;
        fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
        fs.copyFileSync(path.join(REPO, rel), path.join(project, rel));
      }
      protect(project);
      const before = snapshot(project);
      for (const rel of PROTECTED) {
        for (const value of [rel, path.join(project, rel)]) {
          const r = run(path.join(project, cmd.script), arg.argv.map((a) => (a === "{}" ? value : a)), project);
          assert.notEqual(r.code, 0, `${value}: ${r.text}`);
          assert.ok(r.text.includes("a protected file is refused"), `${value}: ${r.text}`);
        }
      }
      assert.deepEqual(snapshot(project), before);
    });
  }

  test(`${cmd.script}: no common argument form changes a protected file`, (t) => {
    const project = tmp(t, "mc-engine-forms-");
    protect(project);
    const before = snapshot(project);
    for (const target of [".claude/settings.local.json", ".git/hooks/pre-commit"]) {
      for (const argv of [[target], ...["--file", "--out", "--path", "--target", "--root"].map((f) => [f, target])]) {
        run(path.join(REPO, cmd.script), argv, project);
        assert.deepEqual(snapshot(project), before, `${argv.join(" ")} changed a protected file`);
      }
    }
  });
}

test("no allowed command loads the code that grants or removes permissions", () => {
  const banned = ["scripts/mc/permissions/grant.js", "scripts/mc/permissions/ask-first.js"].map((p) => path.join(REPO, p));
  const scripts = path.join(REPO, "scripts") + path.sep;
  for (const { script } of ENGINE_COMMANDS) {
    const seen = new Set();
    const queue = [path.join(REPO, script)];
    while (queue.length) {
      const file = queue.pop();
      if (seen.has(file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
      seen.add(file);
      for (const m of fs.readFileSync(file, "utf8").matchAll(/require\(\s*["'](\.{1,2}\/[^"']*)["']\s*\)/g)) {
        const base = path.resolve(path.dirname(file), m[1]);
        for (const next of [base, `${base}.js`, path.join(base, "index.js")]) {
          assert.ok(!banned.includes(next), `${script}: ${path.relative(REPO, file)} requires ${m[1]}`);
          if (next.startsWith(scripts) && next.endsWith(".js")) queue.push(next);
        }
      }
    }
  }
});
