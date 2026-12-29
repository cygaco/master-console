"use strict";
const fs = require("fs");
const path = require("path");

const INSTALL_RECORD_REL = ".claude/framework-installed.json";

const NEVER_WRITTEN_BY_EARLY_INSTALLERS = Object.freeze(["AGENT-STRUCTURE.md", "ANTIGRAVITY.md", "CODEX.md"]);

function readPriorRecord(root) {
  try {
    const file = path.join(root, ...INSTALL_RECORD_REL.split("/"));
    if (!fs.lstatSync(file).isFile()) return null;
    const record = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    return record.installInProgress ? null : record;
  } catch {
    return null;
  }
}

function readTrustedRecord(root) {
  const record = readPriorRecord(root);
  if (!record) return null;
  if (typeof record.installId !== "string" || !record.installId) return null;
  return Array.isArray(record.assets) ? record : null;
}

module.exports = { readTrustedRecord, readPriorRecord, INSTALL_RECORD_REL, NEVER_WRITTEN_BY_EARLY_INSTALLERS };
