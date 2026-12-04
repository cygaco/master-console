"use strict";
const { spawnTool } = require("../hooks/lib/tool-path");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { writeViaTemp } = require("../mc/lib/write-via-temp");

const MC_IGNORE = Object.freeze({
  line: ".mc/",
  equivalents: Object.freeze([".mc", ".mc/"]),
  comment: "# Master Console local state (never committed)",
});

function gitEnv() {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) {
    delete env[k];
  }
  return env;
}

function git(root, args, input) {
  return spawnTool("git", ["-C", root, ...args], {
    input,
    encoding: "utf8",
    env: gitEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
}

function isGitWorkTree(root) {
  const r = git(root, ["rev-parse", "--is-inside-work-tree"]);
  return r.status === 0 && r.stdout.trim() === "true";
}

function refuseLinkOut(root, file) {
  let st;
  try {
    st = fs.lstatSync(file);
  } catch {
    return;
  }
  if (!st.isSymbolicLink()) return;
  const canon = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
  let real;
  try {
    real = fs.realpathSync.native(file);
  } catch (e) {
    throw new Error(`.gitignore goes through a link that does not resolve (${e.code}) — not written through the link`);
  }
  const rel = path.relative(canon(fs.realpathSync.native(root)), canon(real));
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`.gitignore resolves outside the project (${real}) — not written through the link`);
  }
}

function ensureGitignoreLine(root, { line, equivalents = [line], comment = null }) {
  const file = path.join(root, ".gitignore");
  refuseLinkOut(root, file);
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const present = current
    .replace(/^﻿/, "")
    .split("\n")
    .some((l) => equivalents.includes(l.trimEnd()));
  if (present) return { updated: false };
  const eol = current.includes("\r\n") ? "\r\n" : "\n";
  let block = "";
  if (current) block += (current.endsWith("\n") ? "" : eol) + eol;
  if (comment) block += comment + eol;
  block += line + eol;
  fs.appendFileSync(file, block, "utf8");
  return { updated: true };
}

function decodeUtf8Strict(bytes) {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

const LF = String.fromCharCode(10);
const CRLF = String.fromCharCode(13, 10);
const BOM_CHAR = String.fromCharCode(0xfeff);

function findMarkerLines(text, start, end) {
  const starts = [];
  const ends = [];
  let pos = 0;
  while (pos <= text.length) {
    let nl = text.indexOf(LF, pos);
    if (nl < 0) nl = text.length;
    let to = nl;
    if (to > pos && text.charCodeAt(to - 1) === 13) to--;
    const line = text.slice(pos, to).trimEnd();
    if (line === start) starts.push({ from: pos, to });
    else if (line === end) ends.push({ from: pos, to });
    pos = nl + 1;
  }
  if (!starts.length && !ends.length) return { start: null, end: null };
  if (starts.length > 1) return { problem: ".gitignore has more than one block start line" };
  if (ends.length > 1) return { problem: ".gitignore has more than one block end line" };
  if (!starts.length) return { problem: ".gitignore has a block end line but no block start line" };
  if (!ends.length) return { problem: ".gitignore has the block start but no block end" };
  if (ends[0].from < starts[0].from) return { problem: ".gitignore has the block end line before the block start line" };
  return { start: starts[0], end: ends[0] };
}

function ensureManagedBlock(root, { start, end, lines }, { check = false } = {}) {
  const file = path.join(root, ".gitignore");
  try {
    refuseLinkOut(root, file);
  } catch (e) {
    return { status: "not-written", reason: e.message };
  }
  let bytes = null;
  try {
    bytes = fs.readFileSync(file);
  } catch (e) {
    if (e.code !== "ENOENT") return { status: "not-written", reason: `.gitignore could not be read (${e.code})` };
  }
  let bom = "";
  let current = "";
  if (bytes) {
    const decoded = decodeUtf8Strict(bytes);
    if (decoded === null) return { status: "not-written", reason: ".gitignore is not UTF-8 text" };
    bom = decoded.charCodeAt(0) === 0xfeff ? BOM_CHAR : "";
    current = decoded.slice(bom.length);
  }
  const eol = current.includes(CRLF) ? CRLF : LF;
  const block = [start, ...lines, end].join(eol);
  let next;
  let status;
  const found = findMarkerLines(current, start, end);
  if (found.problem) return { status: "not-written", reason: found.problem };
  if (found.start) {
    next = current.slice(0, found.start.from) + block + current.slice(found.end.to);
    status = "updated";
  } else {
    const sep = !current ? "" : current.endsWith(LF) ? eol : eol + eol;
    next = current + sep + block + eol;
    status = "added";
  }
  if (next === current) return { status: "current" };
  if (check) return { status };
  try {
    writeViaTemp(file, Buffer.from(bom + next, "utf8"));
  } catch (e) {
    return { status: "not-written", reason: `.gitignore could not be written (${e.code})` };
  }
  return { status };
}

function ensureMcIgnored(root) {
  return ensureGitignoreLine(root, MC_IGNORE);
}

module.exports = { MC_IGNORE, git, gitEnv, isGitWorkTree, ensureGitignoreLine, ensureManagedBlock, ensureMcIgnored };
