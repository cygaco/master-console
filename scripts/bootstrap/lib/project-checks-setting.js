"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { setMcBoolean, setMcString, removeMcKey } = require("../../mc/json-text-edit");
const { readTrustedRecord } = require("../../mc/lib/install-record");

const STAMP_KEY = "projectChecksInstallId";

function writeAll(fd, buf) {
  let off = 0;
  while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
}

function linkProblem(project, file) {
  const dotClaude = path.dirname(file);
  let st;
  try { st = fs.lstatSync(dotClaude); } catch { return ""; }
  if (st.isSymbolicLink()) return ".claude is a link";
  let fst;
  try { fst = fs.lstatSync(file); } catch { return ""; }
  if (fst.isSymbolicLink()) return ".claude/manifest.json is a link";
  const realRoot = fs.realpathSync(project);
  const real = fs.realpathSync(file);
  const rel = path.relative(realRoot, real);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return ".claude/manifest.json is outside the project";
  return "";
}

function setProjectChecks(project, value) {
  if (typeof value !== "boolean") return { ok: false, message: "the project-checks answer must be yes or no" };
  const file = path.join(project, ".claude", "manifest.json");
  try {
    try { fs.lstatSync(file); } catch (e) {
      if (e.code === "ENOENT") return { ok: false, missing: true, message: ".claude/manifest.json does not exist yet" };
      throw e;
    }
    const problem = linkProblem(project, file);
    if (problem) return { ok: false, message: `${problem}, so it was left untouched` };
    if (!fs.lstatSync(file).isFile()) return { ok: false, message: ".claude/manifest.json is not a plain file, so it was left untouched" };
    const raw = fs.readFileSync(file, "utf8");
    const record = value ? readTrustedRecord(project) : null;
    if (value && !record) {
      return { ok: false, message: "there is no finished install record with an install id in this project, so project checks were not turned on; update or install Master Console here, then run this again" };
    }
    let next;
    try {
      next = setMcBoolean(raw, "projectChecks", value);
      if (next !== null) next = value ? setMcString(next, STAMP_KEY, record.installId) : removeMcKey(next, STAMP_KEY);
    } catch (e) {
      if (/more than once/.test(e.message)) return { ok: false, message: `${e.message.replace(/^the setting/, ".claude/manifest.json: the setting")}` };
      throw e;
    }
    if (next === null) return { ok: false, message: "the settings in .claude/manifest.json are not in the expected shape, so it was left untouched" };
    const bytes = Buffer.from(next, "utf8");
    const tmp = path.join(path.dirname(file), `.manifest.json.${crypto.randomBytes(8).toString("hex")}.tmp`);
    let created = false;
    try {
      const fd = fs.openSync(tmp, "wx", 0o600);
      created = true;
      try { writeAll(fd, bytes); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, file);
    } catch (e) {
      if (created) { try { fs.unlinkSync(tmp); } catch { } }
      throw e;
    }
    return { ok: true, value };
  } catch (e) {
    return { ok: false, message: `could not change .claude/manifest.json: ${e.message}` };
  }
}

module.exports = { setProjectChecks, linkProblem, STAMP_KEY };
