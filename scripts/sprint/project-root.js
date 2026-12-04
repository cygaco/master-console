
"use strict";

const { execTool } = require("../hooks/lib/tool-path");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const DERIVED_ENV = "MC_PROJECT_ROOT_DERIVED";

const GIT_LOCATION_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"];

function defaultRunGit(dir) {
  const env = { ...process.env };
  for (const k of GIT_LOCATION_ENV) delete env[k];
  return execTool("git", ["rev-parse", "--show-toplevel"], {
    cwd: dir,
    env,
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf8",
    timeout: 15000,
    windowsHide: true,
  }).replace(/\r?\n$/, "");
}

function walkUpToCheckout(dir) {
  let cursor = path.resolve(dir);
  for (;;) {
    const marker = path.join(cursor, ".git");
    try {
      const st = fs.statSync(marker);
      if (st.isFile() || fs.existsSync(path.join(marker, "HEAD"))) return cursor;
    } catch {
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) return null;
    cursor = parent;
  }
}

function gitTopLevel(dir, runGit) {
  try {
    const out = runGit(dir);
    if (out) return path.resolve(out);
  } catch {
  }
  return walkUpToCheckout(dir);
}

function comparable(p) {
  let real = path.resolve(p);
  try {
    real = fs.realpathSync.native(real);
  } catch {
  }
  return process.platform === "win32" ? real.toLowerCase() : real;
}

function resolveProjectRoot(opts = {}) {
  const env = opts.env || process.env;
  const cwd = opts.cwd || process.cwd();
  const runGit = opts.runGit || defaultRunGit;

  let envValue = env.CLAUDE_PROJECT_DIR || null;
  if (envValue && env[DERIVED_ENV] === envValue) envValue = null;

  const cwdRoot = gitTopLevel(cwd, runGit);
  if (!cwdRoot) {
    return envValue
      ? { ok: true, source: "env", root: path.resolve(cwd, envValue) }
      : { ok: true, source: "fallback", root: null };
  }
  if (!envValue) return { ok: true, source: "cwd", root: cwdRoot };

  const envDir = path.resolve(cwd, envValue);
  const envRoot = gitTopLevel(envDir, runGit);
  if (envRoot && comparable(envRoot) !== comparable(cwdRoot)) {
    return { ok: false, cwdRoot, envRoot, envValue: envDir };
  }
  return { ok: true, source: "env", root: envDir };
}

function refusalMessage(tool, r) {
  return (
    `${tool}: refused, nothing was written. This command runs in one checkout and ` +
    `CLAUDE_PROJECT_DIR names another.\n` +
    `  current folder's checkout: ${r.cwdRoot}\n` +
    `  CLAUDE_PROJECT_DIR:        ${r.envValue}\n` +
    `Fix: run from that checkout, or set CLAUDE_PROJECT_DIR to this one.\n`
  );
}

function warningMessage(tool, r) {
  return (
    `${tool}: warning, CLAUDE_PROJECT_DIR names another checkout (${r.envValue}); ` +
    `using the current folder's checkout ${r.cwdRoot}\n`
  );
}

function isHookScript(script) {
  return Boolean(script) && path.resolve(script).split(path.sep).join("/").includes("/scripts/hooks/");
}

function requireProjectRoot(tool, opts = {}) {
  const env = process.env;
  const name = tool || path.basename(process.argv[1] || "sprint tools");
  let r = resolveProjectRoot();
  if (!r.ok) {
    if (!opts.hook && !isHookScript(process.argv[1])) {
      fs.writeSync(2, refusalMessage(name, r));
      process.exit(2);
    }
    fs.writeSync(2, warningMessage(name, r));
    r = { ok: true, source: "cwd", root: r.cwdRoot };
  }
  if (r.source === "cwd") {
    env.CLAUDE_PROJECT_DIR = r.root;
    env[DERIVED_ENV] = r.root;
  } else {
    if (r.source === "fallback" && env[DERIVED_ENV] === env.CLAUDE_PROJECT_DIR) {
      delete env.CLAUDE_PROJECT_DIR;
    }
    delete env[DERIVED_ENV];
  }
  return r.root;
}

module.exports = { requireProjectRoot, resolveProjectRoot, refusalMessage, DERIVED_ENV };
