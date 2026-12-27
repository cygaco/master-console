#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const PROPOSAL_SCHEMA = "mc/walkaway-proposal/v2";
const NAMED_SCHEMA = "mc/walkaway-named/v2";
const LIST_HOURS = 24;
const DEFAULT_TTL_MIN = 60;
const ANSWER_WINDOW_MIN = 30;

const KINDS = ["push", "push-tag", "release", "npm", "deploy", "mc-release"];
const OUTSIDE_KINDS = ["force-push", "remote-delete", "repo-delete", "release-delete", "billable-change"];

const HOST_FILES = ["vercel.json", "netlify.toml", "fly.toml", "wrangler.toml", "render.yaml"];
const SID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const NPM_NAME_RE = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
const ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const ADDRESS_RE = /^[A-Za-z0-9._~:/@%+=,-]+$/;
const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const LIFECYCLE = ["prepublishOnly", "prepack", "prepare", "postpack", "publish", "postpublish"];

const GIT_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_NAMESPACE", "/^GIT_CONFIG/", "/^GIT_SSH/", "GIT_EXEC_PATH", "GIT_INDEX_FILE"];
const GH_ENV = ["GH_REPO", "GH_HOST", "GH_CONFIG_DIR", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];
const NPM_ENV = ["/^npm_config_/"];
const VERCEL_ENV = ["/^VERCEL_/", "/^NOW_/"];
const NETLIFY_ENV = ["/^NETLIFY_/"];

const REFUSE_REASON = "That step is not on the list you named when the walk-away mode was switched on; noted for the closing report.";
const OUTSIDE_REASON = "That step is outside what the walk-away mode covers, named or not; noted for the closing report.";
const CHANGED_REASON = "That step is on your list, but what it reaches has changed since you named it, or cannot be read now, so the walk-away mode does not take it; noted for the closing report.";
const WRITE_REASON = "That write is refused: the walk-away folder is written by its own command and the prompt hook, not by a model's edit or a shell write the guard recognises.";

const NONE_MSG = "Walk-away mode is on with nothing named: every push, publish or deploy it recognises will be refused.";
const NO_MATCH_MSG = "Walk-away mode: that answer did not match the list, so nothing was recorded and the mode stays off. The run must propose again.";
const NOT_RECORDED_MSG = "Walk-away mode: the answer could not be recorded, so the mode stays off. The run must propose again.";
const MISMATCH_LINE = "This step does not match its own record, so it is not taken";

function runtimeRel(root) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(root, ".claude", "paths.json"), "utf8")).runtime;
    if (typeof v === "string" && v && !path.isAbsolute(v) && !v.split(/[\\/]/).includes("..")) return v;
  } catch { }
  return ".claude/runtime";
}
function dirFor(root) { return path.join(root, runtimeRel(root), "walkaway"); }
function okSid(sid) { return typeof sid === "string" && SID_RE.test(sid); }
function fileFor(root, sid, ext) { return path.join(dirFor(root), `${sid}.${ext}`); }

function sha(items) {
  return crypto.createHash("sha256").update(JSON.stringify({ items })).digest("hex");
}
function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}
function appendLog(root, sid, row) {
  try {
    fs.mkdirSync(dirFor(root), { recursive: true });
    fs.appendFileSync(fileFor(root, sid, "outward.jsonl"), JSON.stringify({ ts: new Date().toISOString(), ...row }) + "\n");
  } catch { }
}

function toNative(p) {
  if (process.platform === "win32") {
    const m = /^\/([a-zA-Z])\/(.*)$/.exec(p);
    if (m) return `${m[1].toUpperCase()}:/${m[2]}`;
  }
  return p;
}
function normPath(p) {
  let x = path.resolve(toNative(String(p))).replace(/\\/g, "/");
  if (/^[a-z]:/.test(x)) x = x[0].toUpperCase() + x.slice(1);
  if (x.length > 1 && x.endsWith("/") && !/^[A-Za-z]:\/$/.test(x)) x = x.replace(/\/+$/, "");
  return x;
}
const keyOf = (p) => (process.platform === "win32" ? normPath(p).toLowerCase() : normPath(p));
function samePath(a, b) {
  try { return typeof a === "string" && typeof b === "string" && keyOf(a) === keyOf(b); } catch { return false; }
}
function realDir(p) {
  try { return normPath(fs.realpathSync.native(toNative(String(p)))); } catch { return null; }
}
function isDir(p) { try { return fs.statSync(toNative(String(p))).isDirectory(); } catch { return false; } }
function isFile(p) { try { return fs.statSync(toNative(String(p))).isFile(); } catch { return false; } }
function fileSha(p) {
  try {
    const f = toNative(String(p));
    if (!fs.statSync(f).isFile()) return "unreadable";
    return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  } catch (e) {
    return e && (e.code === "ENOENT" || e.code === "ENOTDIR") ? "absent" : "unreadable";
  }
}
function envHits(env, list) {
  const keys = Object.keys(env || {}).filter((k) => env[k] !== undefined);
  const hits = [];
  for (const spec of list || []) {
    const m = /^\/(.+)\/$/.exec(spec);
    const re = m ? new RegExp(m[1], "i") : null;
    for (const k of keys) if (re ? re.test(k) : k.toUpperCase() === String(spec).toUpperCase()) hits.push(k);
  }
  return [...new Set(hits)];
}
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  return JSON.stringify(v === undefined ? null : v);
}
const oneLine = (s, max = 300) => String(s).replace(/\s+/g, " ").trim().slice(0, max);
const UNSAFE_RE = new RegExp(`[${[[0x00, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x2069], [0xfeff, 0xfeff]].map(([a, b]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`).join("")}]`, "g");
function cleanName(s, max = 80) {
  const t = String(s).replace(UNSAFE_RE, "?");
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
}

function parseAnswer(text, proposal) {
  if (typeof text !== "string" || !proposal || !Array.isArray(proposal.items)) return null;
  const t = text.trim();
  if (/^none$/i.test(t)) return { items: [] };
  const count = proposal.items.length;
  if (!count) return null;
  const all = t.match(/^ok[ \t]+([1-9]\d*)$/i);
  if (all) return parseInt(all[1], 10) === count ? { items: proposal.items.slice() } : null;
  const m = t.match(/^ok[ \t]+([1-9]\d*)[ \t]+without[ \t]+(\d+(?:[ \t]*,[ \t]*\d+)*)$/i);
  if (!m || parseInt(m[1], 10) !== count) return null;
  const drop = m[2].split(",").map((x) => parseInt(x.trim(), 10));
  const have = new Set(proposal.items.map((i) => i.n));
  if (!drop.every((n) => have.has(n))) return null;
  return { items: proposal.items.filter((i) => !drop.includes(i.n)) };
}

const TOKEN = "[A-Za-z0-9._/:@=,-]+";
const LINE_RE = new RegExp(`^${TOKEN}(?: ${TOKEN})*$`);
const PLAIN_REF_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const REMOTE_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
function plainRef(x) {
  return typeof x === "string" && PLAIN_REF_RE.test(x) && x !== "HEAD" && !x.startsWith("-") && !x.startsWith("refs/") && !x.includes("..") && !x.endsWith(".lock");
}
const NAMESPACE_RE = /^(heads|tags|remotes|refs)\//i;
function pushRef(x) { return plainRef(x) && !NAMESPACE_RE.test(x); }
function relFile(x) {
  return typeof x === "string" && /^[A-Za-z0-9._/-]+$/.test(x) && !x.startsWith("-") && !x.startsWith("/") && x.split("/").every((p) => p && p !== "..");
}
function parseNameable(command) {
  if (typeof command !== "string" || !LINE_RE.test(command)) return null;
  const t = command.split(" ");
  if (t[0] === "git" && t[1] === "push") {
    const remote = t[2];
    if (typeof remote !== "string" || !REMOTE_RE.test(remote)) return null;
    if (t.length === 5 && t[3] === "tag") return pushRef(t[4]) ? { kind: "push-tag", remote, tag: t[4] } : null;
    if (t.length !== 4 || t[3] === "tag") return null;
    const spec = t[3];
    const c = spec.indexOf(":");
    if (c < 0) return pushRef(spec) ? { kind: "push", remote, src: spec, dst: spec, colon: false } : null;
    const src = spec.slice(0, c);
    const dst = spec.slice(c + 1);
    return (src === "HEAD" || pushRef(src)) && pushRef(dst) ? { kind: "push", remote, src, dst, colon: true } : null;
  }
  if (t[0] === "gh" && t[1] === "release") {
    if (t[2] === "edit") return t.length === 5 && plainRef(t[3]) && t[4] === "--draft=false" ? { kind: "release", sub: "edit", tag: t[3] } : null;
    if (t[2] !== "create" || !plainRef(t[3])) return null;
    const r = { kind: "release", sub: "create", tag: t[3], notesFile: null, prerelease: false, verifyTag: false, latest: false };
    for (let i = 4; i < t.length; i++) {
      const a = t[i];
      if (a === "--notes-file" && r.notesFile === null && relFile(t[i + 1])) { r.notesFile = t[++i]; continue; }
      if (a === "--prerelease" && !r.prerelease) { r.prerelease = true; continue; }
      if (a === "--verify-tag" && !r.verifyTag) { r.verifyTag = true; continue; }
      if (a === "--latest" && !r.latest) { r.latest = true; continue; }
      return null;
    }
    return r;
  }
  if (command === "npm publish") return { kind: "npm" };
  if (command === "vercel deploy --prod" || command === "vercel --prod") return { kind: "deploy", host: "vercel" };
  if (command === "netlify deploy --prod") return { kind: "deploy", host: "netlify" };
  if (t[0] === "node" && t[1] === "scripts/mc/release-canonical.js" && t[2] === "--canonical" && t[4] === "--version" && t[6] === "--apply" &&
    (t.length === 7 || (t.length === 8 && t[7] === "--no-tag"))) {
    if (typeof t[3] !== "string" || t[3].startsWith("-") || !VERSION_RE.test(t[5])) return null;
    return { kind: "mc-release", canonical: t[3], version: t[5], noTag: t.length === 8 };
  }
  return null;
}
function envFor(p) {
  if (!p) return [];
  if (p.kind === "push" || p.kind === "push-tag" || p.kind === "mc-release") return GIT_ENV.slice();
  if (p.kind === "release") return GIT_ENV.concat(GH_ENV);
  if (p.kind === "npm") return NPM_ENV.slice();
  if (p.kind === "deploy") return p.host === "vercel" ? VERCEL_ENV.slice() : NETLIFY_ENV.slice();
  return [];
}

const NAME_SHOWN = 60;
const STARTS_SHOWN = 10;
function startsShown(l) {
  if (!Array.isArray(l) || !l.length) return "nothing found";
  const one = (s) => {
    const m = /^(workflow|host file) ([\s\S]*)$/.exec(String(s));
    return m ? `${m[1]} ${cleanName(m[2], NAME_SHOWN)}` : cleanName(String(s), NAME_SHOWN);
  };
  const shown = l.slice(0, STARTS_SHOWN).map(one).join(", ");
  return l.length > STARTS_SHOWN ? `${shown}, and ${l.length - STARTS_SHOWN} more` : shown;
}
function plainLine(item) {
  try {
    const p = item && typeof item === "object" && typeof item.command === "string" ? parseNameable(item.command) : null;
    const f = item && item.facts && typeof item.facts === "object" ? item.facts : null;
    if (!p || !f || p.kind !== item.kind) return MISMATCH_LINE;
    const vis = (v) => (v === "public" || v === "private" || v === "internal" ? v : "visibility unknown");
    const starts = (l) => `this checkout's workflow and host files start on it: ${startsShown(l)}`;
    const hookFiles = Array.isArray(f.hooks) ? `; hook files in its hooks folder: ${f.hooks.length ? f.hooks.map((h) => cleanName(h)).join(", ") : "nothing found"}` : "";
    const hook = `${f.pre_push ? "; runs your pre-push hook" : ""}${hookFiles}`;
    if (p.kind === "push") {
      const what = p.colon ? `${p.src === "HEAD" ? "the current commit" : `branch ${p.src}`} as branch ${p.dst}` : `branch ${p.dst}`;
      return `Push ${what} to ${f.address} (${vis(f.visibility)}) through remote ${p.remote}; ${starts(f.starts)}${hook}`;
    }
    if (p.kind === "push-tag") return `Push tag ${p.tag} to ${f.address} (${vis(f.visibility)}) through remote ${p.remote}; ${starts(f.starts)}${hook}`;
    if (p.kind === "release") {
      const where = typeof f.gh_host === "string" && f.gh_host ? `${f.gh_host}/${f.repo}` : `${f.repo} (host unknown)`;
      if (p.sub === "edit") return `Publish the draft GitHub release ${p.tag} of ${where} (${vis(f.visibility)})`;
      const parts = [`Publish GitHub release ${p.tag} of ${where} (${vis(f.visibility)})`];
      if (p.prerelease) parts.push("marked pre-release");
      if (p.latest) parts.push("marked as the latest release");
      if (p.verifyTag) parts.push(`only if tag ${p.tag} is already on GitHub`);
      if (p.notesFile) parts.push(`with the notes in ${p.notesFile}`);
      const tagLine = p.verifyTag ? "" : `; if tag ${p.tag} is not on GitHub yet, GitHub creates it from the default branch${typeof f.default_branch === "string" && f.default_branch ? ` (${f.default_branch})` : ""}`;
      return parts.join(", ") + (p.prerelease ? "" : "; without --prerelease the release is not marked pre-release") + tagLine;
    }
    if (p.kind === "npm") {
      const pc = f.publish_config === null || f.publish_config === undefined ? "none" : f.publish_config;
      const sc = f.scripts && typeof f.scripts === "object" ? Object.entries(f.scripts) : [];
      const scripts = sc.length ? sc.map(([k, v]) => `${k} ${JSON.stringify(v)}`).join(", ") : "none";
      return `Publish npm package ${f.name} at version ${item.version}, which package.json must say when it runs, to ${f.registry}; ` +
        `package.json publishConfig: ${pc}; publish scripts: ${scripts}${f.private ? "; package.json marks it private, so npm refuses to publish it" : ""}`;
    }
    if (p.kind === "deploy") {
      if (f.host !== p.host) return MISMATCH_LINE;
      if (p.host === "vercel") return `Deploy this folder to production on Vercel project ${f.project_name || f.project_id} (project id ${f.project_id}${f.org_id ? `, team ${f.org_id}` : ""}), as .vercel/project.json links it`;
      return `Deploy this folder to production on Netlify site ${f.site_id}, as .netlify/state.json links it`;
    }
    if (p.kind === "mc-release") {
      return `Cut release ${p.version} in the clone at ${f.canonical}, then push its main${p.noTag ? "" : ` and the tag mc@${p.version}`} to ${f.address} (${vis(f.visibility)})${hookFiles}`;
    }
  } catch { }
  return MISMATCH_LINE;
}

function validFiles(files) {
  return Array.isArray(files) && files.every((f) => f && typeof f.path === "string" && f.path && typeof f.sha256 === "string" && f.sha256);
}
function validItem(i) {
  if (!i || typeof i !== "object" || !Number.isInteger(i.n) || !KINDS.includes(i.kind) || typeof i.command !== "string") return false;
  if (typeof i.cwd !== "string" || !i.cwd || !i.facts || typeof i.facts !== "object") return false;
  if (!i.reach || typeof i.reach !== "object" || !validFiles(i.reach.files)) return false;
  if (!Array.isArray(i.reach.env) || !i.reach.env.every((e) => typeof e === "string") || !i.reach.expect || typeof i.reach.expect !== "object") return false;
  if (i.kind === "npm" && (typeof i.version !== "string" || !VERSION_RE.test(i.version))) return false;
  const p = parseNameable(i.command);
  return Boolean(p) && p.kind === i.kind;
}
const UNREADABLE = "list-unreadable";
function unreadableState(root, sid, record) {
  const last = readLog(root, sid).at(-1);
  if (last && last.outcome === UNREADABLE && typeof last.ts === "string") return { state: "off", named: null, unreadable_at: last.ts };
  const ts = new Date().toISOString();
  if (record) appendLog(root, sid, { ts, step: "the walk-away list could not be read", kind: UNREADABLE, target: "", outcome: UNREADABLE });
  return { state: "off", named: null, unreadable_at: ts };
}
function unreadableSince(root, sid, namedAt) {
  const t = Date.parse(namedAt);
  const row = readLog(root, sid).find((r) => r.outcome === UNREADABLE && !(Date.parse(r.ts) < t));
  return row ? (typeof row.ts === "string" ? row.ts : new Date().toISOString()) : null;
}
function namedState(sid, root, record) {
  if (!okSid(sid)) return { state: "off", named: null };
  const file = fileFor(root, sid, "named.json");
  try { fs.statSync(file); } catch (e) {
    return e && (e.code === "ENOENT" || e.code === "ENOTDIR") ? { state: "off", named: null } : unreadableState(root, sid, record);
  }
  let n;
  try { n = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return unreadableState(root, sid, record); }
  if (!n || typeof n !== "object" || n.schema !== NAMED_SCHEMA || n.session_id !== sid || !Array.isArray(n.items) || !n.items.every(validItem) || n.free !== undefined) {
    return { state: "broken", named: null };
  }
  const exp = Date.parse(n.expires_at);
  if (!Number.isFinite(exp)) return { state: "broken", named: null };
  if (exp <= Date.now()) return { state: "off", named: null };
  const since = unreadableSince(root, sid, n.named_at);
  if (since) return { state: "off", named: null, unreadable_at: since };
  return { state: "on", named: n };
}
function namedFor(sessionId, root) {
  const s = namedState(sessionId, root);
  return s.state === "on" ? s.named : null;
}

function onPrompt(event, root) {
  try {
    if (!event || typeof event !== "object" || !okSid(event.session_id) || typeof root !== "string") return null;
    const sid = event.session_id;
    const pfile = fileFor(root, sid, "proposal.json");
    if (!fs.existsSync(pfile)) return null;
    const prop = readJson(pfile);
    const noMatch = { outcome: "no-match" };
    try { fs.unlinkSync(pfile); } catch { return noMatch; }
    if (typeof event.prompt !== "string") return noMatch;
    if (!prop || prop.schema !== PROPOSAL_SCHEMA || prop.session_id !== sid || !Array.isArray(prop.items) || !prop.items.every(validItem)) return noMatch;
    if (prop.free !== undefined || prop.sha256 !== sha(prop.items)) return noMatch;
    const made = Date.parse(prop.created_at);
    if (!Number.isFinite(made) || Date.now() - made > ANSWER_WINDOW_MIN * 60000 || made - Date.now() > 60000) return noMatch;
    const ans = parseAnswer(event.prompt, prop);
    if (!ans) return noMatch;
    const now = Date.now();
    const named = {
      schema: NAMED_SCHEMA,
      session_id: sid,
      named_at: new Date(now).toISOString(),
      expires_at: new Date(now + LIST_HOURS * 3600 * 1000).toISOString(),
      items: ans.items,
      proposal_sha256: prop.sha256,
      typed_line: event.prompt,
    };
    try { atomicWrite(fileFor(root, sid, "named.json"), JSON.stringify(named, null, 2) + "\n"); } catch { return { outcome: "not-recorded" }; }
    return { outcome: "recorded", named };
  } catch {
    return null;
  }
}
function hookMessage(result, event, root) {
  try {
    if (!result || typeof result !== "object") return "";
    if (result.outcome === "no-match") return NO_MATCH_MSG;
    if (result.outcome === "not-recorded") return NOT_RECORDED_MSG;
    if (result.outcome !== "recorded") return "";
    const n = namedFor(event && event.session_id, root);
    if (!n) return NOT_RECORDED_MSG;
    if (!n.items.length) return NONE_MSG;
    const k = n.items.length;
    return `Walk-away mode recorded ${k} step${k === 1 ? "" : "s"}: ${n.items.map((i) => `${i.n}. ${plainLine(i)} — ${i.command} (in ${i.cwd})`).join("; ")}.`;
  } catch {
    return "";
  }
}

function clearAll(root) {
  let n = 0;
  try {
    const dir = dirFor(root);
    const had = new Set();
    for (const f of fs.readdirSync(dir)) {
      const m = /^(.+)\.named\.json$/.exec(f);
      if (m && okSid(m[1])) had.add(m[1]);
    }
    for (const sid of had) appendLog(root, sid, { step: "the list was switched off", kind: "switch-off", target: "", outcome: "switched-off" });
    for (const f of fs.readdirSync(dir)) {
      if (/\.(named|proposal)\.json$/.test(f)) {
        try { fs.unlinkSync(path.join(dir, f)); n++; } catch { }
      }
    }
  } catch { }
  return n;
}

function findGit(start) {
  let dir = path.resolve(toNative(String(start)));
  for (let i = 0; i < 40; i++) {
    const g = path.join(dir, ".git");
    try {
      const st = fs.statSync(g);
      if (st.isDirectory()) return { top: dir, gitdir: g, common: g };
      if (st.isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(g, "utf8"));
        if (m) {
          const gitdir = path.resolve(dir, m[1].trim());
          let common = gitdir;
          try { common = path.resolve(gitdir, fs.readFileSync(path.join(gitdir, "commondir"), "utf8").trim()); } catch { }
          return { top: dir, gitdir, common };
        }
      }
    } catch { }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}
function parseConfig(text) {
  const remotes = {};
  const branches = {};
  const top = { remote: {}, push: {}, rewrites: false, includes: false };
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const sec = /^\[(\w+)(?:\s+"([^"]*)")?\]$/.exec(line);
    if (sec) {
      const kind = sec[1].toLowerCase();
      if (kind === "remote") cur = sec[2] === undefined ? top.remote : remotes[sec[2]] = remotes[sec[2]] || {};
      else if (kind === "branch") cur = sec[2] === undefined ? null : branches[sec[2]] = branches[sec[2]] || {};
      else if (kind === "push" && sec[2] === undefined) cur = top.push;
      else {
        cur = null;
        if (kind === "url") top.rewrites = true;
        if (kind === "include" || kind === "includeif") top.includes = true;
      }
      continue;
    }
    const kv = /^(\w+)\s*=\s*(.*)$/.exec(line);
    if (kv && cur) {
      const k = kv[1].toLowerCase();
      cur[k] = kv[2].trim();
      (cur._all = cur._all || {})[k] = (cur._all[k] || []).concat(kv[2].trim());
    }
  }
  return { remotes, branches, top };
}
function repoInfo(cwd) {
  const g = findGit(cwd);
  if (!g) return null;
  let cfg = { remotes: {}, branches: {}, top: { remote: {}, push: {}, rewrites: false, includes: false } };
  try { cfg = parseConfig(fs.readFileSync(path.join(g.common, "config"), "utf8")); } catch { }
  let branch = null;
  try { const m = /^ref:\s*refs\/heads\/(.+)$/m.exec(fs.readFileSync(path.join(g.gitdir, "HEAD"), "utf8")); if (m) branch = m[1].trim(); } catch { }
  return { ...g, cfg, branch };
}
function normUrl(u) {
  return String(u).trim().replace(/^(\w+:\/\/)[^@/]*@/, "$1").replace(/\/+$/, "").replace(/\.git$/, "");
}
function remoteUrl(info, nameOrUrl) {
  const r = info.cfg.remotes[nameOrUrl];
  if (r && (r.pushurl || r.url)) return normUrl(r.pushurl || r.url);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(nameOrUrl) || /^[\w.-]+@[\w.-]+:/.test(nameOrUrl)) return normUrl(nameOrUrl);
  return null;
}
function defaultBranches(info, remoteName) {
  const set = new Set(["main", "master"]);
  try {
    const m = /^ref:\s*refs\/remotes\/[^/]+\/(.+)$/m.exec(fs.readFileSync(path.join(info.common, "refs", "remotes", remoteName, "HEAD"), "utf8"));
    if (m) set.add(m[1].trim());
  } catch { }
  return set;
}
function isTagName(info, name) {
  try { if (fs.statSync(path.join(info.common, "refs", "tags", ...name.split("/"))).isFile()) return true; } catch { }
  try { return new RegExp(`^[0-9a-f]{40}\\s+refs/tags/${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m").test(fs.readFileSync(path.join(info.common, "packed-refs"), "utf8")); } catch { return false; }
}

function stripComment(l) { return l.replace(/(^|\s)#.*$/, ""); }
function globToRe(g) {
  return new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*").replace(/\?/g, "[^/]") + "$");
}
function listValues(lines, start, indent) {
  const first = lines[start].replace(/^[^:]*:/, "").trim();
  const out = [];
  if (first) { for (const v of first.replace(/^\[|\]$/g, "").split(",")) { const x = v.trim().replace(/^['"]|['"]$/g, ""); if (x) out.push(x); } return out; }
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(\s*)-\s*(.+)$/.exec(lines[i]);
    if (!m || m[1].length <= indent) break;
    out.push(m[2].trim().replace(/^['"]|['"]$/g, ""));
  }
  return out;
}
function pushTrigger(text) {
  const lines = text.replace(/\r/g, "").split("\n").map(stripComment);
  const idx = lines.findIndex((l) => /^["']?on["']?\s*:/.test(l));
  if (idx < 0) return null;
  const inline = lines[idx].replace(/^["']?on["']?\s*:/, "").trim();
  if (inline) return /\bpush\b/.test(inline) ? { branches: null, tags: null, ignore: false } : null;
  const block = [];
  for (let i = idx + 1; i < lines.length; i++) {
    if (lines[i].trim() && !/^\s/.test(lines[i])) break;
    block.push(lines[i]);
  }
  const body = block.filter((l) => l.trim());
  if (!body.length) return null;
  const base = Math.min(...body.map((l) => l.match(/^\s*/)[0].length));
  for (let i = 0; i < block.length; i++) {
    const l = block[i];
    const ind = l.match(/^\s*/)[0].length;
    if (!l.trim() || ind !== base) continue;
    if (/^\s*-\s*push\s*$/.test(l)) return { branches: null, tags: null, ignore: false };
    if (!/^\s*push\s*:/.test(l)) continue;
    const t = { branches: null, tags: null, ignore: false };
    const rest = l.replace(/^\s*push\s*:/, "").trim();
    if (rest && rest !== "{}") { if (/branches-ignore|tags-ignore/.test(rest)) t.ignore = true; return t; }
    for (let j = i + 1; j < block.length; j++) {
      const lj = block[j];
      if (!lj.trim()) continue;
      const indj = lj.match(/^\s*/)[0].length;
      if (indj <= base) break;
      const key = /^\s*([\w-]+)\s*:/.exec(lj);
      if (!key) continue;
      if (key[1] === "branches") t.branches = listValues(block, j, indj);
      else if (key[1] === "tags") t.tags = listValues(block, j, indj);
      else if (key[1] === "branches-ignore" || key[1] === "tags-ignore") t.ignore = true;
    }
    return t;
  }
  return null;
}
function triggerMatches(t, ref, isTag) {
  if (!t) return false;
  if (t.branches === null && t.tags === null) return true;
  if (isTag) return t.tags !== null && t.tags.some((g) => globToRe(g).test(ref));
  if (t.branches === null) return t.ignore;
  return t.branches.some((g) => globToRe(g).test(ref));
}
function setsOff(top, ref, isTag) {
  const out = [];
  for (const f of HOST_FILES) if (fs.existsSync(path.join(top, f))) out.push(`host file ${f}`);
  try {
    const wdir = path.join(top, ".github", "workflows");
    for (const f of fs.readdirSync(wdir).sort()) {
      if (!/\.ya?ml$/i.test(f)) continue;
      let t = null;
      try { t = pushTrigger(fs.readFileSync(path.join(wdir, f), "utf8")); } catch { t = null; }
      if (triggerMatches(t, ref, isTag)) out.push(`workflow ${f}`);
    }
  } catch { }
  return out;
}

function splitSegments(cmd) {
  const segs = [];
  let cur = "";
  let q = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) { cur += c; if (c === q) q = null; else if (c === "\\" && q === '"' && i + 1 < cmd.length) { cur += cmd[++i]; } continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === ";" || c === "\n" || c === "|" || c === "&" || c === "(" || c === ")" || c === "`") {
      if ((c === "|" || c === "&") && cmd[i + 1] === c) i++;
      else if (c === "&" && (cmd[i - 1] === ">" || cmd[i - 1] === "<" || cmd[i + 1] === ">")) { cur += c; continue; }
      segs.push(cur); cur = "";
      continue;
    }
    cur += c;
  }
  segs.push(cur);
  return segs.map((s) => s.trim()).filter(Boolean);
}
function tokenize(seg) {
  const toks = [];
  let cur = "";
  let q = null;
  let has = false;
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (q) { if (c === q) q = null; else cur += c; continue; }
    if (c === '"' || c === "'") { q = c; has = true; continue; }
    if (/\s/.test(c)) { if (has || cur) toks.push(cur); cur = ""; has = false; continue; }
    cur += c; has = true;
  }
  if (has || cur) toks.push(cur);
  return toks;
}
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "eval", "cmd", "cmd.exe", "powershell", "powershell.exe", "pwsh", "pwsh.exe"]);
const base = (t) => path.basename(String(t)).replace(/\.(cmd|exe|ps1)$/i, "");
const KEYWORDS = new Set(["if", "then", "else", "elif", "while", "until", "do", "!", "{", "}", "time"]);
const TOOL_ALIASES = { "firebase-tools": "firebase", "netlify-cli": "netlify", flyctl: "fly" };
function cmdName(t) {
  const n = base(t).replace(/@[^@]*$/, "");
  return TOOL_ALIASES[n] || n;
}
const ENV_ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
function dropRunnerOptions(t) {
  while (t.length && t[0].startsWith("-")) {
    const a = t[0];
    if (a === "--") { t.shift(); break; }
    t.shift();
    if ((a === "-p" || a === "--package") && t.length) t.shift();
  }
}
function stripLead(tokens0, ctx) {
  const t = tokens0.slice();
  const env = {};
  for (let n = 0; n < 60 && t.length; n++) {
    const w = t[0];
    const m = ENV_ASSIGN.exec(w);
    if (m) { env[m[1]] = m[2]; t.shift(); continue; }
    if (KEYWORDS.has(w)) { t.shift(); continue; }
    const name = base(w);
    if (name === "command" || name === "nohup" || name === "setsid" || name === "stdbuf") { t.shift(); while (t.length && t[0].startsWith("-")) t.shift(); continue; }
    if (name === "exec") { t.shift(); while (t.length && t[0].startsWith("-")) { const a = t.shift(); if (a === "-a" && t.length) t.shift(); } continue; }
    if (name === "sudo") { t.shift(); while (t.length && t[0].startsWith("-")) { const a = t.shift(); if (/^-[ugpChDrtU]$/.test(a) && t.length) t.shift(); } continue; }
    if (name === "env") {
      t.shift();
      while (t.length && t[0].startsWith("-")) {
        const a = t.shift();
        if (a === "-C" || a === "--chdir" || /^--chdir=/.test(a) || /^-C./.test(a)) { if (ctx) ctx.tainted = true; if (a === "-C" || a === "--chdir") t.shift(); }
        else if ((a === "-u" || a === "-S" || a === "--unset") && t.length) t.shift();
      }
      continue;
    }
    if (name === "timeout") {
      t.shift();
      while (t.length && t[0].startsWith("-")) { const a = t.shift(); if (/^(-k|-s|--kill-after|--signal)$/.test(a) && t.length) t.shift(); }
      if (t.length) t.shift();
      continue;
    }
    if (name === "nice") { t.shift(); while (t.length && t[0].startsWith("-")) { const a = t.shift(); if (a === "-n" && t.length) t.shift(); } continue; }
    if (name === "npx" || name === "pnpx" || name === "bunx") { t.shift(); dropRunnerOptions(t); continue; }
    if (/^(pnpm|yarn|bun|npm)$/.test(name) && t.length > 1 && (t[1] === "dlx" || t[1] === "exec" || (t[1] === "x" && name !== "yarn"))) {
      t.splice(0, 2);
      dropRunnerOptions(t);
      continue;
    }
    break;
  }
  return { tokens: t, env };
}

function wordsOf(args, valued) {
  const v = new Set(valued || []);
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("-") && a !== "-") { if (v.has(a)) i++; continue; }
    out.push(a);
  }
  return out;
}
const hasFlag = (args, ...names) => args.some((t) => names.some((x) => t === x || t.startsWith(x + "=")));
const STEP_KINDS = ["push-main", "push-public", "push-tag", "push-branch", "publish", "deploy"];
const markUnresolved = (s) => (STEP_KINDS.includes(s.kind) ? { ...s, unresolved: true } : s);
function semverOf(v) {
  if (typeof v !== "string") return "unknown";
  const x = v.replace(/^.*@/, "").replace(/^v/, "");
  return SEMVER_RE.test(x) ? x : "unknown";
}

function parsePush(args, cwd) {
  const flags = [];
  const pos = [];
  const valued = new Set(["-o", "--push-option", "--receive-pack", "--exec", "--repo"]);
  let repoVal;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("-") && a !== "-") {
      flags.push(a);
      if (valued.has(a)) { if (a === "--repo" && i + 1 < args.length) repoVal = args[i + 1]; i++; }
    } else pos.push(a);
  }
  const has = (re) => flags.some((f) => re.test(f));
  const info = repoInfo(cwd);
  const steps = [];
  const urlOf = (name) => (info ? remoteUrl(info, name) : null);
  let remoteArg = pos[0];
  let refspecs = pos.slice(1);
  if (flags.some((f) => /^--repo=/.test(f))) { remoteArg = flags.find((f) => /^--repo=/.test(f)).slice(7); refspecs = pos; }
  else if (repoVal !== undefined) { remoteArg = repoVal; refspecs = pos; }
  let uncertain = false;
  if (info) {
    const cf = info.cfg;
    const bc = info.branch && cf.branches[info.branch];
    if (cf.top.includes || cf.top.rewrites) uncertain = true;
    if (!remoteArg) {
      if ((bc && bc.pushremote) || cf.top.remote.pushdefault) uncertain = true;
      remoteArg = (bc && bc.remote) || "origin";
      if (bc && bc.merge && info.branch && bc.merge !== `refs/heads/${info.branch}`) uncertain = true;
    }
    const pd = String(cf.top.push.default || "simple").toLowerCase();
    if (!refspecs.length && pd !== "simple" && pd !== "current") uncertain = true;
    const rc = cf.remotes[remoteArg];
    if (rc) {
      if (rc.mirror !== undefined && !/^(false|no|off|0)$/i.test(rc.mirror)) uncertain = true;
      if (!refspecs.length && rc._all && rc._all.push && rc._all.push.length) uncertain = true;
      const pu = (rc._all && rc._all.pushurl) || [];
      const un = (rc._all && rc._all.url) || [];
      if (pu.length > 1 || (!pu.length && un.length > 1)) uncertain = true;
    }
  }
  const url = remoteArg ? urlOf(remoteArg) : null;
  const remoteName = info && remoteArg && info.cfg.remotes[remoteArg] ? remoteArg : "origin";
  const unresolved = () => markUnresolved({ kind: "push-main", target: `${url || "unknown"} ?` });

  if (has(/^--force/) || has(/^-[a-zA-Z]*f[a-zA-Z]*$/) || refspecs.some((r) => r.startsWith("+"))) steps.push({ kind: "force-push", target: `${url || "unknown"} *` });
  if (has(/^--delete$/) || has(/^-[a-zA-Z]*d[a-zA-Z]*$/) || has(/^--mirror$/) || has(/^--prune$/) || refspecs.some((r) => r.startsWith(":"))) {
    steps.push({ kind: "remote-delete", target: `${url || "unknown"} *` });
    return steps;
  }
  if (!url || uncertain) { steps.push(unresolved()); return steps; }
  if (has(/^--tags$/) || has(/^--follow-tags$/)) steps.push({ kind: "push-tag", target: `${url} tag:*` });
  if (has(/^--all$/)) steps.push({ kind: "push-main", target: `${url} *` });

  let list = refspecs;
  if (list[0] === "tag" && list.length > 1) list = list.slice(1).map((t) => `refs/tags/${t}`);
  if (!list.length && !has(/^--tags$/) && !has(/^--all$/)) list = [info && info.branch ? info.branch : "HEAD"];
  for (let spec of list) {
    spec = spec.replace(/^\+/, "");
    const colon = spec.indexOf(":");
    let dst = colon >= 0 ? spec.slice(colon + 1) : spec;
    if (colon < 0 && dst === "HEAD") dst = info && info.branch ? info.branch : "";
    if (!dst || /[*?[\]]/.test(dst)) { steps.push(unresolved()); continue; }
    if (dst.startsWith("refs/tags/")) { steps.push({ kind: "push-tag", target: `${url} tag:${dst.slice(10)}` }); continue; }
    dst = dst.replace(/^refs\/heads\//, "");
    if (colon < 0 && info && isTagName(info, dst)) { steps.push({ kind: "push-tag", target: `${url} tag:${dst}` }); continue; }
    const isMain = !info || defaultBranches(info, remoteName).has(dst);
    steps.push({ kind: isMain ? "push-main" : "push-branch", target: `${url} ${dst}` });
  }
  return steps;
}

function npmVersion(cwd) {
  try { return semverOf(JSON.parse(fs.readFileSync(path.join(path.resolve(toNative(cwd)), "package.json"), "utf8")).version); } catch { return "unknown"; }
}

function flagValue(args, names) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    for (const n of names) {
      if (a === n) return args[i + 1] && !args[i + 1].startsWith("-") ? args[i + 1] : undefined;
      if (n.startsWith("--") && a.startsWith(n + "=")) return a.slice(n.length + 1);
    }
  }
  return undefined;
}
const VALUED = {
  vercel: ["--cwd", "--project", "--target", "--token", "-t", "--scope", "-S", "--env", "-e", "--build-env", "-b", "--meta", "-m", "--regions", "--scale", "--archive", "--local-config", "-A", "--global-config", "-Q", "--name", "-n"],
  netlify: ["--site", "-s", "--dir", "-d", "--message", "-m", "--auth", "--functions", "-f", "--alias"],
  fly: ["--app", "-a", "--config", "-c", "--image", "-i", "--dockerfile", "--vm-size", "--vm-memory", "--vm-cpus", "--vm-cpukind", "--vm-cpu-kind", "--vm-gpus", "--vm-gpu-kind", "--regions", "--region", "-r", "--org", "-o", "--strategy", "--env", "-e", "--build-arg", "--build-secret", "--primary-region", "--process-groups", "--max-concurrent", "--wait-timeout", "--lease-timeout", "--scale"],
  wrangler: ["--name", "--project-name", "--config", "-c", "--env", "-e", "--branch", "--commit-hash", "--commit-message", "--compatibility-date", "--routes", "--tag", "--message"],
  firebase: ["--project", "-P", "--config", "--token", "--only", "--except", "-m", "--message", "--account"],
};
const NPM_VALUED = ["--tag", "--access", "--otp", "--registry", "--new-version", "--filter", "-F", "--prefix", "-C", "--dir", "--cwd", "--workspace", "-w", "--userconfig", "--cache", "--publish-branch"];
const GH_VALUED = ["--repo", "-R", "--title", "-t", "--notes", "-n", "--notes-file", "-F", "--target", "--discussion-category", "--notes-start-tag", "--base", "-B", "--body", "-b", "--body-file", "--subject", "--match-head-commit", "--author-email", "-A"];
const FLY_BILLABLE_FLAGS = ["--vm-size", "--vm-memory", "--vm-cpus", "--vm-cpukind", "--vm-cpu-kind", "--vm-gpus", "--vm-gpu-kind", "--ha", "--regions", "--region", "--scale"];
const GIT_CONFIG_KEY = /^(?:(?:push|remote|url|include|includeif)\.|core\.(?:sshcommand|hookspath)$|branch\..+\.(?:remote|pushremote|merge)$)/;
const GIT_ENV_KEY = /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|NAMESPACE|CONFIG\w*)$/;

function billableForm(host, rest) {
  const p = wordsOf(rest, VALUED[host]);
  const has = (...f) => hasFlag(rest, ...f);
  if (host === "vercel") return ["domains", "dns", "certs", "regions"].includes(p[0]) || (p[0] === "project" && p[1] === "add") || has("--scale", "--regions");
  if (host === "netlify") return p[0] === "sites:create" || (p[0] === "sites" && p[1] === "create") || p[0] === "addons" || /^addons:/.test(p[0] || "");
  if (host === "fly") {
    return ["scale", "regions", "launch", "postgres", "pg", "redis"].includes(p[0]) || (["apps", "app"].includes(p[0]) && p[1] === "create") ||
      (["volumes", "volume", "vol"].includes(p[0]) && p[1] === "create") || (p[0] === "ips" && /^allocate/.test(p[1] || "")) ||
      (p[0] === "deploy" && has(...FLY_BILLABLE_FLAGS));
  }
  if (host === "wrangler") return ["d1", "kv", "kv:namespace", "r2", "queues"].includes(p[0]) && p.includes("create");
  if (host === "firebase") return p[0] === "projects:create" || (p[0] === "projects" && p[1] === "create");
  return false;
}
function deployStep(host) { return { kind: "deploy", target: host }; }
function withBillable(host, rest, deploys) {
  if (!billableForm(host, rest)) return deploys;
  const words = wordsOf(rest, VALUED[host]).slice(0, 3).join(" ");
  return [{ kind: "billable-change", target: `${host} ${words}`.trim() }, ...deploys];
}

function remoteNameFor(info) { return (info.branch && info.cfg.branches[info.branch] && info.cfg.branches[info.branch].remote) || "origin"; }
function repoMatches(info, arg) {
  if (!info || typeof arg !== "string" || !arg) return false;
  const url = remoteUrl(info, remoteNameFor(info));
  if (!url) return false;
  const a = normUrl(arg);
  if (a === url) return true;
  return a.includes("/") && (url.endsWith("/" + a) || url.endsWith(":" + a));
}
function stepsOfTokens(tokens0, ctx) {
  const steps = stepsCore(tokens0, ctx);
  return ctx.tainted ? steps.map(markUnresolved) : steps;
}
function runIn(command, ctx) {
  const steps = [];
  for (const seg of splitSegments(command)) {
    const tokens = tokenize(seg);
    if (tokens.length) steps.push(...stepsOfTokens(tokens, ctx));
  }
  return steps;
}
function stepsCore(tokens0, ctx) {
  const lead = stripLead(tokens0, ctx);
  const tokens = lead.tokens;
  if (!tokens.length) { Object.assign(ctx.env, lead.env); return []; }
  const env = { ...ctx.env, ...lead.env };
  const head = cmdName(tokens[0]);
  const rest = tokens.slice(1);
  const wd = ctx.wd;
  if (head === "cd" || head === "pushd" || head === "popd" || head === "chdir") { ctx.tainted = true; return []; }
  if (head === "export") { for (const t of rest) { const m = ENV_ASSIGN.exec(t); if (m) ctx.env[m[1]] = m[2]; } return []; }
  if (SHELLS.has(head)) {
    const i = rest.findIndex((t) => /^(-c|-lc|-ic|\/c|\/k|-command|-c?ommand)$/i.test(t));
    const inner = head === "eval" ? rest.join(" ") : i >= 0 ? rest.slice(i + 1).join(" ") : "";
    if (!inner) return [];
    const saved = ctx.env;
    ctx.env = { ...saved, ...lead.env };
    try { return runIn(inner, ctx); } finally { ctx.env = saved; }
  }
  if (head === "git") {
    let dir = wd;
    let i = 0;
    let unresolved = Object.keys(env).some((k) => GIT_ENV_KEY.test(k));
    let gitDir = null;
    let workTree = null;
    const at = (p) => path.resolve(toNative(dir), toNative(p));
    const cfgKey = (kv) => String(kv).split("=")[0].toLowerCase();
    while (i < rest.length && rest[i].startsWith("-")) {
      const a = rest[i];
      if (a === "-C" && rest[i + 1]) { dir = at(rest[i + 1]); i += 2; continue; }
      if ((a === "-c" || a === "--config-env") && rest[i + 1]) { if (GIT_CONFIG_KEY.test(cfgKey(rest[i + 1]))) unresolved = true; i += 2; continue; }
      if (/^--config-env=/.test(a)) { if (GIT_CONFIG_KEY.test(cfgKey(a.slice(13)))) unresolved = true; i++; continue; }
      if (a === "--git-dir" && rest[i + 1]) { gitDir = at(rest[i + 1]); i += 2; continue; }
      if (/^--git-dir=/.test(a)) { gitDir = at(a.slice(10)); i++; continue; }
      if (a === "--work-tree" && rest[i + 1]) { workTree = at(rest[i + 1]); i += 2; continue; }
      if (/^--work-tree=/.test(a)) { workTree = at(a.slice(12)); i++; continue; }
      if ((a === "--exec-path" || a === "--namespace") && rest[i + 1]) { i += 2; continue; }
      i++;
    }
    const sub = rest[i];
    if (sub === "checkout" || sub === "switch" || sub === "symbolic-ref" || sub === "worktree") { ctx.tainted = true; return []; }
    if (sub !== "push") return [];
    if (gitDir !== null) {
      if (path.basename(gitDir) === ".git") {
        const d = path.dirname(gitDir);
        if (workTree !== null && path.resolve(workTree) !== path.resolve(d)) unresolved = true;
        dir = d;
      } else unresolved = true;
    } else if (workTree !== null) unresolved = true;
    const steps = parsePush(rest.slice(i + 1), dir);
    return unresolved ? steps.map(markUnresolved) : steps;
  }
  if (head === "gh") {
    const p = wordsOf(rest, GH_VALUED);
    const repoArg = flagValue(rest, ["--repo", "-R"]) !== undefined ? flagValue(rest, ["--repo", "-R"]) : env.GH_REPO;
    const info = repoInfo(wd);
    const repoOk = repoArg === undefined || repoMatches(info, repoArg);
    if (p[0] === "release" && p[1] === "edit") {
      const dv = flagValue(rest, ["--draft"]);
      if (dv === undefined || String(dv).toLowerCase() !== "false") return [];
      const di = rest.findIndex((t) => t === "--draft");
      const rest2 = di >= 0 ? rest.filter((_, k) => k !== di + 1) : rest;
      const s = { kind: "publish", target: semverOf(wordsOf(rest2, GH_VALUED)[2]) };
      return [repoOk ? s : markUnresolved(s)];
    }
    if (p[0] === "release" && p[1] === "create") {
      const s = { kind: "publish", target: semverOf(p[2]) };
      return [repoOk ? s : markUnresolved(s)];
    }
    if (p[0] === "release" && p[1] === "delete") return [{ kind: "release-delete", target: "*" }];
    if (p[0] === "repo" && p[1] === "delete") return [{ kind: "repo-delete", target: "*" }];
    if (p[0] === "pr" && p[1] === "merge") {
      const url = info ? remoteUrl(info, remoteNameFor(info)) : null;
      return [markUnresolved({ kind: "push-main", target: `${url || "unknown"} ?` })];
    }
    return [];
  }
  if (head === "npm" || head === "pnpm" || head === "yarn" || head === "bun") {
    const p = wordsOf(rest, NPM_VALUED);
    const at = p[0] === "publish" ? 1 : head === "yarn" && p[0] === "npm" && p[1] === "publish" ? 2 : -1;
    if (at < 0 || rest.includes("--dry-run")) return [];
    const step = { kind: "publish", target: npmVersion(wd) };
    const root = path.resolve(toNative(wd));
    const other = p.slice(at).some((a) => path.resolve(root, toNative(a)) !== root);
    const selects = hasFlag(rest, "--workspace", "-w", "--workspaces", "-ws", "--recursive", "-r", "--filter", "-F", "--prefix", "-C", "--dir", "--cwd");
    return [other || selects || hasFlag(rest, "--registry") ? markUnresolved(step) : step];
  }
  if (head === "node") {
    const si = rest.findIndex((t) => /release-canonical(\.js)?$/.test(t));
    if (si >= 0) {
      const args = rest.slice(si + 1);
      if (!args.includes("--apply")) return [];
      const vi = args.findIndex((t) => t === "--version" || t.startsWith("--version="));
      const v = vi < 0 ? null : args[vi].includes("=") ? args[vi].split("=")[1] : args[vi + 1];
      return [{ kind: "publish", target: semverOf(v) }];
    }
    return [];
  }
  if (head === "vercel") {
    const p = wordsOf(rest, VALUED.vercel);
    if (p[0] === "link" || p[0] === "switch") { ctx.tainted = true; return []; }
    const prod = rest.some((t) => t === "--prod" || t === "--production") || flagValue(rest, ["--target"]) === "production" || p[0] === "promote";
    return withBillable("vercel", rest, prod ? [deployStep("vercel")] : []);
  }
  if (head === "netlify") {
    const p = wordsOf(rest, VALUED.netlify);
    if (p[0] === "link" || p[0] === "unlink" || p[0] === "switch") { ctx.tainted = true; return []; }
    return withBillable("netlify", rest, p.includes("deploy") && rest.some((t) => t === "--prod" || t === "--production" || t === "-p") ? [deployStep("netlify")] : []);
  }
  if (head === "fly") return withBillable("fly", rest, wordsOf(rest, VALUED.fly)[0] === "deploy" ? [deployStep("fly")] : []);
  if (head === "wrangler") {
    const p = wordsOf(rest, VALUED.wrangler);
    const isDeploy = ["deploy", "publish"].includes(p[0]) || (p[0] === "pages" && ["deploy", "publish"].includes(p[1])) || (p[0] === "versions" && p[1] === "deploy");
    return withBillable("wrangler", rest, isDeploy ? [deployStep("wrangler")] : []);
  }
  if (head === "firebase") {
    const p = wordsOf(rest, VALUED.firebase);
    if (p[0] === "use") { ctx.tainted = true; return []; }
    return withBillable("firebase", rest, p[0] === "deploy" ? [deployStep("firebase")] : []);
  }
  return [];
}

function matchAllIn(command, cwd) {
  return { steps: runIn(command, { wd: cwd, tainted: false, env: {} }) };
}
function matchAll(command, cwd, root) {
  if (typeof command !== "string" || !command.trim()) return [];
  const c = typeof cwd === "string" && cwd ? cwd : typeof root === "string" ? root : process.cwd();
  return matchAllIn(command, c).steps;
}
function matchStep(command, cwd, root) {
  const all = matchAll(command, cwd, root);
  if (!all.length) return null;
  return all.find((s) => OUTSIDE_KINDS.includes(s.kind)) || all[0];
}

function changedWhy(item, env) {
  const e = item.reach.expect || {};
  if (!e.real_cwd || realDir(item.cwd) !== e.real_cwd) return "its folder has changed or cannot be read";
  for (const f of item.reach.files) {
    const now = fileSha(f.path);
    if (now !== f.sha256) {
      if (now === "unreadable") return `${f.path} cannot be read`;
      return f.sha256 === "absent" ? `${f.path} now exists` : now === "absent" ? `${f.path} is gone` : `${f.path} has changed`;
    }
  }
  const hits = envHits(env, item.reach.env.concat(envFor(parseNameable(item.command))));
  if (hits.length) return `${/^[A-Za-z0-9_]{1,80}$/.test(hits[0]) ? hits[0] : "a setting that can redirect it"} is set in this environment`;
  if (e.git) {
    const g = findGit(e.git.dir);
    if (!g || !samePath(g.top, e.git.top) || !samePath(g.gitdir, e.git.gitdir) || !samePath(g.common, e.git.common)) return "its repository has changed";
    for (const n of e.no_tags || []) if (isTagName(g, n)) return `a local tag named ${n} now exists`;
    for (const r of e.refs || []) {
      if (!r || typeof r.name !== "string" || !/^refs\/(heads|tags)\//.test(r.name)) return "its record cannot be read";
      if (!(r.packed === true || (typeof r.loose === "string" && isFile(r.loose)))) return `${r.name.startsWith("refs/heads/") ? "branch" : "tag"} ${r.name.replace(/^refs\/(heads|tags)\//, "")} is gone`;
    }
    if (e.starts) {
      const now = setsOff(g.top, e.starts.ref, e.starts.tag);
      if (stable(now) !== stable(e.starts.list)) return "what a push there starts has changed";
    }
  }
  if (e.package) {
    const j = readJson(path.join(toNative(item.cwd), "package.json"));
    const now = pkgFacts(j);
    if (!now) return "package.json cannot be read";
    if (now.name !== e.package.name) return "the package name in package.json has changed";
    if (now.private !== e.package.private) return "the private setting in package.json has changed";
    if (now.publish_config !== e.package.publish_config) return "publishConfig in package.json has changed";
    if (stable(now.scripts) !== stable(e.package.scripts)) return "a publish script in package.json has changed";
    if (j.version !== item.version) return `package.json says version ${typeof j.version === "string" && VERSION_RE.test(j.version) ? j.version : "(another)"}, not ${item.version}`;
  }
  return null;
}
const OUTWARD_WORD = /\b(push|publish|deploy|release)\b/i;

const { readShellCommand, unreadableLine } = require("../hooks/lib/shell-command");
const SEP = "[/" + String.fromCharCode(92, 92) + "]+";
function esc(x) { return x.split("").map((c) => (/[A-Za-z0-9_-]/.test(c) ? c : String.fromCharCode(92) + c)).join(""); }
function folderRes(root, strictEnd, leaf, baseRels) {
  const rels = Array.isArray(baseRels) && baseRels.length ? [...baseRels] : [".claude/runtime"];
  if (!(Array.isArray(baseRels) && baseRels.length)) {
    const r = typeof root === "string" && root ? root : process.env.CLAUDE_PROJECT_DIR || process.cwd();
    const cfg = runtimeRel(path.resolve(r));
    if (!rels.includes(cfg)) rels.push(cfg);
  }
  const tail = typeof leaf === "string" && leaf ? leaf.split(/[/\\]+/).filter(Boolean).map(esc).join(SEP) : "walkaway";
  const end = strictEnd ? "(/|$)" : "([/" + String.fromCharCode(92, 92) + "]|" + String.fromCharCode(92) + "b)";
  return rels.map((rel) => new RegExp("(^|[^A-Za-z0-9_])" + rel.split(/[/\\]+/).filter(Boolean).map(esc).join(SEP) + SEP + tail + end, "i"));
}
const WRITE_WORDS = /(^|[\s;|&(])(cp|mv|tee|rm|del|erase|unlink|truncate|dd|install|ln|touch|mkdir|rmdir|sed\s+-[a-z]*i|Remove-Item|Set-Content|Add-Content|Out-File|Copy-Item|Move-Item|New-Item|Rename-Item|ri|sc|ac)(?=[\s;|&)]|$)/i;
const FS_WRITE = /\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|rename|renameSync|unlink|unlinkSync|rm|rmSync|copyFile|copyFileSync|cp|cpSync|truncate|truncateSync|mkdir|mkdirSync|open|openSync|write_text|write_bytes)\b/;
const CD_RE = /^\s*(?:cd|pushd|chdir|Set-Location|sl)\s+(?:-[A-Za-z]+\s+)?["']?([^"'\s;&|]+)/i;
function bashWritesFolder(command, root, leaf, baseRels) {
  if (typeof command !== "string") return false;
  const res = folderRes(root, false, leaf, baseRels);
  const segs = splitSegments(command);
  const into = (seg) => {
    const m = CD_RE.exec(seg);
    if (!m) return false;
    const t = m[1].replace(/\\+/g, "/");
    return res.some((re) => re.test(t) || re.test(t + "/")) || (!leaf && /(^|\/)walkaway\/*$/i.test(t));
  };
  const moved = segs.findIndex(into);
  if (moved >= 0) {
    for (const seg of segs) {
      if (CD_RE.test(seg) || /^\s*git\s+(commit|add|status|diff|log|show|stash|branch|tag)\b/.test(seg)) continue;
      const s = seg.replace(/\d?>&\d+/g, "").replace(/\d?>\s*\/dev\/null/g, "").replace(/&>\s*\/dev\/null/g, "");
      if (/>/.test(s) || WRITE_WORDS.test(s) || (/\b(node|python3?|ruby|perl|php|deno|bun)\b/.test(s) && FS_WRITE.test(s))) return true;
    }
  }
  for (const seg of segs) {
    if (/^\s*git\s+(commit|add|status|diff|log|show|stash|branch|tag)\b/.test(seg)) continue;
    if (!res.some((re) => re.test(seg.replace(/\\\\/g, "/")) || re.test(seg))) continue;
    const s = seg.replace(/\d?>&\d+/g, "").replace(/\d?>\s*\/dev\/null/g, "").replace(/&>\s*\/dev\/null/g, "");
    if (/>/.test(s)) return true;
    if (WRITE_WORDS.test(s)) return true;
    if (/\b(node|python3?|ruby|perl|php|deno|bun)\b/.test(s) && FS_WRITE.test(s)) return true;
  }
  return false;
}
function isWalkawayPath(p, root, leaf, baseRels) {
  if (typeof p !== "string" || !p) return false;
  try {
    const n = path.normalize(p.replace(/\\/g, "/")).replace(/\\/g, "/");
    return folderRes(root, true, leaf, baseRels).some((re) => re.test(n));
  } catch { return false; }
}
function writeDecision() { return { deny: true, reason: WRITE_REASON, kind: "walkaway-write", target: "" }; }

function labelOf(step) { return `${step.kind} ${step.target}`; }

function decideCore(event, root, forceFail) {
  const sc = readShellCommand(event);
  if (!sc || !event.tool_input) return null;
  const rawCommand = sc.raw;
  if (typeof rawCommand !== "string" || !rawCommand.trim()) return null;
  const command = sc.command;
  if (bashWritesFolder(command, root)) return writeDecision();
  const sid = event.session_id;
  const st = namedState(sid, root, true);
  if (st.state === "off") return null;
  if (forceFail) throw new Error("forced failure");
  const named = st.state === "on" ? st.named : { items: [] };
  const cwd = typeof event.cwd === "string" && event.cwd ? event.cwd : root;
  const cmd = rawCommand.trim();
  if (sc.unreadable) {
    appendLog(root, sid, { step: "a PowerShell command the guard could not read", command: cmd, cwd: normPath(cwd), kind: "unreadable-text", target: "", outcome: "refused-not-named" });
    return { deny: true, reason: unreadableLine(sc.unreadable), kind: "unreadable-text", target: "" };
  }
  const same = sc.tool === "Bash" ? named.items.filter((i) => i.command === cmd) : [];
  if (same.length) {
    const here = same.find((i) => samePath(cwd, i.cwd));
    const item = here || same[0];
    const what = here ? changedWhy(item, process.env) : "it was run from another folder than the one shown";
    if (what) {
      appendLog(root, sid, { step: item.command, command: item.command, cwd: normPath(cwd), n: item.n, kind: item.kind, outcome: "refused-changed", what: oneLine(what) });
      return { deny: true, reason: CHANGED_REASON, kind: item.kind, target: item.command };
    }
    appendLog(root, sid, { step: item.command, command: item.command, cwd: item.cwd, n: item.n, kind: item.kind, outcome: "allowed" });
    return null;
  }
  const steps = matchAll(command, cwd, root);
  if (!steps.length) return null;
  const out = steps.find((s) => OUTSIDE_KINDS.includes(s.kind));
  if (out) {
    appendLog(root, sid, { step: labelOf(out), command: cmd, cwd: normPath(cwd), kind: out.kind, target: out.target, outcome: "refused-outside" });
    return { deny: true, reason: OUTSIDE_REASON, kind: out.kind, target: out.target };
  }
  const s = steps[0];
  appendLog(root, sid, { step: labelOf(s), command: cmd, cwd: normPath(cwd), kind: s.kind, target: s.target, outcome: "refused-not-named" });
  return { deny: true, reason: REFUSE_REASON, kind: s.kind, target: s.target };
}
function failureFallback(event, root) {
  try {
    let sc = null;
    try { sc = readShellCommand(event); } catch { sc = null; }
    const command = sc ? sc.raw : event && event.tool_input && event.tool_input.command;
    if (typeof command !== "string" || !(OUTWARD_WORD.test(command) || (sc && OUTWARD_WORD.test(sc.command)))) return null;
    if (!okSid(event.session_id) || !fs.existsSync(fileFor(root, event.session_id, "named.json"))) return null;
    appendLog(root, event.session_id, { step: "an outward step the guard could not read", command: command.trim(), kind: "guard-failure", target: "", outcome: "refused-not-named" });
    return { deny: true, reason: REFUSE_REASON, kind: "guard-failure", target: "" };
  } catch { return null; }
}
function guardDecision(event, root) {
  try { return decideCore(event, root, false); } catch { return failureFallback(event, root); }
}
function _guardWithFailure(event, root) {
  try { return decideCore(event, root, true); } catch { return failureFallback(event, root); }
}

const LIMITS_LINE = "  What it does not see: other agent sessions this run starts, preview deploys, a deploy started by one of the project's own scripts (npm run ...), shell functions and aliases from your profile, and other commands it does not know. Named steps are Bash-tool commands; the same step sent through the PowerShell tool is refused.";
const BRANCH_LINE = "  A branch push the screen does not name is not allowed while the mode is on; the guard refuses the forms it recognises.";
function fmtUntil(ms) { return new Date(ms).toISOString().replace("T", " ").replace(/:\d\d\.\d+Z$/, " UTC"); }
function atTime(ts) { const t = Date.parse(ts); return Number.isFinite(t) ? fmtUntil(t) : "an unknown time"; }
function permissionMinutes(root) {
  try {
    const a = JSON.parse(fs.readFileSync(path.join(root, runtimeRel(root), "authorization.json"), "utf8"));
    const left = Date.parse(a && a.expires_at) - Date.now();
    if (!a || a.schema !== "mc/auth/v1" || !Number.isFinite(left) || left <= 0) return null;
    return Math.ceil(left / 60000);
  } catch { return null; }
}
function screenText(p, opts) {
  const items = (p && Array.isArray(p.items) && p.items) || [];
  const mins = opts && Number.isFinite(opts.permissionMinutes) && opts.permissionMinutes > 0 ? opts.permissionMinutes : null;
  const lines = ["Walk-away mode: what may go out during this run"];
  if (!items.length) lines.push("    (nothing planned: no outward step is on the list)");
  for (const i of items) lines.push(`    ${i.n}. ${plainLine(i)}`, `       ${i.command}`, `       in ${i.cwd}`);
  lines.push(
    "  Each step is taken only exactly as written, alone, from the folder shown. The same command with anything added, changed or wrapped is not this step.",
    "  What each step reaches was read just now, as shown. The files and settings among it are compared again when the step runs; if any has changed or cannot be read, the step is refused. What GitHub or the package registry answered is not asked again. If its owner changes one of these in the meantime, for example makes the repository public, the step is not stopped.",
    "  A step not on this list is not allowed. The guard refuses the forms it recognises: other pushes, publishes and deploys run as Bash-tool or PowerShell-tool commands. The run notes each one, carries on, and tells you at the end.",
    "  Beyond those forms, anything else rests on the run's instructions.",
    "  A package whose name the package registry does not list yet, and a public repository with no published release yet, are held as a first publish.",
    LIMITS_LINE,
    BRANCH_LINE,
  );
  if (items.some((i) => i.kind === "push" || i.kind === "push-tag")) lines.push("  What a push starts is read from the workflow and host files in this folder, not from the commit being pushed; automation set up elsewhere is not seen.");
  lines.push(
    "  A switch-off by you or by the run ends the list in every session here, and a message that reaches the session before",
    "  your answer leaves the mode off: either way, today's rules apply. You see this screen as the run relays it.",
    "  The run still keeps its checks that are not questions: nothing personal ships, anything public gets its security read first,",
    "  tests pass before a landing, and a reviewer's hold holds its part. A step that fails a check is not taken; the closing report",
    "  says which check and why.",
    "  These checks are the run's own steps and the release command's; this mode does not run them itself.",
    `  This list ends at the first of: /session:turbo --off, a new session, or ${LIST_HOURS} hours after you answer.`,
    mins ? `  The local permissions last another ${mins} minutes.` : "  The local permissions are not switched on.",
    "  Claude Code's own safety check reads only your own settings: this mode cannot answer for it, and a step it refuses is",
    "  reported, never reworded.",
    "  A run that shows you a different list than this one, and an answer given without reading it, are not caught.",
    items.length
      ? `  Type "OK ${items.length}" to accept all ${items.length}, "OK ${items.length} without ${items.length > 1 ? 2 : 1}" to drop items, or "none". A bare "OK" records nothing.`
      : '  Type "none" to switch the mode on with nothing named. A bare "OK" records nothing.',
  );
  return lines.join("\n") + "\n";
}

function fail(msg) { const e = new Error(msg); e.plain = true; return e; }

function defaultRun(cmd, args, cwd) {
  try {
    const { spawnTool } = require("../hooks/lib/tool-path");
    if (process.platform === "win32" && cmd === "npm" && !args.every((a) => /^[A-Za-z0-9@._:/=-]+$/.test(a))) return { status: 1, stdout: "" };
    const r = spawnTool(cmd, args, { cwd, encoding: "utf8", timeout: 20000, maxBuffer: 8 << 20, shims: true });
    return { status: typeof r.status === "number" ? r.status : 1, stdout: typeof r.stdout === "string" ? r.stdout : "" };
  } catch { return { status: 1, stdout: "" }; }
}
function makeCtx(run, env, cwd) {
  const home = toNative(String(env.HOME || env.USERPROFILE || os.homedir()));
  const ctx = { run, env, cwd: normPath(cwd), home, cache: Object.create(null) };
  ctx.call = (cmd, args, dir) => {
    try {
      const r = run(cmd, args, toNative(dir));
      return r && typeof r === "object" && r.status === 0 && typeof r.stdout === "string" ? r.stdout : null;
    } catch { return null; }
  };
  return ctx;
}
const lastLine = (s) => (typeof s === "string" ? s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() || "" : "");

function fileList(paths) {
  const seen = new Set();
  const out = [];
  for (const p of paths) {
    if (!p) continue;
    const n = normPath(p);
    const k = keyOf(n);
    if (seen.has(k)) continue;
    seen.add(k);
    const s = fileSha(n);
    if (s === "unreadable") throw fail(`A file the step reaches cannot be read (${n}), so it cannot be named.`);
    out.push({ path: n, sha256: s });
  }
  return out;
}
function gitIds(dir, g) { return { dir: normPath(dir), top: normPath(g.top), gitdir: normPath(g.gitdir), common: normPath(g.common) }; }

function parseConfigList(out) {
  const parts = out.split("\0");
  const entries = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const kv = parts[i + 1];
    const nl = kv.indexOf("\n");
    entries.push({ origin: parts[i], key: nl < 0 ? kv : kv.slice(0, nl), value: nl < 0 ? null : kv.slice(nl + 1) });
  }
  return entries;
}
function keyParts(k) {
  const a = k.indexOf(".");
  const b = k.lastIndexOf(".");
  if (a < 0) return null;
  return { section: k.slice(0, a).toLowerCase(), sub: a === b ? null : k.slice(a + 1, b), name: k.slice(b + 1).toLowerCase() };
}
function lastValue(entries, key) {
  let v;
  for (const e of entries) if (e.key.toLowerCase() === key) v = e.value === null ? "true" : e.value;
  return v;
}
function systemConfigs(ctx, dir) {
  const out = [];
  const ep = lastLine(ctx.call("git", ["--exec-path"], dir));
  if (ep) {
    const e = toNative(ep);
    out.push(path.resolve(e, "..", "..", "etc", "gitconfig"), path.resolve(e, "..", "..", "..", "etc", "gitconfig"));
  }
  if (process.platform === "win32") {
    const pd = ctx.env.ProgramData || ctx.env.PROGRAMDATA;
    if (pd) out.push(path.join(pd, "Git", "config"));
  } else out.push("/etc/gitconfig");
  return out;
}
function gitSet(dir, ctx) {
  const g = findGit(dir);
  if (!g) throw fail("That folder is not inside a git repository, so the step cannot be named from it.");
  const out = ctx.call("git", ["config", "--list", "--show-origin", "-z"], dir);
  if (out === null) throw fail("The git settings of that folder cannot be read, so the step cannot be named.");
  const entries = parseConfigList(out);
  if (entries.some((e) => /^include(if)?\./i.test(e.key))) {
    throw fail("The git settings read another settings file (an include or includeIf entry), so what the step reaches cannot be told; it cannot be named.");
  }
  const paths = [];
  for (const e of entries) if (e.origin.startsWith("file:")) paths.push(path.resolve(toNative(dir), toNative(e.origin.slice(5))));
  paths.push(path.join(g.common, "config"), path.join(g.gitdir, "config.worktree"), path.join(g.common, "config.worktree"));
  paths.push(path.join(ctx.home, ".gitconfig"), path.join(ctx.home, ".config", "git", "config"));
  if (ctx.env.XDG_CONFIG_HOME) paths.push(path.join(toNative(String(ctx.env.XDG_CONFIG_HOME)), "git", "config"));
  paths.push(...systemConfigs(ctx, dir));
  const hooks = lastLine(ctx.call("git", ["rev-parse", "--git-path", "hooks"], dir));
  if (!hooks) throw fail("Where this repository keeps its hooks cannot be read, so the step cannot be named.");
  const hooksDir = path.resolve(toNative(dir), toNative(hooks));
  let names = [];
  try {
    names = fs.readdirSync(hooksDir).filter((n) => !n.endsWith(".sample") && isFile(path.join(hooksDir, n))).sort();
  } catch (e) {
    if (!(e && (e.code === "ENOENT" || e.code === "ENOTDIR"))) throw fail("This repository's hooks folder cannot be read, so the step cannot be named.");
  }
  for (const n of names) paths.push(path.join(hooksDir, n));
  const prePush = path.join(hooksDir, "pre-push");
  paths.push(prePush, path.join(hooksDir, "reference-transaction"));
  return { g, entries, paths, prePush, hooks: names.map((n) => cleanName(n)) };
}
function remoteCheck(entries, remote) {
  const count = (name) => entries.filter((e) => { const p = keyParts(e.key); return p && p.section === "remote" && p.sub === remote && p.name === name; }).length;
  if (!count("url")) throw fail(`There is no remote named ${remote} in this repository, so the step cannot be named.`);
  if (count("url") > 1) throw fail(`The remote ${remote} has more than one address, and git pushes to each of them, so the step cannot be named.`);
  if (count("mirror") || count("pushurl") || count("push")) {
    throw fail(`The remote ${remote} has a mirror, push address or push rule in the git settings, so where a push goes cannot be told from the command; it cannot be named.`);
  }
}
function gitBool(ctx, dir, key) {
  const out = ctx.call("git", ["config", "--type=bool", "--get", key], dir);
  const v = out === null ? null : lastLine(out);
  return v === "true" || v === "false" ? v : null;
}
function pushCheck(entries, ctx, dir) {
  const set = (key) => lastValue(entries, key) !== undefined;
  if (set("push.followtags") && gitBool(ctx, dir, "push.followTags") !== "false") {
    throw fail("The git settings push tags along with every push (push.followTags), so a push reaches more than its command names; it cannot be named.");
  }
  if (set("submodule.recurse") && gitBool(ctx, dir, "submodule.recurse") !== "false") {
    throw fail("The git settings push submodules along with a push (submodule.recurse), so a push reaches more than its command names; it cannot be named.");
  }
  if (set("push.recursesubmodules")) {
    const b = gitBool(ctx, dir, "push.recurseSubmodules");
    if (b !== "false" && !(b === null && String(lastValue(entries, "push.recursesubmodules")).trim() === "check")) {
      throw fail("The git settings push submodules along with a push (push.recurseSubmodules), so a push reaches more than its command names; it cannot be named.");
    }
  }
}
function sshCheck(ctx, entries) {
  if (lastValue(entries, "core.sshcommand") !== undefined) {
    throw fail("The git settings set the command git runs for ssh (core.sshCommand), so where an ssh push goes cannot be told; it cannot be named.");
  }
  for (const p of sshConfigs(ctx)) {
    const s = fileSha(p);
    if (s === "absent") continue;
    let text = null;
    try { text = s === "unreadable" ? null : fs.readFileSync(toNative(p), "utf8"); } catch { text = null; }
    if (text === null) throw fail("Your ssh settings file cannot be read, so where an ssh push goes cannot be told; it cannot be named.");
    if (/^\s*(hostname|proxycommand|proxyjump|include|match)\b/im.test(text)) {
      throw fail("Your ssh settings file (~/.ssh/config) has HostName, ProxyCommand, ProxyJump, Include or Match, so where an ssh push goes cannot be told; it cannot be named.");
    }
  }
}
function stripUser(u) { return String(u).trim().replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, "$1"); }
function pushAddress(ctx, remote, dir) {
  const u = stripUser(lastLine(ctx.call("git", ["remote", "get-url", "--push", remote], dir)));
  if (!u) throw fail(`The push address of the remote ${remote} cannot be read, so the step cannot be named.`);
  if (!ADDRESS_RE.test(u)) throw fail(`The push address of the remote ${remote} has characters a push address does not have, so the step cannot be named.`);
  return u;
}
function parseRemote(u) {
  let m = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(u);
  if (m) return { host: m[2].toLowerCase(), repo: m[3].replace(/\/+$/, "").replace(/\.git$/, ""), ssh: /ssh/i.test(m[1]) };
  m = /^(?:[^@/:]+@)?([^/:]+):(?!\/)(.+)$/.exec(u);
  if (m && m[1].length > 1) return { host: m[1].toLowerCase(), repo: m[2].replace(/\/+$/, "").replace(/\.git$/, ""), ssh: true };
  return { host: null, repo: null, ssh: false };
}
function sshConfigs(ctx) {
  const homes = [ctx.env.HOME, ctx.env.USERPROFILE, os.homedir()].filter((h) => typeof h === "string" && h);
  return homes.map((h) => path.join(toNative(h), ".ssh", "config"));
}
const normVis = (v) => { const x = String(v || "").toLowerCase(); return x === "public" || x === "private" || x === "internal" ? x : "unknown"; };
function ghView(ctx, target, dir) {
  const key = `${target || ""}|${keyOf(dir)}`;
  if (key in ctx.cache) return ctx.cache[key];
  const args = ["repo", "view"];
  if (target) args.push(target);
  args.push("--json", "nameWithOwner,visibility,defaultBranchRef,url");
  let res = null;
  const out = ctx.call("gh", args, dir);
  if (out !== null) {
    try {
      const j = JSON.parse(out);
      const db = j && j.defaultBranchRef && typeof j.defaultBranchRef.name === "string" && plainRef(j.defaultBranchRef.name) ? j.defaultBranchRef.name : null;
      const hm = j && typeof j.url === "string" ? /^https?:\/\/([A-Za-z0-9.-]{1,253})(?::\d+)?\//.exec(j.url) : null;
      res = { visibility: normVis(j && j.visibility), repo: j && typeof j.nameWithOwner === "string" && REPO_RE.test(j.nameWithOwner) ? j.nameWithOwner : null, default_branch: db, host: hm ? hm[1].toLowerCase() : null };
    } catch { res = null; }
  }
  ctx.cache[key] = res;
  return res;
}
function ghConfigFiles(ctx) {
  const dirs = [];
  if (ctx.env.XDG_CONFIG_HOME) dirs.push(path.join(toNative(String(ctx.env.XDG_CONFIG_HOME)), "gh"));
  const appdata = ctx.env.APPDATA || ctx.env.AppData;
  if (process.platform === "win32" && appdata) dirs.push(path.join(toNative(String(appdata)), "GitHub CLI"));
  dirs.push(path.join(ctx.home, ".config", "gh"));
  return dirs.flatMap((d) => [path.join(d, "config.yml"), path.join(d, "hosts.yml")]);
}
function pkgFacts(j) {
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  const s = j.scripts && typeof j.scripts === "object" && !Array.isArray(j.scripts) ? j.scripts : {};
  const scripts = {};
  for (const k of LIFECYCLE) if (Object.prototype.hasOwnProperty.call(s, k)) scripts[k] = typeof s[k] === "string" ? s[k] : stable(s[k]);
  return { name: typeof j.name === "string" ? j.name : null, private: j.private === true, publish_config: j.publishConfig === undefined ? null : stable(j.publishConfig), scripts };
}
function npmGet(ctx, key) {
  const v = lastLine(ctx.call("npm", ["config", "get", key], ctx.cwd));
  return !v || v === "undefined" || v === "null" ? null : v;
}

const LOOKUP = (n) => [`refs/${n}`, `refs/tags/${n}`, `refs/heads/${n}`, `refs/remotes/${n}`, `refs/remotes/${n}/HEAD`];
function packedRefNames(file) {
  const names = new Set();
  for (const line of fs.readFileSync(toNative(String(file)), "utf8").split(/\r?\n/)) {
    const m = /^[0-9a-f]{40,64} (refs\/\S+)$/.exec(line);
    if (m) names.add(m[1]);
  }
  return names;
}
function refReach(g, name, want) {
  const what = want === "heads" ? "branch" : "tag";
  const own = `refs/${want}/${name}`;
  const unreadable = fail("The repository's packed refs cannot be read, so what the push sends cannot be told; it cannot be named.");
  const packedPath = path.join(g.common, "packed-refs");
  const ps = fileSha(packedPath);
  if (ps === "unreadable") throw unreadable;
  let packed = new Set();
  if (ps !== "absent") { try { packed = packedRefNames(packedPath); } catch { throw unreadable; } }
  const conflict = (full) => fail(`Git could read ${name} as ${full} as well as the ${what} shown, so what the push sends cannot be told; it cannot be named.`);
  const dirs = samePath(g.gitdir, g.common) ? [g.common] : [g.common, g.gitdir];
  const files = [];
  const ownLoose = path.join(g.common, ...own.split("/"));
  const ownSha = fileSha(ownLoose);
  for (const full of LOOKUP(name)) {
    if (full === own) continue;
    if (packed.has(full)) throw conflict(full);
    for (const d of dirs) {
      const p = path.join(d, ...full.split("/"));
      if (fileSha(p) !== "absent") throw conflict(full);
      files.push(p);
    }
  }
  if (!packed.has(own) && (ownSha === "absent" || ownSha === "unreadable")) {
    throw fail(`There is no local ${what} named ${name} in this repository, so what git would push for that name cannot be told; it cannot be named.`);
  }
  files.push(packedPath);
  return { files, ref: { name: own, loose: normPath(ownLoose), packed: packed.has(own) } };
}

function reachPush(p, ctx) {
  const set = gitSet(ctx.cwd, ctx);
  remoteCheck(set.entries, p.remote);
  pushCheck(set.entries, ctx, ctx.cwd);
  const names = p.kind === "push-tag" ? [[p.tag, "tags"]] : [...new Set([p.src, p.dst].filter((x) => x !== "HEAD"))].map((n) => [n, "heads"]);
  const refs = names.map(([n, want]) => refReach(set.g, n, want));
  const address = pushAddress(ctx, p.remote, ctx.cwd);
  const rem = parseRemote(address);
  if (rem.ssh) sshCheck(ctx, set.entries);
  const files = fileList([...(rem.ssh ? set.paths.concat(sshConfigs(ctx)) : set.paths), ...refs.flatMap((r) => r.files)]);
  const gh = rem.host && rem.repo ? ghView(ctx, `${rem.host}/${rem.repo}`, ctx.cwd) : null;
  const isTag = p.kind === "push-tag";
  const ref = isTag ? p.tag : p.dst;
  const starts = setsOff(set.g.top, ref, isTag);
  const pre = files.find((f) => samePath(f.path, set.prePush));
  return {
    facts: { address, visibility: gh ? gh.visibility : "unknown", starts, pre_push: Boolean(pre && pre.sha256 !== "absent"), hooks: set.hooks },
    files,
    expect: { git: gitIds(ctx.cwd, set.g), refs: refs.map((r) => r.ref), starts: { ref, tag: isTag, list: starts } },
  };
}
function reachRelease(p, ctx) {
  const set = gitSet(ctx.cwd, ctx);
  const gh = ghView(ctx, null, ctx.cwd);
  if (!gh || !gh.repo) throw fail("GitHub cannot say which repository this folder publishes to, so the release cannot be named.");
  if (gh.visibility !== "private") {
    let count = null;
    const out = ctx.call("gh", ["release", "list", "--exclude-drafts", "--limit", "1", "--json", "tagName"], ctx.cwd);
    if (out !== null) { try { const j = JSON.parse(out); if (Array.isArray(j)) count = j.length; } catch { count = null; } }
    if (count === null) throw fail("Whether that repository has published a release yet cannot be read, so a first publish cannot be ruled out; the release cannot be named.");
    if (count === 0) throw fail(`${gh.repo} has no published release yet, so this would be a first publish, which stays outside the walk-away mode, named or not.`);
  }
  const files = fileList(set.paths.concat(ghConfigFiles(ctx)));
  const facts = { repo: gh.repo, visibility: gh.visibility, gh_host: gh.host };
  if (p.sub === "create" && !p.verifyTag) facts.default_branch = gh.default_branch;
  return { facts, files, expect: { git: gitIds(ctx.cwd, set.g) } };
}
function reachNpm(ctx) {
  const j = readJson(path.join(toNative(ctx.cwd), "package.json"));
  const pkg = pkgFacts(j);
  if (!pkg) throw fail("package.json in that folder cannot be read, so the publish cannot be named.");
  if (!pkg.name || !NPM_NAME_RE.test(pkg.name)) throw fail("package.json in that folder has no package name npm accepts, so what the publish would send cannot be told; it cannot be named.");
  const script = LIFECYCLE.find((k) => Object.prototype.hasOwnProperty.call(pkg.scripts, k));
  if (script) throw fail(`package.json has a ${script} script, which npm runs on a publish and which can change what is sent, so the publish cannot be named.`);
  const pc = j.publishConfig && typeof j.publishConfig === "object" && !Array.isArray(j.publishConfig) ? j.publishConfig : {};
  if (Object.keys(pc).some((k) => /registry$/i.test(k))) throw fail("package.json names a registry in publishConfig, so where the publish goes cannot be told from npm's settings; it cannot be named.");
  const scoped = pkg.name.startsWith("@") ? npmGet(ctx, `${pkg.name.split("/")[0]}:registry`) : null;
  const registry = scoped || npmGet(ctx, "registry");
  if (!registry || !ADDRESS_RE.test(registry)) throw fail("npm's registry setting cannot be read, so where the publish goes cannot be told; it cannot be named.");
  const user = npmGet(ctx, "userconfig");
  const global = npmGet(ctx, "globalconfig");
  if (!user || !global) throw fail("npm's settings files cannot be found, so the publish cannot be named.");
  if (!pkg.private) {
    const listed = lastLine(ctx.call("npm", ["view", pkg.name, "name", "--registry", registry], ctx.cwd)) === pkg.name;
    if (!listed) throw fail(`${pkg.name} is not listed on the package registry yet, so this would be a first publish, which stays outside the walk-away mode, named or not.`);
  }
  const chain = [];
  for (let d = path.resolve(toNative(ctx.cwd)), i = 0; i < 64; i++) {
    chain.push(path.join(d, ".npmrc"));
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  const files = fileList([path.resolve(toNative(ctx.cwd), toNative(user)), path.resolve(toNative(ctx.cwd), toNative(global)), ...chain]);
  const pk = { name: pkg.name, private: pkg.private, publish_config: pkg.publish_config, scripts: pkg.scripts };
  return { facts: { name: pkg.name, registry, private: pkg.private, publish_config: pkg.publish_config, scripts: pkg.scripts }, files, expect: { package: pk } };
}
function readLink(file) {
  if (!isFile(file)) return null;
  const j = readJson(file);
  return j && typeof j === "object" && !Array.isArray(j) ? j : null;
}
function reachDeploy(p, ctx) {
  const at = (...rel) => path.join(toNative(ctx.cwd), ...rel);
  if (p.host === "vercel") {
    const j = readLink(at(".vercel", "project.json"));
    if (!j || typeof j.projectId !== "string" || !ID_RE.test(j.projectId)) {
      throw fail("That folder is not linked to a Vercel project (no readable .vercel/project.json with a project id), so the cost of the deploy cannot be told; it cannot be named.");
    }
    const org = j.orgId === undefined || j.orgId === null ? null : String(j.orgId);
    const name = j.projectName === undefined || j.projectName === null ? null : String(j.projectName);
    if ((org !== null && !ID_RE.test(org)) || (name !== null && !ID_RE.test(name))) throw fail("The Vercel link file names a project or team in a form a host does not use, so the deploy cannot be named.");
    const files = fileList([at(".vercel", "project.json"), at(".vercel", "repo.json"), at("vercel.json")]);
    return { facts: { host: "vercel", project_id: j.projectId, org_id: org, project_name: name }, files, expect: {} };
  }
  const j = readLink(at(".netlify", "state.json"));
  if (!j || typeof j.siteId !== "string" || !ID_RE.test(j.siteId)) {
    throw fail("That folder is not linked to a Netlify site (no readable .netlify/state.json with a site id), so the cost of the deploy cannot be told; it cannot be named.");
  }
  const files = fileList([at(".netlify", "state.json"), at("netlify.toml")]);
  return { facts: { host: "netlify", site_id: j.siteId }, files, expect: {} };
}
function shippedHash(manifest, rel) {
  try {
    const j = JSON.parse(fs.readFileSync(toNative(String(manifest)), "utf8"));
    const all = j && j.assets && typeof j.assets === "object" ? Object.values(j.assets).filter(Array.isArray).flat() : [];
    const hits = [...new Set(all.filter((a) => a && a.dest === rel).map((a) => a.sha256))];
    return hits.length === 1 && typeof hits[0] === "string" && /^[0-9a-f]{64}$/.test(hits[0]) ? hits[0] : null;
  } catch { return null; }
}
function textSha(p) {
  try {
    const t = fs.readFileSync(toNative(String(p)), "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    return crypto.createHash("sha256").update(Buffer.from(t, "utf8")).digest("hex");
  } catch { return null; }
}
function reachMcRelease(p, ctx) {
  const canon = path.resolve(toNative(ctx.cwd), toNative(p.canonical));
  if (!isDir(canon)) throw fail("The clone named by --canonical does not exist, so the release cannot be named.");
  const script = path.join(toNative(ctx.cwd), "scripts", "mc", "release-canonical.js");
  if (!isFile(script)) throw fail("The release command's script is not in that folder, so the release cannot be named.");
  const want = shippedHash(path.join(toNative(ctx.cwd), ".claude", "framework-manifest.json"), "scripts/mc/release-canonical.js");
  if (!want) throw fail("This folder's framework manifest has no readable record of the release command's script, so the release cannot be named.");
  if (textSha(script) !== want) throw fail("The release command's script in that folder does not match the hash this folder's framework manifest records for it, so the release cannot be named.");
  const set = gitSet(canon, ctx);
  remoteCheck(set.entries, "origin");
  pushCheck(set.entries, ctx, canon);
  if (isTagName(set.g, "main")) throw fail("The clone has a local tag named main as well as the branch, so what its push sends cannot be told; the release cannot be named.");
  const address = pushAddress(ctx, "origin", canon);
  const rem = parseRemote(address);
  if (rem.ssh) sshCheck(ctx, set.entries);
  const paths = set.paths.concat(script, rem.ssh ? sshConfigs(ctx) : []);
  const files = fileList(paths);
  const gh = rem.host && rem.repo ? ghView(ctx, `${rem.host}/${rem.repo}`, canon) : null;
  return { facts: { canonical: normPath(canon), address, visibility: gh ? gh.visibility : "unknown", hooks: set.hooks }, files, expect: { git: gitIds(canon, set.g), no_tags: ["main"] } };
}

const NOT_NAMEABLE = "That command is not one the walk-away mode can name: a step is named only in one of its exact forms (git push <remote> <branch>, " +
  "git push <remote> <branch>:<branch>, git push <remote> tag <tag>, gh release create <tag>, gh release edit <tag> --draft=false, npm publish, " +
  "vercel deploy --prod, vercel --prod, netlify deploy --prod, or the release command), written with single spaces and no quotes, variables or other symbols.";
function whyNot(command, ctx) {
  let steps = [];
  try { steps = matchAll(command, ctx.cwd, ctx.cwd); } catch { steps = []; }
  if (steps.some((s) => OUTSIDE_KINDS.includes(s.kind))) return "That step stays outside the walk-away mode, named or not, so it cannot be put on the list.";
  return NOT_NAMEABLE;
}
function readItem(raw, ctx) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw fail('Each item is an object with the exact command, like {"command": "git push origin main"}.');
  const extra = Object.keys(raw).filter((k) => k !== "command" && k !== "version");
  if (extra.length) {
    const k = /^[A-Za-z0-9_-]{1,40}$/.test(extra[0]) ? `"${extra[0]}"` : "a field other than command and version";
    throw fail(`That item carries text of its own (${k}); each step's description is written from what is read, so an item gives only its command and, for npm publish, the version.`);
  }
  if (typeof raw.command !== "string" || !raw.command) throw fail("Each item needs its exact command.");
  const p = parseNameable(raw.command);
  if (!p) throw fail(whyNot(raw.command, ctx));
  if (p.kind !== "npm" && raw.version !== undefined) throw fail("Only an npm publish item carries a version; the other steps name theirs in the command.");
  if (p.kind === "npm" && (typeof raw.version !== "string" || !VERSION_RE.test(raw.version))) throw fail("An npm publish item needs the exact version it publishes, like 2.4.0.");
  const env = envFor(p);
  const hits = envHits(ctx.env, env);
  if (hits.length) {
    const name = /^[A-Za-z0-9_]{1,80}$/.test(hits[0]) ? hits[0] : "a setting";
    throw fail(`${name} is set in this environment, and it can change where that step goes, so the step cannot be named while it is set.`);
  }
  let r;
  if (p.kind === "push" || p.kind === "push-tag") r = reachPush(p, ctx);
  else if (p.kind === "release") r = reachRelease(p, ctx);
  else if (p.kind === "npm") r = reachNpm(ctx);
  else if (p.kind === "deploy") r = reachDeploy(p, ctx);
  else r = reachMcRelease(p, ctx);
  return { command: raw.command, kind: p.kind, version: p.kind === "npm" ? raw.version : undefined, env, ...r };
}
function propose(rawItems, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const { sid, root } = o;
  if (!okSid(sid)) throw fail("No session id is available, so no proposal was made.");
  if (typeof root === "string" && namedState(sid, root, true).state !== "off") {
    throw fail("A walk-away list is already on for this session, so no new proposal was made; switch the mode off first (/session:turbo --off), then propose again.");
  }
  if (!Array.isArray(rawItems)) throw fail("The items must be a list.");
  const env = o.env && typeof o.env === "object" ? o.env : process.env;
  const run = typeof o.run === "function" ? o.run : defaultRun;
  const cwdIn = o.cwd || root;
  if (typeof cwdIn !== "string" || !cwdIn || !isDir(cwdIn)) throw fail("The folder the steps would run from does not exist, so no step can be named from it.");
  const ctx = makeCtx(run, env, cwdIn);
  const realCwd = realDir(ctx.cwd);
  if (!realCwd) throw fail("The folder the steps would run from cannot be read, so no step can be named from it.");
  const seen = new Set();
  const items = rawItems.map((raw, idx) => {
    const r = readItem(raw, ctx);
    if (seen.has(r.command)) throw fail("The same command is on the list twice; name each step once.");
    seen.add(r.command);
    const item = { n: idx + 1, command: r.command, kind: r.kind, cwd: ctx.cwd };
    if (r.version !== undefined) item.version = r.version;
    item.facts = r.facts;
    item.reach = { files: r.files, env: r.env, expect: { real_cwd: realCwd, ...r.expect } };
    item.shows = plainLine(item);
    return item;
  });
  const ttl = Number.isFinite(o.ttlMin) && o.ttlMin > 0 ? Math.floor(o.ttlMin) : DEFAULT_TTL_MIN;
  const proposal = {
    schema: PROPOSAL_SCHEMA,
    session_id: sid,
    created_at: new Date().toISOString(),
    items,
    ttl_min: ttl,
    sha256: sha(items),
  };
  fs.mkdirSync(dirFor(root), { recursive: true });
  try {
    fs.writeFileSync(fileFor(root, sid, "proposal.json"), JSON.stringify(proposal, null, 2) + "\n", { flag: "wx" });
  } catch (e) {
    if (e && e.code === "EEXIST") throw fail("A proposal is already waiting for the person's answer; the next line they type answers it.");
    throw fail("The proposal could not be written.");
  }
  return { proposal, screen: screenText(proposal, { permissionMinutes: permissionMinutes(root) }) };
}

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\ufeff]/g;
function shownCommand(c) {
  const t = String(c).replace(CONTROL_RE, (ch) => (ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`));
  return t.length > 4000 ? `${t.slice(0, 4000)}... (${t.length - 4000} more characters)` : t;
}
function readLog(root, sid) {
  try {
    return fs.readFileSync(fileFor(root, sid, "outward.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}
function statusText(sid, root) {
  const st = namedState(sid, root, true);
  if (st.state === "on") {
    const n = st.named;
    const lines = [`Walk-away mode: on until ${fmtUntil(Date.parse(n.expires_at))} (or --off, or a new session).`];
    if (!n.items.length) lines.push("  Nothing is named: every recognised outward step is refused.");
    for (const i of n.items) lines.push(`  ${i.n}. ${plainLine(i)}`, `     ${i.command}`, `     in ${i.cwd}`);
    return lines.join("\n") + "\n";
  }
  if (st.state === "broken") return "Walk-away mode: on, but its list is not in the form this mode writes, so every recognised outward step is refused.\n";
  const why = st.unreadable_at ? ` The walk-away list could not be read at ${atTime(st.unreadable_at)}; from then on today's rules apply.` : "";
  const p = readJson(fileFor(root, sid, "proposal.json"));
  if (p && p.session_id === sid) return `Walk-away mode: off.${why} A proposal is waiting for the person's answer (OK <N>, OK <N> without <i>, or none).\n`;
  return `Walk-away mode: off.${why}\n`;
}
function reportText(sid, root) {
  const st = namedState(sid, root, true);
  const rows = readLog(root, sid);
  const lines = ["Walk-away mode: closing report"];
  for (const r of rows) {
    if (r.outcome === "switched-off") lines.push(`The off command ran at ${atTime(r.ts)}.`);
    if (r.outcome === UNREADABLE) lines.push(`The walk-away list could not be read at ${atTime(r.ts)}; from then on today's rules applied.`);
  }
  if (st.unreadable_at && !rows.some((r) => r.outcome === UNREADABLE)) {
    lines.push(`The walk-away list could not be read at ${atTime(st.unreadable_at)}; from then on today's rules applied.`);
  }
  const named = st.state === "on" ? st.named.items : [];
  const label = (r) => (Number.isInteger(r.n) ? `${r.n}. ${r.command || r.step}` : `${r.command || r.step}`);
  const went = rows.filter((r) => r.outcome === "allowed");
  const held = rows.filter((r) => r.outcome === "held-by-check");
  const changed = rows.filter((r) => r.outcome === "refused-changed");
  const refused = rows.filter((r) => r.outcome === "refused-not-named" || r.outcome === "refused-outside" || r.outcome === "refused-unresolved");
  const section = (title, list, fmt) => { lines.push(title); if (!list.length) lines.push("  none"); for (const r of list) lines.push(`  - ${fmt(r)}`); };
  section("Named and went ahead (the guard let these through; whether each finished is in the run's own output):", went, (r) => `${label(r)}${r.cwd ? ` (in ${r.cwd})` : ""}`);
  section("Named and held by a check:", held, (r) => `${label(r)}: held by ${r.check}, because ${r.why}`);
  section("Named, but refused because what it reaches had changed or could not be read:", changed, (r) => `${label(r)}: ${r.what}`);
  section("Not named, not taken:", refused,
    (r) => `${typeof r.command === "string" && r.command ? shownCommand(r.command) : r.step}${r.cwd ? ` (in ${r.cwd})` : ""}${r.outcome === "refused-outside" ? " (outside the mode, named or not)" : ""}`);
  const seen = (i) => rows.some((r) => r.n === i.n && (r.outcome === "allowed" || r.outcome === "held-by-check" || r.outcome === "refused-changed"));
  const untouched = named.filter((i) => !seen(i));
  if (untouched.length) {
    lines.push("Named, no attempt seen:");
    for (const i of untouched) lines.push(`  - ${i.n}. ${i.command}`);
  }
  return lines.join("\n") + "\n";
}
function note(sid, root, n, check, why) {
  const st = namedState(sid, root, true);
  if (st.state !== "on") throw fail("The walk-away mode is not on, so there is no named step to note.");
  const item = st.named.items.find((i) => i.n === n);
  if (!item) throw fail(`There is no item ${n} on the named list.`);
  if (!check || !why) throw fail("A held step needs the check's name and the reason.");
  appendLog(root, sid, { step: item.command, command: item.command, n: item.n, kind: item.kind, outcome: "held-by-check", check: oneLine(check, 120), why: oneLine(why) });
}

function argOf(argv, flag) { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; }

function cliMain(argv) {
  const cmd = argv[0];
  const root = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  const sid = process.env.CLAUDE_CODE_SESSION_ID;
  if (!["propose", "status", "report", "note"].includes(cmd)) throw fail("Usage: walkaway.js propose --items <json> [--ttl <min>] | status | report | note --held <n> --check <name> --why <text>");
  if (!okSid(sid)) throw fail("No session id is available in the environment, so the walk-away mode cannot be used from here.");
  if (cmd === "status") { process.stdout.write(statusText(sid, root)); return; }
  if (cmd === "report") { process.stdout.write(reportText(sid, root)); return; }
  if (cmd === "note") {
    const n = parseInt(argOf(argv, "--held"), 10);
    note(sid, root, n, argOf(argv, "--check"), argOf(argv, "--why"));
    process.stdout.write("Noted.\n");
    return;
  }
  let items;
  try { items = JSON.parse(argOf(argv, "--items") || ""); } catch { throw fail("The --items value is not valid JSON."); }
  const ttlRaw = argOf(argv, "--ttl");
  const ttl = ttlRaw === undefined ? undefined : parseInt(ttlRaw, 10);
  if (ttlRaw !== undefined && !(ttl > 0)) throw fail("The --ttl value is a number of minutes.");
  const out = propose(items, { sid, cwd: process.cwd(), root, ttlMin: ttl });
  process.stdout.write(out.screen);
}

if (require.main === module) {
  try { cliMain(process.argv.slice(2)); } catch (e) {
    process.stderr.write(`${e && e.plain ? e.message : "The walk-away command failed."}\n`);
    process.exit(2);
  }
}

const CEILING = "the list is a project file; a shell write the guard does not recognise is not stopped.";

module.exports = {
  CEILING,
  onPrompt, hookMessage, namedFor, matchStep, guardDecision, screenText, parseAnswer, parseNameable, plainLine,
  propose, clearAll, isWalkawayPath, bashWritesFolder, dirFor,
  _guardWithFailure,
};
