#!/usr/bin/env node

"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const assert = require("assert");

let hookEntryLib = null;
function hookEntry() {
  if (hookEntryLib) return hookEntryLib;
  try {
    hookEntryLib = require("../../hooks/lib/hook-entry");
  } catch (err) {
    if (err && err.code === "MODULE_NOT_FOUND") {
      const e = new Error(
        `scripts/hooks/lib/hook-entry.js is missing next to this file, and these settings hold hooks that need it; nothing was written`,
      );
      e.hookEntryMissing = true;
      throw e;
    }
    throw err;
  }
  return hookEntryLib;
}

const COMPILER_VERSION = "mc/settings-compiler/v1";

function projectsOf(abs, callerRoots) {
  const out = [];
  if (path.basename(path.dirname(abs)) === ".claude") out.push(path.dirname(path.dirname(abs)));
  for (const root of callerRoots) {
    if (!root) continue;
    const rel = path.relative(path.resolve(root), abs);
    if (rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) out.push(path.resolve(root));
  }
  return out;
}

function linkRefusal(abs, roots) {
  let outsideRoot;
  try {
    ({ outsideRoot } = require("../transaction"));
  } catch {
  }
  if (typeof outsideRoot !== "function") {
    return "is not known to be inside the project (the link check, scripts/mc/transaction.js, could not be loaded)";
  }
  for (const root of roots) {
    const found = outsideRoot(root, abs);
    if (!found) continue;
    if (found.includes("resolves outside the project")) return "is not inside the project (it leads out through a link)";
    if (found.includes("does not resolve")) return "is not known to be inside the project (it goes through a link that does not resolve)";
    return "is not known to be inside the project (it cannot be checked)";
  }
  return null;
}

function localWriteRefusal(localPath, callerRoots, { copy }) {
  const why = linkRefusal(localPath, projectsOf(localPath, callerRoots));
  if (why) return why;
  const project = copy ? projectOfLocalFile(localPath) : null;
  if (!project) return null;
  const folder = linkRefusal(path.join(project, ".mc-backup", "copy"), [project]);
  return folder ? `is not rewritten: the folder for its copy, .mc-backup, ${folder}` : null;
}

function parseArgs(argv) {
  const out = {
    defaultsPath: null,
    localPath: null,
    outPath: null,
    root: process.cwd(),
    check: false,
    json: false,
    dryRun: false,
    ownFrom: null,
    priorDefaults: null,
    noCarry: false,
    updateLocalHooks: false,
    help: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--defaults") out.defaultsPath = argv[++i];
    else if (a === "--local") out.localPath = argv[++i];
    else if (a === "--out") out.outPath = argv[++i];
    else if (a === "--root") out.root = path.resolve(argv[++i]);
    else if (a === "--check") out.check = true;
    else if (a === "--json") out.json = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--own-from") out.ownFrom = argv[++i];
    else if (a === "--prior-defaults") out.priorDefaults = argv[++i];
    else if (a === "--no-carry") out.noCarry = true;
    else if (a === "--update-local-hooks") out.updateLocalHooks = true;
  }
  return out;
}

function printHelp() {
  process.stdout.write(`
scripts/mc/settings/compile.js — three-layer settings compiler

Usage:
  node scripts/mc/settings/compile.js [flags]

Flags:
  --defaults <path>   default: <root>/_mc/settings/defaults.json
  --local <path>      default: <root>/.claude/settings.local.json
  --out <path>        default: <root>/.claude/settings.json
  --root <dir>        default: cwd; resolves default paths above
  --check             read-only; exit 1 if .claude/settings.json is stale
  --json              emit summary as JSON
  --dry-run           print compiled output to stdout, no write
  --own-from <path>   settings file to look for entries of your own in; default: the out file
  --prior-defaults <path>  the defaults that file was compiled from
  --no-carry          do not move entries of your own into settings.local.json
  --update-local-hooks  rewrite earlier framework hooks in settings.local.json (saves a copy first); only an install or update asks for it
  --help, -h          show this message

Exit codes:
  0  compiled / up-to-date
  1  --check stale
  2  CLI/IO error
  3  a file to rewrite is not a JSON object; left as it is
`);
}

function sha256Buf(buf) {
  const h = crypto.createHash("sha256");
  h.update(buf);
  return h.digest("hex");
}

function readJsonFile(file) {
  return parseJsonBytes(fs.readFileSync(file), file);
}

function parseJsonBytes(bytes, file) {
  let raw;
  try {
    raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${file} is not UTF-8 text; nothing was written`);
  }
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  return JSON.parse(raw);
}

function unreadableOutReason(file) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "is not UTF-8 text";
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    const why = err.message
      .replace(/, (\.\.\.)?".*"(\.\.\.)? is not valid JSON$/s, "")
      .replace(/[\u0000-\u001f]+/g, " ");
    return `is not valid JSON (${why})`;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return "is not valid JSON (it does not hold an object)";
  }
  return null;
}

function numberTokens(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
      i++;
    } else if (c === "-" || (c >= "0" && c <= "9")) {
      const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i, i + 400));
      if (m) {
        out.push(m[0]);
        i += m[0].length;
      } else i++;
    } else i++;
  }
  return out;
}

function decimalParts(lit) {
  const m = /^(-?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(lit);
  if (!m) return null;
  const frac = m[3] || "";
  let digits = (m[2] || "") + frac;
  let exp = Number(m[4] || 0) - frac.length;
  digits = digits.replace(/^0+/, "");
  const trimmed = digits.replace(/0+$/, "");
  exp += digits.length - trimmed.length;
  return trimmed === "" ? m[1] + "|0|0" : `${m[1]}|${trimmed}|${exp}`;
}

function numberSurvives(lit) {
  const n = Number(lit);
  if (!Number.isFinite(n)) return false;
  const a = decimalParts(lit);
  const b = decimalParts(JSON.stringify(n));
  return a !== null && a === b;
}

function localRewriteRefusal(file) {
  let why;
  try {
    why = unreadableOutReason(file);
  } catch (err) {
    return `could not be read (${err.code || err.message})`;
  }
  if (why) return why;
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (err) {
    return err.code === "ENOENT" ? null : `could not be read (${err.code || err.message})`;
  }
  const text = new TextDecoder("utf-8").decode(bytes);
  for (const tok of numberTokens(text)) {
    if (!numberSurvives(tok)) return "holds a number that would change if the file were rewritten";
  }
  return null;
}

function isPlainObject(x) {
  return (
    x !== null &&
    typeof x === "object" &&
    !Array.isArray(x) &&
    Object.getPrototypeOf(x) === Object.prototype
  );
}

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
function setOwn(o, k, v) {
  Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
}

function mergeObjects(defaults, local) {
  if (!isPlainObject(defaults)) return local !== undefined ? local : defaults;
  if (!isPlainObject(local)) return defaults;
  const out = {};
  const keys = new Set([...Object.keys(defaults), ...Object.keys(local)]);
  for (const k of keys) {
    if (hasOwn(local, k) && hasOwn(defaults, k)) {
      if (isPlainObject(defaults[k]) && isPlainObject(local[k])) {
        setOwn(out, k, mergeObjects(defaults[k], local[k]));
      } else {
        setOwn(out, k, local[k]);
      }
    } else if (hasOwn(local, k)) {
      setOwn(out, k, local[k]);
    } else {
      setOwn(out, k, defaults[k]);
    }
  }
  return out;
}

function mergePermissionsBuckets(defaults = {}, local = {}) {
  const out = {};
  const buckets = new Set([
    ...Object.keys(defaults),
    ...Object.keys(local),
  ]);
  for (const bucket of buckets) {
    const dRaw = defaults[bucket];
    const lRaw = local[bucket];
    if (!BUCKETS.includes(bucket) || (dRaw !== undefined && !Array.isArray(dRaw)) || (lRaw !== undefined && !Array.isArray(lRaw))) {
      setOwn(out, bucket, lRaw !== undefined ? lRaw : dRaw);
      continue;
    }
    const d = Array.isArray(defaults[bucket]) ? defaults[bucket] : [];
    const l = Array.isArray(local[bucket]) ? local[bucket] : [];
    const seen = new Set();
    const merged = [];
    for (const item of [...d, ...l]) {
      const key = typeof item === "string" ? item : JSON.stringify(item);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    setOwn(out, bucket, merged);
  }
  return out;
}

function detectPermissionConflicts(merged) {
  const conflicts = [];
  const allow = new Set(merged.allow || []);
  const deny = new Set(merged.deny || []);
  for (const a of allow) {
    if (deny.has(a)) {
      conflicts.push({
        kind: "allow_vs_deny",
        value: a,
      });
    }
  }
  return conflicts;
}

function handlerIdent(h) {
  const type = typeof h.type === "string" && h.type ? h.type : "command";
  const what = [h.command, h.prompt, h.url].find((x) => typeof x === "string" && x !== "") || "";
  return { type, what, args: Array.isArray(h.args) ? h.args : null };
}
const handlerKey = (h) => {
  const { type, what, args } = handlerIdent(h);
  return JSON.stringify(args ? [type, what, args] : [type, what]);
};
function handlerLabel(h) {
  const { type, what, args } = handlerIdent(h);
  if (type === "command") return args ? hookEntry().hookEntryText(h) : what;
  const short = what.length > 40 ? what.slice(0, 40) + "..." : what;
  return `${type} handler${short ? ` "${short}"` : ""}`;
}

function mergeHooks(defaults = {}, local = {}) {
  const merged = {};
  const conflicts = [];
  const overrides = [];
  const events = new Set([
    ...Object.keys(defaults),
    ...Object.keys(local),
  ]);
  for (const event of events) {
    const dEntries = Array.isArray(defaults[event]) ? defaults[event] : [];
    const lEntries = Array.isArray(local[event]) ? local[event] : [];
    const byMatcher = new Map();
    for (const [layer, list] of [["defaults", dEntries], ["local", lEntries]]) {
      for (const entry of list) {
        if (!entry || typeof entry !== "object") continue;
        const matcher = entry.matcher || "*";
        if (!byMatcher.has(matcher)) byMatcher.set(matcher, []);
        const arr = Array.isArray(entry.hooks) ? entry.hooks : [];
        for (const h of arr) byMatcher.get(matcher).push({ h, layer });
      }
    }
    const eventOut = [];
    for (const [matcher, allHooks] of byMatcher) {
      const order = [];
      const byKey = new Map();
      for (const { h, layer } of allHooks) {
        if (!h || typeof h !== "object") continue;
        const k = handlerKey(h);
        if (!byKey.has(k)) {
          byKey.set(k, { defaults: [], local: [] });
          order.push(k);
        }
        const slot = byKey.get(k)[layer];
        if (!slot.some((x) => deepEqual(x, h))) slot.push(h);
      }
      const out = [];
      for (const k of order) {
        const { defaults: dl, local: ll } = byKey.get(k);
        if (ll.length > 0) {
          if (dl.length > 0 && !(dl.length === ll.length && dl.every((x) => ll.some((y) => deepEqual(x, y))))) {
            overrides.push({ kind: "hook_replaced", event, matcher, command: handlerLabel(ll[0]), defaults_entry: dl[0], local_entry: ll[0] });
          }
          out.push(...ll);
        } else {
          out.push(...dl);
        }
      }
      eventOut.push({
        matcher,
        hooks: out,
      });
    }
    setOwn(merged, event, eventOut);
  }
  return { merged, conflicts, overrides };
}

const legacyScript = (h) => hookEntry().toExecEntry(h).args[0].replace(/^\$\{CLAUDE_PROJECT_DIR\}\//, "");

const FORMER_DEFAULT_ALLOW = new Set([
  "Edit(.claude/manifest.json)",
  "Write(.claude/manifest.json)",
  "Write(.claude/project/events/**.jsonl)",
  "Write(.claude/project/memory/**.jsonl)",
  "Write(.claude/project/decisions/**.jsonl)",
  "Write(.claude/runtime/**.jsonl)",
  "Bash(node -e *fs.writeFileSync*)",
  "Bash(node -e *fs.appendFileSync*)",
  "Bash(node -e *fs.mkdirSync*)",
  "Bash(git worktree add *)",
  "Bash(git worktree remove *)",
  "Bash(git worktree prune *)",
  "Bash(git worktree move *)",
  "Bash(git rm --cached *)",
  "Bash(git reset --hard *)",
  "Bash(git restore *)",
]);

const OLDER_BROAD_ALLOW = [
  "Bash(npm run *)",
  "Bash(node *)",
  "Bash(git *)",
  "Bash(ls *)",
  "Bash(pwd)",
  "Bash(which *)",
  "Bash(cat *)",
  "Bash(head *)",
  "Read",
  "Edit",
  "Write",
  "Glob",
  "Grep",
  "Agent",
];

function olderBroadRulesSentence(rules, file, dryRun = false) {
  const named = OLDER_BROAD_ALLOW.filter((r) => rules.includes(r));
  if (named.length === 0) return null;
  const examples = [];
  if (named.includes("Bash(node *)")) examples.push("any node program");
  if (named.includes("Bash(git *)")) examples.push("any git command");
  const forExample = examples.length > 0 ? `, for example ${examples.join(" or ")}` : "";
  return (
    `Older broad allow rules ${dryRun ? "would be kept in" : "are in"} ${file}: ${named.map((r) => `"${r}"`).join(", ")}. ` +
    `They let the agent run, without asking, any command they match${forExample}; ` +
    `deleting those lines from ${file} takes them away.`
  );
}

function endingWith(lines, sentence) {
  if (!sentence) return lines;
  return [...lines.filter((l) => l !== sentence), sentence];
}

function liveSpeedRecord(file) {
  if (!fs.existsSync(file)) return false;
  let until = NaN;
  try {
    until = Date.parse(readJsonFile(file).expires_at);
  } catch {
  }
  return Number.isFinite(until) ? until > Date.now() : true;
}

function removedAllowLine(rule, speedRecord, dryRun) {
  const verb = dryRun ? "Would remove" : "Removed";
  const what = speedRecord ? "that matches one the speed profile's time-limited grant writes" : "Master Console no longer grants";
  return `${verb} an allow rule ${what}: "${rule}" — to keep it, add it to .claude/settings.local.json, which a compile keeps`;
}

function localOnlyLines(own, written, local, dryRun) {
  const out = flatten({ permissions: written });
  const kept = flatten({ permissions: local.permissions });
  const tail = dryRun
    ? "would stay in .claude/settings.local.json, which Claude Code also reads, and would no longer be written into the shared .claude/settings.json"
    : "stays in .claude/settings.local.json, which Claude Code also reads, and is no longer written into the shared .claude/settings.json";
  const held = (map, e) => map.has(e.id) && (e.kind === "perm" || deepEqual(map.get(e.id).value, e.value));
  return [...flatten({ permissions: own && own.permissions }).values()]
    .filter((e) => (e.kind === "perm" || e.kind === "permkey") && kept.has(e.id) && !held(out, e))
    .map((e) => `${describe(e)} ${tail}`);
}

function formerFrameworkAllow(own, prior, speedRecord) {
  const compiledByUs = !!own && typeof own._compiledBy === "string" && own._compiledBy.includes("/settings-compiler/");
  return (e) => compiledByUs && FORMER_DEFAULT_ALLOW.has(e.str) && (speedRecord || prior === null || prior.has(e.id));
}

const VOLATILE = new Set(["_compiledBy", "_compiledAt", "_defaultsSha", "_localSha"]);
const BUCKETS = ["allow", "deny", "ask"];
const SEP = "\u0000";

function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (isPlainObject(v)) {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = canon(v[k]);
    return o;
  }
  return v;
}
const deepEqual = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

function flatten(s) {
  const m = new Map();
  if (!isPlainObject(s)) return m;
  const put = (e) => {
    if (!m.has(e.id)) m.set(e.id, e);
  };
  const leaves = (v, p) => {
    if (isPlainObject(v) && Object.keys(v).length > 0) {
      for (const [k, x] of Object.entries(v)) leaves(x, [...p, k]);
    } else {
      put({ id: ["top", ...p].join(SEP), kind: "top", path: p, value: v });
    }
  };
  for (const [k, v] of Object.entries(s)) {
    if (VOLATILE.has(k)) continue;
    if (k === "env" && isPlainObject(v)) {
      for (const [ek, ev] of Object.entries(v)) put({ id: `env${SEP}${ek}`, kind: "env", key: ek, value: ev });
    } else if (k === "permissions" && isPlainObject(v)) {
      for (const [pk, pv] of Object.entries(v)) {
        if (BUCKETS.includes(pk) && Array.isArray(pv)) {
          for (const item of pv) {
            const str = typeof item === "string" ? item : JSON.stringify(item);
            put({ id: `perm${SEP}${pk}${SEP}${str}`, kind: "perm", bucket: pk, item, str, value: item });
          }
        } else {
          put({ id: `permkey${SEP}${pk}`, kind: "permkey", key: pk, value: pv });
        }
      }
    } else if (k === "hooks" && isPlainObject(v)) {
      for (const [event, entries] of Object.entries(v)) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          if (!entry || typeof entry !== "object") continue;
          const matcher = entry.matcher || "*";
          for (const h of Array.isArray(entry.hooks) ? entry.hooks : []) {
            if (!h || typeof h !== "object") continue;
            const base = `hook${SEP}${event}${SEP}${matcher}${SEP}${handlerKey(h)}`;
            const label = handlerLabel(h);
            if (m.has(base) && deepEqual(m.get(base).value, h)) continue;
            const id = m.has(base) ? `${base}${SEP}${JSON.stringify(canon(h))}` : base;
            put({
              id,
              kind: "hook",
              event,
              matcher,
              rawMatcher: entry.matcher,
              command: label,
              value: h,
            });
          }
        }
      }
    } else {
      leaves(v, [k]);
    }
  }
  return m;
}

function describe(e) {
  switch (e.kind) {
    case "env":
      return `env ${e.key}`;
    case "perm":
      return `${e.bucket} "${e.str}"`;
    case "permkey":
      return `permissions.${e.key}`;
    case "hook":
      return `hook ${e.event} (matcher ${e.matcher}): ${e.command}`;
    default:
      return `setting ${e.path.join(".")}`;
  }
}

function getPath(o, p) {
  let cur = o;
  for (const k of p) {
    if (!isPlainObject(cur) || !hasOwn(cur, k)) return undefined;
    cur = cur[k];
  }
  return cur;
}

function setPath(o, p, value) {
  let cur = o;
  for (let i = 0; i < p.length - 1; i++) {
    if (!hasOwn(cur, p[i]) || cur[p[i]] === undefined) setOwn(cur, p[i], {});
    else if (!isPlainObject(cur[p[i]])) return false;
    cur = cur[p[i]];
  }
  const last = p[p.length - 1];
  if (hasOwn(cur, last) && cur[last] !== undefined) return false;
  setOwn(cur, last, value);
  return true;
}

function permissionNote(e, Dn, Lfin) {
  if (e.kind !== "perm") return "";
  const where = (b) => {
    if (b === e.bucket) return null;
    const id = `perm${SEP}${b}${SEP}${e.str}`;
    return Dn.has(id) ? "default" : Lfin && Lfin.has(id) ? "local" : null;
  };
  const word = (w, b) => (w === "default" ? `default ${b}` : `${b} in settings.local.json`);
  const d = where("deny");
  const k = where("ask");
  const a = where("allow");
  if (e.bucket === "deny") return a ? ` — your deny wins over the ${word(a, "allow")}` : "";
  if (e.bucket === "ask") {
    if (d) return ` — the ${word(d, "deny")} wins; your ask is not used`;
    return a ? (a === "default" ? " — your ask applies" : " — your ask applies over the allow in settings.local.json") : "";
  }
  if (d) return ` — your allow is kept; the ${word(d, "deny")} still applies`;
  if (k) return ` — your allow is kept; the ${word(k, "ask")} still applies`;
  return "";
}

function findOwn({ own, now, prior, local, known, dryRun = false, speedRecord = false }) {
  const S = flatten(own);
  const Dn = flatten(now);
  const Dp = known && prior ? flatten(prior) : new Map();
  const Lf = flatten(local);
  const same = (map, e) => map.has(e.id) && deepEqual(map.get(e.id).value, e.value);
  const verb = dryRun ? "Would keep" : "Kept";
  const stem = `${verb} from settings.json into settings.local.json: `;
  const carried = [];
  const notApplied = [];
  const replaced = [];
  const formerAllow = formerFrameworkAllow(own, known && prior ? Dp : null, speedRecord);
  for (const s of S.values()) {
    let e = s;
    let converted = false;
    if (e.kind === "hook" && hookEntry().isLegacyFrameworkEntry(e.value)) {
      const value = hookEntry().toExecEntry(e.value);
      const id = `hook${SEP}${e.event}${SEP}${e.matcher}${SEP}${handlerKey(value)}`;
      e = { ...e, id, command: handlerLabel(value), value };
      converted = true;
      if (same(Dn, e)) {
        replaced.push({ ...e, line: `${dryRun ? "Would replace" : "Replaced"} an earlier framework hook: ${legacyScript(s.value)}` });
        continue;
      }
    }
    if (e.kind === "perm" && e.bucket === "allow" && formerAllow(e) && !same(Lf, e) && !same(Dn, e)) {
      replaced.push({ ...e, formerAllow: true, line: removedAllowLine(e.str, speedRecord, dryRun) });
      continue;
    }
    if (converted && same(Dp, s) && !same(Lf, e)) {
      replaced.push({ ...e, line: `${dryRun ? "Would remove" : "Removed"} an earlier framework hook the new defaults no longer register there: ${legacyScript(s.value)}` });
      continue;
    }
    if (same(Lf, e) || same(Dn, e) || (!converted && same(Dp, e))) continue;
    const inLocal =
      e.kind === "top" ? getPath(local, e.path) !== undefined : Lf.has(e.id);
    if (inLocal) {
      notApplied.push(`${describe(e)}: settings.json had another value; settings.local.json's is used`);
      continue;
    }
    let tail = "";
    if (Dn.has(e.id)) {
      tail = e.kind === "hook" ? " (the default differs; your version is used)" : " (the default differs; your value is used)";
    }
    if (converted) tail += " (an earlier framework hook of yours, converted to the exec form and kept)";
    const post = known ? "" : " (possibly an older default)";
    carried.push({ ...e, pre: `${stem}${describe(e)}${tail}`, post, line: "" });
  }
  const Lfin = new Map(Lf);
  for (const c of carried) if (c.kind === "perm") Lfin.set(c.id, c);
  for (const c of carried) c.line = c.pre + permissionNote(c, Dn, Lfin) + c.post;
  if (!known) {
    carried.sort((a, b) => (b.kind === "perm" && b.bucket === "allow") - (a.kind === "perm" && a.bucket === "allow"));
  }

  const toAsk = [];
  const back = [];
  if (known && prior) {
    for (const e of Dp.values()) {
      if (!Dn.has(e.id) || S.has(e.id) || Lf.has(e.id)) continue;
      if (e.kind === "top" && getPath(own, e.path) !== undefined) continue;
      if (e.kind === "perm" && e.bucket === "allow") {
        const has = (b) => Dn.has(`perm${SEP}${b}${SEP}${e.str}`) || Lfin.has(`perm${SEP}${b}${SEP}${e.str}`);
        if (has("deny")) {
          notApplied.push(`You removed the default allow "${e.str}" from settings.json; a deny of it applies, so no ask is needed.`);
        } else if (!has("ask")) {
          toAsk.push({
            ...e,
            line: `You removed the default allow "${e.str}" from settings.json; ${dryRun ? "it would go" : "it is now"} in the ask list of settings.local.json, so Claude Code asks before it runs.`,
          });
        }
        continue;
      }
      back.push(
        dryRun
          ? `Would come back: ${describe(e)} — you removed it from settings.json, but the framework default would apply again; to change it, set it in .claude/settings.local.json`
          : `Came back: ${describe(e)} — you had removed it from settings.json, but the framework default applies again; to change it, set it in .claude/settings.local.json`,
      );
    }
  }

  const notes = [];
  if (!known && carried.length > 0) {
    notes.push(
      "These entries may be older framework defaults; future framework changes to them will not apply until you remove them from .claude/settings.local.json.",
    );
  }
  const lines = [...carried.map((c) => c.line), ...toAsk.map((c) => c.line), ...back, ...notApplied, ...notes, ...replaced.map((c) => c.line)];
  return { carried, notApplied, toAsk, back, notes, replaced, lines, now, dryRun };
}

function applyOwn(local, found) {
  let added = 0;
  const keep = [];
  const refuse = (e) =>
    found.notApplied.push(`${describe(e)}: settings.json had another value; settings.local.json's is used`);
  for (const e of found.carried) {
    let okAdd = true;
    if (e.kind === "env") {
      if (local.env === undefined) local.env = {};
      if (!isPlainObject(local.env)) okAdd = false;
      else setOwn(local.env, e.key, e.value);
    } else if (e.kind === "perm") {
      if (local.permissions === undefined) local.permissions = {};
      if (!isPlainObject(local.permissions)) okAdd = false;
      else {
        if (local.permissions[e.bucket] === undefined) local.permissions[e.bucket] = [];
        if (!Array.isArray(local.permissions[e.bucket])) okAdd = false;
        else if (!local.permissions[e.bucket].some((x) => deepEqual(x, e.item))) local.permissions[e.bucket].push(e.item);
      }
    } else if (e.kind === "permkey") {
      okAdd = setPath(local, ["permissions", e.key], e.value);
    } else if (e.kind === "hook") {
      if (local.hooks === undefined) local.hooks = {};
      if (!isPlainObject(local.hooks)) okAdd = false;
      else {
        if (!hasOwn(local.hooks, e.event) || local.hooks[e.event] === undefined) setOwn(local.hooks, e.event, []);
        const list = local.hooks[e.event];
        if (!Array.isArray(list)) okAdd = false;
        else {
          const block = list.find((b) => b && typeof b === "object" && (b.matcher || "*") === e.matcher);
          if (block && Array.isArray(block.hooks)) block.hooks.push(e.value);
          else if (block) okAdd = false;
          else list.push(e.rawMatcher === undefined ? { hooks: [e.value] } : { matcher: e.rawMatcher, hooks: [e.value] });
        }
      }
    } else {
      okAdd = setPath(local, e.path, e.value);
    }
    if (okAdd) {
      keep.push(e);
      added++;
    } else {
      refuse(e);
    }
  }
  found.carried = keep;
  const asked = [];
  for (const e of found.toAsk) {
    let done = false;
    if (local.permissions === undefined) local.permissions = {};
    if (isPlainObject(local.permissions)) {
      if (local.permissions.ask === undefined) local.permissions.ask = [];
      if (Array.isArray(local.permissions.ask)) {
        if (!local.permissions.ask.includes(e.str)) {
          local.permissions.ask.push(e.str);
          added++;
        }
        done = true;
      }
    }
    if (done) asked.push(e);
    else {
      found.notApplied.push(
        `You removed the default allow "${e.str}" from settings.json; settings.local.json cannot take an ask for it, so no ask was added.`,
      );
    }
  }
  found.toAsk = asked;
  if (found.now) {
    const Dn = flatten(found.now);
    const Lfin = flatten({ permissions: local.permissions });
    for (const c of found.carried) if (c.kind === "perm") c.line = c.pre + permissionNote(c, Dn, Lfin) + c.post;
  }
  found.lines = [
    ...found.carried.map((c) => c.line),
    ...found.toAsk.map((c) => c.line),
    ...found.back,
    ...found.notApplied,
    ...found.notes,
    ...(found.replaced || []).map((c) => c.line),
  ];
  return added;
}

function permissionOverrides(local, now, skip) {
  const out = [];
  const Dn = flatten(now);
  for (const e of flatten({ permissions: local.permissions }).values()) {
    if (e.kind !== "perm" || skip.has(e.id)) continue;
    const note = permissionNote(e, Dn, flatten({ permissions: local.permissions }));
    if (note) out.push(`settings.local.json: ${describe(e)}${note}`);
  }
  return out;
}

function readLocalDoc(file, bytesOverride) {
  const bytes = bytesOverride || fs.readFileSync(file);
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const m = /\n([ \t]+)\S/.exec(text);
  return {
    obj: JSON.parse(text),
    bom,
    eol: text.includes("\r\n") ? "\r\n" : "\n",
    indent: m ? (m[1].includes("\t") ? "\t" : m[1].length) : 2,
    finalNewline: /\n$/.test(text),
    bytes,
  };
}

function writeLocalDoc(doc, obj) {
  let s = JSON.stringify(obj, null, doc.indent);
  if (doc.eol === "\r\n") s = s.replace(/\n/g, "\r\n");
  if (doc.finalNewline) s += doc.eol;
  const body = Buffer.from(s, "utf8");
  return doc.bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body;
}

const NEW_LOCAL_DOC = { bom: false, eol: "\n", indent: 2, finalNewline: true, bytes: null };

function scanJson(text) {
  let i = 0;
  const n = text.length;
  const fail = () => {
    throw new Error(`not JSON at ${i}`);
  };
  const ws = () => {
    while (i < n && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r")) i++;
  };
  const str = () => {
    if (text[i] !== '"') fail();
    const start = i;
    i++;
    while (i < n && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    if (i >= n) fail();
    i++;
    return { kind: "string", start, end: i };
  };
  const value = () => {
    ws();
    const start = i;
    const c = text[i];
    if (c === "{") {
      i++;
      const props = [];
      ws();
      if (text[i] === "}") {
        i++;
        return { kind: "object", start, end: i, props };
      }
      for (;;) {
        ws();
        const k = str();
        ws();
        if (text[i] !== ":") fail();
        i++;
        const node = value();
        props.push({ key: JSON.parse(text.slice(k.start, k.end)), start: k.start, node });
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "}") {
          i++;
          break;
        }
        fail();
      }
      return { kind: "object", start, end: i, props };
    }
    if (c === "[") {
      i++;
      const items = [];
      ws();
      if (text[i] === "]") {
        i++;
        return { kind: "array", start, end: i, items };
      }
      for (;;) {
        items.push(value());
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "]") {
          i++;
          break;
        }
        fail();
      }
      return { kind: "array", start, end: i, items };
    }
    if (c === '"') return str();
    while (i < n && !/[\s,\]}]/.test(text[i])) i++;
    if (i === start) fail();
    return { kind: "other", start, end: i };
  };
  const root = value();
  ws();
  if (i !== n) fail();
  return root;
}

const propNode = (obj, key) => {
  if (!obj || obj.kind !== "object") return null;
  for (let k = obj.props.length - 1; k >= 0; k--) if (obj.props[k].key === key) return obj.props[k].node;
  return null;
};

function convertLocalHooks(text, defaults) {
  const out = { text, changed: false, converted: [], removed: [], warnings: [], refused: null };
  let parsed;
  let tree;
  try {
    parsed = JSON.parse(text);
    tree = scanJson(text);
  } catch {
    out.refused = "is not valid JSON";
    return out;
  }
  if (!isPlainObject(parsed) || tree.kind !== "object") {
    out.refused = "is not a JSON object";
    return out;
  }
  const hooksNode = propNode(tree, "hooks");
  if (!hooksNode || hooksNode.kind !== "object" || !isPlainObject(parsed.hooks)) return out;

  const have = new Set();
  const dEvents = isPlainObject(defaults && defaults.hooks) ? defaults.hooks : {};
  for (const [event, list] of Object.entries(dEvents)) {
    if (!Array.isArray(list)) continue;
    for (const b of list) {
      if (!b || typeof b !== "object") continue;
      for (const h of Array.isArray(b.hooks) ? b.hooks : []) {
        if (h && typeof h === "object") have.add(JSON.stringify([event, b.matcher || "*", handlerKey(h), JSON.stringify(canon(h))]));
      }
    }
  }

  const edits = [];
  const intended = clonePlain(parsed);
  const removeFrom = (arrNode, drop) => {
    const items = arrNode.items;
    const keep = items.map((_, k) => k).filter((k) => !drop.has(k));
    if (keep.length === 0) {
      edits.push({ start: arrNode.start + 1, end: arrNode.end - 1, text: "" });
      return;
    }
    const lastKept = keep[keep.length - 1];
    for (let k = 0; k < lastKept; k++) {
      if (drop.has(k)) edits.push({ start: items[k].start, end: items[k + 1].start, text: "" });
    }
    if (lastKept < items.length - 1) {
      edits.push({ start: items[lastKept].end, end: items[items.length - 1].end, text: "" });
    }
  };

  for (const eventProp of hooksNode.props) {
    const event = eventProp.key;
    const evNode = propNode(hooksNode, event);
    const evParsed = parsed.hooks[event];
    if (!evNode || evNode.kind !== "array" || !Array.isArray(evParsed)) continue;
    const dropBlocks = new Set();
    evNode.items.forEach((bNode, bi) => {
      const bParsed = evParsed[bi];
      if (bNode.kind !== "object" || !isPlainObject(bParsed)) return;
      const hNode = propNode(bNode, "hooks");
      if (!hNode || hNode.kind !== "array" || !Array.isArray(bParsed.hooks)) return;
      const matcher = bParsed.matcher || "*";
      const dropHandlers = new Set();
      const convert = [];
      hNode.items.forEach((node, hi) => {
        const h = bParsed.hooks[hi];
        if (!hookEntry().isLegacyFrameworkEntry(h)) return;
        const next = hookEntry().toExecEntry(h);
        const script = legacyScript(h);
        if (have.has(JSON.stringify([event, matcher, handlerKey(next), JSON.stringify(canon(next))]))) {
          dropHandlers.add(hi);
          out.removed.push({ event, matcher, script });
        } else {
          convert.push({ hi, node, h, next, script });
        }
      });
      const allGone = hNode.items.length > 0 && dropHandlers.size === hNode.items.length;
      const bareBlock = bNode.props.every((p) => p.key === "matcher" || p.key === "hooks");
      if (allGone && bareBlock) {
        dropBlocks.add(bi);
        return;
      }
      if (dropHandlers.size > 0) removeFrom(hNode, dropHandlers);
      for (const c of convert) {
        const props = c.node.props;
        const cmd = propNode(c.node, "command");
        if (!cmd || props.length < 2) {
          out.refused = "holds a hook entry laid out in a way this step does not edit";
          return;
        }
        const gap = text.slice(props[0].node.end, props[1].start);
        edits.push({
          start: cmd.start,
          end: cmd.end,
          text: `${JSON.stringify(c.next.command)}${gap}"args": ${JSON.stringify(c.next.args)}`,
        });
        out.converted.push({ event, matcher, script: c.script });
      }
      for (const c of convert) intended.hooks[event][bi].hooks[c.hi] = c.next;
      if (dropHandlers.size > 0) {
        intended.hooks[event][bi].hooks = intended.hooks[event][bi].hooks.filter((_, k) => !dropHandlers.has(k));
      }
    });
    if (dropBlocks.size > 0) {
      removeFrom(evNode, dropBlocks);
      intended.hooks[event] = intended.hooks[event].filter((_, k) => !dropBlocks.has(k));
    }
  }
  if (out.refused) return out;
  if (edits.length === 0) return out;

  edits.sort((a, b) => b.start - a.start);
  for (let k = 1; k < edits.length; k++) {
    if (edits[k].end > edits[k - 1].start) {
      out.refused = "could not be edited safely (overlapping changes)";
      return out;
    }
  }
  let next = text;
  for (const e of edits) next = next.slice(0, e.start) + e.text + next.slice(e.end);
  try {
    const after = JSON.parse(next);
    assert.deepStrictEqual(after, intended);
    if (JSON.stringify(after) !== JSON.stringify(intended)) throw new Error("order");
    out.after = after;
  } catch {
    out.refused = "could not be edited safely (the result did not match what was intended)";
    out.converted = [];
    out.removed = [];
    return out;
  }
  out.text = next;
  out.changed = true;
  return out;
}

function localHookWarnings(obj) {
  const lines = [];
  if (!isPlainObject(obj) || !isPlainObject(obj.hooks)) return lines;
  for (const [event, list] of Object.entries(obj.hooks)) {
    if (!Array.isArray(list)) continue;
    for (const b of list) {
      if (!b || typeof b !== "object") continue;
      for (const h of Array.isArray(b.hooks) ? b.hooks : []) {
        const why = hookEntry().projectDirWarning(h);
        if (why) lines.push(`settings.local.json: hook ${event} (matcher ${b.matcher || "*"}): ${hookEntry().hookEntryText(h)} — ${why}`);
      }
    }
  }
  return lines;
}

function projectOfLocalFile(file) {
  const abs = path.resolve(file);
  if (path.basename(abs) !== "settings.local.json") return null;
  const claudeDir = path.dirname(abs);
  if (path.basename(claudeDir) !== ".claude") return null;
  return path.dirname(claudeDir);
}

function backupLocalFile(file) {
  const root = projectOfLocalFile(file);
  if (!root) throw new Error("it is not at <project>/.claude/settings.local.json, so no copy could be saved inside a project");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const base = path.join(root, ".mc-backup");
  let ts = stamp;
  for (let n = 2; fs.existsSync(path.join(base, ts)); n++) ts = `${stamp}-${n}`;
  let rel = path.relative(root, file).replace(/\\/g, "/");
  if (rel.startsWith("..") || path.isAbsolute(rel)) rel = path.basename(file);
  const dest = path.join(base, ts, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(file, dest, fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(
    path.join(base, ts, "BACKUP_MANIFEST.json"),
    JSON.stringify({ created: new Date().toISOString(), pre_install: false, files_backed_up: 1, files: [rel], mc_version: null }, null, 2) + "\n",
  );
  return path.join(".mc-backup", ts, rel).replace(/\\/g, "/");
}

function backupSettingsBefore(outPath, bytes) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const claudeDir = path.dirname(outPath);
  if (path.basename(outPath) !== "settings.json" || path.basename(claudeDir) !== ".claude") {
    const next = `${outPath}.before-${stamp}-${crypto.randomBytes(3).toString("hex")}`;
    fs.writeFileSync(next, bytes, { flag: "wx" });
    return next.replace(/\\/g, "/");
  }
  const base = path.join(path.dirname(claudeDir), ".mc-backup");
  let ts = stamp;
  for (let n = 2; fs.existsSync(path.join(base, ts)); n++) ts = `${stamp}-${n}`;
  const rel = ".claude/settings.json";
  const dest = path.join(base, ts, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, bytes, { flag: "wx" });
  fs.writeFileSync(
    path.join(base, ts, "BACKUP_MANIFEST.json"),
    JSON.stringify({ created: new Date().toISOString(), pre_install: false, files_backed_up: 1, files: [rel], mc_version: null }, null, 2) + "\n",
  );
  return `.mc-backup/${ts}/${rel}`;
}

function writeFileSafely(file, data) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tmp-${crypto.randomBytes(6).toString("hex")}`);
  let fd = null;
  let made = false;
  try {
    fd = fs.openSync(tmp, "wx");
    made = true;
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
      }
    }
    if (made) {
      try {
        fs.unlinkSync(tmp);
      } catch (unlinkErr) {
        if (!unlinkErr || unlinkErr.code !== "ENOENT") {
          const e = new Error(`${err.message}; the temporary copy ${tmp} could not be removed and is left in place`);
          e.code = err.code;
          throw e;
        }
      }
    }
    throw err;
  }
}

function updateLocalLayer({ localPath, defaults, apply }) {
  const res = { bytes: null, lines: [], saved: null };
  let bytes;
  try {
    if (fs.lstatSync(localPath).isSymbolicLink()) return res;
    bytes = fs.readFileSync(localPath);
  } catch {
    return res;
  }
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bom ? bytes.subarray(3) : bytes);
  } catch {
    return res;
  }
  const r = convertLocalHooks(text, defaults);
  if (r.refused) {
    res.lines.push(`settings.local.json ${r.refused}; its earlier framework hooks were left as they are`);
    return res;
  }
  if (r.changed) {
    const out = Buffer.concat([bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(r.text, "utf8")]);
    if (apply) {
      try {
        const saved = backupLocalFile(localPath);
        const tmp = `${localPath}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, out);
        fs.renameSync(tmp, localPath);
        res.saved = saved;
        res.lines.push(`Saved a copy of settings.local.json at ${saved}`);
      } catch (err) {
        res.lines.push(`settings.local.json: its earlier framework hooks were not converted (${err.message})`);
        return res;
      }
    }
    res.bytes = out;
    for (const c of r.converted) res.lines.push(`${apply ? "Replaced" : "Would replace"} an earlier framework hook in settings.local.json: ${c.script}`);
    for (const c of r.removed) res.lines.push(`${apply ? "Removed" : "Would remove"} an earlier framework hook from settings.local.json that the defaults already hold: ${c.script}`);
    for (const w of localHookWarnings(r.after)) res.lines.push(w);
  } else {
    for (const w of localHookWarnings(JSON.parse(text))) res.lines.push(w);
  }
  return res;
}

const emptyReport = () => ({
  provenance: "none",
  carried: [],
  overrides: [],
  back: [],
  notApplied: [],
  replaced: [],
  localOnly: [],
  localLayer: [],
  asked: [],
  notes: [],
  lines: [],
});

function hasHookHandlers(doc) {
  const hooks = doc && typeof doc === "object" ? doc.hooks : null;
  if (!hooks || typeof hooks !== "object") return false;
  return Object.values(hooks).some((blocks) => Array.isArray(blocks) && blocks.some((b) => b && Array.isArray(b.hooks) && b.hooks.length > 0));
}

function compile(opts) {
  try {
    return compileRun(opts);
  } catch (err) {
    if (err && err.hookEntryMissing) return { ok: false, code: 2, error: err.message };
    throw err;
  }
}

function refusalBeforeWrite({ localPath, localExists, outPath, ownFrom, carry = true }) {
  if (!carry) {
    try {
      const outWhy = unreadableOutReason(outPath);
      if (outWhy) return { ok: false, code: 3, error: `${outPath} ${outWhy}; left as it is, it was not recompiled; nothing was written`, outPath };
    } catch (err) {
      return { ok: false, code: 2, error: `write failed: ${err.message}`, outPath };
    }
    return null;
  }
  if (localExists) {
    const why = localRewriteRefusal(localPath);
    if (why) {
      return {
        ok: false,
        code: 3,
        error: `${localPath} ${why}; left as it is, nothing was written and settings of yours in settings.json were not carried`,
        outPath: localPath,
      };
    }
  }
  const ownPath = path.resolve(ownFrom || outPath);
  try {
    const why = unreadableOutReason(ownPath);
    if (why && ownPath !== outPath) {
      return {
        ok: false,
        code: 3,
        error: `${ownPath} ${why}; left as it is, nothing was written and settings of yours in it were not carried`,
        outPath,
      };
    }
    if (!why && fs.existsSync(ownPath)) {
      try {
        readJsonFile(ownPath);
      } catch (err) {
        return { ok: false, code: 3, error: `${ownPath} could not be read: ${err.message}; nothing was written`, outPath };
      }
    }
    const outWhy = unreadableOutReason(outPath);
    if (outWhy) {
      return { ok: false, code: 3, error: `${outPath} ${outWhy}; left as it is, it was not recompiled`, outPath };
    }
  } catch (err) {
    return { ok: false, code: 2, error: `write failed: ${err.message}`, outPath };
  }
  return null;
}

function compileRun(opts) {
  const root = path.resolve(opts.root || process.cwd());
  const defaultsPath = path.resolve(
    opts.defaultsPath || require("../../hooks/lib/mc-dirs").resolveProjectPath(root, "_mc/settings/defaults.json"),
  );
  const localPath = path.resolve(
    opts.localPath || path.join(root, ".claude", "settings.local.json"),
  );
  const outPath = path.resolve(
    opts.outPath || path.join(root, ".claude", "settings.json"),
  );
  const carryOn = !opts.noCarry && !opts.check;
  const apply = !opts.check && !opts.dryRun;
  const writeLocalHooks = apply && !!opts.updateLocalHooks;

  if (!fs.existsSync(defaultsPath)) {
    return {
      ok: false,
      code: 2,
      error: `defaults not found at ${defaultsPath}`,
    };
  }
  let defaults;
  let defaultsBytes;
  try {
    defaultsBytes = fs.readFileSync(defaultsPath);
    defaults = readJsonFile(defaultsPath);
  } catch (err) {
    return {
      ok: false,
      code: 2,
      error: `defaults parse: ${err.message}`,
    };
  }

  if (hasHookHandlers(defaults)) hookEntry();

  const callerRoots = [root, process.env.CLAUDE_PROJECT_DIR];
  const leftAsItIs = (file, why) => ({ ok: false, code: 3, error: `${file} ${why}; left as it is, nothing was written`, outPath: file });
  if (apply) {
    const why = linkRefusal(outPath, projectsOf(outPath, callerRoots));
    if (why) return leftAsItIs(outPath, why);
  }

  let local = {};
  let localDoc = null;
  const localExists = fs.existsSync(localPath);
  let localLayer = { bytes: null, lines: [] };
  if (writeLocalHooks) {
    const early = refusalBeforeWrite({ localPath, localExists, outPath, ownFrom: opts.ownFrom, carry: carryOn });
    if (early) return early;
  }
  if (localExists && writeLocalHooks && updateLocalLayer({ localPath, defaults, apply: false }).bytes) {
    const why = localWriteRefusal(localPath, callerRoots, { copy: true });
    if (why) return leftAsItIs(localPath, why);
  }
  if (localExists && opts.updateLocalHooks) {
    localLayer = updateLocalLayer({ localPath, defaults, apply: writeLocalHooks });
  }
  const localOverride = localLayer.bytes && !writeLocalHooks ? localLayer.bytes : null;
  if (localExists) {
    if (carryOn && apply) {
      const why = localRewriteRefusal(localPath);
      if (why) {
        return {
          ok: false,
          code: 3,
          error: `${localPath} ${why}; left as it is, nothing was written and settings of yours in settings.json were not carried`,
          outPath: localPath,
        };
      }
    }
    try {
      if (carryOn) {
        localDoc = readLocalDoc(localPath, localOverride);
        local = localDoc.obj;
      } else if (localOverride) {
        local = parseJsonBytes(localOverride, localPath);
      } else {
        local = readJsonFile(localPath);
      }
    } catch (err) {
      return {
        ok: false,
        code: 2,
        error: `local parse: ${err.message}`,
      };
    }
  }

  const report = emptyReport();
  report.localLayer = localLayer.lines;
  let localBytesAfter = localExists ? localOverride || fs.readFileSync(localPath) : null;
  let localChanged = false;
  const skipIds = new Set();
  let removedFrom = null;
  let replacedSettings = null;
  if (carryOn) {
    const ownPath = path.resolve(opts.ownFrom || outPath);
    let why = null;
    try {
      why = unreadableOutReason(ownPath);
    } catch (err) {
      return { ok: false, code: 2, error: `write failed: ${err.message}`, outPath };
    }
    if (apply && why && ownPath !== outPath) {
      return {
        ok: false,
        code: 3,
        error: `${ownPath} ${why}; left as it is, nothing was written and settings of yours in it were not carried`,
        outPath,
      };
    }
    if (!why && fs.existsSync(ownPath)) {
      let own;
      try {
        own = readJsonFile(ownPath);
      } catch (err) {
        return { ok: false, code: apply ? 3 : 2, error: `${ownPath} could not be read: ${err.message}; nothing was written`, outPath };
      }
      replacedSettings = own;
      let prior = null;
      let known = false;
      const ownSha = own && typeof own === "object" ? own._defaultsSha : undefined;
      if (opts.priorDefaults && fs.existsSync(path.resolve(opts.priorDefaults))) {
        try {
          const pb = fs.readFileSync(path.resolve(opts.priorDefaults));
          prior = readJsonFile(path.resolve(opts.priorDefaults));
          known = typeof ownSha === "string" && sha256Buf(pb) === ownSha;
        } catch {
          prior = null;
        }
      }
      if (!known && typeof ownSha === "string" && sha256Buf(defaultsBytes) === ownSha) {
        prior = defaults;
        known = true;
      }
      const speedRecord = liveSpeedRecord(path.join(path.dirname(outPath), "runtime", "authorization.json"));
      const found = findOwn({ own, now: defaults, prior, local, known, dryRun: !!opts.dryRun, speedRecord });
      const next = clonePlain(local);
      const added = applyOwn(next, found);
      for (const c of found.carried) skipIds.add(c.id);
      for (const c of found.toAsk) skipIds.add(`perm${SEP}ask${SEP}${c.str}`);
      report.provenance = known ? "known" : "unknown";
      report.carried = found.carried.map((c) => c.line);
      report.carriedRules = found.carried.filter((c) => c.kind === "perm" && c.bucket === "allow").map((c) => c.str);
      report.asked = found.toAsk.map((c) => c.line);
      report.back = found.back;
      report.notApplied = found.notApplied;
      report.notes = found.notes;
      report.replaced = found.replaced.map((c) => c.line);
      if (found.replaced.some((c) => c.formerAllow)) removedFrom = ownPath;
      if (added > 0) {
        localChanged = true;
        local = next;
        localBytesAfter = writeLocalDoc(localDoc || NEW_LOCAL_DOC, next);
      }
    }
  }

  const topMerged = mergeObjects(defaults, local);
  const mergedPermissions = mergePermissionsBuckets(defaults.permissions);
  const { merged: mergedHooks, overrides: hookOverrides } = mergeHooks(
    defaults.hooks,
    local.hooks,
  );
  if (opts.noCarry && !opts.check) {
    let had = null;
    try {
      had = readJsonFile(outPath);
    } catch {
    }
    replacedSettings = had;
    const allow = had && had.permissions && Array.isArray(had.permissions.allow) ? had.permissions.allow : [];
    const mine = local.permissions && Array.isArray(local.permissions.allow) ? local.permissions.allow : [];
    const kept = new Set([...(mergedPermissions.allow || []), ...mine]);
    const gone = [...new Set(allow)].filter((r) => FORMER_DEFAULT_ALLOW.has(r) && !kept.has(r));
    if (gone.length > 0) {
      const speedRecord = liveSpeedRecord(path.join(path.dirname(outPath), "runtime", "authorization.json"));
      report.replaced = gone.map((r) => removedAllowLine(r, speedRecord, !!opts.dryRun));
      removedFrom = outPath;
    }
  }
  report.localOnly = localOnlyLines(replacedSettings, mergedPermissions, local, !!opts.dryRun);
  report.overrides = [
    ...hookOverrides.map(
      (o) => `settings.local.json: hook ${o.event} (matcher ${o.matcher}): ${o.command} — your version replaces the default's`,
    ),
    ...permissionOverrides(local, defaults, skipIds),
  ];
  report.lines = [
    ...report.carried,
    ...report.asked,
    ...report.back,
    ...report.notApplied,
    ...report.notes,
    ...report.replaced,
    ...report.localOnly,
    ...report.localLayer,
    ...report.overrides,
  ];
  const carriedAllow = (report.carriedRules || []);
  report.olderBroadRules = olderBroadRulesSentence(
    carriedAllow,
    `${path.basename(path.dirname(localPath))}/${path.basename(localPath)}`,
    !!opts.dryRun,
  );
  report.lines = endingWith(report.lines, report.olderBroadRules);
  const compiled = { ...topMerged };
  compiled.permissions = mergedPermissions;
  compiled.hooks = mergedHooks;
  compiled._compiledBy = COMPILER_VERSION;
  compiled._compiledAt = new Date().toISOString();
  compiled._defaultsSha = sha256Buf(defaultsBytes);
  if (localBytesAfter) {
    compiled._localSha = sha256Buf(localBytesAfter);
  } else {
    compiled._localSha = null;
  }
  const localReported = localExists || localChanged ? localPath : null;

  const stripVolatile = (text) => {
    try {
      const obj = JSON.parse(text);
      delete obj._compiledAt;
      delete obj._localSha;
      return JSON.stringify(obj, null, 2) + "\n";
    } catch {
      return text;
    }
  };
  const serialized = JSON.stringify(compiled, null, 2) + "\n";

  if (opts.dryRun) {
    return {
      ok: true,
      code: 0,
      mode: "dry-run",
      defaultsPath,
      localPath: localReported,
      outPath,
      compiledSha: sha256Buf(Buffer.from(serialized)),
      compiledPreview: serialized.slice(0, 2000),
      report,
    };
  }

  if (opts.check) {
    if (!fs.existsSync(outPath)) {
      return {
        ok: false,
        code: 1,
        mode: "check",
        stale: true,
        reason: "out file does not exist",
        defaultsPath,
        localPath: localExists ? localPath : null,
        outPath,
      };
    }
    const onDiskStripped = stripVolatile(fs.readFileSync(outPath, "utf8"));
    const compiledStripped = stripVolatile(serialized);
    const onDiskSha = sha256Buf(Buffer.from(onDiskStripped));
    const compiledSha = sha256Buf(Buffer.from(compiledStripped));
    return {
      ok: onDiskSha === compiledSha,
      code: onDiskSha === compiledSha ? 0 : 1,
      mode: "check",
      stale: onDiskSha !== compiledSha,
      onDiskSha,
      compiledSha,
      defaultsPath,
      localPath: localExists ? localPath : null,
      outPath,
    };
  }

  try {
    const why = unreadableOutReason(outPath);
    if (why) {
      return {
        ok: false,
        code: 3,
        error: `${outPath} ${why}; left as it is, it was not recompiled`,
        outPath,
      };
    }
    if (removedFrom) {
      try {
        const copy = backupSettingsBefore(outPath, fs.readFileSync(removedFrom));
        const line = `Saved a copy of the settings from before this change at ${copy}`;
        report.replaced.push(line);
        report.lines = endingWith([...report.lines, line], report.olderBroadRules);
      } catch (err) {
        return {
          ok: false,
          code: 3,
          reason: "copy-not-saved",
          copyError: err.message,
          error: `a copy of ${removedFrom} could not be saved (${err.message}); ${outPath} was left as it is`,
          outPath,
          report,
        };
      }
    }
    if (localChanged) {
      const linked = localWriteRefusal(localPath, callerRoots, { copy: localExists });
      if (linked) return leftAsItIs(localPath, linked);
      fs.mkdirSync(path.dirname(localPath), { recursive: true });
      const converted = writeLocalHooks && !!localLayer.bytes && !!localLayer.saved;
      const convertedNote = converted
        ? `${localPath} was already changed by the hook conversion in this run (the copy taken before it is at ${localLayer.saved})`
        : null;
      let saved = null;
      if (localExists) {
        try {
          saved = backupLocalFile(localPath);
        } catch (err) {
          return {
            ok: false,
            code: 3,
            error: converted
              ? `a copy of ${localPath} could not be saved (${err.message}); ${convertedNote}; ${outPath} was left as it is, and settings of yours in settings.json were not carried`
              : `a copy of ${localPath} could not be saved (${err.message}); it and ${outPath} were left as they are, and settings of yours in settings.json were not carried`,
            outPath,
            report,
          };
        }
      }
      try {
        writeFileSafely(localPath, localBytesAfter);
      } catch (err) {
        return {
          ok: false,
          code: 2,
          error: `write failed: ${err.message}; ${localPath} was not replaced by the carry${saved ? ` and a copy is at ${saved}` : ""}${converted ? `; ${convertedNote}` : ""}`,
          outPath,
          report,
        };
      }
      if (saved) report.localLayer.push(`Saved a copy of settings.local.json at ${saved}`);
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    if (!fs.existsSync(outPath) || stripVolatile(fs.readFileSync(outPath, "utf8")) !== stripVolatile(serialized)) {
      fs.writeFileSync(outPath, serialized);
    }
  } catch (err) {
    return {
      ok: false,
      code: 2,
      error: `write failed: ${err.message}`,
      outPath,
    };
  }

  return {
    ok: true,
    code: 0,
    mode: "apply",
    defaultsPath,
    localPath: localReported,
    outPath,
    compiledSha: sha256Buf(Buffer.from(serialized)),
    localWritten: localChanged,
    report,
  };
}

function clonePlain(v) {
  return JSON.parse(JSON.stringify(v));
}

function formatHuman(r) {
  if (!r.ok && r.code === 3) return `compile: ${r.error}\n`;
  if (!r.ok && r.code === 2) return `compile failed: ${r.error}\n`;
  const extra = r.report && r.report.lines.length ? r.report.lines.map((l) => `  ${l}\n`).join("") : "";
  if (r.mode === "check") {
    return r.stale
      ? `compile --check: STALE (${r.outPath} sha=${r.onDiskSha ? r.onDiskSha.slice(0, 12) : "MISSING"} compiled sha=${r.compiledSha ? r.compiledSha.slice(0, 12) : "?"})\n`
      : `compile --check: OK\n`;
  }
  if (r.mode === "dry-run") {
    return `compile dry-run OK → ${r.outPath} (would write sha=${r.compiledSha.slice(0, 12)})\n${extra}`;
  }
  return `compile OK → ${r.outPath} (sha=${r.compiledSha.slice(0, 12)})\n${extra}`;
}

function main() {
  const opts = parseArgs(process.argv);
  if (opts.help) {
    printHelp();
    return 0;
  }
  const r = compile(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(r, null, 2) + "\n");
  } else if (!r.ok && (r.code === 2 || r.code === 3)) {
    process.stderr.write(formatHuman(r));
  } else {
    process.stdout.write(formatHuman(r));
  }
  return r.code;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  compile,
  OLDER_BROAD_ALLOW,
  olderBroadRulesSentence,
  endingWith,
  findOwn,
  applyOwn,
  flatten,
  describe,
  unreadableOutReason,
  localRewriteRefusal,
  mergeObjects,
  mergePermissionsBuckets,
  detectPermissionConflicts,
  mergeHooks,
  convertLocalHooks,
  scanJson,
  backupSettingsBefore,
  backupLocalFile,
};
