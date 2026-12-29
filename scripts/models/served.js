#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const sm = require("../hooks/lib/served-model");

const USAGE = "usage: served.js [--session <id>] [--transcripts <folder>] [--json]\n";

function parseArgs(argv) {
  const out = { session: null, transcripts: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if ((a === "--session" || a === "--transcripts") && argv[i + 1] && !argv[i + 1].startsWith("--")) out[a.slice(2)] = argv[++i];
    else return null;
  }
  return out;
}

function fromMeta(transcript) {
  try {
    const meta = JSON.parse(fs.readFileSync(transcript.replace(/\.jsonl$/, ".meta.json"), "utf8"));
    const type = meta.customAgentType || (meta.name ? null : meta.agentType);
    const asked = sm.modelText(meta.model);
    return { type: typeof type === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(type) ? type : null, asked: asked && !/claude-/.test(asked) ? asked : null };
  } catch {
    return { type: null, asked: null };
  }
}

function report({ session, transcripts }) {
  const root = process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, "..", "..");
  const log = sm.readLog(sm.logFile(root));
  let folders = [];
  if (transcripts) {
    const given = path.resolve(transcripts);
    const folder = path.basename(given) === "subagents" ? path.dirname(given) : given;
    session = session || path.basename(folder);
    folders = [path.join(folder, "subagents")];
  } else {
    session = session || log.map((r) => r.session_id).filter(Boolean).pop() || null;
    folders = sm.sessionFolders(session).map((f) => path.join(f, "subagents"));
  }

  const helpers = new Map();
  const at = (id) => {
    if (!helpers.has(id)) helpers.set(id, { helper_id: id, type: null, asked: null, pinned: null, logged: sm.UNKNOWN, transcript: [] });
    return helpers.get(id);
  };
  for (const row of log) {
    if (row.session_id !== session) continue;
    const h = at(row.helper_id || `(no id, ${row.time || "-"})`);
    h.type = row.type || h.type;
    h.asked = sm.modelText(row.asked) || h.asked;
    h.pinned = sm.modelText(row.named) || h.pinned;
    if (sm.servedList(row.served).length) h.logged = row.served;
  }
  for (const folder of folders) {
    for (const t of sm.transcriptsIn(folder)) {
      const h = at(sm.helperKey(t.id));
      h.transcript = sm.transcriptModels(t.file);
      const meta = fromMeta(t.file);
      h.type = h.type || meta.type;
      h.asked = h.asked || meta.asked;
    }
  }
  for (const h of helpers.values()) {
    h.pinned = h.pinned || sm.definitionModel(root, h.type) || null;
    const served = sm.modelList([...sm.servedList(h.logged), ...h.transcript.map((m) => m.model)]);
    h.served = served.join(", ") || sm.UNKNOWN;
    const result = sm.compare({ served, named: h.pinned, asked: h.asked });
    h.differs = !!(result && result.differs);
  }
  return { session, helpers: [...helpers.values()] };
}

function text({ session, helpers }) {
  if (!helpers.length) {
    return session
      ? `No helper found for session ${session}: nothing in the log and no transcript.\n`
      : "No helper in the log yet. Give --session <id> or --transcripts <session folder> to read transcripts.\n";
  }
  const lines = [`Session ${session}: ${helpers.length} helper(s), ${helpers.filter((h) => h.differs).length} on another model than meant.`];
  for (const h of helpers) {
    const seen = h.transcript.map((m) => `${m.model} x${m.replies}`).join(", ") || "none read";
    lines.push(
      `${h.differs ? "DIFFERS " : "        "}${h.helper_id}  ${h.type || "(type not known)"}  asked ${h.asked || "-"}  pinned ${h.pinned || "-"}  served ${h.served}` +
        `  (log: ${h.logged}; transcript: ${seen})`,
    );
  }
  return lines.join("\n") + "\n";
}

function main(argv) {
  const args = parseArgs(argv);
  if (!args) {
    process.stderr.write(USAGE);
    return 2;
  }
  const out = report(args);
  process.stdout.write(args.json ? JSON.stringify(out, null, 2) + "\n" : text(out));
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { report };
