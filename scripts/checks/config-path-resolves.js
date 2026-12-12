#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const NAME = "config-path-resolves";

const LIST_FILE_RE = /(?:^|[.\-_])(?:allow|deny)[-_]?list(?:[.\-_][^/]*)?\.(?:json|jsonl|txt)$/i;
const NOT_CONFIG_RE = /(?:^|\/)(?:fixtures?|tests?|__tests__)\/|\.test\./;
const RUN_RECORDS_RE = /^runtime\//;

const objectEntries = (o) => (o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o) : []);
const arr = (a) => (Array.isArray(a) ? a : []);

function partitionSource() {
  let loader;
  try {
    loader = require("../open-source/partition-loader");
  } catch (e) {
    if (e.code === "MODULE_NOT_FOUND") return {};
    throw e;
  }
  const rel = path.relative(loader.PARTITION_ROOT, loader.DENYLIST_PATH).split(path.sep).join("/");
  return { [rel]: { noPaths: "a rename-partition artifact (glob patterns, future entries, and compat member/occurrence paths); its entries are validated by scripts/open-source/partition-loader.js (checkStale F7 + validateEntries + checkFreeze), not by path-resolution here" } };
}

const DATA_SOURCES = {
  "scripts/checks/provider-api-policy.allowlist.json": { entries: (j) => arr(j.allow).map((e) => ["file", e && e.path]) },
  "scripts/checks/cutover-completeness.allowlist.json": {
    entries: (j) => [...objectEntries(j.files).map((p) => ["file", p]), ...objectEntries(j.prefixes).map((p) => ["prefix", p])],
  },
  "ci/narrative-allowlist.json": { entries: (j) => arr(j.entries).map((e) => ["file", e && e.path]) },
  "scripts/checks/duplicate-doc-drift.allowlist.json": {
    entries: (j) => arr(j.pairs).flatMap((p) => arr(p && p.dirGlobs).map((g) => ["glob", `${g}${p.basename}`])),
  },
  "scripts/checks/design-system.allowlist.json": { entries: (j) => arr(j.allow).map((e) => ["file", typeof e === "string" ? e : e && e.path]) },
  "scripts/checks/mc-tracked-transients.allowlist.json": { entries: (j) => arr(j.allow).map((e) => ["file", e && e.path]) },
  "scripts/checks/mode-lifecycle-hooks-coverage.allowlist.json": { entries: (j) => objectEntries(j.wiring_pending).map((k) => ["event", k]) },
  "ci/public-allowlist.txt": { text: true, entries: (lines) => lines.map((l) => ["file", l]) },
  "scripts/checks/scan-coverage.allowlist.json": { noPaths: "keys are /scan skill names; scan-coverage.js reports a stale exclusion itself" },
  "scripts/checks/maps-coverage.allowlist.json": { noPaths: "keys are map stems or /maps skill names; maps-coverage.js reports a stale exclusion itself" },
  "scripts/checks/doc-ref-integrity.allowlist.json": { noPaths: "lists references that are allowed NOT to resolve (gitignored or written at install time)" },
  "scripts/check/privacy.allowlist.json": { noPaths: "names email addresses and domains, not paths" },
  "scripts/checks/leak-denylist.json": { noPaths: "hashed phrases, not paths" },
  "scripts/public-repo/allowlist.txt": { noPaths: "the list of files the public copy may carry; the tool that builds the copy refuses a listed path its source does not have, except the ones it seeds itself" },
  "scripts/public-repo/ci/narrative-allowlist.json": { entries: (j) => arr(j.entries).map((e) => ["file", e && e.path]) },
  "scripts/public-repo/ship-coverage-not-shipped.json": { entries: (j) => arr(j.knownNotShipped).map((e) => ["prefix", e && e.prefix]) },
  ...partitionSource(),
};

const CODE_SOURCES = [
  { file: "scripts/checks/mc-ship-coverage.js", name: "KNOWN_NOT_SHIPPED", mode: "fields", kind: "prefix" },
  { file: "scripts/checks/security-binding-lane.js", name: "CREEP_BACK_ALLOWLIST", mode: "objectKeys", kind: "file" },
  { file: "scripts/checks/liveness-read-choke-point.js", name: "CROSS_SESSION_EXEMPT", mode: "objectKeys", kind: "file" },
  { file: "scripts/checks/acceptance-read-choke-point.js", name: "CROSS_SESSION_EXEMPT", mode: "objectKeys", kind: "file" },
  { file: "scripts/checks/check-lib-single-source.js", name: "SELF_EXEMPT", mode: "strings", kind: "file" },
  { file: "scripts/checks/consult-roster-no-dispatch.js", name: "KNOWN_EXEMPTIONS", mode: "mapKeys", kind: "role" },
  { file: "scripts/checks/model-chain.js", name: "MAX_ALLOWED_ROLES", mode: "strings", kind: "role" },
  { file: "scripts/checks/model-chain.js", name: "NULL_EFFORT_ALLOW", mode: "strings", kind: "role" },
  { file: "scripts/path-lint.js", name: "SKIP_SUBSTRINGS", mode: "strings", kind: "substring" },
];

const RUNTIME_PATHS = {
  "scripts/checks/mc-ship-coverage.js#KNOWN_NOT_SHIPPED": {
    "_mc/MANIFEST.json": { writer: "scripts/mc/manifest/build.js", how: "the manifest build's default --out" },
    "RELEASES.md": { writer: "scripts/mc/release-canonical.js", how: "a release appends its row" },
    "PROJECT.md": { writer: "CLAUDE.md", how: "CLAUDE.md asks each project to create one" },
    "package-lock.json": { writer: "package.json", how: "npm install writes it beside package.json", named: false },
  },
  "scripts/checks/cutover-completeness.allowlist.json": {
    "framework/releases/": { writer: "scripts/mc/release-canonical.js", how: "a release creates framework/releases/<version>/" },
  },
  "scripts/path-lint.js#SKIP_SUBSTRINGS": {
    ".claude/runtime/": { writer: ".claude/paths.json", how: "paths.runtime: per-session state the hooks create" },
    ".claude/project/events/": { writer: ".claude/paths.json", how: "paths.events: the event log, appended at run time" },
    ".claude/project/memory/": { writer: ".claude/paths.json", how: "paths.memory: learnings and traces, appended at run time" },
    ".claude/project/maps/": { writer: ".claude/paths.json", how: "paths.maps: regenerated by /maps:all" },
    ".claude/project/sprint/": { writer: ".claude/paths.json", how: "paths.sprintRoot: records a sprint writes" },
    "_docs/": { writer: ".claude/paths.json", how: "paths.docsRoot: research and docs a project adds" },
    "_requirements/03-architecture/PATH_KEYS.md": { writer: "scripts/paths/build.js", how: "the paths build writes the reference table" },
    ".claude/dreams/": { writer: ".claude/paths.json", how: "paths.dreams: the sleep cycle's journals" },
    ".claude/agents/president/_system/oneshot/retros/": { writer: ".claude/paths.json", how: "paths.oneshotRetros: a oneshot run's retro" },
    "backups/": { writer: "scripts/dispatch/backup.js", how: "backup directories, such as the dispatch backup ring" },
    ".claude/.session-checkpoint.json": { writer: "scripts/hooks/session-tracker.js", how: "an older session-tracker hook wrote it under .claude/ and an existing install can still hold it (it now writes under .claude/runtime/)", named: false },
    ".claude/.last-checkpoint": { writer: "scripts/hooks/session-tracker.js", how: "the session-tracker hook writes it under .claude/", named: false },
    ".claude/.agent-result-hashes.json": { writer: "scripts/hooks/session-tracker.js", how: "the session-tracker hook writes it under .claude/", named: false },
    "framework/releases/": { writer: "scripts/mc/release-canonical.js", how: "a release creates framework/releases/<version>/" },
    ".mc/": { writer: "scripts/hooks/lib/mc-dirs.js", how: "an install's transactional state directory" },
  },
};

const OPTIONAL_REQUIRES = {
  "scripts/open-source/partition-loader.js": {
    reason: "the rename-map loader, which only the publishing repository carries; each consumer checks or catches its absence and skips its rename-map half",
    from: ["scripts/checks/config-path-resolves.js", "scripts/checks/cutover-completeness.js", "scripts/checks/doc-ref-integrity.js", "scripts/checks/framework-purity.js"],
  },
  "scripts/open-source/rename-mc.js": {
    reason: "the rename codemod, which only the publishing repository carries; doc-ref-integrity's legacy-rename tolerance turns off without it",
    from: ["scripts/checks/doc-ref-integrity.js"],
  },
  "scripts/watch/startup-lines.js": {
    reason: "the session watcher's start lines (installs get them; the public copy does not carry scripts/watch/); session-start.js requires it inside try/catch and starts with no watcher lines without it",
    from: ["scripts/hooks/session-start.js"],
  },
  "scripts/testsuite/enforce.js": {
    reason: "the framework's regression-seed enforcer, kept out of installs on purpose; sprint/release.js checks that the file exists before requiring it and treats its absence as a product install",
    from: ["scripts/sprint/release.js"],
  },
  "scripts/path-lint.rules.generated.json": {
    reason: "generated rules: scripts/paths/build.js writes them from the paths registry; path-lint.js requires them inside try/catch and uses its embedded rules until they exist",
    from: ["scripts/path-lint.js"],
  },
  "tests/public-repo/generator-r2.test.js": {
    reason: "the public-copy generator's test harness (makeEnv), which only the publishing repository carries; update-public-capsule.test.js requires it after an existsSync() check and skips the one case (a2) that needs it, while every update case still runs",
    from: ["scripts/mc/update-public-capsule.test.js"],
  },
  "scripts/public-repo/settings-seed.js": {
    reason: "the public copy's settings-seed compiler, which only the publishing repository carries; system/coherence.test.js runs it only when the tree carries _mc/settings/defaults.json (installs and the public copy do not) and otherwise checks the compiled .claude/settings.json",
    from: ["scripts/system/coherence.test.js"],
  },
  "migrations/2.3.1-to-2.3.2/001-untrack-transients.js": {
    reason: "migrations are engine-side and applied from the source checkout, never installed; update.js checks that the file exists before each require: it refuses with a reason when it is absent while the older step is planned (proven by scripts/mc/update-staged-check-missing.test.js), otherwise skips its own run of the step and says so in one line (proven by scripts/mc/update-untrack-every-apply.test.js), and untrack-force-matrix.test.js skips its tests without it",
    from: ["scripts/mc/update.js", "scripts/mc/untrack-force-matrix.test.js"],
  },
};
const NOT_SCRIPT_SCOPE_RE = /(?:^|\/)(?:fixtures?|__fixtures__|tests?)\/|\.test\.|(?:^|\/)test-[^/]*$/;
const SPAWN_NAMES = new Set(["spawnSync", "spawn", "execFileSync", "execFile", "execSync", "exec", "fork"]);
const REGEX_AFTER_WORD = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
const SPAWN_TARGET_RE = /^scripts\/[A-Za-z0-9_./-]+\.(?:c?m?js|sh)$/;
const CONTROL_PARENS = new Set(["if", "for", "while", "switch", "catch", "with"]);
const CONTROL_WORDS = new Set(["else", "finally", "do", "catch"]);

function scanScript(src) {
  const requires = [], computed = [], spawns = [];
  const n = src.length;
  let i = src.startsWith("#!") ? src.indexOf("\n") : 0;
  if (i < 0) i = n;
  let line = 1;
  const frames = [{ kind: "root", exists: false }];
  const parens = [];
  let parenOwner = "";
  let prev = "";
  let pending = null;
  let spawnPending = false;
  const spawnLines = new Map();
  const literals = [];
  const scope = () => frames.filter((f) => f.kind !== "tpl").pop();
  const guardHere = () => {
    for (let k = frames.length - 1; k >= 0 && frames[k].kind !== "fn"; k--) if (frames[k].kind === "try") return "try";
    return scope().exists ? "exists" : null;
  };
  const token = (type, value) => {
    if (spawnPending) { if (type === "punct" && value === "(" && !spawnLines.get(line)) spawnLines.set(line, guardHere()); spawnPending = false; }
    if (pending) {
      if (pending.stage === 0) {
        if (type === "punct" && value === "(") pending.stage = 1;
        else pending = null;
      } else if (pending.stage === 1) {
        if (type === "str") { pending.stage = 2; pending.spec = value; }
        else { computed.push({ line: pending.line }); pending = null; }
      } else {
        if (type === "punct" && value === ")") requires.push({ spec: pending.spec, line: pending.line, guard: pending.guard });
        else computed.push({ line: pending.line });
        pending = null;
      }
    }
  };
  const readQuoted = (q) => {
    let v = "";
    for (i++; i < n && src[i] !== q && src[i] !== "\n"; i++) {
      if (src[i] === "\\") { i++; if (src[i] === "\n") line++; v += src[i] || ""; } else v += src[i];
    }
    if (src[i] === q) i++;
    return v;
  };
  const readTemplate = (fresh) => {
    let v = "";
    for (; i < n; i++) {
      const c = src[i];
      if (c === "\\") { i++; if (src[i] === "\n") line++; continue; }
      if (c === "\n") { line++; v += c; continue; }
      if (c === "`") {
        i++;
        if (fresh) { literals.push({ value: v, line }); token("str", v); } else token("tpl", null);
        return;
      }
      if (c === "$" && src[i + 1] === "{") { i += 2; frames.push({ kind: "tpl" }); if (fresh) token("tpl", null); prev = "("; return; }
      v += c;
    }
  };
  while (i < n) {
    const c = src[i];
    if (c === "\n") { line++; i++; continue; }
    if (c === " " || c === "\t" || c === "\r" || c === "\uFEFF") { i++; continue; }
    if (c === "/" && src[i + 1] === "/") { while (i < n && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      for (; i < stop; i++) if (src[i] === "\n") line++;
      continue;
    }
    if (c === '"' || c === "'") { const at = line; const v = readQuoted(c); literals.push({ value: v, line: at }); token("str", v); prev = "str"; continue; }
    if (c === "`") { i++; readTemplate(true); prev = "str"; continue; }
    if (c === "/" && (prev === "" || /^[(,=:[!&|?{};+\-*%<>~^}]$/.test(prev) || REGEX_AFTER_WORD.has(prev))) {
      let j = i + 1, inClass = false;
      for (; j < n && src[j] !== "\n"; j++) {
        if (src[j] === "\\") { j++; continue; }
        if (src[j] === "[") inClass = true;
        else if (src[j] === "]") inClass = false;
        else if (src[j] === "/" && !inClass) break;
      }
      if (j < n && src[j] === "/") {
        for (i = j + 1; i < n && /[a-z]/i.test(src[i]); i++);
        token("regex", null); prev = "regex"; continue;
      }
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(src[j])) j++;
      const word = src.slice(i, j);
      const member = prev === ".";
      token("ident", word);
      if (!member && word === "require") pending = { line, guard: guardHere(), stage: 0 };
      if (word === "existsSync") scope().exists = true;
      if (SPAWN_NAMES.has(word)) spawnPending = true;
      prev = word; i = j; continue;
    }
    if (/[0-9]/.test(c)) { let j = i + 1; while (j < n && /[\w.]/.test(src[j])) j++; token("num", null); prev = "num"; i = j; continue; }
    if (c === "{") {
      const kind = prev === "try" ? "try"
        : CONTROL_WORDS.has(prev) || prev === "{" || prev === "}" || prev === ";" || prev === "" ? "block"
        : prev === ")" ? (CONTROL_PARENS.has(parenOwner) ? "block" : "fn")
        : prev === ">" ? "fn"
        : "obj";
      frames.push({ kind, exists: scope().exists });
      token("punct", c); prev = c; i++; continue;
    }
    if (c === "}") {
      const top = frames.length > 1 ? frames.pop() : null;
      i++;
      if (top && top.kind === "tpl") { readTemplate(false); prev = "str"; continue; }
      if (top && (top.kind === "block" || top.kind === "try") && top.exists) scope().exists = true;
      token("punct", c); prev = c; continue;
    }
    if (c === "(") parens.push(prev);
    else if (c === ")") parenOwner = parens.pop() || "";
    token("punct", c); prev = c; i++;
  }
  if (pending && pending.stage > 0) computed.push({ line: pending.line });
  for (const l of literals) if (spawnLines.has(l.line) && SPAWN_TARGET_RE.test(l.value)) spawns.push({ target: l.value, line: l.line, guard: spawnLines.get(l.line) });
  return { requires, computed, spawns };
}

function resolveRequire(fromRel, spec, has) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  for (const c of [base, `${base}.js`, `${base}.json`, `${base}.mjs`, `${base}.cjs`, `${base}/index.js`]) if (has(c)) return c;
  return null;
}

function closureOf({ root, scripts, has, optional = OPTIONAL_REQUIRES }) {
  const unresolved = [], computed = [], accepted = [], seen = new Set();
  const isOptional = (c) => Object.prototype.hasOwnProperty.call(optional, c);
  const judge = (f, kind, line, entry, member, opt, guard) => {
    if (opt) seen.add(`${opt}\0${f}`);
    if (member) return;
    if (opt && optional[opt].from.includes(f) && guard) { accepted.push({ source: f, line, kind, entry, target: opt, guard }); return; }
    const why = !opt ? "not in the set"
      : !optional[opt].from.includes(f) ? "an optional module, but this script is not one listed to reach it"
      : "an optional module reached without a try block or an existsSync() check before it";
    unresolved.push({ source: f, line, kind, entry, ...(opt ? { target: opt } : {}), why });
  };
  for (const f of scripts) {
    let src;
    try { src = fs.readFileSync(path.join(root, f), "utf8"); } catch { continue; }
    const s = scanScript(src);
    for (const c of s.computed) computed.push({ source: f, line: c.line });
    for (const r of s.requires) {
      if (!/^\.\.?\//.test(r.spec)) continue;
      judge(f, "require", r.line, r.spec, !!resolveRequire(f, r.spec, has), resolveRequire(f, r.spec, isOptional), r.guard);
    }
    for (const sp of s.spawns) judge(f, "spawn", sp.line, sp.target, has(sp.target), isOptional(sp.target) ? sp.target : null, sp.guard);
  }
  const inScope = new Set(scripts);
  const staleOptional = [];
  for (const [mod, o] of Object.entries(optional)) for (const from of o.from) if (inScope.has(from) && !seen.has(`${mod}\0${from}`)) staleOptional.push({ module: mod, from });
  return { unresolved, computed, optional: accepted, staleOptional };
}

function requireClosure(root, files) {
  const set = new Set(files);
  const scripts = files.filter((x) => /\.(?:c?m?js)$/.test(x) && !NOT_SCRIPT_SCOPE_RE.test(x));
  return closureOf({ root, scripts, has: (p) => set.has(p) });
}

class RunnerError extends Error {}

function trackedFiles(root) {
  const r = spawnSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new RunnerError(`git ls-files failed at ${root}`);
  return r.stdout.split("\0").filter(Boolean);
}

function constLiteral(src, name) {
  const m = new RegExp(`(?:^|\\n)\\s*(?:const|let|var)\\s+${name}\\s*=\\s*`).exec(src);
  if (!m) return null;
  let i = m.index + m[0].length;
  const start = i;
  let depth = 0;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i + 2); if (i < 0) return null; i++; continue; }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") { depth--; if (depth === 0) return src.slice(start, i + 1); }
    else if (c === ";" && depth === 0) return src.slice(start, i);
  }
  return null;
}

function codeEntries(literal, mode, kind) {
  const strip = literal.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
  const out = [];
  if (mode === "fields") {
    for (const m of strip.matchAll(/\b(?:prefix|path|file)\s*:\s*"([^"]*)"/g)) out.push([kind, m[1]]);
    for (const m of strip.matchAll(/\bmatch\s*:\s*([^,\n]*)/g)) {
      const re = /^\(?\s*\w+\s*\)?\s*=>\s*\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+)\/([a-z]*)\.test\(\s*\w+\s*\)$/.exec(m[1].trim());
      out.push(re ? ["regex", `/${re[1]}/${re[2]}`] : ["unverifiable", `predicate ${m[1].trim().slice(0, 60)}`]);
    }
  } else if (mode === "objectKeys") {
    for (const m of strip.matchAll(/(?:^|[{,\n])\s*"([^"]+)"\s*:/g)) out.push([kind, m[1]]);
  } else if (mode === "strings") {
    for (const m of strip.matchAll(/"([^"]+)"/g)) out.push([kind, m[1]]);
  } else if (mode === "mapKeys") {
    for (const m of strip.matchAll(/\[\s*"([^"]+)"\s*,/g)) out.push([kind, m[1]]);
  }
  return out;
}

function globRe(g) {
  const s = g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?|\*/g, (t) => (t === "*" ? "[^/]*" : "(?:.*/)?"));
  return new RegExp(`^${s}$`);
}

const PRIVATE_ENTRIES = {
  "scripts/checks/security-binding-lane.js#CREEP_BACK_ALLOWLIST": {
    "scripts/delta-final-gauntlet.js": "the delta oneshot final gauntlet is not carried; the entry only matters where that file exists",
  },
};

function makeResolver(root, files, runtimeUsed) {
  const set = new Set(files);
  const publishing = files.some((f) => f.startsWith("scripts/public-repo/"));
  const privateOk = (source, v) => !publishing && Boolean((PRIVATE_ENTRIES[source] || {})[v]);
  const runtimeOk = (source, v) => {
    const r = (RUNTIME_PATHS[source] || {})[v];
    if (!r || !set.has(r.writer)) return false;
    if (r.named !== false && !fs.readFileSync(path.join(root, r.writer), "utf8").includes(v.replace(/\/$/, ""))) return false;
    runtimeUsed.add(`${source}\0${v}`);
    return true;
  };
  const readJson = (rel) => {
    try { return JSON.parse(fs.readFileSync(path.join(root, rel), "utf8").replace(/^﻿/, "")); } catch { return null; }
  };
  let roles, events;
  return (source, kind, v) => {
    if (typeof v !== "string" || !v) return false;
    if (kind === "file") return set.has(v) || (v.endsWith("/") && files.some((f) => f.startsWith(v))) || runtimeOk(source, v) || privateOk(source, v);
    if (kind === "prefix") return files.some((f) => f === v || f.startsWith(v)) || runtimeOk(source, v);
    if (kind === "substring") return files.some((f) => f.includes(v)) || runtimeOk(source, v);
    if (kind === "glob") { const re = globRe(v); return files.some((f) => re.test(f)); }
    if (kind === "regex") {
      const m = /^\/(.*)\/([a-z]*)$/s.exec(v);
      let re;
      try { re = new RegExp(m[1], m[2]); } catch { return false; }
      return files.some((f) => re.test(f));
    }
    if (kind === "role") {
      if (!roles) { const j = readJson(".claude/agents/_org/role-registry.json"); roles = new Set(objectEntries(j && j.roles)); }
      return roles.has(v);
    }
    if (kind === "event") {
      if (!events) { const j = readJson(".claude/agents/_org/mode-lifecycle-hooks.json"); events = new Set(arr(j && j.events).map((e) => e && e.event)); }
      return events.has(v);
    }
    return false;
  };
}

const LOCAL_FILE = path.join(".claude", "project", "memory", "config-path-resolves.local.json");
function localDataSources(root) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(root, LOCAL_FILE), "utf8").replace(/^\uFEFF/, "");
  } catch (e) {
    if (e && e.code === "ENOENT") return null;
    throw new RunnerError(`unreadable instance-local file ${LOCAL_FILE}`);
  }
  let j;
  try { j = JSON.parse(raw); } catch { j = null; }
  const ds = j && j.dataSources;
  if (!ds || typeof ds !== "object" || Array.isArray(ds) || !Object.values(ds).every((r) => typeof r === "string" && r)) {
    throw new RunnerError(`malformed instance-local file ${LOCAL_FILE} (expected { "dataSources": { "<path>": "<reason>" } })`);
  }
  return Object.fromEntries(Object.entries(ds).map(([p, why]) => [p, { noPaths: `instance-local: ${why}` }]));
}

function run({ root, dataSources = DATA_SOURCES, codeSources = CODE_SOURCES } = {}) {
  const files = trackedFiles(root);
  const runtimeUsed = new Set();
  const resolves = makeResolver(root, files, runtimeUsed);
  const dangling = [], unverifiable = [], sources = [], skipped = [];
  let checked = 0;
  const judge = (source, kind, value) => {
    if (kind === "unverifiable") { unverifiable.push({ source, entry: value }); return; }
    checked++;
    if (!resolves(source, kind, value)) dangling.push({ source, kind, entry: value });
    else if ((RUNTIME_PATHS[source] || {})[value]) runtimeUsed.add(`${source}\0${value}`);
  };
  const local = localDataSources(root);
  if (local) dataSources = { ...dataSources, ...local };
  const tracked = new Set(files);
  const listNamed = files.filter((f) => LIST_FILE_RE.test(path.posix.basename(f)) && !NOT_CONFIG_RE.test(f));
  const discovered = listNamed.filter((f) => !RUN_RECORDS_RE.test(f));
  const runRecords = listNamed.length - discovered.length;
  if (runRecords) skipped.push({ source: "runtime/", reason: `${runRecords} list-named run record(s) under runtime/: not configuration` });
  const absent = [];
  for (const [rel, reg] of Object.entries(dataSources)) {
    if (tracked.has(rel)) continue;
    if (reg.entries) absent.push(rel);
    skipped.push({ source: rel, reason: "source file not in this tree" });
  }
  const discoveredSet = new Set(discovered);
  const registeredOnly = Object.keys(dataSources).filter((rel) => tracked.has(rel) && !discoveredSet.has(rel));
  for (const rel of [...discovered, ...registeredOnly]) {
    const reg = dataSources[rel];
    if (!reg) throw new RunnerError(`unregistered allowlist-bearing file: ${rel} (register it in ${NAME}.js DATA_SOURCES)`);
    if (reg.noPaths) { skipped.push({ source: rel, reason: reg.noPaths }); continue; }
    let raw;
    try { raw = fs.readFileSync(path.join(root, rel), "utf8").replace(/^﻿/, ""); } catch { throw new RunnerError(`unreadable allowlist: ${rel}`); }
    let parsed;
    if (reg.text) parsed = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    else { try { parsed = JSON.parse(raw); } catch { throw new RunnerError(`malformed allowlist JSON: ${rel}`); } }
    sources.push(rel);
    for (const [kind, value] of reg.entries(parsed)) judge(rel, kind, value);
  }
  for (const cs of codeSources) {
    if (!files.includes(cs.file)) { skipped.push({ source: `${cs.file}#${cs.name}`, reason: "source file not in this tree" }); continue; }
    const src = fs.readFileSync(path.join(root, cs.file), "utf8");
    const lit = constLiteral(src, cs.name);
    if (lit == null) throw new RunnerError(`registered constant ${cs.name} not found in ${cs.file} (update ${NAME}.js CODE_SOURCES)`);
    sources.push(`${cs.file}#${cs.name}`);
    for (const [kind, value] of codeEntries(lit, cs.mode, cs.kind)) judge(`${cs.file}#${cs.name}`, kind, value);
  }
  const staleRuntime = Object.entries(RUNTIME_PATHS)
    .filter(([source]) => sources.includes(source))
    .flatMap(([source, m]) => Object.keys(m).filter((k) => !runtimeUsed.has(`${source}\0${k}`)).map((k) => `${source}: ${k}`));
  const closure = requireClosure(root, files);
  return {
    dangling, unverifiable, staleRuntime, checked, sources, skipped, absent,
    unresolvedRequires: closure.unresolved,
    staleOptional: closure.staleOptional,
    optionalRequires: closure.optional,
    computedRequires: closure.computed,
  };
}

function main(argv) {
  const ri = argv.indexOf("--root");
  const root = path.resolve(ri >= 0 && argv[ri + 1] ? argv[ri + 1] : path.resolve(__dirname, "..", ".."));
  const json = argv.includes("--json");
  let r;
  try {
    r = run({ root });
  } catch (e) {
    const msg = e instanceof RunnerError ? e.message : `runner crashed: ${e && e.message}`;
    if (json) console.log(JSON.stringify({ ok: false, code: 2, error: msg }));
    else console.error(`${NAME}: ERROR — ${msg}`);
    return 2;
  }
  const ok = r.dangling.length === 0 && r.unverifiable.length === 0 && r.staleRuntime.length === 0 && r.unresolvedRequires.length === 0 && r.staleOptional.length === 0;
  if (json) console.log(JSON.stringify({ ok, code: ok ? 0 : 1, ...r }, null, 2));
  else {
    console.log(`${NAME}: ${r.checked} entr${r.checked === 1 ? "y" : "ies"} in ${r.sources.length} source(s) checked at ${root}`);
    for (const a of r.absent) console.log(`  ABSENT  ${a}: not in this tree, so it has no entries here to check`);
    for (const d of r.dangling) console.log(`  DANGLING  ${d.source}: ${d.kind} '${d.entry}' does not resolve in this tree`);
    for (const u of r.unverifiable) console.log(`  UNVERIFIABLE  ${u.source}: ${u.entry} (rewrite it as a path, prefix, glob or a one-regex predicate)`);
    for (const k of r.staleRuntime) console.log(`  STALE-RUNTIME  RUNTIME_PATHS ${k} vouches for no entry, or its writer is gone or no longer names it`);
    for (const u of r.unresolvedRequires) console.log(`  UNRESOLVED-${u.kind.toUpperCase()}  ${u.source}:${u.line} -> ${u.entry} is not in this tree${u.target ? ` (${u.why})` : ""}`);
    for (const s of r.staleOptional) console.log(`  STALE-OPTIONAL  OPTIONAL_REQUIRES ${s.module} lists ${s.from}, which no longer requires it`);
    console.log(`  limit: ${r.computedRequires.length} require(<expression>) call(s) are not resolved (a computed path is known only at run time); --json lists them`);
    console.log(`  result: ${ok ? "OK" : "FAIL"} (exit ${ok ? 0 : 1})`);
  }
  return ok ? 0 : 1;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { run, main, constLiteral, codeEntries, requireClosure, scanScript, resolveRequire, closureOf, DATA_SOURCES, CODE_SOURCES, RUNTIME_PATHS, OPTIONAL_REQUIRES, LIST_FILE_RE, RunnerError };
