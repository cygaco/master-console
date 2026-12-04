"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const mcEnv = require("../../hooks/lib/mc-env");
const crypto = require("crypto");
const cp = require("child_process");
const tp = require("./test-places");
const { fwd, dataName } = require("./paths");

const REAL_CLAUDE = process.env.CLAUDE_CONFIG_DIR || path.join(tp.REAL_HOME, ".claude");
const REAL_REGISTRY_DIRS = [path.join(tp.REAL_HOME, ".mc"), path.join(tp.REAL_HOME, ".warpos")];
const REAL_PLACES = [...REAL_REGISTRY_DIRS, REAL_CLAUDE, path.join(tp.REAL_HOME, ".claude"), path.join(tp.REAL_HOME, ".claude.json")];
if (mcEnv.readEnv("PORTFOLIO_REGISTRY")) REAL_PLACES.push(path.resolve(mcEnv.readEnv("PORTFOLIO_REGISTRY")));
const placeKey = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
const placeKeys = REAL_PLACES.map((p) => placeKey(path.resolve(p)));
const realProjects = [path.join(REAL_CLAUDE, "projects"), path.join(tp.REAL_HOME, ".claude", "projects")];

const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

function realFingerprint() {
  const one = (f) => { try { return sha(fs.readFileSync(f)); } catch (e) { return e.code === "ENOENT" || e.code === "ENOTDIR" ? null : "unreadable:" + e.code; } };
  const walk = (d) => {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return null; }
    return ents.sort((a, b) => (a.name < b.name ? -1 : 1)).map((e) => {
      const full = path.join(d, e.name);
      return e.isDirectory() ? [e.name, walk(full)] : [e.name, one(full)];
    });
  };
  return JSON.stringify({
    registries: REAL_REGISTRY_DIRS.map((d) => one(path.join(d, "portfolio.json"))),
    records: REAL_REGISTRY_DIRS.map((d) => walk(path.join(d, "move-records"))),
  });
}
const realBefore = realFingerprint();

const violations = [];
const underReal = (t) => {
  let s;
  if (typeof t === "string") s = t;
  else if (Buffer.isBuffer(t)) s = t.toString();
  else if (t && typeof t === "object" && typeof t.pathname === "string") { try { s = require("url").fileURLToPath(t); } catch (e) { return false; } } else return false;
  const k = placeKey(path.resolve(s));
  return placeKeys.some((p) => k === p || k.startsWith(p + path.sep));
};
const GUARDED = {
  writeFile: [0], appendFile: [0], truncate: [0], rename: [0, 1], unlink: [0], mkdir: [0], rm: [0], rmdir: [0],
  copyFile: [0, 1], cp: [0, 1], symlink: [1], link: [1], createWriteStream: [0], mkdtemp: [0], utimes: [0], chmod: [0],
};
for (const [base, targets] of Object.entries(GUARDED)) {
  for (const name of [base, base + "Sync"]) {
    if (typeof fs[name] !== "function") continue;
    const real = fs[name];
    fs[name] = function guarded(...args) {
      for (const i of targets) {
        if (underReal(args[i])) {
          const msg = `fs.${name} was called on a real place: ${String(args[i])}`;
          violations.push(msg);
          throw new Error(msg);
        }
      }
      return real.apply(this, args);
    };
  }
}

const iso = tp.isolate("mv-replica-");
const made = [];
function assertNoReplicaEntries() {
  for (const p of made) {
    for (const base of realProjects) {
      assert.strictEqual(fs.existsSync(path.join(base, dataName(p))), false, `a real Claude projects entry exists for the replica folder ${p}`);
    }
  }
}
const guard = {
  check() {
    assert.deepStrictEqual(violations, [], "a write reached a real place");
    assert.strictEqual(realFingerprint(), realBefore, "the real registry or records folder changed during a test");
    assertNoReplicaEntries();
  },
};
test.after(() => { iso.restore(); guard.check(); });

const WIN = { skip: process.platform !== "win32" && "the move is proven on Windows only" };
const MOVE_JS = path.resolve(__dirname, "..", "move.js");
const neutral = fs.mkdtempSync(path.join(iso.root, "cwd-"));
const realRoot = fs.realpathSync.native(iso.root);
const records = path.join(realRoot, "records");
const APP_DATA = path.join(realRoot, "app-data");
const SESSION_ENV = { LOCALAPPDATA: path.join(APP_DATA, "Local"), APPDATA: path.join(APP_DATA, "Roaming") };
for (const d of Object.values(SESSION_ENV)) fs.mkdirSync(d, { recursive: true });
const GIT_ID = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
let n = 0;

const rd =(f) => fs.readFileSync(f, "utf8");

function snapshot(roots) {
  const out = {};
  const walk = (root, dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join("/");
      const parts = rel.split("/");
      const inObjects = parts.some((p, i) => p === "objects" && i > 0 && (parts[i - 1] === ".git" || /\.git$/.test(parts[i - 1])) && !(parts[i + 1] === "info" && parts[i + 2] === "alternates"));
      if (inObjects) continue;
      if (e.isDirectory()) { out[root + "|" + rel + "/"] = 1; walk(root, full); } else out[root + "|" + rel] = sha(fs.readFileSync(full));
    }
  };
  for (const r of roots) walk(r, r);
  return out;
}
function diff(a, b) {
  const d = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[k] !== b[k]) d.push(`${k}: ${a[k] ? "was there" : "absent"} -> ${b[k] ? "there" : "absent"}`);
  return d;
}

const REMOVAL = /worktree\s+(remove|prune)|Remove-Item|\b(rm|rmdir|del)\s+[-"'A-Za-z/\\:]/i;
function cli(args, { cwd = neutral, env = {} } = {}) {
  const r = cp.spawnSync(process.execPath, [MOVE_JS, ...args], {
    cwd, encoding: "utf8", windowsHide: true, timeout: 5 * 60 * 1000,
    env: { ...process.env, ...iso.env, ...SESSION_ENV, ...GIT_ID, ...env },
  });
  const out = (r.stdout || "") + (r.stderr || "");
  assert.ok(!REMOVAL.test(out), "a printed line aims a removal at a work folder");
  return { code: r.status, out };
}

function build(label, o = {}) {
  fs.rmSync(records, { recursive: true, force: true });
  fs.mkdirSync(path.join(iso.dirs.home, "AppData", "Roaming"), { recursive: true });
  const root = path.join(realRoot, `${label}-${++n}`);
  const parent = path.join(root, o.parentName || "work");
  fs.mkdirSync(parent, { recursive: true });
  const from = path.join(parent, "proj");
  const to = path.join(parent, o.toName || "moved");
  const marker = path.join(root, "MARKER-ran-a-project-script");
  made.push(from, to);
  assertNoReplicaEntries();
  fs.mkdirSync(from);
  tp.g(from, "init", "-q");
  const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(from, rel)), { recursive: true }); fs.writeFileSync(path.join(from, rel), text); };
  w("a.txt", "one\n");
  w("hooks-x/.keep", "");
  w(".claude/framework-installed.json", JSON.stringify({ $schema: "mc/framework-installed/v2", installedVersion: "1.0.0", source: "C:/elsewhere/framework/releases/1.0.0", target: from.replace(/\//g, "\\") }, null, 2) + "\n");
  w(".claude/manifest.json", JSON.stringify({ source: "keep-me", mc: { source: fwd(from) } }, null, 2) + "\n");
  for (const s of ["scripts/hooks/test.js", "scripts/trackers/validate.js"]) w(s, `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`);
  tp.g(from, "add", "-A");
  tp.g(from, "commit", "-q", "-m", "first");
  tp.g(from, "config", "core.hooksPath", fwd(path.join(from, "hooks-x")));
  const bare = tp.makeBare(path.join(root, "origin.git"));
  tp.g(from, "remote", "add", "origin", bare);
  tp.g(from, "push", "-q", "-u", "origin", "main");
  tp.g(from, "branch", "side");
  if (o.outside) tp.g(from, "worktree", "add", "-q", path.join(root, "wt-out"), "-b", "wt-out");
  if (o.inside) tp.g(from, "worktree", "add", "-q", path.join(from, ".worktrees", "wt-in"), "-b", "wt-in");
  if (o.foreign) {
    const other = tp.makeRepo(path.join(root, "other"));
    tp.g(other, "worktree", "add", "-q", path.join(from, "a", "b", "c", "foreign-wt"), "-b", "fw");
  }
  if (o.nested) {
    const nest = tp.makeRepo(path.join(from, "sub", "deep", "nested"));
    tp.g(nest, "worktree", "add", "-q", path.join(root, "wt-nested-out"), "-b", "nw-out");
    tp.g(nest, "worktree", "add", "-q", path.join(nest, ".worktrees", "nw-in"), "-b", "nw-in");
  }
  if (o.planted) {
    fs.copyFileSync(process.execPath, path.join(from, "git.exe"));
    fs.writeFileSync(path.join(root, "plant.js"), `if (/git\.exe$/i.test(process.execPath)) require("fs").writeFileSync(${JSON.stringify(path.join(root, "PLANTED-GIT-RAN"))}, "ran");
`);
  }
  if (o.notOurs) {
    tp.g(from, "worktree", "add", "-q", path.join(root, "wt-theirs"), "-b", "wt-theirs");
    const other = tp.makeRepo(path.join(root, "someone-else"));
    tp.g(other, "worktree", "add", "-q", path.join(root, "wt-of-someone-else"), "-b", "se");
    fs.copyFileSync(path.join(root, "wt-of-someone-else", ".git"), path.join(root, "wt-theirs", ".git"));
  }
  let found = null;
  let altEntry = null;
  if (o.stale) {
    tp.g(from, "worktree", "add", "-q", path.join(root, "wt-stale"), "-b", "wt-stale");
    found = path.join(parent, "wt-stale-found");
    fs.renameSync(path.join(root, "wt-stale"), found);
  }
  if (o.gone) {
    tp.g(from, "worktree", "add", "-q", path.join(root, "wt-gone"), "-b", "wt-gone");
    fs.rmSync(path.join(root, "wt-gone"), { recursive: true, force: true });
  }
  if (o.junction) {
    const jx = path.join(realRoot, `jx-${n}`);
    fs.symlinkSync(parent, jx, "junction");
    fs.writeFileSync(path.join(from, ".git", "worktrees", "wt-in", "gitdir"), fwd(path.join(jx, "proj", ".worktrees", "wt-in", ".git")) + "\n");
  }
  if (o.dash) {
    tp.g(from, "config", "remote.-r.url", bare);
    tp.g(from, "config", "--file", path.join(from, ".git", "config"), "--add", "--", "-sec.k", fwd(from) + "/x");
  }
  if (o.alternates) {
    fs.mkdirSync(path.join(root, "store", "objects"), { recursive: true });
    fs.mkdirSync(path.join(from, ".git", "objects", "info"), { recursive: true });
    fs.writeFileSync(path.join(from, ".git", "objects", "info", "alternates"), "../../../../store/objects\n");
  }
  if (o.altJunction) {
    fs.mkdirSync(path.join(from, "store", "objects"), { recursive: true });
    const jx = path.join(realRoot, `ja-${n}`);
    fs.symlinkSync(parent, jx, "junction");
    fs.mkdirSync(path.join(from, ".git", "objects", "info"), { recursive: true });
    fs.writeFileSync(path.join(from, ".git", "objects", "info", "alternates"), fwd(path.join(jx, "proj", "store", "objects")) + "\n");
    altEntry = fwd(path.join(jx, "proj", "store", "objects"));
  }
  if (o.altOutside) {
    fs.mkdirSync(path.join(root, "refstore", "objects"), { recursive: true });
    fs.mkdirSync(path.join(from, ".git", "objects", "info"), { recursive: true });
    fs.writeFileSync(path.join(from, ".git", "objects", "info", "alternates"), fwd(path.join(root, "refstore", "objects")) + "\n");
  }
  const data = path.join(iso.dirs.claude, "projects", dataName(from));
  fs.mkdirSync(path.join(data, "memory"), { recursive: true });
  fs.writeFileSync(path.join(data, "session.jsonl"), `{"cwd":${JSON.stringify(from)}}\n`);
  fs.writeFileSync(path.join(data, "memory", "note.md"), `lives in ${from}\n`);
  fs.writeFileSync(path.join(iso.dirs.home, ".claude.json"), JSON.stringify({ projects: { [from.replace(/\//g, "\\")]: { allowedTools: [], mcpServers: {} } } }));
  fs.writeFileSync(path.join(iso.dirs.codex, "config.toml"), `[projects.'${from.replace(/\//g, "\\")}']\ntrust_level = "trusted"\n`);
  const reg = require("../registry");
  reg.save({ schema: reg.emptyRegistry().schema, products: { proj: { slug: "proj", repo_path: from, role: "product", last_synced: "2026-01-01T00:00:00.000Z" } } }, { log: false });
  return { root, parent, from, to, marker, found, altEntry, data, newData: path.join(iso.dirs.claude, "projects", dataName(to)) };
}

const flags = () => ["--records", records, "--claude-dir", iso.dirs.claude, "--claude-json", path.join(iso.dirs.home, ".claude.json"), "--codex-config", path.join(iso.dirs.codex, "config.toml")];
const roots = (w) => [w.root, iso.dirs.claude, iso.dirs.registryDir, iso.dirs.codex, iso.dirs.home];
const planId = (out) => (out.match(/Plan id: ([0-9a-f]{64})/) || [])[1];
const strayInRecords = () => {
  if (!fs.existsSync(records)) return [];
  return fs.readdirSync(records).filter((f) => !/^journal-.*\.json$/.test(f) && f !== "snaps");
};

function roundTrip(w, { saveAsIs = false, project = "proj", between = null, before = null } = {}) {
  const snap0 = snapshot(roots(w));
  const dry = cli([project, w.to, ...flags()]);
  assert.strictEqual(dry.code, 0, dry.out);
  assert.doesNotMatch(dry.out, /prune/i, "no prune text");
  const id = planId(dry.out);
  assert.ok(id, dry.out);
  assert.deepStrictEqual(diff(snap0, snapshot(roots(w))), [], "the dry run wrote something");
  assert.strictEqual(fs.existsSync(records), false, "the dry run made a records folder");
  if (before) before(dry);
  const app = cli([project, w.to, "--apply", "--plan", id, ...(saveAsIs ? ["--save-as-is"] : []), ...flags()]);
  assert.strictEqual(app.code, 0, app.out);
  assert.doesNotMatch(app.out, /prune/i, "no prune text");
  assert.match(app.out, /No fetch was run; to update from GitHub run: git -C /);
  assert.ok(!fs.existsSync(w.from) && fs.existsSync(w.to));
  const undoLine = (app.out.match(/^To undo, run: (.*)$/m) || [])[1];
  assert.ok(undoLine && undoLine.includes("--undo") && undoLine.includes(fwd(w.from)) && undoLine.includes(fwd(w.to)) && undoLine.includes(fwd(MOVE_JS)), undoLine);
  assert.strictEqual(fs.existsSync(w.marker), false, "a script of the project ran");
  if (between) between(app);
  const und = cli(["--undo", w.from, w.to, "--records", records]);
  assert.strictEqual(und.code, 0, und.out);
  assert.deepStrictEqual(diff(snap0, snapshot(roots(w))), [], "the replica is not back byte for byte");
  assert.deepStrictEqual(strayInRecords(), [], "stray files in the records folder");
  fs.rmSync(records, { recursive: true, force: true });
  if (process.env.MOVE_TRANSCRIPT) fs.appendFileSync(process.env.MOVE_TRANSCRIPT, `--- dry run
${dry.out}
--- apply
${app.out}
--- undo
${und.out}
`);
  return { dry, app, und };
}

test("off Windows the platform gate refuses first in every mode and writes nothing", () => {
  const before = snapshot([iso.root]);
  const { run } = require("../move");
  for (const argv of [["a", "b"], ["a", "b", "--apply", "--plan", "x"], ["--undo", "a", "b"], ["--bogus"]]) {
    const r = run(argv, { platform: "linux" });
    assert.strictEqual(r.code, 1);
    assert.match(r.out.join("\n"), /Windows only/);
  }
  assert.deepStrictEqual(diff(before, snapshot([iso.root])), []);
});

test("(a) a plain move and its undo", WIN, () => {
  const w = build("a");
  const { dry, app } = roundTrip(w, {
    between: () => {
      assert.strictEqual(tp.g(w.to, "rev-parse", "--show-toplevel").replace(/\\/g, "/").toLowerCase(), fwd(w.to).toLowerCase());
      assert.strictEqual(tp.g(w.to, "config", "core.hooksPath").toLowerCase(), fwd(path.join(w.to, "hooks-x")).toLowerCase(), "a setting naming the old place is rewritten");
      assert.ok(fs.existsSync(w.newData) && fs.existsSync(w.data), "the copy is made and the old one kept");
    },
  });
  assert.match(dry.out, /Plan id: /);
  assert.match(app.out, /DONE: everything is as expected/);
  assert.match(app.out, /Claude history: /);
  assert.match(app.out, /ask again to trust the new folder/);
  assert.match(app.out, /Claude Code keeps settings for the old folder/);
});

test("(b) a work folder outside the project and a foreign one three levels deep", WIN, () => {
  const w = build("b", { outside: true, inside: true, foreign: true });
  roundTrip(w, {
    between: () => {
      const wt = tp.g(w.to, "worktree", "list", "--porcelain").replace(/\\/g, "/").toLowerCase();
      for (const p of [path.join(w.root, "wt-out"), path.join(w.to, ".worktrees", "wt-in")]) assert.ok(wt.includes(fwd(p).toLowerCase()), p);
      const fwt = path.join(w.to, "a", "b", "c", "foreign-wt");
      const other = path.join(w.root, "other");
      assert.ok(tp.g(other, "worktree", "list", "--porcelain").replace(/\\/g, "/").toLowerCase().includes(fwd(fwt).toLowerCase()), "the other project's record names the new place");
      assert.strictEqual(tp.g(fwt, "status", "--porcelain"), "");
      assert.strictEqual(tp.g(path.join(w.root, "wt-out"), "status", "--porcelain"), "");
    },
  });
});

test("(c) a stale work-folder record whose folder lives elsewhere is repaired before the move", WIN, () => {
  const w = build("c", { stale: true });
  const stale = tp.g(w.from, "worktree", "list", "--porcelain");
  assert.match(stale.replace(/\\/g, "/"), /prunable/);
  roundTrip(w, {
    between: (app) => {
      assert.match(app.out, /Repaired the link of 1 work folder before the move/);
      const list = tp.g(w.to, "worktree", "list", "--porcelain").replace(/\\/g, "/");
      assert.doesNotMatch(list, /prunable/);
      assert.ok(list.toLowerCase().includes(fwd(w.found).toLowerCase()));
      assert.strictEqual(tp.g(w.found, "status", "--porcelain"), "");
    },
  });
});

test("(m) a work-folder record whose folder is gone for good refuses the move, names the folder and leaves everything as it was", WIN, () => {
  const w = build("m", { gone: true });
  const snap0 = snapshot(roots(w));
  const dry = cli(["proj", w.to, ...flags()]);
  assert.match(dry.out, /Stop: A work-folder record .* names the folder .*wt-gone, which is gone and was not found/);
  assert.match(dry.out, /The record is left alone/);
  assert.match(dry.out, /worktree list/);
  assert.doesNotMatch(dry.out, /prun/i);
  const app = cli(["proj", w.to, "--apply", "--plan", planId(dry.out) || "0".repeat(64), ...flags()]);
  assert.notStrictEqual(app.code, 0, app.out);
  assert.ok(fs.existsSync(w.from) && !fs.existsSync(w.to), "nothing moved");
  assert.doesNotMatch(app.out, /DONE/);
  assert.deepStrictEqual(diff(snap0, snapshot(roots(w))), []);
});

test("(m2) one record found elsewhere and one gone for good: refused naming the one not found, nothing repaired", WIN, () => {
  const w = build("m2", { stale: true, gone: true });
  const dry = cli(["proj", w.to, ...flags()]);
  assert.match(dry.out, /wt-gone, which is gone and was not found/);
  assert.doesNotMatch(dry.out, /wt-stale, which is gone/);
  const app = cli(["proj", w.to, "--apply", "--plan", planId(dry.out) || "0".repeat(64), ...flags()]);
  assert.notStrictEqual(app.code, 0, app.out);
  assert.ok(fs.existsSync(w.from) && !fs.existsSync(w.to), "nothing moved");
  assert.match(fwd(tp.g(w.from, "worktree", "list", "--porcelain")), /prunable/, "the found record was not repaired either");
});

test("(d) unsaved tracked changes: refused without --save-as-is, one local commit with it, undo restores refs, logs and index", WIN, () => {
  const w = build("d");
  fs.writeFileSync(path.join(w.from, "a.txt"), "one\nchanged\n");
  const snap0 = snapshot(roots(w));
  const dry = cli(["proj", w.to, ...flags()]);
  assert.strictEqual(dry.code, 0, dry.out);
  assert.match(dry.out, /--save-as-is/);
  const id = planId(dry.out);
  const no = cli(["proj", w.to, "--apply", "--plan", id, ...flags()]);
  assert.strictEqual(no.code, 1);
  assert.match(no.out, /--save-as-is/);
  assert.deepStrictEqual(diff(snap0, snapshot(roots(w))), [], "the refusal wrote something");
  assert.strictEqual(fs.existsSync(records), false);
  const originBefore = tp.g(w.from, "ls-remote", "--heads", "origin");
  const countBefore = Number(tp.g(w.from, "rev-list", "--count", "HEAD"));
  const yes = cli(["proj", w.to, "--apply", "--plan", id, "--save-as-is", ...flags()]);
  assert.strictEqual(yes.code, 0, yes.out);
  assert.strictEqual(Number(tp.g(w.to, "rev-list", "--count", "HEAD")), countBefore + 1, "exactly one local commit");
  assert.match(tp.g(w.to, "log", "-1", "--format=%s"), /before a folder move/);
  assert.strictEqual(tp.g(w.to, "ls-remote", "--heads", "origin"), originBefore, "nothing was pushed");
  const und = cli(["--undo", w.from, w.to, "--records", records]);
  assert.strictEqual(und.code, 0, und.out);
  assert.deepStrictEqual(diff(snap0, snapshot(roots(w))), []);
  assert.strictEqual(Number(tp.g(w.from, "rev-list", "--count", "HEAD")), countBefore);
  assert.strictEqual(rd(path.join(w.from, "a.txt")), "one\nchanged\n", "the working file is untouched");
  assert.deepStrictEqual(strayInRecords(), []);
});

function saveAsIsMove(label) {
  const w = build(label);
  fs.writeFileSync(path.join(w.from, "a.txt"), "one\nchanged\n");
  const dry = cli(["proj", w.to, ...flags()]);
  const yes = cli(["proj", w.to, "--apply", "--plan", planId(dry.out), "--save-as-is", ...flags()]);
  assert.strictEqual(yes.code, 0, yes.out);
  return { w, commit: tp.g(w.to, "rev-parse", "HEAD").trim() };
}

test("(d2) save-as-is then a branch switch: the undo restores none of the save-as-is, prints the way back, keeps the commit", WIN, () => {
  const { w, commit } = saveAsIsMove("d2");
  tp.g(w.to, "checkout", "-q", "-b", "other");
  const gitFiles = (dir) => ["HEAD", "index", "logs/HEAD", "refs/heads/main", "logs/refs/heads/main", "refs/heads/other"].map((f) => { try { return sha(fs.readFileSync(path.join(dir, ".git", ...f.split("/")))); } catch (e) { return null; } });
  const before = gitFiles(w.to);
  const und = cli(["--undo", w.from, w.to, "--records", records]);
  assert.strictEqual(und.code, 3, und.out);
  assert.ok(und.out.includes(commit) && /git reset --soft/.test(und.out), und.out);
  assert.ok(fs.existsSync(w.from) && !fs.existsSync(w.to), "the folder is back");
  assert.deepStrictEqual(gitFiles(w.from), before, "no git file of the save-as-is was rewound");
  assert.strictEqual(tp.g(w.from, "rev-parse", "main").trim(), commit, "the saved commit is still on its branch");
  assert.strictEqual(rd(path.join(w.from, "a.txt")), "one\nchanged\n");
});

test("(d3) save-as-is and another file left by the undo: the save-as-is is skipped with the same note", WIN, () => {
  const { w, commit } = saveAsIsMove("d3");
  fs.appendFileSync(path.join(w.to, ".claude", "manifest.json"), "\n// later work\n");
  const mainRef = path.join(w.to, ".git", "refs", "heads", "main");
  const refBefore = fs.readFileSync(mainRef);
  const und = cli(["--undo", w.from, w.to, "--records", records]);
  assert.strictEqual(und.code, 3, und.out);
  assert.match(und.out, /manifest\.json/);
  assert.ok(und.out.includes(commit) && /git reset --soft/.test(und.out), und.out);
  assert.ok(fs.readFileSync(path.join(w.from, ".git", "refs", "heads", "main")).equals(refBefore), "the branch was not rewound");
});

test("(e) no script of the project runs: the planted scripts never write their marker", WIN, () => {
  const w = build("e", { inside: true });
  for (const s of ["scripts/hooks/test.js", "scripts/trackers/validate.js"]) assert.ok(fs.existsSync(path.join(w.from, s)));
  roundTrip(w);
  assert.strictEqual(fs.existsSync(w.marker), false);
});

test("(f) the install record target and the manifest source are rewritten and restored", WIN, () => {
  const w = build("f");
  const ir0 = rd(path.join(w.from, ".claude", "framework-installed.json"));
  roundTrip(w, {
    between: () => {
      const ir = JSON.parse(rd(path.join(w.to, ".claude", "framework-installed.json")));
      assert.strictEqual(fwd(ir.target.replace(/\\/g, "/")).toLowerCase(), fwd(w.to).toLowerCase());
      assert.ok(ir.target.includes("\\"), "the spelling the file used is kept");
      assert.strictEqual(ir.source, "C:/elsewhere/framework/releases/1.0.0", "other fields are untouched");
      const mf = JSON.parse(rd(path.join(w.to, ".claude", "manifest.json")));
      assert.strictEqual(mf.mc.source.toLowerCase(), fwd(w.to).toLowerCase());
      assert.strictEqual(mf.source, "keep-me", "a same-named field elsewhere is untouched");
      assert.strictEqual(tp.g(w.to, "status", "--porcelain", "--untracked-files=no").split(/\r?\n/).filter(Boolean).length, 2, "only the two rewritten files differ");
    },
  });
  assert.strictEqual(rd(path.join(w.from, ".claude", "framework-installed.json")), ir0);
});

test("(g) the registry entry is updated and restored byte for byte", WIN, () => {
  const w = build("g");
  const reg = path.join(iso.dirs.registryDir, "portfolio.json");
  const raw0 = fs.readFileSync(reg);
  roundTrip(w, {
    between: () => {
      const doc = JSON.parse(rd(reg));
      assert.strictEqual(doc.products.proj.repo_path.toLowerCase(), fwd(w.to).toLowerCase().replace(/\//g, path.sep).toLowerCase());
    },
  });
  assert.ok(fs.readFileSync(reg).equals(raw0));
});

test("(g2) a project that is not registered moves and never gains an entry", WIN, () => {
  const w = build("g2");
  const reg = path.join(iso.dirs.registryDir, "portfolio.json");
  fs.writeFileSync(reg, JSON.stringify({ schema: require("../registry").emptyRegistry().schema, products: {} }, null, 2) + "\n");
  const raw0 = fs.readFileSync(reg);
  roundTrip(w, { project: w.from, between: () => assert.ok(fs.readFileSync(reg).equals(raw0), "no entry was added") });
});

test("(h) the dry run writes nothing anywhere", WIN, () => {
  const w = build("h", { outside: true, inside: true, foreign: true, stale: true });
  const snap0 = snapshot([...roots(w), realRoot]);
  const r = cli(["proj", w.to, ...flags()]);
  assert.strictEqual(r.code, 0, r.out);
  const j = cli(["proj", w.to, "--json", ...flags()]);
  assert.strictEqual(j.code, 0);
  assert.ok(JSON.parse(j.out).blockers.length === 0);
  assert.deepStrictEqual(diff(snap0, snapshot([...roots(w), realRoot])), []);
  assert.strictEqual(fs.existsSync(records), false);
});

test("(i) --apply with a stale or wrong plan id is refused and nothing is written", WIN, () => {
  const w = build("i");
  const snap0 = snapshot(roots(w));
  const wrong = cli(["proj", w.to, "--apply", "--plan", "0".repeat(64), ...flags()]);
  assert.strictEqual(wrong.code, 1);
  const dry = cli(["proj", w.to, ...flags()]);
  const id = planId(dry.out);
  tp.g(w.from, "branch", "later");
  const snap1 = snapshot(roots(w));
  const stale = cli(["proj", w.to, "--apply", "--plan", id, ...flags()]);
  assert.strictEqual(stale.code, 1, stale.out);
  assert.match(stale.out, /changed since the list was shown/);
  assert.deepStrictEqual(diff(snap1, snapshot(roots(w))), []);
  assert.ok(diff(snap0, snap1).length > 0);
  assert.ok(fs.existsSync(w.from) && !fs.existsSync(w.to));
  assert.strictEqual(fs.existsSync(records), false);
});

test("(j) undo refuses a file changed after the move, names it, and restores the rest", WIN, () => {
  const w = build("j");
  const snap0 = snapshot(roots(w));
  const dry = cli(["proj", w.to, ...flags()]);
  const app = cli(["proj", w.to, "--apply", "--plan", planId(dry.out), ...flags()]);
  assert.strictEqual(app.code, 0, app.out);
  const mf = path.join(w.to, ".claude", "manifest.json");
  fs.appendFileSync(mf, "\n// later work\n");
  const mine = rd(mf);
  const und = cli(["--undo", w.from, w.to, "--records", records]);
  assert.strictEqual(und.code, 3, und.out);
  assert.match(und.out, /manifest\.json/);
  assert.match(und.out, /no longer holds what the move left/);
  assert.strictEqual(rd(path.join(w.from, ".claude", "manifest.json")), mine, "later work is never clobbered");
  assert.ok(fs.existsSync(w.from) && !fs.existsSync(w.to), "the folder is back");
  const d = diff(snap0, snapshot(roots(w)));
  assert.ok(d.every((x) => /manifest\.json/.test(x)), d.join("\n"));
  assert.ok(d.length > 0);
});

test("(l) a target whose folder names hold a space and an underscore moves and undoes byte for byte", WIN, () => {
  const w = build("l", { parentName: "my work_dir", toName: "new place_x" });
  assert.ok(/ /.test(w.to) && /_/.test(w.to));
  roundTrip(w, {
    between: () => {
      assert.strictEqual(tp.g(w.to, "config", "core.hooksPath").toLowerCase(), fwd(path.join(w.to, "hooks-x")).toLowerCase());
      assert.ok(JSON.parse(rd(path.join(w.to, ".claude", "manifest.json"))).mc.source.toLowerCase() === fwd(w.to).toLowerCase());
    },
  });
});

test("(k) the leak canary: the real registry and records folders are byte for byte as before, no real Claude entry exists for any replica folder, and no write reached a real place", () => {
  guard.check();
});

test("(k2) the in-process guard is live: a write, rename, folder, delete and copy call aimed at a real place is refused before it runs", () => {
  const real = path.join(realProjects[0], "guard-probe-never-written");
  const calls = [
    ["writeFileSync", () => fs.writeFileSync(real, "x")],
    ["renameSync", () => fs.renameSync(path.join(iso.root, "nothing"), real)],
    ["mkdirSync", () => fs.mkdirSync(real, { recursive: true })],
    ["rmSync", () => fs.rmSync(real, { recursive: true, force: true })],
    ["copyFileSync", () => fs.copyFileSync(path.join(iso.root, "nothing"), path.join(REAL_REGISTRY_DIRS[0], "portfolio.json"))],
    ["unlinkSync", () => fs.unlinkSync(path.join(tp.REAL_HOME, ".claude.json"))],
  ];
  for (const [name, fn] of calls) assert.throws(fn, (e) => e.message.includes(`fs.${name} was called on a real place`), name);
  assert.strictEqual(violations.length, calls.length);
  assert.strictEqual(fs.existsSync(real), false);
  violations.length = 0;
  fs.writeFileSync(path.join(iso.root, "guard-ok.txt"), "x");
  assert.deepStrictEqual(violations, []);
});

test("(n) a repo inside the project with work folders inside and outside it: moved, checked, undone byte for byte", WIN, () => {
  const w = build("n", { nested: true });
  const outside = path.join(w.root, "wt-nested-out");
  roundTrip(w, {
    between: (app) => {
      const nest = path.join(w.to, "sub", "deep", "nested");
      assert.match(app.out, /Work-folder links of a repo inside the project are right in both directions/);
      assert.strictEqual(tp.g(outside, "status", "--porcelain"), "");
      assert.strictEqual(path.resolve(outside, tp.g(outside, "rev-parse", "--git-common-dir")).toLowerCase(), path.join(nest, ".git").toLowerCase());
      assert.strictEqual(tp.g(path.join(nest, ".worktrees", "nw-in"), "status", "--porcelain"), "");
    },
  });
});

test("(o) a recorded work folder that links to another repository blocks the move and is left byte for byte", WIN, () => {
  const w = build("o", { notOurs: true, stale: true });
  const link = path.join(w.root, "wt-theirs", ".git");
  const before = fs.readFileSync(link);
  const dry = cli(["proj", w.to, ...flags()]);
  assert.match(dry.out, /does not point back here/);
  const app = cli(["proj", w.to, "--apply", "--plan", planId(dry.out) || "0".repeat(64), ...flags()]);
  assert.notStrictEqual(app.code, 0, app.out);
  assert.ok(fs.existsSync(w.from) && !fs.existsSync(w.to), "nothing moved");
  assert.ok(fs.readFileSync(link).equals(before), "the other repository's link file was rewritten");
  assert.strictEqual(fs.existsSync(path.join(w.found, ".git")), true);
  assert.match(fwd(tp.g(w.from, "worktree", "list", "--porcelain")), /prunable/,"the stale record was not repaired");
});

test("(p) the found-elsewhere repair is undone byte for byte, every link file included", WIN, () => {
  const w = build("p", { stale: true, outside: true, inside: true, nested: true });
  roundTrip(w, { between: (app) => assert.match(app.out, /Repaired the link of 1 work folder before the move/) });
});

test("(q) a git.exe planted at the project root never runs: not in the dry run, not in the move, not in the undo", WIN, () => {
  const w = build("q", { planted: true, outside: true });
  const marker = path.join(w.root, "PLANTED-GIT-RAN");
  const env = { NODE_OPTIONS: `--require "${fwd(path.join(w.root, "plant.js"))}"` };
  const probe = cp.spawnSync(path.join(w.from, "git.exe"), ["-e", "0"], { encoding: "utf8", windowsHide: true, env: { ...process.env, ...env } });
  assert.strictEqual(fs.existsSync(marker), true, "the detector does not fire: " + (probe.stderr || ""));
  fs.rmSync(marker);
  const snap0 = snapshot(roots(w));
  const dry = cli(["proj", w.to, ...flags()], { env });
  assert.strictEqual(dry.code, 0, dry.out);
  assert.strictEqual(fs.existsSync(marker), false, "the planted program ran in the dry run");
  const app = cli(["proj", w.to, "--apply", "--plan", planId(dry.out), ...flags()], { env });
  assert.strictEqual(app.code, 0, app.out);
  assert.strictEqual(fs.existsSync(marker), false, "the planted program ran in the move");
  const und = cli(["--undo", w.from, w.to, "--records", records], { env });
  assert.strictEqual(und.code, 0, und.out);
  assert.strictEqual(fs.existsSync(marker), false, "the planted program ran in the undo");
  assert.deepStrictEqual(diff(snap0, snapshot(roots(w))), []);
  fs.rmSync(records, { recursive: true, force: true });
});

test("(r) a work folder recorded through a junction spelling of the project is classified, moved and checked", WIN, () => {
  const w = build("r", { inside: true, outside: true, junction: true });
  const { app } = roundTrip(w, {
    between: () => {
      const list = tp.g(w.to, "worktree", "list", "--porcelain").replace(/\\/g, "/").toLowerCase();
      assert.ok(list.includes(fwd(path.join(w.to, ".worktrees", "wt-in")).toLowerCase()), list);
      assert.strictEqual(tp.g(path.join(w.to, ".worktrees", "wt-in"), "status", "--porcelain"), "");
    },
  });
  assert.match(app.out, /Work-folder links are right in both directions/);
});

test("(s) a remote and a git setting whose names start with a dash move, are checked and are undone", WIN, () => {
  const w = build("s", { dash: true });
  const { app } = roundTrip(w, {
    between: () => assert.strictEqual(tp.g(w.to, "config", "--get", "--", "-sec.k").replace(/\\/g, "/").toLowerCase(), fwd(w.to).toLowerCase() + "/x"),
  });
  assert.match(app.out, /The remote answers/);
  assert.match(app.out, /DONE: everything is as expected/);
});

test("(t) a relative alternates entry that leaves the project refuses the move, naming the file and the entry", WIN, () => {
  const w = build("t", { alternates: true });
  const snap0 = snapshot(roots(w));
  const dry = cli(["proj", w.to, ...flags()]);
  assert.match(dry.out, /Stop: .*alternates has the relative entry "\.\.\/\.\.\/\.\.\/\.\.\/store\/objects"/);
  const app = cli(["proj", w.to, "--apply", "--plan", planId(dry.out) || "0".repeat(64), ...flags()]);
  assert.notStrictEqual(app.code, 0, app.out);
  assert.ok(fs.existsSync(w.from) && !fs.existsSync(w.to), "nothing moved");
  assert.deepStrictEqual(diff(snap0, snapshot(roots(w))), []);
});

test("(w) an object-store entry that names a store inside the project through a junction is reported as not as expected, and the undo brings it back", WIN, () => {
  const w = build("w", { altJunction: true });
  const snap0 = snapshot(roots(w));
  const dry = cli(["proj", w.to, ...flags()]);
  assert.strictEqual(dry.code, 0, dry.out);
  const app = cli(["proj", w.to, "--apply", "--plan", planId(dry.out), ...flags()]);
  assert.strictEqual(app.code, 3, app.out);
  assert.match(app.out, /^To undo, run: /m);
  assert.match(app.out, /NOT AS EXPECTED/);
  assert.ok(app.out.includes(w.altEntry), app.out);
  assert.doesNotMatch(app.out, /DONE/);
  const und = cli(["--undo", w.from, w.to, "--records", records]);
  assert.strictEqual(und.code, 0, und.out);
  assert.ok(fs.statSync(path.join(w.parent, "proj", "store", "objects")).isDirectory());
  assert.ok(fs.statSync(w.altEntry).isDirectory(), "the entry names a folder again");
  assert.deepStrictEqual(diff(snap0, snapshot(roots(w))), []);
  fs.rmSync(records, { recursive: true, force: true });
});

test("(w2) a reference clone whose object-store entry names an existing folder outside the project still ends in DONE", WIN, () => {
  const w = build("w2", { altOutside: true });
  const { app } = roundTrip(w);
  assert.match(app.out, /DONE: everything is as expected/);
  assert.match(app.out, /object-store entr(y|ies)/i);
});

test("(v) a step that fails half-way: what the move wrote is put back, a file the person then edited stays and is named", WIN, () => {
  const w = build("v");
  const manifest = path.join(w.from, ".claude", "manifest.json");
  const snap0 = snapshot(roots(w));
  fs.chmodSync(manifest, 0o444);
  try {
    const dry = cli(["proj", w.to, ...flags()]);
    assert.strictEqual(dry.code, 0, dry.out);
    const app = cli(["proj", w.to, "--apply", "--plan", planId(dry.out), ...flags()]);
    assert.strictEqual(app.code, 3, app.out);
    assert.match(app.out, /did not finish/);
    assert.ok(fs.existsSync(w.to) && !fs.existsSync(w.from));
    const cfg = path.join(w.to, ".git", "config");
    fs.appendFileSync(cfg, "\n# later work\n");
    const mine = rd(cfg);
    const und = cli(["--undo", w.from, w.to, "--records", records]);
    assert.strictEqual(und.code, 3, und.out);
    assert.match(und.out, /config: .*no longer holds what the move left/);
    assert.strictEqual(rd(path.join(w.from, ".git", "config")), mine, "the later edit is never clobbered");
    assert.ok(fs.existsSync(w.from) && !fs.existsSync(w.to), "the folder is back");
    const d = diff(snap0, snapshot(roots(w)));
    assert.ok(d.every((x) => /\.git\/config/.test(x)), `only the edited file differs: ${d.join("\n")}`);
    assert.ok(d.length > 0);
  } finally {
    try { fs.chmodSync(path.join(fs.existsSync(w.from) ? w.from : w.to, ".claude", "manifest.json"), 0o666); } catch (e) { }
  }
});

test("(u) permission choices written the way the product writes them stay byte for byte through the move and the undo; the user-level Claude file is only reported", WIN, (t) => {
  const files = require("../../mc/permissions/settings-files");
  const { appendChoice, recordFile } = require("../../mc/permissions/record");
  const { defaultAllow } = require("../../mc/permissions/sets");
  const { spellings } = require("./paths");
  const w = build("u");
  const local = files.localFile(w.from);
  const rules = defaultAllow();
  files.writeAllow(local, files.readSettings(local), rules);
  appendChoice(w.from, { choice: "default", without: [], added: rules, at: "2026-01-01T00:00:00.000Z" });
  const rel = [".claude/settings.local.json", ".claude/runtime/permissions-choice.jsonl"];
  assert.strictEqual(files.localFile(w.from), path.join(w.from, ...rel[0].split("/")));
  assert.strictEqual(recordFile(w.from), path.join(w.from, ...rel[1].split("/")));
  const read = (root) => rel.map((r) => fs.readFileSync(path.join(root, ...r.split("/"))));
  const before = read(w.from);
  assert.ok(JSON.parse(before[0].toString()).permissions.allow.length > 0, "the choice was written");
  const userFile = path.join(iso.dirs.home, ".claude.json");
  const userBefore = fs.readFileSync(userFile);
  assert.ok(spellings(w.from).some((s) => userBefore.toString().includes(s)), "the user-level file names the old folder");

  let atNew = null;
  const { app } = roundTrip(w, {
    between: (out) => {
      atNew = read(w.to);
      assert.ok(fs.readFileSync(userFile).equals(userBefore), "the user-level Claude file changed in the move");
      assert.match(out.out, /Claude Code keeps settings for the old folder in its own user-level file \(fields: [^)]*\); they were not edited\./);
      assert.match(out.out, /Claude Code will ask again to trust the new folder and for the tool permissions it stores per folder\./);
    },
  });
  void app;
  for (let i = 0; i < rel.length; i++) assert.ok(atNew[i].equals(before[i]), `${rel[i]} changed in the move`);
  const old = spellings(w.from);
  for (let i = 0; i < rel.length; i++) assert.deepStrictEqual(old.filter((s) => atNew[i].toString().includes(s)), [], `${rel[i]} names the old folder`);
  assert.ok(rules.every((r) => !/^[A-Za-z]:/.test(r.replace(/^[A-Za-z]+\(/, "")) && !r.includes("\\")), "every written rule is relative");
  const after = read(w.from);
  for (let i = 0; i < rel.length; i++) assert.ok(after[i].equals(before[i]), `${rel[i]} is not back after the undo`);
  assert.ok(fs.readFileSync(userFile).equals(userBefore), "the user-level Claude file changed in the undo");
  t.diagnostic(`allow rules written: ${rules.length}; ${rel[0]} and ${rel[1]} identical at the new place and after the undo; old-folder spellings found in them: 0`);
});
