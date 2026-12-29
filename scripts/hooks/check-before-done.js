#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");

const RECORD_REL = ".mc/check/last.json";
const COUNT_REL = ".mc/check/stop-refusals.json";
const MAX_REFUSALS = 2;
const MAX_COUNT = 10;
const MAX_BYTES = 64 * 1024;
const AHEAD_MS = 5 * 60 * 1000;
const CHECK_SCRIPT = "node scripts/check.mjs";
const CHECK_FILE = "scripts/check.mjs";
const MAX_PACKAGE_BYTES = 1024 * 1024;
const STEP_NAMES = ["types", "lint", "tangles", "leftovers", "copy-paste", "unit tests", "sign-in safety tests", "auth seam", "browser test"];
const UNSEEN = /^(\.mc|\.claude|_mc)\/|\.md$/i;
const OPTIONAL_STEPS = ["unit tests", "sign-in safety tests", "auth seam"];
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/;
const GIT_LOCATION_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"];

function resolveRoot() {
  const named = process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, "..", "..");
  try {
    const { requireProjectRoot } = require("../sprint/project-root");
    return requireProjectRoot("check-before-done", { hook: true }) || named;
  } catch {
    return named;
  }
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function parseObject(text) {
  try {
    const v = JSON.parse(text.replace(/^\uFEFF/, ""));
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

function readStdin() {
  try {
    return parseObject(fs.readFileSync(0, "utf8"));
  } catch {
    return null;
  }
}

function readProject(root, rel, max) {
  const { assertInside, readCapped } = require("./lib/plain/safefs");
  try {
    const file = assertInside(root, rel);
    return fs.existsSync(file) ? readCapped(file, max) : undefined;
  } catch {
    return null;
  }
}

function readOwn(root, rel) {
  const text = readProject(root, rel, MAX_BYTES);
  if (text === undefined) return {};
  return text === null ? null : parseObject(text);
}

function hasOurCheck(root) {
  const text = readProject(root, "package.json", MAX_PACKAGE_BYTES);
  const scripts = text ? parseObject(text)?.scripts : null;
  return scripts?.check === CHECK_SCRIPT && fs.existsSync(path.join(root, CHECK_FILE));
}

function git(root, args, none) {
  const { spawnTool } = require("./lib/tool-path");
  const env = { ...process.env };
  for (const k of GIT_LOCATION_ENV) delete env[k];
  const r = spawnTool("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 8000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.status === none && !r.error) return "";
  if (r.status !== 0 || r.error) throw Object.assign(new Error("git could not answer"), { status: r.status });
  return r.stdout;
}

function filtersOff(root) {
  const out = git(root, ["config", "--show-scope", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process)$"], 1);
  const args = [];
  for (const line of out.split(/\r?\n/)) {
    const [scope, key] = line.split("\t");
    if (scope !== "local" && scope !== "worktree") continue;
    const name = key.slice(0, key.lastIndexOf("."));
    if (name.includes("=")) throw new Error("a filter that cannot be switched off");
    args.push("-c", `${name}.clean=`, "-c", `${name}.process=`, "-c", `${name}.required=false`);
  }
  return args;
}

function status(root, args) {
  const empty = git(root, ["hash-object", "-t", "tree", "--stdin"]).trim();
  try {
    return git(root, [`--attr-source=${empty}`, ...args]);
  } catch (error) {
    if (error.status !== 129) throw error;
    return git(root, args);
  }
}

function changedFiles(root) {
  const off = filtersOff(root);
  const prefix = git(root, ["rev-parse", "--show-prefix"]).replace(/\r?\n$/, "");
  const parts = status(root, [...off, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=dirty", "--", "."]).split("\0");
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const file = parts[i].slice(3);
    if (/[RC]/.test(parts[i].slice(0, 2))) i++;
    if (!file.startsWith(prefix)) continue;
    const rel = file.slice(prefix.length);
    if (!UNSEEN.test(rel)) files.push(rel);
  }
  return files;
}

function newestChange(root, files) {
  let newest = 0;
  for (const rel of files) {
    try {
      newest = Math.max(newest, Math.floor(fs.lstatSync(path.join(root, rel)).mtimeMs));
    } catch {
    }
  }
  return newest;
}

function allStepsPassed(steps) {
  if (!Array.isArray(steps) || steps.length !== STEP_NAMES.length) return false;
  const maySkip = (s) => s.name === "browser test" || (s.name === "leftovers" && s.report_only === true) ||
    (OPTIONAL_STEPS.includes(s.name) && s.exit === null);
  const wellFormed = (s) => isObject(s) && (s.report_only === undefined || typeof s.report_only === "boolean");
  if (!steps.every((s) => wellFormed(s) && s.ok === true && (s.skipped === false || (s.skipped === true && maySkip(s))))) return false;
  return STEP_NAMES.every((name) => steps.some((s) => s.name === name));
}

function recordTime(value) {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return ms <= Date.now() + AHEAD_MS ? ms : NaN;
}

function lastPass(root) {
  const record = readOwn(root, RECORD_REL);
  if (!record || record.schema !== "mc/check-record/v1" || record.ok !== true) return null;
  if (!allStepsPassed(record.steps)) return null;
  const at = recordTime(record.at);
  const since = record.started_at === undefined ? at : recordTime(record.started_at);
  return Number.isNaN(at) || Number.isNaN(since) ? null : { at: ISO_TIME.test(record.at) ? record.at : "unreadable", since };
}

function countRefusal(root, session) {
  const { assertInside, ensureDir, writeAtomic } = require("./lib/plain/safefs");
  const counts = readOwn(root, COUNT_REL);
  if (!counts) return false;
  const used = Object.prototype.hasOwnProperty.call(counts, session) ? counts[session] : 0;
  if (!Number.isSafeInteger(used) || used < 0 || used > MAX_COUNT || used >= MAX_REFUSALS) return false;
  const dir = path.posix.dirname(COUNT_REL);
  ensureDir(root, dir);
  const id = require("crypto").createHash("sha256").update(session).digest("hex").slice(0, 16);
  try {
    fs.writeFileSync(assertInside(root, `${dir}/stop-refusal-${id}-${used + 1}`), "", { flag: "wx" });
  } catch {
    return false;
  }
  writeAtomic(root, COUNT_REL, JSON.stringify({ ...counts, [session]: used + 1 }, null, 2) + "\n");
  return true;
}

function main() {
  const payload = readStdin();
  if (!payload) return;
  const root = resolveRoot();
  if (!hasOurCheck(root)) return;

  const { resolveSavedMode } = require("./lib/mode");
  const { MODE } = require("./lib/mode-lifecycle");
  if (resolveSavedMode(root).id !== MODE.VIBE) return;

  const files = changedFiles(root);
  if (files.length === 0) return;

  const pass = lastPass(root);
  if (pass && newestChange(root, files) <= pass.since) return;

  if (!countRefusal(root, String(payload.session_id || "unknown"))) {
    process.stderr.write("check has not passed; the report must say so.\n");
    return;
  }
  const reason =
    `Before this is done: run \`npm run check\` and make it pass (last pass: ${pass ? pass.at : "never"}). ` +
    "If it cannot pass, say so in your report and what is failing.";
  process.stdout.write(JSON.stringify({ decision: "block", reason }) + "\n");
}

try {
  main();
} catch {
}
