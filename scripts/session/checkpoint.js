#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const { query } = require("../hooks/lib/logger");
const { refuseWrite } = require("../hooks/lib/project-path");

const PROJECT = path.resolve(process.cwd());
const t = (e) => new Date(e.ts).toISOString().slice(0, 19);
const prompts = query({ cat: "prompt", limit: 30 }).map(
  (e) => "[" + t(e) + "] " + String((e.data && e.data.stripped) || "").slice(0, 200),
);
const tools = query({ cat: "tool", limit: 10 }).map((e) =>
  (t(e) + " " + ((e.data && e.data.tool) || "?") + " " + (e.data && e.data.success ? "ok" : "ERR") + " " + ((e.data && e.data.file) || "")).trim(),
);
const CHECKPOINT = path.join(".claude", "runtime", ".session-checkpoint.json");
const TIMER = path.join(".claude", ".last-checkpoint");
for (const rel of [CHECKPOINT, TIMER]) {
  const refusal = refuseWrite(rel, PROJECT, "checkpoint file");
  if (refusal) {
    process.stderr.write(refusal + "\n");
    process.exit(2);
  }
}
const runtime = path.join(PROJECT, ".claude", "runtime");
fs.mkdirSync(runtime, { recursive: true });
const ts = new Date().toISOString();
fs.writeFileSync(
  path.join(runtime, ".session-checkpoint.json"),
  JSON.stringify({ timestamp: ts, reason: "manual", promptLog: prompts.join("\n"), recentTools: tools }, null, 2),
);
fs.writeFileSync(path.join(PROJECT, ".claude", ".last-checkpoint"), String(Date.now()));
console.log("Checkpoint saved at " + ts + " | prompts " + prompts.length + " | tool calls " + tools.length);
