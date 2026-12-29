#!/usr/bin/env node
"use strict";

let input = "";
process.stdout.on("error", () => {});
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  try {
    const event = JSON.parse(input);
    const cwd = process.env.CLAUDE_PROJECT_DIR || event.cwd;
    const source = event.source || "startup";
    if (source !== "startup" && source !== "clear" && source !== "compact") return;

    const { resolveSavedMode } = require("./lib/mode");
    const lifecycle = require("./lib/mode-lifecycle");
    const { id, name } = resolveSavedMode();
    const page = lifecycle.sessionBriefPage(id);
    if (!page) return;
    const brief =
      sessionBriefBlock(lifecycle.readBriefPage(cwd, page)) ||
      `${name.charAt(0).toUpperCase()}${name.slice(1)}'s session brief is missing from ${lifecycle.SHIPPED_BRIEF_PAGE}; /mc:update restores it.`;
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: `${brief}\n\n`,
        },
      }),
    );
  } catch {
  }
});

function sessionBriefBlock(text) {
  if (text === null) return "";
  const lines = text.split(/\r?\n/);
  const at = (marker) => lines.flatMap((line, i) => (line === marker ? [i] : []));
  const from = at("<!-- session-brief:start -->");
  const to = at("<!-- session-brief:end -->");
  if (from.length !== 1 || to.length !== 1 || to[0] < from[0]) return "";
  const block = lines.slice(from[0] + 1, to[0]).join("\n");
  return block.trim() ? block : "";
}
