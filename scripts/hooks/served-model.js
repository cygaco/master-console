#!/usr/bin/env node
"use strict";
const path = require("path");

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

function main(raw) {
  const input = JSON.parse(raw);
  if (!isObject(input) || input.tool_name !== "Agent" || !isObject(input.tool_input)) return;
  const sm = require("./lib/served-model");
  const { safe } = sm;
  const root = process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, "..", "..");
  const asked = sm.modelText(input.tool_input.model);
  const type = safe(input.tool_input.subagent_type);
  const response = isObject(input.tool_response) ? input.tool_response : {};
  const used = Array.isArray(response.modelsUsed) ? response.modelsUsed : [];
  const served = sm.modelList([...(response.resolvedModel == null ? [] : [response.resolvedModel]), ...used].filter((m) => m !== "<synthetic>"));
  const found = sm.definitionModel(root, type);
  const named = found || null;
  const row = {
    time: new Date().toISOString(),
    session_id: safe(input.session_id),
    helper_id: sm.helperKey(response.agentId || response.agent_id),
    type,
    asked,
    named,
    served: served.join(", ") || sm.UNKNOWN,
    source: served.length ? "agent result" : "none",
  };
  sm.appendLog(root, row);

  if (found === undefined) return;
  const result = sm.compare({ served, named, asked });
  if (!result || !result.differs) return;
  const who = type || "A helper";
  const meant = result.short
    ? `which the short name "${result.short}" stands for in a new session`
    : result.from === "definition"
      ? "the model its definition names"
      : "the model that was asked for";
  let line =
    `${who} was started on ${row.served}, not on ${result.expected}, ${meant}. ` +
    `This session may have been opened before the model was changed; a new session reads it again. Report ${row.served}.`;
  if (served.length > 1 || response.resolvedModel == null) {
    const clause = result.from === "definition" ? `its definition names ${named}` : `${meant} is ${result.expected}`;
    line = `${who} ran on ${served.join(", then ")}; ${clause}. Report ${served.length > 1 ? "the models it ran on" : row.served}.`;
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: line } }));
}

process.stdout.on("error", () => process.exit(0));
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (raw += chunk));
process.stdin.on("error", () => process.exit(0));
process.stdin.on("end", () => {
  try {
    main(raw);
  } catch {
  }
  process.exitCode = 0;
});
