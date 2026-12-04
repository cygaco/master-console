"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const tp = require("./test-places");
const { inspect, planId } = require("./inspect");
const { resolvePlaces } = require("./places");
const { fwd, dataName } = require("./paths");

const guard = tp.leakGuard();
const iso = tp.isolate();
test.after(() => { iso.restore(); guard.check(); });

const WIN = { skip: process.platform !== "win32" && "the move is proven on Windows only" };
let n = 0;
const fresh = (label) => path.join(fs.realpathSync.native(iso.root), `${label}-${++n}`);
const places = () => resolvePlaces({ flags: { records: path.join(iso.root, "records") }, env: iso.env, homedir: iso.dirs.home });
const noProcs = () => ({ names: [] });
const fakeJournal = (list = []) => ({ unfinished: () => list });
const fakeRegistry = (products = {}) => ({ load: () => ({ products }) });

function world({ remote = false } = {}) {
  const parent = fresh("work");
  fs.mkdirSync(parent);
  const from = tp.makeRepo(path.join(parent, "proj"));
  const to = path.join(parent, "moved");
  if (remote) {
    const bare = tp.makeBare(path.join(fresh("host"), "github.com", "o", "r.git"));
    tp.g(from, "remote", "add", "origin", bare);
    tp.g(from, "push", "-q", "-u", "origin", "main");
  }
  return { parent, from, to };
}
const REMOVAL = /worktree\s+(remove|prune)|Remove-Item|\b(rm|rmdir|del)\s+[-"'A-Za-z/\\:]/i;
const run = (w, extra = {}) => {
  const plan = inspect({ from: w.from, to: w.to, places: places(), registry: fakeRegistry(), journal: fakeJournal(), processes: noProcs, ...extra });
  assert.ok(!REMOVAL.test(JSON.stringify([plan.blockers, plan.offers, plan.notes])), "a printed line aims a removal at a work folder");
  return plan;
};
const codes = (plan) => plan.blockers.map((b) => b.code);

test("off Windows the plan is one NOT_WINDOWS blocker and nothing is read", () => {
  const plan = inspect({ from: path.join(iso.root, "absent"), to: path.join(iso.root, "absent2"), places: places(), registry: fakeRegistry(), journal: fakeJournal(), platform: "linux" });
  assert.deepStrictEqual(codes(plan), ["NOT_WINDOWS"]);
  assert.match(plan.blockers[0].text, /Windows only/);
  assert.strictEqual(plan.git, null);
});

test("a clean project has no blockers and a full plan", WIN, () => {
  const w = world({ remote: true });
  const plan = run(w);
  assert.deepStrictEqual(plan.blockers, []);
  assert.strictEqual(plan.version, 1);
  assert.strictEqual(plan.from, fwd(w.from));
  assert.strictEqual(plan.to, fwd(w.to));
  assert.strictEqual(plan.git.remotes[0].answered, true);
  assert.strictEqual(plan.git.remotes[0].visibility, "unknown", "no host asked");
  assert.deepStrictEqual(plan.git.remotes[0].triggers, { deployments: null, pushWorkflows: null });
  assert.strictEqual(plan.claude.dataFrom.endsWith(dataName(w.from)), true);
  assert.deepStrictEqual(plan.worktrees, { inside: [], outside: [], missing: [] });
});

test("inspect writes nothing: the whole temp world hashes the same before and after", WIN, () => {
  const w = world({ remote: true });
  fs.writeFileSync(path.join(w.from, "a.txt"), "dirty\n");
  fs.writeFileSync(path.join(w.from, "loose.txt"), "x\n");
  tp.g(w.from, "worktree", "add", "-q", "-b", "wt", path.join(w.from, ".worktrees", "one"));
  fs.mkdirSync(path.join(iso.dirs.claude, "projects", dataName(w.from)), { recursive: true });
  fs.writeFileSync(path.join(iso.dirs.claude, "projects", dataName(w.from), "s.jsonl"), "{}\n");
  const before = tp.hashTree(iso.root);
  run(w, { host: { visibility: () => "private", triggers: () => ({ deployments: 0, pushWorkflows: [] }) } });
  assert.strictEqual(tp.hashTree(iso.root), before);
});

test("blockers: not a git project, target exists, target parent missing, other drive", WIN, () => {
  const w = world();
  const plain = path.join(w.parent, "plain");
  fs.mkdirSync(plain);
  assert.deepStrictEqual(codes(inspect({ from: plain, to: w.to, places: places(), registry: fakeRegistry(), journal: fakeJournal(), processes: noProcs })), ["NOT_A_GIT_PROJECT"]);
  fs.mkdirSync(w.to);
  assert.ok(codes(run(w)).includes("TARGET_EXISTS"));
  const w2 = world();
  assert.ok(codes(run({ ...w2, to: path.join(w2.parent, "no-such", "x") })).includes("TARGET_PARENT_MISSING"));
  const other = path.parse(w2.parent).root.toUpperCase().startsWith("Z") ? "Y:/moved" : "Z:/moved";
  assert.ok(codes(run({ ...w2, to: other })).includes("OTHER_DRIVE"));
  assert.ok(codes(run({ ...w2, to: path.join(w2.from, "inner") })).includes("TARGET_EXISTS"), "target inside the project");
});

test("blockers: git busy, window inside the project, unfinished earlier move", WIN, () => {
  const w = world();
  fs.writeFileSync(path.join(w.from, ".git", "MERGE_HEAD"), "x\n");
  assert.ok(codes(run(w)).includes("GIT_BUSY"));
  fs.rmSync(path.join(w.from, ".git", "MERGE_HEAD"));
  const here = process.cwd();
  process.chdir(w.from);
  try { assert.ok(codes(run(w)).includes("CWD_INSIDE")); } finally { process.chdir(here); }
  assert.ok(codes(run(w, { journal: fakeJournal([{ state: "planned" }]) })).includes("UNFINISHED_MOVE"));
  const broken = { unfinished: () => { throw new Error("bad record"); } };
  assert.ok(codes(run(w, { journal: broken })).includes("UNFINISHED_MOVE"));
});

test("blockers: a program in the way (names only) and a scan that could not run", WIN, () => {
  const w = world();
  const hit = run(w, { processes: () => ({ names: ["editor.exe"] }) });
  assert.ok(codes(hit).includes("PROGRAM_IN_THE_WAY"));
  assert.deepStrictEqual(hit.processes, ["editor.exe"]);
  assert.ok(codes(run(w, { processes: () => ({ error: "The check could not run (x)." }) })).includes("PROGRAM_IN_THE_WAY"));
});

test("blockers: records folder, Claude folder and project list inside the project", WIN, () => {
  const w = world();
  const p = resolvePlaces({ flags: { records: path.join(w.from, "records"), claudeDir: path.join(w.from, "c") }, env: { ...iso.env, MC_PORTFOLIO_REGISTRY: path.join(w.from, "reg", "p.json") }, homedir: iso.dirs.home });
  const plan = run(w, { places: p });
  assert.strictEqual(codes(plan).filter((c) => c === "PLACE_INSIDE_PROJECT").length, 3, "records folder, Claude folder, project list");
});

test("blocker: a link (junction) in the project's own name", WIN, (t) => {
  const w = world();
  const real = path.join(w.parent, "real");
  fs.mkdirSync(real);
  const tgt = tp.makeRepo(path.join(real, "p"));
  const link = path.join(w.parent, "lnk");
  try { fs.symlinkSync(real, link, "junction"); } catch (e) { return t.skip("cannot make a junction here: " + e.code); }
  assert.ok(codes(inspect({ from: path.join(link, "p"), to: w.to, places: places(), registry: fakeRegistry(), journal: fakeJournal(), processes: noProcs })).includes("ALIAS"));
  assert.ok(tgt);
});

test("a work-folder record whose folder moved elsewhere is a blocker, with foundAt, and never a prune line", WIN, () => {
  const w = world();
  const wt = path.join(w.from, ".worktrees", "one");
  tp.g(w.from, "worktree", "add", "-q", "-b", "one", wt);
  const elsewhere = path.join(w.parent, "relocated");
  fs.renameSync(wt, elsewhere);
  const plan = run(w);
  assert.ok(codes(plan).includes("WORK_FOLDER_LINK_BROKEN"));
  assert.strictEqual(plan.worktrees.missing.length, 1);
  assert.strictEqual(plan.worktrees.missing[0].foundAt, fwd(elsewhere));
  const all = JSON.stringify([plan.blockers, plan.offers, plan.notes]);
  assert.ok(!/prune/i.test(all), "no prune line");
});

test("a record whose folder is gone for good blocks the move, names the folder and the way out, and never offers a prune line", WIN, () => {
  const w = world();
  const wt = path.join(w.parent, "gone-wt");
  tp.g(w.from, "worktree", "add", "-q", "-b", "gone", wt);
  fs.rmSync(wt, { recursive: true, force: true });
  const plan = run(w);
  assert.deepStrictEqual(codes(plan), ["WORK_FOLDER_GONE"]);
  assert.strictEqual(plan.worktrees.missing.length, 1);
  assert.strictEqual(plan.worktrees.missing[0].foundAt, null);
  const text = plan.blockers[0].text;
  assert.ok(text.includes(fwd(wt)), "names the folder");
  assert.match(text, /worktree list/);
  assert.match(text, /left alone/);
  assert.match(text, /Tell us where the folder is/);
  assert.ok(!/prune/i.test(JSON.stringify([plan.blockers, plan.offers, plan.notes])));
});

test("two missing records, one found and one not: only the one not found keeps blocking, by name", WIN, () => {
  const engine = require("./engine");
  const w = world();
  const a = path.join(w.parent, "wt-a");
  const b = path.join(w.parent, "wt-b");
  tp.g(w.from, "worktree", "add", "-q", "-b", "a", a);
  tp.g(w.from, "worktree", "add", "-q", "-b", "b", b);
  const moved = path.join(w.parent, "wt-a-moved");
  fs.renameSync(a, moved);
  fs.rmSync(b, { recursive: true, force: true });
  const plan = run(w);
  assert.deepStrictEqual(codes(plan).sort(), ["WORK_FOLDER_GONE", "WORK_FOLDER_LINK_BROKEN"]);
  const prepared = engine.prepare(plan);
  assert.deepStrictEqual(codes(prepared), ["WORK_FOLDER_GONE"]);
  assert.ok(prepared.blockers[0].text.includes(fwd(b)), prepared.blockers[0].text);
  assert.ok(!prepared.blockers[0].text.includes(fwd(a)));
});

test("a record of a repo inside the project whose folder is gone blocks too", WIN, () => {
  const w = world();
  const nest = tp.makeRepo(path.join(w.from, "sub", "nested"));
  const out = path.join(w.parent, "wt-nested-gone");
  tp.g(nest, "worktree", "add", "-q", "-b", "ng", out);
  fs.rmSync(out, { recursive: true, force: true });
  const plan = run(w);
  assert.deepStrictEqual(codes(plan), ["WORK_FOLDER_GONE"]);
  assert.ok(plan.blockers[0].text.includes(fwd(out)));
});

test("a work folder recorded through a junction spelling of the project is classified by its real path", WIN, () => {
  const w = world();
  const wt = path.join(w.from, ".worktrees", "in");
  tp.g(w.from, "worktree", "add", "-q", "-b", "in", wt);
  const out = path.join(w.parent, "wt-out");
  tp.g(w.from, "worktree", "add", "-q", "-b", "out", out);
  const jx = path.join(fresh("jx"));
  fs.symlinkSync(w.parent, jx, "junction");
  const adminGitdir = path.join(w.from, ".git", "worktrees", "in", "gitdir");
  fs.writeFileSync(adminGitdir, fwd(path.join(jx, "proj", ".worktrees", "in", ".git")) + "\n");
  const plan = run(w);
  assert.deepStrictEqual(codes(plan), [], JSON.stringify(plan.blockers));
  assert.deepStrictEqual(plan.worktrees.inside.map((r) => r.recPath), [fwd(wt)]);
  assert.deepStrictEqual(plan.worktrees.outside.map((r) => r.recPath), [fwd(out)]);
});

test("git that refuses to read the project blocks with one plain line, never an empty list", WIN, () => {
  const w = world();
  fs.writeFileSync(path.join(w.from, ".git", "index"), "not an index");
  const plan = run(w);
  const b = plan.blockers.find((x) => x.code === "GIT_UNREADABLE");
  assert.ok(b, JSON.stringify(plan.blockers));
  assert.match(b.text, /^Git could not read which files have unsaved changes \(.+\)\./);
  assert.deepStrictEqual(plan.git.dirty, []);
  assert.ok(plan.git.unreadable.length >= 1);
});

test("a relative alternates entry that leaves the project blocks the move; one that stays inside does not", WIN, () => {
  const w = world();
  fs.mkdirSync(path.join(w.parent, "store", "objects"), { recursive: true });
  const alt = path.join(w.from, ".git", "objects", "info", "alternates");
  fs.mkdirSync(path.dirname(alt), { recursive: true });
  fs.mkdirSync(path.join(w.from, ".git", "pack-inside"), { recursive: true });
  fs.writeFileSync(alt, "../pack-inside\n");
  assert.deepStrictEqual(codes(run(w)), []);
  fs.writeFileSync(alt, "../../../store/objects\n");
  const plan = run(w);
  assert.deepStrictEqual(codes(plan), ["ALTERNATES_RELATIVE"]);
  assert.ok(plan.blockers[0].text.includes("../../../store/objects") && plan.blockers[0].text.includes(fwd(alt)));
  fs.writeFileSync(alt, "");
  const nest = tp.makeRepo(path.join(w.from, "sub", "nested"));
  const nalt = path.join(nest, ".git", "objects", "info", "alternates");
  fs.mkdirSync(path.dirname(nalt), { recursive: true });
  fs.writeFileSync(nalt, "../../../../../../../store/objects\n");
  assert.deepStrictEqual(codes(run(w)), ["ALTERNATES_RELATIVE"]);
});

test("work folders inside and outside are counted; another project's folder three levels down is found", WIN, () => {
  const w = world();
  tp.g(w.from, "worktree", "add", "-q", "-b", "in", path.join(w.from, ".worktrees", "in"));
  tp.g(w.from, "worktree", "add", "-q", "-b", "out", path.join(w.parent, "out-wt"));
  const other = tp.makeRepo(fresh("other"));
  const deep = path.join(w.from, "runtime", "p", "wt-deep");
  fs.mkdirSync(path.dirname(deep), { recursive: true });
  tp.g(other, "worktree", "add", "-q", "-b", "deep", deep);
  const plan = run(w);
  assert.strictEqual(plan.worktrees.inside.length, 1);
  assert.strictEqual(plan.worktrees.outside.length, 1);
  assert.strictEqual(plan.foreign.length, 1);
  assert.strictEqual(plan.foreign[0].folder, fwd(deep));
  assert.deepStrictEqual(codes(plan), []);
  fs.writeFileSync(path.join(plan.foreign[0].adminDir, "gitdir"), path.join(w.parent, "somewhere", ".git") + "\n");
  assert.ok(codes(run(w)).includes("WORK_FOLDER_LINK_BROKEN"));
});

test("offers: save-as-is for tracked changes; backup only when the host says private", WIN, () => {
  const w = world({ remote: true });
  fs.writeFileSync(path.join(w.from, "a.txt"), "two\n");
  tp.g(w.from, "commit", "-q", "-am", "only here");
  fs.writeFileSync(path.join(w.from, "a.txt"), "three\n");
  const unknown = run(w);
  assert.deepStrictEqual(unknown.offers.map((o) => o.code), ["SAVE_AS_IS"]);
  assert.ok(unknown.notes.some((t) => /private/.test(t)), "says why no backup is offered");
  const priv = run(w, { host: { visibility: () => "private", triggers: () => ({ deployments: 2, pushWorkflows: ["ci"] }) } });
  assert.deepStrictEqual(priv.offers.map((o) => o.code).sort(), ["BACKUP_PUSH", "SAVE_AS_IS"]);
  assert.strictEqual(priv.git.remotes[0].visibility, "private");
  assert.deepStrictEqual(priv.git.remotes[0].triggers, { deployments: 2, pushWorkflows: ["ci"] });
  const pub = run(w, { host: { visibility: () => "public", triggers: () => ({ deployments: null, pushWorkflows: null }) } });
  assert.ok(!pub.offers.some((o) => o.code === "BACKUP_PUSH"));
  const boom = run(w, { host: { visibility: () => { throw new Error("no gh"); }, triggers: () => { throw new Error("no gh"); } } });
  assert.strictEqual(boom.git.remotes[0].visibility, "unknown");
});

test("install record, manifest source, products inside the project, registry entry, Claude data", WIN, () => {
  const w = world();
  fs.mkdirSync(path.join(w.from, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(w.from, ".claude", "framework-installed.json"), JSON.stringify({ target: fwd(w.from), other: "x" }));
  fs.writeFileSync(path.join(w.from, ".claude", "manifest.json"), JSON.stringify({ mc: { source: fwd(w.from) + "/src" } }));
  const prod = path.join(w.parent, "product");
  fs.mkdirSync(path.join(prod, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(prod, ".claude", "framework-installed.json"), JSON.stringify({ source: fwd(w.from) }));
  const stranger = path.join(w.parent, "stranger");
  fs.mkdirSync(path.join(stranger, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(stranger, ".claude", "framework-installed.json"), JSON.stringify({ source: "C:/elsewhere/x" }));
  const data = path.join(iso.dirs.claude, "projects", dataName(w.from));
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, "a.jsonl"), "12345");
  fs.writeFileSync(path.join(iso.dirs.claude, ".claude.json"), JSON.stringify({ projects: { [w.from.replace(/\//g, "\\")]: { allowedTools: [], mcpServers: {} } } }));
  fs.writeFileSync(path.join(iso.dirs.codex, "config.toml"), `[projects.'${w.from}']\ntrust = "x"\n`);
  const reg = fakeRegistry({ me: { repo_path: w.from }, prod: { repo_path: prod }, stranger: { repo_path: stranger } });
  const plan = run(w, { registry: reg });
  assert.deepStrictEqual(plan.installRecord, { file: fwd(path.join(w.from, ".claude", "framework-installed.json")), fields: [{ name: "target", old: fwd(w.from), new: fwd(w.to) }] });
  assert.deepStrictEqual(plan.manifestSource, { file: fwd(path.join(w.from, ".claude", "manifest.json")), old: fwd(w.from) + "/src", new: fwd(w.to) + "/src" });
  assert.deepStrictEqual(plan.products.map((p) => p.slug), ["prod"]);
  assert.strictEqual(plan.slug, "me");
  assert.strictEqual(plan.registry.slug, "me");
  assert.strictEqual(plan.claude.exists, true);
  assert.strictEqual(plan.claude.files, 1);
  assert.strictEqual(plan.claude.bytes, 5);
  assert.deepStrictEqual(plan.claude.entryFieldNames, ["allowedTools", "mcpServers"]);
  assert.strictEqual(plan.claude.codexEntries, 1);
  assert.ok(!JSON.stringify(plan.claude).includes("trust"), "names and counts only");
});

test("an existing Claude history folder at the new place is a blocker (no merge)", WIN, () => {
  const w = world();
  fs.mkdirSync(path.join(iso.dirs.claude, "projects", dataName(w.to)), { recursive: true });
  assert.ok(codes(run(w)).includes("TARGET_EXISTS"));
});

test("planId is stable, ignores the last-fetch time, and changes when the plan changes", WIN, () => {
  const w = world({ remote: true });
  const a = run(w);
  const b = run(w);
  assert.strictEqual(planId(a), planId(b));
  assert.match(planId(a), /^[0-9a-f]{64}$/);
  tp.g(w.from, "fetch", "-q", "origin");
  assert.strictEqual(planId(run(w)), planId(a), "fetch time is not part of it");
  fs.writeFileSync(path.join(w.from, "a.txt"), "changed\n");
  assert.notStrictEqual(planId(run(w)), planId(a));
});

test("a recorded work folder whose own link names another repository is a blocker and is not touched", WIN, () => {
  const w = world();
  const wt = path.join(w.parent, "wt-theirs");
  tp.g(w.from, "worktree", "add", "-q", wt, "-b", "theirs");
  const other = tp.makeRepo(path.join(w.parent, "someone-else"));
  tp.g(other, "worktree", "add", "-q", path.join(w.parent, "wt-of-someone-else"), "-b", "se");
  fs.copyFileSync(path.join(w.parent, "wt-of-someone-else", ".git"), path.join(wt, ".git"));
  const before = fs.readFileSync(path.join(wt, ".git"));
  const plan = run(w);
  assert.ok(codes(plan).includes("WORK_FOLDER_NOT_OURS"), JSON.stringify(plan.blockers));
  assert.match(plan.blockers.find((b) => b.code === "WORK_FOLDER_NOT_OURS").text, /does not point back here/);
  assert.ok(fs.readFileSync(path.join(wt, ".git")).equals(before));
});

test("repos nested inside the project are listed with their records; a work folder of theirs that links elsewhere blocks", WIN, () => {
  const w = world();
  const nest = tp.makeRepo(path.join(w.from, "sub", "nested"));
  const out = path.join(w.parent, "wt-nested-out");
  tp.g(nest, "worktree", "add", "-q", out, "-b", "nw");
  const plan = run(w);
  assert.deepStrictEqual(plan.blockers, []);
  assert.deepStrictEqual(plan.nested.map((x) => x.repo), [fwd(nest)]);
  assert.deepStrictEqual(plan.nested[0].records.map((r) => r.recPath), [fwd(out)]);
  const other = tp.makeRepo(path.join(w.parent, "someone-else"));
  tp.g(other, "worktree", "add", "-q", path.join(w.parent, "wt-of-someone-else"), "-b", "se");
  fs.copyFileSync(path.join(w.parent, "wt-of-someone-else", ".git"), path.join(out, ".git"));
  assert.ok(codes(run(w)).includes("WORK_FOLDER_NOT_OURS"));
});

test("when the nested-repo search hits its depth bound the plan says so", WIN, () => {
  const w = world();
  let d = w.from;
  for (let i = 0; i < 10; i++) d = path.join(d, `l${i}`);
  fs.mkdirSync(d, { recursive: true });
  const plan = run(w);
  assert.ok(plan.notes.some((t) => /down to 8 levels/.test(t)), JSON.stringify(plan.notes));
});
