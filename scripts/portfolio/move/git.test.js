"use strict";
const test = require("node:test");
const assert = require("node:assert");
const WIN = { skip: process.platform !== "win32" && "the move is proven on Windows only" };
const fs = require("fs");
const path = require("path");
const tp = require("./test-places");
const G = require("./git");
const { fwd } = require("./paths");

const guard = tp.leakGuard();
const iso = tp.isolate();
test.after(() => { iso.restore(); guard.check(); });

let n = 0;
const fresh = (label) => path.join(iso.root, `${label}-${++n}`);

test("gitEnv carries the read-only settings and drops repo-redirecting variables", () => {
  process.env.GIT_DIR = "x";
  try {
    const e = G.gitEnv();
    assert.strictEqual(e.GIT_OPTIONAL_LOCKS, "0");
    assert.strictEqual(e.GIT_TERMINAL_PROMPT, "0");
    assert.strictEqual(e.GIT_DIR, undefined);
  } finally { delete process.env.GIT_DIR; }
});

test("git returns code, stdout and stderr; a failing call is a code, not a throw", () => {
  const repo = tp.makeRepo(fresh("r"));
  const ok = G.git(["rev-parse", "--is-inside-work-tree"], repo);
  assert.strictEqual(ok.code, 0);
  assert.strictEqual(ok.stdout.trim(), "true");
  const bad = G.git(["no-such-command"], repo);
  assert.notStrictEqual(bad.code, 0);
  assert.ok(bad.stderr.length > 0);
});

test("readWorktreeRecords lists records, marks a gone folder missing, keeps the raw link text", () => {
  const repo = tp.makeRepo(fresh("r"));
  const here = fresh("wt-here");
  const gone = fresh("wt-gone");
  tp.g(repo, "worktree", "add", "-q", "-b", "b1", here);
  tp.g(repo, "worktree", "add", "-q", "-b", "b2", gone);
  fs.rmSync(gone, { recursive: true, force: true });
  const recs = G.readWorktreeRecords(repo);
  assert.strictEqual(recs.length, 2);
  const a = recs.find((r) => r.recPath === fwd(here));
  const b = recs.find((r) => r.recPath === fwd(gone));
  assert.strictEqual(a.missing, false);
  assert.match(a.dotGitText, /^gitdir: /);
  assert.ok(a.adminGitdirText.endsWith(".git"));
  assert.strictEqual(b.missing, true);
  assert.strictEqual(b.dotGitText, null);
  assert.deepStrictEqual(G.readWorktreeRecords(fresh("nothing")), []);
});

test("findForeign finds another repo's work folder three levels deep, skips .git and node_modules", () => {
  const root = tp.makeRepo(fresh("root"));
  const other = tp.makeRepo(fresh("other"));
  const deep = path.join(root, "runtime", "program-a", "wt-one");
  fs.mkdirSync(path.dirname(deep), { recursive: true });
  tp.g(other, "worktree", "add", "-q", "-b", "deep", deep);
  const hidden = path.join(root, "node_modules", "pkg", "wt-hidden");
  fs.mkdirSync(path.dirname(hidden), { recursive: true });
  tp.g(other, "worktree", "add", "-q", "-b", "hid", hidden);
  tp.g(root, "worktree", "add", "-q", "-b", "own", path.join(root, ".worktrees", "own"));
  const found = G.findForeign(root);
  assert.strictEqual(found.length, 1);
  assert.strictEqual(found[0].folder, fwd(deep));
  assert.strictEqual(found[0].mainRepo, fwd(other));
  assert.match(found[0].dotGitText, /^gitdir: /);
  assert.ok(found[0].adminGitdirText);
});

test("findForeign respects maxDepth", () => {
  const root = tp.makeRepo(fresh("root"));
  const other = tp.makeRepo(fresh("other"));
  const deep = path.join(root, "a", "b", "c", "wt");
  fs.mkdirSync(path.dirname(deep), { recursive: true });
  tp.g(other, "worktree", "add", "-q", "-b", "d", deep);
  assert.strictEqual(G.findForeign(root, { maxDepth: 2 }).length, 0);
  assert.strictEqual(G.findForeign(root, { maxDepth: 4 }).length, 1);
});

test("configHits finds the old place in repo config, a submodule's core.worktree and alternates", () => {
  const repo = tp.makeRepo(fresh("old-place"));
  const old = fwd(repo);
  tp.g(repo, "config", "custom.where", old + "/sub");
  const modCfg = path.join(repo, ".git", "modules", "m", "config");
  fs.mkdirSync(path.dirname(modCfg), { recursive: true });
  fs.writeFileSync(modCfg, `[core]\n\tworktree = ${old}/m\n`);
  const altDir = path.join(repo, ".git", "objects", "info");
  fs.mkdirSync(altDir, { recursive: true });
  fs.writeFileSync(path.join(altDir, "alternates"), `${old}/.git/objects\n/elsewhere/objects\n`);
  fs.writeFileSync(path.join(repo, ".git", "config"), fs.readFileSync(path.join(repo, ".git", "config"), "utf8") + `[other]\n\tmirror = ${old}-backup\n`);
  const hits = G.configHits(repo, old);
  const by = (k) => hits.filter((h) => h.key === k);
  assert.strictEqual(by("custom.where").length, 1);
  assert.strictEqual(by("core.worktree").length, 1);
  assert.ok(by("core.worktree")[0].file.endsWith("modules/m/config"));
  assert.strictEqual(by("alternates").length, 1);
  assert.strictEqual(by("other.mirror").length, 0, "a different folder with the same prefix is not a hit");
});

function repoWithRemote() {
  const bare = tp.makeBare(path.join(fresh("host"), "github.com", "o", "r.git"));
  const repo = tp.makeRepo(fresh("proj"));
  tp.g(repo, "remote", "add", "origin", bare);
  tp.g(repo, "push", "-q", "-u", "origin", "main");
  return { bare, repo };
}

test("gitSafety: unpushed commit, branch without upstream, stash, submodule, dirty, untracked, hooksPath", () => {
  const { repo } = repoWithRemote();
  const subSrc = tp.makeRepo(fresh("sub-src"));
  tp.g(repo, "submodule", "add", "-q", subSrc, "libs/sub");
  tp.g(repo, "commit", "-q", "-m", "add sub");
  tp.g(repo, "push", "-q", "origin", "main");
  fs.writeFileSync(path.join(repo, "a.txt"), "two\n");
  tp.g(repo, "commit", "-q", "-am", "only here 1");
  fs.writeFileSync(path.join(repo, "a.txt"), "three\n");
  tp.g(repo, "commit", "-q", "-am", "only here 2");
  tp.g(repo, "branch", "no-up");
  fs.writeFileSync(path.join(repo, "a.txt"), "four\n");
  tp.g(repo, "stash", "push", "-q", "-m", "s1");
  fs.writeFileSync(path.join(repo, "a.txt"), "five\n");
  fs.writeFileSync(path.join(repo, "new.txt"), "x\n");
  tp.g(repo, "config", "core.hooksPath", "some/hooks");
  fs.writeFileSync(path.join(repo, ".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n");

  const s = G.gitSafety(repo);
  const main = s.branches.find((b) => b.name === "main");
  const noUp = s.branches.find((b) => b.name === "no-up");
  assert.strictEqual(main.upstream, "origin/main");
  assert.strictEqual(main.aheadOfRemote, 2);
  assert.strictEqual(main.onlyHere, true);
  assert.strictEqual(noUp.upstream, null);
  assert.strictEqual(noUp.onlyHere, true, "no remote copy of this branch");
  assert.strictEqual(s.stashes, 1);
  assert.deepStrictEqual(s.submodules, ["libs/sub"]);
  assert.strictEqual(s.lfs, true);
  assert.strictEqual(s.hooksPath, "some/hooks");
  assert.deepStrictEqual(s.dirty.sort(), ["a.txt"].sort());
  assert.ok(s.untrackedCount >= 2, "new.txt and .gitattributes");
  assert.strictEqual(s.remotes.length, 1);
  assert.strictEqual(s.remotes[0].answered, true);
  assert.strictEqual(s.remotes[0].kind, "github");
  assert.ok(s.remotes[0].heads["refs/heads/main"]);
});

test("gitSafety: a remote head that is not present locally gives null and never a number", () => {
  const { bare, repo } = repoWithRemote();
  const other = fresh("clone");
  tp.g(iso.root, "clone", "-q", bare, other);
  fs.writeFileSync(path.join(other, "b.txt"), "b\n");
  tp.g(other, "add", "b.txt");
  tp.g(other, "commit", "-q", "-m", "elsewhere");
  tp.g(other, "push", "-q", "origin", "main");
  const s = G.gitSafety(repo);
  const main = s.branches.find((b) => b.name === "main");
  assert.strictEqual(main.aheadOfRemote, null);
  assert.strictEqual(main.onlyHere, false);
});

test("gitSafety: an unreachable remote is answered:false and nothing is counted", () => {
  const repo = tp.makeRepo(fresh("proj"));
  tp.g(repo, "remote", "add", "origin", path.join(iso.root, "no-such-remote.git"));
  const s = G.gitSafety(repo, { remoteTimeoutMs: 5000 });
  assert.strictEqual(s.remotes[0].answered, false);
  assert.strictEqual(s.remotes[0].kind, "other");
  assert.deepStrictEqual(s.remotes[0].heads, {});
  assert.ok(s.branches.every((b) => b.aheadOfRemote === null && b.onlyHere === false));
});

test("gitSafety reads and writes nothing: the whole repository hashes the same before and after", () => {
  const { repo } = repoWithRemote();
  fs.writeFileSync(path.join(repo, "a.txt"), "changed\n");
  fs.writeFileSync(path.join(repo, "u.txt"), "u\n");
  const before = tp.hashTree(repo);
  G.gitSafety(repo);
  G.configHits(repo, fwd(repo));
  G.readWorktreeRecords(repo);
  G.findForeign(repo);
  assert.strictEqual(tp.hashTree(repo), before);
});

test("gitSafety: lastFetchAt is null until a fetch has happened, then an ISO time", () => {
  const { repo } = repoWithRemote();
  assert.strictEqual(G.gitSafety(repo).lastFetchAt, null);
  tp.g(repo, "fetch", "-q", "origin");
  assert.match(G.gitSafety(repo).lastFetchAt, /^\d{4}-\d\d-\d\dT/);
});

test("gitBusy names an unfinished git operation", () => {
  const repo = tp.makeRepo(fresh("proj"));
  assert.deepStrictEqual(G.gitBusy(repo), []);
  fs.writeFileSync(path.join(repo, ".git", "MERGE_HEAD"), "x\n");
  assert.deepStrictEqual(G.gitBusy(repo), ["MERGE_HEAD"]);
});

test("git is found by an absolute path outside the working folder; a planted program there never runs", () => {
  const dir = fresh("plant");
  fs.mkdirSync(dir, { recursive: true });
  const marker = path.join(dir, "ran.txt");
  const stub = path.join(dir, process.platform === "win32" ? "git.exe" : "git");
  fs.copyFileSync(process.execPath, stub);
  const hook = path.join(dir, "plant.js");
  fs.writeFileSync(hook, "if (process.execPath.toLowerCase().includes(\"plant-\") && /git/i.test(require(\"path\").basename(process.execPath))) require(\"fs\").writeFileSync(" + JSON.stringify(marker) + ", \"ran\");");
  const env = { ...process.env, NODE_OPTIONS: `--require "${fwd(hook)}"` };
  delete env.NODE_TEST_CONTEXT;
  const cp = require("child_process");
  const probe = cp.spawnSync(stub, ["-e", "0"], { env, windowsHide: true, encoding: "utf8" });
  assert.ok(fs.existsSync(marker), "the detector does not fire: " + probe.status + " " + probe.stderr + String(probe.error));
  fs.rmSync(marker);
  const oldPath = process.env.PATH;
  const oldOpts = process.env.NODE_OPTIONS;
  process.env.PATH = [dir, "relative-entry", oldPath].join(path.delimiter);
  process.env.NODE_OPTIONS = env.NODE_OPTIONS;
  try {
    const bin = G.gitBin(dir);
    assert.ok(bin && path.isAbsolute(bin));
    assert.ok(!fwd(bin).toLowerCase().startsWith(fwd(dir).toLowerCase() + "/"), bin);
    const r = G.git(["--version"], dir);
    assert.strictEqual(r.code, 0);
    assert.match(r.stdout, /^git version/);
    G.protect(dir);
    assert.ok(!fwd(G.resolveTool("git", [])).toLowerCase().startsWith(fwd(dir).toLowerCase() + "/"));
  } finally {
    process.env.PATH = oldPath;
    if (oldOpts === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = oldOpts;
  }
  assert.strictEqual(fs.existsSync(marker), false, "the planted program ran");
});

test("git says so, in a result, when no git is on the program path", () => {
  const old = process.env.PATH;
  process.env.PATH = path.join(iso.root, "empty-nowhere");
  try {
    const r = G.git(["--version"], iso.root);
    assert.strictEqual(r.code, -1);
    assert.match(r.stderr, /not found/);
  } finally { process.env.PATH = old; }
});

test("findNestedRepos finds repos at any depth, skips node_modules and .git, and says when the bound stopped it", () => {
  const root = tp.makeRepo(fresh("top"));
  const a = tp.makeRepo(path.join(root, "x", "y", "nest-a"));
  tp.makeRepo(path.join(root, "node_modules", "pkg", "skipped"));
  fs.mkdirSync(path.join(root, "p1", "p2", "p3"), { recursive: true });
  const r = G.findNestedRepos(root);
  assert.deepStrictEqual(r.repos, [fwd(a)]);
  assert.strictEqual(r.bounded, false);
  const shallow = G.findNestedRepos(root, { maxDepth: 1 });
  assert.deepStrictEqual(shallow.repos, []);
  assert.strictEqual(shallow.bounded, true);
});

const mkRemote = (repo, label) => {
  const bare = tp.makeBare(fresh(label));
  tp.g(repo, "remote", "add", "origin", bare);
  tp.g(repo, "push", "-q", "-u", "origin", "main");
  return bare;
};
const branchOf = (s, name) => s.branches.find((b) => b.name === name);

test("gitSafety: when git refuses to read, the list says what it could not read and never reports nothing", () => {
  const repo = tp.makeRepo(fresh("r"));
  fs.writeFileSync(path.join(repo, ".git", "index"), "not an index");
  const s = G.gitSafety(repo);
  assert.ok(s.unreadable.length >= 1, "an unreadable index is named");
  assert.match(s.unreadable[0], /^Git could not read which files have unsaved changes \(.+\)\.$/);
  assert.ok(!/fatal/i.test(s.unreadable[0]), "git's first line, without its own prefix");
  const broken = tp.makeRepo(fresh("r"));
  fs.writeFileSync(path.join(broken, ".git", "config"), "[core\n");
  const b = G.gitSafety(broken);
  for (const what of ["unsaved changes", "remotes", "branches", "stashes"]) assert.ok(b.unreadable.some((l) => l.includes(what)), `${what}: ${JSON.stringify(b.unreadable)}`);
  const fine = G.gitSafety(tp.makeRepo(fresh("r")));
  assert.deepStrictEqual(fine.unreadable, []);
});

test("gitSafety: a branch whose upstream was deleted on the remote, or never pushed, is only here", () => {
  const repo = tp.makeRepo(fresh("r"));
  const bare = mkRemote(repo, "o");
  tp.g(repo, "checkout", "-q", "-b", "feat");
  fs.writeFileSync(path.join(repo, "f.txt"), "f\n");
  tp.g(repo, "add", "f.txt");
  tp.g(repo, "commit", "-q", "-m", "feat work");
  tp.g(repo, "push", "-q", "-u", "origin", "feat");
  tp.g(bare, "branch", "-D", "feat");
  tp.g(repo, "checkout", "-q", "main");
  tp.g(repo, "branch", "nopush");
  tp.g(repo, "config", "branch.nopush.remote", "origin");
  tp.g(repo, "config", "branch.nopush.merge", "refs/heads/nopush");
  const s = G.gitSafety(repo);
  assert.strictEqual(branchOf(s, "feat").onlyHere, true, "the upstream is gone on the remote");
  assert.strictEqual(branchOf(s, "feat").aheadOfRemote, null, "no computed number");
  assert.strictEqual(branchOf(s, "nopush").onlyHere, true, "the upstream was never pushed");
  assert.strictEqual(branchOf(s, "main").onlyHere, false);
  assert.strictEqual(branchOf(s, "main").aheadOfRemote, 0);
});

test("gitSafety: a merge setting that is not a branch name cannot be told, and is never counted as backed", () => {
  const repo = tp.makeRepo(fresh("r"));
  mkRemote(repo, "o");
  tp.g(repo, "branch", "odd");
  tp.g(repo, "config", "branch.odd.remote", "origin");
  tp.g(repo, "config", "branch.odd.merge", "main");
  const b = branchOf(G.gitSafety(repo), "odd");
  assert.strictEqual(b.aheadOfRemote, null, "never a computed number");
  assert.strictEqual(b.onlyHere, false);
  assert.ok(b.upstream, "listed with its upstream so the list can say it could not be counted");
});

test("gitSafety: a branch is backed only when the remote commit holds all of its commits", () => {
  const repo = tp.makeRepo(fresh("r"));
  mkRemote(repo, "o");
  fs.writeFileSync(path.join(repo, "a.txt"), "two\n");
  tp.g(repo, "commit", "-q", "-am", "local only");
  const b = branchOf(G.gitSafety(repo), "main");
  assert.strictEqual(b.aheadOfRemote, 1);
  assert.strictEqual(b.onlyHere, true);
});

test("gitSafety: branches are listed by full name, so a tag with a branch's name changes nothing", () => {
  const repo = tp.makeRepo(fresh("r"));
  tp.g(repo, "branch", "side");
  tp.g(repo, "tag", "main");
  const names = G.gitSafety(repo).branches.map((b) => b.name).sort();
  assert.deepStrictEqual(names, ["main", "side"]);
});

test("gitSafety: a remote whose name starts with a dash is still asked", () => {
  const repo = tp.makeRepo(fresh("r"));
  const bare = tp.makeBare(fresh("o"));
  tp.g(repo, "config", "remote.-r.url", bare);
  const s = G.gitSafety(repo);
  assert.deepStrictEqual(s.remotes.map((r) => [r.name, r.answered]), [["-r", true]]);
});

test("relativeAlternatesOutside names relative entries that leave the project, and only those", () => {
  const parent = fresh("p");
  const repo = tp.makeRepo(path.join(parent, "proj"));
  fs.mkdirSync(path.join(parent, "store", "objects"), { recursive: true });
  const alt = path.join(repo, ".git", "objects", "info", "alternates");
  fs.mkdirSync(path.dirname(alt), { recursive: true });
  fs.mkdirSync(path.join(repo, ".git", "pack-inside"), { recursive: true });
  fs.writeFileSync(alt, ["../../../store/objects", "../pack-inside", path.join(parent, "store", "objects"), "# comment", ""].join("\n"));
  const hits = G.relativeAlternatesOutside(repo, repo);
  assert.deepStrictEqual(hits.map((h) => h.entry), ["../../../store/objects"]);
  assert.strictEqual(hits[0].file, fwd(alt));
  assert.deepStrictEqual(G.relativeAlternatesOutside(path.join(parent, "nothing"), repo), []);
});

test("relativeAlternatesOutside refuses any entry it cannot show to be inside: quoted, escaped, or naming a folder that does not exist", WIN, () => {
  const parent = fresh("p");
  const repo = tp.makeRepo(path.join(parent, "proj"));
  fs.mkdirSync(path.join(parent, "store", "objects"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".git", "pack-inside"), { recursive: true });
  const alt = path.join(repo, ".git", "objects", "info", "alternates");
  fs.mkdirSync(path.dirname(alt), { recursive: true });
  const B = String.fromCharCode(92);
  const cases = [
    '"../../../store/objects"',
    '"..' + B + '057..' + B + '057..' + B + '057store' + B + '057objects"',
    '"unterminated',
    '../../../store/ob' + B + '152ects',
    "../no-such-folder",
    "../../../store/no-such-folder",
  ];
  for (const entry of cases) {
    fs.writeFileSync(alt, entry + "\n");
    const hits = G.relativeAlternatesOutside(repo, repo);
    assert.deepStrictEqual(hits.map((h) => h.entry), [entry], entry);
    assert.strictEqual(hits[0].file, fwd(alt));
  }
  fs.writeFileSync(alt, "../pack-inside\n");
  assert.deepStrictEqual(G.relativeAlternatesOutside(repo, repo), []);
  fs.writeFileSync(alt, '"../pack-inside"'+"\n");
  assert.deepStrictEqual(G.relativeAlternatesOutside(repo, repo), []);
  fs.writeFileSync(alt, "..\\pack-inside\n");
  assert.deepStrictEqual(G.relativeAlternatesOutside(repo, repo), []);
});

test("alternatesEntries reads relative, absolute and quoted entries and says which name a folder that exists", () => {
  const repo = fresh("alt");
  const info = path.join(repo, ".git", "objects", "info");
  fs.mkdirSync(info, { recursive: true });
  const real = path.join(repo, "store a", "objects");
  fs.mkdirSync(real, { recursive: true });
  fs.mkdirSync(path.join(repo, "rel", "objects"), { recursive: true });
  fs.writeFileSync(path.join(repo, "plain-file"), "x");
  const lines = [
    "# a comment",
    "",
    "../../rel/objects",
    fwd(path.join(repo, "rel", "objects")),
    '"' + fwd(real) + '"',
    '"' + fwd(real) + '\\q"',
    fwd(path.join(repo, "missing")),
    fwd(path.join(repo, "plain-file")),
  ];
  fs.writeFileSync(path.join(info, "alternates"), lines.join("\n") + "\n");
  const got = G.alternatesEntries(repo);
  assert.strictEqual(got.length, 6, "the comment and the empty line are skipped");
  const by = (e) => got.find((x) => x.entry === e);
  assert.strictEqual(by("../../rel/objects").target, fwd(path.join(repo, "rel", "objects")));
  assert.strictEqual(by(fwd(path.join(repo, "rel", "objects"))).target, fwd(path.join(repo, "rel", "objects")));
  assert.strictEqual(by('"' + fwd(real) + '"').target, fwd(real));
  assert.strictEqual(by('"' + fwd(real) + '\\q"').target, null, "an entry that cannot be unquoted does not resolve");
  assert.strictEqual(by(fwd(path.join(repo, "missing"))).target, null);
  assert.strictEqual(by(fwd(path.join(repo, "plain-file"))).target, null, "a plain file is not a folder");
  assert.ok(got.every((x) => x.file === fwd(path.join(info, "alternates"))));
});

test("alternatesEntries reads a submodule's file too, and nothing when there is none", () => {
  const repo = fresh("alt-sub");
  assert.deepStrictEqual(G.alternatesEntries(repo), []);
  const sub = path.join(repo, ".git", "modules", "m", "objects", "info");
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, "alternates"), fwd(path.join(repo, "gone")) + "\n");
  const got = G.alternatesEntries(repo);
  assert.strictEqual(got.length, 1);
  assert.strictEqual(got[0].target, null);
});

test("alternatesEntries treats a dangling junction as not a folder that exists", { skip: process.platform !== "win32" }, () => {
  const repo = fresh("alt-jx");
  const info = path.join(repo, ".git", "objects", "info");
  fs.mkdirSync(info, { recursive: true });
  const dest = path.join(repo, "dest");
  fs.mkdirSync(dest);
  const jx = path.join(repo, "jx");
  fs.symlinkSync(dest, jx, "junction");
  fs.writeFileSync(path.join(info, "alternates"), fwd(jx) + "\n");
  assert.strictEqual(G.alternatesEntries(repo)[0].target, fwd(jx), "a live junction resolves");
  fs.rmdirSync(dest);
  assert.strictEqual(G.alternatesEntries(repo)[0].target, null, "a dangling junction does not");
});

test("alternatesEntries reads an entry byte for byte as git does: nothing trimmed, only a newline ends an entry", { skip: process.platform !== "win32" }, () => {
  const repo = fresh("alt-raw");
  const info = path.join(repo, ".git", "objects", "info");
  fs.mkdirSync(info, { recursive: true });
  const dest = path.join(repo, "dest", "objects");
  fs.mkdirSync(dest, { recursive: true });
  const jx = path.join(repo, "jx");
  fs.symlinkSync(path.join(repo, "dest"), jx, "junction");
  const alt = path.join(info, "alternates");
  const at = (text) => G.alternatesEntries(repo).map((x) => x.target);
  fs.writeFileSync(alt, " ../../jx/objects\n");
  assert.deepStrictEqual(at(), [null], "a leading space is part of the name, so the trimmed spelling is not what git reads");
  fs.writeFileSync(alt, "../../jx/objects\r\n");
  assert.deepStrictEqual(at(), [null], "a carriage return stays part of the name");
  fs.writeFileSync(alt, "../../jx/objects\n");
  assert.deepStrictEqual(at(), [fwd(path.join(repo, "jx", "objects"))]);
  fs.writeFileSync(alt, '"../../jx/objects" trailing\n');
  assert.deepStrictEqual(at(), [fwd(path.join(repo, "jx", "objects"))], "text after a closing quote is ignored");
  fs.writeFileSync(alt, ' "../../jx/objects"\n');
  assert.deepStrictEqual(at(), [null], "a quote after a space is not a quoted entry");
  fs.writeFileSync(alt, "../../jx/objects\n");
  fs.rmSync(dest, { recursive: true });
  fs.rmdirSync(path.join(repo, "dest"));
  assert.deepStrictEqual(at(), [null], "a dangling junction is not a folder");
  fs.writeFileSync(alt, " ../../jx/objects\n");
  assert.deepStrictEqual(at(), [null]);
});
