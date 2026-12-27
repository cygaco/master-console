"use strict";
const fs = require("fs");
const path = require("path");

const CACHE_SCHEMA = "mc/agy-models-cache/v1";
const CACHE_MAX_BYTES = 64 * 1024;
const FRESH_MS = 24 * 60 * 60 * 1000;
const RETRY_AFTER_FAILURE_MS = 10 * 60 * 1000;
const LIST_TIMEOUT_MS = 15000;
const ROW_ID = /^[a-z0-9][a-z0-9._-]*$/;

function parseList(stdout) {
  const rows = [];
  let dropped = 0;
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const parts = line.split("\t");
    if (parts.length < 2) continue;
    const id = parts[0].trim();
    const displayName = parts.slice(1).join("\t").trim();
    if (ROW_ID.test(id) && displayName) rows.push({ id, displayName });
    else dropped++;
  }
  return { rows, dropped };
}

function cleanRows(rows) {
  const shape = require("./catalog").AGY_DISPLAY_SHAPE;
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r && typeof r.id === "string" && ROW_ID.test(r.id) && typeof r.displayName === "string" && shape.test(r.displayName))
    .map((r) => ({ id: r.id, displayName: r.displayName }));
}

function cacheFileOf(opts) {
  if (opts.cacheFile) return path.resolve(opts.cacheFile);
  return path.resolve(require("../hooks/lib/paths").PATHS.runtime, "agy-models.json");
}

const READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0);

function reachedDirectly(folder) {
  const parts = [folder];
  while (path.dirname(parts[0]) !== parts[0]) parts.unshift(path.dirname(parts[0]));
  for (const part of parts) {
    let st;
    try {
      st = fs.lstatSync(part);
    } catch (e) {
      return e.code === "ENOENT";
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
  }
  return true;
}

function readCache(file) {
  let fd = null;
  try {
    if (!reachedDirectly(path.dirname(file))) return null;
    if (!fs.lstatSync(file).isFile()) return null;
    fd = fs.openSync(file, READ_FLAGS);
    if (!fs.fstatSync(fd).isFile()) return null;
    const buf = Buffer.alloc(CACHE_MAX_BYTES + 1);
    let size = 0;
    while (size < buf.length) {
      const n = fs.readSync(fd, buf, size, buf.length - size, null);
      if (n === 0) break;
      size += n;
    }
    if (size > CACHE_MAX_BYTES) return null;
    const doc = JSON.parse(buf.toString("utf8", 0, size));
    if (!doc || doc.schema !== CACHE_SCHEMA || !Array.isArray(doc.rows)) return null;
    return { ...doc, rows: cleanRows(doc.rows) };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { }
    }
  }
}

function containedTarget(file) {
  const folder = path.dirname(file);
  if (!reachedDirectly(folder)) return false;
  fs.mkdirSync(folder, { recursive: true });
  if (!reachedDirectly(folder)) return false;
  try {
    return fs.lstatSync(file).isFile();
  } catch (e) {
    return e.code === "ENOENT";
  }
}

const tempName = (file) => `${file}.${process.pid}.${Date.now()}.tmp`;

function writeCache(file, doc) {
  const temp = tempName(file);
  try {
    if (!containedTarget(file)) return false;
    fs.writeFileSync(temp, JSON.stringify(doc) + "\n", { encoding: "utf8", flag: "wx" });
    fs.renameSync(temp, file);
    return true;
  } catch {
    try { fs.rmSync(temp, { force: true }); } catch { }
    return false;
  }
}

function markable(file) {
  const temp = tempName(file);
  try {
    fs.accessSync(file, fs.constants.W_OK);
    fs.writeFileSync(temp, "", { flag: "wx" });
    fs.rmSync(temp, { force: true });
    return true;
  } catch {
    try { fs.rmSync(temp, { force: true }); } catch { }
    return false;
  }
}

function defaultToolStat() {
  const tool = require("./safe-spawn").resolveTool("agy");
  if (!tool.ok) return null;
  const st = fs.statSync(tool.path);
  return { path: tool.path, size: st.size, mtimeMs: st.mtimeMs };
}

function defaultFetch() {
  require("./agy-start-slot").takeAgyStartSlot();
  const r = require("./safe-spawn").safeSpawnSync("agy", ["models"], { timeoutMs: LIST_TIMEOUT_MS, env: process.env });
  if (!r || !r.ok) throw new Error(`\`agy models\` gave no listing (${(r && r.reason) || "no result"})`);
  return parseList(r.stdout);
}

const sameTool = (a, b) => !!a && !!b && a.path === b.path && a.size === b.size && a.mtimeMs === b.mtimeMs;
const within = (then, now, ms) => typeof then === "number" && now - then >= 0 && now - then < ms;
const oldRows = (cache, tool, file) =>
  cache && !cache.staleMarked && cache.rows.length && sameTool(cache.tool, tool) && markable(file) ? cache.rows : [];

function servedList(opts = {}) {
  let cache = null;
  let tool = null;
  let file = null;
  try {
    const now = typeof opts.now === "function" ? opts.now() : typeof opts.now === "number" ? opts.now : Date.now();
    file = cacheFileOf(opts);
    cache = readCache(file);
    try {
      tool = (opts.toolStat || defaultToolStat)() || null;
    } catch {
      tool = null;
    }
    const saved = cache && within(cache.fetchedAt, now, FRESH_MS) ? oldRows(cache, tool, file) : [];
    if (saved.length && (!opts.wantId || saved.some((r) => r.id === opts.wantId))) {
      return { rows: saved, source: "fresh", note: "" };
    }

    const old = (why) => {
      const kept = oldRows(cache, tool, file);
      return kept.length
        ? { rows: kept, source: "stale", note: `${why}; the last list is used` }
        : { rows: [], source: "none", note: `${why}; no usable earlier list` };
    };
    if (cache && within(cache.lastFailureAt, now, RETRY_AFTER_FAILURE_MS)) {
      return old("the model listing failed less than 10 minutes ago");
    }

    let rows = [];
    let why = "the model listing gave no rows";
    try {
      const got = (opts.fetch || defaultFetch)();
      rows = cleanRows(got && got.rows);
    } catch (e) {
      why = `the model listing failed: ${(e && e.message) || "error"}`;
    }
    if (rows.length) {
      writeCache(file, { schema: CACHE_SCHEMA, fetchedAt: now, tool, rows, lastFailureAt: null, staleMarked: false });
      return { rows, source: "fetched", note: "" };
    }
    writeCache(file, {
      schema: CACHE_SCHEMA,
      fetchedAt: cache ? cache.fetchedAt : null,
      tool: cache ? cache.tool : null,
      rows: cache ? cache.rows : [],
      lastFailureAt: now,
      staleMarked: !!(cache && cache.staleMarked),
    });
    return old(why);
  } catch (e) {
    const rows = oldRows(cache, tool, file);
    return { rows, source: rows.length ? "stale" : "none", note: `the model list could not be read: ${(e && e.message) || "error"}` };
  }
}

function markStale(opts = {}) {
  try {
    const file = cacheFileOf(opts);
    const cache = readCache(file);
    if (cache && !writeCache(file, { ...cache, staleMarked: true }) && reachedDirectly(path.dirname(file))) {
      fs.rmSync(file, { force: true });
    }
  } catch {
  }
}

module.exports = { parseList, servedList, markStale, CACHE_SCHEMA, CACHE_MAX_BYTES, LIST_TIMEOUT_MS };
