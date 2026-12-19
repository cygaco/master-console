"use strict";
const fs = require("fs");
const path = require("path");

const CODE_DIRS = ["src", "app", "lib", "server", "pages"];
const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/i;
const SKIP_DIRS = new Set(["node_modules", ".next"]);
const MAX_FILES = 2000;
const MAX_ENTRIES = 20000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_CONST_DEPTH = 4;

const CALLS = [
  { kind: "folder", re: /\bmkdir(?:Sync)?\s*\(/g },
  { kind: "file", re: /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream)\s*\(/g },
  { kind: "db", re: /\bnew\s+(?:[\w$]+(?:\.verbose\(\))?\.)?(?:Database|DatabaseSync|BetterSqlite3)\s*\(/g },
  { kind: "db", key: "filename", re: /\bopen\s*\(\s*(?=\{)/g },
  { kind: "db", key: "url", re: /\bcreateClient\s*\(\s*(?=\{)/g },
];

function prepare(src) {
  const text = src.split("");
  const mask = src.split("");
  const n = src.length;
  const blank = (arr, from, to) => { for (let k = from; k < to; k++) if (arr[k] !== "\n") arr[k] = " "; };
  let last = "";
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === "/" && (src[i + 1] === "/" || src[i + 1] === "*")) {
      const end = src[i + 1] === "/" ? src.indexOf("\n", i) : src.indexOf("*/", i + 2);
      const stop = end < 0 ? n : src[i + 1] === "/" ? end : end + 2;
      blank(text, i, stop);
      blank(mask, i, stop);
      i = stop;
      continue;
    }
    const regex = c === "/" && (last === "" || "(,=:[!&|?{};".includes(last));
    if (c === "'" || c === '"' || c === "`" || regex) {
      let j = i + 1;
      let inClass = false;
      for (; j < n; j++) {
        if (src[j] === "\\") { j++; continue; }
        if (regex && src[j] === "[") inClass = true;
        else if (regex && src[j] === "]") inClass = false;
        else if (src[j] === c && !inClass) break;
        if (src[j] === "\n" && c !== "`") break;
      }
      if (src[j] === c) {
        blank(mask, i + 1, j);
        i = j + 1;
        last = c;
        continue;
      }
    }
    if (!/\s/.test(c)) last = c;
    i++;
  }
  return { text: text.join(""), mask: mask.join("") };
}

function partsAt(p, from) {
  const out = [];
  let depth = 0;
  let start = from;
  const end = Math.min(p.mask.length, from + 2000);
  for (let i = from; i < end; i++) {
    const c = p.mask[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) { out.push([start, i]); return out; }
      depth--;
    } else if (c === "," && depth === 0) { out.push([start, i]); start = i + 1; }
  }
  return out;
}

function valueOf(p, from, to, ctx, depth) {
  while (from < to && /\s/.test(p.text[from])) from++;
  while (to > from && /\s/.test(p.text[to - 1])) to--;
  const expr = p.text.slice(from, to);
  const lit = expr.match(/^(["'`])((?:\\.|(?!\1)[^\\])*)\1$/);
  if (lit) {
    if (lit[1] === "`" && lit[2].includes("${")) return null;
    return lit[2].replace(/\\\\/g, "/");
  }
  if (expr === "process.cwd()") return ".";
  if (expr === "__dirname" || expr === "import.meta.dirname") return ctx.dir || ".";
  const join = expr.match(/^(?:path\s*\.\s*)?(?:posix\s*\.\s*)?(?:join|resolve)\s*\(/);
  if (join && expr.endsWith(")")) {
    const parts = partsAt(p, from + join[0].length).filter(([a, b]) => p.text.slice(a, b).trim());
    const values = parts.map(([a, b]) => valueOf(p, a, b, ctx, depth));
    if (!values.length || values.some((v) => v === null)) return null;
    if (values.some((v) => /^([A-Za-z]:|[\\/])/.test(v))) return null;
    return path.posix.join(...values.map((v) => v.replace(/\\/g, "/")));
  }
  if (/^[A-Za-z_$][\w$]*$/.test(expr) && depth < MAX_CONST_DEPTH) {
    const decl = [...p.mask.matchAll(new RegExp(`\\bconst\\s+${expr.replace(/\$/g, "\\$")}\\s*(?::[^=;\\n]+)?=\\s*`, "g"))];
    if (decl.length !== 1) return null;
    const at = decl[0].index + decl[0][0].length;
    let level = 0;
    let end = at;
    for (; end < p.mask.length; end++) {
      const c = p.mask[end];
      if ("([{".includes(c)) level++;
      else if (")]}".includes(c)) { if (level === 0) break; level--; }
      else if (level === 0 && (c === ";" || c === "\n" || c === ",")) break;
    }
    return valueOf(p, at, end, ctx, depth + 1);
  }
  return null;
}

function relative(value, kind) {
  let v = String(value).replace(/\\/g, "/");
  if (kind === "db") {
    if (v.startsWith(":")) return null;
    v = v.replace(/^file:(?!\/\/)/, "").split("?")[0];
  }
  if (!v || /^([A-Za-z]:|\/|~)/.test(v) || /^[A-Za-z][\w+.-]+:/.test(v)) return null;
  v = path.posix.normalize(v).replace(/^\.\//, "").replace(/\/+$/, "");
  if (!v || v === "." || v === ".." || v.startsWith("../")) return null;
  if (kind !== "file") return v;
  const dir = path.posix.dirname(v);
  return dir === "." ? v : dir;
}

function scanFile(source, relDir, found) {
  const p = prepare(source);
  const ctx = { dir: relDir };
  for (const call of CALLS) {
    call.re.lastIndex = 0;
    let m;
    while ((m = call.re.exec(p.mask))) {
      let span = null;
      if (call.key) {
        const open = m.index + m[0].length;
        for (const [a, b] of partsAt(p, open + 1)) {
          const key = p.text.slice(a, b).match(new RegExp(`^\\s*["']?${call.key}["']?\\s*:`));
          if (key) span = [a + key[0].length, b];
        }
        if (span && call.key === "url" && !/^\s*["'`]file:/.test(p.text.slice(...span))) span = null;
      } else span = partsAt(p, m.index + m[0].length)[0];
      if (!span) continue;
      const value = valueOf(p, span[0], span[1], ctx, 0);
      const rel = value === null ? null : relative(value, call.kind);
      if (rel) found.add(rel);
    }
  }
}

function storagePaths(root) {
  const found = new Set();
  const left = { files: MAX_FILES, entries: MAX_ENTRIES, bytes: MAX_TOTAL_BYTES };
  const walk = (rel) => {
    let entries;
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (left.entries-- <= 0 || left.files <= 0 || left.bytes <= 0) return;
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(child); continue; }
      if (!e.isFile() || !CODE_FILE.test(e.name)) continue;
      let source;
      try {
        const file = path.join(root, child);
        const size = fs.statSync(file).size;
        if (size > MAX_FILE_BYTES) continue;
        left.files--;
        left.bytes -= size;
        source = fs.readFileSync(file, "utf8");
      } catch { continue; }
      scanFile(source, rel, found);
    }
  };
  for (const dir of CODE_DIRS) {
    let top;
    try { top = fs.lstatSync(path.join(root, dir)); } catch { continue; }
    if (top.isDirectory()) walk(dir);
  }
  return [...found].sort();
}

module.exports = { storagePaths };
