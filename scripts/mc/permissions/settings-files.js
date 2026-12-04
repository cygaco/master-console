"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { isNetworkPath, REFUSAL_MESSAGE } = require("../../hooks/lib/network-path.js");
const { GRANT_SCRIPT, askFirstAllow } = require("./sets.js");
const { outsideRoot } = require("../transaction.js");
const { recordFile } = require("./record.js");

class Refusal extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
    this.refusal = true;
  }
}

const settingsFile = (root) => path.join(root, ".claude", "settings.json");
const localFile = (root) => path.join(root, ".claude", "settings.local.json");
const defaultsFile = (root) => path.join(root, "_mc", "settings", "defaults.json");

function snapshotFile(root) {
  let dir = ".claude/runtime";
  try {
    const given = JSON.parse(fs.readFileSync(path.join(root, ".claude", "paths.json"), "utf8")).runtime;
    if (typeof given === "string") dir = given;
  } catch {
  }
  return path.join(root, dir, "settings-pre-turbo.json");
}

function assertInside(root) {
  const copy = path.join(root, ".mc-backup", "BACKUP_MANIFEST.json");
  for (const file of [settingsFile(root), localFile(root), snapshotFile(root), recordFile(root), copy]) {
    const why = outsideRoot(root, file);
    if (why) throw new Refusal(`${why}; nothing was changed`, 2);
  }
}

function assertIgnored(root) {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  const r = spawnSync("git", ["-C", root, "check-ignore", "-q", ".claude/settings.local.json"], { env, timeout: 30000 });
  if (r.status === 0) return;
  let inTree = r.status === 1;
  for (let dir = root; !inTree; dir = path.dirname(dir)) {
    inTree = fs.existsSync(path.join(dir, ".git"));
    if (dir === path.dirname(dir)) break;
  }
  if (!inTree) return;
  throw new Refusal(
    'Nothing was granted: git does not confirm that .claude/settings.local.json is ignored; add "/.claude/settings.local.json" to .gitignore, then run /mc:permissions again (a file git already tracks also needs "git rm --cached").',
    2,
  );
}

function projectRoot(given) {
  const raw = given !== undefined ? given : process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, "..", "..", "..");
  if (isNetworkPath(raw)) throw new Refusal(REFUSAL_MESSAGE("--root"));
  const root = path.resolve(raw);
  if (isNetworkPath(root)) throw new Refusal(REFUSAL_MESSAGE("--root"));
  if (!isInstall(root)) throw new Refusal(`no Master Console install in ${root}; nothing was changed`);
  for (const p of [path.join(root, ".claude"), settingsFile(root), localFile(root), path.join(root, ".mc-backup")]) {
    let link = false;
    try {
      link = fs.lstatSync(p).isSymbolicLink();
    } catch {
    }
    if (link) throw new Refusal(`${p} is a link; nothing was changed`);
  }
  return root;
}

function isInstall(root) {
  if (!fs.existsSync(defaultsFile(root))) return false;
  if (fs.existsSync(path.join(root, ".claude", "framework-installed.json"))) return true;
  try {
    return JSON.parse(fs.readFileSync(path.join(root, ".claude", "manifest.json"), "utf8")).mc.installed === true;
  } catch {
    return false;
  }
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function readSettings(file) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (err) {
    if (err.code === "ENOENT") return { bytes: null, obj: {}, allow: [] };
    throw err;
  }
  const bad = () => new Refusal(`${file} cannot be read as settings; it is left as it is and nothing was changed`);
  let obj;
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    obj = JSON.parse(text);
  } catch {
    throw bad();
  }
  if (!isObject(obj) || (obj.permissions !== undefined && !isObject(obj.permissions))) throw bad();
  const allow = (obj.permissions && obj.permissions.allow) || [];
  if (!Array.isArray(allow)) throw bad();
  return { bytes, text, obj, allow };
}

function writeAllow(file, doc, allow) {
  const obj = { ...doc.obj, permissions: { ...doc.obj.permissions, allow } };
  const text = doc.text || "";
  const m = /\n([ \t]+)\S/.exec(text);
  let out = JSON.stringify(obj, null, m ? m[1] : 2);
  if (!doc.bytes || text.endsWith("\n")) out += "\n";
  if (text.includes("\r\n")) out = out.replace(/\n/g, "\r\n");
  const bom = doc.bytes && doc.bytes[0] === 0xef && doc.bytes[1] === 0xbb && doc.bytes[2] === 0xbf;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, (bom ? "\uFEFF" : "") + out, { flag: "wx" });
  fs.renameSync(tmp, file);
}

function restore(file, doc) {
  if (doc.bytes) fs.writeFileSync(file, doc.bytes);
  else fs.rmSync(file, { force: true });
}

function keepCopy(root, more = []) {
  const base = path.join(root, ".mc-backup");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let name = stamp;
  for (let n = 2; fs.existsSync(path.join(base, name)); n++) name = `${stamp}-${n}`;
  const files = [];
  for (const file of [settingsFile(root), localFile(root), ...more]) {
    if (!fs.existsSync(file)) continue;
    const rel = path.relative(root, file).replace(/\\/g, "/");
    fs.mkdirSync(path.dirname(path.join(base, name, rel)), { recursive: true });
    fs.copyFileSync(file, path.join(base, name, rel), fs.constants.COPYFILE_EXCL);
    files.push(rel);
  }
  fs.mkdirSync(path.join(base, name), { recursive: true });
  const manifest = { created: new Date().toISOString(), pre_install: false, files_backed_up: files.length, files, mc_version: null };
  fs.writeFileSync(path.join(base, name, "BACKUP_MANIFEST.json"), JSON.stringify(manifest, null, 2) + "\n");
  return `.mc-backup/${name}`;
}

function compileSettings(root, { dryRun = false, drop = [] } = {}) {
  const args = [
    path.join(__dirname, "..", "settings", "compile.js"),
    "--defaults", defaultsFile(root),
    "--out", settingsFile(root),
    "--local", localFile(root),
    "--json",
  ];
  if (dryRun) args.push("--dry-run");
  const doc = readSettings(settingsFile(root));
  const runtime = path.join(root, ".claude", "runtime");
  let scratch = null;
  let madeRuntime = false;
  if (!doc.bytes) args.push("--no-carry");
  else if (drop.length > 0) {
    madeRuntime = !fs.existsSync(runtime);
    fs.mkdirSync(runtime, { recursive: true });
    scratch = fs.mkdtempSync(path.join(runtime, "permissions-scratch-"));
    const own = path.join(scratch, "settings.json");
    writeAllow(own, doc, doc.allow.filter((rule) => !drop.includes(rule)));
    args.push("--own-from", own);
  }
  let r;
  try {
    r = spawnSync(process.execPath, args, { encoding: "utf8", cwd: root });
  } finally {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    if (madeRuntime && fs.readdirSync(runtime).length === 0) fs.rmdirSync(runtime);
  }
  let res = null;
  try {
    res = JSON.parse(r.stdout);
  } catch {
  }
  if (r.status !== 0) {
    const why = (res && res.error) || (r.stderr || "").trim().slice(0, 300) || `exit ${r.status}`;
    throw new Refusal(`the settings could not be compiled: ${why}`);
  }
  return (res && res.report && res.report.lines) || [];
}

const projectAllow = (root) => [
  ...new Set([settingsFile(root), localFile(root)].flatMap((file) => readSettings(file).allow)),
];

function rowsAllowed(root, rows) {
  const allow = new Set(projectAllow(root));
  return rows.filter((row) => row.rules.every((rule) => allow.has(rule)));
}

function grantCommands(root) {
  const slashed = `${root.replace(/\\/g, "/")}/${GRANT_SCRIPT}`;
  const forward = [GRANT_SCRIPT, `./${GRANT_SCRIPT}`, slashed];
  const scripts = [...forward, ...forward.map((p) => p.replace(/\//g, "\\"))];
  return scripts
    .flatMap((p) => [p, `"${p}"`])
    .flatMap((p) => [`node ${p} default`, `node ${p} default --without R2`]);
}

function rulePattern(body) {
  const open = /(?: |:)\*$/.test(body);
  const source = (open ? body.slice(0, -2) : body)
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[\\s\\S]*");
  return new RegExp(`^${source}${open ? "(?: [\\s\\S]*)?" : ""}$`);
}

function coversGrant(rule, root) {
  const m = typeof rule === "string" && /^(?:Bash|PowerShell)(?:\(([\s\S]*)\))?$/.exec(rule.trim());
  if (!m) return false;
  if (m[1] === undefined) return true;
  const plain = m[1].replace(/["']/g, "").replace(/\\/g, "/");
  if (/(?<![a-z0-9_-])grant\.js(?![a-z0-9_])/i.test(plain)) return true;
  const pattern = rulePattern(m[1]);
  return grantCommands(root).some((command) => pattern.test(command));
}

const ASKS_AGAIN =
  "Claude Code will ask you again next time, unless its auto mode or another rule of your own allows it.";

const removedLine = (rule) =>
  `Removed an allow rule that let the grant command run without asking: ${rule}. ${ASKS_AGAIN}`;

function userWarnings(root) {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  if (isNetworkPath(dir)) return [];
  const file = path.resolve(dir, "settings.json");
  if (file === settingsFile(root)) return [];
  let allow;
  try {
    allow = readSettings(file).allow;
  } catch {
    return [`Warning: ${file} could not be read, so it was not checked for rules that let the grant command run.`];
  }
  const rules = allow.filter((rule) => coversGrant(rule, root));
  if (rules.length === 0) return [];
  return [
    `Warning: your own setting in ${file} lets the grant command run without asking (${rules.join(", ")}); Master Console leaves it.`,
  ];
}

function userCovering(root) {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  if (isNetworkPath(dir)) return { file: null, rules: [] };
  const file = path.resolve(dir, "settings.json");
  if (file === settingsFile(root)) return { file, rules: [] };
  try {
    return { file, rules: readSettings(file).allow.filter((rule) => coversGrant(rule, root)) };
  } catch {
    return { file, rules: [] };
  }
}

function allowedBeyondBookkeeping(root) {
  const own = new Set(askFirstAllow());
  return projectAllow(root).filter((rule) => !own.has(rule));
}

function stillWins(root) {
  const some = [settingsFile(root), localFile(root)].some((file) => {
    const permissions = readSettings(file).obj.permissions || {};
    return ["ask", "deny"].some((kind) => Array.isArray(permissions[kind]) && permissions[kind].length > 0);
  });
  return some ? " (an ask or deny rule of yours still wins over these)" : "";
}

const STILL_APPLY = "Settings in your own Claude Code user folder, and its auto mode, still apply.";

function parseFlags(argv, valued = []) {
  const out = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--root" || valued.includes(a)) {
      if (argv[i + 1] === undefined || argv[i + 1] === "") throw new Refusal(`${a} needs a value`, 2);
      out[a.slice(2)] = argv[++i];
    } else throw new Refusal(`unknown or refused argument: ${a}`, 2);
  }
  return out;
}

function report(err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = err.refusal ? err.code : 1;
}

module.exports = {
  Refusal,
  userCovering,
  settingsFile,
  localFile,
  snapshotFile,
  assertInside,
  assertIgnored,
  grantCommands,
  projectRoot,
  readSettings,
  writeAllow,
  restore,
  keepCopy,
  compileSettings,
  rowsAllowed,
  coversGrant,
  rulePattern,
  removedLine,
  userWarnings,
  allowedBeyondBookkeeping,
  stillWins,
  STILL_APPLY,
  parseFlags,
  report,
};
