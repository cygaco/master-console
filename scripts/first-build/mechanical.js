"use strict";
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const safefs = require("../hooks/lib/plain/safefs");
const { storagePaths } = require("../hooks/lib/storage-paths");
const { spawnTool } = require("../hooks/lib/tool-path");

const MAX_FILES = 2000;
const MAX_BYTES = 512 * 1024;
const MAX_HITS = 20;
const CODE_FILE = /\.(tsx|jsx|ts|js|mjs|cjs)$/i;
const SRC_FILE = /\.(tsx|jsx|ts|js|mjs|cjs|css|mdx?)$/i;

function readIn(root, rel, max = MAX_BYTES) {
  try { safefs.assertInside(root, rel); return safefs.readCapped(path.join(root, rel), max); } catch { return null; }
}

function srcFiles(root) {
  const out = [];
  try { safefs.assertInside(root, "src", "dir"); } catch { return out; }
  (function walk(rel) {
    let ents = [];
    try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length >= MAX_FILES) return;
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== "node_modules" && e.name !== ".next") walk(child); } else if (e.isFile() && SRC_FILE.test(e.name)) out.push(child);
    }
  })("src");
  return out.sort();
}

const listed = (items) => items.slice(0, MAX_HITS).join(", ") + (items.length > MAX_HITS ? `, and ${items.length - MAX_HITS} more` : "");

function tokenLines(root, files) {
  const direction = readIn(root, "_requirements/01-design-system/DIRECTION.md");
  if (direction === null) return ["tokens defined: not measured (no direction file)", "tokens used: not measured (no direction file)"];
  const names = [...new Set(direction.match(/(?<![\w-])--[A-Za-z][A-Za-z0-9-]*[A-Za-z0-9]/g) || [])];
  if (!names.length) return ["tokens defined: not measured (the direction file names no token)", "tokens used: not measured (the direction file names no token)"];
  const css = (readIn(root, "src/app/globals.css") || "").replace(/\/\*[\s\S]*?\*\//g, " ");
  const defined = names.filter((n) => new RegExp(`(?<![\\w-])${n}\\s*:`).test(css));
  const others = files.filter((f) => f !== "src/app/globals.css").map((f) => readIn(root, f) || "");
  const unused = defined.filter((n) => { const re = new RegExp(`(?<![\\w-])${n}(?![\\w-])`); return !others.some((t) => re.test(t)); });
  const absent = names.filter((n) => !defined.includes(n));
  return [
    `tokens defined: ${absent.length ? `named in the direction and not in src/app/globals.css: ${listed(absent)}` : `all ${names.length} names in the direction are in src/app/globals.css`}`,
    `tokens used: ${unused.length ? `defined and not referenced by name elsewhere under src/ (utility class names are not counted): ${listed(unused)}` : `each of the ${defined.length} defined names is referenced by name elsewhere under src/`}`,
  ];
}

function svgLine(root) {
  const isFile = (rel) => { try { safefs.assertInside(root, rel); return fs.lstatSync(path.join(root, rel)).isFile(); } catch { return false; } };
  for (const rel of ["src/app/icon.svg", "app/icon.svg"]) if (isFile(rel)) return `SVG mark: found ${rel}`;
  for (const dir of ["src/app", "app"]) {
    for (const ext of ["tsx", "jsx", "js"]) {
      const text = readIn(root, `${dir}/layout.${ext}`);
      if (text === null) continue;
      for (const m of text.matchAll(/["'`]([^"'`\n]+\.svg)["'`]/g)) {
        const ref = m[1];
        const rel = ref.startsWith("@/") ? `src/${ref.slice(2)}`
          : ref.startsWith("/") ? `public${ref}`
          : path.posix.normalize(`${dir}/${ref}`);
        if (!rel.startsWith("..") && isFile(rel)) return `SVG mark: found ${rel}`;
      }
    }
  }
  return "SVG mark: not found (no app/icon.svg, and the root layout names no .svg file that is there)";
}

function tapLine(results) {
  const phone = (results || []).filter((r) => r.width === "phone" && typeof r.smallTargets === "number");
  if (!phone.length) return "tap targets under 44 by 44 px at phone width: not measured";
  return `tap targets under 44 by 44 px at phone width: ${phone.reduce((a, r) => a + r.smallTargets, 0)}`;
}

function get(url) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    let req = null;
    const timer = setTimeout(() => { if (req) req.destroy(); finish(null); }, 5000);
    try {
      req = http.get(url, { agent: false }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (d) => { if (body.length < 1024 * 1024) body += d; });
        res.on("end", () => finish({ status: res.statusCode, headers: res.headers, body }));
        res.on("error", () => finish(null));
      });
      req.on("error", () => finish(null));
    } catch { finish(null); }
  });
}

async function probeServer(url) {
  const home = await get(`${url}/`);
  if (!home) return null;
  const [pricing, robots, sitemap] = await Promise.all([get(`${url}/pricing`), get(`${url}/robots.txt`), get(`${url}/sitemap.xml`)]);
  return { home, pricing, robots, sitemap };
}

function serverLines(served) {
  const fixed = "not checked mechanically: the strength meter, the honest upgrade path";
  if (!served) return ["server answers: not measured (no local server answered at /)", fixed];
  const { home } = served;
  const answers = (r) => (r ? `${r.status >= 200 && r.status < 300 ? "yes" : "no"} (status ${r.status})` : "no (no answer)");
  const html = String(home.body || "").replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const body = (html.match(/<body\b[^>]*>([\s\S]*)/i) || [null, html])[1];
  const words = /\p{L}{2,}/u.test(body.replace(/<[^>]*>/g, " ").replace(/&[#a-z0-9]+;/gi, " "));
  return [
    `server-rendered words at /: ${home.status < 300 && words ? "yes" : "no"}`,
    `/pricing answers: ${answers(served.pricing)}`,
    `/robots.txt answers: ${answers(served.robots)}`,
    `/sitemap.xml answers: ${answers(served.sitemap)}`,
    `og tags in the HTML of /: ${/<meta\b[^>]*property=["']og:/i.test(html) ? "found" : "none found"}`,
    `canonical link in the HTML of /: ${/<link\b[^>]*rel=["']canonical["']/i.test(html) ? "found" : "not found"}`,
    `x-powered-by header: ${home.headers["x-powered-by"] ? "present" : "not sent"}`,
    fixed,
  ];
}

function splitSource(src) {
  const mask = src.split("");
  const strings = [];
  const n = src.length;
  const blank = (from, to) => { for (let k = from; k < to; k++) if (mask[k] !== "\n") mask[k] = " "; };
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === "/" && (src[i + 1] === "*" || (src[i + 1] === "/" && src[i - 1] !== ":"))) {
      const end = src[i + 1] === "/" ? src.indexOf("\n", i) : src.indexOf("*/", i + 2);
      const stop = end < 0 ? n : src[i + 1] === "/" ? end : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === '"' || c === "`" || (c === "'" && !/[A-Za-z]/.test(src[i - 1] || ""))) {
      let j = i + 1;
      for (; j < n; j++) {
        if (src[j] === "\\") { j++; continue; }
        if (src[j] === c || (src[j] === "\n" && c !== "`")) break;
      }
      if (src[j] === c) {
        strings.push({ at: i + 1, text: src.slice(i + 1, j) });
        blank(i + 1, j);
        i = j + 1;
        continue;
      }
    }
    i++;
  }
  return { mask: mask.join(""), strings };
}

function jsxText(mask) {
  const out = [];
  for (const m of mask.matchAll(/(?<=(?<![=\-])>|\})[^<>{}]+(?=<[A-Za-z/>]|\{)/g)) {
    if (/[;=]|&&|\|\|/.test(m[0].replace(/&[#a-z0-9]+;/gi, " "))) continue;
    out.push({ at: m.index, text: m[0] });
  }
  return out;
}

const YOU_OR_W = /^(us(e|er|ed|es|ers|ing|age|ual|able|eful)?(name)?$|uni(t|que|on|vers|form|fied|code|lateral)|util|url|uri$|ui$|uuid|ubiquit|one$|once$|one-|euro)/i;
const SILENT_H = /^(hour|honest|honou?r|heir)/i;
function articleHits(text) {
  const hits = [];
  for (const m of text.matchAll(/(?<![\w'.\-/])(a|an|A|An)[ \t\r\n]+\.?([A-Za-z]+)/g)) {
    if (/^A/.test(m[1]) && !/(^|[.!?:]\s*)$/.test(text.slice(0, m.index))) continue;
    const word = m[2];
    const vowel = SILENT_H.test(word) || (/^[aeiou]/i.test(word) && !YOU_OR_W.test(word));
    if (vowel !== (m[1].length === 2)) hits.push(m.index);
  }
  return hits;
}

const NO_OBJECT = /^\s*(?:\{\s*["'`])?\s*(import|upload|submit|ok|go|continue)\s*(?:["'`]\s*\})?\s*$/i;
function buttonHits(src, mask) {
  const hits = [];
  for (const m of mask.matchAll(/<(button|Button)(?![\w-])/g)) {
    let depth = 0;
    let end = m.index + m[0].length;
    for (; end < mask.length; end++) {
      if (mask[end] === "{") depth++;
      else if (mask[end] === "}") depth--;
      else if (mask[end] === ">" && depth === 0) break;
    }
    if (mask[end - 1] === "/") continue;
    const close = src.indexOf(`</${m[1]}>`, end + 1);
    if (close < 0) continue;
    const label = src.slice(end + 1, close);
    if (NO_OBJECT.test(label)) hits.push(end + 1 + Math.max(0, label.search(/\S/)));
  }
  for (const m of src.matchAll(/<input\b[^<]*?\btype=["'](?:submit|button)["'][^<]*?\/?>/g)) {
    const v = m[0].match(/\bvalue=["']([^"']*)["']/);
    if (v && NO_OBJECT.test(v[1])) hits.push(m.index);
  }
  return hits;
}

function copyLines(root, files) {
  const articles = [];
  const buttons = [];
  for (const f of files) {
    if (!CODE_FILE.test(f)) continue;
    const src = readIn(root, f);
    if (src === null) continue;
    const lineAt = (i) => `${f}:${src.slice(0, i).split("\n").length}`;
    const { mask, strings } = splitSource(src);
    const pieces = strings.concat(/\.(tsx|jsx|js)$/i.test(f) ? jsxText(mask) : []);
    const found = [];
    for (const p of pieces) for (const h of articleHits(p.text)) found.push(p.at + h);
    for (const i of [...new Set(found)].sort((a, b) => a - b)) articles.push(lineAt(i));
    for (const i of buttonHits(src, mask)) buttons.push(lineAt(i));
  }
  const line = (name, hits) => `${name}: ${hits.length}${hits.length ? ` (${listed(hits)})` : ""}`;
  return [line("article (letters only)", articles), line("button names no object", buttons)];
}

function ignoreLines(root) {
  let stored = [];
  try { stored = storagePaths(root); } catch { }
  const env = [".env", ".env.local"];
  const probes = [...env, "probe.db", "probe.sqlite3"];
  for (const s of stored) probes.push(s, `${s}/probe`);
  const res = spawnTool("git", ["-c", "core.fsmonitor=false", "check-ignore", "--no-index", "-z", "--stdin"], {
    cwd: root, input: probes.join("\0") + "\0", encoding: "utf8", timeout: 15000,
  });
  if (res.error || (res.status !== 0 && res.status !== 1)) return ["ignore file: not measured (git could not check it here)"];
  const ignored = new Set(String(res.stdout || "").split("\0").filter(Boolean));
  const name = (s) => s.replace(/[^\x20-\x7e]/g, "?").slice(0, 80);
  const open = stored.filter((s) => !ignored.has(s) && !ignored.has(`${s}/probe`)).map(name).slice(0, MAX_HITS);
  if (env.some((e) => !ignored.has(e))) open.push(".env files");
  if (!ignored.has("probe.db")) open.push("*.db");
  if (!ignored.has("probe.sqlite3")) open.push("*.sqlite*");
  return open.length ? [`places to check: the ignore file does not cover ${open.join(", ")} (not found in the files I read)`] : [];
}

function mechanicalLines(root, { results, served } = {}) {
  const lines = [];
  const add = (label, fn) => {
    try { lines.push(...[].concat(fn())); } catch { lines.push(`${label}: not measured (it could not be read)`); }
  };
  let files = [];
  try { files = srcFiles(root); } catch { }
  add("tokens", () => tokenLines(root, files));
  add("SVG mark", () => svgLine(root));
  add("tap targets", () => tapLine(results));
  add("server answers", () => serverLines(served));
  add("copy check", () => copyLines(root, files));
  add("ignore file", () => ignoreLines(root));
  return lines;
}

module.exports = { mechanicalLines, probeServer, articleHits };
