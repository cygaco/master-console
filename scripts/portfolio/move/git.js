"use strict";
const fs = require("fs");
const path = require("path");
const cp = require("child_process");
const { fwd, key, isInside, makeRewriter } = require("./paths");

const GIT_ENV_STRIP = /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|CONFIG.*|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/i;

function gitEnv() {
  const e = {};
  for (const [k, v] of Object.entries(process.env)) if (!GIT_ENV_STRIP.test(k)) e[k] = v;
  e.GIT_OPTIONAL_LOCKS = "0";
  e.GIT_TERMINAL_PROMPT = "0";
  e.GIT_NO_LAZY_FETCH = "1";
  if (!e.GIT_SSH_COMMAND) e.GIT_SSH_COMMAND = "ssh -o BatchMode=yes";
  return e;
}

const protectedRoots = new Set();
function protect(...roots) { for (const r of roots) if (r) protectedRoots.add(path.resolve(r)); }
const toolCache = new Map();
function resolveTool(name, avoid = []) {
  const pathVar = process.env.PATH || process.env.Path || "";
  const av = [...avoid, ...protectedRoots].filter(Boolean).map((p) => path.resolve(p));
  const ck = [name, pathVar, ...av.map(key)].join("\u0000");
  if (toolCache.has(ck)) return toolCache.get(ck);
  const exts = process.platform === "win32" ? [".exe", ".com"] : [""];
  let found = null;
  for (const raw of pathVar.split(path.delimiter)) {
    const e = raw.trim().replace(/^"(.*)"$/, "$1");
    if (!e || !path.isAbsolute(e)) continue;
    const dir = path.resolve(e);
    if (av.some((a) => isInside(dir, a))) continue;
    for (const x of exts) {
      const f = path.join(dir, name + x);
      try { if (fs.statSync(f).isFile()) { found = f; break; } } catch (err) { }
    }
    if (found) break;
  }
  toolCache.set(ck, found);
  return found;
}
function gitBin(cwd) { return resolveTool("git", [cwd]); }

function git(args, cwd, { write = false, timeoutMs = 900000 } = {}) {
  const bin = gitBin(cwd);
  if (!bin) return { code: -1, stdout: "", stderr: "git was not found on the program path" };
  const pre = write ? [] : ["--no-optional-locks", "-c", "core.fsmonitor=false"];
  const opts = { encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true, timeout: timeoutMs, env: gitEnv() };
  if (cwd) opts.cwd = cwd;
  const r = cp.spawnSync(bin, [...pre, "-c", "core.quotepath=false", ...args], opts);
  return { code: r.status === null ? -1 : r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  }
}
function readTextOrNull(p) {
  try {
    return fs.readFileSync(p, "utf8");
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR" || e.code === "EISDIR") return null;
    throw e;
  }
}

function realish(p) {
  const abs = path.resolve(p);
  try {
    return fwd(fs.realpathSync.native(abs));
  } catch (e) {
    const up = path.dirname(abs);
    if (up === abs) return fwd(abs);
    return fwd(path.join(realish(up), path.basename(abs)));
  }
}

function readWorktreeRecords(repo) {
  const dir = path.join(repo, ".git", "worktrees");
  let ids = [];
  try {
    ids = fs.readdirSync(dir);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return [];
    throw e;
  }
  const out = [];
  for (const id of ids.sort()) {
    const adminDir = path.join(dir, id);
    const gd = readTextOrNull(path.join(adminDir, "gitdir"));
    if (gd === null || !gd.trim()) continue;
    const named = fwd(path.dirname(path.resolve(adminDir, gd.trim())));
    const missing = lstatOrNull(named) === null;
    const recPath = realish(named);
    out.push({
      id,
      adminDir: fwd(adminDir),
      recPath,
      missing,
      dotGitText: missing ? null : readTextOrNull(path.join(recPath, ".git")),
      adminGitdirText: gd.trim(),
    });
  }
  return out;
}

function findForeign(root, { maxDepth = 8 } = {}) {
  const out = [];
  const own = path.join(root, ".git", "worktrees");
  const stack = [{ dir: path.resolve(root), depth: 0 }];
  while (stack.length) {
    const { dir, depth } = stack.pop();
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      continue;
    }
    if (depth > 0) {
      const gf = ents.find((e) => e.name === ".git" && e.isFile());
      if (gf) {
        const txt = readTextOrNull(path.join(dir, ".git"));
        const m = txt && txt.match(/^gitdir:\s*(.*)$/m);
        if (m) {
          const admin = path.resolve(dir, m[1].trim());
          if (!isInside(admin, own) && /[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.test(admin)) {
            out.push({
              folder: fwd(dir),
              mainRepo: fwd(path.dirname(path.dirname(path.dirname(admin)))),
              adminDir: fwd(admin),
              dotGitText: txt.trim(),
              adminGitdirText: (readTextOrNull(path.join(admin, "gitdir")) || "").trim() || null,
            });
          }
        }
      }
    }
    if (depth >= maxDepth) continue;
    for (const e of ents) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      if (e.name === ".git" || e.name === "node_modules") continue;
      stack.push({ dir: path.join(dir, e.name), depth: depth + 1 });
    }
  }
  out.sort((a, b) => (a.folder < b.folder ? -1 : 1));
  return out;
}

function findNestedRepos(root, { maxDepth = 8 } = {}) {
  const repos = [];
  let bounded = false;
  const stack = [{ dir: path.resolve(root), depth: 0 }];
  while (stack.length) {
    const { dir, depth } = stack.pop();
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      continue;
    }
    if (depth > 0 && ents.some((e) => e.name === ".git" && e.isDirectory())) repos.push(fwd(dir));
    const subs = ents.filter((e) => e.isDirectory() && !e.isSymbolicLink() && e.name !== ".git" && e.name !== "node_modules");
    if (depth >= maxDepth) {
      if (subs.length) bounded = true;
      continue;
    }
    for (const e of subs) stack.push({ dir: path.join(dir, e.name), depth: depth + 1 });
  }
  repos.sort();
  return { repos, bounded, maxDepth };
}

function walkFiles(dir, name, acc, depth = 0) {
  if (depth > 12) return acc;
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return acc;
  }
  for (const e of ents) {
    const full = path.join(dir, e.name);
    if (e.isDirectory() && !e.isSymbolicLink()) walkFiles(full, name, acc, depth + 1);
    else if (e.isFile() && e.name === name) acc.push(full);
  }
  return acc;
}

function configHits(repo, oldPath) {
  const rw = makeRewriter(oldPath, oldPath + "-x");
  const gitDir = path.join(repo, ".git");
  const files = [path.join(gitDir, "config"), path.join(gitDir, "config.worktree")];
  try {
    for (const id of fs.readdirSync(path.join(gitDir, "worktrees"))) files.push(path.join(gitDir, "worktrees", id, "config.worktree"));
  } catch (e) { }
  walkFiles(path.join(gitDir, "modules"), "config", files);
  const hits = [];
  for (const f of files) {
    if (!lstatOrNull(f)) continue;
    const r = git(["config", "--file", f, "--list", "-z"], repo);
    if (r.code !== 0) continue;
    for (const s of r.stdout.split("\0").filter(Boolean)) {
      const i = s.indexOf("\n");
      const k = i < 0 ? s : s.slice(0, i);
      const v = i < 0 ? null : s.slice(i + 1);
      if (rw(k).count > 0 || (v !== null && rw(v).count > 0)) hits.push({ file: fwd(f), key: k, value: v });
    }
  }
  const alt = [path.join(gitDir, "objects", "info", "alternates")];
  walkFiles(path.join(gitDir, "modules"), "alternates", alt);
  for (const f of alt) {
    const t = readTextOrNull(f);
    if (t === null) continue;
    for (const line of t.split(/\r?\n/)) if (line && rw(line).count > 0) hits.push({ file: fwd(f), key: "alternates", value: line });
  }
  return hits;
}

function unquoteC(entry) {
  if (entry.length < 2 || entry[0] !== '"' || entry[entry.length - 1] !== '"') return null;
  const body = entry.slice(1, -1);
  const bytes = [];
  const simple = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '\\': 92, '"': 34 };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"') return null;
    if (c !== '\\') { for (const x of Buffer.from(c, "utf8")) bytes.push(x); continue; }
    const n = body[++i];
    if (n === undefined) return null;
    if (Object.prototype.hasOwnProperty.call(simple, n)) { bytes.push(simple[n]); continue; }
    const oct = /^[0-3][0-7]{2}/.exec(body.slice(i, i + 3));
    if (!oct) return null;
    bytes.push(parseInt(oct[0], 8));
    i += 2;
  }
  return Buffer.from(bytes).toString("utf8");
}

function relativeAlternatesOutside(repo, root) {
  const gitDir = path.join(repo, ".git");
  const files = [path.join(gitDir, "objects", "info", "alternates")];
  walkFiles(path.join(gitDir, "modules"), "alternates", files);
  const out = [];
  for (const f of files) {
    const t = readTextOrNull(f);
    if (t === null) continue;
    const base = path.dirname(path.dirname(f));
    for (const raw of t.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      let entry = line;
      if (line.startsWith('"')) {
        entry = unquoteC(line);
        if (entry === null || path.isAbsolute(entry) || /^[A-Za-z]:/.test(entry) || /^[\\/]{2}/.test(entry)) { out.push({ file: fwd(f), entry: line }); continue; }
      } else if (path.isAbsolute(line) || /^[A-Za-z]:/.test(line) || /^[\\/]{2}/.test(line)) continue;
      let inside = false;
      try {
        const target = path.resolve(base, entry);
        inside = lstatOrNull(target) !== null && isInside(realish(target), realish(root));
      } catch (e) { inside = false; }
      if (!inside) out.push({ file: fwd(f), entry: line });
    }
  }
  return out;
}

function quotedPart(line) {
  for (let i = 1; i < line.length; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === '"') return line.slice(0, i + 1);
  }
  return line;
}

function alternatesEntries(repo) {
  const gitDir = path.join(repo, ".git");
  const files = [path.join(gitDir, "objects", "info", "alternates")];
  walkFiles(path.join(gitDir, "modules"), "alternates", files);
  const out = [];
  for (const f of files) {
    const t = readTextOrNull(f);
    if (t === null) continue;
    const base = path.dirname(path.dirname(f));
    for (const line of t.split("\n")) {
      if (line === "" || line[0] === "#") continue;
      const entry = line[0] === '"' ? unquoteC(quotedPart(line)) : line;
      let target = null;
      if (entry !== null && entry !== "") {
        try {
          const full = path.resolve(base, entry);
          if (fs.statSync(full).isDirectory()) target = fwd(full);
        } catch (e) { target = null; }
      }
      out.push({ file: fwd(f), entry: line, target });
    }
  }
  return out;
}

function gitBusy(repo) {
  const g = path.join(repo, ".git");
  return ["index.lock", "MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG"].filter((f) => lstatOrNull(path.join(g, f)));
}

const lines = (s) => s.split(/\r?\n/).filter(Boolean);

const firstLine = (r) => (lines(r.stderr)[0] || lines(r.stdout)[0] || `git exited with ${r.code}`).replace(/^(fatal|error):\s*/i, "").slice(0, 200);

function gitSafety(repo, { remoteTimeoutMs = 20000 } = {}) {
  const unreadable = [];
  const failed = (what, r) => unreadable.push(`Git could not read ${what} (${firstLine(r)}).`);
  const st = git(["status", "--porcelain=v1", "--untracked-files=normal"], repo);
  if (st.code !== 0) failed("which files have unsaved changes", st);
  const dirty = [];
  let untrackedCount = 0;
  for (const l of st.code === 0 ? lines(st.stdout) : []) {
    if (l.startsWith("??")) untrackedCount++;
    else dirty.push(l.slice(3));
  }

  const remotes = [];
  const rl = git(["remote"], repo);
  if (rl.code !== 0) failed("the list of remotes", rl);
  for (const name of rl.code === 0 ? lines(rl.stdout) : []) {
    const url = git(["config", "--get", `remote.${name}.url`], repo).stdout.trim();
    const kind = /(^|[/\\@.])github\.com[:/\\]/i.test(url) ? "github" : "other";
    const r = git(["ls-remote", "--heads", "--", name], repo, { timeoutMs: remoteTimeoutMs });
    const heads = {};
    if (r.code === 0) {
      for (const l of lines(r.stdout)) {
        const [sha, ref] = l.split(/\s+/);
        if (sha && ref) heads[ref] = sha;
      }
    }
    remotes.push({ name, url, kind, answered: r.code === 0, heads });
  }

  const branches = [];
  const refs = git(["for-each-ref", "--format=%(refname)", "refs/heads"], repo);
  if (refs.code !== 0) failed("the list of branches", refs);
  for (const full of refs.code === 0 ? lines(refs.stdout) : []) {
    if (!full.startsWith("refs/heads/")) continue;
    const name = full.slice("refs/heads/".length);
    const cfgRemote = git(["config", "--get", `branch.${name}.remote`], repo).stdout.trim();
    const cfgMerge = git(["config", "--get", `branch.${name}.merge`], repo).stdout.trim();
    const upstream = cfgRemote && cfgMerge ? `${cfgRemote}/${cfgMerge.replace(/^refs\/heads\//, "")}` : null;
    let remote = null;
    let ref = null;
    if (upstream) {
      remote = remotes.find((r) => r.name === cfgRemote) || null;
      ref = /^refs\/heads\//.test(cfgMerge) ? cfgMerge : null;
    } else {
      remote = remotes.find((r) => r.answered && r.heads[`refs/heads/${name}`]) || null;
      ref = `refs/heads/${name}`;
    }
    let aheadOfRemote = null;
    let onlyHere = false;
    const answered = !!(remote && remote.answered);
    const sha = answered && ref ? remote.heads[ref] : null;
    if (sha) {
      const have = git(["cat-file", "-e", `${sha}^{commit}`], repo).code === 0;
      if (have) {
        const c = git(["rev-list", "--count", `${sha}..refs/heads/${name}`], repo);
        if (c.code === 0) {
          aheadOfRemote = parseInt(c.stdout.trim(), 10);
          onlyHere = aheadOfRemote > 0;
        }
      }
    } else if (answered && ref) {
      onlyHere = true;
    } else if (!upstream && remotes.some((r) => r.answered)) {
      onlyHere = true;
    }
    branches.push({ name, upstream, aheadOfRemote, onlyHere });
  }

  const sl = git(["stash", "list"], repo);
  if (sl.code !== 0) failed("the list of stashes", sl);
  const stashes = sl.code === 0 ? lines(sl.stdout).length : 0;
  const sm = git(["config", "--file", ".gitmodules", "--get-regexp", "^submodule\\..*\\.path$"], repo);
  const submodules = lines(sm.stdout).map((l) => l.replace(/^\S+\s+/, ""));
  const attrs = readTextOrNull(path.join(repo, ".gitattributes")) || "";
  const lfs = /filter\s*=\s*lfs/.test(attrs) || !!lstatOrNull(path.join(repo, ".git", "lfs"));
  const hp = git(["config", "--get", "core.hooksPath"], repo).stdout.trim();
  const fh = lstatOrNull(path.join(repo, ".git", "FETCH_HEAD"));
  return {
    dirty,
    untrackedCount,
    branches,
    remotes,
    stashes,
    unreadable,
    submodules,
    lfs,
    hooksPath: hp || null,
    lastFetchAt: fh ? fh.mtime.toISOString() : null,
  };
}

module.exports = { gitEnv, git, gitBin, resolveTool, protect, findNestedRepos, readWorktreeRecords, findForeign, configHits, gitSafety, gitBusy, relativeAlternatesOutside, alternatesEntries, realish, key };
