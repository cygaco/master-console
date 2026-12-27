"use strict";
const test = require("node:test");
const assert = require("node:assert");
const WIN = { skip: process.platform !== "win32" && "the move is proven on Windows only" };
const fs = require("fs");
const path = require("path");
const tp = require("./test-places");
const P = require("./push");
const { MoveRefusal } = require("./paths");
const B = require("../move-backup");
const H = require("./host");

const guard = tp.leakGuard();
const iso = tp.isolate();
test.after(() => { iso.restore(); guard.check(); });

let n = 0;
const fresh = (label) => path.join(iso.root, `${label}-${++n}`);
const DAY = new Date(Date.UTC(2031, 0, 2, 3, 4, 5));
const URL = "https://github.com/o/r.git";

function world({ extraBranches = [], stash = true } = {}) {
  const repo = tp.makeRepo(fresh("proj"));
  const bare = tp.makeBare(fresh("bare"));
  tp.g(repo, "remote", "add", "origin", bare);
  tp.g(repo, "push", "-q", "origin", "main");
  tp.g(repo, "checkout", "-q", "-b", "feature/one");
  fs.writeFileSync(path.join(repo, "b.txt"), "b\n");
  tp.g(repo, "add", "b.txt");
  tp.g(repo, "commit", "-q", "-m", "second");
  tp.g(repo, "branch", "a+b");
  for (const b of extraBranches) tp.g(repo, "update-ref", `refs/heads/${b}`, "HEAD");
  tp.g(repo, "checkout", "-q", "main");
  if (stash) {
    fs.writeFileSync(path.join(repo, "a.txt"), "changed\n");
    tp.g(repo, "stash", "push", "-q");
  }
  return { repo, bare };
}
const heads = (bare) => tp.g(bare, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads");
const backupRefs = (bare) => tp.g(bare, "for-each-ref", "--format=%(refname) %(objectname)", "refs/backup").split("\n").filter(Boolean);

test("plan: full ref names, commit ids as sources, stashes by id, no refspec starts with a plus", () => {
  const { repo } = world();
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  assert.strictEqual(plan.area, "refs/backup/20310102");
  assert.strictEqual(plan.stashes, 1);
  const dests = plan.items.map((i) => i.dest).sort();
  assert.deepStrictEqual(dests, [
    `refs/backup/20310102/encoded/${Buffer.from("a+b").toString("hex")}`,
    "refs/backup/20310102/heads/feature/one",
    "refs/backup/20310102/heads/main",
    "refs/backup/20310102/stash/0",
  ]);
  for (const spec of plan.refspecs) {
    assert.ok(!spec.startsWith("+"), spec);
    assert.match(spec, /^[0-9a-f]{40,64}:refs\/backup\//);
  }
  const stashId = tp.g(repo, "rev-parse", "stash@{0}");
  assert.strictEqual(plan.items.find((i) => i.kind === "stash").sha, stashId);
});

test("plan: a name that starts with a dash or that git cannot use is skipped with a reason, never pushed", () => {
  const { repo } = world({ extraBranches: ["-x"], stash: false });
  let lock = true;
  try { tp.g(repo, "update-ref", "refs/heads/odd.lock", "HEAD"); } catch (e) { lock = false; }
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  assert.ok(plan.skipped.some((s) => s.name === "-x" && /dash/.test(s.reason)));
  assert.ok(!plan.items.some((i) => i.name === "-x"));
  assert.ok(!plan.items.some((i) => i.name.endsWith(".lock")));
  if (lock) assert.ok(plan.skipped.some((s) => s.name === "odd.lock"));
  for (const spec of plan.refspecs) assert.ok(!spec.includes(":-") && !spec.startsWith("-"));
});

test("plan: an unusual but valid name is carried safely as one plain refspec", () => {
  const { repo } = world({ extraBranches: ["caf\u00e9/\u00fcber", "x#1", "with'quote"], stash: false });
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  for (const name of ["caf\u00e9/\u00fcber", "x#1", "with'quote"]) assert.ok(plan.items.some((i) => i.name === name), name);
});

test("plan: a remote that does not answer, or a remote named with a dash, is refused", () => {
  const { repo } = world();
  tp.g(repo, "remote", "add", "gone", path.join(iso.root, "nowhere-at-all"));
  assert.throws(() => P.planBackup(repo, { remote: "gone", now: DAY }), MoveRefusal);
  assert.throws(() => P.planBackup(repo, { remote: "--upload-pack=x", now: DAY }), MoveRefusal);
});

test("private: pushes into the backup area only; no ordinary branch on the remote changes; listing matches", () => {
  const { repo, bare } = world();
  const before = heads(bare);
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  const res = P.runBackup(plan, { visibility: "private" });
  assert.strictEqual(res.pushed, true);
  assert.deepStrictEqual(res.differences, []);
  assert.deepStrictEqual(res.notes, []);
  assert.strictEqual(heads(bare), before);
  const refs = backupRefs(bare);
  assert.strictEqual(refs.length, 4);
  assert.ok(refs.every((r) => r.startsWith("refs/backup/20310102/")));
  const want = tp.g(repo, "rev-parse", "feature/one");
  assert.ok(refs.includes(`refs/backup/20310102/heads/feature/one ${want}`));
  assert.ok(refs.includes(`refs/backup/20310102/stash/0 ${tp.g(repo, "rev-parse", "stash@{0}")}`));
});

test("a difference between the remote's listing and this computer is reported", () => {
  const { repo, bare } = world({ stash: false });
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  plan.items[0].sha = "0".repeat(40);
  const res = P.runBackup(plan, { visibility: "private" });
  assert.ok(res.differences.some((d) => /Different on GitHub/.test(d)));
  assert.ok(backupRefs(bare).length >= 1);
});

test("public and unknown never push, whatever the plan holds", () => {
  for (const vis of ["public", "unknown", undefined, "PRIVATE", "internal"]) {
    const { repo, bare } = world();
    const plan = P.planBackup(repo, { remote: "origin", now: DAY });
    const res = P.runBackup(plan, { visibility: vis });
    assert.strictEqual(res.pushed, false, String(vis));
    assert.deepStrictEqual(backupRefs(bare), [], String(vis));
  }
});

test("an area that already exists on the remote is never overwritten: the time-suffixed name is used", () => {
  const { repo, bare } = world({ stash: false });
  const first = P.planBackup(repo, { remote: "origin", now: DAY });
  P.runBackup(first, { visibility: "private" });
  const old = backupRefs(bare);
  fs.writeFileSync(path.join(repo, "c.txt"), "c\n");
  tp.g(repo, "add", "c.txt");
  tp.g(repo, "commit", "-q", "-m", "third");
  const second = P.planBackup(repo, { remote: "origin", now: DAY });
  assert.strictEqual(second.area, "refs/backup/20310102-030405");
  P.runBackup(second, { visibility: "private" });
  const all = backupRefs(bare);
  for (const r of old) assert.ok(all.includes(r), `kept ${r}`);
  assert.ok(all.some((r) => r.startsWith("refs/backup/20310102-030405/heads/main")));
});

test("a tampered refspec (a plus, or a target outside the backup area) is refused before any push", () => {
  const { repo, bare } = world({ stash: false });
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  const sha = plan.items[0].sha;
  for (const bad of [`+${sha}:refs/backup/x/heads/m`, `${sha}:refs/heads/main`]) {
    assert.throws(() => P.runBackup({ ...plan, refspecs: [bad] }, { visibility: "private" }), /backup area/);
  }
  assert.deepStrictEqual(backupRefs(bare), []);
});

test("many items go up in several pushes", () => {
  const { repo, bare } = world({ extraBranches: Array.from({ length: 95 }, (_, i) => `bulk/${i}`), stash: false });
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  const res = P.runBackup(plan, { visibility: "private" });
  assert.deepStrictEqual(res.differences, []);
  assert.strictEqual(backupRefs(bare).length, 98);
});

test("restore and remove lines are text only; the code never forces, mirrors or pushes a branch", () => {
  const { repo } = world();
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  assert.ok(P.restoreLines(plan).every((l) => l.includes("refs/backup/20310102") || l.includes("FETCH_HEAD")));
  const rm = P.removeLines(plan);
  assert.strictEqual(rm.length, plan.items.length);
  assert.ok(rm.every((l) => /^git push origin --delete refs\/backup\/20310102\//.test(l)));
  for (const f of ["move/push.js", "move-backup.js"]) {
    const src = fs.readFileSync(path.join(__dirname, "..", f), "utf8").replace(/\/\/.*$/gm, "").replace(/^.*"get-url".*$/gm, "");
    assert.ok(!/["'](--force|--force-with-lease|--mirror|--all|--tags|-f)["']/.test(src), f);
    assert.ok(!/[`"']\+(\$\{|")/.test(src.replace(/startsWith\("\+"\)/g, "")), f);
  }
});

let stubRepos = {};
const slash = (p) => String(p).split("\\").join("/");
const parseStub = (u) => stubRepos[slash(u)] || H.parseGithub(u);
const hostWith = (vis, trig = { deployments: 100, pushWorkflows: ["ci"] }) => ({
  parseGithub: parseStub,
  visibilityDetail: () => ({ visibility: vis, reason: vis === "unknown" ? "the GitHub command line tool (gh) is not installed" : null }),
  triggers: () => trig,
});
function cliWorld() {
  const w = world();
  stubRepos = { [slash(tp.g(w.repo, "remote", "get-url", "origin"))]: { owner: "o", repo: "r" } };
  return w;
}

test("command: dry run says private first, what goes where, what it sets off, and gives the apply line; writes nothing", WIN, () => {
  const { repo, bare } = cliWorld();
  const before = tp.hashTree(repo);
  const r = B.run([repo], { host: hostWith("private"), now: DAY });
  assert.strictEqual(r.code, 0);
  assert.match(r.out[0], /^The GitHub copy is private\./);
  const text = r.out.join("\n");
  assert.match(text, /3 branches and 1 stash/);
  assert.match(text, /refs\/backup\/20310102/);
  assert.match(text, /deployments recorded for this repository: 100/);
  assert.match(text, /ci\./);
  assert.match(text, /not a branch/);
  assert.match(text, /Webhooks were not checked/);
  assert.match(text, /--apply --plan [0-9a-f]{16}/);
  assert.strictEqual(tp.hashTree(repo), before);
  assert.deepStrictEqual(backupRefs(bare), []);
});

test("command: apply needs the same plan id; a changed repository refuses and pushes nothing", WIN, () => {
  const { repo, bare } = cliWorld();
  const dry = B.run([repo], { host: hostWith("private"), now: DAY });
  const id = /Plan id: ([0-9a-f]{16})/.exec(dry.out.join("\n"))[1];
  assert.strictEqual(B.run([repo, "--apply"], { host: hostWith("private"), now: DAY }).code, 2);
  const wrong = B.run([repo, "--apply", "--plan", "deadbeefdeadbeef"], { host: hostWith("private"), now: DAY });
  assert.strictEqual(wrong.code, 1);
  assert.deepStrictEqual(backupRefs(bare), []);
  const done = B.run([repo, "--apply", "--plan", id], { host: hostWith("private"), now: DAY });
  assert.strictEqual(done.code, 0, done.out.join("\n"));
  assert.match(done.out.join("\n"), /Done: 3 branches and 1 stash/);
  assert.strictEqual(backupRefs(bare).length, 4);
  tp.g(repo, "branch", "later");
  assert.strictEqual(B.run([repo, "--apply", "--plan", id], { host: hostWith("private"), now: DAY }).code, 1);
});

test("command: public and unknown refuse with one plain line naming the ordinary push for the person; nothing is pushed", WIN, () => {
  for (const vis of ["public", "unknown"]) {
    const { repo, bare } = cliWorld();
    const r = B.run([repo], { host: hostWith(vis), now: DAY });
    assert.strictEqual(r.code, 1);
    assert.match(r.out[0], new RegExp(`^The GitHub copy is ${vis}`));
    assert.match(r.out.join("\n"), /type it yourself: git -C ".*" push origin main/);
    assert.match(r.out.join("\n"), /deployments recorded: 100/);
    const applied = B.run([repo, "--apply", "--plan", "deadbeefdeadbeef"], { host: hostWith(vis), now: DAY });
    assert.strictEqual(applied.code, 1);
    assert.deepStrictEqual(backupRefs(bare), []);
  }
});

test("command: not on Windows it refuses first, with the Windows-only line", () => {
  const { repo } = world();
  const off = B.run([repo], { platform: "linux", host: hostWith("private") });
  assert.strictEqual(off.code, 1);
  assert.match(off.out[0], /Windows only/);
});

test("command: not on Windows it refuses first; no GitHub remote refuses; usage errors exit 2", WIN, () => {
  const { repo } = world();
  const none = B.run([repo], { host: hostWith("private"), now: DAY });
  assert.strictEqual(none.code, 1);
  assert.match(none.out[0], /No GitHub copy/);
  assert.strictEqual(B.run([], { host: hostWith("private") }).code, 2);
  assert.strictEqual(B.run([repo, "--force"], { host: hostWith("private") }).code, 2);
});

const allRefs = (bare) => tp.g(bare, "for-each-ref", "--format=%(refname) %(objectname)").split("\n").filter(Boolean);
const outsideBackup = (bare) => allRefs(bare).filter((l) => !l.startsWith("refs/backup/")).join("\n");

test("destination: a push address that differs from the fetch address is the one used and checked", () => {
  const { repo, bare } = world({ stash: false });
  const other = tp.makeBare(fresh("other"));
  tp.g(repo, "config", "remote.origin.pushurl", other);
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  assert.strictEqual(slash(plan.url), slash(other));
  const res = P.runBackup(plan, { visibility: "private" });
  assert.deepStrictEqual(res.differences, []);
  assert.deepStrictEqual(res.notes, []);
  assert.strictEqual(backupRefs(other).length, 3);
  assert.deepStrictEqual(backupRefs(bare), []);
});

test("destination: a rewrite setting is applied before the address is used, and the push goes to the rewritten address", () => {
  const { repo, bare } = world({ stash: false });
  const other = tp.makeBare(fresh("other"));
  tp.g(repo, "config", "remote.origin.url", "https://x.test/o/r.git");
  tp.g(repo, "config", `url.${slash(other)}.pushInsteadOf`, "https://x.test/o/r.git");
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  assert.strictEqual(slash(plan.url), slash(other));
  P.runBackup(plan, { visibility: "private" });
  assert.strictEqual(backupRefs(other).length, 3);
  assert.deepStrictEqual(backupRefs(bare), []);
});

test("destination: more than one push address is refused; so is an address a second rewrite would change again", () => {
  const { repo } = world({ stash: false });
  const two = tp.makeBare(fresh("two"));
  tp.g(repo, "config", "--add", "remote.origin.url", two);
  assert.throws(() => P.planBackup(repo, { remote: "origin", now: DAY }), /more than one address/);
  const { repo: chained } = world({ stash: false });
  tp.g(chained, "config", "remote.origin.url", "https://a.test/o/r.git");
  tp.g(chained, "config", "url.https://b.test/.pushInsteadOf", "https://a.test/");
  tp.g(chained, "config", "url.https://c.test/.pushInsteadOf", "https://b.test/");
  assert.throws(() => P.planBackup(chained, { remote: "origin", now: DAY }), /rewrite setting/);
});

test("command: a push address in another repository, two addresses, or a rewrite to another owner are refused; nothing is pushed", WIN, () => {
  const cases = {
    pushurl: (w) => {
      const other = tp.makeBare(fresh("other"));
      tp.g(w.repo, "config", "remote.origin.pushurl", other);
      stubRepos[slash(other)] = { owner: "x", repo: "y" };
      return [other, /different repository/];
    },
    "two urls": (w) => {
      const other = tp.makeBare(fresh("other"));
      tp.g(w.repo, "config", "--add", "remote.origin.url", other);
      return [other, /more than one address/];
    },
  };
  for (const [label, setup] of Object.entries(cases)) {
    const w = cliWorld();
    const [other, want] = setup(w);
    const dry = B.run([w.repo], { host: hostWith("private"), now: DAY });
    assert.strictEqual(dry.code, 1, label);
    assert.match(dry.out.join("\n"), want, label);
    assert.ok(!/^The GitHub copy is/.test(dry.out[0]), label);
    const applied = B.run([w.repo, "--apply", "--plan", "deadbeefdeadbeef"], { host: hostWith("private"), now: DAY });
    assert.strictEqual(applied.code, 1, label);
    assert.deepStrictEqual(backupRefs(w.bare), [], label);
    assert.deepStrictEqual(backupRefs(other), [], label);
  }
  stubRepos = {};
  const w = world({ stash: false });
  tp.g(w.repo, "config", "remote.origin.url", "https://github.com/o/r.git");
  tp.g(w.repo, "config", "url.https://github.com/evil/.pushInsteadOf", "https://github.com/o/");
  const r = B.run([w.repo], { host: hostWith("private"), now: DAY });
  assert.strictEqual(r.code, 1);
  assert.match(r.out.join("\n"), /different repository/);
});

test("command: the same repository under another spelling and case is accepted as the same destination", () => {
  const parse = H.parseGithub;
  assert.strictEqual(B.destinationProblem({ url: "https://github.com/O/R.git", pushUrls: ["git@github.com:o/r.git"] }, parse), null);
  assert.match(B.destinationProblem({ url: "https://github.com/o/r.git", pushUrls: ["git@github.com:o/s.git"] }, parse), /different repository/);
  assert.match(B.destinationProblem({ url: "https://github.com/o/r.git", pushUrls: ["https://example.org/o/r.git"] }, parse), /not go to a GitHub/);
  assert.strictEqual(H.sameRepo("https://github.com/O/r", "git@github.com:o/R.git"), true);
  assert.strictEqual(H.canonicalUrl("https://user:git@github.com/o/r"), "https://github.com/o/r.git");
  assert.strictEqual(H.canonicalUrl("https://example.org/o/r"), null);
  assert.strictEqual(H.canonicalUrl("https://git@github.com/o/r"), "https://github.com/o/r.git");
});

test("push settings: followTags and submodule recursion in the person's configuration send no tag and change nothing outside the backup area", () => {
  const { repo, bare } = world({ stash: false });
  tp.g(repo, "config", "push.followTags", "true");
  tp.g(repo, "config", "push.recurseSubmodules", "on-demand");
  tp.g(repo, "config", "submodule.recurse", "true");
  tp.g(repo, "tag", "-a", "v1", "-m", "release", "feature/one");
  tp.g(repo, "tag", "-a", "v0", "-m", "release", "main");
  const before = outsideBackup(bare);
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  const res = P.runBackup(plan, { visibility: "private" });
  assert.deepStrictEqual(res.differences, []);
  assert.deepStrictEqual(res.notes, []);
  assert.strictEqual(tp.g(bare, "for-each-ref", "refs/tags"), "");
  assert.strictEqual(outsideBackup(bare), before);
  assert.strictEqual(backupRefs(bare).length, 3);
  const src = fs.readFileSync(path.join(__dirname, "push.js"), "utf8");
  for (const flag of ["--no-follow-tags", "--recurse-submodules=no", "push.followTags=false"]) assert.ok(src.includes(flag), flag);
});

const ODD = ["a;b", "$(x)", "`x`", "x|y"];
const SAFE_WORDS = /^[A-Za-z0-9._/-]+$/;

function oddWorld() {
  const w = world({ stash: false });
  const made = [];
  for (const name of ODD) {
    try {
      tp.g(w.repo, "update-ref", `refs/heads/${name}`, "HEAD");
      made.push(name);
    } catch (e) { }
  }
  return { ...w, made };
}

test("unsafe names: backed up under an encoded reference; no printed line carries the raw name", () => {
  const { repo, made } = oddWorld();
  assert.ok(made.length >= 3, `created ${made.join(" ")}`);
  const plan = P.planBackup(repo, { remote: "origin", now: DAY, display: "origin" });
  for (const name of made) {
    const it = plan.items.find((i) => i.name === name);
    assert.ok(it && it.encoded, name);
    assert.strictEqual(it.dest, `refs/backup/20310102/encoded/${Buffer.from(name).toString("hex")}`);
  }
  const lines = [...P.restoreLines(plan), ...P.removeLines(plan)];
  for (const l of lines) for (const name of made) assert.ok(!l.includes(name), `${name} in ${l}`);
  for (const l of P.removeLines(plan)) assert.ok(l.split(" ").every((w) => SAFE_WORDS.test(w)), l);
  assert.ok(P.restoreLines(plan).some((l) => /encoded/.test(l)));
});

test("unsafe names: a line whose reference is not made of safe characters is dropped, never printed", () => {
  for (const name of ODD) assert.strictEqual(P.isSafeName(name), false, name);
  assert.strictEqual(P.isSafeName("feature/one"), true);
  assert.strictEqual(P.isSafeName("-x"), false);
  const plan = { display: "origin", area: "refs/backup/20310102", items: [{ dest: "refs/backup/20310102/heads/x|y" }, { dest: "refs/backup/20310102/heads/a;b" }, { dest: "refs/backup/20310102/heads/ok" }] };
  assert.deepStrictEqual(P.removeLines(plan), ["git push origin --delete refs/backup/20310102/heads/ok"]);
});

test("unsafe names, command: the dry run and the apply print no raw name; the names are written to a file in the records folder", WIN, () => {
  const { repo, bare, made } = oddWorld();
  const w = (() => {
    stubRepos = { [slash(tp.g(repo, "remote", "get-url", "origin"))]: { owner: "o", repo: "r" } };
    return repo;
  })();
  const records = fresh("records");
  const dry = B.run([w], { host: hostWith("private"), now: DAY, records });
  assert.strictEqual(dry.code, 0, dry.out.join("\n"));
  const id = /Plan id: ([0-9a-f]{16})/.exec(dry.out.join("\n"))[1];
  assert.ok(!fs.existsSync(records));
  const done = B.run([w, "--apply", "--plan", id], { host: hostWith("private"), now: DAY, records });
  assert.strictEqual(done.code, 0, done.out.join("\n"));
  const text = [...dry.out, ...done.out].join("\n");
  for (const name of made) assert.ok(!text.includes(name), name);
  const file = fs.readdirSync(records).find((f) => /^backup-names-/.test(f));
  assert.ok(file);
  const map = fs.readFileSync(path.join(records, file), "utf8");
  for (const name of made) assert.ok(map.includes(`${Buffer.from(name).toString("hex")}\t${JSON.stringify(name)}`), name);
  assert.ok(done.out.some((l) => l.includes(file)));
  const refs = backupRefs(bare);
  for (const name of made) assert.ok(refs.some((r) => r.startsWith(`refs/backup/20310102/encoded/${Buffer.from(name).toString("hex")} `)), name);
});

test("unsafe names, command: an odd current branch or remote name gets no pasteable line; a safe address is printed instead", WIN, () => {
  stubRepos = {};
  const w = world({ stash: false });
  tp.g(w.repo, "remote", "rename", "origin", "a;b");
  tp.g(w.repo, "remote", "set-url", "a;b", "https://github.com/o/r.git");
  const r = B.run([w.repo], { host: hostWith("public"), now: DAY });
  const text = r.out.join("\n");
  assert.ok(!text.includes("a;b"));
  assert.match(text, /type it yourself: git -C ".*" push https:\/\/github\.com\/o\/r\.git main/);
  tp.g(w.repo, "checkout", "-q", "-b", "x$(y)");
  const odd = B.run([w.repo], { host: hostWith("public"), now: DAY });
  assert.ok(!odd.out.join("\n").includes("x$(y)"));
  assert.ok(!/type it yourself: git/.test(odd.out.join("\n")));
  assert.match(odd.out.join("\n"), /No line is printed/);
});

test("a stash listing that fails stops the backup: refused, nothing pushed", () => {
  stubRepos = {};
  const { repo, bare } = world({ stash: true });
  fs.writeFileSync(path.join(repo, ".git", "refs", "stash"), `${"0".repeat(40)}\n`);
  assert.notStrictEqual(require("./git").git(["stash", "list", "--format=%H"], repo).code, 0, "the listing really fails here");
  assert.throws(() => P.planBackup(repo, { remote: "origin", now: DAY }), (e) => e instanceof MoveRefusal && /stashes of this project could not be listed/.test(e.message) && /Nothing was pushed/.test(e.message));
  assert.deepStrictEqual(backupRefs(bare), []);
});

test("a push that GitHub does not accept is reported as not copied, never as pushed", WIN, () => {
  stubRepos = {};
  const { repo, bare } = world({ stash: false });
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  fs.mkdirSync(path.join(bare, "hooks"), { recursive: true });
  fs.writeFileSync(path.join(bare, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n");
  const res = P.runBackup(plan, { visibility: "private" });
  assert.strictEqual(res.pushed, false);
  assert.strictEqual(res.landed, 0);
  assert.ok(res.notes.some((l) => /not copied/.test(l)), res.notes.join("|"));
  assert.ok(!res.notes.concat(res.differences).some((l) => /pushed|copied to/.test(l) && !/not copied/.test(l)));
  assert.deepStrictEqual(backupRefs(bare), []);
});

test("a successful run counts what landed", () => {
  stubRepos = {};
  const { repo } = world({ stash: false });
  const plan = P.planBackup(repo, { remote: "origin", now: DAY });
  const res = P.runBackup(plan, { visibility: "private" });
  assert.deepStrictEqual([res.pushed, res.landed, res.notes, res.differences], [true, plan.items.length, [], []]);
});

test("the command: a failing push ends in NOT AS EXPECTED with the number that landed, exit 3", WIN, () => {
  const { repo, bare } = cliWorld();
  const dry = B.run([repo], { host: hostWith("private"), now: DAY });
  const id = /Plan id: ([0-9a-f]{16})/.exec(dry.out.join("\n"))[1];
  fs.mkdirSync(path.join(bare, "hooks"), { recursive: true });
  fs.writeFileSync(path.join(bare, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n");
  const done = B.run([repo, "--apply", "--plan", id], { host: hostWith("private"), now: DAY, records: fresh("records") });
  assert.strictEqual(done.code, 3);
  const text = done.out.join("\n");
  assert.match(text, /not copied/);
  assert.match(text, /NOT AS EXPECTED: 0 of \d+ items are on GitHub/);
  assert.doesNotMatch(text, /^Done:/m);
});

test("backupTarget: a remote rewritten elsewhere is refused with one plain line", () => {
  stubRepos = {};
  const w = world({ stash: false });
  tp.g(w.repo, "config", "remote.origin.url", "https://github.com/o/r.git");
  tp.g(w.repo, "config", `url.${slash(w.bare)}.insteadOf`, "https://github.com/o/r.git");
  const t = P.backupTarget(w.repo, { host: { ...H, parseGithub: parseStub, visibilityDetail: () => ({ visibility: "private", reason: null }) } });
  assert.strictEqual(t.ok, false);
  assert.ok(t.line && !t.line.includes("\n"));
});

test("command: a folder name holding a dollar sign, a backtick or a double quote is refused before anything is read", WIN, () => {
  for (const bad of ["C:/a/$x", "C:/a/`x", 'C:/a/"x']) {
    const r = B.run([bad], { host: hostWith("private") });
    assert.strictEqual(r.code, 1, bad);
    assert.strictEqual(r.out.length, 1, bad);
    assert.match(r.out[0], /dollar sign, a backtick or a double quote/);
    assert.ok(!r.out[0].includes(bad));
  }
});
