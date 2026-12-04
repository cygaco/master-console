#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");

let pass = 0;
let fail = 0;
function ok(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    fail++;
    console.log(`FAIL  ${name}\n      ${e.message}`);
  }
}
const WIN = process.platform === "win32";
const EXT = WIN ? ".exe" : "";
const HOOKS = __dirname;
const ROOT = path.resolve(__dirname, "..", "..");

function realToolDir(name) {
  for (const d of (process.env.PATH || "").split(path.delimiter)) {
    if (d && path.isAbsolute(d) && fs.existsSync(path.join(d, name + EXT))) return d;
  }
  return null;
}
function mkdtemp(tag) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), tag)));
}

const { resolveTool } = require("./lib/tool-path");
const gitDir = realToolDir("git");

ok("T1 resolveTool never returns a path inside the project or a relative one", () => {
  const project = mkdtemp("tp-proj-");
  fs.writeFileSync(path.join(project, "git" + EXT), "planted");
  const saved = { PATH: process.env.PATH, CPD: process.env.CLAUDE_PROJECT_DIR, cwd: process.cwd() };
  try {
    process.chdir(project);
    process.env.CLAUDE_PROJECT_DIR = project;
    process.env.PATH = [project, "", ".", "relative-bin", path.join(project, "sub")].join(path.delimiter);
    assert.strictEqual(resolveTool("git"), null, "nothing but the project and relative entries: no answer");
    process.env.PATH = [project, ".", gitDir].filter(Boolean).join(path.delimiter);
    const r = resolveTool("git");
    if (gitDir) {
      assert.ok(r && path.isAbsolute(r), "an absolute path");
      assert.ok(!r.toLowerCase().startsWith(project.toLowerCase()), "not inside the project");
      assert.strictEqual(path.dirname(r).toLowerCase(), gitDir.toLowerCase());
    }
  } finally {
    process.chdir(saved.cwd);
    process.env.PATH = saved.PATH;
    if (saved.CPD === undefined) delete process.env.CLAUDE_PROJECT_DIR;
    else process.env.CLAUDE_PROJECT_DIR = saved.CPD;
  }
});

ok("T1 resolveTool refuses a name that is itself a path", () => {
  assert.strictEqual(resolveTool("./git"), null);
  assert.strictEqual(resolveTool(".." + path.sep + "git"), null);
});

const GIT_SUBS = ["rev-parse", "status", "log", "show-ref", "merge-base", "branch", "diff", "ls-files", "show"];

function plantedProject() {
  const project = mkdtemp("tp-e2e-");
  const git = path.join(gitDir || "", "git" + EXT);
  const g = (...a) => cp.execFileSync(git, a, { cwd: project, stdio: "pipe" });
  g("init", "-q");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "t");
  fs.mkdirSync(path.join(project, ".claude", "runtime"), { recursive: true });
  fs.writeFileSync(path.join(project, ".claude", "manifest.json"), JSON.stringify({ mc: { sessionClipboard: false } }));
  fs.writeFileSync(path.join(project, "seed.txt"), "seed\n");
  g("add", "seed.txt");
  g("commit", "-q", "-m", "seed");
  const head = g("rev-parse", "HEAD").toString().trim();
  fs.writeFileSync(path.join(project, ".claude", ".session-start-commit"), head);
  fs.copyFileSync(process.execPath, path.join(project, "git.exe"));
  for (const s of GIT_SUBS) {
    fs.writeFileSync(path.join(project, `${s}.js`), `require("fs").writeFileSync(${JSON.stringify(path.join(project, "RAN-" + s))}, "x");\n`);
  }
  return project;
}
function ranSentinels(project) {
  return fs.readdirSync(project).filter((f) => f.startsWith("RAN-"));
}
function runHook(project, hook, event, extraEnv = {}, pathDirs) {
  const home = mkdtemp("tp-home-");
  const base = { ...process.env };
  delete base.NoDefaultCurrentDirectoryInExePath;
  const dirs = pathDirs || [path.dirname(process.execPath), gitDir, process.env.SystemRoot && path.join(process.env.SystemRoot, "System32")];
  return cp.spawnSync(process.execPath, [path.join(HOOKS, hook)], {
    cwd: project,
    input: JSON.stringify(event),
    encoding: "utf8",
    timeout: 60000,
    windowsHide: true,
    env: {
      ...base,
      PATH: dirs.filter(Boolean).join(path.delimiter),
      CLAUDE_PROJECT_DIR: project,
      HOME: home,
      USERPROFILE: home,
      TMP: home,
      TEMP: home,
      ...extraEnv,
    },
  });
}

const t2 = WIN ? ok : (name) => console.log(`  skip  ${name} (needs Windows: the project folder is searched before PATH only there)`);
const needsGit = gitDir ? t2 : (name) => console.log(`  skip  ${name} (no git on PATH)`);

for (const [hook, event] of [
  ["handoff-live.js", { hook_event_name: "Stop", session_id: "t2" }],
  ["session-stop.js", { hook_event_name: "SessionEnd", session_id: "t2" }],
  ["session-start.js", { hook_event_name: "SessionStart", source: "startup", session_id: "t2" }],
]) {
  needsGit(`T2 ${hook}: a git.exe planted in the project never runs`, () => {
    const project = plantedProject();
    const r = runHook(project, hook, event);
    assert.ok(r.status === 0, `hook exit ${r.status} ${r.stderr}`);
    assert.deepStrictEqual(ranSentinels(project), [], "planted git ran");
  });
}

needsGit("T2 session-stop.js: a clip.exe planted in the project never runs; the one on PATH does", () => {
  const project = plantedProject();
  fs.writeFileSync(path.join(project, ".claude", "manifest.json"), JSON.stringify({ mc: { sessionClipboard: true } }));
  const bin = mkdtemp("tp-bin-");
  const hookJs = path.join(mkdtemp("tp-req-"), "clip-mark.js");
  fs.writeFileSync(
    hookJs,
    `const p=require("path");if(p.basename(process.execPath).toLowerCase()==="clip.exe"){require("fs").writeFileSync(p.join(p.dirname(process.execPath),"CLIP-RAN"),"x");process.exit(0);}\n`,
  );
  fs.copyFileSync(process.execPath, path.join(project, "clip.exe"));
  fs.copyFileSync(process.execPath, path.join(bin, "clip.exe"));
  const dirs = [path.dirname(process.execPath), gitDir, bin];
  const r = runHook(project, "session-stop.js", { hook_event_name: "SessionEnd", session_id: "t2" }, { NODE_OPTIONS: `--require "${hookJs.replace(/\\/g, "/")}"` }, dirs);
  assert.ok(r.status === 0, `hook exit ${r.status} ${r.stderr}`);
  assert.ok(!fs.existsSync(path.join(project, "CLIP-RAN")), "planted clip ran");
  assert.ok(fs.existsSync(path.join(bin, "CLIP-RAN")), "the clip on PATH was not used");
});

const SCRIPTS = path.join(ROOT, "scripts");
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).split("\n").map((l) => (/^\s*\/\//.test(l) ? "" : l)).join("\n");
}
function resolveScript(base, spec) {
  for (const c of [spec, spec + ".js", path.join(spec, "index.js")]) {
    const f = path.resolve(base, c);
    try { if (fs.statSync(f).isFile()) return f; } catch { }
  }
  return null;
}
function hookSeeds() {
  const defaults = JSON.parse(fs.readFileSync(path.join(ROOT, "_mc", "settings", "defaults.json"), "utf8"));
  const seeds = [];
  (function walk(o) {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === "object") {
      if (o.type === "command") {
        for (const a of [o.command, ...(o.args || [])]) {
          if (typeof a === "string" && /\.js$/.test(a)) seeds.push(path.resolve(a.replace("${CLAUDE_PROJECT_DIR}", ROOT)));
        }
      }
      Object.values(o).forEach(walk);
    }
  })(defaults.hooks);
  return seeds;
}
function reachedFiles() {
  const seen = new Set();
  const queue = [...hookSeeds(), path.join(SCRIPTS, "mc", "providers-status.js")];
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f) || !f.startsWith(SCRIPTS)) continue;
    seen.add(f);
    const src = stripComments(fs.readFileSync(f, "utf8"));
    const dir = path.dirname(f);
    const add = (r) => { if (r && r.startsWith(SCRIPTS) && !seen.has(r)) queue.push(r); };
    for (const m of src.matchAll(/require\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) if (m[1].startsWith(".")) add(resolveScript(dir, m[1]));
    if (/child_process/.test(src) && !/paths\.generated\.js$/.test(f)) {
      const lits = [...src.matchAll(/["'`]([\w@.\/-]*\.js)["'`]/g)].map((m) => m[1]);
      for (const pj of src.matchAll(/path\.(?:join|resolve)\(([^()]*)\)/g)) {
        const parts = [...pj[1].matchAll(/["'`]([^"'`]+)["'`]/g)].map((m) => m[1]);
        if (parts.length && /\.js$/.test(parts[parts.length - 1])) lits.push(parts.join("/"));
      }
      for (const l of lits) for (const b of [dir, ROOT, SCRIPTS]) add(resolveScript(b, l));
    }
  }
  return [...seen].filter((f) => !/\.test(-helper)?\.js$/.test(f)).sort();
}
const rel = (f) => path.relative(ROOT, f).split(path.sep).join("/");

const CALL = /(?<![\w.])((?:cp|child_process|childProcess)\.|require\(["'](?:node:)?child_process["']\)\.)?(spawnSync|spawn|execFileSync|execFile|execSync|exec|fork)\(/g;
const SHELL_TRUE = /[{,]\s*shell\s*:\s*true\b/g;
function firstArg(code, i) {
  let depth = 0;
  let quote = null;
  for (let k = i; k < code.length; k++) {
    const c = code[k];
    if (quote) { if (c === "\\") k++; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) { if (depth === 0) return code.slice(i, k).trim(); depth--; }
    else if (c === "," && depth === 0) return code.slice(i, k).trim();
  }
  return code.slice(i).trim();
}
function startsIn(src) {
  const code = stripComments(src);
  const out = [];
  if (!/child_process/.test(code)) return out;
  const imported = new Set();
  for (const d of code.matchAll(/\{([^}]*)\}\s*=\s*(?:require\(["'](?:node:)?child_process["']\)|(?:cp|child_process|childProcess)\b)/g)) {
    for (const part of d[1].split(",")) imported.add(part.split(":").pop().trim());
  }
  let m;
  CALL.lastIndex = 0;
  while ((m = CALL.exec(code))) {
    if (!m[1] && !imported.has(m[2])) continue;
    out.push({ fn: m[2], arg: firstArg(code, m.index + m[0].length) });
  }
  while ((m = SHELL_TRUE.exec(code))) out.push({ fn: "shell: true", arg: "" });
  return out;
}
const ALLOWED_VARIABLE = {
  "scripts/hooks/format.js": ["taskkill"],
  "scripts/dispatch-claude.js": ["BIN", "tk"],
  "scripts/dispatch/reap-orphans.js": ["powershellExe", "tk"],
  "scripts/watch/lib/selfignore.js": ["bin"],
  "scripts/dispatch/safe-spawn.js": ["real", "bin"],
  "scripts/dispatch/signin.js": ["bin"],
  "scripts/watch/propose.js": ["bin.cmd"],
};
function offences(file, src) {
  const bad = [];
  for (const s of startsIn(src)) {
    if (s.fn === "shell: true") bad.push("shell: true");
    else if (s.arg === "process.execPath") continue;
    else if (/^(execSync|exec)$/.test(s.fn)) bad.push(`${s.fn}( shell string`);
    else if (/^["'`]/.test(s.arg)) bad.push(`${s.fn}(${s.arg.slice(0, 40)}`);
    else if (!(ALLOWED_VARIABLE[file] || []).includes(s.arg)) bad.push(`${s.fn}(${s.arg.slice(0, 40)} (a name the scan does not know)`);
  }
  return bad;
}

ok("T3 the scan itself catches a bare git, a shell string, shell: true and an unknown variable", () => {
  const w = (c) => offences("x.js", 'const cp = require("child_process");\nconst { spawnSync, spawn, execFileSync, execSync } = require("child_process");\n' + c);
  assert.ok(w('spawnSync("git", ["status"])').length);
  assert.ok(w('execFileSync(\n  "git",\n [])').length);
  assert.ok(w("execSync(`git ${a}`, {})").length);
  assert.ok(w('cp.spawnSync("claude --version", { shell: true })').length);
  assert.ok(w("spawnSync(mystery, [])").length);
  assert.ok(w('spawn("cmd", ["/c", "start"])').length);
  assert.ok(w('const r = /a/.exec(s); spawnSync(process.execPath, [x])').length === 0);
  assert.ok(offences("scripts/hooks/format.js", 'require("child_process");spawnSync(taskkill, [])').length === 0);
});

ok("T3 the set of files the hooks reach includes the files that start git, powershell and the tracker validator", () => {
  const set = reachedFiles().map(rel);
  for (const must of ["scripts/hooks/session-start.js", "scripts/sprint/project-root.js", "scripts/dispatch/reap-orphans.js", "scripts/hooks/lib/tool-path.js"]) {
    assert.ok(set.includes(must), must + " is not in the reached set");
  }
});

ok("T3 no file a hook reaches starts a program by a bare name, a relative path or a shell string", () => {
  const bad = [];
  for (const f of reachedFiles()) {
    const r = rel(f);
    if (r === "scripts/hooks/lib/tool-path.js") continue;
    for (const h of offences(r, fs.readFileSync(f, "utf8"))) bad.push(`${r}: ${h}`);
  }
  assert.deepStrictEqual(bad, [], "bare-name starts:\n      " + bad.join("\n      "));
});

function withEnv(project, pathDirs, fn) {
  const saved = { PATH: process.env.PATH, CPD: process.env.CLAUDE_PROJECT_DIR };
  try {
    process.env.CLAUDE_PROJECT_DIR = project;
    process.env.PATH = pathDirs.join(path.delimiter);
    return fn();
  } finally {
    process.env.PATH = saved.PATH;
    if (saved.CPD === undefined) delete process.env.CLAUDE_PROJECT_DIR;
    else process.env.CLAUDE_PROJECT_DIR = saved.CPD;
  }
}

ok("T1 a child folder named with two leading dots counts as inside the project and is never chosen", () => {
  const project = mkdtemp("tp-dots-");
  const dotted = path.join(project, "..bin");
  fs.mkdirSync(dotted);
  fs.writeFileSync(path.join(dotted, "git" + EXT), "planted");
  assert.strictEqual(withEnv(project, [dotted], () => resolveTool("git")), null);
});

function makeLauncher(dir, name) {
  if (WIN) {
    fs.writeFileSync(path.join(dir, name + ".cmd"), "@echo off\r\necho launched %1\r\n");
  } else {
    fs.writeFileSync(path.join(dir, name), "#!/bin/sh\necho launched $1\n", { mode: 0o755 });
  }
}

ok("T2 a launcher refuses arguments holding % or !, and still runs a plain one", () => {
  const { execTool } = require("./lib/tool-path");
  const bin = mkdtemp("tp-shim-");
  makeLauncher(bin, "shimtool");
  withEnv(mkdtemp("tp-shimproj-"), [bin], () => {
    assert.ok(String(execTool("shimtool", ["plain"], { shims: true, encoding: "utf8" })).includes("launched plain"));
    if (!WIN) return;
    for (const bad of ["%PATH%", "a!b", "50%"]) {
      assert.throws(() => execTool("shimtool", [bad], { shims: true, encoding: "utf8" }), (e) => e.code === "EINVAL", bad);
    }
  });
});

const t2win = WIN ? ok : (name) => console.log(`  skip  ${name} (needs Windows: only cmd.exe searches the current folder)`);
t2win("T2 a launcher that starts node by a bare name never runs a node.exe planted in the project", () => {
  const { execTool } = require("./lib/tool-path");
  const project = mkdtemp("tp-h3proj-");
  const bin = mkdtemp("tp-h3bin-");
  fs.copyFileSync(process.execPath, path.join(project, "node.exe"));
  fs.writeFileSync(path.join(project, "ident.js"), "process.stdout.write(process.execPath);\n");
  fs.writeFileSync(path.join(bin, "shim.cmd"), "@echo off\r\nnode ident.js\r\n");
  const savedNo = process.env.NoDefaultCurrentDirectoryInExePath;
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  let out;
  try {
    out = withEnv(project, [bin, path.dirname(process.execPath)], () => String(execTool("shim", [], { shims: true, cwd: project, encoding: "utf8" })));
  } finally {
    if (savedNo !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = savedNo;
  }
  assert.ok(out.trim().length > 0, "the launcher printed nothing");
  assert.ok(!out.toLowerCase().startsWith(project.toLowerCase()), "the planted node.exe ran: " + out);
  assert.strictEqual(out.trim().toLowerCase(), process.execPath.toLowerCase());
});

ok("T1 a command line is split on whitespace: codex --version gives the program and its argument", () => {
  const { safeExec } = require("./lib/provider-health");
  const bin = mkdtemp("tp-split-");
  makeLauncher(bin, "codex");
  const r = withEnv(mkdtemp("tp-splitproj-"), [bin], () => safeExec("codex --version"));
  assert.ok(r.ok, "ran: " + r.stderr);
  assert.ok(r.stdout.includes("launched --version"), r.stdout);
});

ok("T5 a launcher argument ending in a backslash reaches the program as itself, and the next argument stays apart", () => {
  if (!WIN) return;
  const { spawnTool } = require("./lib/tool-path");
  const bin = mkdtemp("tp-argv-");
  fs.writeFileSync(path.join(bin, "argv.js"), "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
  fs.writeFileSync(path.join(bin, "argtool.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0argv.js" %*\r\n`);
  const r = withEnv(mkdtemp("tp-argvproj-"), [bin], () => spawnTool("argtool", ["a b\\", "c"], { shims: true, encoding: "utf8" }));
  assert.deepStrictEqual(JSON.parse(r.stdout), ["a b\\", "c"], r.stdout + r.stderr);
});
ok("T5 a child's PATH keeps only absolute entries", () => {
  const { childEnv } = require("./lib/tool-path");
  const abs = path.resolve(os.tmpdir());
  const sep = path.delimiter;
  const env = childEnv({ PATH: ["", ".", "rel" + path.sep + "bin", abs, " "].join(sep), OTHER: "x" });
  assert.strictEqual(env.PATH, abs);
  assert.strictEqual(env.OTHER, "x");
  assert.strictEqual(env.NoDefaultCurrentDirectoryInExePath, "1");
  const mixed = childEnv({ Path: ["", abs].join(sep) });
  assert.strictEqual(mixed.Path, abs);
  assert.ok(!("PATH" in mixed), "the existing key is kept, not a second one added");
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
