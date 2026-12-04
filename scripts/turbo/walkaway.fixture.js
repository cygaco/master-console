"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const WA = path.join(__dirname, "walkaway.js");
const MERGE_GUARD = path.join(ROOT, "scripts", "hooks", "merge-guard.js");
const MEMORY_GUARD = path.join(ROOT, "scripts", "hooks", "memory-guard.js");
const PLAIN_PROMPT = path.join(ROOT, "scripts", "hooks", "plain-prompt.js");
const ORIGIN = "https://git.example.invalid/owner/repo.git";
const OTHER = "https://git.example.invalid/owner/other.git";

const SCRUB = /^(npm_config_|GIT_|GH_|GITHUB_ENTERPRISE_TOKEN$|VERCEL_|NOW_|NETLIFY_)/i;
let depth = 0;
let saved = null;
let homeBase = null;
function isolate() {
  if (depth++ === 0) {
    saved = { ...process.env };
    homeBase = fs.mkdtempSync(path.join(os.tmpdir(), "walkaway-home-"));
    for (const [k, d] of [["HOME", "home"], ["USERPROFILE", "home"], ["XDG_CONFIG_HOME", "xdg"], ["APPDATA", "appdata"]]) {
      const p = path.join(homeBase, d);
      fs.mkdirSync(p, { recursive: true });
      process.env[k] = p;
    }
    for (const k of Object.keys(process.env)) if (SCRUB.test(k)) delete process.env[k];
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--depth === 0) {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      for (const [k, v] of Object.entries(saved)) process.env[k] = v;
      try { fs.rmSync(homeBase, { recursive: true, force: true }); } catch { }
      saved = null;
      homeBase = null;
    }
  };
}
const home = () => process.env.HOME;

let counter = 0;
function fixture(opts = {}) {
  const restore = isolate();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "walkaway-"));
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, ".claude", "paths.json"), path.join(root, ".claude", "paths.json"));
  git(root, ["init", "-q", "-b", opts.branch || "main"]);
  git(root, ["remote", "add", "origin", ORIGIN]);
  git(root, ["remote", "add", "other", OTHER]);
  commit(root, "first");
  git(root, ["tag", "v2.4.0"]);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "demo", version: "2.4.0", private: opts.publishable ? undefined : true }));
  const sid = `sess-${process.pid}-${++counter}`;
  const dir = path.join(root, ".claude", "runtime", "walkaway");
  return {
    root,
    sid,
    dir,
    named: path.join(dir, `${sid}.named.json`),
    proposal: path.join(dir, `${sid}.proposal.json`),
    log: path.join(dir, `${sid}.outward.jsonl`),
    cleanup: () => { try { fs.rmSync(root, { recursive: true, force: true }); } finally { restore(); } },
  };
}

function git(cwd, args) { return spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, timeout: 30000 }); }
function commit(cwd, msg) { return git(cwd, ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", msg]); }
function branch(fx, name) { return git(fx.root, ["branch", name]); }
function write(fx, rel, text) {
  const p = path.join(fx.root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
}
const linkVercel = (fx, name = "app-a", id = "prj_123") => write(fx, ".vercel/project.json", JSON.stringify({ projectId: id, orgId: "team_1", projectName: name }));
const linkNetlify = (fx, id = "site-1") => write(fx, ".netlify/state.json", JSON.stringify({ siteId: id }));

function fakeRun(a = {}) {
  const calls = [];
  const ok = (s) => ({ status: 0, stdout: `${s}\n` });
  const no = { status: 1, stdout: "" };
  const run = (cmd, args, cwd) => {
    calls.push({ cmd, args: args.slice(), cwd });
    if (cmd === "git") {
      const r = git(cwd, args);
      return { status: r.status, stdout: r.stdout || "" };
    }
    if (cmd === "gh" && args[0] === "repo" && args[1] === "view") {
      const target = args[2] && !args[2].startsWith("-") ? args[2] : "(this folder)";
      const v = typeof a.visibility === "function" ? a.visibility(target) : a.visibility === undefined ? "PUBLIC" : a.visibility;
      if (v === null) return no;
      const url = a.ghUrl === null ? undefined : a.ghUrl || `https://${a.ghHost || "github.com"}/${a.repo || "owner/repo"}`;
      return ok(JSON.stringify({ nameWithOwner: a.repo || "owner/repo", visibility: v, defaultBranchRef: { name: a.defaultBranch || "main" }, url }));
    }
    if (cmd === "gh" && args[0] === "release" && args[1] === "list") {
      if (a.releases === null) return no;
      const n = a.releases === undefined ? 1 : a.releases;
      return ok(JSON.stringify(Array.from({ length: n }, (_, i) => ({ tagName: `v1.${i}.0` }))));
    }
    if (cmd === "npm" && args[0] === "config" && args[1] === "get") {
      const k = args[2];
      if (k === "registry") return ok(a.registry || "https://registry.npmjs.org/");
      if (k === "userconfig") return ok(a.userconfig || path.join(home(), ".npmrc"));
      if (k === "globalconfig") return ok(a.globalconfig || path.join(process.env.APPDATA, "npm", "etc", "npmrc"));
      if (/^@[^:]+:registry$/.test(k) && a.scopeRegistry) return ok(a.scopeRegistry);
      return ok("undefined");
    }
    if (cmd === "npm" && args[0] === "view") {
      if (typeof a.listed === "function") return a.listed(args[1]);
      return a.listed === false ? no : ok(args[1]);
    }
    return no;
  };
  run.calls = calls;
  return run;
}

function propose(fx, wa, items, answers, extra = {}) {
  const list = items.map((i) => (typeof i === "string" ? { command: i } : i));
  return wa.propose(list, { sid: fx.sid, cwd: fx.root, root: fx.root, run: fakeRun(answers), ...extra });
}
function name(fx, wa, items, answer, answers, extra) {
  const out = propose(fx, wa, items, answers, extra);
  if (answer === undefined) answer = `OK ${out.proposal.items.length}`;
  wa.onPrompt(promptEvent(fx, answer), fx.root);
  return wa.namedFor(fx.sid, fx.root);
}

function cli(fx, args, env = {}) {
  const e = { ...process.env, CLAUDE_PROJECT_DIR: fx.root, CLAUDE_CODE_SESSION_ID: fx.sid, PATH: path.dirname(process.execPath), ...env };
  if (env.CLAUDE_CODE_SESSION_ID === null) delete e.CLAUDE_CODE_SESSION_ID;
  return spawnSync(process.execPath, [WA, ...args], { cwd: fx.root, env: e, encoding: "utf8", windowsHide: true, timeout: 30000 });
}

function hook(script, fx, event, env = {}) {
  const r = spawnSync(process.execPath, [script], {
    cwd: fx.root,
    input: JSON.stringify(event),
    env: { ...process.env, CLAUDE_PROJECT_DIR: fx.root, ...env },
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
  });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", blocked: /"decision"\s*:\s*"block"/.test(r.stdout || "") };
}

const bashEvent = (fx, command, cwd) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", session_id: fx.sid, cwd: cwd || fx.root, tool_input: { command } });
const promptEvent = (fx, prompt, sid) => ({ hook_event_name: "UserPromptSubmit", session_id: sid || fx.sid, cwd: fx.root, prompt });
const logRows = (fx) => { try { return fs.readFileSync(fx.log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const fwd = (p) => p.replace(/\\/g, "/");

module.exports = {
  ROOT, WA, MERGE_GUARD, MEMORY_GUARD, PLAIN_PROMPT, ORIGIN, OTHER,
  isolate, fixture, git, commit, branch, write, linkVercel, linkNetlify, fakeRun, propose, name, cli, hook, bashEvent, promptEvent, logRows, fwd, home,
};
