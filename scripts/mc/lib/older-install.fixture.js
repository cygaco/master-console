"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const cHash = require("./content-hash");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const OLDER_VERSION = "2.7.1";
const OLDER_TAG = `mc@${OLDER_VERSION}`;
const NEXT_VERSION = "2.7.2";
const WIN = process.platform === "win32";

const GIT_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY"];

function gitFolder() {
  const name = WIN ? "git.exe" : "git";
  const lines = String(process.env.PATH || "")
    .split(path.delimiter)
    .filter(Boolean)
    .map((dir) => path.join(dir, name))
    .filter((file) => fs.existsSync(file));
  const cmd = lines.find((l) => /[\\/]cmd[\\/]git\.exe$/i.test(l)) || lines[0];
  return cmd ? path.dirname(cmd) : null;
}

function noToolsEnv(base) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    const up = k.toUpperCase();
    if (up === "PATH" || GIT_VARS.includes(up) || up === "CLAUDE_PROJECT_DIR") continue;
    env[k] = v;
  }
  const system = WIN ? path.join(process.env.SystemRoot || "C:\\Windows", "System32") : "/usr/bin";
  env.PATH = [system, path.dirname(process.execPath), gitFolder()].filter(Boolean).join(path.delimiter);
  const home = path.join(base, "home");
  env.HOME = home;
  env.USERPROFILE = home;
  env.APPDATA = path.join(home, "AppData", "Roaming");
  env.LOCALAPPDATA = path.join(home, "AppData", "Local");
  env.TMP = env.TEMP = env.TMPDIR = base;
  env.MC_SETUP_SIGNIN = "skip";
  env.NO_COLOR = "1";
  for (const d of [env.APPDATA, env.LOCALAPPDATA]) fs.mkdirSync(d, { recursive: true });
  return env;
}

function hasTag() {
  const r = spawnSync("git", ["-C", ROOT, "rev-parse", "-q", "--verify", `refs/tags/${OLDER_TAG}`], { encoding: "utf8", windowsHide: true });
  return r.status === 0;
}

const SKIP = !fs.existsSync(path.join(ROOT, "scripts", "mc-setup.js"))
  ? "scripts/mc-setup.js is not here (the installer is not part of a product)"
  : hasTag()
    ? false
    : `the tag ${OLDER_TAG} is not in this checkout, so there is no older installer to run`;

const UPDATE_SKIP = ["checksums.json", "framework-manifest.json"].every((f) => fs.existsSync(path.join(ROOT, "framework", "releases", NEXT_VERSION, f)))
  ? false
  : `framework/releases/${NEXT_VERSION} is not in this tree (a copy that carries only its own release's files), so no update from this tree can run`;

function must(r, what) {
  if (r.status !== 0) throw new Error(`${what} failed (${r.status}): ${String(r.stderr || r.stdout || r.error).slice(-1500)}`);
  return r;
}

function olderInstall({ plant } = {}) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "mc-older-")));
  const env = noToolsEnv(base);
  const old = path.join(base, "older-release");
  const proj = path.join(base, "proj");
  fs.mkdirSync(old);
  fs.mkdirSync(proj);
  const gitEnv = { ...env, GIT_INDEX_FILE: path.join(base, "older.index") };
  const big = { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 };
  must(spawnSync("git", ["-C", ROOT, "read-tree", OLDER_TAG], { ...big, env: gitEnv }), "read-tree");
  must(spawnSync("git", ["-C", ROOT, "-c", "core.autocrlf=false", "-c", "core.longpaths=true", "checkout-index", "-a", `--prefix=${old.split(path.sep).join("/")}/`], { ...big, env: gitEnv }), "checkout-index");
  must(spawnSync("git", ["init", "-q"], { ...big, cwd: proj, env }), "git init");
  if (plant) plant(proj);
  must(spawnSync(process.execPath, [path.join(old, "scripts", "mc-setup.js"), proj, "--yes", "--skip-backup"], { ...big, cwd: base, env, timeout: 300000 }), "older installer");
  return { base, proj, env };
}

function updateFromThisTree(fx, { proj = fx.proj, dryRun = false } = {}) {
  const holder = path.join(fx.base, "source");
  const capsule = path.join(holder, "framework", "releases", NEXT_VERSION);
  if (!fs.existsSync(capsule)) {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude", "framework-manifest.json"), "utf8"));
    for (const entries of Object.values(manifest.assets)) {
      for (const a of entries) {
        const src = path.join(ROOT, a.src || a.dest);
        if (fs.existsSync(src)) a.sha256 = cHash.contentHash(src);
      }
    }
    const reader = "scripts/mc/lib/install-record.js";
    const groups = Object.values(manifest.assets);
    if (!groups.some((entries) => entries.some((a) => a.dest === reader))) {
      groups[0].push({ id: reader, src: reader, dest: reader, sha256: cHash.contentHash(path.join(ROOT, reader)) });
    }
    fs.mkdirSync(capsule, { recursive: true });
    fs.writeFileSync(path.join(capsule, "release.json"), JSON.stringify({ version: NEXT_VERSION }));
    fs.writeFileSync(path.join(capsule, "framework-manifest.json"), JSON.stringify(manifest));
  }
  const opts = {
    to: NEXT_VERSION,
    source: holder,
    sourceRoot: ROOT,
    target: proj,
    apply: !dryRun,
    dryRun,
    noDiscover: true,
    skipPreflight: true,
    skipPostflight: true,
  };
  const out = path.join(fx.base, "update-result.json");
  const script =
    `const fs = require("fs");` +
    `const opts = ${JSON.stringify(opts)};` +
    `opts.claudeVersionRun = () => ({ status: 0, stdout: "2.1.200 (Claude Code)\\n" });` +
    `require(${JSON.stringify(path.join(ROOT, "scripts", "mc", "update.js"))}).run(opts)` +
    `.then((r) => fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify(r)))` +
    `.catch((e) => fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify({ ok: false, thrown: e.message })));`;
  fs.rmSync(out, { force: true });
  const r = spawnSync(process.execPath, ["-e", script], { cwd: fx.base, env: fx.env, encoding: "utf8", windowsHide: true, timeout: 540000, maxBuffer: 1 << 26 });
  must(r, "update");
  return { ...JSON.parse(fs.readFileSync(out, "utf8")), said: `${r.stdout}${r.stderr}` };
}

module.exports = { ROOT, SKIP, UPDATE_SKIP, OLDER_VERSION, NEXT_VERSION, noToolsEnv, olderInstall, updateFromThisTree };
