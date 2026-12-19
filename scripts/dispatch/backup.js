
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { safeValue } = require("../mc/provider-defaults");
const { readTrustedRecord } = require("../mc/lib/install-record");

const PROJECT_ROOT = process.cwd();
const PREVIEW_MAX = 10;
const NOT_THIS_INSTALL = "These files were not written by this install of Master Console.";
const madeHere = new Map();
const BACKUP_DIR = path.join(
  PROJECT_ROOT,
  ".claude",
  "runtime",
  "dispatch-backups",
);
const INDEX_FILE = path.join(BACKUP_DIR, "index.jsonl");
const RING_SIZE = 50;
const NAME_TRIES = 5;
const OLD_PARENT = path.join(PROJECT_ROOT, ".claude", "agents", ".system");
const OLD_BACKUP_DIR = path.join(OLD_PARENT, "dispatch-backups");

function tsId() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function copyFile(src, dst) {
  ensureDir(path.dirname(dst));
  fs.copyFileSync(src, dst);
}

function relPosix(absPath) {
  return path.relative(PROJECT_ROOT, absPath).split(path.sep).join("/");
}

function readIndex(file = INDEX_FILE) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  return raw
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function listFiles(dir, prefix = "", out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    const rel = prefix + e.name;
    if (e.isDirectory()) listFiles(path.join(dir, e.name), `${rel}/`, out);
    else if (!e.isSymbolicLink()) out.push(rel);
  }
  return out;
}

function lstat(p) {
  return fs.lstatSync(p, { throwIfNoEntry: false });
}

function freeId(id, taken) {
  const used = (c) => taken.has(c) || lstat(path.join(BACKUP_DIR, c)) !== undefined;
  if (!used(id)) return id;
  let next = `${id}-moved`;
  for (let n = 2; used(next); n++) next = `${id}-moved-${n}`;
  return next;
}

function renameIntoRing(src, id, taken) {
  ensureDir(BACKUP_DIR);
  for (let tries = 1; ; tries++) {
    const to = freeId(id, taken);
    const dst = path.join(BACKUP_DIR, to);
    try {
      fs.renameSync(src, dst);
      return to;
    } catch (e) {
      if (tries >= NAME_TRIES || !lstat(dst) || !lstat(src)) throw e;
    }
  }
}

function removeIfEmpty(dir) {
  try {
    fs.rmdirSync(dir);
  } catch {
  }
}

function linkOnTheWay() {
  let at = PROJECT_ROOT;
  for (const part of path.relative(PROJECT_ROOT, OLD_BACKUP_DIR).split(path.sep)) {
    at = path.join(at, part);
    const st = lstat(at);
    if (!st) return null;
    if (st.isSymbolicLink()) return at;
  }
  return null;
}

/**
 * Move the backups in the ring's old place, .claude/agents/.system/dispatch-backups/,
 * into the ring. Every role file under .claude/agents/ is loaded as a live agent
 * definition, dot folders included. Safe to repeat; never copies or deletes a
 * backup. Nothing moves if that folder, or one above it inside the project, is a
 * link or junction.
 * Returns { moved: [{ id, to }], failed: [{ id, reason }] }; id "." is the old
 * folder as a whole.
 */
function moveOldBackups() {
  const moved = [];
  const failed = [];
  const stays = (id, reason) => {
    failed.push({ id, reason });
    const [what, rest] =
      id === "." ? ["old backups", "they stay where they are"] : [id, "it stays where it is"];
    console.error(`could not move ${what}: ${reason}; ${rest}`);
  };

  let link;
  try {
    link = linkOnTheWay();
  } catch (e) {
    stays(".", e.message);
    return { moved, failed };
  }
  if (link) {
    if (link.startsWith(OLD_PARENT) || fs.existsSync(OLD_BACKUP_DIR)) {
      stays(".", `${relPosix(link)} is a link or junction`);
    }
    return { moved, failed };
  }

  let entries = [];
  try {
    entries = fs.readdirSync(OLD_BACKUP_DIR, { withFileTypes: true });
  } catch (e) {
    if (e.code !== "ENOENT") stays(".", e.message);
  }
  const oldRows = new Map(readIndex(path.join(OLD_BACKUP_DIR, "index.jsonl")).map((r) => [r.id, r]));
  const taken = new Set(readIndex().map((r) => r.id));
  for (const d of entries) {
    const id = d.name;
    const src = path.join(OLD_BACKUP_DIR, id);
    if (d.isSymbolicLink()) {
      stays(id, "it is a link");
      continue;
    }
    if (!d.isDirectory()) continue;
    const old = oldRows.get(id) || {};
    let changedFiles;
    let to;
    try {
      changedFiles = Array.isArray(old.changedFiles) ? old.changedFiles : listFiles(src);
      to = renameIntoRing(src, id, taken);
    } catch (e) {
      if (fs.existsSync(src)) stays(id, e.message);
      continue;
    }
    taken.add(to);
    const row = {
      id: to,
      ts: old.ts || new Date().toISOString(),
      summary: old.summary || "moved from the old backup folder",
      changedFiles,
      diffSummary: old.diffSummary || null,
      movedFrom: relPosix(src),
    };
    try {
      fs.appendFileSync(INDEX_FILE, JSON.stringify(row) + "\n", "utf8");
      moved.push({ id, to });
    } catch (e) {
      const reason = `moved to ${relPosix(path.join(BACKUP_DIR, to))} but not listed: ${e.message}`;
      failed.push({ id, reason });
      console.error(`old backup ${id} ${reason}`);
    }
  }
  removeIfEmpty(OLD_BACKUP_DIR);
  removeIfEmpty(OLD_PARENT);
  if (moved.length) {
    console.error(
      `moved ${moved.length} old backups out of .claude/agents into .claude/runtime/dispatch-backups`,
    );
  }
  return { moved, failed };
}

function currentInstallId() {
  const record = readTrustedRecord(PROJECT_ROOT);
  return record ? record.installId : null;
}

function fromThisInstall(entry) {
  const id = currentInstallId();
  return id !== null && !!entry && entry.install === id;
}

function ownChange(entry) {
  const made = madeHere.get(entry.id);
  return !!made && made.install === currentInstallId() && made.files === JSON.stringify(entry.changedFiles);
}

function previewLines(entry) {
  const changed = Array.isArray(entry.changedFiles) ? entry.changedFiles : [entry.changedFiles];
  const paths = [...new Set([...changed, ...createdIn(entry)])];
  const lines = paths.slice(0, PREVIEW_MAX).map((p) => safeValue(p));
  if (paths.length > PREVIEW_MAX) lines.push(`and ${paths.length - PREVIEW_MAX} more`);
  lines.push(NOT_THIS_INSTALL);
  return lines;
}

function olderLine(id) {
  return `not restored: backup ${safeValue(id)} was not made since Master Console was last installed or updated here; to restore it anyway, name it with --older-entry`;
}

function createBackup(files, meta) {
  moveOldBackups();
  ensureDir(BACKUP_DIR);
  const id = tsId();
  const ts = new Date().toISOString();
  const dest = path.join(BACKUP_DIR, id);
  ensureDir(dest);
  for (const f of files) {
    const rel = relPosix(f);
    const dst = path.join(dest, rel);
    try {
      copyFile(f, dst);
    } catch {
    }
  }
  const entry = {
    id,
    ts,
    summary: meta.summary,
    changedFiles: files.map(relPosix),
    diffSummary: meta.diffSummary || null,
    install: currentInstallId(),
  };
  fs.appendFileSync(INDEX_FILE, JSON.stringify(entry) + "\n", "utf8");
  madeHere.set(id, { install: entry.install, files: JSON.stringify(entry.changedFiles) });
  pruneRing();
  return entry;
}

function listBackups() {
  moveOldBackups();
  const all = readIndex().reverse();
  const movedIn = all
    .filter((e) => e.movedFrom)
    .sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
  return [...all.filter((e) => !e.movedFrom), ...movedIn];
}

function rowRefusal(rel) {
  if (typeof rel !== "string" || !rel) return "is not a path";
  if (path.isAbsolute(rel) || path.win32.isAbsolute(rel) || /^([A-Za-z]:|[\\/])/.test(rel)) return "is an absolute path";
  if (rel.split(/[\\/]+/).includes("..")) return 'has a ".." part';
  return null;
}

function refusedLine(row) {
  return `not restored: ${String(row.rel).replace(/[\x00-\x1f\x7f-\x9f]/g, "?")} (${row.why})`;
}

function createdIn(entry) {
  try {
    const d = JSON.parse(entry.diffSummary);
    return Array.isArray(d.created) ? d.created : [];
  } catch (_) {
    return [];
  }
}

function entryRefusals(entry, root = PROJECT_ROOT) {
  const { safeDestination } = require("../scaffold/app");
  const changed = Array.isArray(entry.changedFiles) ? entry.changedFiles : [entry.changedFiles];
  const refused = [];
  for (const rel of [...changed, ...createdIn(entry)]) {
    let why = rowRefusal(rel);
    if (!why) {
      const dest = safeDestination(root, rel.split(/[\\/]+/).filter((p) => p && p !== ".").join("/"));
      if (!dest.ok) why = dest.why;
    }
    if (why) refused.push({ rel, why });
  }
  return refused;
}

function stopLine([first, ...rest]) {
  const more = rest.length ? `, and ${rest.length} more row${rest.length === 1 ? "" : "s"}` : "";
  const rel = String(first.rel).replace(/[\x00-\x1f\x7f-\x9f]/g, "?");
  return `nothing was undone: the backup entry names ${rel} (${first.why})${more}`;
}

function restoreBackup(id, opts = {}) {
  const entry = listBackups().find((b) => b.id === id);
  if (!entry) throw new Error(`Backup not found: ${id}`);
  if (!fromThisInstall(entry) && !(opts.ownChange === true && ownChange(entry))) {
    if (opts.olderEntry !== true || typeof opts.onPreview !== "function") {
      return { restored: [], refused: [], stopped: olderLine(entry.id) };
    }
    opts.onPreview(previewLines(entry));
  }
  const { safeDestination, ensureDirs } = require("../scaffold/app");
  const src = path.join(BACKUP_DIR, id);
  const restored = [];
  const refused = [];
  for (const rel of entry.changedFiles) {
    const refuse = (why) => refused.push({ rel, why });
    const bad = rowRefusal(rel);
    if (bad) {
      refuse(bad);
      continue;
    }
    const srcFile = path.join(src, rel);
    try {
      fs.statSync(srcFile);
    } catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") refuse(`its backup copy cannot be read (${e.code || "error"})`);
      continue;
    }
    const parts = rel.split(/[\\/]+/).filter((p) => p && p !== ".");
    const dest = safeDestination(PROJECT_ROOT, parts.join("/"));
    if (!dest.ok) {
      refuse(dest.why);
      continue;
    }
    try {
      const folders = parts.slice(0, -1).join("/");
      const blocked = folders ? ensureDirs(PROJECT_ROOT, folders) : null;
      if (blocked) {
        refuse(`a folder on the way to it ${blocked.why}`);
        continue;
      }
      fs.copyFileSync(srcFile, dest.abs);
      restored.push(rel);
    } catch (e) {
      refuse(`could not be written (${e.code || "error"})`);
    }
  }
  return { restored, refused };
}

function notPrunable(id) {
  if (typeof id !== "string" || !id || /[\\/:]/.test(id) || /[. ]$/.test(id)) return "its id is not a plain folder name";
  let st;
  try {
    st = lstat(path.join(BACKUP_DIR, id));
  } catch (e) {
    return `it cannot be checked (${e.code || "error"})`;
  }
  if (!st) return "";
  if (st.isSymbolicLink()) return "it is a link";
  return st.isDirectory() ? null : "it is not a folder";
}

function pruneRing() {
  const rows = readIndex();
  const own = rows.filter((e) => !e.movedFrom);
  if (own.length <= RING_SIZE) return;
  const toPrune = own.slice(0, own.length - RING_SIZE);
  for (const e of toPrune) {
    const why = notPrunable(e.id);
    if (why) console.error(`not pruned: ${String(e.id).replace(/[\x00-\x1f\x7f-\x9f]/g, "?")} (${why})`);
    if (why !== null) continue;
    try {
      fs.rmSync(path.join(BACKUP_DIR, e.id), { recursive: true, force: true });
    } catch {
    }
  }
  const kept = rows.filter((e) => !toPrune.includes(e));
  const body = kept.map((e) => JSON.stringify(e)).join("\n") + "\n";
  fs.writeFileSync(INDEX_FILE, body, "utf8");
}

module.exports = {
  createBackup,
  listBackups,
  restoreBackup,
  refusedLine,
  createdIn,
  entryRefusals,
  stopLine,
  moveOldBackups,
  fromThisInstall,
  olderLine,
  previewLines,
  BACKUP_DIR,
};
