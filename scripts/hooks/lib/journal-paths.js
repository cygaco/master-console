"use strict";
const fs = require("fs");
const path = require("path");

const DEFAULT_ROOT = path.resolve(__dirname, "..", "..", "..");

const START = "# >>> MC runtime (managed, do not edit) >>>";
const END = "# <<< MC runtime <<<";

const KEEP_KEYS = new Set([
  "decisions",
  "decisionLedger",
  "store",
  "oneshotStore",
  "oneshotRetros",
  "karpathyRuns",
  "reportsDir",
  "briefsCurrent",
  "clonesCurrent",
  "importsCurrent",
  "judgmentRecommendations",
  "sprintRoot",
  "sprintCurrent",
  "sprintProgress",
  "sprintActiveRegistry",
  "sprintSprints",
  "sprintHistory",
  "sprintPlanContracts",
  "sprintTickets",
  "sprintIssues",
  "sprintExternalServices",
  "sprintReleases",
  "sprintFullReports",
  "sprintApprovals",
  "sprintDecisions",
  "sprintRalph",
  "sprintCheckpoints",
  "sprintRequirements",
]);

const NEVER_IGNORE = Object.freeze([
  ".claude/agents/president/_system/beta/judgement-model.md",
  ".claude/agents/president/_system/beta/judgement-model-recommendations.md",
  ".claude/project/reference/",
  ".claude/project/decisions/decision-ledger.jsonl",
  ".claude/agents/store.json",
  "trackers/",
  "_docs/",
  "_reports/",
  "DUMP.md",
]);

const PATTERN_LINES = Object.freeze([
  "/.claude/agents/**/events.jsonl",
  "/.claude/agents/**/beta/mined/",
  "/.claude/agents/president/_system/beta/my-preferences.md",
  "/.claude/.session-id",
  "/.claude/.session-prompts.log",
  "/.claude/.session-tracking.jsonl",
  "/.claude/.session-checkpoint.json",
  "/.claude/agents/*/.workspace/",
  "/.claude/worktrees/",
]);

const COVERED_BY_PATTERN = Object.freeze([
  /^\.claude\/agents\/(?:.+\/)?events\.jsonl$/,
  /^\.claude\/agents\/(?:.+\/)?beta\/mined(?:\/|$)/,
]);

function norm(p) {
  return String(p || "")
    .split("\\")
    .join("/")
    .replace(/^\.\//, "")
    .replace(/\/$/, "");
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

const REQUIRED_KEYS = Object.freeze([
  "planArchive",
  "compactSummary",
  "agentResultHashes",
  "lastCheckpoint",
  "sessionStartCommit",
  "storeLock",
  "buildsDir",
  "mcState",
  "mcBackup",
  "betaConsultDir",
]);

function loadRegistry(root = DEFAULT_ROOT) {
  const file = path.join(root, "framework", "paths.registry.json");
  let reg;
  try {
    reg = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new Error(`the path registry (${file}) could not be read: ${e.code || e.message}`);
  }
  if (!reg || typeof reg.paths !== "object" || !reg.paths || !Object.keys(reg.paths).length) {
    throw new Error(`the path registry (${file}) lists no paths`);
  }
  return reg.paths;
}

function shippedDests(root = DEFAULT_ROOT) {
  const m = readJson(path.join(root, ".claude", "framework-manifest.json"));
  const out = [];
  if (m && m.assets) {
    for (const list of Object.values(m.assets)) {
      for (const a of Array.isArray(list) ? list : []) if (a && a.dest) out.push(norm(a.dest));
    }
  }
  return out;
}

function isKept(key) {
  return KEEP_KEYS.has(key);
}

function journalEntries(root = DEFAULT_ROOT) {
  const registry = loadRegistry(root);
  const shipped = shippedDests(root);
  const never = NEVER_IGNORE.map(norm);
  const entries = [];
  for (const [key, o] of Object.entries(registry)) {
    if (!o || o.owner !== "runtime" || isKept(key)) continue;
    const rel = norm(o.path);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const under = shipped.filter((f) => f === rel || f.startsWith(rel + "/"));
    if (under.includes(rel) || (under.length && o.kind !== "dir")) continue;
    if (never.some((n) => n === rel || n.startsWith(rel + "/"))) continue;
    if (COVERED_BY_PATTERN.some((re) => re.test(rel))) continue;
    entries.push({ key, rel, kind: o.kind, shippedUnder: under });
  }
  const missing = REQUIRED_KEYS.filter((k) => !entries.some((e) => e.key === k));
  if (missing.length) {
    throw new Error(`the path registry is missing journal paths (${missing.join(", ")}) — the ignore block was not built`);
  }
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return entries;
}

function folderLinesLettingShippedThrough(dir, files) {
  const lines = ["/" + dir + "/*"];
  const subdirs = new Map();
  for (const f of files) {
    const rest = f.slice(dir.length + 1);
    const i = rest.indexOf("/");
    if (i < 0) lines.push("!/" + f);
    else {
      const sub = dir + "/" + rest.slice(0, i);
      if (!subdirs.has(sub)) subdirs.set(sub, []);
      subdirs.get(sub).push(f);
    }
  }
  for (const [sub, list] of subdirs) lines.push("!/" + sub + "/", ...folderLinesLettingShippedThrough(sub, list));
  return lines;
}

function journalIgnoreLines(root = DEFAULT_ROOT) {
  const entries = journalEntries(root);
  const dirs = entries.filter((e) => e.kind === "dir").map((e) => e.rel);
  const lines = [];
  for (const e of entries) {
    if (dirs.some((d) => d !== e.rel && e.rel.startsWith(d + "/"))) continue;
    if (e.kind === "dir" && e.shippedUnder.length) lines.push(...folderLinesLettingShippedThrough(e.rel, e.shippedUnder));
    else lines.push("/" + e.rel + (e.kind === "dir" ? "/" : ""));
  }
  for (const p of PATTERN_LINES) if (!lines.includes(p)) lines.push(p);
  return lines;
}

function renderBlock(root = DEFAULT_ROOT, eol = "\n") {
  return [START, ...journalIgnoreLines(root), END].join(eol);
}

module.exports = {
  START,
  END,
  KEEP_KEYS,
  REQUIRED_KEYS,
  NEVER_IGNORE,
  PATTERN_LINES,
  loadRegistry,
  shippedDests,
  journalEntries,
  journalIgnoreLines,
  renderBlock,
};
