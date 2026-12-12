"use strict";
const fs = require("fs");
const path = require("path");
const { contentHash } = require("./content-hash");

const CAPSULE_FILES = ["release.json", "framework-manifest.json", "checksums.json"];
const HEX40 = /(?<![0-9a-fA-F])[0-9a-fA-F]{40}(?![0-9a-fA-F])/;

function scriptsOf(command) {
  const out = [];
  const re = /(?:^|\s)((?:[\w.-]+\/)*[\w.-]+\.js)(?=\s|$)/g;
  let m;
  while ((m = re.exec(String(command))) !== null) out.push(m[1]);
  return out;
}

const HEX_RUN = /(?<![0-9a-fA-F])[0-9a-fA-F]{7,40}(?![0-9a-fA-F])/g;
function hexRunsOf(value, label) {
  const out = [];
  const scan = (text, where) => { for (const m of String(text).match(HEX_RUN) || []) out.push({ run: m, where }); };
  const walk = (v, where) => {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${where}[${i}]`)); return; }
    if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) { scan(k, `a key of ${where}`); walk(x, `${where}.${k}`); }
      return;
    }
    if (typeof v === "string") scan(v, where);
  };
  walk(value, label);
  return out;
}

const LONG_HEX_RUN = /(?<![0-9a-fA-F])[0-9a-fA-F]{41,}(?![0-9a-fA-F])/;
function longHexWhere(value, label) {
  const out = [];
  const walk = (v, where) => {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${where}[${i}]`)); return; }
    if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) { if (LONG_HEX_RUN.test(k)) out.push(`a key of ${where}`); walk(x, `${where}.${k}`); }
      return;
    }
    if (typeof v === "string" && LONG_HEX_RUN.test(v)) out.push(where);
  };
  walk(value, label);
  return out;
}

function refusesBatchLine(run, line) {
  if (typeof line !== "string" || line === "") return true;
  if (line === `${run} missing`) return false;
  if (line === `${run} ambiguous`) return true;
  const m = /^[0-9a-f]{40,64} (commit|blob|tree|tag) \d+$/.exec(line);
  if (!m) return true;
  return m[1] === "commit";
}

function migrationFile(m) {
  if (typeof m === "string") return m;
  return m && typeof m.file === "string" ? m.file : null;
}

function readJson(file, problems, label) {
  try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")); }
  catch (_) { problems.push(`${label} is missing or is not valid JSON`); return null; }
}

function walkValues(v, visit) {
  if (Array.isArray(v)) { for (const x of v) walkValues(x, visit); return; }
  if (v && typeof v === "object") { for (const x of Object.values(v)) walkValues(x, visit); return; }
  visit(v);
}

function validatePublicCapsule(dir) {
  const problems = [];
  const folder = path.basename(path.resolve(dir));
  const root = path.resolve(dir, "..", "..", "..");

  const rel = readJson(path.join(dir, "release.json"), problems, "release.json");
  if (rel) {
    if (rel.version !== folder) problems.push("release.json version does not equal the capsule folder name");
    if (!Array.isArray(rel.migrations)) problems.push("release.json migrations is not an array");
    if (!Array.isArray(rel.postUpdateChecks)) problems.push("release.json postUpdateChecks is not an array");
    for (const k of ["commit", "sourceCommit"]) {
      if (Object.prototype.hasOwnProperty.call(rel, k) && rel[k] !== null && rel[k] !== undefined && rel[k] !== "") {
        problems.push(`release.json carries a ${k} value`);
      }
    }
    if (Array.isArray(rel.postUpdateChecks)) {
      for (const c of rel.postUpdateChecks) {
        if (typeof c === "string" && scriptsOf(c).length === 0) problems.push("a post-update check names no script");
        for (const s of scriptsOf(c)) {
          if (!fs.existsSync(path.join(root, ...s.split("/")))) problems.push(`a post-update check runs a script that is not in the source: ${s}`);
        }
      }
    }
    if (Array.isArray(rel.migrations)) {
      for (const m of rel.migrations) {
        const f = migrationFile(m);
        if (!f) { problems.push("release.json has a migration entry with no file"); continue; }
        if (!fs.existsSync(path.resolve(dir, f)) && !fs.existsSync(path.resolve(root, f))) problems.push(`a migration file is not in the source: ${f}`);
      }
    }
  }

  const man = readJson(path.join(dir, "framework-manifest.json"), problems, "framework-manifest.json");
  if (man && man.version !== folder) problems.push("framework-manifest.json version does not equal the capsule folder name");

  const sumFile = path.join(dir, "checksums.json");
  if (!fs.existsSync(sumFile)) problems.push("checksums.json is missing");
  else {
    const sums = readJson(sumFile, problems, "checksums.json");
    if (sums) {
      if (sums.version !== folder) problems.push("checksums.json version does not equal the capsule folder name");
      const entries = sums.entries && typeof sums.entries === "object" ? sums.entries : null;
      if (!entries) problems.push("checksums.json has no entries");
      else {
        for (const [name, want] of Object.entries(entries)) {
          const f = path.resolve(dir, name);
          if (!fs.existsSync(f)) { problems.push(`checksums.json lists a file that is not there: ${name}`); continue; }
          if (contentHash(f) !== want) problems.push(`checksums.json does not match the file: ${name}`);
        }
        for (const need of ["release.json", "framework-manifest.json"]) {
          if (!Object.prototype.hasOwnProperty.call(entries, need)) problems.push(`checksums.json does not list ${need}`);
        }
      }
    }
  }

  for (const [name, val] of [["release.json", rel], ["framework-manifest.json", man]]) {
    if (!val) continue;
    let bad = false;
    walkValues(val, (x) => { if (typeof x === "string" && HEX40.test(x)) bad = true; });
    if (bad) problems.push(`${name} carries a 40-character commit-like id`);
  }
  return { ok: problems.length === 0, problems };
}

module.exports = { validatePublicCapsule, scriptsOf, hexRunsOf, longHexWhere, refusesBatchLine, CAPSULE_FILES };
