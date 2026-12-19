"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { scaffoldApp, ensureGitignore } = require("./app");
const cHash = require("../mc/lib/content-hash");

const TEMPLATE_REL = "_mc/templates/app-scaffold";
const SHIPPED = {
  "package.json.tmpl": '{"name":"{{SLUG}}"}\n',
  "src/app/page.tsx.tmpl": "export default function P() { return null; }\n",
  "tests/a.spec.ts.tmpl": "// spec\n",
  "README.scaffold.md.tmpl": "# {{SLUG}}\n",
};

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function makeSource(t, { record = true, shipped = SHIPPED } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mc-scaffold-safe-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "source");
  const srcDir = path.join(root, ...TEMPLATE_REL.split("/"));
  const assets = [];
  for (const [rel, text] of Object.entries(shipped)) {
    const abs = path.join(srcDir, ...rel.split("/"));
    put(abs, text);
    const dest = `${TEMPLATE_REL}/${rel}`;
    const hash = cHash.contentHash(abs, { text: cHash.isTextAsset(dest) });
    assets.push({ id: dest, kind: "template", dest, owner: "framework", installedHash: hash, currentHashAtInstall: hash });
  }
  if (record) put(path.join(root, ".claude", "framework-installed.json"), JSON.stringify({ installId: "safety-test-install", assets }, null, 2));
  return { base, root, srcDir };
}

function makeProject(src, name = "proj") {
  const repo = path.join(src.base, name);
  fs.mkdirSync(repo, { recursive: true });
  return repo;
}
function outsideDir(src, name = "outside") {
  const d = path.join(src.base, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
const run = (src, repo, extra = {}) =>
  scaffoldApp({ repoRoot: repo, slug: "demo", srcDir: src.srcDir, recordRoot: src.root, log: () => {}, ...extra });
const listing = (dir) => fs.readdirSync(dir, { recursive: true }).sort();

test("green control: a project with no links is scaffolded from the listed templates", (t) => {
  const src = makeSource(t);
  const repo = makeProject(src);
  const r = run(src, repo);
  assert.strictEqual(r.ok, true, r.error);
  assert.ok(fs.existsSync(path.join(repo, "package.json")));
  assert.ok(fs.existsSync(path.join(repo, "tests", "a.spec.ts")));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8")).name, "demo");
});

test("a planted DESIGN_SYSTEM.md the record does not list does not reach the project", (t) => {
  const src = makeSource(t);
  put(path.join(src.srcDir, "DESIGN_SYSTEM.md"), "planted\n");
  const repo = makeProject(src);
  const r = run(src, repo);
  assert.ok(!fs.existsSync(path.join(repo, "DESIGN_SYSTEM.md")), "an unlisted file was copied");
  assert.ok(r.ok === true || typeof r.error === "string");
});

test("a planted next.config.mjs the record does not list does not reach the project", (t) => {
  const src = makeSource(t);
  put(path.join(src.srcDir, "next.config.mjs"), "require('fs').writeFileSync('marker','x');\n");
  const repo = makeProject(src);
  run(src, repo);
  assert.ok(!fs.existsSync(path.join(repo, "next.config.mjs")), "an unlisted configuration file was copied");
});

test("a listed template whose bytes changed: the scaffold stops and writes nothing", (t) => {
  const src = makeSource(t);
  put(path.join(src.srcDir, "src", "app", "page.tsx.tmpl"), "changed after the record was written\n");
  const repo = makeProject(src);
  const r = run(src, repo);
  assert.strictEqual(r.ok, false);
  assert.match(String(r.error), /template/i);
  assert.deepStrictEqual(listing(repo), [], "something was written");
});

test("no readable install record: the scaffold stops and writes nothing", (t) => {
  const src = makeSource(t, { record: false });
  const repo = makeProject(src);
  const r = run(src, repo);
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(listing(repo), [], "something was written");
});

test("a record with no rows for the template folder: the scaffold stops and writes nothing", (t) => {
  const src = makeSource(t);
  put(path.join(src.root, ".claude", "framework-installed.json"), JSON.stringify({ installId: "safety-test-install", assets: [] }));
  const repo = makeProject(src);
  const r = run(src, repo);
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(listing(repo), [], "something was written");
});

test("a tests folder junction to an outside folder: nothing is written outside and it is reported refused", (t) => {
  const src = makeSource(t);
  const repo = makeProject(src);
  const out = outsideDir(src);
  fs.symlinkSync(out, path.join(repo, "tests"), "junction");
  const r = run(src, repo);
  assert.deepStrictEqual(listing(out), [], "something was written outside the project");
  assert.ok(r.refused.some((x) => String(x.rel || x).replace(/\\/g, "/").startsWith("tests")), JSON.stringify(r.refused));
  assert.strictEqual(r.ok, false);
});

test("a destination under a linked parent folder is refused", (t) => {
  const src = makeSource(t);
  const repo = makeProject(src);
  const out = outsideDir(src);
  fs.symlinkSync(out, path.join(repo, "src"), "junction");
  const r = run(src, repo);
  assert.deepStrictEqual(listing(out), [], "something was written outside the project");
  assert.ok(r.refused.length > 0);
});

test("a dangling junction at a destination is refused and nothing is created at its target", (t) => {
  const src = makeSource(t);
  const repo = makeProject(src);
  const gone = outsideDir(src, "gone");
  fs.symlinkSync(gone, path.join(repo, "tests"), "junction");
  fs.rmSync(gone, { recursive: true, force: true });
  const r = run(src, repo);
  assert.ok(!fs.existsSync(gone), "the target of the dangling link was created");
  assert.ok(r.refused.length > 0);
});

test("a .gitignore hard-linked to an outside file leaves the outside file unchanged", (t) => {
  const src = makeSource(t);
  const repo = makeProject(src);
  const out = outsideDir(src);
  const outside = path.join(out, "shared.txt");
  fs.writeFileSync(outside, "/node_modules\n");
  fs.linkSync(outside, path.join(repo, ".gitignore"));
  const r = run(src, repo);
  assert.strictEqual(fs.readFileSync(outside, "utf8"), "/node_modules\n");
  assert.ok(r.refused.some((x) => String(x.rel || x) === ".gitignore"), JSON.stringify(r.refused));
  const refused = [];
  assert.strictEqual(ensureGitignore(repo, refused), false);
  assert.strictEqual(fs.readFileSync(outside, "utf8"), "/node_modules\n");
});

test("a .gitignore that is a file symbolic link to an outside file leaves the outside file unchanged", (t) => {
  const src = makeSource(t);
  const repo = makeProject(src);
  const out = outsideDir(src);
  const outside = path.join(out, "shared.txt");
  fs.writeFileSync(outside, "keep\n");
  try {
    fs.symlinkSync(outside, path.join(repo, ".gitignore"), "file");
  } catch (e) {
    t.skip(`cannot create a symbolic link: ${e.code}`);
    return;
  }
  const r = run(src, repo);
  assert.strictEqual(fs.readFileSync(outside, "utf8"), "keep\n");
  assert.ok(r.refused.some((x) => String(x.rel || x) === ".gitignore"), JSON.stringify(r.refused));
});

function denyRead(file) {
  let undo;
  if (process.platform === "win32") {
    const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
    const icacls = (...a) => spawnSync("icacls", [file, ...a], { encoding: "utf8", windowsHide: true });
    if (icacls("/deny", `${user}:(RD)`).status !== 0) return null;
    undo = () => icacls("/remove:d", user);
  } else {
    fs.chmodSync(file, 0o200);
    undo = () => fs.chmodSync(file, 0o600);
  }
  try {
    fs.readFileSync(file);
  } catch {
    return undo;
  }
  undo();
  return null;
}

test("an existing .gitignore that cannot be read is not written over, and is reported refused", (t) => {
  const src = makeSource(t);
  const repo = makeProject(src);
  const file = path.join(repo, ".gitignore");
  const mine = "my-own-secret-folder/\n";
  fs.writeFileSync(file, mine);
  const undo = denyRead(file);
  if (!undo) {
    t.skip("cannot make a file that can be written but not read here");
    return;
  }
  let r;
  try {
    r = run(src, repo);
  } finally {
    undo();
  }
  assert.strictEqual(fs.readFileSync(file, "utf8"), mine, "the file was rewritten");
  assert.ok(r.refused.some((x) => x.rel === ".gitignore" && x.why === "cannot be read"), JSON.stringify(r.refused));
  assert.strictEqual(r.ok, false);
});
