#!/usr/bin/env node

"use strict";
const mcEnv = require("./lib/mc-env");

const path = require("path");
const { isNetworkPath } = require("./lib/network-path");
const { readShellCommand } = require("./lib/shell-command");

const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR || process.cwd();

if (mcEnv.readEnv("DISPATCH_ROUTE_GUARD") === "off") process.exit(0);

function block(reason) {
  try {
    const { logEvent } = require("./lib/logger");
    logEvent("block", "system", "dispatch-route-guard", "", reason);
  } catch {
  }
  process.stdout.write(JSON.stringify({ decision: "block", reason }));
  process.exit(0);
}

function probeBypass(cmd) {
  if (mcEnv.readEnv("PROVIDER_PROBE") === "1") {
    try {
      const { logEvent } = require("./lib/logger");
      logEvent(
        "bypass",
        "system",
        "dispatch-route-guard-probe",
        "",
        cmd.slice(0, 200),
      );
    } catch {
    }
    return true;
  }
  return false;
}

const SAFE_PROVIDER_TAILS =
  /^\s*(?:--version|--help|-h|-v|models?\b|auth\b|whoami\b|config\b|login\b|logout\b|completion\b)\b/;

function hasCanonicalDispatchPrefix(cmd) {
  return /^\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*node\s+["'`]?\S*dispatch-(?:agent|claude)\.js\b/.test(
    cmd,
  );
}

function isClaudeAgentInvocation(slice) {
  return /\bclaude\s+-p\b[\s\S]*\B--agent\b/.test(slice);
}

let registryRoles = null;
try {
  registryRoles = require("../dispatch/registry-roles");
} catch {
}
let normalizeRole = (r) => r;
try {
  ({ normalizeRole } = require("./lib/role-aliases"));
} catch {
}
const BUILD_CHAIN_ROLES_LITERAL = [
  "builder",
  "backend-builder",
  "frontend-builder",
  "fixer",
  "skeleton-builder",
  "stub-scaffold",
  "security-builder",
  "frontend-fixer",
  "backend-fixer",
  "security-fixer",
];
const BUILD_CHAIN_ROLES = new Set(
  registryRoles
    ? registryRoles.deriveOrFallback(
        () => [...registryRoles.buildChainRoles(), "builder", "fixer"],
        BUILD_CHAIN_ROLES_LITERAL,
        "dispatch-route-guard.BUILD_CHAIN_ROLES",
      )
    : BUILD_CHAIN_ROLES_LITERAL,
);

const REVIEW_ROLES_LITERAL = [
  "backend-reviewer",
  "frontend-reviewer",
  "qa-reviewer",
  "security-reviewer",
];
const REVIEW_ROLES = new Set(
  registryRoles
    ? registryRoles.deriveOrFallback(
        () => {
          const roles = registryRoles.loadRoles();
          return Object.keys(roles).filter(
            (k) => roles[k] && roles[k].kind === "reviewer" && !roles[k].claude_pinned,
          );
        },
        REVIEW_ROLES_LITERAL,
        "dispatch-route-guard.REVIEW_ROLES",
      )
    : REVIEW_ROLES_LITERAL,
);

function shellWords(s) {
  const words = [];
  let cur = "";
  let inWord = false;
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      inWord = true;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      inWord = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (inWord) {
        words.push(cur);
        cur = "";
        inWord = false;
      }
      continue;
    }
    cur += ch;
    inWord = true;
  }
  if (inWord) words.push(cur);
  return words;
}

function roleFromAgentFlag(cmd) {
  const words = shellWords(cmd);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === "--agent" && i + 1 < words.length) return words[i + 1].toLowerCase();
    const m = w.match(/^--agent=(.+)$/);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

function rawClaudeAgentRoles(cmd) {
  const deescape = (w) => String(w).replace(/\\/g, "");
  const isClaudeCmd = (w) => {
    const b = deescape(w).toLowerCase();
    return (
      b === "claude" ||
      b === "claude.exe" ||
      b.endsWith("/claude") ||
      b.endsWith("\\claude") ||
      b.endsWith("/claude.exe") ||
      b.endsWith("\\claude.exe")
    );
  };
  const words = shellWords(cmd);
  const roles = [];
  let start = 0;
  for (let i = 0; i <= words.length; i++) {
    if (i === words.length || words[i] === "|" || words[i] === "|&") {
      const seg = words.slice(start, i);
      if (seg.length && isClaudeCmd(seg[0]) && seg.some((w) => deescape(w) === "-p")) {
        for (let j = 0; j < seg.length; j++) {
          if (seg[j] === "--agent" && j + 1 < seg.length) roles.push(seg[j + 1].toLowerCase());
          const m = seg[j].match(/^--agent=(.+)$/);
          if (m) roles.push(m[1].toLowerCase());
        }
      }
      start = i + 1;
    }
  }
  return roles;
}

function rawBuildChainClaudeRole(cmd, _scan) {
  const hit = rawClaudeAgentRoles(cmd).find((r) => BUILD_CHAIN_ROLES.has(normalizeRole(r)));
  return hit || null;
}

function rawReviewClaudeRole(cmd, _scan) {
  const hit = rawClaudeAgentRoles(cmd).find((r) => REVIEW_ROLES.has(r));
  return hit || null;
}

function buildRoleHit(role) {
  return {
    pattern: `claude -p --agent ${role}`,
    detail:
      "build-chain Claude roles silently REAP under raw `claude -p` (the harness auto-backgrounds the long call → 0 bytes, no completion record, exit code lost).",
    use: `node scripts/dispatch-claude.js ${role} <prompt-file> --model <m> -w`,
  };
}

function reviewRoleHit(role) {
  return {
    pattern: `claude -p --agent ${role}`,
    detail:
      "raw `claude -p --agent <reviewer>` is RECORDLESS — the harness reaps the long call with no completion record, so gauntlet-verify can't see the review lane. A review role's sanctioned Claude fallback is the RECORDED `--review-fallback` lane.",
    use: `node scripts/dispatch-claude.js ${role} <prompt-file> --review-fallback`,
  };
}

const MAX_NESTING = 50;

function parseShell(src) {
  let i = 0;
  let nesting = 0;
  const heredocs = [];

  function substitution(items, openLength, end) {
    i += openLength;
    if (++nesting > MAX_NESTING) i = src.length;
    items.push({ type: "sub", items: list(end) });
    nesting--;
  }

  function expansion(items, word) {
    if (src[i] === "$" && src[i + 1] === "(") substitution(items, 2, ")");
    else if (src[i] === "`") substitution(items, 1, "`");
    else return false;
    word.value += "$()";
    word.raw += "$()";
    return true;
  }

  function doubleQuoted(items, word) {
    i++;
    while (i < src.length && src[i] !== '"') {
      if (src[i] === "\\" && i + 1 < src.length) {
        const n = src[i + 1];
        if (n !== "\n") {
          word.value += '$`"\\'.includes(n) ? n : "\\" + n;
          word.raw += "\\" + n;
        }
        i += 2;
      } else if (!expansion(items, word)) {
        word.value += src[i];
        word.raw += src[i];
        i++;
      }
    }
    i++;
  }

  function heredocDelimiter() {
    const dash = src[i] === "-";
    if (dash) i++;
    while (src[i] === " " || src[i] === "\t") i++;
    let delim = "";
    let quoted = false;
    while (i < src.length && !/[\s;&|<>()`]/.test(src[i])) {
      if (src[i] === "'" || src[i] === '"' || src[i] === "\\") quoted = true;
      else delim += src[i];
      i++;
    }
    if (delim) heredocs.push({ delim, quoted, dash });
  }

  function skipHeredocs(items) {
    for (const h of heredocs.splice(0)) {
      let at = i;
      let found = null;
      while (at < src.length && !found) {
        let eol = src.indexOf("\n", at);
        if (eol === -1) eol = src.length;
        let line = src.slice(at, eol).replace(/\r$/, "");
        if (h.dash) line = line.replace(/^\t+/, "");
        if (line === h.delim) found = { bodyEnd: at, after: eol + 1 };
        at = eol + 1;
      }
      if (!found) continue;
      const scratch = { value: "", raw: "" };
      while (!h.quoted && i < found.bodyEnd) {
        if (src[i] === "\\") i += 2;
        else if (!expansion(items, scratch)) i++;
      }
      i = found.after;
    }
  }

  function list(end) {
    const items = [];
    let words = [];
    let word = null;
    let redirectTarget = false;
    let depth = 0;
    const current = () => (word = word || { value: "", raw: "", start: i });
    const endWord = () => {
      if (!word) return;
      word.end = i;
      if (!redirectTarget) words.push(word);
      redirectTarget = false;
      word = null;
    };
    const endCommand = () => {
      endWord();
      if (words.length) items.push({ type: "cmd", words });
      words = [];
      redirectTarget = false;
    };
    const operator = (op, length) => {
      endCommand();
      items.push({ type: "op", op });
      i += length;
    };
    const startRedirect = () => {
      if (word && /^\d+$/.test(word.raw)) word = null;
      else endWord();
    };

    while (i < src.length) {
      const ch = src[i];
      const next = src[i + 1];
      if (end === "`" && ch === "`") {
        endCommand();
        i++;
        return items;
      }
      if (ch === " " || ch === "\t" || ch === "\r") {
        endWord();
        i++;
      } else if (ch === "\n") {
        endCommand();
        const last = items[items.length - 1];
        if (last && last.type !== "op") items.push({ type: "op", op: ";" });
        i++;
        skipHeredocs(items);
      } else if (ch === "\\") {
        if (next === "\n") i += 2;
        else if (next === "\r" && src[i + 2] === "\n") i += 3;
        else {
          const w = current();
          w.value += next || "";
          w.raw += ch + (next || "");
          i += 2;
        }
      } else if (ch === "'") {
        const w = current();
        let close = src.indexOf("'", i + 1);
        if (close === -1) close = src.length;
        w.value += src.slice(i + 1, close);
        w.raw += src.slice(i + 1, close);
        i = close + 1;
      } else if (ch === '"') {
        doubleQuoted(items, current());
      } else if (ch === "`" || (ch === "$" && next === "(")) {
        expansion(items, current());
      } else if (ch === "$" && (next === "'" || next === '"')) {
        current();
        i++;
      } else if ((ch === "<" || ch === ">") && next === "(") {
        endWord();
        substitution(items, 2, ")");
      } else if (ch === "<" && next === "<" && src[i + 2] !== "<") {
        startRedirect();
        i += 2;
        heredocDelimiter();
      } else if (ch === "<" || ch === ">" || (ch === "&" && next === ">")) {
        startRedirect();
        i++;
        while (i < src.length && "<>&|".includes(src[i]) && src[i + 1] !== "(") i++;
        redirectTarget = true;
      } else if (ch === "&") {
        operator(next === "&" ? "&&" : "&", next === "&" ? 2 : 1);
      } else if (ch === "|") {
        if (next === "|") operator("||", 2);
        else operator("|", next === "&" ? 2 : 1);
      } else if (ch === ";") {
        operator(";", 1);
      } else if (ch === "(") {
        endCommand();
        items.push({ type: "open" });
        depth++;
        i++;
      } else if (ch === ")") {
        endCommand();
        i++;
        if (end === ")" && depth === 0) return items;
        items.push({ type: "close" });
        if (depth) depth--;
      } else if (ch === "#" && !word) {
        while (i < src.length && src[i] !== "\n" && !(end === "`" && src[i] === "`")) i++;
      } else {
        const w = current();
        w.value += ch;
        w.raw += ch;
        i++;
      }
    }
    endCommand();
    return items;
  }

  return list(null);
}

function baseName(s) {
  return String(s)
    .split(/[\\/]/)
    .pop()
    .toLowerCase()
    .replace(/\.(?:cmd|exe|ps1|bat)$/, "");
}

function isClaudeWord(w) {
  return baseName(w.value) === "claude" || baseName(w.raw) === "claude";
}

function options(flags, valued = "", optional = "") {
  const split = (s) => {
    const out = new Set();
    for (const t of s.split(" ").filter(Boolean)) {
      if (t.startsWith("--")) out.add(t);
      else for (const c of t) out.add(c);
    }
    return out;
  };
  return { flags: split(flags), valued: split(valued), optional: split(optional) };
}

const PACKAGE_RUNNER_OPTIONS = options(
  "yq --yes --no --no-install --quiet --silent --offline --prefer-offline --prefer-online --bun",
  "p --package",
);
const WRAPPERS = new Map([
  ["env", options("i0v --ignore-environment --null --debug", "uCS --unset --chdir --split-string")],
  ["nohup", options("")],
  ["builtin", options("")],
  ["command", options("pvV")],
  ["exec", options("cl", "a")],
  ["time", options("pva --portability --verbose --append", "of --output --format")],
  ["nice", options("", "n --adjustment")],
  ["timeout", options("v --verbose --preserve-status --foreground", "sk --signal --kill-after")],
  [
    "sudo",
    options(
      "AbEeHiKklnPSsVv --preserve-env --login --shell --non-interactive --background --stdin",
      "ugCDhpRrtTU --user --group --close-from --chdir --host --prompt --chroot --role --type --command-timeout --other-user",
    ),
  ],
  [
    "xargs",
    options(
      "0rtpxo --null --no-run-if-empty --verbose --interactive --exit --open-tty",
      "nPILdEsa --max-args --max-procs --delimiter --arg-file --max-chars",
      "iel --replace --eof --max-lines",
    ),
  ],
  ["npx", PACKAGE_RUNNER_OPTIONS],
  ["bunx", PACKAGE_RUNNER_OPTIONS],
]);
const RUN_SUBCOMMANDS = new Map([
  ["npm", ["exec", "x"]],
  ["pnpm", ["dlx", "exec"]],
  ["yarn", ["dlx", "exec"]],
]);
const SHELL_KEYWORDS = new Set(["{", "}", "!", "if", "then", "elif", "else", "while", "until", "do", "coproc"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;
const CLAUDE_PACKAGE = /^(?:@anthropic-ai\/claude-code|claude)(?:@[^\\/]*)?$/;

function firstProgramWord(words, from = 0) {
  let k = from;
  while (k < words.length && (SHELL_KEYWORDS.has(words[k].value) || ASSIGNMENT.test(words[k].value))) k++;
  return k;
}

function claudeInvocation(src, command) {
  let words = command;
  const dirs = [];
  let unknownDir = false;
  let fromPackage = false;
  const found = (k) => ({ args: words.slice(k + 1), dirs, unknownDir });
  let k = firstProgramWord(words);
  while (k < words.length) {
    const w = words[k];
    if (isClaudeWord(w) || (fromPackage && CLAUDE_PACKAGE.test(w.value))) return found(k);
    let name = baseName(w.value);
    const subcommands = RUN_SUBCOMMANDS.get(name);
    let spec = WRAPPERS.get(name);
    if (subcommands) {
      let s = k + 1;
      while (s < words.length && words[s].value.startsWith("-")) s++;
      if (s >= words.length || !subcommands.includes(words[s].value)) return null;
      k = s;
      name = "npx";
      spec = PACKAGE_RUNNER_OPTIONS;
    }
    if (!spec) return null;
    fromPackage = spec === PACKAGE_RUNNER_OPTIONS;
    k++;
    let unreadable = false;
    while (!unreadable && k < words.length && words[k].value.startsWith("-")) {
      const opt = words[k].value;
      const optWord = words[k];
      k++;
      if (opt === "--") break;
      if (opt === "-") continue;
      if (name === "nice" && /^-\d+$/.test(opt)) continue;
      let key = null;
      let attached = null;
      if (opt.startsWith("--")) {
        const eq = opt.indexOf("=");
        const long = eq === -1 ? opt : opt.slice(0, eq);
        if (spec.valued.has(long)) {
          key = long;
          if (eq !== -1) attached = opt.slice(eq + 1);
        } else if (!spec.flags.has(long) && !spec.optional.has(long)) unreadable = true;
      } else {
        for (let j = 1; j < opt.length; j++) {
          const c = opt[j];
          if (spec.flags.has(c)) {
            if (name === "command" && (c === "v" || c === "V")) return null;
            continue;
          }
          if (spec.valued.has(c)) {
            key = c;
            if (j + 1 < opt.length) attached = opt.slice(j + 1);
          } else if (!spec.optional.has(c)) unreadable = true;
          break;
        }
      }
      if (key === null) continue;
      const valueWord = attached === null ? words[k++] : null;
      if (attached === null && !valueWord) break;
      const value = attached === null ? valueWord.value : attached;
      if ((name === "env" && (key === "C" || key === "--chdir")) || (name === "sudo" && (key === "D" || key === "--chdir"))) {
        dirs.push(
          valueWord
            ? src.slice(valueWord.start, valueWord.end)
            : src.slice(optWord.start, optWord.end).replace(/^(?:--chdir=|-[A-Za-z0-9]*?[CD])/, ""),
        );
      }
      if (name === "env" && (key === "S" || key === "--split-string")) {
        const parts = value.split(/\s+/).filter(Boolean);
        words = [...parts.map((p) => ({ ...optWord, value: p, raw: p })), ...words.slice(k)];
        k = 0;
        break;
      }
    }
    if (unreadable) {
      if (name === "env") unknownDir = true;
      const at = words.findIndex((x, n) => n >= k && isClaudeWord(x));
      return at === -1 ? null : found(at);
    }
    if (name === "timeout") k++;
    k = firstProgramWord(words, k);
  }
  return null;
}

function invokedRoles(args) {
  const values = args.map((w) => w.value);
  const prompts = values.includes("-p") || values.includes("--print");
  if (!prompts && values.some((v) => /^(?:--version|--help|-v|-h)$/.test(v))) return [];
  const roles = [];
  for (let j = 0; j < values.length; j++) {
    if (values[j] === "--agent" && j + 1 < values.length) roles.push(values[j + 1].toLowerCase());
    const m = values[j].match(/^--agent=(.+)$/);
    if (m) roles.push(m[1].toLowerCase());
  }
  return roles;
}

function findRawRoleCommand(src, items, scope) {
  for (let n = 0; n < items.length; n++) {
    const item = items[n];
    if (item.type === "open") scope.open();
    else if (item.type === "close") scope.close();
    else if (item.type === "op") scope.operator(item.op, true);
    else if (item.type === "sub") {
      const hit = findRawRoleCommand(src, item.items, scope.fork());
      if (hit) return hit;
    } else {
      const { words } = item;
      const first = words[firstProgramWord(words)];
      if (!first) continue;
      const text = src.slice(first.start, words[words.length - 1].end);
      const piped = [items[n - 1], items[n + 1]].some((x) => x && x.op === "|");
      if (!piped) scope.cd(text);
      const call = claudeInvocation(src, words);
      if (!call) continue;
      const roles = invokedRoles(call.args);
      const build = roles.find((r) => BUILD_CHAIN_ROLES.has(normalizeRole(r)));
      const review = roles.find((r) => REVIEW_ROLES.has(r));
      if (!build && !review) continue;
      const line = src.slice(words[0].start, words[words.length - 1].end);
      const targets = (dir) => [
        ...toolDirTargets(line, dir),
        ...call.dirs.map((d) => resolveDirOperand(d, dir)),
        ...(call.unknownDir ? [null] : []),
      ];
      if (scope.judges(targets)) return build ? buildRoleHit(build) : reviewRoleHit(review);
    }
  }
  return null;
}

function splitSegments(cmd) {
  const segs = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    const next = cmd[i + 1];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "\\") {
      cur += ch + (next || "");
      i++;
      continue;
    }
    if (ch === "\n" || ch === "\r" || ch === ";") {
      segs.push({ text: cur, op: ";" });
      cur = "";
      continue;
    }
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      segs.push({ text: cur, op: ch + next });
      cur = "";
      i++;
      continue;
    }
    if (ch === "&") {
      const redirect = next === ">" || /[<>|]$/.test(cur);
      segs.push({ text: cur, op: redirect ? "" : "&" });
      cur = "";
      continue;
    }
    cur += ch;
  }
  segs.push({ text: cur, op: "" });
  return segs;
}

function homeDir() {
  return path.resolve(process.env.CLAUDE_PROJECT_DIR || path.join(__dirname, "..", ".."));
}

function normDir(p) {
  const q = path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? q.toLowerCase() : q;
}

function isUnderHome(dir) {
  const d = normDir(dir);
  const h = normDir(homeDir());
  return d === h || d.startsWith(h + "/");
}

const commonDirCache = new Map();
function gitCommonDir(dir) {
  if (commonDirCache.has(dir)) return commonDirCache.get(dir);
  let out = null;
  try {
    const r = require("./lib/tool-path").spawnTool(
      "git",
      ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8", windowsHide: true, timeout: 5000 },
    );
    if (r.status === 0 && r.stdout.trim()) out = normDir(r.stdout.trim());
  } catch {
    out = null;
  }
  commonDirCache.set(dir, out);
  return out;
}

function judgesDir(dir) {
  if (isNetworkPath(dir) || isUnderHome(dir)) return true;
  const c = gitCommonDir(dir);
  return !!c && c === gitCommonDir(homeDir());
}

function resolveDirOperand(raw, dir) {
  const quoted = /^["']/.test(raw);
  let t = raw.replace(/^["']|["']$/g, "");
  if (!t || /[$`]/.test(t) || isNetworkPath(t)) return null;
  if (!quoted && /[\\*?[]/.test(t)) return null;
  if (t === "~" || t.startsWith("~/")) t = path.join(require("os").homedir(), t.slice(1));
  if (process.platform === "win32") {
    const d = /^\/([a-zA-Z])(\/.*)?$/.exec(t);
    if (d) t = `${d[1]}:${d[2] || "/"}`;
  }
  if (!path.isAbsolute(t) && !dir) return null;
  return path.resolve(dir || "/", t);
}

function cdTarget(seg, dir) {
  const s = seg.replace(/^[\s(]+/, "");
  if (!/^(?:builtin\s+)?(?:cd|pushd|popd)(?:\s|$)/.test(s)) return undefined;
  const m = /^(?:cd|pushd)(?:\s+-[LP])?\s+("[^"]*"|'[^']*'|[^\s;&|()<>'"-][^\s;&|()<>'"]*)[\s)]*$/.exec(s);
  if (!m) return null;
  return resolveDirOperand(m[1], dir);
}

function toolDirTargets(seg, dir) {
  const out = [];
  const operand = `("[^"]*"|'[^']*'|[^\\s;&|()<>]+)`;
  for (const re of [
    new RegExp(`(?:^|\\s)(?:-C|--cd|--chdir|--add-dir)(?:=|\\s+)${operand}`, "g"),
    new RegExp(`(?:^|\\s)env(?:\\s+-[A-Za-z0-9]+)*?\\s+-[i0v]*C(?![\\s=])${operand}`, "g"),
  ]) {
    let m;
    while ((m = re.exec(seg))) out.push(resolveDirOperand(m[1], dir));
  }
  return out;
}

function parenCounts(seg) {
  const s = stripQuoted(seg, { dropEscapes: true });
  return { open: (s.match(/\(/g) || []).length, close: (s.match(/\)/g) || []).length };
}

function findForbidden(rawCmd, cwd) {
  if (rawCmd === undefined || rawCmd === null) return null;
  const scope = dirScope(cwd);
  for (const { text: seg, op } of splitSegments(String(rawCmd))) {
    const { open, close } = parenCounts(seg);
    for (let i = 0; i < open; i++) scope.open();
    scope.cd(seg);
    const hit = findForbiddenSegment(seg);
    if (hit && scope.judges((dir) => toolDirTargets(seg, dir))) return hit;
    for (let i = 0; i < close; i++) scope.close();
    scope.operator(op, seg.trim() !== "");
  }
  const src = String(rawCmd);
  return findRawRoleCommand(src, parseShell(src), dirScope(cwd));
}

function dirScope(cwd, from) {
  const union = (a, b) => [...new Set([...a, ...b])];
  let dirs = from ? from.dirs : [cwd ? path.resolve(cwd) : null];
  let beforeCd = from ? from.beforeCd : [];
  const stack = [];
  return {
    fork() {
      return dirScope(null, { dirs, beforeCd: [] });
    },
    open() {
      stack.push({ dirs, beforeCd });
      beforeCd = [];
    },
    close() {
      ({ dirs, beforeCd } = stack.pop() || { dirs: [null], beforeCd: [] });
    },
    cd(text) {
      let moved = false;
      const next = dirs.map((d) => {
        const to = d ? cdTarget(text, d) : undefined;
        if (to === undefined) return d;
        moved = true;
        return to;
      });
      if (!moved) return;
      beforeCd = union(beforeCd, dirs);
      dirs = [...new Set(next)];
    },
    operator(op, afterCommand) {
      if (op === "||" || op === "&") dirs = union(dirs, beforeCd);
      if (op === "&" || (op === ";" && afterCommand)) beforeCd = [];
    },
    judges(targets) {
      return dirs.some((dir) => [dir, ...targets(dir)].some((d) => !d || judgesDir(d)));
    },
  };
}

function stripQuoted(s, { dropEscapes = false } = {}) {
  let out = "";
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === "\\" && !(dropEscapes && quote === "'")) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "\\" && dropEscapes) {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    out += ch;
  }
  return out;
}

function findForbiddenSegment(rawSeg) {
  const cmd = rawSeg.replace(/\r?\n/g, " ").trim();
  if (!cmd) return null;
  const scan = stripQuoted(cmd);

  const rawBuildRole = rawBuildChainClaudeRole(cmd, scan);
  if (rawBuildRole) return buildRoleHit(rawBuildRole);

  const rawReviewRole = rawReviewClaudeRole(cmd, scan);
  if (rawReviewRole) return reviewRoleHit(rawReviewRole);

  const pipeMatch = scan.match(/\|\s*(codex|gemini|claude)\b([^|]*)$/);
  if (pipeMatch) {
    const [, provider, tail] = pipeMatch;
    if (!SAFE_PROVIDER_TAILS.test(tail)) {
      return {
        pattern: `cat … | ${provider} …`,
        detail:
          "piping into a cross-provider CLI as prompt input bypasses the dispatch wrapper",
      };
    }
  }

  if (hasCanonicalDispatchPrefix(scan)) return null;

  if (/\bcodex\s+exec\b/.test(scan)) {
    return {
      pattern: "codex exec …",
      detail:
        "codex exec must go through node scripts/dispatch-agent.js so the Windows-stdin + concurrency-lock layer applies",
    };
  }

  const geminiMatch = scan.match(/\bgemini\b\s*([\s\S]*)$/);
  if (geminiMatch) {
    const tail = geminiMatch[1];
    if (SAFE_PROVIDER_TAILS.test(tail)) {
    } else if (/(?:^|\s)-p\b/.test(tail)) {
      return {
        pattern: "gemini … -p …",
        detail:
          "gemini prompt invocations must go through node scripts/dispatch-agent.js",
      };
    }
  }

  const claudeMatch = scan.match(/\bclaude\s+-p\b[\s\S]*$/);
  if (claudeMatch) {
    const slice = claudeMatch[0];
    if (!isClaudeAgentInvocation(slice)) {
      if (!SAFE_PROVIDER_TAILS.test(slice.replace(/^\s*claude\s+-p\s*/, ""))) {
        return {
          pattern: "claude -p …",
          detail:
            "raw `claude -p` prompt invocation is forbidden; use `claude -p --agent <role>` (documented fallback) or node scripts/dispatch-agent.js",
        };
      }
    }
  }

  return null;
}

function isReviewFallbackRoute(rawCmd) {
  const cmd = String(rawCmd || "").replace(/\r?\n/g, " ").trim();
  if (!cmd) return false;
  const scan = stripQuoted(cmd);
  if (
    !/^\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*node\s+["'`]?\S*dispatch-claude\.js\b/.test(scan)
  ) return false;
  if (!/\B--review-fallback\b/.test(scan)) return false;
  return true;
}

function findAdvisory(rawCmd) {
  const cmd = rawCmd.replace(/\r?\n/g, " ").trim();
  if (!cmd) return null;
  if (!isClaudeAgentInvocation(cmd)) return null;
  if (/<\s*\S/.test(cmd)) return null;
  const inlinesFileSub =
    /\$\(\s*(?:cat|type|Get-Content)\b[^)]*\)/i.test(cmd) ||
    /`\s*(?:cat|type|Get-Content)\b[^`]*`/i.test(cmd);
  if (!inlinesFileSub) return null;
  return {
    advisory: "claude -p --agent with $(cat <file>) argv",
    detail:
      "large agent prompts (diff-bearing reviewer/security-reviewer fallbacks) overflow the OS arg-length limit when inlined as an argv via $(cat …) — they die with 'Argument list too long' (exit 126). Pipe the prompt via stdin instead: `claude -p --model <m> --agent <role> < <prompt-file>`. Small prompts are unaffected; this is a warning, not a block.",
  };
}

const HEAVY_SKILLS = [
  "scan:full",
  "research:deep",
  "redteam:full",
  "qa:audit",
];
const HEAVY_SKILL_RE = new RegExp(
  `(?:^|\\s|/)(${HEAVY_SKILLS.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`,
  "i",
);
const LEAN_RETURN_RE =
  /lean[\s-]?return|return\s+(?:only\s+)?(?:a\s+|one\s+)?(?:lean\s+|short\s+|≤?\s*\d+[\s-]?line\s+)?(?:verdict\s+)?envelope|envelope[\s-]?(?:only|return)|write\b[\s\S]{0,80}?\b(?:file|to\s+disk)[\s\S]{0,80}?\breturn\b|return[\s\S]{0,60}?\b(?:≤|<=|under|at most|no more than)\s*\d+\s*lines?\b|do(?:\s+not|n't)\s+(?:return|dump|paste)\s+(?:the\s+)?full\b|don't\s+aggregate[\s\S]{0,40}?context/i;

function findHeavySkillAdvisory(promptText) {
  const text = String(promptText || "");
  if (!text.trim()) return null;
  const m = HEAVY_SKILL_RE.exec(text);
  if (!m) return null;
  if (LEAN_RETURN_RE.test(text)) return null;
  const skill = m[1].toLowerCase();
  return {
    advisory: `heavy-skill in-orchestrator dispatch without lean-return (${skill})`,
    skill,
    detail:
      `[dispatch-route-guard] this Agent dispatch runs the heavy aggregate/verify skill '/${skill}' but the prompt does not request a LEAN RETURN. ` +
      `Heavy skills (/scan:full, /research:deep, /redteam:full, /qa:audit, big synthesis) pull tens of thousands of tokens of sub-output into the orchestrator's context when their full result is returned. ` +
      `Instruct the sub-agent to WRITE its full output to a file and RETURN ONE short verdict envelope (e.g. "≤8 lines: PASS/FAIL + counts + the file path") — do NOT return the full aggregation. ` +
      `This is a context-hygiene contract (a warning, not a block).`,
  };
}

let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  try {
    const event = JSON.parse(input);

    if (event.tool_name === "Agent") {
      if (event.tool_response !== undefined) process.exit(0);
      const sub = String((event.tool_input || {}).subagent_type || "")
        .trim()
        .toLowerCase();
      if (BUILD_CHAIN_ROLES.has(normalizeRole(sub))) {
        block(
          [
            "[dispatch-route-guard] In-process Agent dispatch of a build-chain role is forbidden.",
            `Role: ${sub}`,
            "",
            `Use:  node scripts/dispatch-claude.js ${sub} <prompt-file> -w`,
            "Why:  the Agent tool dumps the full sub-agent response (50-100K tokens) into the",
            "      orchestrator's context (the context-lever) AND lacks the wrapper's",
            "      reap-safety. Spec/doc authoring via general-purpose is fine — this",
            "      binds heavy build-chain CODE workers. A Lead's own sub-reviewer fan-out is exempt.",
          ].join("\n"),
        );
      }
      const prompt = String((event.tool_input || {}).prompt || "");
      const heavyAdv = findHeavySkillAdvisory(prompt);
      if (heavyAdv) {
        try {
          const { logEvent } = require("./lib/logger");
          logEvent("warn", "system", "dispatch-route-guard", "", heavyAdv.advisory);
        } catch {
        }
        process.stdout.write(
          JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              additionalContext: heavyAdv.detail,
            },
          }),
        );
      }
      process.exit(0);
    }

    const sc = readShellCommand(event);
    if (!sc) process.exit(0);
    if (event.tool_response !== undefined) process.exit(0);
    const cmd = (sc.command || "").trim();
    if (!cmd) process.exit(0);

    if (probeBypass(cmd)) process.exit(0);

    const hit = findForbidden(cmd, event.cwd || process.cwd());
    if (!hit) {
      const adv = findAdvisory(cmd);
      if (adv) {
        try {
          const { logEvent } = require("./lib/logger");
          logEvent("warn", "system", "dispatch-route-guard", "", adv.advisory);
        } catch {
        }
        process.stdout.write(
          JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              additionalContext: `[dispatch-route-guard] ${adv.detail}`,
            },
          }),
        );
      }
      process.exit(0);
    }

    const guidePathHint = path.posix.join(
      ".claude",
      "project",
      "reference",
      "agent-dispatch-guide.md",
    );
    block(
      [
        "[dispatch-route-guard] Direct cross-provider CLI prompt invocation is forbidden.",
        `Pattern matched: ${hit.pattern}`,
        `Detail: ${hit.detail}`,
        "",
        hit.use
          ? `Use:  ${hit.use}`
          : "Use:  node scripts/dispatch-agent.js <role> <prompt-file>",
        hit.use
          ? "Why:  raw `claude -p --agent` for build-chain roles silently reaps —"
          : "Why:  raw provider prompt calls re-trigger known stdin/binding failures",
        hit.use
          ? "      the wrapper bounds the call + writes a death record + non-zero exit."
          : "      (Windows-stdin; binding-gap).",
        "",
        "One-shot bypass for an approved provider-health probe:",
        "  PowerShell: $env:MC_PROVIDER_PROBE = '1'; <command>; Remove-Item Env:MC_PROVIDER_PROBE",
        "  bash:       MC_PROVIDER_PROBE=1 <command>   (note: bash-inline env",
        "              may not propagate to PreToolUse hooks; prefer harness env)",
        "",
        `Full rules: ${guidePathHint} (paths.agentDispatchGuide).`,
      ].join("\n"),
    );
  } catch {
    process.exit(0);
  }
});

module.exports = { findForbidden, findAdvisory, findHeavySkillAdvisory, HEAVY_SKILLS, isReviewFallbackRoute };
