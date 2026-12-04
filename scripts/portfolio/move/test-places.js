"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const mcEnv = require("../../hooks/lib/mc-env");
const crypto = require("crypto");
const { dataName } = require("./paths");

const REAL_HOME = os.homedir();

function sha(file) {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch (e) {
    return e.code === "ENOENT" || e.code === "ENOTDIR" ? null : `unreadable:${e.code}`;
  }
}
function tree(dir, depth = 0) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return null;
  }
  return ents
    .map((e) => {
      const full = path.join(dir, e.name);
      let size = 0;
      let mtime = 0;
      try { const st = fs.lstatSync(full); size = st.size; mtime = st.mtimeMs; } catch (err) { }
      const kids = e.isDirectory() && depth < 4 ? tree(full, depth + 1) : null;
      return [e.name, e.isDirectory() ? 0 : size, e.isDirectory() ? 0 : mtime, kids];
    })
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
function names(dir) {
  try { return fs.readdirSync(dir).sort(); } catch (e) { return null; }
}

const TEST_PREFIXES = ["mv-", "mvt-"];
const isolatedRoots = new Set();

function throwawayStems() {
  const bases = new Set([os.tmpdir()]);
  try { bases.add(fs.realpathSync.native(os.tmpdir())); } catch (e) { }
  const stems = [];
  for (const b of bases) for (const p of TEST_PREFIXES) stems.push(dataName(path.join(b, p)));
  for (const r of isolatedRoots) {
    stems.push(dataName(r));
    try { stems.push(dataName(fs.realpathSync.native(r))); } catch (e) { }
  }
  return stems.map((x) => x.toLowerCase());
}
function throwawayEntries(list) {
  const stems = throwawayStems();
  return (list || []).filter((n) => stems.some((s) => n.toLowerCase().startsWith(s)));
}

function fingerprint() {
  const mcDir = path.join(REAL_HOME, ".mc");
  const legacyDir = path.join(REAL_HOME, ".warpos");
  return JSON.stringify({
    registries: [path.join(mcDir, "portfolio.json"), path.join(legacyDir, "portfolio.json")].map(sha),
    records: [path.join(mcDir, "move-records"), path.join(legacyDir, "move-records")].map((d) => tree(d)),
  });
}
function claudeEntries() {
  return names(path.join(REAL_HOME, ".claude", "projects"));
}

function leakGuard() {
  const before = fingerprint();
  const entriesBefore = claudeEntries();
  return {
    before,
    check() {
      if (fingerprint() !== before) throw new Error("the real registry, records folder or Claude projects folder changed during a test");
      const now = claudeEntries();
      const gone = (entriesBefore || []).filter((n) => !(now || []).includes(n));
      if (gone.length) throw new Error("the real registry, records folder or Claude projects folder changed during a test: a real Claude projects entry was removed");
      if (throwawayEntries(entriesBefore).length || throwawayEntries(now).length) {
        throw new Error("the real registry, records folder or Claude projects folder changed during a test: an entry for a throwaway path exists in the real Claude projects folder");
      }
    },
  };
}

const KEYS = ["MC_PORTFOLIO_REGISTRY", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "HOME", "USERPROFILE", "MC_CODEX_HOME"];

function isolate(prefix = "mv-test-") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  isolatedRoots.add(root);
  const mk = (n) => { const d = path.join(root, n); fs.mkdirSync(d, { recursive: true }); return d; };
  const dirs = { home: mk("home"), claude: mk("claude"), codex: mk("codex"), registryDir: mk("registry"), records: path.join(root, "records") };
  const env = {
    MC_PORTFOLIO_REGISTRY: path.join(dirs.registryDir, "portfolio.json"),
    CLAUDE_CONFIG_DIR: dirs.claude,
    CODEX_HOME: dirs.codex,
    HOME: dirs.home,
    USERPROFILE: dirs.home,
  };
  const saved = {};
  for (const k of KEYS) saved[k] = process.env[k];
  Object.assign(process.env, env);
  mcEnv.unsetEnv("CODEX_HOME");
  return {
    env,
    root,
    dirs,
    restore() {
      for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}

function g(cwd, ...args) {
  const cp = require("child_process");
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_TERMINAL_PROMPT: "0" };
  const r = cp.spawnSync("git", ["-c", "protocol.file.allow=always", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", env, windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}
function makeRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  g(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
  g(dir, "add", "a.txt");
  g(dir, "commit", "-q", "-m", "first");
  return dir;
}
function makeBare(dir) {
  fs.mkdirSync(dir, { recursive: true });
  g(dir, "init", "-q", "--bare");
  return dir;
}
function hashTree(root) {
  const h = crypto.createHash("sha256");
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(d, e.name);
      h.update(path.relative(root, full) + "\0");
      if (e.isDirectory()) walk(full);
      else h.update(fs.readFileSync(full));
    }
  };
  walk(root);
  return h.digest("hex");
}

module.exports = { isolate, leakGuard, fingerprint, dataName, REAL_HOME, g, makeRepo, makeBare, hashTree };
