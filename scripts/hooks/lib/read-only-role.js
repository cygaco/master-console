"use strict";
const fs = require("fs");
const path = require("path");
const { frontmatterOf } = require("../../checks/consult-roster-no-dispatch");

const WANTED = ["glob", "grep", "read"];
const WIDENS = /^["']?(mcpServers|hooks)["']?[ \t]*:/im;
const MAX_ENTRIES = 5000;
const MAX_BYTES = 1024 * 1024;

const unquote = (s) => s.trim().replace(/^(["'])(.*)\1$/, "$2").trim();

function toolsOf(front) {
  const lines = front.split(/\r?\n/);
  const at = lines.map((l, i) => (/^tools[ \t]*:/.test(l) ? i : -1)).filter((i) => i >= 0);
  if (at.length !== 1) return null;
  const inline = lines[at[0]].replace(/^tools[ \t]*:/, "").trim();
  const below = [];
  for (const line of lines.slice(at[0] + 1)) {
    if (!line.trim() || /^[ \t]*#/.test(line)) continue;
    if (!/^([ \t]|-)/.test(line)) break;
    below.push(line);
  }
  let items;
  if (inline) {
    if (below.length) return null;
    const bracket = inline.match(/^\[([^[\]]*)\]$/);
    items = (bracket ? bracket[1] : inline).split(",");
  } else {
    items = [];
    for (const line of below) {
      const m = line.match(/^[ \t]*-[ \t]+(.+)$/);
      if (!m) return null;
      items.push(m[1]);
    }
  }
  const out = items.map((t) => unquote(t).toLowerCase());
  return out.length && out.every((t) => /^[a-z_]+$/.test(t)) ? out : null;
}

function markdownFiles(dir, out, seen) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    if (e && e.code === "ENOENT") return out;
    throw e;
  }
  const real = fs.realpathSync(dir);
  if (seen.has(real)) return out;
  seen.add(real);
  for (const e of entries) {
    if ((seen.entries = (seen.entries || 0) + 1) > MAX_ENTRIES) throw new Error("too many role files to read");
    const p = path.join(dir, e.name);
    const kind = e.isSymbolicLink() ? fs.statSync(p) : e;
    if (kind.isDirectory()) markdownFiles(p, out, seen);
    else if (/\.md$/i.test(e.name)) out.push(p);
  }
  return out;
}

function isReadOnlyRole(type, { projectDir, homeDir } = {}) {
  const want = String(type || "").trim().toLowerCase();
  const no = (why) => ({ readOnly: false, why });
  if (!want || !projectDir) return no("no role to look up");
  try {
    const dirs = [projectDir, homeDir].filter(Boolean).map((d) => path.join(d, ".claude", "agents"));
    const files = [];
    for (const d of dirs) markdownFiles(d, files, new Set());
    let found = 0;
    for (const file of files) {
      if (fs.statSync(file).size > MAX_BYTES) return no(`a role file is too large to read: ${path.basename(file)}`);
      const raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
      const front = frontmatterOf(raw);
      const names = [...(front || (raw.startsWith("---") ? raw : "")).matchAll(/^name[ \t]*:(.*)$/gm)]
        .map((m) => unquote(m[1].replace(/[ \t]+#.*$/, "")).toLowerCase());
      if (!names.includes(want)) continue;
      found++;
      const where = path.basename(file);
      if (!front) return no(`${where} has no closed frontmatter block`);
      if (WIDENS.test(front)) return no(`${where} adds MCP servers or hooks`);
      const tools = toolsOf(front);
      if (!tools || [...new Set(tools)].sort().join(",") !== WANTED.join(",")) return no(`${where} does not list exactly Read, Grep and Glob`);
    }
    if (!found) return no("no role file has this name");
    return { readOnly: true, why: `every role file named ${want} lists only Read, Grep and Glob` };
  } catch (e) {
    return no(`the role files could not be read: ${String((e && e.message) || e).slice(0, 120)}`);
  }
}

module.exports = { isReadOnlyRole, toolsOf };
