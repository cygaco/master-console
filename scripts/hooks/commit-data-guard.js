#!/usr/bin/env node
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnTool } = require("./lib/tool-path");
const { readShellCommand, psView } = require("./lib/shell-command");
const { isNetworkPath } = require("./lib/network-path");

const NAMED = 5;
const NO_VALUE_NEEDED = new Set(["!", "then", "do", "else", "env", "command", "exec", "time", "nohup", "sudo"]);
const SHELLS = /(^|[\\/])(bash|sh|zsh|dash)(\.exe)?$/i;
const GIT = /(^|[\\/])git(\.exe)?$/i;
const GIT_KEPT = new Set(["--no-pager", "-p", "--paginate", "-P", "--no-optional-locks"]);
const COMMIT_VALUED = new Set(["message", "file", "author", "date", "cleanup", "trailer", "template", "reuse-message", "reedit-message", "fixup", "squash"]);
const SAY_PERSON = "If it should be committed, the person can do it themselves, outside this session.";

function emit(data) {
  try {
    require("./lib/logger").log("audit", { kind: "commit-data-guard-crash", ...data }, { actor: "system", source: "commit-data-guard" });
  } catch { }
}

const clean = (s) => String(s).replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, "?").slice(0, 160);

const VARIABLE = /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g;
const BLOCK_OPEN = new Set(["if", "for", "while", "until", "case", "select", "{"]);
const BLOCK_CLOSE = new Set(["fi", "done", "esac", "}"]);
const KEYWORDS = new Set(["if", "while", "until", "then", "do", "else", "elif", "{", "!"]);
const CHANGES_NAMES = new Set(["read", "unset", "declare", "local", "readonly", "typeset", "for", "select", "mapfile", "readarray", "getopts", "printf"]);

function written(command, text) {
  const literal = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![^\\s;&|(])${literal}(?![^\\s;&|)<>])`).test(command.replace(/["']/g, ""));
}

function assigned(word, command, dir, vars) {
  const eq = word.value.indexOf("=");
  const value = word.value.slice(eq + 1);
  if (!value || /[*?[`]/.test(value) || !written(command, word.value)) return null;
  if (value.startsWith("~") && !command.includes(word.value.slice(0, eq + 2))) return null;
  if (!word.dynamic) return value.includes("$") ? null : value.replace(/^~(?=$|\/)/, os.homedir());
  if (value.replace(VARIABLE, "").includes("$")) return null;
  let known = true;
  const out = value.replace(VARIABLE, (_, braced, bare) => {
    const name = braced || bare;
    const builtIn = { HOME: os.homedir(), PWD: dir, CLAUDE_PROJECT_DIR: projectDir() };
    const v = vars.has(name) ? vars.get(name) : Object.prototype.hasOwnProperty.call(builtIn, name) ? builtIn[name] : null;
    if (v === null) known = false;
    return v;
  });
  return known ? out : null;
}

function remember(words, command, dir, vars, sure, pending) {
  let k = 0;
  while (k < words.length && KEYWORDS.has(words[k].value)) k++;
  let rest = words.slice(k);
  const assignment = (w) => /^[A-Za-z_]\w*\+?=/.test(w.value);
  const forget = (w) => vars.set(w.value.match(/^[A-Za-z_]\w*/)[0], null);
  if (!rest.length) return;
  const head = rest[0].value;
  if (head === "source" || head === ".") {
    for (const name of vars.keys()) vars.set(name, null);
  } else if (CHANGES_NAMES.has(head)) {
    rest.slice(1).filter((w) => /^[A-Za-z_]\w*(\+?=|$)/.test(w.value)).forEach(forget);
  } else {
    if (head === "export") rest = rest.slice(1).filter(assignment);
    else if (!rest.every(assignment)) return;
    for (const w of rest) {
      const name = w.value.match(/^[A-Za-z_]\w*/)[0];
      vars.set(name, sure && !/^\w+\+=/.test(w.value) ? assigned(w, command, dir, vars) : null);
      if (pending) pending.add(name);
    }
  }
}

function folder(base, word, vars, command) {
  if (!word || base === null) return null;
  let text = word.value;
  const lead = word.dynamic && text.match(/^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))(?=$|\/)/);
  if (lead && vars.has(lead[1] || lead[2])) {
    const known = vars.get(lead[1] || lead[2]);
    if (known === null || !written(command, text)) return null;
    text = known + text.slice(lead[0].length);
  }
  let v = text
    .replace(/^~(?=$|\/)/, os.homedir())
    .replace(/^\$\{?HOME\}?(?=$|\/)/, os.homedir())
    .replace(/^\$\{?PWD\}?(?=$|\/)/, base)
    .replace(/^\$\{?CLAUDE_PROJECT_DIR\}?(?=$|\/)/, projectDir());
  if (v.includes("$") || v === "-" || (word.dynamic && v === word.value)) return null;
  if (process.platform === "win32") {
    v = v.replace(/^\/tmp(?=$|\/)/, os.tmpdir()).replace(/^\/([a-zA-Z])(?=$|\/)/, "$1:");
    if (/^[a-zA-Z]:$/.test(v)) v += "/";
  }
  return isNetworkPath(v) ? v : path.resolve(base, v);
}

function statements(command, cwd, depth, out, vars, outer = { pending: new Set(), conditional: false }) {
  const { tokenize } = require("./change-trailer-guard");
  let dir = cwd;
  const stack = [];
  let words = [];
  let skipNext = false;
  let before = ";";
  let blocks = 0;
  let pending = outer.pending;
  const flush = (after) => {
    const conditional = outer.conditional || before === "&&";
    const seg = words;
    words = [];
    if (vars && seg.length) {
      for (const w of seg) {
        if (BLOCK_OPEN.has(w.value)) blocks++;
        else if (BLOCK_CLOSE.has(w.value)) blocks--;
        else if (!KEYWORDS.has(w.value)) break;
      }
      const sure = blocks <= 0 && before !== "||" && before !== "|" && after !== "|" && after !== "&";
      remember(seg, command, dir, vars, sure, conditional ? pending : null);
    }
    let k = 0;
    const env = [];
    while (k < seg.length) {
      const v = seg[k].value;
      if (/^[A-Za-z_]\w*=/.test(v)) env.push(v.split("=")[0]);
      else if (v === "timeout" && /^\d/.test((seg[k + 1] || {}).value || "")) k++;
      else if (!NO_VALUE_NEEDED.has(v)) break;
      k++;
    }
    const rest = seg.slice(k);
    if (!rest.length) return;
    const head = rest[0].value;
    if (head === "cd" || head === "pushd") {
      const target = rest.slice(1).find((w) => w.value === "-" || !w.value.startsWith("-"));
      dir = target ? folder(dir === null ? cwd : dir, target, vars || new Map(), command) : os.homedir();
      return;
    }
    const inline = SHELLS.test(head) ? rest.findIndex((w) => /^-[a-z]*c$/.test(w.value)) : head === "eval" ? 0 : -1;
    if (inline >= 0 && rest[inline + 1] && depth < 3) {
      const text = head === "eval" ? rest.slice(1).map((w) => w.value).join(" ") : rest[inline + 1].value;
      statements(text, dir, depth + 1, out, vars && (head === "eval" ? vars : new Map()), head === "eval" ? { pending, conditional } : undefined);
      return;
    }
    out.push({ words: rest, dir, env, vars: new Map(vars), whole: command });
  };
  const tokens = tokenize(command);
  for (const [n, t] of tokens.entries()) {
    if (t.type === "heredoc") continue;
    if (t.type === "op") {
      const empty = !words.length;
      flush(t.value);
      const goesOn = empty && t.value === ";" && (before === "&&" || before === "||" || before === "|");
      const redirects = t.value === "&" && (skipNext || /^>/.test((tokens[n + 1] || {}).value || ""));
      if (!goesOn && (t.value === ";" || t.value === "||" || (t.value === "&" && !redirects))) {
        for (const name of pending) vars.set(name, null);
        pending.clear();
      }
      if (!goesOn) before = t.value;
      if (t.value === "(") {
        stack.push({ dir, vars: vars && new Map(vars), pending });
        pending = new Set();
      } else if (t.value === ")" && stack.length) ({ dir, vars, pending } = stack.pop());
      continue;
    }
    if (skipNext) { skipNext = false; continue; }
    const redirect = t.value.match(/^\d*(>>?|<)(.*)$/);
    if (redirect && !t.dynamic) { skipNext = redirect[2] === ""; continue; }
    words.push(t);
  }
  flush();
  return out;
}

function gitCall(st) {
  const { words } = st;
  if (!GIT.test(words[0].value)) return null;
  let dir = st.dir;
  let odd = st.env.some((n) => /^GIT_/.test(n)) ? "a GIT_ variable changes how git runs" : null;
  let k = 1;
  for (; k < words.length; k++) {
    const v = words[k].value;
    if (v === "-C") { dir = folder(dir, words[k + 1], st.vars, st.whole); k++; }
    else if (/^--(git-dir|work-tree)(=|$)/.test(v)) { odd = "--git-dir or --work-tree"; if (!v.includes("=")) k++; }
    else if (GIT_KEPT.has(v)) continue;
    else if (!v.startsWith("-")) break;
    else { odd = odd || "a git option before the command changes how git runs"; if (!v.includes("=") && /^(-c|--namespace|--exec-path|--super-prefix|--config-env)$/.test(v)) k++; }
  }
  return k < words.length ? { sub: words[k].value, args: words.slice(k + 1), dir, odd } : null;
}

function commitArgs(args) {
  const out = { all: false, include: false, dryRun: false, paths: [], why: null };
  const addPath = (w) => {
    if (w.dynamic || w.value.includes("$")) out.why = "a path or option comes from a variable or substitution";
    else out.paths.push(w.value);
  };
  for (let i = 0; i < args.length; i++) {
    const v = args[i].value;
    if (v === "--") { args.slice(i + 1).forEach(addPath); break; }
    if (v.startsWith("--")) {
      const name = v.slice(2).split("=")[0];
      if (name === "all") out.all = true;
      else if (name === "include") out.include = true;
      else if (name === "dry-run") out.dryRun = true;
      else if (name === "patch" || name === "interactive") out.why = "an interactive choice of changes";
      else if (name === "pathspec-from-file") out.why = "paths read from a file";
      else if (COMMIT_VALUED.has(name) && !v.includes("=")) i++;
    } else if (v.startsWith("-") && v.length > 1) {
      for (let c = 1; c < v.length; c++) {
        const ch = v[c];
        if (ch === "a") out.all = true;
        else if (ch === "i") out.include = true;
        else if (ch === "p") out.why = "an interactive choice of changes";
        else if ("mFCct".includes(ch)) { if (c === v.length - 1) i++; break; }
        else if (ch === "u" || ch === "S") break;
      }
    } else addPath(args[i]);
  }
  return out;
}

function unreadableStep(call) {
  const has = (re) => call.args.some((w) => re.test(w.value));
  if (["mv", "apply", "update-index", "read-tree"].includes(call.sub)) return true;
  if (call.sub === "stash") return !has(/^(list|show)$/);
  if (call.sub === "checkout") return has(/^--$/);
  if (call.sub === "restore") return has(/^(--source|-s)/);
  if (call.sub === "reset") return has(/^--soft$/);
  return false;
}

function git(dir, args) {
  const r = spawnTool("git", ["-C", dir, "-c", "core.fsmonitor=false", "-c", "core.quotepath=false", ...args], { encoding: "utf8", windowsHide: true, timeout: 8000, maxBuffer: 16 * 1024 * 1024 });
  if (r.error) throw r.error;
  return { ok: r.status === 0, out: String(r.stdout || "") };
}

const realKey = (p) => {
  let q = path.resolve(p);
  try { q = fs.realpathSync.native(q); } catch { }
  return process.platform === "win32" ? q.toLowerCase() : q;
};
const projectDir = () => process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, "..", "..");

function topOf(dir) {
  let d = dir;
  while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  const r = git(d, ["rev-parse", "--show-toplevel"]);
  return r.ok && r.out.trim() ? r.out.trim() : null;
}

const DIFF = ["diff", "--name-only", "-z", "--no-renames", "--no-relative", "--no-ext-diff", "--diff-filter=ACMR"];

function contents(dir, commit, adds) {
  const files = new Set();
  const added = new Set();
  const take = (args) => {
    const r = git(dir, args);
    if (r.ok) for (const f of r.out.split("\0")) if (f) files.add(f);
    return r.ok;
  };
  const unread = { why: "git could not list the changes" };
  for (const add of adds) {
    if (add.args.some((w) => w.dynamic || /^(-p|-i|-e|--patch|--interactive|--edit|--pathspec-from-file)/.test(w.value))) return { why: "a git add step in this command cannot be read ahead" };
    const r = git(add.dir, ["add", "--dry-run", ...add.args.map((w) => w.value)]);
    if (!r.ok) return { why: "a git add step in this command names something git cannot list yet" };
    for (const line of r.out.split(/\r?\n/)) {
      const m = line.match(/^add '(.*)'$/);
      if (m) added.add(m[1]);
    }
  }
  const spec = commit.paths.length ? ["--", ...commit.paths] : [];
  if (commit.paths.length) {
    for (const p of commit.paths) {
      const known = git(dir, ["ls-files", "--error-unmatch", "--", p]).ok || git(dir, ["diff", "--cached", "--name-only", "--", p]).out.trim() !== "";
      if (!known && !adds.length) return { why: `git does not know the path ${clean(p)}` };
    }
    if (!take([...DIFF, "--cached", ...spec]) || !take([...DIFF, ...spec])) return unread;
    if (commit.include && !take([...DIFF, "--cached"])) return unread;
  } else {
    if (!take([...DIFF, "--cached"])) return unread;
    if (commit.all && !take(DIFF)) return unread;
  }
  for (const f of added) files.add(f);
  return { files: [...files] };
}

function sensitive(files, top) {
  const { storagePaths } = require("./lib/storage-paths");
  const fold = (s) => (process.platform === "win32" || process.platform === "darwin" ? s.toLowerCase() : s);
  const project = projectDir();
  const inside = path.relative(realKey(top), realKey(project)).split(path.sep).join("/");
  let stores = null;
  return files.filter((f) => {
    const base = f.slice(f.lastIndexOf("/") + 1).toLowerCase();
    if ((base === ".env" || base.startsWith(".env.")) && !/\.(example|sample|template)$/.test(base)) return true;
    if (/\.(db|db-journal|db-wal|db-shm)$/.test(base) || base.includes(".sqlite")) return true;
    stores = stores || storagePaths(project).map((s) => fold(inside ? `${inside}/${s}` : s));
    const file = fold(f);
    return stores.some((s) => file === s || file.startsWith(`${s}/`));
  });
}

const cannotTell = (why) =>
  `Commit stopped: what this commit would hold cannot be told (${why}). Run the other steps on their own, stage with git add, then run git commit -m "message" alone, from the project folder or with git -C <folder>. ${SAY_PERSON}`;

function judge(command, cwd, bash = true) {
  let home;
  const isOwn = (dir) => {
    const top = topOf(dir);
    if (!top) return null;
    if (home === undefined) home = topOf(projectDir());
    return home && realKey(top) === realKey(home) ? top : null;
  };
  const adds = [];
  let unreadable = false;
  for (const st of statements(command, cwd, 0, [], bash ? new Map() : null)) {
    const call = gitCall(st);
    if (!call) continue;
    if (call.sub !== "commit") {
      if (call.sub === "add" || call.sub === "stage") adds.push(call);
      else if (unreadableStep(call)) unreadable = true;
      continue;
    }
    const commit = commitArgs(call.args);
    if (commit.dryRun) continue;
    if (call.odd) return cannotTell(call.odd);
    if (call.dir === null) return cannotTell("the folder it runs in is not written out");
    if (isNetworkPath(call.dir)) continue;
    const top = isOwn(call.dir);
    if (!top) continue;
    if (commit.why) return cannotTell(commit.why);
    if (unreadable) return cannotTell("an earlier git step in this command changes what is staged");
    const mine = adds.filter((a) => a.dir === null || (!isNetworkPath(a.dir) && isOwn(a.dir)));
    if (mine.some((a) => a.dir === null)) return cannotTell("the folder of a git add step is not written out");
    const held = contents(call.dir, commit, mine);
    if (held.why) return cannotTell(held.why);
    const bad = sensitive(held.files, top);
    if (bad.length) {
      const more = bad.length > NAMED ? ` and ${bad.length - NAMED} more` : "";
      return `Commit stopped: it would commit an env file or local data: ${bad.slice(0, NAMED).map(clean).join(", ")}${more}. Unstage it and leave it out. ${SAY_PERSON}`;
    }
  }
  return null;
}

function decide(payload) {
  const sc = readShellCommand(payload);
  if (!sc) return null;
  const command = sc.tool === "PowerShell" ? psView(sc.raw).view : sc.command;
  if (typeof command !== "string" || !/commit/.test(command.replace(/["'\\`]/g, ""))) return null;
  const cwd = path.resolve(payload.cwd && payload.cwd !== "." ? payload.cwd : process.cwd());
  return judge(command, cwd, sc.tool === "Bash");
}

function main() {
  try {
    const raw = fs.readFileSync(0, "utf8");
    if (!/c[\\"'`]*o[\\"'`]*m[\\"'`]*m[\\"'`]*i[\\"'`]*t/.test(raw)) return;
    const reason = decide(JSON.parse(raw));
    if (reason) process.stdout.write(JSON.stringify({ decision: "block", reason: reason.replace(/[\r\n]+/g, " ") }) + "\n");
  } catch (e) {
    emit({ error: String((e && e.message) || e).slice(0, 200) });
  }
}

if (require.main === module) main();

module.exports = { decide, judge };
