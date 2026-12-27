"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const mcEnv = require("../hooks/lib/mc-env");

const SCRIPT = path.join(__dirname, "test-newcomer.js");

const privateTemps = [];
function runCheck(args, script = SCRIPT, extraEnv = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "newcomer-test-tmp-"));
  privateTemps.push(tmp);
  const env = { ...process.env, TMP: tmp, TEMP: tmp, TMPDIR: tmp, ...extraEnv };
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 240_000, env });
  r.tmp = tmp;
  return r;
}
function cleanGitEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX|CONFIG)/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}
function leftovers(dir) {
  return fs.readdirSync(dir).filter((n) => n.startsWith("mc-newcomer-"));
}
test.after(() => {
  for (const d of privateTemps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function fakeTree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "newcomer-fake-tree-"));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

test("a public tree with no installer fails with one plain result line", () => {
  const tree = fakeTree({ "README.md": "nothing here\n" });
  try {
    const r = runCheck(["--public-tree", tree]);
    assert.strictEqual(r.status, 1);
    const lines = r.stdout.split(/\r?\n/).filter(Boolean);
    assert.strictEqual(lines.length, 1);
    assert.match(lines[0], /^newcomer check FAILED/);
    assert.match(lines[0], /mc-setup/);
    assert.strictEqual(leftovers(r.tmp).length, 0, "the temp folder is removed at the end");
  } finally {
    fs.rmSync(tree, { recursive: true, force: true });
  }
});

test("an installer that exits non-zero is named in the failure", () => {
  const tree = fakeTree({ "scripts/mc-setup.js": "console.error('boom'); process.exit(7);\n" });
  try {
    const r = runCheck(["--public-tree", tree]);
    assert.strictEqual(r.status, 1);
    assert.match(r.stdout, /^newcomer check FAILED/);
    assert.match(r.stderr, /installer from the public tree failed \(exit 7\)/);
  } finally {
    fs.rmSync(tree, { recursive: true, force: true });
  }
});

test("the children run with the temp folder as their home, and --keep keeps it", () => {
  const tree = fakeTree({ "scripts/mc-setup.js": "process.exit(0);\n" });
  try {
    const r = runCheck(["--public-tree", tree, "--keep"]);
    assert.strictEqual(r.status, 1, "a tree with no driver still fails");
    assert.doesNotMatch(r.stderr, /did not see the temp folder as its home/);
    assert.ok(leftovers(r.tmp).length >= 1, "--keep leaves the folder");
  } finally {
    fs.rmSync(tree, { recursive: true, force: true });
  }
});

test("a public tree generator that refuses (exit 2) is a failure, not a skip", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "newcomer-fake-repo-"));
  try {
    fs.mkdirSync(path.join(repo, "scripts", "mc"), { recursive: true });
    fs.mkdirSync(path.join(repo, "scripts", "public-repo"), { recursive: true });
    fs.copyFileSync(SCRIPT, path.join(repo, "scripts", "mc", "test-newcomer.js"));
    fs.mkdirSync(path.join(repo, "scripts", "hooks", "lib"), { recursive: true });
    for (const f of ["mc-env.js", "split-brain-core.js", "tool-path.js"]) fs.copyFileSync(path.join(__dirname, "..", "hooks", "lib", f), path.join(repo, "scripts", "hooks", "lib", f));
    fs.writeFileSync(path.join(repo, "scripts", "public-repo", "generate.js"), "console.error('refused: content');process.exit(2);\n");
    const identity = path.join(repo, "identity.json");
    fs.writeFileSync(identity, "{}");
    const g = (...a) => spawnSync("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8", cwd: repo, env: cleanGitEnv(process.env) });
    g("init", "-q");
    g("add", "-A");
    g("commit", "-q", "--no-verify", "-m", "x");
    const r = runCheck([], path.join(repo, "scripts", "mc", "test-newcomer.js"), { MC_PUBLIC_IDENTITY: identity });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^newcomer check FAILED/);
    assert.doesNotMatch(r.stdout, /SKIPPED/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("git calls ignore a caller's repository variables", () => {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "newcomer-other-repo-"));
  const tree = fakeTree({ "scripts/mc-setup.js": "process.exit(0);\n" });
  try {
    const og = (...a) => spawnSync("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8", cwd: other, env: cleanGitEnv(process.env) });
    og("init", "-q");
    fs.writeFileSync(path.join(other, "keep.txt"), "x");
    og("add", "keep.txt");
    og("commit", "-q", "--no-verify", "-m", "base");
    const before = og("rev-list", "--count", "HEAD").stdout.trim();
    const r = runCheck(["--public-tree", tree], SCRIPT, { GIT_DIR: path.join(other, ".git"), GIT_WORK_TREE: other, GIT_INDEX_FILE: path.join(other, ".git", "index") });
    assert.strictEqual(r.status, 1);
    assert.strictEqual(og("rev-list", "--count", "HEAD").stdout.trim(), before, "no commit landed");
    assert.strictEqual(og("diff", "--cached", "--name-only").stdout.trim(), "", "nothing staged");
    assert.strictEqual(og("status", "--porcelain").stdout.trim(), "", "nothing changed");
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
    fs.rmSync(tree, { recursive: true, force: true });
  }
});

for (const name of ["gemini", "gemini.exe", "gemini.cmd", "gemini.ps1", "claude", "codex", "agy"]) {
  test(`a scoped PATH holding ${name} beside git is refused`, () => {
    const tree = fakeTree({ "README.md": "nothing here\n" });
    const stubs = fs.mkdtempSync(path.join(os.tmpdir(), "newcomer-stub-path-"));
    try {
      for (const f of [process.platform === "win32" ? "git.exe" : "git", name]) fs.writeFileSync(path.join(stubs, f), "");
      const noCallerPath = Object.fromEntries(Object.keys(process.env).filter((k) => /^path$/i.test(k)).map((k) => [k, undefined]));
      const r = runCheck(["--public-tree", tree], SCRIPT, { ...noCallerPath, PATH: stubs });
      assert.strictEqual(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stdout, /^newcomer check FAILED: the scoped PATH holds an AI tool/);
      assert.ok(r.stdout.includes(path.join(stubs, name)), r.stdout);
      assert.strictEqual(leftovers(r.tmp).length, 0, "the temp folder is removed at the end");
    } finally {
      fs.rmSync(tree, { recursive: true, force: true });
      fs.rmSync(stubs, { recursive: true, force: true });
    }
  });
}

test("the scoped PATH is exactly these folders, and no whole one holds an AI tool", (t) => {
  const { scopedPath } = require(SCRIPT);
  const win = process.platform === "win32";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "newcomer-scoped-path-"));
  try {
    const gitName = win ? "git.exe" : "git";
    const gitDir = String(process.env.PATH || process.env.Path || "").split(path.delimiter).filter(Boolean).find((d) => fs.existsSync(path.join(d, gitName)));
    if (!gitDir) return t.skip("git is not on PATH; the check itself skips there");

    const links = path.join(root, "bin", "node-bin");
    let whole;
    if (win) {
      let top = gitDir;
      while (!fs.existsSync(path.join(top, "usr", "bin")) && path.dirname(top) !== top) top = path.dirname(top);
      whole = [path.dirname(process.execPath), gitDir, path.join(top, "usr", "bin"), path.join(process.env.SystemRoot || "C:\\Windows", "System32")];
    } else {
      whole = [gitDir, "/usr/bin", "/bin"];
    }
    whole = [...new Set(whole)];

    const got = scopedPath(root);
    assert.deepStrictEqual(got, win ? whole : [links, ...whole]);

    if (win) {
      assert.ok(!fs.existsSync(path.join(root, "bin")), "no links are made on Windows: node's own folder is whole");
    } else {
      const names = fs.readdirSync(links);
      assert.ok(names.includes("node"));
      for (const n of names) {
        assert.ok(["node", "npm", "npx", "corepack"].includes(n), `${n} is in the folder of links`);
        assert.ok(fs.lstatSync(path.join(links, n)).isSymbolicLink(), `${n} is a link`);
      }
    }

    for (const dir of got) {
      const tools = fs.readdirSync(dir).filter((n) => /^(claude|codex|agy|gemini)(\.(exe|com|cmd|bat|ps1))?$/i.test(n));
      assert.deepStrictEqual(tools, [], `${dir} holds an AI tool`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the success line names the files it watched and claims nothing wider", () => {
  const src = fs.readFileSync(SCRIPT, "utf8");
  assert.match(src, /no watched user file changed/);
  assert.doesNotMatch(src, /nothing outside the temp folder changed/);
});

test("the release gate lets only the maintainer's own setup skip", () => {
  const gates = fs.readFileSync(path.join(__dirname, "release-gates.js"), "utf8");
  assert.match(gates, /SKIPPED: \(git was not found\|no public-tree identity file\)/);
});

test("the full walk passes on a generated public tree", { skip: !mcEnv.readEnv("NEWCOMER_TREE") }, () => {
  const r = runCheck(["--public-tree", mcEnv.readEnv("NEWCOMER_TREE")]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^newcomer check PASSED/);
  assert.match(r.stdout, /no watched user file changed \(/);
});
