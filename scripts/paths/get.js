#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const { refuseArg } = require("../hooks/lib/project-path");

const PROJECT = path.resolve(process.env.CLAUDE_PROJECT_DIR || ".");
const args = process.argv.slice(2);

function fail(code, text) {
  process.stderr.write(text + "\n");
  process.exit(code);
}
function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(PROJECT, ".claude", rel), "utf8"));
}

if (args[0] === "--project-path") {
  const name = args[1];
  const flagAt = args.indexOf("--default");
  const fallback = flagAt === -1 ? undefined : args[flagAt + 1];
  if (!name || fallback === undefined) fail(2, "usage: get.js --project-path <name> --default <path>");
  const refusal = refuseArg(name, { kind: "name", flag: "--project-path" });
  if (refusal) fail(2, refusal);
  let paths;
  try {
    paths = readJson("manifest.json").projectPaths;
  } catch {
    fail(1, "manifest.json is missing or unreadable");
  }
  const own = paths && typeof paths === "object" && Object.prototype.hasOwnProperty.call(paths, name);
  console.log((own && paths[name]) || fallback);
} else {
  const key = args[0];
  if (!key || args.length !== 1) fail(2, "usage: get.js <key>");
  const refusal = refuseArg(key, { kind: "name", flag: "key" });
  if (refusal) fail(2, refusal);
  let table;
  try {
    table = readJson("paths.json");
  } catch {
    fail(1, "paths.json is missing or unreadable");
  }
  console.log(table && typeof table === "object" && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);
}
