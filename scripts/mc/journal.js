#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const STOPS = [
  "picking up where you left off at the start of a session (no live snapshot, checkpoint or handoff is written)",
  "the session handoff and recap at the end of a session",
  "event search: your prompts and tool calls are not recorded, so /events:query and /events:tail find nothing new",
  "Beta learning from your prompts (/beta:mine reads the recorded prompts)",
  "the overnight memory clean-up has no new prompts or tool calls to read",
  "the retro reminder at the end of a session",
];
const KEEPS = "The safety checks keep working.";

function manifestPath(project) {
  return path.join(project, ".claude", "manifest.json");
}

function detectStyle(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const m = text.match(/^[ \t]+(?=")/m);
  const indent = m ? (m[0].includes("\t") ? "\t" : m[0].length) : 2;
  return { eol, indent, finalNewline: /\r?\n$/.test(text) };
}

function readState(project) {
  const text = fs.readFileSync(manifestPath(project), "utf8").replace(/^\uFEFF/, "");
  const obj = JSON.parse(text);
  const v = obj && obj.mc && obj.mc.journal;
  return typeof v === "string" && v.trim().toLowerCase() === "off" ? "off" : "on";
}

function setState(project, state) {
  const file = manifestPath(project);
  if (fs.lstatSync(file).isSymbolicLink()) throw new Error(".claude/manifest.json is a link, so it was left untouched");
  const raw = fs.readFileSync(file, "utf8");
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = raw.slice(bom.length);
  const obj = JSON.parse(text);
  const { eol, indent, finalNewline } = detectStyle(text);
  if (obj.mc !== undefined && (obj.mc === null || typeof obj.mc !== "object" || Array.isArray(obj.mc))) {
    throw new Error("the mc setting in .claude/manifest.json is not an object, so it was left untouched");
  }
  if (obj.mc === undefined) obj.mc = {};
  obj.mc.journal = state;
  let out = JSON.stringify(obj, null, indent);
  if (eol === "\r\n") out = out.replace(/\n/g, "\r\n");
  const tmp = path.join(path.dirname(file), `.manifest.json.${crypto.randomBytes(8).toString("hex")}.tmp`);
  let created = false;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    created = true;
    try { fs.writeSync(fd, bom + out + (finalNewline ? eol : "")); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } catch (e) {
    if (created) { try { fs.unlinkSync(tmp); } catch { } }
    throw e;
  }
}

function describe(state) {
  if (state === "off") {
    return ["The journal is off. " + KEEPS, "While it is off these stop:", ...STOPS.map((s) => "- " + s), "Turn it back on with /mc:journal on."].join("\n");
  }
  return "The journal is on. Turn it off with /mc:journal off.";
}

function main(argv, env = process.env) {
  const args = argv.slice();
  let project = env.CLAUDE_PROJECT_DIR || process.cwd();
  const i = args.indexOf("--project");
  if (i !== -1) {
    project = args[i + 1];
    args.splice(i, 2);
  }
  const cmd = (args[0] || "status").toLowerCase();
  if (!["on", "off", "status"].includes(cmd) || !project) {
    console.error("usage: /mc:journal off|on|status");
    return 2;
  }
  try {
    if (cmd !== "status") setState(project, cmd);
    console.log(describe(readState(project)));
    return 0;
  } catch (e) {
    console.error("Could not read or change .claude/manifest.json: " + e.message);
    return 1;
  }
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { main, readState, setState, describe, STOPS };
