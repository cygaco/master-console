"use strict";
const fs = require("fs");
const path = require("path");

function plainAndInside(dir, file) {
  const dotClaude = path.dirname(file);
  if (fs.lstatSync(dotClaude).isSymbolicLink()) return false;
  if (fs.lstatSync(file).isSymbolicLink()) return false;
  const rel = path.relative(fs.realpathSync(dir), fs.realpathSync(file));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function hasDuplicateKey(text) {
  const stack = [];
  let i = 0, key = null, dup = false;
  const keyAt = (k) => {
    const top = stack[stack.length - 1];
    if (top.seen.has(k)) { if (top.path === "" || (top.path === "mc" && k === "projectChecks")) dup = true; }
    top.seen.add(k);
  };
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const val = JSON.parse(text.slice(i, j + 1));
      i = j + 1;
      let k = i; while (/\s/.test(text[k] || "")) k++;
      if (text[k] === ":" && stack.length) { keyAt(val); key = val; }
      continue;
    }
    if (c === "{") {
      const p = stack.length === 0 ? "" : (stack.length === 1 && key === "mc" ? "mc" : "other");
      stack.push({ path: p, seen: new Set() });
    } else if (c === "}") stack.pop();
    else if (c === "[") stack.push({ path: "other", seen: new Set() });
    else if (c === "]") stack.pop();
    i++;
  }
  return dup;
}

const inProgress = (record) => record.installInProgress !== undefined;

function finishedInstallId(file) {
  if (!fs.lstatSync(file).isFile()) return "";
  const record = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (!record || typeof record !== "object" || Array.isArray(record)) return "";
  if (inProgress(record)) return "";
  return typeof record.installId === "string" ? record.installId : "";
}

function projectChecksAllowed(projectDir) {
  try {
    const dir = projectDir || process.env.CLAUDE_PROJECT_DIR || process.cwd();
    const file = path.join(dir, ".claude", "manifest.json");
    if (!plainAndInside(dir, file)) return false;
    const installId = finishedInstallId(path.join(dir, ".claude", "framework-installed.json"));
    if (!installId) return false;
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file)).replace(/^﻿/, "");
    const man = JSON.parse(text);
    if (hasDuplicateKey(text)) return false;
    if (!man || typeof man !== "object" || Array.isArray(man)) return false;
    if (!man.mc || typeof man.mc !== "object" || Array.isArray(man.mc)) return false;
    return man.mc.projectChecks === true && man.mc.projectChecksInstallId === installId;
  } catch {
    return false;
  }
}

module.exports = { projectChecksAllowed };
