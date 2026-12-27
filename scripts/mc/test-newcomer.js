#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const mcEnv = require("../hooks/lib/mc-env");
const { nodeOnlyDir } = require("../hooks/lib/tool-path");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const NOTICE_REL = ".claude/project/reference/journal-notice.txt";
const IS_WIN = process.platform === "win32";

const argv = process.argv.slice(2);
const KEEP = argv.includes("--keep");
const treeFlag = argv.indexOf("--public-tree");
const GIVEN_TREE = treeFlag >= 0 ? argv[treeFlag + 1] : null;

const problems = [];
const notes = [];
const t0 = Date.now();

function problem(msg) {
  problems.push(msg);
}
function lastLines(s, n = 6) {
  return String(s || "").split(/\r?\n/).filter(Boolean).slice(-n).join(" | ").slice(0, 600);
}
function finish(code, line) {
  process.stdout.write(`${line}\n`);
  process.exit(code);
}

function realUserFiles() {
  const home = os.homedir();
  const files = [path.join(home, ".claude", "settings.json"), path.join(home, ".gemini", "settings.json")];
  let names = [];
  try { names = fs.readdirSync(home); } catch { }
  for (const n of names) if (n.startsWith(".codex")) files.push(path.join(home, n, "config.toml"));
  const warp = path.join(home, ".warpos");
  try {
    for (const n of fs.readdirSync(warp)) files.push(path.join(warp, n));
  } catch { }
  return files;
}
function statSnapshot(files) {
  const snap = {};
  for (const f of files) {
    try {
      const st = fs.statSync(f);
      snap[f] = st.isFile() ? `${st.size}:${st.mtimeMs}` : "dir";
    } catch {
      snap[f] = "absent";
    }
  }
  return snap;
}

function findOnPath(names, dirs) {
  for (const d of dirs) for (const n of names) if (fs.existsSync(path.join(d, n))) return path.join(d, n);
  return null;
}
function scopedPath(root) {
  const dirs = [nodeOnlyDir(path.join(root, "bin")) || path.dirname(process.execPath)];
  const pathDirs = String(process.env.PATH || process.env.Path || "").split(path.delimiter).filter(Boolean);
  const git = findOnPath(IS_WIN ? ["git.exe"] : ["git"], pathDirs);
  if (!git) return null;
  dirs.push(path.dirname(git));
  if (IS_WIN) {
    let d = path.dirname(git);
    for (let i = 0; i < 4; i++, d = path.dirname(d)) {
      const usr = path.join(d, "usr", "bin");
      if (fs.existsSync(usr)) { dirs.push(usr); break; }
    }
    dirs.push(path.join(process.env.SystemRoot || "C:\\Windows", "System32"));
  } else {
    dirs.push("/usr/bin", "/bin");
  }
  return [...new Set(dirs)];
}
function buildEnv(root, pathDirs) {
  const home = path.join(root, "home");
  const tmp = path.join(root, "tmp");
  const env = {
    PATH: pathDirs.join(path.delimiter),
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    TMP: tmp,
    TEMP: tmp,
    TMPDIR: tmp,
    NO_COLOR: "1",
  };
  if (IS_WIN) {
    env.SystemRoot = process.env.SystemRoot || "C:\\Windows";
    env.windir = env.SystemRoot;
    env.ComSpec = process.env.ComSpec || path.join(env.SystemRoot, "System32", "cmd.exe");
    env.PATHEXT = process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD";
  }
  return env;
}
function withoutGitVars(env) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX|CONFIG)/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}
function run(cmd, args, opts) {
  return spawnSync(cmd, args, {
    cwd: opts.cwd,
    env: withoutGitVars(opts.env),
    encoding: "utf8",
    timeout: opts.timeout || 180_000,
    windowsHide: true,
    maxBuffer: 1 << 26,
  });
}
function git(cwd, env, ...args) {
  return run("git", ["-c", "user.name=Newcomer Test", "-c", "user.email=newcomer@example.invalid", ...args], { cwd, env });
}

const B_FILES = {
  "README.md": "# Synthetic app\n\nA small app that stands in for a person's own project.\n",
  "package.json": JSON.stringify({ name: "synthetic-app", version: "1.0.0", scripts: { test: "node -e \"process.exit(0)\"" } }, null, 2) + "\n",
  "src/index.js": "module.exports = function hello() { return 'hello'; };\n",
  "CLAUDE.md": "# My own project notes\n\nKeep functions small. Say hello politely.\n",
  "ROADMAP.md": "# Roadmap\n\n- Ship the first version\n- Add a second greeting\n",
};
function makeExistingProject(dir, env) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, body] of Object.entries(B_FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  git(dir, env, "init", "-q");
  git(dir, env, "add", ".");
  git(dir, env, "commit", "-q", "-m", "first version");
}

function crashed(r) {
  const err = `${r.stderr || ""}`;
  return Boolean(r.error) || r.signal || /\n\s+at .*\(.*:\d+:\d+\)/.test(err) || /Uncaught|TypeError|ReferenceError|SyntaxError/.test(err);
}
function isSubsequence(oldLines, newLines) {
  let i = 0;
  for (const l of newLines) if (i < oldLines.length && l === oldLines[i]) i++;
  return i === oldLines.length;
}

const INTAKE = ["--name", "Newcomer App", "--what", "a small tool that greets people", "--who", "people learning to code"];

const FIRST_BUILD_REQUEST = "Build a paid web app called Lexbox: freelance translators keep private client glossaries, encrypted in the browser with a passphrase only they know. Sign-up, glossary list, term import from a pasted CSV, delete a glossary, and pricing with a 14-day trial at $5/month. Use Next.js.";
const MERGED_DOCS = ["AGENT-STRUCTURE.md", "AGENTS.md", "ANTIGRAVITY.md", "CLAUDE.md", "CODEX.md"];
function askGate(label, projDir, env) {
  const gate = spawnSync(process.execPath, [path.join(projDir, "scripts", "first-build", "start.js"), "--gate"], {
    cwd: projDir,
    env: withoutGitVars({ ...env, CLAUDE_PROJECT_DIR: projDir, CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }),
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  let answer = null;
  try { answer = JSON.parse(gate.stdout); } catch { }
  if (gate.status !== 0 || !answer || !Array.isArray(answer.entries)) {
    problem(`${label}: the start's gate gave no answer (exit ${gate.status}): ${lastLines(gate.stderr || gate.stdout)}`);
    return false;
  }
  const uncovered = answer.entries.filter((e) => !e.by).map((e) => `${e.name} (${e.kind})`);
  const exempt = Array.isArray(answer.kept_exempt) ? answer.kept_exempt.slice().sort() : null;
  process.stderr.write(`${label}: the start's gate: would_start=${answer.would_start}${answer.why ? ` why="${answer.why}"` : ""}; kept=${answer.kept_count}; differing by design=${exempt ? exempt.join(",") : "none"}; ${answer.entries.map((e) => `${e.name}:${e.by || "NONE"}`).join(" ")}\n`);
  if (!answer.would_start) problem(`${label}: the start's gate would not start on a real install: ${answer.why}`);
  if (uncovered.length) problem(`${label}: top-level entries on no list of the start's gate: ${uncovered.join(", ")}`);
  if (answer.kept_count !== 0) problem(`${label}: the install record shows ${answer.kept_count} kept asset(s): ${(answer.kept || []).slice(0, 5).join(", ")}`);
  if (!exempt || exempt.join(",") !== MERGED_DOCS.join(",")) problem(`${label}: the assets differing from what was shipped are not exactly the five merged documents: ${exempt ? exempt.join(", ") || "none" : "no list"}`);
  return answer.would_start && !uncovered.length && answer.kept_count === 0 && Boolean(exempt) && exempt.join(",") === MERGED_DOCS.join(",");
}

function askGateFirstSession(label, projDir, pubTree, env) {
  const setup = run(process.execPath, [path.join(pubTree, "scripts", "mc-setup.js"), projDir, "--yes"], { cwd: projDir, env });
  if (setup.status !== 0 || crashed(setup)) return problem(`${label}: the installer from the public tree failed (exit ${setup.status}): ${lastLines(setup.stderr || setup.stdout)}`);
  let settings = null;
  try { settings = JSON.parse(fs.readFileSync(path.join(projDir, ".claude", "settings.json"), "utf8")); } catch { }
  if (!settings || !settings.hooks) return problem(`${label}: the install left no readable hook settings`);
  const henv = withoutGitVars({ ...env, CLAUDE_PROJECT_DIR: projDir, CLAUDE_CODE_ENTRYPOINT: "cli" });
  let ran = 0;
  for (const [ev, extra] of [["SessionStart", { source: "startup" }], ["UserPromptSubmit", { prompt: FIRST_BUILD_REQUEST }]]) {
    for (const g of settings.hooks[ev] || []) {
      for (const h of (g && g.hooks) || []) {
        const args = (Array.isArray(h.args) ? h.args : []).map((a) => String(a).split("${CLAUDE_PROJECT_DIR}").join(projDir));
        const file = args[0] ? path.resolve(args[0]) : "";
        if (h.command !== "node" || !file.startsWith(projDir + path.sep) || /plain-prompt\.js$/.test(file)) continue;
        const r = spawnSync(process.execPath, args, { cwd: projDir, env: henv, input: JSON.stringify({ hook_event_name: ev, session_id: "newcomer-first-session", cwd: projDir, ...extra }), encoding: "utf8", timeout: 60_000, windowsHide: true, maxBuffer: 1 << 26 });
        if (crashed(r)) problem(`${label}: the ${ev} hook ${path.basename(file)} crashed: ${lastLines(r.stderr)}`);
        ran++;
      }
    }
  }
  if (!ran) return problem(`${label}: no SessionStart or prompt hook ran`);
  notes.push(`${label}: ${ran} hook(s) ran before the gate`);
  askGate(label, projDir, env);
}

function firstBuildStep(label, projDir, env) {
  const hook = path.join(projDir, "scripts", "hooks", "plain-prompt.js");
  if (!fs.existsSync(hook)) {
    problem(`${label}: the install did not leave the prompt hook in the project`);
    return;
  }
  if (!askGate(label, projDir, env)) return;
  const event = { hook_event_name: "UserPromptSubmit", session_id: "newcomer-first-build", cwd: projDir, prompt: FIRST_BUILD_REQUEST };
  const r = spawnSync(process.execPath, [hook], {
    cwd: projDir,
    env: withoutGitVars({ ...env, CLAUDE_PROJECT_DIR: projDir, CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }),
    input: JSON.stringify(event),
    encoding: "utf8",
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 1 << 26,
  });
  if (r.status !== 0 || crashed(r)) {
    problem(`${label}: the prompt hook exited ${r.status} on a build request: ${lastLines(r.stderr || r.stdout)}`);
    return;
  }
  const missing = [".claude/runtime/mode.json", "TRACKER.md", ".mc/first-build.json", "_docs/briefs/first-build.md", "package.json"].filter((rel) => !fs.existsSync(path.join(projDir, ...rel.split("/"))));
  if (missing.length) {
    problem(`${label}: the first-build start left out ${missing.join(", ")}`);
    return;
  }
  let mode = null;
  try { mode = JSON.parse(fs.readFileSync(path.join(projDir, ".claude", "runtime", "mode.json"), "utf8")); } catch { }
  if (!mode || mode.mode !== "solo" || mode.activeBuild !== "first-build") problem(`${label}: the mode file does not say solo with the first-build active`);
  else notes.push(`${label}: first-build start wrote its five files`);
}

function walkProject(label, projDir, pubTree, env, opts) {
  const setup = run(process.execPath, [path.join(pubTree, "scripts", "mc-setup.js"), projDir, "--yes"], { cwd: projDir, env });
  if (setup.status !== 0 || crashed(setup)) problem(`${label}: the installer from the public tree failed (exit ${setup.status}): ${lastLines(setup.stderr || setup.stdout)}`);
  else notes.push(`${label}: installer exit 0`);

  const driver = path.join(projDir, "scripts", "bootstrap", "spinup-orchestrate.js");
  if (!fs.existsSync(driver)) {
    problem(`${label}: the install did not leave the spin-up driver in the project`);
    return;
  }
  for (const step of ["health", "trackers"]) {
    const r = run(process.execPath, [driver, step, "--json", "--in-place"], { cwd: projDir, env });
    if (r.status !== 0 || crashed(r)) problem(`${label}: the ${step} step exited ${r.status}: ${lastLines(r.stdout || r.stderr)}`);
    else notes.push(`${label}: ${step} exit 0`);
  }
  if (opts && opts.firstBuild) firstBuildStep(label, projDir, env);
  const chain = run(process.execPath, [driver, "--resume", "--json", "--in-place", ...INTAKE], { cwd: projDir, env });
  if (crashed(chain)) problem(`${label}: the spin-up driver crashed: ${lastLines(chain.stderr)}`);
  else if (chain.status !== 3) problem(`${label}: the spin-up driver should stop at its first model hand-off (exit 3) but exited ${chain.status}: ${lastLines(chain.stdout || chain.stderr)}`);
  else notes.push(`${label}: driver stopped at the model hand-off (exit 3)`);
  let status = null;
  try { status = JSON.parse(chain.stdout); } catch { }
  if (!status) problem(`${label}: the spin-up driver printed no JSON status`);

  const notice = path.join(projDir, NOTICE_REL);
  const source = path.join(REPO_ROOT, NOTICE_REL);
  if (!fs.existsSync(notice)) problem(`${label}: the shipped journal notice is missing from the project`);
  else if (!fs.existsSync(source) || !fs.readFileSync(notice).equals(fs.readFileSync(source))) problem(`${label}: the shipped journal notice differs from the source tree's`);
}

function checkExistingUntouched(projDir) {
  for (const rel of ["README.md", "package.json", "src/index.js"]) {
    const now = fs.existsSync(path.join(projDir, rel)) ? fs.readFileSync(path.join(projDir, rel), "utf8") : null;
    if (now !== B_FILES[rel]) problem(`existing project: ${rel} is not byte-identical after the install`);
  }
  const claude = fs.existsSync(path.join(projDir, "CLAUDE.md")) ? fs.readFileSync(path.join(projDir, "CLAUDE.md"), "utf8") : "";
  if (!claude.startsWith(B_FILES["CLAUDE.md"])) problem("existing project: the person's own CLAUDE.md text is no longer first and unchanged");
  else if (claude.length > B_FILES["CLAUDE.md"].length && !/Master Console framework \(managed/.test(claude.slice(B_FILES["CLAUDE.md"].length))) problem("existing project: CLAUDE.md gained text outside the managed block");
  const road = fs.existsSync(path.join(projDir, "ROADMAP.md")) ? fs.readFileSync(path.join(projDir, "ROADMAP.md"), "utf8") : "";
  if (!isSubsequence(B_FILES["ROADMAP.md"].split("\n").filter((l) => l !== ""), road.split("\n"))) problem("existing project: ROADMAP.md lost or changed a line (it may only gain lines)");
}

function main() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mc-newcomer-")));
  const dropRoot = () => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); } catch { } };
  const pathDirs = scopedPath(root);
  if (!pathDirs) { dropRoot(); return finish(0, "newcomer check SKIPPED: git was not found on PATH."); }
  const bare = findOnPath(["codex", "codex.exe", "codex.cmd", "agy", "agy.exe", "agy.cmd", "claude", "claude.exe", "claude.cmd", "gemini", "gemini.exe", "gemini.cmd", "gemini.ps1"], pathDirs);
  if (bare) { dropRoot(); return finish(1, `newcomer check FAILED: the scoped PATH holds an AI tool (${bare}); the check cannot prove the install needs none.`); }

  let code = 1;
  let line = "";
  let realFiles = [];
  try {
    for (const d of ["home", "tmp", "proj-a"]) fs.mkdirSync(path.join(root, d), { recursive: true });
    const env = buildEnv(root, pathDirs);
    realFiles = realUserFiles();
    const before = statSnapshot(realFiles);

    let pubTree = GIVEN_TREE ? path.resolve(GIVEN_TREE) : path.join(root, "public-tree");
    if (!GIVEN_TREE) {
      const head = run("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"], { cwd: REPO_ROOT, env });
      const sha = String(head.stdout || "").trim();
      if (head.status !== 0 || !/^[0-9a-f]{40}$/.test(sha) || !fs.existsSync(path.join(REPO_ROOT, "scripts", "public-repo", "generate.js"))) {
        line = "newcomer check SKIPPED: this is not a git checkout with the public tree generator.";
        code = 0;
        return;
      }
      const identity = mcEnv.readEnv("PUBLIC_IDENTITY") || path.join(os.homedir(), ".mc", "public-repo", "identity.json");
      if (!fs.existsSync(identity)) {
        line = "newcomer check SKIPPED: no public-tree identity file on this machine (the tree generator cannot run without it).";
        code = 0;
        return;
      }
      const psDir = IS_WIN ? path.join(process.env.SystemRoot || "C:\Windows", "System32", "WindowsPowerShell", "v1.0") : null;
      const genEnv = psDir && fs.existsSync(psDir) ? { ...env, PATH: [...pathDirs, psDir].join(path.delimiter) } : env;
      const gen = run(process.execPath, [
        path.join(REPO_ROOT, "scripts", "public-repo", "generate.js"),
        "--ref", sha, "--out", pubTree, "--identity", identity, "--evidence-dir", path.join(root, "evidence"),
      ], { cwd: REPO_ROOT, env: genEnv, timeout: 20 * 60_000 });
      if (gen.status !== 0) {
        problem(`the public tree could not be generated${gen.status === 2 ? " (the generator refused)" : ""} (exit ${gen.status}): ${lastLines(gen.stderr || gen.stdout)}`);
        return;
      }
    }
    if (!fs.existsSync(path.join(pubTree, "scripts", "mc-setup.js"))) {
      problem("the public tree has no scripts/mc-setup.js");
      return;
    }

    const projA = path.join(root, "proj-a");
    git(projA, env, "init", "-q");
    walkProject("new project", projA, pubTree, env, { firstBuild: true });

    const projC = path.join(root, "proj-c");
    fs.mkdirSync(projC, { recursive: true });
    git(projC, env, "init", "-q");
    askGateFirstSession("new project, first session", projC, pubTree, env);

    const projB = path.join(root, "proj-b");
    makeExistingProject(projB, env);
    walkProject("existing project", projB, pubTree, env);
    checkExistingUntouched(projB);

    const wrote = [];
    (function walk(d, depth) {
      let list = [];
      try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        if (e.isDirectory() && depth < 4) walk(path.join(d, e.name), depth + 1);
        else if (e.isFile()) wrote.push(path.join(d, e.name));
      }
    })(env.HOME, 0);
    const probe = run(process.execPath, ["-e", "process.stdout.write(require(\"os\").homedir())"], { cwd: projA, env });
    if (String(probe.stdout).trim() !== env.HOME) problem("a child did not see the temp folder as its home");
    notes.push(`temp home received ${wrote.length} file(s)`);
    const after = statSnapshot(realFiles);
    for (const f of realFiles) if (before[f] !== after[f]) problem(`a real user file changed during the check: ${f}`);
  } finally {
    if (KEEP) notes.push(`kept ${root}`);
    else {
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); } catch { }
    }
    if (!line) {
      const secs = Math.round((Date.now() - t0) / 1000);
      if (problems.length) {
        for (const p of problems) process.stderr.write(`  FAIL  ${p}\n`);
        line = `newcomer check FAILED: ${problems.length} problem(s), first: ${problems[0]} (${secs}s)`;
        code = 1;
      } else {
        line = `newcomer check PASSED: a new project and an existing project both install from the public tree and reach the first model hand-off; no watched user file changed (${realFiles.map((f) => f.replace(os.homedir(), "~").split(path.sep).join("/")).join(", ") || "none found"}) (${secs}s)${KEEP ? `; kept ${root}` : ""}`;
        code = 0;
      }
    }
    process.stdout.write(`${line}\n`);
    process.exitCode = code;
  }
}

if (require.main === module) main();

module.exports = { scopedPath };
