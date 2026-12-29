#!/usr/bin/env node

const { log } = require("./lib/logger");
let journalOff = () => false;
try {
  journalOff = require("./lib/journal-switch").journalOff;
} catch {
}

function stripSystemBlocks(text) {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<task-notification>[\s\S]*?<\/task-notification>/g, "")
    .replace(/<command-message>[\s\S]*?<\/command-message>/g, "")
    .replace(/<command-name>[\s\S]*?<\/command-name>/g, "")
    .replace(/<command-args>[\s\S]*?<\/command-args>/g, "")
    .replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>/g, "")
    .trim();
}

const MAX_LENGTH = 262144;

function capped(text) {
  if (text.length <= MAX_LENGTH) return { text };
  let cut = MAX_LENGTH;
  while (cut >= 0 && !/\s/.test(text[cut])) cut--;
  return { text: cut < 0 ? null : text.slice(0, cut), truncated: true };
}

function promptText(rawPrompt) {
  try {
    const { matchesAny, countMatches } = require("./lib/secret-patterns");
    const raw = capped(rawPrompt);
    const stripped = capped(stripSystemBlocks(rawPrompt).replace(/\n/g, " "));
    const matched = [raw, stripped].map(({ text }) => (text === null ? true : matchesAny(text)));
    if (!matched.every((found) => typeof found === "boolean")) {
      throw new TypeError("the check gave no answer");
    }
    if (matched.includes(true)) {
      const count = raw.text === null ? 1 : countMatches(raw.text);
      if (typeof count !== "number") throw new TypeError("the check gave no count");
      return { raw: null, stripped: null, withheld: true, redacted: count, truncated: raw.truncated };
    }
    return { raw: raw.text, stripped: stripped.text.slice(0, 500), redacted: 0, truncated: raw.truncated };
  } catch {
    return { raw: null, stripped: null, redacted: "unavailable" };
  }
}

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  try {
    if (journalOff()) process.exit(0);
    const event = JSON.parse(input);
    const rawPrompt = event.prompt || event.tool_input?.prompt || "";

    const stripped = stripSystemBlocks(rawPrompt);

    if (!stripped || stripped.length === 0) {
      process.exit(0);
      return;
    }

    const trimmed = stripped.trim();
    const isPlanResponse =
      /^(yes|no,|approve|reject|modify|change|instead|looks good|go ahead|do it|approved|rejected|lgtm|proceed|ship it|not yet)/i.test(
        trimmed,
      );
    const isPlanDiscussion =
      /\b(plan|approach|proposal|changes?|splash radius|your call|phase|mvp|roadmap)\b/i.test(
        trimmed,
      );

    const written = promptText(rawPrompt);
    log(
      "prompt",
      {
        raw: written.raw,
        stripped: written.stripped,
        redacted: written.redacted,
        ...(written.withheld ? { withheld: true } : {}),
        length: rawPrompt.length,
        ...(written.truncated ? { truncated: true } : {}),
        is_slash: stripped.startsWith("/"),
        is_plan_response: isPlanResponse,
        is_plan_discussion: isPlanDiscussion,
      },
      { actor: "user" },
    );

    process.exit(0);
  } catch {
    process.exit(0);
  }
});
