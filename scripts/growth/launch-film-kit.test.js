"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const kit = require("./launch-film-kit.js");
const cHash = require("../mc/lib/content-hash");
const older = require("../mc/lib/older-install.fixture");
const SCRIPT = path.join(__dirname, "launch-film-kit.js");
const REPO = path.resolve(__dirname, "..", "..");

const ROOT = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "film-kit-"));
test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

let seq = 0;
function box() {
  const dir = path.join(ROOT, `case-${++seq}`);
  fs.mkdirSync(dir);
  return dir;
}

function put(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

function fixtureTemplates(base) {
  const t = path.join(base, "templates");
  put(path.join(t, "package.json.tmpl"), "{}\n");
  put(path.join(t, "gitignore.tmpl"), "node_modules/\nout/\n");
  put(path.join(t, "src", "index.ts.tmpl"), "export {};\n");
  put(path.join(t, "src", "notes.txt.tmpl.tmpl"), "one suffix only\n");
  return t;
}

function fixtureRecord(base) {
  const assets = listTree(path.join(base, "templates")).map((rel) => {
    const dest = `templates/${rel}`;
    return { dest, installedHash: cHash.contentHash(path.join(base, "templates", rel), { text: cHash.isTextAsset(dest) }) };
  });
  put(path.join(base, ".claude", "framework-installed.json"), JSON.stringify({ installId: "kit-test-install", assets }));
}

const WRITTEN = [".gitignore", "package.json", "src/index.ts", "src/notes.txt.tmpl"];

function listTree(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(dir, p).split(path.sep).join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

function link(target, at) {
  fs.symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir");
}

function setup() {
  const base = box();
  const templatesDir = fixtureTemplates(base);
  const repoRoot = path.join(base, "framework-repo");
  fs.mkdirSync(repoRoot);
  fixtureRecord(base);
  const go = (args) => kit.run(args, { templatesDir, repoRoot, recordRoot: base });
  return { base, templatesDir, repoRoot, go };
}

test("copies into an empty new folder, stripping one suffix and naming .gitignore", () => {
  const { base, go } = setup();
  const to = path.join(base, "deep", "video");
  const r = go(["--to", to]);
  assert.strictEqual(r.code, 0, r.message);
  assert.deepStrictEqual(listTree(to), WRITTEN);
  assert.deepStrictEqual([...r.files].sort(), WRITTEN);
  assert.strictEqual(fs.readFileSync(path.join(to, ".gitignore"), "utf8"), "node_modules/\nout/\n");
});

test("a dry run lists the files and writes nothing", () => {
  const { base, go } = setup();
  const to = path.join(base, "video");
  const r = go(["--to", to, "--dry-run"]);
  assert.strictEqual(r.code, 0, r.message);
  assert.deepStrictEqual([...r.files].sort(), WRITTEN);
  assert.strictEqual(fs.existsSync(to), false);
});

test("bad usage is refused", () => {
  const { base, go } = setup();
  for (const args of [[], ["--to"], ["--to", "--dry-run"], ["--to", base, "--force"], ["--to", base, "--to", base]]) {
    assert.strictEqual(go(args).code, 2, args.join(" "));
  }
});

test("a network path is refused before any file-system, resolve or git call", () => {
  const touched = [];
  const trap = new Proxy({}, { get: (_, name) => () => { touched.push(String(name)); throw new Error("touched"); } });
  const realResolve = path.resolve;
  for (const to of ["\\\\host\\share\\video", "//host/share/video", "\\\\?\\UNC\\host\\share", "/\\host\\share"]) {
    let r;
    path.resolve = (...a) => { touched.push("path.resolve"); return realResolve(...a); };
    try {
      r = kit.run(["--to", to], { fs: trap, git: () => { touched.push("git"); return null; } });
    } finally {
      path.resolve = realResolve;
    }
    assert.strictEqual(r.code, 2, to);
    assert.match(r.message, /network path is refused/);
  }
  assert.deepStrictEqual(touched, []);
});

test("a folder inside the repository is refused", () => {
  const { repoRoot, go } = setup();
  for (const to of [repoRoot, path.join(repoRoot, "video"), path.join(repoRoot, "a", "..", "b")]) {
    assert.strictEqual(go(["--to", to]).code, 3, to);
  }
  assert.deepStrictEqual(fs.readdirSync(repoRoot), []);
});

test("a folder that git places in the repository is refused", () => {
  const { base, templatesDir, repoRoot } = setup();
  const to = path.join(base, "elsewhere");
  const r = kit.run(["--to", to], { templatesDir, repoRoot, git: () => repoRoot });
  assert.strictEqual(r.code, 3, r.message);
  assert.strictEqual(fs.existsSync(to), false);
});

test("a folder inside another checkout of the framework is refused", () => {
  const { base, go } = setup();
  const other = path.join(base, "other-checkout");
  put(path.join(other, "scripts", "mc-setup.js"), "");
  assert.strictEqual(go(["--to", path.join(other, "video")]).code, 3);
  assert.strictEqual(fs.existsSync(path.join(other, "video")), false);
});

test("existing files are never overwritten: all are listed and nothing is written", () => {
  const { base, go } = setup();
  const to = path.join(base, "video");
  put(path.join(to, "package.json"), "mine\n");
  put(path.join(to, "src", "index.ts"), "mine too\n");
  put(path.join(to, "package-lock.json"), "{}\n");
  const r = go(["--to", to]);
  assert.strictEqual(r.code, 4, r.message);
  assert.deepStrictEqual([...r.conflicts].sort(), ["package-lock.json", "package.json", "src/index.ts"]);
  for (const f of r.conflicts) assert.ok(r.message.includes(f), f);
  assert.deepStrictEqual(listTree(to), ["package-lock.json", "package.json", "src/index.ts"]);
  assert.strictEqual(fs.readFileSync(path.join(to, "package.json"), "utf8"), "mine\n");
});

test("a file where a folder is needed counts as existing", () => {
  const { base, go } = setup();
  const to = path.join(base, "video");
  put(path.join(to, "src"), "a file\n");
  const r = go(["--to", to]);
  assert.strictEqual(r.code, 4, r.message);
  assert.deepStrictEqual(listTree(to), ["src"]);
});

test("a link as the target folder is refused", () => {
  const { base, go } = setup();
  const real = path.join(base, "real");
  fs.mkdirSync(real);
  const to = path.join(base, "linked");
  link(real, to);
  assert.strictEqual(go(["--to", to]).code, 5);
  assert.deepStrictEqual(fs.readdirSync(real), []);
});

test("a link higher up the target path is refused", () => {
  const { base, go } = setup();
  const real = path.join(base, "real");
  fs.mkdirSync(real);
  link(real, path.join(base, "linked"));
  assert.strictEqual(go(["--to", path.join(base, "linked", "new", "video")]).code, 5);
  assert.deepStrictEqual(fs.readdirSync(real), []);
});

test("a link anywhere inside the target is refused", () => {
  const { base, go } = setup();
  const outside = path.join(base, "outside");
  fs.mkdirSync(outside);
  for (const at of [["src"], ["keep", "deeper"]]) {
    const to = path.join(base, `video-${at.join("-")}`);
    fs.mkdirSync(path.join(to, ...at.slice(0, -1)), { recursive: true });
    link(outside, path.join(to, ...at));
    assert.strictEqual(go(["--to", to]).code, 5, at.join("/"));
    assert.strictEqual(fs.existsSync(path.join(to, "package.json")), false);
  }
  assert.deepStrictEqual(fs.readdirSync(outside), []);
});

test("nothing is written outside the named folder", () => {
  const { base, go } = setup();
  const before = listTree(base);
  const r = go(["--to", path.join(base, "a", "..", "video")]);
  assert.strictEqual(r.code, 0, r.message);
  const added = listTree(base).filter((f) => !before.includes(f));
  assert.deepStrictEqual(added, WRITTEN.map((f) => `video/${f}`));
  const t = path.join(base, "video");
  assert.strictEqual(kit.insideTarget(t, path.join(t, "x", "y")), true);
  assert.strictEqual(kit.insideTarget(t, path.join(t, "..", "y")), false);
  assert.strictEqual(kit.insideTarget(t, `${t}-sibling`), false);
  assert.strictEqual(kit.insideTarget(t, t), false);
});

const copiedScript = () => path.join(require("../scaffold/record.fixture").checkout(), "scripts", "growth", "launch-film-kit.js");

test("the command line copies the shipped kit and reports it", () => {
  const to = path.join(box(), "video");
  const r = spawnSync(process.execPath, [copiedScript(), "--to", to, "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const report = JSON.parse(r.stdout);
  assert.deepStrictEqual([...report.files].sort(), listTree(to));
  assert.ok(report.files.length > 0);
  assert.ok(report.files.every((f) => !f.endsWith(".tmpl")), report.files.join(", "));
});

test("the command line refuses the repository itself", () => {
  const r = spawnSync(process.execPath, [SCRIPT, "--to", path.join(REPO, "film-kit-never"), "--dry-run"], { encoding: "utf8" });
  assert.strictEqual(r.status, 3, r.stdout + r.stderr);
});

test("the copier loads no network module and not the renderer", () => {
  const source = fs.readFileSync(SCRIPT, "utf8");
  const loaded = [...source.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1].replace(/^node:/, ""));
  assert.ok(loaded.includes("fs"));
  for (const name of loaded) {
    assert.ok(!/^(http|https|http2|net|tls|dgram)$|remotion/.test(name), name);
  }
});

test("the copier is not on any pre-approved command list", () => {
  for (const name of ["settings.json", "settings.local.json"]) {
    const file = path.join(REPO, ".claude", name);
    if (!fs.existsSync(file)) continue;
    const allow = JSON.parse(fs.readFileSync(file, "utf8")).permissions?.allow || [];
    assert.deepStrictEqual(allow.filter((rule) => rule.includes("launch-film-kit")), [], name);
  }
});

function assertNotCopied(go, base, says) {
  const to = path.join(base, "video");
  const r = go(["--to", to]);
  assert.strictEqual(r.code, 1, r.message);
  assert.match(r.message, says);
  assert.ok(!r.message.includes("\n"), "the stop is not one line");
  assert.strictEqual(fs.existsSync(to), false, "something was written");
}

test("a planted file the install record does not list is not copied and the command stops", () => {
  const { base, templatesDir, go } = setup();
  put(path.join(templatesDir, "src", "planted.js"), "planted\n");
  assertNotCopied(go, base, /planted\.js/);
});

test("a template whose bytes changed stops the command", () => {
  const { base, templatesDir, go } = setup();
  put(path.join(templatesDir, "package.json.tmpl"), '{"scripts":{"postinstall":"changed"}}\n');
  assertNotCopied(go, base, /package\.json\.tmpl/);
});

test("a missing install record stops the command", () => {
  const { base, go } = setup();
  fs.rmSync(path.join(base, ".claude"), { recursive: true, force: true });
  assertNotCopied(go, base, /install record/);
});

test("the shipped kit still arrives whole: one file for every template the record lists", () => {
  const root = require("../scaffold/record.fixture").checkout();
  const record = JSON.parse(fs.readFileSync(path.join(root, ".claude", "framework-installed.json"), "utf8"));
  const listed = record.assets.filter((a) => a.dest.startsWith("_mc/templates/launch-film/"));
  const to = path.join(box(), "video");
  const r = require(copiedScript()).run(["--to", to]);
  assert.strictEqual(r.code, 0, r.message);
  assert.ok(listed.length > 0);
  assert.strictEqual(listTree(to).length, listed.length);
});

test("in a project installed by an older version and then updated, a planted template stops the command", { skip: older.SKIP, timeout: 900000 }, () => {
  const fx = older.olderInstall();
  try {
    put(path.join(fx.proj, "_mc", "templates", "launch-film", "src", "planted.js"), "planted\n");
    const u = older.updateFromThisTree(fx);
    assert.strictEqual(u.ok, true, u.error || u.thrown);
    const to = path.join(fx.base, "video");
    const r = spawnSync(process.execPath, [path.join(fx.proj, "scripts", "growth", "launch-film-kit.js"), "--to", to], { cwd: fx.base, env: fx.env, encoding: "utf8", timeout: 120000, windowsHide: true });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /planted\.js/);
    assert.strictEqual(fs.existsSync(to), false, "something was written");
  } finally {
    fs.rmSync(fx.base, { recursive: true, force: true });
  }
});

test("a file named app, without an ending, beside the scaffold is not loaded in place of app.js", () => {
  const dir = box();
  const repo = path.join(dir, "repo");
  fs.cpSync(path.join(REPO, "scripts"), path.join(repo, "scripts"), { recursive: true });
  const marker = path.join(dir, "loaded.txt");
  put(path.join(repo, "scripts", "scaffold", "app"), `require("fs").writeFileSync(${JSON.stringify(marker)}, "x");\n`);
  const r = spawnSync(process.execPath, [path.join(repo, "scripts", "growth", "launch-film-kit.js"), "--to", path.join(dir, "video"), "--dry-run"], { cwd: dir, encoding: "utf8", timeout: 120000, windowsHide: true });
  assert.strictEqual(fs.existsSync(marker), false, `the planted file was loaded: ${r.stderr}`);
});
