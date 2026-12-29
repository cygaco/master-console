#!/usr/bin/env node

const { spawnSync } = require("child_process");
const fs = require("fs");
const { resolveTool, spawnTool } = require("./hooks/lib/tool-path");
const { safeValue } = require("./mc/provider-defaults");
const { LABEL: CLAUDE_ONLY_LABEL } = require("./dispatch/claude-only-text");
const path = require("path");
const {
  scaffoldProduct,
  claudeCodeVersionAllowsInstall,
  snapshotSettingsForCarry,
  frameworkDocsToChange,
  installFrameworkDocs,
  regenerateFrameworkManifest,
  planFrameworkDoc,
  FRAMEWORK_DOC_FILES,
  refusedLink,
  populateMcMirror,
  regenerateMcManifest,
  writeProductManifest,
  writeAgentStore,
  writeProductSettings,
  ownSettingsNote,
} = require("./mc/scaffold-core");

const OK = "\x1b[32m  ✓  \x1b[0m";
const WARN = "\x1b[33m  !  \x1b[0m";
const FAIL = "\x1b[31m  ✗  \x1b[0m";
const INFO = "\x1b[36m  →  \x1b[0m";
const HEADER = "\x1b[1m";
const RESET = "\x1b[0m";

function log(status, msg, detail) {
  const icon =
    status === "ok"
      ? OK
      : status === "warn"
        ? WARN
        : status === "fail"
          ? FAIL
          : INFO;
  console.log(`${icon} ${msg}`);
  if (detail) console.log(`       ${detail}`);
}

function cmdExists(cmd) {
  return resolveTool(cmd, { shims: true, avoid: [TARGET] }) !== null;
}

const rawArgs = process.argv.slice(2);
const endOfOptions = rawArgs.indexOf("--");
const optionArgs = endOfOptions === -1 ? rawArgs : rawArgs.slice(0, endOfOptions);
const pathArgs = endOfOptions === -1 ? [] : rawArgs.slice(endOfOptions + 1);
if (optionArgs.some((a) => a === "--help" || a === "-h")) {
  console.log(
    [
      "Usage: node scripts/mc-setup.js [target-project-path] [flags]",
      "",
      "Installs MC into the target project (default: the current directory).",
      "",
      "Flags:",
      "  --dry-run              print the install plan instead of installing",
      "  --yes, -y              no questions: use the defaults (this is also the default)",
      "  --interactive          ask a few questions first (needs a terminal)",
      "  --skip-backup          do not back up existing config to .mc-backup/",
      "  --skip-manifest-check  skip the post-install manifest-coverage check",
      "  --strict-manifest      exit non-zero when the manifest-coverage check has findings",
      "  --verbose              list every kept file instead of counting them",
      "  --clean-ghosts         deletes nothing in this version; the files an earlier install record names that this release does not ship are listed with or without it",
      "  --help, -h             print this help and exit without installing",
    ].join("\n"),
  );
  process.exit(0);
}
const KNOWN_FLAGS = new Set([
  "--yes",
  "-y",
  "--interactive",
  "--dry-run",
  "--skip-backup",
  "--skip-manifest-check",
  "--strict-manifest",
  "--clean-ghosts",
  "--verbose",
]);
const argv = [...optionArgs.filter((a) => !a.startsWith("-")), ...pathArgs];
const flags = new Set(optionArgs.filter((a) => a.startsWith("-")));
const unknownFlags = [...flags].filter((f) => !KNOWN_FLAGS.has(f));
if (unknownFlags.length > 0) {
  console.error(`Unknown option: ${unknownFlags.join(" ")}`);
  console.error("Usage: node scripts/mc-setup.js [target-project-path] [--yes] [--dry-run] ...  (--help lists them)");
  process.exit(2);
}
const TARGET = path.resolve(argv[0] || ".");
const MC = path.resolve(__dirname, "..");
const YES = flags.has("--yes") || flags.has("-y");
const DRY_RUN = flags.has("--dry-run");
const VERBOSE = flags.has("--verbose");
const SKIP_BACKUP = flags.has("--skip-backup");
const SKIP_MANIFEST_CHECK = flags.has("--skip-manifest-check");
const STRICT_MANIFEST = flags.has("--strict-manifest");

if (!fs.existsSync(TARGET)) {
  console.error(`Target directory does not exist: ${TARGET}`);
  process.exit(1);
}

{
  const lines = require("./mc/lib/install-preexisting").gateLines({ target: TARGET, mcRoot: MC, verbose: VERBOSE });
  if (lines) {
    for (const l of lines) console.log(l);
    process.exit(2);
  }
}

if (!DRY_RUN && !claudeCodeVersionAllowsInstall()) process.exit(1);

{
  const { olderInstallRefusal } = require("./mc/lib/install-version-guard");
  const refusal = olderInstallRefusal(TARGET, shipVersion());
  if (refusal) {
    console.error(refusal);
    process.exit(2);
  }
}

function shipVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(MC, ".claude", "framework-manifest.json"), "utf8")).version || null;
  } catch {
    return null;
  }
}

function backupExisting() {
  if (SKIP_BACKUP) {
    log("info", "Backup skipped (--skip-backup): the files this install changes are not copied.");
    return null;
  }
  const rels = new Set(frameworkDocsToChange({ target: TARGET, mcRoot: MC }).map((p) => p.name));
  const readLatin1 = (file) => {
    try {
      return fs.readFileSync(file, "latin1");
    } catch {
      return "";
    }
  };
  if (fs.existsSync(path.join(TARGET, ".gitignore"))) {
    if (!readLatin1(path.join(TARGET, ".gitignore")).includes("# >>> MC runtime (managed, do not edit) >>>")) {
      rels.add(".gitignore");
    } else {
      try {
        const journal = require("./hooks/lib/journal-paths");
        const { ensureManagedBlock } = require("./lib/ensure-gitignore-line");
        const would = ensureManagedBlock(
          TARGET,
          { start: journal.START, end: journal.END, lines: journal.journalIgnoreLines(MC) },
          { check: true },
        );
        if (would.status === "added" || would.status === "updated") rels.add(".gitignore");
      } catch {
      }
    }
  }
  const settingsRel = ".claude/settings.json";
  if (fs.existsSync(path.join(TARGET, settingsRel)) && !/"_compiledBy"/.test(readLatin1(path.join(TARGET, settingsRel)))) {
    rels.add(settingsRel);
    if (fs.existsSync(path.join(TARGET, ".claude", "settings.local.json"))) rels.add(".claude/settings.local.json");
  }
  const todo = [...rels].filter((rel) => {
    try {
      return fs.statSync(path.join(TARGET, rel)).isFile();
    } catch {
      return false;
    }
  });
  if (todo.length === 0) {
    log(
      "info",
      "No backup taken: none of your own files that this install changes needed a copy (files the framework built are rewritten in place).",
    );
    return null;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let ts = stamp;
  for (let n = 2; fs.existsSync(path.join(TARGET, ".mc-backup", ts)); n++) ts = `${stamp}-${n}`;
  const backupRoot = path.join(TARGET, ".mc-backup", ts);
  const manifestFile = path.join(backupRoot, "BACKUP_MANIFEST.json");
  const noBackup = () => {
    log("fail", "No backup was made, so nothing was installed. Remove the link at .mc-backup, or use --skip-backup.");
    process.exit(1);
  };
  if (refusedLink(TARGET, manifestFile, log)) noBackup();
  const copied = [];
  for (const rel of todo) {
    const src = path.join(TARGET, rel);
    let linked = false;
    try {
      linked = fs.lstatSync(src).isSymbolicLink();
    } catch {
    }
    if (linked) {
      log("warn", `${rel} is a link: it is not copied into the backup`);
      continue;
    }
    if (refusedLink(TARGET, src, log)) {
      log("warn", `${rel} is reached through a link out of the project: it is not copied into the backup`);
      continue;
    }
    const dest = path.join(backupRoot, rel);
    if (refusedLink(TARGET, dest, log)) noBackup();
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    copied.push(rel);
  }
  if (copied.length === 0) {
    log("info", "No backup taken: none of the files that needed a copy could be copied (see the lines above).");
    return null;
  }
  const earlier = (() => {
    try {
      return fs
        .readdirSync(path.join(TARGET, ".mc-backup"))
        .some((d) => d !== ts && fs.existsSync(path.join(TARGET, ".mc-backup", d, "BACKUP_MANIFEST.json")));
    } catch {
      return false;
    }
  })();
  const installedBefore = recordedBefore;
  const preInstall = !earlier && !installedBefore;
  fs.writeFileSync(
    manifestFile,
    JSON.stringify(
      {
        created: new Date().toISOString(),
        pre_install: preInstall,
        files_backed_up: copied.length,
        files: copied.sort(),
        mc_version: shipVersion(),
      },
      null,
      2,
    ) + "\n",
  );
  log("ok", `Backed up ${copied.length} file(s) this install changes to .mc-backup/${ts}/`);
  log(
    "info",
    preInstall
      ? "/mc:uninstall restores from this backup."
      : "/mc:uninstall restores each file from the oldest backup that holds it.",
  );
  return backupRoot;
}

function ask(question, defaultValue) {
  const suffix = defaultValue ? `\x1b[2m [${defaultValue}]\x1b[0m` : "";
  process.stdout.write(`  ${question}${suffix} > `);
  const buf = Buffer.alloc(1024);
  let n = 0;
  try {
    n = fs.readSync(0, buf, 0, buf.length, null);
  } catch {
    n = 0;
  }
  return buf.toString("utf8", 0, n).trim() || defaultValue || "";
}

function gitOut(dir, args) {
  const r = spawnTool("git", ["-C", dir, ...args], { avoid: [TARGET], encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return r.status === 0 && typeof r.stdout === "string" ? r.stdout.trim() : null;
}

function detectMainBranch(targetDir) {
  const head = gitOut(targetDir, ["symbolic-ref", "refs/remotes/origin/HEAD"]);
  if (head) {
    const m = head.match(/origin\/(.+)$/);
    if (m) return m[1];
  }
  const branches = gitOut(targetDir, ["branch", "--list", "main", "master"]);
  if (branches) {
    if (branches.includes("main")) return "main";
    if (branches.includes("master")) return "master";
  }
  return "main";
}

function detectTool(tool) {
  if (resolveTool(tool, { shims: true, avoid: [TARGET] }) !== null) return true;
  try {
    const localBin = path.join(TARGET, "node_modules", ".bin", tool);
    if (fs.existsSync(localBin) || fs.existsSync(localBin + ".cmd")) {
      return true;
    }
  } catch {
  }
  return false;
}

console.log(`\n${HEADER}  MC Setup${RESET}`);
console.log(`  Installing into: ${TARGET}`);
console.log(`  From: ${MC}`);
console.log(`  ${"─".repeat(50)}\n`);

let errors = 0;
let warnings = 0;
let installed = 0;

console.log(`${HEADER}  PREREQUISITES${RESET}`);

const major = parseInt(process.version.slice(1));
if (major >= 20) {
  log("ok", `Node.js ${process.version}`);
} else {
  log("fail", `Node.js ${process.version} — need 20 or newer`);
  log("info", "Download from https://nodejs.org");
  errors++;
}

if (cmdExists("git")) {
  log("ok", "Git installed");
} else {
  log(
    "fail",
    "Git not found — required for version control and builder isolation",
  );
  errors++;
}

if (fs.existsSync(path.join(TARGET, ".git"))) {
  log("ok", "Target is a git repo");
} else {
  log("warn", "Target is not a git repo — some features need git");
  log("info", "Run: git init");
  warnings++;
}

if (process.platform !== "win32") {
  log(
    "warn",
    "MC is Windows-only for now. Some features may not work on this platform.",
  );
  warnings++;
}

if (errors > 0) {
  console.log(`\n${FAIL} ${errors} prerequisite(s) failed. Fix them first.`);
  process.exit(1);
}

console.log(`\n${HEADER}  PROJECT DETECTION${RESET}`);

const hasPackageJson = fs.existsSync(path.join(TARGET, "package.json"));
const hasTsConfig = fs.existsSync(path.join(TARGET, "tsconfig.json"));
const hasRequirementsTxt = fs.existsSync(path.join(TARGET, "requirements.txt"));
const hasGoMod = fs.existsSync(path.join(TARGET, "go.mod"));
const hasCargoToml = fs.existsSync(path.join(TARGET, "Cargo.toml"));

let stack = "unknown";
let framework = "unknown";
if (hasPackageJson) {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(TARGET, "package.json"), "utf8"),
    );
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (deps.next) {
      stack = "node";
      framework = "next.js";
    } else if (deps.react) {
      stack = "node";
      framework = "react";
    } else if (deps.express) {
      stack = "node";
      framework = "express";
    } else if (deps.vue) {
      stack = "node";
      framework = "vue";
    } else {
      stack = "node";
      framework = "node.js";
    }
  } catch {
    stack = "node";
  }
} else if (hasRequirementsTxt) {
  stack = "python";
  framework = "python";
} else if (hasGoMod) {
  stack = "go";
  framework = "go";
} else if (hasCargoToml) {
  stack = "rust";
  framework = "rust";
}

log("ok", `Stack: ${stack}, Framework: ${framework}`);
if (hasTsConfig) log("ok", "TypeScript detected");

log(
  "info",
  `Project name: ${path.basename(TARGET)}`,
);

const projectNameDefault = path.basename(TARGET);
const mainBranchDefault = detectMainBranch(TARGET);
const mcSourceDefault = "https://github.com/cygaco/master-console.git";

const interview = {
  projectName: projectNameDefault,
  pitch: "",
  mainBranch: mainBranchDefault,
  mcSource: mcSourceDefault,
};

function runInterview() {
  if (YES || !flags.has("--interactive")) return;
  if (!process.stdin.isTTY) {
    log("info", "--interactive needs a terminal; using the defaults");
    return;
  }
  console.log(`\n${HEADER}  INTERVIEW${RESET}`);
  console.log(`  (4 questions — press Enter to accept defaults)\n`);
  interview.projectName = ask("Project name", projectNameDefault);
  interview.pitch = ask("One-line pitch", "");
  interview.mainBranch = ask("Main branch", mainBranchDefault);
  interview.mcSource = ask("MC repo URL (for /mc:sync, /mc:check)", mcSourceDefault);
}
runInterview();

const hookTools = {
  prettier: detectTool("prettier"),
  tsc: hasTsConfig && detectTool("tsc"),
  eslint: detectTool("eslint"),
};

const installedSnapshotPath = path.join(TARGET, ".claude", "framework-installed.json");
let priorInstallRecord = null;
const recordedBefore = fs.existsSync(installedSnapshotPath);
if (recordedBefore) {
  try {
    priorInstallRecord = JSON.parse(fs.readFileSync(installedSnapshotPath, "utf8"));
  } catch {
    priorInstallRecord = null;
  }
}
const installId = require("crypto").randomBytes(16).toString("hex");
if (!DRY_RUN) {
  try {
    if (refusedLink(TARGET, installedSnapshotPath, log)) throw new Error("a link leads out of the project");
    fs.mkdirSync(path.dirname(installedSnapshotPath), { recursive: true });
    fs.writeFileSync(installedSnapshotPath, JSON.stringify({ $schema: "mc/framework-installed/v2", installId, installInProgress: true }, null, 2) + "\n");
  } catch (e) {
    console.log(
      `Not installed: .claude/framework-installed.json cannot be written (${e.code || e.message}), so nothing was installed. ` +
        "Make it writable or move it out of the project, then run the installer line again.",
    );
    process.exit(2);
  }
}

console.log(`\n${HEADER}  BACKUP${RESET}`);
let backupPath = null;
if (DRY_RUN) {
  log(
    "info",
    "[dry-run] Would back up pre-install files to .mc-backup/<ts>/",
  );
} else {
  backupPath = backupExisting();
}

if (DRY_RUN) {
  console.log(`\n${HEADER}  [dry-run] CREATING STRUCTURE — skipped${RESET}`);
} else console.log(`\n${HEADER}  CREATING STRUCTURE${RESET}`);

const dirs = [
  ".claude",
  ".claude/project/events",
  ".claude/project/memory",
  ".claude/project/maps",
  ".claude/project/reference",
  ".claude/runtime",
  ".claude/runtime/handoffs",
  ".claude/runtime/logs",
  ".claude/agents",
  ".claude/commands",
  ".claude/content",
  ".claude/dreams",
  "scripts/hooks/lib",
];

if (!DRY_RUN) {
  for (const dir of dirs) {
    const abs = path.join(TARGET, dir);
    if (!fs.existsSync(abs)) {
      if (refusedLink(TARGET, abs, log)) continue;
      fs.mkdirSync(abs, { recursive: true });
      log("info", `Created: ${dir}/`);
      installed++;
    }
  }
}

console.log(`\n${HEADER}  INSTALLING FRAMEWORK${RESET}`);

const manifestPath = path.join(MC, ".claude", "framework-manifest.json");
let shipManifest = null;
try {
  shipManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
} catch (e) {
  log(
    "fail",
    `Could not read ship-manifest at ${manifestPath} — cannot install.`,
  );
  log(
    "info",
    "Run `node scripts/generate-framework-manifest.js` in the MC repo first.",
  );
  process.exit(1);
}
log(
  "info",
  `Using ship-manifest v${shipManifest.version} (${shipManifest.total} assets + ${shipManifest.generated_files.length} generated)`,
);

const currentAssetPaths = new Set();
for (const entries of Object.values(shipManifest.assets)) {
  for (const e of entries) currentAssetPaths.add(e.dest);
}
let ghostList = [];
let ghostCounted = 0;
if (priorInstallRecord) {
  try {
    const prior = priorInstallRecord;
    const priorPaths = Array.isArray(prior.installed_files) ? prior.installed_files : [];
    const isGitSeg = (seg) => {
      const t = seg.replace(/[. ]+$/, "").toLowerCase();
      return t === ".git" || /^git~\d+$/i.test(t);
    };
    let realTarget = null;
    for (const p of priorPaths) {
      if (typeof p !== "string" || p.includes("\0") || currentAssetPaths.has(p)) continue;
      const segs = p.split(/[\\/]+/);
      if (path.isAbsolute(p) || path.win32.isAbsolute(p) || /^[A-Za-z]:/.test(p) || segs.includes("..") || segs.some(isGitSeg)) {
        ghostCounted++;
        continue;
      }
      let st;
      try {
        st = fs.lstatSync(path.join(TARGET, p));
      } catch (e) {
        if (e && (e.code === "ENOENT" || e.code === "ENOTDIR")) continue;
        ghostCounted++;
        continue;
      }
      if (!st.isFile()) {
        ghostCounted++;
        continue;
      }
      try {
        if (realTarget === null) realTarget = fs.realpathSync.native(TARGET);
        const realFile = fs.realpathSync.native(path.join(TARGET, p));
        const relIn = path.relative(realTarget, realFile);
        if (relIn === "" || relIn.startsWith("..") || path.isAbsolute(relIn) || relIn.split(/[\\/]+/).some((x) => x.toLowerCase() === ".git")) {
          ghostCounted++;
          continue;
        }
      } catch {
        ghostCounted++;
        continue;
      }
      ghostList.push(p);
    }
    if (ghostList.length > 0) {
      log("warn", `An earlier install record names ${ghostList.length} file(s) in this project that this release does not ship:`);
      for (const g of ghostList.slice(0, 10)) console.log(`         - ${safeValue(g)}`);
      if (ghostList.length > 10) console.log(`         ... and ${ghostList.length - 10} more`);
    }
    if (ghostCounted > 0) {
      if (ghostList.length > 0) {
        console.log(`         ${ghostCounted} more named outside the project, under .git, or not a plain file: not shown`);
      } else {
        log("warn", `An earlier install record names ${ghostCounted} path(s) outside the project, under .git, or not a plain file: not shown`);
      }
    }
    if (ghostList.length > 0) {
      log("info", "Remove only those you know Master Console put there; the installer deletes none of them.");
    } else if (ghostCounted === 0) {
      log("ok", "No leftover files named by an earlier install record");
    }
    if (flags.has("--clean-ghosts")) {
      log("info", "--clean-ghosts deletes nothing in this version; it only lists, as above.");
    }
  } catch {
  }
}

if (DRY_RUN) {
  console.log(`\n${HEADER}  DRY-RUN PLAN${RESET}`);
  console.log(
    `  Would install ${shipManifest.total} assets across these kinds:`,
  );
  for (const [kind, entries] of Object.entries(shipManifest.counts).sort(
    (a, b) => b[1] - a[1],
  )) {
    if (kind === "framework_doc") continue;
    let existing = 0;
    const kindEntries = shipManifest.assets[kind] || [];
    for (const e of kindEntries) {
      if (fs.existsSync(path.join(TARGET, e.dest))) existing++;
    }
    console.log(
      `    ${kind.padEnd(18, " ")} ${entries} total; ${existing} already exist (would skip)`,
    );
  }
  console.log("\n  Framework docs (the framework text goes in a marked block, your own text stays):");
  for (const name of FRAMEWORK_DOC_FILES) {
    const plan = planFrameworkDoc({ target: TARGET, mcRoot: MC, name });
    if (plan.action === "no-source") continue;
    const what =
      plan.action === "left"
        ? `left as it is (${plan.why})`
        : plan.action === "legacy"
          ? "left as it is (framework text already there)"
          : plan.action;
    console.log(`    ${name.padEnd(20, " ")} ${what}`);
  }
  console.log(
    `\n  Would generate ${shipManifest.generated_files.length} files:`,
  );
  for (const g of shipManifest.generated_files) {
    const exists = fs.existsSync(path.join(TARGET, g.dest));
    console.log(
      `    ${g.dest.padEnd(44, " ")} via ${g.builder}${exists ? " [exists]" : ""}`,
    );
  }
  if (ghostList.length > 0 || ghostCounted > 0) {
    console.log(
      `\n  An earlier install record names files this release does not ship (see above); nothing is deleted.`,
    );
  }
  console.log(
    `\n  No files were written. Re-run without --dry-run to install.\n`,
  );
  process.exit(0);
}

const SKIP_KINDS = new Set(["framework_doc"]);

const installedByKind = {};
let installedThisRun = 0;
let existingKept = 0;
let linksRefused = 0;
const linkLog = (status, msg) => {
  if (++linksRefused <= 3) log(status, msg);
};
for (const [kind, entries] of Object.entries(shipManifest.assets)) {
  if (SKIP_KINDS.has(kind)) continue;
  let n = 0;
  for (const entry of entries) {
    const src = path.join(MC, entry.src);
    const dest = path.join(TARGET, entry.dest);
    if (!fs.existsSync(src)) continue;
    if (fs.existsSync(dest)) {
      existingKept++;
      if (VERBOSE) console.log(`         kept: ${entry.dest}`);
      continue;
    }
    if (refusedLink(TARGET, dest, linkLog)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    n++;
  }
  if (n > 0) {
    installedByKind[kind] = n;
    installedThisRun += n;
  }
}
for (const [kind, n] of Object.entries(installedByKind).sort(
  (a, b) => b[1] - a[1],
)) {
  log("ok", `${kind}: ${n} files installed`);
}
installed += installedThisRun;
if (linksRefused > 3) log("warn", `${linksRefused - 3} more files not written through links out of the project`);
if (existingKept > 0) {
  log("info", `${existingKept} framework files already here, kept as they are (/mc:update brings them up to date)`);
}

{
  const { installedDelta } = scaffoldProduct({
    target: TARGET,
    mcRoot: MC,
    log,
  });
  installed += installedDelta;
}

// ── 6. Create manifest.json ─────────────────────────────
{
  const { installedDelta, projectChecksNotOff } = writeProductManifest({
    target: TARGET,
    interview,
    stack,
    framework,
    log,
  });
  installed += installedDelta;
  if (projectChecksNotOff) {
    log("fail", "Stopped before the install record: .claude/manifest.json could not be set to project checks off (see the line above). Fix or remove that file and run the installer again. The framework files copied so far stay; until an install finishes, the hooks never run this project's own scripts.");
    process.exit(1);
  }
}

{
  const { installedDelta } = writeAgentStore({ target: TARGET, log });
  installed += installedDelta;
}

const memoryFiles = [
  ".claude/project/events/events.jsonl",
  ".claude/project/memory/learnings.jsonl",
  ".claude/project/memory/traces.jsonl",
];

for (const file of memoryFiles) {
  const abs = path.join(TARGET, file);
  if (!fs.existsSync(abs)) {
    if (refusedLink(TARGET, abs, log)) continue;
    fs.writeFileSync(abs, "");
    log("info", `Created empty: ${file}`);
    installed++;
  }
}

const systemsFile = path.join(TARGET, ".claude/project/memory/systems.jsonl");
if (!fs.existsSync(systemsFile) && !refusedLink(TARGET, systemsFile, log)) {
  const now = new Date().toISOString();
  const seed = [
    {
      id: "identity",
      name: "Alex identity",
      category: "identity",
      files: ["CLAUDE.md", "AGENTS.md"],
      status: "active",
      created: now,
    },
    {
      id: "agents",
      name: "Agent team + build chains",
      category: "agents",
      dir: ".claude/agents",
      status: "active",
      created: now,
    },
    {
      id: "skills",
      name: "Skills",
      category: "capability",
      dir: ".claude/commands",
      status: "active",
      created: now,
    },
    {
      id: "hooks",
      name: "Hooks",
      category: "automation",
      dir: "scripts/hooks",
      status: "active",
      created: now,
    },
    {
      id: "memory",
      name: "Memory stores",
      category: "memory",
      keys: [
        "eventsFile",
        "learningsFile",
        "tracesFile",
        "systemsFile",
        "betaEvents",
      ],
      status: "active",
      created: now,
    },
    {
      id: "maps",
      name: "Relationship maps",
      category: "infrastructure",
      key: "maps",
      status: "active",
      created: now,
    },
    {
      id: "paths-registry",
      name: "Paths registry",
      category: "infrastructure",
      path: ".claude/paths.json",
      status: "active",
      created: now,
    },
    {
      id: "manifest",
      name: "Project manifest",
      category: "infrastructure",
      key: "manifest",
      status: "active",
      created: now,
    },
    {
      id: "settings",
      name: "Hook settings",
      category: "infrastructure",
      key: "settings",
      status: "active",
      created: now,
    },
    {
      id: "store",
      name: "Build store",
      category: "orchestration",
      key: "store",
      status: "active",
      created: now,
    },
    {
      id: "spec-graph",
      name: "Spec dependency graph",
      category: "infrastructure",
      key: "specGraph",
      status: "active",
      created: now,
    },
    {
      id: "reference-docs",
      name: "Reference documentation",
      category: "knowledge",
      key: "reference",
      status: "active",
      created: now,
    },
    {
      id: "patterns",
      name: "Engineering patterns library",
      category: "knowledge",
      key: "patterns",
      status: "active",
      created: now,
    },
    {
      id: "requirements-templates",
      name: "Requirements spec templates",
      category: "product",
      key: "requirements",
      status: "active",
      created: now,
    },
    {
      id: "installer",
      name: "Installer",
      category: "product",
      files: ["scripts/mc-setup.js", "install.ps1", "version.json"],
      status: "active",
      created: now,
    },
    {
      id: "linters",
      name: "Lint suite",
      category: "quality",
      files: ["scripts/path-lint.js"],
      status: "active",
      created: now,
    },
  ];
  const content = seed.map((e) => JSON.stringify(e)).join("\n") + "\n";
  fs.writeFileSync(systemsFile, content);
  log("ok", `Seeded systems.jsonl with 16 canonical tiers`);
  installed++;
}

let gitignoreBlockNotWritten = null;
{
  const journal = require("./hooks/lib/journal-paths");
  const { ensureManagedBlock } = require("./lib/ensure-gitignore-line");
  let res;
  try {
    res = ensureManagedBlock(TARGET, {
      start: journal.START,
      end: journal.END,
      lines: journal.journalIgnoreLines(MC),
    });
  } catch (e) {
    res = { status: "not-written", reason: e.message };
  }
  if (res.status === "added") {
    log("ok", "Added the runtime block to .gitignore");
    installed++;
  } else if (res.status === "updated") {
    log("ok", "Updated the runtime block in .gitignore");
  } else if (res.status === "current") {
    log("ok", ".gitignore runtime block already current");
  } else {
    gitignoreBlockNotWritten = res.reason || "unknown reason";
    log("warn", `.gitignore runtime block not written: ${gitignoreBlockNotWritten}`);
  }
}

// ── 8. Merge settings.json ──────────────────────────────
let settingsLeft;
let settingsWhy;
const carry = snapshotSettingsForCarry(TARGET);
process.on("exit", () => carry.cleanup());
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
  process.on(signal, () => process.exit(code));
}
const warnedHooks = new Set();
{
  const result = writeProductSettings({
    warned: warnedHooks,
    target: TARGET,
    mcRoot: MC,
    hookTools,
    log,
    HEADER,
    RESET,
    carry,
  });
  installed += result.installedDelta;
  settingsLeft = result.settingsLeft;
  settingsWhy = result.settingsWhy;
}

console.log(`\n${HEADER}  FRAMEWORK DOCS${RESET}`);
installed += installFrameworkDocs({ target: TARGET, mcRoot: MC, log }).installedDelta;

try {
  const cryptoMod = require("crypto");
  function sha256OfFile(absPath) {
    if (!absPath || !fs.existsSync(absPath)) return null;
    return cryptoMod
      .createHash("sha256")
      .update(fs.readFileSync(absPath))
      .digest("hex")
      .slice(0, 12);
  }

  const installedCommit = gitOut(MC, ["rev-parse", "HEAD"]) || null;

  const installedFiles = [];
  const perAsset = [];
  for (const [kind, entries] of Object.entries(shipManifest.assets)) {
    for (const e of entries) {
      installedFiles.push(e.dest);
      const srcAbs = path.join(MC, e.src);
      const destAbs = path.join(TARGET, e.dest);
      perAsset.push({
        id: e.id || null,
        kind,
        src: e.src,
        dest: e.dest,
        installedHash: e.sha256 || sha256OfFile(srcAbs),
        currentHashAtInstall: sha256OfFile(destAbs),
        owner: e.owner || "framework",
        mergeStrategy: e.mergeStrategy || "replace_if_unmodified",
        introducedIn: e.introducedIn || null,
      });
    }
  }

  const generated = [];
  for (const g of shipManifest.generated_files || []) {
    const destAbs = path.join(TARGET, g.dest);
    generated.push({
      dest: g.dest,
      builder: g.builder,
      idempotent: !!g.idempotent,
      hashAtInstall: sha256OfFile(destAbs),
    });
  }

  const snapshot = {
    $schema: "mc/framework-installed/v2",
    manifest_version: shipManifest.version,
    manifest_schema: shipManifest.$schema || "mc/framework-manifest/v2",
    installedVersion: shipManifest.version,
    installedCommit,
    installedAt: new Date().toISOString(),
    installId,
    source: interview.mcSource || "https://github.com/cygaco/master-console.git",
    counts: shipManifest.counts,
    installed_files: installedFiles.sort(),
    assets: perAsset.sort((a, b) => a.dest.localeCompare(b.dest)),
    generated: generated.sort((a, b) => a.dest.localeCompare(b.dest)),
  };
  if (refusedLink(TARGET, installedSnapshotPath, log)) throw new Error("a link leads out of the project");
  fs.writeFileSync(
    installedSnapshotPath,
    JSON.stringify(snapshot, null, 2) + "\n",
  );
  log(
    "ok",
    `Wrote .claude/framework-installed.json (schema v2: ${perAsset.length} assets + ${generated.length} generated)`,
  );
} catch (e) {
  log(
    "fail",
    `The install did not finish: .claude/framework-installed.json could not be written (${e.message}), and it is left marked in progress. Fix that, then run the installer line again.`,
  );
  process.exit(1);
}

{
  const { installedDelta } = populateMcMirror({
    target: TARGET,
    mcRoot: MC,
    shipManifest,
    log,
    HEADER,
    RESET,
    priorInstallRecord,
  });
  installed += installedDelta;
}

if (!settingsLeft) {
  const late = writeProductSettings({
    warned: warnedHooks,
    target: TARGET,
    mcRoot: MC,
    hookTools,
    log,
    HEADER,
    RESET,
    carry,
    updateLocalHooks: true,
  });
  installed += late.installedDelta;
  if (late.settingsLeft) {
    settingsLeft = late.settingsLeft;
    settingsWhy = late.settingsWhy;
  }
}

regenerateFrameworkManifest({ target: TARGET, mcRoot: MC, log });

const codexPresent = cmdExists("codex");
const agyPresent = cmdExists("agy");

console.log(`\n${"─".repeat(54)}`);
console.log(`${HEADER}  SETUP COMPLETE${RESET}\n`);
console.log(`  ${OK} ${installed} files installed`);
if (warnings > 0)
  console.log(`  ${WARN} ${warnings} warning(s) above`);
if (gitignoreBlockNotWritten)
  console.log(`  ${WARN} .gitignore was NOT updated (${gitignoreBlockNotWritten}) — session notes and logs are not yet kept out of git; fix that and run the installer again`);

console.log(`\n${HEADER}  PROVIDER CLIs${RESET}`);
console.log(
  `  MC routes review/security agents through other AI providers`,
);
console.log(
  `  for model diversity. Same-model review is blind to shared failure`,
);
console.log(`  modes — so review/compliance/qa run on OpenAI, and the`);
console.log(
  `  security reviewer's Gemini lab runs through Antigravity (agy).`,
);
console.log(`  Without these CLIs, most agents fall back to Claude (still works,`);
console.log(`  just loses the diversity benefit). Codex and Gemini (agy) are both`);
console.log(`  optional. The full security review needs Codex as the second lab`);
console.log(`  beside Claude; Gemini (agy) is what the one-pass review uses and is`);
console.log(`  optional in the full one. With neither signed in (or installed), a`);
console.log(`  review by Claude alone counts only while this project's Claude-only`);
console.log(`  setting is on (new installs have it on); it is labelled`);
console.log(`  "${CLAUDE_ONLY_LABEL}". The sign-in check below`);
console.log(`  shows the setting.`);
console.log(``);

if (codexPresent) {
  console.log(`  ${OK} Codex CLI detected (review agents will use OpenAI)`);
} else {
  console.log(`  ${WARN} Codex CLI missing — optional; review agents fall back to Claude`);
  console.log(`       Install:  npm i -g @openai/codex`);
  console.log(`       Auth:     codex login   (or set OPENAI_API_KEY)`);
}
if (agyPresent) {
  console.log(`  ${OK} Antigravity CLI (agy) detected (security reviewer's Gemini lab)`);
} else {
  console.log(`  ${WARN} Antigravity CLI (agy) missing — optional; agy-routed agents fall back to Claude`);
  console.log(`       Install:  the standalone Antigravity 'agy' CLI (not npm)`);
  console.log(`       Auth:     sign in to Antigravity so its ~/.gemini keyring carries a session`);
}

{
  console.log(`\n${HEADER}  SIGN-IN${RESET}`);
  const signinScript = path.join(MC, "scripts", "dispatch", "signin.js");
  const signinWish = String(require("./hooks/lib/mc-env").readEnv("SETUP_SIGNIN") || "").toLowerCase();
  const skipSignin =
    signinWish === "skip"
      ? "MC_SETUP_SIGNIN=skip"
      : process.env.NODE_TEST_CONTEXT && signinWish !== "live"
        ? "this install runs under a test runner"
        : null;
  if (skipSignin) {
    log("info", `sign-in check skipped (${skipSignin}) — run /mc:health to see which AI tools you are signed in to`);
  } else if (!fs.existsSync(signinScript)) {
    log("info", "sign-in check not installed yet — run /mc:health later to see which AI tools you are signed in to");
  } else {
    try {
      const r = spawnSync(process.execPath, [signinScript, "--refresh"], {
        cwd: TARGET,
        env: { ...process.env, CLAUDE_PROJECT_DIR: TARGET },
        encoding: "utf8",
        timeout: 90000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      for (const line of String(r.stdout || "").split(/\r?\n/).filter(Boolean)) console.log(`       ${line}`);
      if (r.error || r.status !== 0) {
        log("warn", "sign-in check did not finish cleanly — setup continues; run /mc:health to check again");
      }
    } catch {
      log("warn", "sign-in check could not run — setup continues; run /mc:health to check again");
    }
  }
}

let coverageExitCode = 0;
if (!SKIP_MANIFEST_CHECK) {
  console.log(`\n${HEADER}  MANIFEST COVERAGE${RESET}`);
  const mcZone = path.join(TARGET, "_mc");
  if (!fs.existsSync(mcZone)) {
    log("info", "_mc/ not present in target — skipping manifest coverage (legacy install layout)");
  } else {
    const validateScript = path.join(MC, "scripts/mc/manifest/validate.js");
    let coverageSummary = null;
    try {
      const { spawnSync } = require("child_process");
      const buildRes = regenerateMcManifest({ target: TARGET, mcRoot: MC, release: shipManifest.version, log });
      if (!buildRes.ok) {
      } else {
        const valRes = spawnSync(
          process.execPath,
          [validateScript, "--root", TARGET, "--json", "--mc-version", shipManifest.version],
          { encoding: "utf8" },
        );
        try {
          const parsed = JSON.parse(valRes.stdout);
          coverageSummary = parsed;
          const f = parsed.findings || {};
          const totals = {
            missing: (f.missing || []).length,
            drift: (f.drift || []).length,
            unmanifested: (f.unmanifested || []).length,
            user_modified: (f.user_modified || []).length,
            schema_violation: (f.schema_violation || []).length,
          };
          const total = Object.values(totals).reduce((a, b) => a + b, 0);
          const oc = parsed.ownerCounts || {};
          log("ok", `manifest: ${parsed.pathCount || "?"} paths; framework=${oc.framework || 0} generated=${oc.generated || 0} project=${oc.project || 0} runtime=${oc.runtime || 0}`);
          if (total === 0) {
            log("ok", "manifest coverage: CLEAN (no findings)");
          } else {
            log("warn", `manifest coverage: ${total} finding(s) — missing=${totals.missing} drift=${totals.drift} unmanifested=${totals.unmanifested} user_modified=${totals.user_modified} schema_violation=${totals.schema_violation}`);
            if (totals.unmanifested > 0) {
              log("warn", `  unmanifested (first 5): ${(f.unmanifested || []).slice(0, 5).join(", ")}`);
            }
            if (STRICT_MANIFEST) {
              coverageExitCode = 1;
              log("error", "--strict-manifest set — refusing install completion with findings");
            } else {
              log("info", "Run with --strict-manifest to refuse install on findings. Or run the installer line again with --skip-manifest-check to silence.");
            }
          }
        } catch (e) {
          log("warn", `manifest validate.js output not parseable JSON: ${e.message}`);
        }
      }
    } catch (err) {
      log("warn", `manifest coverage check failed (${err.message}) — install continues`);
    }
  }
}

function printClosing() {
  const inner = 66;
  const edge = "\x1b[33m║\x1b[0m";
  const row = (text, plain) => {
    const shown = plain === undefined ? text : plain;
    console.log(`${edge}  ${text}${" ".repeat(Math.max(0, inner - 2 - shown.length))}${edge}`);
  };
  console.log(`\n\x1b[33m╔${"═".repeat(inner)}╗\x1b[0m`);
  row("\x1b[1;33mNEXT: START A NEW CLAUDE CODE SESSION IN THIS FOLDER\x1b[0m", "NEXT: START A NEW CLAUDE CODE SESSION IN THIS FOLDER");
  row("");
  row("Terminal: run  claude  here.   Desktop app: click New session.");
  row("Already had a session open? Start a new one - no need to quit.");
  row("");
  row("Claude then offers the guided setup: say yes, or type");
  row("\x1b[1m/mc:setup\x1b[0m", "/mc:setup");
  console.log(`\x1b[33m╚${"═".repeat(inner)}╝\x1b[0m`);
  if (settingsLeft) {
    const what = settingsWhy || `${[].concat(settingsLeft).join(", ")} could not be read`;
    log(
      "warn",
      `Setup is not complete: ${what}; it was left as it is. Fix it, then run the installer line again.` + ownSettingsNote(TARGET),
    );
    process.exitCode = 3;
  }
}

if (coverageExitCode !== 0) {
  console.log(`\n${HEADER}  INSTALL REFUSED (strict manifest)${RESET}`);
  printClosing();
  process.exit(process.exitCode === 3 ? 3 : coverageExitCode);
}
printClosing();
