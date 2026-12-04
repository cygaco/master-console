#!/usr/bin/env node
const { PATHS } = require("./hooks/lib/paths");
const fs = require("fs");

const arg = process.argv[2];
if (!arg) {
  console.error("usage: node scripts/append-trace.js '<json>'");
  process.exit(1);
}
let entry;
try {
  entry = JSON.parse(arg);
} catch (e) {
  console.error("invalid JSON:", e.message);
  process.exit(1);
}
if (entry && typeof entry === "object" && !Array.isArray(entry) && entry.ts === undefined) entry.ts = new Date().toISOString();
fs.appendFileSync(PATHS.tracesFile, JSON.stringify(entry) + "\n");
console.log(`appended trace ${entry.id ?? "?"} to ${PATHS.tracesFile}`);
