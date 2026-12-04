#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnTool } = require("../hooks/lib/tool-path");

const TOOLS = Object.freeze([
  { key: "claude", id: "claude", provider: "claude", name: "Claude Code" },
  { key: "codex", id: "codex", provider: "openai", name: "Codex" },
  { key: "antigravity", id: "agy", provider: "antigravity", name: "Gemini" },
]);

function projectRoot(opts) {
  if (opts && typeof opts.root === "string" && opts.root) return path.resolve(opts.root);
  return path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
}

function gitRootOf(root, opts) {
  if (opts && typeof opts.gitRoot === "string" && opts.gitRoot) return path.resolve(opts.gitRoot);
  try {
    const r = spawnTool("git", ["rev-parse", "--show-toplevel"], { cwd: root, encoding: "utf8", windowsHide: true, timeout: 10000 });
    const out = r.status === 0 ? String(r.stdout || "").replace(/\r?\n$/, "") : "";
    if (out) return path.resolve(out);
  } catch {
  }
  return root;
}

function keyOf(p, platform = process.platform) {
  let s = String(p);
  if (platform === "win32") s = s.split("\\").join("/").toLowerCase();
  return s.replace(/\/+$/, "");
}

function readFolderTrust(opts = {}) {
  const home = typeof opts.home === "string" && opts.home ? opts.home : process.env.HOME || process.env.USERPROFILE || os.homedir();
  let cfg = null;
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return null;
  const projects = cfg.projects;
  if (projects === undefined) return false;
  if (!projects || typeof projects !== "object" || Array.isArray(projects)) return null;
  const root = projectRoot(opts);
  const wanted = new Set();
  for (let p = gitRootOf(root, opts); ; ) {
    wanted.add(keyOf(p));
    const up = path.dirname(p);
    if (up === p) break;
    p = up;
  }
  let trusted = false;
  for (const k of Object.keys(projects)) {
    const nk = keyOf(k);
    if (!wanted.has(nk)) continue;
    const e = projects[k];
    if (e && typeof e === "object" && e.hasTrustDialogAccepted === true) trusted = true;
  }
  return trusted;
}

async function status(opts = {}) {
  const signin = require("../dispatch/signin");
  const text = require("../dispatch/claude-only-text");
  const resolve = typeof opts.resolveTool === "function" ? opts.resolveTool : (id) => require("../dispatch/safe-spawn").resolveTool(id);
  const installedOf = (id) => {
    try {
      const t = resolve(id);
      if (t && t.ok === true) return true;
      if (text.isNotFoundOnPath(t && t.reason)) return false;
      return null;
    } catch {
      return null;
    }
  };
  const installed = {};
  for (const t of TOOLS) installed[t.key] = installedOf(t.id);
  const detectOpts = { resolveTool: resolve };
  if (typeof opts.exec === "function") detectOpts.exec = opts.exec;
  const rec = await signin.detect(detectOpts);
  const out = {};
  for (const t of TOOLS) {
    const p = rec.providers[t.provider] || {};
    const signedIn = installed[t.key] === false ? null : p.signedIn === true ? true : p.signedIn === false ? false : null;
    out[t.key] = { installed: installed[t.key], signedIn };
  }
  out.claude.folderTrusted = readFolderTrust(opts);
  return out;
}

function line(name, e) {
  if (e.installed === false) return `${name}: not installed`;
  if (e.installed === null) return `${name}: could not be looked up`;
  if (e.signedIn === true) return `${name}: installed, signed in`;
  if (e.signedIn === false) return `${name}: installed, not signed in`;
  return `${name}: installed, sign-in could not be read`;
}

function render(r) {
  const rows = [line("Claude Code", r.claude)];
  if (r.claude.installed !== false) {
    rows.push(
      r.claude.folderTrusted === true
        ? "Claude Code: this folder is trusted"
        : r.claude.folderTrusted === false
          ? "Claude Code: this folder is not trusted yet"
          : "Claude Code: whether this folder is trusted could not be read",
    );
  }
  rows.push(line("Codex", r.codex), line("Gemini", r.antigravity));
  return rows.join("\n");
}

const PREFS_REL = ".claude/agents/president/_system/beta/my-preferences.md";

function checkPrefsIgnored(opts = {}) {
  const root = projectRoot(opts);
  const run = (args) => spawnTool("git", args, { cwd: root, encoding: "utf8", windowsHide: true, timeout: 10000 });
  try {
    const tracked = run(["ls-files", "--error-unmatch", "--", PREFS_REL]);
    if (tracked.error || tracked.status === 0) return { ok: false, reason: tracked.error ? "git could not answer" : "tracked" };
    if (tracked.status !== 1) return { ok: false, reason: "git could not answer" };
    const ign = run(["check-ignore", "-q", "--no-index", "--", PREFS_REL]);
    if (ign.error || ign.status !== 0) return { ok: false, reason: ign.error || ign.status !== 1 ? "git could not answer" : "not ignored" };
    return { ok: true, reason: "ignored" };
  } catch {
    return { ok: false, reason: "git could not answer" };
  }
}

async function main(argv) {
  if (argv.includes("--check-prefs-ignored")) {
    const c = checkPrefsIgnored();
    process.stdout.write(c.ok ? "ok: the preferences file is ignored by git\n" : `not ok: ${c.reason}\n`);
    return c.ok ? 0 : 1;
  }
  const r = await status();
  process.stdout.write((argv.includes("--json") ? JSON.stringify(r, null, 2) : render(r)) + "\n");
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (c) => process.exit(c),
    () => {
      process.stderr.write("providers-status: could not check the tools\n");
      process.exit(1);
    },
  );
}

module.exports = { status, render, readFolderTrust, checkPrefsIgnored, gitRootOf, keyOf, PREFS_REL, TOOLS };
