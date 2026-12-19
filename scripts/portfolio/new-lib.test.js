#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const {
  _installMC,
  _existingDirRefusal,
  _resolveInstallerRoot,
  _isValidInstallSource,
} = require("./new-lib");

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (e) {
    failures.push(`${name}: ${e.message}`);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mc-newlib-test-"));
function freshDir() {
  return fs.mkdtempSync(path.join(tmp, "d-"));
}
function makeSource(dir, { manifest = true, installer = true } = {}) {
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  if (manifest) fs.writeFileSync(path.join(dir, ".claude", "framework-manifest.json"), "{}");
  fs.writeFileSync(path.join(dir, ".claude", "paths.json"), "{}");
  fs.writeFileSync(path.join(dir, "version.json"), '{"version":"0.0.0"}');
  if (installer) {
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(dir, "scripts", "mc-setup.js"), "// setup");
  }
  return dir;
}

try {
  test("valid source = full contract + installer", () => {
    const d = makeSource(freshDir());
    assert.ok(_isValidInstallSource(d), "complete source is valid");
  });

  test("consumer without framework-manifest.json is NOT a valid source", () => {
    const d = makeSource(freshDir(), { manifest: false });
    assert.ok(!_isValidInstallSource(d), "missing manifest => invalid (the missing-manifest case)");
  });

  test("contract files present but no installer is NOT a valid source", () => {
    const d = makeSource(freshDir(), { installer: false });
    assert.ok(!_isValidInstallSource(d), "no Node installer => invalid");
  });

  test("an installed product (identity files + install.ps1, no scripts/mc-setup.js) is NOT a source", () => {
    const d = makeSource(freshDir(), { installer: false });
    fs.writeFileSync(path.join(d, "install.ps1"), "# wrapper that ships into products");
    assert.ok(!_isValidInstallSource(d), "install.ps1 alone no longer makes a source");
  });

  test("scripts/mc-setup.js counts as an installer", () => {
    const d = makeSource(freshDir(), { installer: false });
    fs.mkdirSync(path.join(d, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(d, "scripts", "mc-setup.js"), "// setup");
    assert.ok(_isValidInstallSource(d), "mc-setup.js satisfies the installer requirement");
  });

  test("legacy probe: an older source tree with only scripts/warp-setup.js still counts as an installer", () => {
    const d = makeSource(freshDir(), { installer: false });
    fs.mkdirSync(path.join(d, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(d, "scripts", "warp-setup.js"), "// setup");
    assert.ok(_isValidInstallSource(d), "an older tree with only the legacy installer name is a valid source");
  });

  test("running root wins when it is itself a valid source (canonical case)", () => {
    const d = makeSource(freshDir());
    assert.strictEqual(_resolveInstallerRoot(d), d, "valid startRoot resolves to itself");
  });

  test("consumer falls back to sibling ../MC engine", () => {
    const parent = freshDir();
    const consumer = path.join(parent, "consumer");
    fs.mkdirSync(consumer, { recursive: true });
    makeSource(consumer, { manifest: false });
    const engine = path.join(parent, "MC");
    fs.mkdirSync(engine, { recursive: true });
    makeSource(engine);
    assert.strictEqual(
      _resolveInstallerRoot(consumer),
      path.resolve(consumer, "..", "MC"),
      "consumer resolves to its sibling canonical engine",
    );
  });

  test("lowercase sibling ../mc is also accepted", () => {
    const parent = freshDir();
    const consumer = path.join(parent, "consumer");
    fs.mkdirSync(consumer, { recursive: true });
    makeSource(consumer, { manifest: false });
    const engine = path.join(parent, "mc");
    fs.mkdirSync(engine, { recursive: true });
    makeSource(engine);
    assert.ok(_resolveInstallerRoot(consumer), "lowercase sibling resolves to a valid engine");
  });

  test("no valid source anywhere => null", () => {
    const parent = freshDir();
    const consumer = path.join(parent, "consumer");
    fs.mkdirSync(consumer, { recursive: true });
    makeSource(consumer, { manifest: false });
    assert.strictEqual(_resolveInstallerRoot(consumer), null, "no engine => null");
  });

  test("fails LOUD (no silent no-op) when no valid engine source resolves", () => {
    const repo = freshDir();
    const r = _installMC(repo, { resolveRoot: () => null });
    assert.ok(!r.ok, "not ok when source unresolved");
    assert.ok(/No valid MC engine source/.test(r.error), "explains the missing source");
    assert.ok(/framework-manifest\.json/.test(r.error), "names the missing manifest");
    assert.ok(/sibling/i.test(r.error), "points at the sibling-clone remedy");
  });

  test("happy path: invokes installer from the RESOLVED root, asserts engine tree", () => {
    const engine = makeSource(freshDir());
    const repo = freshDir();
    fs.mkdirSync(path.join(repo, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".claude", "framework-installed.json"), "{}");
    const calls = [];
    const fakeSpawn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { status: 0, stdout: "", stderr: "" };
    };
    const r = _installMC(repo, { spawn: fakeSpawn, resolveRoot: () => engine });
    assert.ok(r.ok, `ok install: ${r.error || ""}`);
    assert.strictEqual(calls.length, 1, "installer invoked once");
    assert.strictEqual(calls[0].opts.cwd, engine, "installer runs from the resolved engine root");
    assert.strictEqual(calls[0].cmd, process.execPath, "runs under the current Node, never powershell");
    assert.strictEqual(calls[0].args[0], path.resolve(engine, "scripts", "mc-setup.js"), "invokes the resolved root's installer");
    assert.deepStrictEqual(calls[0].args.slice(1), ["--yes", "--skip-backup", "--", repo], "only flags the installer knows, target after --");
  });

  function nodeInstallerRun(installerRel) {
    const engine = makeSource(freshDir(), { installer: false });
    fs.mkdirSync(path.join(engine, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(engine, ...installerRel.split("/")), "// setup");
    const repo = freshDir();
    fs.mkdirSync(path.join(repo, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".claude", "framework-installed.json"), "{}");
    const calls = [];
    const fakeSpawn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { status: 0, stdout: "", stderr: "" };
    };
    const r = _installMC(repo, { spawn: fakeSpawn, resolveRoot: () => engine });
    return { r, calls, engine };
  }

  test("runs the source's scripts/mc-setup.js with the current Node", () => {
    const { r, calls, engine } = nodeInstallerRun("scripts/mc-setup.js");
    assert.ok(r.ok, `ok install: ${r.error || ""}`);
    assert.strictEqual(calls.length, 1, "installer invoked once");
    assert.strictEqual(calls[0].cmd, process.execPath, "Node installer runs under the current Node");
    assert.strictEqual(calls[0].args[0], path.resolve(engine, "scripts", "mc-setup.js"), "invokes scripts/mc-setup.js");
  });

  test("legacy probe: an older source tree with only scripts/warp-setup.js is still installed from", () => {
    const { r, calls, engine } = nodeInstallerRun("scripts/warp-setup.js");
    assert.ok(r.ok, `ok install: ${r.error || ""}`);
    assert.strictEqual(calls.length, 1, "installer invoked once");
    assert.strictEqual(calls[0].args[0], path.resolve(engine, "scripts", "warp-setup.js"), "invokes the legacy-named installer");
  });

  test("surfaces the real installer error (no punt) on non-zero exit", () => {
    const engine = makeSource(freshDir());
    const repo = freshDir();
    const fakeSpawn = () => ({ status: 1, stdout: "", stderr: "Source repo missing required file" });
    const r = _installMC(repo, { spawn: fakeSpawn, resolveRoot: () => engine });
    assert.ok(!r.ok, "not ok on installer failure");
    assert.ok(/Source repo missing required file/.test(r.error), "passes through the real stderr");
  });

  test("completeness gate: success-but-no-engine is refused (silent-no-op guard)", () => {
    const engine = makeSource(freshDir());
    const repo = freshDir();
    const fakeSpawn = () => ({ status: 0, stdout: "", stderr: "" });
    const r = _installMC(repo, { spawn: fakeSpawn, resolveRoot: () => engine });
    assert.ok(!r.ok, "not ok when no engine tree produced");
    assert.ok(/produced no engine/.test(r.error), "explains the empty-install refusal");
  });

  test("absent target folder: scaffold may proceed", () => {
    assert.strictEqual(_existingDirRefusal(path.join(freshDir(), "nope")), null);
  });
  test("EMPTY existing target folder: scaffold may proceed", () => {
    assert.strictEqual(_existingDirRefusal(freshDir()), null);
  });
  test("existing folder with the user's files: refused, nothing overwritten", () => {
    const d = freshDir();
    fs.writeFileSync(path.join(d, "notes.txt"), "mine");
    const r = _existingDirRefusal(d);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 4);
    assert.ok(/already exists/.test(r.error), "says the folder exists");
  });
  test("leftovers of a failed scaffold: refused with the partial-scaffold message", () => {
    const d = freshDir();
    fs.writeFileSync(path.join(d, "README.md"), "# x");
    const r = _existingDirRefusal(d);
    assert.strictEqual(r.code, 4);
    assert.ok(/partial-scaffold/.test(r.error), "names the partial scaffold");
  });

  const older = require("../mc/lib/older-install.fixture");
  const cHash = require("../mc/lib/content-hash");
  const { spawnSync } = require("child_process");
  const ROOT = path.resolve(__dirname, "..", "..");
  const TEMPLATE_REL = "_mc/templates/portfolio";
  const SHIPPED = [".claude/paths.json.tmpl", ".gitignore.tmpl", "README.md.tmpl"];
  const tree = path.join(freshDir(), "tree");
  fs.cpSync(path.join(ROOT, "scripts"), path.join(tree, "scripts"), { recursive: true });
  const templates = path.join(tree, ...TEMPLATE_REL.split("/"));
  const recordFile = path.join(tree, ".claude", "framework-installed.json");
  function resetTree({ record = true } = {}) {
    fs.rmSync(path.join(tree, "_mc"), { recursive: true, force: true });
    fs.rmSync(path.join(tree, ".claude"), { recursive: true, force: true });
    fs.cpSync(path.join(ROOT, ...TEMPLATE_REL.split("/")), templates, { recursive: true });
    const assets = SHIPPED.map((rel) => {
      const dest = `${TEMPLATE_REL}/${rel}`;
      return { dest, installedHash: cHash.contentHash(path.join(tree, ...dest.split("/")), { text: cHash.isTextAsset(dest) }) };
    });
    fs.mkdirSync(path.join(tree, ".claude"), { recursive: true });
    if (record) fs.writeFileSync(recordFile, JSON.stringify({ installId: "new-product-test-install", assets }));
  }
  function createIn(projectRoot, slug) {
    const base = freshDir();
    const parent = path.join(base, "products");
    fs.mkdirSync(parent);
    const env = {
      ...older.noToolsEnv(base),
      MC_PORTFOLIO_REGISTRY: path.join(base, "portfolio.json"),
      GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid",
    };
    const script =
      `const r = require(${JSON.stringify(path.join(projectRoot, "scripts", "portfolio", "new-lib.js"))})` +
      `.createProductRepo({ slug: ${JSON.stringify(slug)}, parentDir: ${JSON.stringify(parent)}, wantNoScaffold: true, log() {}, errorLog() {} });` +
      `process.stdout.write("RESULT " + JSON.stringify(r));`;
    const run = spawnSync(process.execPath, ["-e", script], { cwd: base, env, encoding: "utf8", timeout: 120000, windowsHide: true });
    const at = run.stdout.indexOf("RESULT ");
    const repo = path.join(parent, slug);
    const git = (...a) => spawnSync("git", ["-C", repo, ...a], { env, encoding: "utf8", windowsHide: true });
    return { result: at === -1 ? null : JSON.parse(run.stdout.slice(at + 7)), stderr: run.stderr, repo, git };
  }
  function assertStoppedBeforeCreating(c, says) {
    const commits = fs.existsSync(c.repo) ? c.git("rev-list", "--all", "--count").stdout.trim() : "0";
    assert.strictEqual(commits, "0", "a commit was made");
    assert.ok(!fs.existsSync(c.repo), "a repo folder was left");
    assert.ok(c.result && c.result.ok === false, `no refusal result: ${JSON.stringify(c.result)} ${c.stderr.slice(-400)}`);
    assert.match(c.result.error, says);
    assert.ok(!c.result.error.includes("\n"), "the stop is not one line");
  }

  test("templates (a): a planted file the record does not list stops the command before anything is made", () => {
    resetTree();
    fs.writeFileSync(path.join(templates, "planted.js"), "planted\n");
    assertStoppedBeforeCreating(createIn(tree, "demo"), /planted\.js/);
  });
  test("templates (b): a listed file whose bytes differ stops the command", () => {
    resetTree();
    fs.appendFileSync(path.join(templates, "README.md.tmpl"), "changed\n");
    assertStoppedBeforeCreating(createIn(tree, "demo"), /README\.md\.tmpl/);
  });
  test("templates (c): a missing install record stops the command", () => {
    resetTree({ record: false });
    assertStoppedBeforeCreating(createIn(tree, "demo"), /install record/);
  });
  if (process.platform === "win32") {
    test("templates (d1): a junction among the source entries is refused", () => {
      resetTree();
      const elsewhere = freshDir();
      fs.writeFileSync(path.join(elsewhere, "extra.md"), "not shipped\n");
      fs.symlinkSync(elsewhere, path.join(templates, "extra"), "junction");
      assertStoppedBeforeCreating(createIn(tree, "demo"), /link/);
    });
    test("templates (d2): a listed file under a linked folder is refused, not followed", () => {
      resetTree();
      const elsewhere = path.join(freshDir(), "claude");
      fs.renameSync(path.join(templates, ".claude"), elsewhere);
      fs.symlinkSync(elsewhere, path.join(templates, ".claude"), "junction");
      assertStoppedBeforeCreating(createIn(tree, "demo"), /link/);
    });
  } else {
    console.log("new-lib.test.js: the junction cases are skipped (they need Windows junctions)");
  }
  test("templates (e): the three shipped template files still make the product", () => {
    resetTree();
    const c = createIn(tree, "demo");
    assert.match(String(c.result && c.result.error), /No valid MC engine source/, c.stderr.slice(-600));
    assert.deepStrictEqual(c.git("ls-tree", "-r", "--name-only", "HEAD").stdout.split("\n").filter(Boolean).sort(), [".claude/paths.json", ".gitignore", "README.md"]);
    const readme = fs.readFileSync(path.join(c.repo, "README.md"), "utf8");
    assert.ok(readme.includes("demo") && !readme.includes("{{SLUG}}"), readme.slice(0, 200));
  });
  if (older.SKIP) console.log(`new-lib.test.js: the updated-project case is skipped: ${older.SKIP}`);
  else {
    test("templates (f): in a project installed by an older version and then updated, a planted template stops the command", () => {
      const fx = older.olderInstall();
      try {
        fs.writeFileSync(path.join(fx.proj, ...TEMPLATE_REL.split("/"), "planted.js"), "planted\n");
        const u = older.updateFromThisTree(fx);
        assert.strictEqual(u.ok, true, u.error || u.thrown);
        assertStoppedBeforeCreating(createIn(fx.proj, "demo"), /planted\.js/);
      } finally {
        fs.rmSync(fx.base, { recursive: true, force: true });
      }
    });
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
}

if (failures.length) {
  console.error(`new-lib.test.js: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`new-lib.test.js: all ${passed} passed`);
