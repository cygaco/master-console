"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { scaffoldApp, ensureGitignore, GITIGNORE_BLOCK, GITIGNORE_STORAGE_BLOCK } = require("./app");
const cHash = require("../mc/lib/content-hash");

const TEMPLATE_REL = "_mc/templates/app-scaffold";
const SHIPPED = {
  "package.json.tmpl": '{"name":"{{SLUG}}"}\n',
  "src/app/page.tsx.tmpl": "export default function P() { return null; }\n",
};

const STORAGE_LINES = [".env", ".env.*", "!.env*.example", "!.env*.sample", "!.env*.template", "*.db", "*.db-*", "*.sqlite*", "/.data/", "/.mc/check/"];

const OLD_BLOCK =
  [
    "# --- MC app-scaffold (managed) ---",
    "/node_modules",
    "/.next/",
    "/out/",
    "/build",
    "next-env.d.ts",
    "*.tsbuildinfo",
    ".env*.local",
    "/test-results/",
    "/playwright-report/",
    "/blob-report/",
    ".DS_Store",
    "# --- end MC app-scaffold ---",
  ].join("\n") + "\n";

const IGNORED = [".env", ".env.local", ".env.production", "a.db", "data/app.db", "a.db-journal", "a.db-wal", "a.sqlite", "a.sqlite3", ".data/x", ".data/sub/y.json", ".mc/check/last.json", "node_modules/x"];
const NOT_IGNORED = [".env.example", ".env.local.example", ".env.sample", ".env.template", "README.md", "src/app/page.tsx", ".claude/settings.json", ".mc/first-build.json"];

function put(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

function tempBase(t, tag) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `mc-scaffold-${tag}-`)));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

function makeSource(base) {
  const root = path.join(base, "source");
  const srcDir = path.join(root, ...TEMPLATE_REL.split("/"));
  const assets = [];
  for (const [rel, text] of Object.entries(SHIPPED)) {
    const abs = path.join(srcDir, ...rel.split("/"));
    put(abs, text);
    const dest = `${TEMPLATE_REL}/${rel}`;
    const hash = cHash.contentHash(abs, { text: cHash.isTextAsset(dest) });
    assets.push({ id: dest, kind: "template", dest, owner: "framework", installedHash: hash, currentHashAtInstall: hash });
  }
  const installId = require("crypto").randomBytes(16).toString("hex");
  put(path.join(root, ".claude", "framework-installed.json"), JSON.stringify({ installId, assets }, null, 2));
  return { root, srcDir };
}

function makeProject(base, name = "proj") {
  const repo = path.join(base, name);
  fs.mkdirSync(repo, { recursive: true });
  return repo;
}

function git(base, repo, args) {
  const home = path.join(base, "git-home");
  fs.mkdirSync(home, { recursive: true });
  const cfg = path.join(home, "empty.gitconfig");
  if (!fs.existsSync(cfg)) fs.writeFileSync(cfg, "");
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: "1" };
  return spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env, windowsHide: true });
}

function assertIgnoreLines(base, repo) {
  if (!fs.existsSync(path.join(repo, ".git"))) {
    const init = git(base, repo, ["init", "-q"]);
    assert.strictEqual(init.status, 0, `git init: ${init.stderr}`);
  }
  const check = (p) => {
    const r = git(base, repo, ["check-ignore", "--no-index", "-q", "--", p]);
    assert.ok(r.status === 0 || r.status === 1, `git check-ignore ${p}: exit ${r.status} ${r.stderr}`);
    return r.status === 0;
  };
  for (const p of IGNORED) assert.ok(check(p), `${p} is not ignored`);
  for (const p of NOT_IGNORED) assert.ok(!check(p), `${p} is ignored`);
}

const lines = (text) => text.split(/\r?\n/);
const ruleLines = (text) => lines(text).filter((l) => l.trim() !== "" && !l.startsWith("#"));

test("a fresh scaffold ignores env files, database files and /.data/, keeps the example env files, and holds the old block unchanged", (t) => {
  const base = tempBase(t, "storage-fresh");
  const src = makeSource(base);
  const repo = makeProject(base);
  const r = scaffoldApp({ repoRoot: repo, slug: "demo", srcDir: src.srcDir, recordRoot: src.root, log: () => {} });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.gitignoreUpdated, true);
  const text = fs.readFileSync(path.join(repo, ".gitignore"), "utf8");
  assert.ok(text.includes(OLD_BLOCK), "the managed block of before is not in the file unchanged");
  for (const l of STORAGE_LINES) assert.strictEqual(lines(text).filter((x) => x === l).length, 1, `${l} is not in the file exactly once`);
  assertIgnoreLines(base, repo);
  const before = fs.readFileSync(path.join(repo, ".gitignore"));
  const again = scaffoldApp({ repoRoot: repo, slug: "demo", srcDir: src.srcDir, recordRoot: src.root, log: () => {} });
  assert.strictEqual(again.gitignoreUpdated, false, "a second run changed the file");
  assert.ok(fs.readFileSync(path.join(repo, ".gitignore")).equals(before), "a second run changed the bytes");
});

for (const [label, eol] of [["LF", "\n"], ["CRLF", "\r\n"]]) {
  test(`an existing project with the old block (${label}) gains the lines at the end; every byte before stays; a second run adds nothing`, (t) => {
    const base = tempBase(t, "storage-old");
    const repo = makeProject(base);
    const file = path.join(repo, ".gitignore");
    const old = ["# my own", "secrets-folder/", ...OLD_BLOCK.trimEnd().split("\n"), "coverage/", "local-notes.txt"].join(eol);
    fs.writeFileSync(file, old);
    const before = fs.readFileSync(file);
    const refused = [];
    assert.strictEqual(ensureGitignore(repo, refused), true, "the old block did not gain the lines");
    assert.deepStrictEqual(refused, []);
    const after = fs.readFileSync(file);
    assert.ok(after.length > before.length && after.subarray(0, before.length).equals(before), "a byte that stood in the file before was changed");
    const added = after.subarray(before.length).toString("utf8");
    assert.match(added, /^\r?\n/, "the added text does not start on a new line");
    assert.deepStrictEqual(ruleLines(added), STORAGE_LINES, "the added rules are not exactly the storage lines in order");
    assert.ok(lines(after.toString("utf8")).includes("local-notes.txt"), "the person's last line was joined to the added text");
    assertIgnoreLines(base, repo);
    assert.strictEqual(git(base, repo, ["check-ignore", "--no-index", "-q", "--", "local-notes.txt"]).status, 0, "the person's last line no longer works");
    assert.strictEqual(ensureGitignore(repo, []), false, "a second run changed the file");
    assert.ok(fs.readFileSync(file).equals(after), "a second run changed the bytes");
  });
}

function assertRefusedUnchanged(repo, refused, files) {
  for (const [f, bytes] of files) assert.ok(fs.readFileSync(f).equals(bytes), `${f} was changed`);
  assert.ok(refused.some((x) => x.rel === ".gitignore"), JSON.stringify(refused));
}

test("a .gitignore hard-linked to a file inside or outside the project, holding the old block, is refused and nothing is written", (t) => {
  const base = tempBase(t, "storage-hard");
  for (const where of ["inside", "outside"]) {
    const repo = makeProject(base, `proj-${where}`);
    const target = where === "inside" ? path.join(repo, "notes", "shared.txt") : path.join(base, `outside-${where}`, "shared.txt");
    put(target, OLD_BLOCK);
    fs.linkSync(target, path.join(repo, ".gitignore"));
    const bytes = fs.readFileSync(target);
    const refused = [];
    assert.strictEqual(ensureGitignore(repo, refused), false, `${where}: the hard-linked file was written`);
    assertRefusedUnchanged(repo, refused, [[target, bytes]]);
  }
});

test("a .gitignore that is a symbolic link to a file inside or outside the project, holding the old block, is refused and nothing is written", (t) => {
  const base = tempBase(t, "storage-sym");
  for (const where of ["inside", "outside"]) {
    const repo = makeProject(base, `proj-${where}`);
    const target = where === "inside" ? path.join(repo, "notes", "shared.txt") : path.join(base, `outside-${where}`, "shared.txt");
    put(target, OLD_BLOCK);
    try {
      fs.symlinkSync(target, path.join(repo, ".gitignore"), "file");
    } catch (e) {
      t.skip(`cannot create a symbolic link: ${e.code}`);
      return;
    }
    const bytes = fs.readFileSync(target);
    const refused = [];
    assert.strictEqual(ensureGitignore(repo, refused), false, `${where}: the linked file was written`);
    assertRefusedUnchanged(repo, refused, [[target, bytes]]);
    assert.ok(fs.lstatSync(path.join(repo, ".gitignore")).isSymbolicLink(), `${where}: the link was replaced`);
  }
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

test("an existing .gitignore with the old block that cannot be read is left as it is and reported refused", (t) => {
  const base = tempBase(t, "storage-unread");
  const repo = makeProject(base);
  const file = path.join(repo, ".gitignore");
  const mine = "my-own-secret-folder/\n" + OLD_BLOCK;
  fs.writeFileSync(file, mine);
  const undo = denyRead(file);
  if (!undo) {
    t.skip("cannot make a file that can be written but not read here");
    return;
  }
  const refused = [];
  let changed;
  try {
    changed = ensureGitignore(repo, refused);
  } finally {
    undo();
  }
  assert.strictEqual(changed, false);
  assert.strictEqual(fs.readFileSync(file, "utf8"), mine, "the file was written");
  assert.ok(refused.some((x) => x.rel === ".gitignore" && x.why === "cannot be read"), JSON.stringify(refused));
});

test("an existing .gitignore that is not UTF-8 is left byte for byte and reported refused", (t) => {
  const base = tempBase(t, "storage-enc");
  const cases = {
    "utf16le-bom": Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("my-own/\n" + OLD_BLOCK, "utf16le")]),
    "latin1": Buffer.from("caf\xe9-notes/\n", "latin1"),
  };
  for (const [name, bytes] of Object.entries(cases)) {
    const repo = makeProject(base, `proj-${name}`);
    const file = path.join(repo, ".gitignore");
    fs.writeFileSync(file, bytes);
    const refused = [];
    assert.strictEqual(ensureGitignore(repo, refused), false, `${name}: the file was written`);
    assert.ok(fs.readFileSync(file).equals(bytes), `${name}: a byte of the file was changed`);
    assert.ok(refused.some((x) => x.rel === ".gitignore" && /not UTF-8/.test(x.why)), `${name}: ${JSON.stringify(refused)}`);
  }
});

for (const [name, block] of [["storage block", GITIGNORE_STORAGE_BLOCK], ["first block", GITIGNORE_BLOCK]]) {
  test(`a .gitignore holding only the header of the ${name} gains every missing rule line; every byte before stays; a second run adds nothing`, (t) => {
    const base = tempBase(t, "header-only");
    const repo = makeProject(base);
    const file = path.join(repo, ".gitignore");
    const own = "# my own\nsecrets-folder/\n" + block[0] + "\nlocal-notes.txt\n";
    fs.writeFileSync(file, own);
    const before = fs.readFileSync(file);
    assert.strictEqual(ensureGitignore(repo, []), true, "the missing rule lines were not added");
    const after = fs.readFileSync(file);
    assert.ok(after.subarray(0, before.length).equals(before), "a byte that stood in the file before was changed");
    const have = lines(after.toString("utf8"));
    for (const line of block) assert.ok(have.includes(line), `still missing: ${line}`);
    assert.strictEqual(have.filter((l) => l === block[0]).length, 2, "the header stands once before and once with the added lines");
    assert.strictEqual(ensureGitignore(repo, []), false, "a second run changed the file");
    assert.ok(fs.readFileSync(file).equals(after), "a second run changed the bytes");
  });
}
