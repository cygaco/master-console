#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");

const DEFAULT_ROOT = path.resolve(__dirname, "..", "..");
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", ".worktrees"]);
const ENV_FILE = /^\.env/i;
const EXAMPLE_FILE = /\.(?:example|sample|template)(?:\.tmpl)?$/i;
const MAX_BYTES = 1024 * 1024;
const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);

const ASSIGNMENT = /^\s*(?:export\s+)?([\w.-]+)(\s*=|:\s)\s*(.*)$/s;
const WANTED = /^NEXT_PUBLIC_.*(?:SECRET|KEY|TOKEN)/;
const SHOWN_NAME = /^[A-Z0-9_]{1,80}$/;
const SHOWN_PATH = /^[\w./@+()[\]-]{1,200}$/;
const ODD_CHARACTER = /[^\S \t]|[\u0001-\u0008\u000e-\u001f\u007f\u0085\u200b-\u200f\u2060]/;
const NOTHING_MORE = /^\s*(?:#.*)?$/s;
const NO_VALUE = /^=*\s*(?:(?:""|''|``)\s*)?(?:#.*)?$/s;
const PLAIN_EXPANSION = /\$\{[^{}"'`\\$()<>[]*\}/g;
const EMPTY_NAME = "(a NEXT_PUBLIC_ name without a value, not shown)";
const ODD_NAME = "(a NEXT_PUBLIC_ name with unusual characters, not shown)";
const UNCLEAR_NAME = "(a possible NEXT_PUBLIC_ name at or after an unclear line, not shown)";
const ODD_PATH = "(a path with unusual characters, not shown)";

function valueEnd(lines, start, value) {
  const quote = value[0];
  if (quote !== '"' && quote !== "'" && quote !== "`") {
    const bare = value.replace(/(?:^|\s)#.*$/s, "").replace(PLAIN_EXPANSION, "");
    return /["'`\\({[]|<<|^[|>]/.test(bare) ? -1 : start;
  }
  let escaped = false;
  for (let i = start; i < lines.length; i++) {
    const text = i === start ? value.slice(1) : lines[i];
    if (i > start && (escaped || ODD_CHARACTER.test(text))) return -1;
    if (/\$[([]|<</.test(text) || (quote === '"' && text.includes("`"))) return -1;
    if (text.replace(PLAIN_EXPANSION, "").includes("${") || text.endsWith("\\")) return -1;
    for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
      let backslashes = 0;
      while (text[at - 1 - backslashes] === "\\") backslashes++;
      const ends = /^\s*(?:\s#.*)?$/s.test(text.slice(at + 1));
      if (backslashes === 1 && quote === '"' && !ends) {
        escaped = true;
        continue;
      }
      return backslashes === 0 && ends ? i : -1;
    }
  }
  return -1;
}

function mentionsName(line) {
  const at = line.indexOf("NEXT_PUBLIC_");
  return at >= 0 && /SECRET|KEY|TOKEN/.test(line.slice(at));
}

function namesIn(text, isExample = false) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\n/);
  const found = [];
  let clear = !/^\uFEFF\s*#/.test(text);
  for (let i = 0; i < lines.length; i++) {
    const m = ASSIGNMENT.exec(lines[i]);
    const odd = ODD_CHARACTER.test(lines[i]);
    if (odd || (!m && !NOTHING_MORE.test(lines[i]))) clear = false;
    if (!clear) {
      if (mentionsName(lines[i]) && (odd || !NOTHING_MORE.test(lines[i]))) found.push({ line: i + 1, name: UNCLEAR_NAME });
      continue;
    }
    if (!m) continue;
    if (WANTED.test(m[1])) found.push({ line: i + 1, name: !SHOWN_NAME.test(m[1]) ? ODD_NAME : NO_VALUE.test(m[3]) && !isExample ? EMPTY_NAME : m[1] });
    const end = m[2].includes(":") || /^[^=]*=#/.test(lines[i]) ? -1 : valueEnd(lines, i, m[3]);
    if (end < 0) clear = false;
    else i = end;
  }
  return found;
}

function shown(root, p) {
  const rel = path.relative(root, p).split(path.sep).join("/") || ".";
  return SHOWN_PATH.test(rel) ? rel : ODD_PATH;
}

function readText(root, file, io) {
  const fd = io.openSync(file, OPEN_FLAGS);
  try {
    if (path.relative(io.realpathSync(root), io.realpathSync(file)) !== path.relative(root, file)) return { problem: "is reached through a link, not read" };
    if (!io.fstatSync(fd).isFile()) return { problem: "is not an ordinary file, not read" };
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    let size = 0;
    for (let n; size < bytes.length && (n = io.readSync(fd, bytes, size, bytes.length - size, null)) > 0; ) size += n;
    if (size > MAX_BYTES) return { problem: "too large, not read" };
    const text = bytes.toString("utf8", 0, size);
    return text.includes("\0") ? { problem: "is not plain text, not read" } : { text };
  } finally {
    io.closeSync(fd);
  }
}

function isFolder(p, io) {
  try {
    return io.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function collect(root, io = fs) {
  const out = { names: [], read: 0, failed: [] };
  const readOne = (file, isLink) => {
    const where = shown(root, file);
    let r;
    try {
      r = isLink ? { problem: "is a link, not followed" } : readText(root, file, io);
    } catch {
      r = { problem: "could not be read" };
    }
    if (r.problem) return void out.failed.push(`${where}: ${r.problem}`);
    out.read++;
    for (const n of namesIn(r.text, EXAMPLE_FILE.test(file))) out.names.push({ file: where, ...n });
  };
  const walk = (dir) => {
    let entries;
    try {
      entries = io.readdirSync(dir, { withFileTypes: true });
    } catch {
      return void out.failed.push(`${shown(root, dir)}/: this folder could not be listed`);
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(dir, e.name);
      if (SKIP_DIRS.has(e.name)) continue;
      if (e.isDirectory()) walk(p);
      else if (ENV_FILE.test(e.name)) readOne(p, e.isSymbolicLink());
      else if (e.isSymbolicLink() && isFolder(p, io)) out.failed.push(`${shown(root, p)}/: is a linked folder, not entered`);
    }
  };
  walk(root);
  return out;
}

function report({ names, read, failed }) {
  const lines = [`NEXT_PUBLIC_ names with SECRET, KEY or TOKEN in this project's env files (names only, no values): ${names.length}`];
  for (const n of names) lines.push(`  ${n.file}:${n.line} ${n.name}`);
  lines.push(`env files read: ${read}`);
  if (failed.length) lines.push(`NOT read, so a name in them is not listed: ${failed.length}`, ...failed.map((f) => `  ${f}`));
  return lines.join("\n") + "\n";
}

function main(argv) {
  const ok = argv.length === 0 || (argv.length === 2 && argv[0] === "--root" && argv[1]);
  const root = path.resolve(argv[1] || DEFAULT_ROOT);
  if (!ok || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    process.stderr.write("usage: node scripts/checks/public-env-names.js [--root <an existing folder>]\n");
    return 2;
  }
  const result = collect(root);
  process.stdout.write(report(result));
  return result.failed.length ? 1 : 0;
}

module.exports = { namesIn, collect, report };

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch {
    process.stderr.write("public-env-names: stopped by an error; no list was made\n");
    process.exitCode = 1;
  }
}
