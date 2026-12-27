"use strict";
const test = require("node:test");
const assert = require("node:assert");
const WIN = { skip: process.platform !== "win32" && "the move is proven on Windows only" };
const fs = require("fs");
const path = require("path");
const tp = require("./test-places");
const engine = require("./engine");
const { makeRewriter, key, fwd } = require("./paths");
const { parseArgs, run } = require("../move");

const guard = tp.leakGuard();
const iso = tp.isolate("mv-engine-");
test.after(() => { iso.restore(); guard.check(); });

test("locateString finds a nested string and leaves a same-named field alone", () => {
  const text = '{"source":"keep","mc":{"x":["source"],"source":"C:\\\\a\\\\b"},"z":1}';
  const loc = engine.locateString(text, ["mc", "source"]);
  assert.strictEqual(text.slice(loc.start, loc.end), "C:\\\\a\\\\b");
  const top = engine.locateString(text, ["source"]);
  assert.strictEqual(text.slice(top.start, top.end), "keep");
  assert.strictEqual(engine.locateString(text, ["mc", "nothing"]), null);
});

test("rewriteJsonString rewrites each spelling of the old place and nothing else", WIN, () => {
  const rw = makeRewriter("C:/old place/proj", "C:/new_place/proj");
  const cases = [
    ['{"target":"C:\\\\old place\\\\proj"}', "C:\\new_place\\proj"],
    ['{"target":"C:/old place/proj"}', "C:/new_place/proj"],
    ['{"target":"/c/old place/proj/sub"}', "/c/new_place/proj/sub"],
  ];
  for (const [text, want] of cases) {
    const out = engine.rewriteJsonString(text, ["target"], rw);
    assert.strictEqual(JSON.parse(out).target, want);
  }
  assert.strictEqual(engine.rewriteJsonString('{"target":"C:/old place/proj copy"}', ["target"], rw), null, "a copy-style name is another folder");
  assert.strictEqual(engine.rewriteJsonString('{"target":"D:/other"}', ["target"], rw), null);
});

test("rewriteJsonString keeps a byte-order mark, line endings and every other byte", WIN, () => {
  const rw = makeRewriter("C:/old", "C:/new");
  const text = '﻿{\r\n  "a": 1,\r\n  "target": "C:/old/x"\r\n}\r\n';
  const out = engine.rewriteJsonString(text, ["target"], rw);
  assert.strictEqual(out, text.replace("C:/old/x", "C:/new/x"));
});

test("the rewriter handles backslash spellings", WIN, () => {
  const rw = makeRewriter("C:\\work\\a b\\proj", "C:\\work\\a b\\moved");
  assert.strictEqual(rw("x C:\\work\\a b\\proj\\f y").text, "x C:\\work\\a b\\moved\\f y");
  assert.strictEqual(rw('"C:\\\\work\\\\a b\\\\proj"').text, '"C:\\\\work\\\\a b\\\\moved"');
  assert.strictEqual(rw("C:/work/a b/proj").count, 1);
});

test("prepare lifts the found-elsewhere blocker only when no foreign link is broken", () => {
  const base = () => ({
    blockers: [{ code: "WORK_FOLDER_LINK_BROKEN", record: key("C:/o/.git/worktrees/a"), text: "x" }, { code: "TARGET_EXISTS", text: "y" }], notes: [],
    worktrees: { inside: [], outside: [], missing: [{ id: "a", adminDir: "C:/o/.git/worktrees/a", foundAt: "C:/x" }] }, foreign: [],
  });
  const ok = engine.prepare(base());
  assert.deepStrictEqual(ok.blockers.map((b) => b.code), ["TARGET_EXISTS"]);
  assert.strictEqual(ok.notes.length, 1);
  const bad = base();
  bad.foreign = [{ folder: "C:/p/f", adminDir: "C:/o/.git/worktrees/f", adminGitdirText: "C:/elsewhere/.git" }];
  assert.strictEqual(engine.prepare(bad).blockers.length, 2);
});

test("the undo line always carries the pair and this script's own path", WIN, () => {
  const line = engine.undoLine({ tool: "C:\\t\\move.js", recordsFlag: null }, "C:/a/b", "C:/a/c");
  assert.strictEqual(line, 'node "C:/t/move.js" --undo "C:/a/b" "C:/a/c"');
  assert.match(engine.undoLine({ tool: "C:/t/move.js", recordsFlag: "C:/r" }, "C:/a", "C:/b"), /--records "C:\/r"$/);
});

test("the command line: modes, flags and usage errors", () => {
  assert.deepStrictEqual(parseArgs(["p", "q", "--apply", "--plan", "ab", "--save-as-is"]).pos, ["p", "q"]);
  assert.strictEqual(parseArgs(["p", "q", "--nope"]).error, "Unknown flag --nope.");
  assert.strictEqual(parseArgs(["p", "q", "--plan"]).error, "--plan needs a value.");
  const a = parseArgs(["p", "q", "--codex-config", "a", "--codex-config", "b"]);
  assert.deepStrictEqual(a.flags.codexConfig, ["a", "b"]);
  if (process.platform !== "win32") return;
  assert.strictEqual(run(["p"]).code, 2);
  assert.strictEqual(run(["p", "q", "--apply"]).code, 2);
  assert.strictEqual(run(["p", "q", "--plan", "x"]).code, 2);
  assert.strictEqual(run(["--undo", "p"]).code, 2);
  assert.strictEqual(run(["--bogus"]).code, 2);
});

test("renameRetry refuses another drive in plain words", () => {
  const fs = require("fs");
  const real = fs.renameSync;
  fs.renameSync = () => { const e = new Error("x"); e.code = "EXDEV"; throw e; };
  try { assert.throws(() => engine.renameRetry("a", "b"), /another drive/); } finally { fs.renameSync = real; }
});

test("an undo of a crafted record is refused whole and writes nothing outside", () => {
  const fs = require("fs");
  const path = require("path");
  const crypto = require("crypto");
  const journal = require("./journal");
  const { dataName } = require("./paths");
  const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
  const kinds = {
    "a file outside every allowed place": (w, j) => { j.files[0].snap.file = w.sentinel; j.files[0].rel = null; },
    "a relative place that escapes": (w, j) => { j.files[0].rel = "../../outside/sentinel.txt"; j.files[0].snap.file = path.join(w.from, "..", "..", "outside", "sentinel.txt"); },
    "a saved copy outside the record's folder": (w, j) => { j.files[0].snap.store = w.evilStore; },
    "a project list path that is not this computer's": (w, j) => { j.registry.path = w.sentinel; j.registry.afterSha = sha(fs.readFileSync(w.sentinel)); },
    "a history folder the pair does not name": (w, j) => { j.data[0].to = w.victim; },
    "a git file outside the project": (w, j) => { j.saveAsIs.snaps[0].file = w.sentinel; j.saveAsIs.snaps[0].afterSha = sha(fs.readFileSync(w.sentinel)); },
  };
  for (const [label, mutate] of Object.entries(kinds)) {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(iso.root, "craft-")));
    const w = {
      root, rec: path.join(root, "records"), claude: path.join(root, "claude"), from: path.join(root, "work", "proj"), to: path.join(root, "work", "moved"),
      sentinel: path.join(root, "outside", "sentinel.txt"), victim: path.join(root, "outside", "victim"), evilStore: path.join(root, "outside", "evil.bin"),
      registry: path.join(root, "reg", "portfolio.json"),
    };
    for (const d of [w.from, path.dirname(w.sentinel), w.victim, path.join(w.claude, "projects"), path.dirname(w.registry)]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(w.sentinel, "precious");
    fs.writeFileSync(path.join(w.victim, "keep.txt"), "keep");
    fs.writeFileSync(w.evilStore, "evil");
    fs.writeFileSync(w.registry, "{}");
    fs.writeFileSync(path.join(w.from, "a.txt"), "a");
    const stamp = journal.newStamp();
    fs.mkdirSync(path.join(w.rec, "snaps", stamp), { recursive: true });
    fs.writeFileSync(path.join(w.rec, "snaps", stamp, "1.bin"), "evil");
    const store = path.join(w.rec, "snaps", stamp, "1.bin");
    const file = path.join(w.rec, `journal-${stamp}.json`);
    const j = {
      version: 1, stamp, state: "done", from: w.from, to: w.to,
      files: [{ k: "k", rel: "a.txt", snap: { file: path.join(w.from, "a.txt"), sha: sha("evil"), store }, afterSha: sha("a") }],
      registry: { slug: "p", path: w.registry, store, sha: sha("evil"), afterSha: sha("{}") },
      data: [{ from: path.join(w.claude, "projects", dataName(w.from)), to: path.join(w.claude, "projects", dataName(w.to)), state: "published", files: [], dirs: [], links: [] }],
      saveAsIs: { commit: "abcdef1", branch: "main", state: "committed", snaps: [{ file: path.join(w.from, "x.txt"), sha: sha("evil"), store, afterSha: null }] },
    };
    mutate(w, j);
    fs.writeFileSync(file, JSON.stringify(j));
    const before = () => JSON.stringify([sha(fs.readFileSync(w.sentinel)), fs.readdirSync(w.victim), sha(fs.readFileSync(path.join(w.from, "a.txt"))), sha(fs.readFileSync(w.registry)), fs.existsSync(path.join(w.from, "x.txt"))]);
    const b = before();
    const said = [];
    const registry = { registryPath: () => w.registry, load: () => ({ products: {} }), restoreRaw: () => { throw new Error("must not be reached"); } };
    const r = engine.undo({ tool: path.join(root, "move.js"), recordsFlag: null, say: (t) => said.push(t), places: { recordsDir: w.rec, claudeDir: w.claude, registryPath: w.registry }, registry, processes: () => ({ names: [] }) }, { from: w.from, to: w.to });
    assert.strictEqual(r.code, 1, `${label}: ${said.join(" | ")}`);
    assert.ok(said.some((t) => /does not look like one this tool wrote/.test(t) && t.includes(path.basename(file))), `${label}: ${said.join(" | ")}`);
    assert.strictEqual(before(), b, `${label}: something was written`);
    assert.strictEqual(JSON.parse(fs.readFileSync(file, "utf8")).state, "done", `${label}: the record was changed`);
  }
});

test("prepare never lifts the blocker for a work folder that links to another repository", () => {
  const plan = {
    blockers: [{ code: "WORK_FOLDER_LINK_BROKEN", record: key("C:/o/.git/worktrees/a"), text: "x" }, { code: "WORK_FOLDER_NOT_OURS", text: "z" }], notes: [],
    worktrees: { inside: [], outside: [], missing: [{ id: "a", adminDir: "C:/o/.git/worktrees/a", foundAt: "C:/x" }] }, foreign: [],
  };
  assert.deepStrictEqual(engine.prepare(plan).blockers.map((b) => b.code), ["WORK_FOLDER_NOT_OURS"]);
});

test("prepare lifts only the blockers of the records it repairs: a record that was not found keeps its own", () => {
  const plan = {
    blockers: [
      { code: "WORK_FOLDER_LINK_BROKEN", record: key("C:/o/.git/worktrees/a"), text: "found" },
      { code: "WORK_FOLDER_GONE", text: "not found: C:/lost" },
    ],
    notes: [],
    worktrees: { inside: [], outside: [], missing: [
      { id: "a", adminDir: "C:/o/.git/worktrees/a", foundAt: "C:/x" },
      { id: "b", adminDir: "C:/o/.git/worktrees/b", foundAt: null },
    ] },
    foreign: [],
  };
  const out = engine.prepare(plan);
  assert.deepStrictEqual(out.blockers.map((b) => b.code), ["WORK_FOLDER_GONE"]);
  assert.ok(out.blockers[0].text.includes("C:/lost"));
});

function movedWorld(label) {
  const path = require("path");
  const G = require("./git");
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(iso.root, label + "-")));
  const to = tp.makeRepo(path.join(root, "moved"));
  const from = path.join(root, "old-place");
  return { path, G, root, to, from, ctx: { say: () => {} } };
}
const plan0 = (w) => ({ from: fwd(w.from), to: fwd(w.to), git: { remotes: [], branches: [] } });

test("verify: a work-folder record whose folder is still gone after the move is not OK", () => {
  const w = movedWorld("vg");
  const gone = path.join(w.root, "wt-gone");
  tp.g(w.to, "worktree", "add", "-q", "-b", "g1", gone);
  fs.rmSync(gone, { recursive: true, force: true });
  const recs = w.G.readWorktreeRecords(w.to);
  const jr = { rewrittenFiles: [], worktreePre: { records: recs.map((r) => ({ id: r.id, adminDir: r.adminDir, recPath: r.recPath, missing: true })), list: [fwd(w.to), fwd(gone)], foreign: [], nested: [] } };
  const items = engine.verify(w.ctx, plan0(w), jr);
  const badOnes = items.filter((i) => !i.ok);
  assert.ok(badOnes.some((i) => /is gone/.test(i.text) && i.text.includes(fwd(gone))), JSON.stringify(items));
});

test("verify: a record that stays broken after the move is not OK, in the project and in a repo inside it", () => {
  const w = movedWorld("vb");
  const out = path.join(w.root, "wt-out");
  tp.g(w.to, "worktree", "add", "-q", "-b", "b1", out);
  fs.rmSync(path.join(out, ".git"));
  const nest = tp.makeRepo(path.join(w.to, "sub", "nested"));
  const nout = path.join(w.root, "wt-nested-out");
  tp.g(nest, "worktree", "add", "-q", "-b", "nb", nout);
  fs.rmSync(nest + "/.git/worktrees", { recursive: true, force: true });
  const recs = w.G.readWorktreeRecords(w.to);
  const jr = {
    rewrittenFiles: [],
    worktreePre: {
      records: recs.map((r) => ({ id: r.id, adminDir: r.adminDir, recPath: r.recPath, missing: false })),
      list: [fwd(w.to), fwd(out)], foreign: [],
      nested: [{ repo: fwd(path.join(w.from, "sub", "nested")), records: [{ id: "x", adminDir: fwd(path.join(w.from, "sub", "nested", ".git", "worktrees", "x")), recPath: fwd(nout), missing: true }] }],
    },
  };
  const items = engine.verify(w.ctx, plan0(w), jr);
  const bads = items.filter((i) => !i.ok).map((i) => i.text);
  assert.ok(bads.some((t) => /work-folder link/.test(t)), JSON.stringify(bads));
  assert.ok(bads.some((t) => /repo inside the project/.test(t)), JSON.stringify(bads));
});

test("verify: a record of a repo inside the project whose folder is gone is not OK", () => {
  const w = movedWorld("vn");
  const nest = tp.makeRepo(path.join(w.to, "sub", "nested"));
  const nout = path.join(w.root, "wt-nested-gone");
  tp.g(nest, "worktree", "add", "-q", "-b", "ng", nout);
  fs.rmSync(nout, { recursive: true, force: true });
  const recs = w.G.readWorktreeRecords(nest);
  const jr = {
    rewrittenFiles: [],
    worktreePre: {
      records: [], list: [fwd(w.to)], foreign: [],
      nested: [{ repo: fwd(path.join(w.from, "sub", "nested")), records: recs.map((r) => ({ id: r.id, adminDir: r.adminDir, recPath: r.recPath, missing: true })) }],
    },
  };
  const items = engine.verify(w.ctx, plan0(w), jr);
  assert.ok(items.some((i) => !i.ok && /repo inside the project names the folder/.test(i.text) && i.text.includes(fwd(nout))), JSON.stringify(items));
});

test("verify: a remote whose name starts with a dash is asked with an end-of-options marker", () => {
  const w = movedWorld("vd");
  const bare = tp.makeBare(path.join(w.root, "origin.git"));
  tp.g(w.to, "config", "remote.-r.url", fwd(bare));
  const jr = { rewrittenFiles: [], worktreePre: { records: [], list: [fwd(w.to)], foreign: [], nested: [] } };
  const plan = { ...plan0(w), git: { remotes: [{ name: "-r", url: fwd(bare), kind: "other", answered: true }], branches: [] } };
  const items = engine.verify(w.ctx, plan, jr);
  assert.ok(items.some((i) => i.ok && /remote answers/.test(i.text)), JSON.stringify(items));
  assert.ok(!items.some((i) => !i.ok && /did not answer/.test(i.text)), JSON.stringify(items));
});

const KINDS = ["a project file", "git settings", "a work-folder link file", "a product record", "the project list", "the Claude history copy", "git's reference files"];
function staleWorld(label, { noAfter = false } = {}) {
  const fs = require("fs");
  const path = require("path");
  const crypto = require("crypto");
  const journal = require("./journal");
  const S = require("./snapshot");
  const reg = require("../registry");
  const { copyClaudeData } = require("./claude-copy");
  const { dataName, key } = require("./paths");
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(iso.root, `${label}-`)));
  const w = { root, rec: path.join(root, "records"), claude: path.join(root, "claude"), from: path.join(root, "work", "proj"), to: path.join(root, "work", "moved"), prod: path.join(root, "prod"), wtOut: path.join(root, "wt-out") };
  const wr = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
  const admin = path.join(w.from, ".git", "worktrees", "wt");
  w.f = {
    file: path.join(w.from, "a.txt"), config: path.join(w.from, ".git", "config"), adminLink: path.join(admin, "gitdir"),
    wtLink: path.join(w.wtOut, ".git"), product: path.join(w.prod, ".claude", "framework-installed.json"), ref: path.join(w.from, ".git", "refs", "heads", "main"),
  };
  wr(w.f.file, "a-before"); wr(w.f.config, "[core]\n\tx = before\n"); wr(w.f.adminLink, `${w.wtOut}/.git\n`); wr(w.f.wtLink, `gitdir: ${admin}\n`);
  wr(w.f.product, '{"source":"before"}'); wr(w.f.ref, "1111111111111111111111111111111111111111\n");
  wr(path.join(w.claude, "projects", dataName(w.from), "s.jsonl"), "history\n");
  fs.mkdirSync(path.join(w.claude, "projects"), { recursive: true });
  reg.save({ schema: reg.emptyRegistry().schema, products: { p: { slug: "p", repo_path: w.from, role: "product", last_synced: "2026-01-01T00:00:00.000Z" }, prod: { slug: "prod", repo_path: w.prod, role: "product", last_synced: "2026-01-01T00:00:00.000Z" } } }, { log: false });
  const jr = journal.openJournal(w.rec, { from: w.from, to: w.to, tool: "move" });
  jr.files = [];
  const entry = (file, rel) => { const e = { k: key(file), rel, snap: S.addSnap(jr, file), afterSha: undefined }; jr.files.push(e); return e; };
  entry(w.f.file, "a.txt"); entry(w.f.config, ".git/config"); entry(w.f.adminLink, ".git/worktrees/wt/gitdir"); entry(w.f.wtLink, null); entry(w.f.product, null);
  const refSnap = S.addSnap(jr, w.f.ref);
  const rs = S.addSnap(jr, reg.registryPath());
  const before = reg.readRaw();
  wr(w.f.file, "a-moved"); wr(w.f.config, "[core]\n\tx = moved\n"); wr(w.f.adminLink, `${w.wtOut}/.git\n# moved\n`); wr(w.f.wtLink, `gitdir: ${admin}\n# moved\n`);
  wr(w.f.product, '{"source":"moved"}'); wr(w.f.ref, "2222222222222222222222222222222222222222\n");
  reg.setRepoPath("p", w.to, { log: false });
  for (const e of jr.files) if (!noAfter) e.afterSha = S.shaFile(e.rel === null ? e.snap.file : path.join(w.from, e.rel));
  jr.registry = { slug: "p", path: reg.registryPath(), store: rs.store, sha: before.sha, afterSha: noAfter ? undefined : reg.readRaw().sha };
  jr.data = [];
  copyClaudeData({ srcDir: path.join(w.claude, "projects", dataName(w.from)), dstDir: path.join(w.claude, "projects", dataName(w.to)), J: jr });
  jr.worktreePre = { records: [{ id: "wt", adminDir: admin, recPath: w.wtOut, missing: false }], list: [], foreign: [] };
  jr.saveAsIs = { commit: "abcdef1", branch: "main", state: "committed", snaps: [{ ...refSnap, afterSha: S.shaFile(w.f.ref) }] };
  jr.state = "done";
  journal.saveJ(jr);
  w.jr = jr; w.copy = path.join(w.claude, "projects", dataName(w.to));
  w.later = {
    "a project file": () => fs.appendFileSync(w.f.file, "\nlater work"),
    "git settings": () => fs.appendFileSync(w.f.config, "\n[user]\n\tname = later\n"),
    "a work-folder link file": () => fs.appendFileSync(w.f.wtLink, "# later\n"),
    "a product record": () => fs.writeFileSync(w.f.product, '{"source":"later"}'),
    "the project list": () => reg.setRepoPath("p", path.join(root, "somewhere-else"), { log: false }),
    "the Claude history copy": () => fs.writeFileSync(path.join(w.copy, "later.jsonl"), "later\n"),
    "git's reference files": () => fs.writeFileSync(w.f.ref, "3333333333333333333333333333333333333333\n"),
  };
  w.undo = () => {
    const said = [];
    const r = engine.undo({ tool: path.join(root, "move.js"), recordsFlag: null, say: (t) => said.push(t), places: { recordsDir: w.rec, claudeDir: w.claude, registryPath: reg.registryPath() }, registry: reg, processes: () => ({ names: [] }) }, { from: w.from, to: w.to });
    return { r, said: said.join("\n") };
  };
  w.probe = {
    "a project file": () => fs.readFileSync(w.f.file, "utf8"),
    "git settings": () => fs.readFileSync(w.f.config, "utf8"),
    "a work-folder link file": () => fs.readFileSync(w.f.wtLink, "utf8"),
    "a product record": () => fs.readFileSync(w.f.product, "utf8"),
    "the project list": () => reg.readRaw().sha,
    "the Claude history copy": () => JSON.stringify(fs.existsSync(w.copy) ? fs.readdirSync(w.copy) : "gone"),
    "git's reference files": () => fs.readFileSync(w.f.ref, "utf8"),
  };
  w.state = () => JSON.stringify([w.f.file, w.f.config, w.f.adminLink, w.f.wtLink, w.f.product, w.f.ref].map((f) => fs.readFileSync(f, "utf8")).concat(reg.readRaw().sha, fs.existsSync(w.copy) ? fs.readdirSync(w.copy) : "gone"));
  return w;
}

test("a world with no later work is undone whole (the control for the stale-record cases)", WIN, () => {
  const w = staleWorld("ctl");
  const { r, said } = w.undo();
  assert.strictEqual(r.code, 0, said);
  const fs = require("fs");
  assert.strictEqual(fs.readFileSync(w.f.file, "utf8"), "a-before");
  assert.strictEqual(fs.readFileSync(w.f.wtLink, "utf8"), `gitdir: ${require("path").join(w.from, ".git", "worktrees", "wt")}\n`);
  assert.strictEqual(fs.existsSync(w.copy), false);
});

for (const kind of KINDS) {
  test(`an earlier move's record replayed after later work leaves ${kind} as it is and names it`, WIN, () => {
    const w = staleWorld("stale");
    w.later[kind]();
    const mine = w.probe[kind]();
    const { r, said } = w.undo();
    assert.strictEqual(r.code, 3, said);
    assert.strictEqual(w.probe[kind](), mine, `${kind}: the later work was touched`);
    const want = { "a project file": "a.txt", "git settings": "config", "a work-folder link file": ".git", "a product record": "framework-installed.json", "the project list": "project list", "the Claude history copy": "Claude history copy", "git's reference files": "main" }[kind];
    assert.ok(said.includes(want), `${kind}: ${said}`);
  });
}

test("a record with no note of what the move left never overwrites a file that is not back to its old bytes", WIN, () => {
  const fs = require("fs");
  const w = staleWorld("noafter", { noAfter: true });
  fs.appendFileSync(w.f.file, "\nmy edit");
  const mine = fs.readFileSync(w.f.file, "utf8");
  const reg = require("../registry");
  const regSha = reg.readRaw().sha;
  const { r, said } = w.undo();
  assert.strictEqual(r.code, 3, said);
  assert.strictEqual(fs.readFileSync(w.f.file, "utf8"), mine, "the edit survives");
  assert.ok(said.includes("a.txt"), said);
  assert.ok(/project list/.test(said), `the project list is named: ${said}`);
  assert.strictEqual(reg.readRaw().sha, regSha, "the project list was not written");
});

test("a project list with no note of what the move left is put back only when it already holds its old bytes", WIN, () => {
  const fs = require("fs");
  const reg = require("../registry");
  const w = staleWorld("noafter-reg", { noAfter: true });
  const snapBytes = fs.readFileSync(w.jr.registry.store);
  const jj = JSON.parse(fs.readFileSync(w.jr.file, "utf8")); jj.files.splice(4, 1); fs.writeFileSync(w.jr.file, JSON.stringify(jj));
  fs.rmSync(reg.registryPath());
  let { r, said } = w.undo();
  assert.strictEqual(r.code, 3, said);
  assert.strictEqual(fs.existsSync(reg.registryPath()), false, "nothing was written");
  assert.ok(/project list/.test(said));
  const w2 = staleWorld("noafter-reg2", { noAfter: true });
  fs.writeFileSync(reg.registryPath(), fs.readFileSync(w2.jr.registry.store));
  for (const e of w2.jr.files) fs.writeFileSync(e.rel === null ? e.snap.file : require("path").join(w2.from, e.rel), fs.readFileSync(e.snap.store));
  ({ r, said } = w2.undo());
  assert.strictEqual(r.code, 0, said);
  assert.ok(snapBytes.length > 0);
});

test("a record naming a non-link file through a repo inside the project's work folder is refused whole", WIN, () => {
  const fs = require("fs");
  const path = require("path");
  const w = staleWorld("nestcraft");
  const nestOut = path.join(w.root, "wt-nested-out");
  fs.mkdirSync(nestOut, { recursive: true });
  fs.writeFileSync(path.join(nestOut, ".git"), "precious notes");
  const file = w.jr.file;
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  j.worktreePre.nested = [{ repo: path.join(w.from, "nested"), records: [{ id: "n", adminDir: path.join(w.from, "nested", ".git", "worktrees", "n"), recPath: nestOut, missing: false }] }];
  j.files[3].snap.file = path.join(nestOut, ".git"); j.files[3].rel = null;
  fs.writeFileSync(file, JSON.stringify(j));
  const state = w.state();
  const { r, said } = w.undo();
  assert.strictEqual(r.code, 1, said);
  assert.match(said, /does not look like one this tool wrote/);
  assert.strictEqual(w.state(), state, "nothing was written");
  assert.strictEqual(fs.readFileSync(path.join(nestOut, ".git"), "utf8"), "precious notes");
});

test("the project list writer finishes a short write and never leaves a truncated list", () => {
  const fs = require("fs");
  const reg = require("../registry");
  const doc = { schema: reg.emptyRegistry().schema, products: { p: { slug: "p", repo_path: "C:/x/" + "y".repeat(200), role: "product", last_synced: "2026-01-01T00:00:00.000Z" } } };
  const realWrite = fs.writeSync;
  fs.writeSync = (fd, buf, off, len, ...rest) => realWrite(fd, buf, off, Math.min(len, 7), ...rest);
  try { reg.save(doc, { log: false }); } finally { fs.writeSync = realWrite; }
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(reg.registryPath(), "utf8")), doc, "every byte was written");
  const bytes = fs.readFileSync(reg.registryPath());
  fs.writeSync = () => 0;
  try { assert.throws(() => reg.save({ schema: doc.schema, products: {} }, { log: false })); } finally { fs.writeSync = realWrite; }
  assert.ok(fs.readFileSync(reg.registryPath()).equals(bytes), "the list is as it was");
  assert.deepStrictEqual(fs.readdirSync(require("path").dirname(reg.registryPath())).filter((f) => f.includes(".tmp-")), [], "no temporary file is left");
});
