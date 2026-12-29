#!/usr/bin/env node
// PreToolUse hook: blocks writes that contain secrets or credentials.
// Catches API keys, tokens, passwords before they hit disk.

let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  try {
    const event = JSON.parse(input);
    const filePath = event.tool_input?.file_path;
    const content =
      event.tool_input?.content || event.tool_input?.new_string || "";

    // Skip non-file operations or empty content
    if (!filePath || !content) process.exit(0);

    // Skip .env files — they're supposed to have secrets
    if (/\.env(\.|$)/i.test(filePath)) process.exit(0);

    // Patterns that indicate leaked secrets: the shared list. A list that cannot
    // be loaded means nothing can be scanned, so it blocks.
    let secretPatterns = null;
    try {
      secretPatterns = require("./lib/secret-patterns").SECRET_PATTERNS;
    } catch {
      /* refused below */
    }
    const usable =
      Array.isArray(secretPatterns) &&
      secretPatterns.length > 0 &&
      secretPatterns.every(
        (p) => p && p.pattern instanceof RegExp && typeof p.name === "string" && p.name,
      );
    if (!usable) {
      process.stderr.write(
        "BLOCKED: secret-guard could not load its patterns — failing closed; content was not scanned for secrets.\n",
      );
      process.exit(2);
    }

    for (const { pattern, name } of secretPatterns) {
      if (pattern.test(content)) {
        process.stderr.write(
          `BLOCKED: File "${filePath}" contains a ${name}. Use environment variables instead.\n`,
        );
        process.exit(2);
      }
    }

    process.exit(0);
  } catch (e) {
    // this catch's only reachable causes are JSON.parse(input) failing
    // (L9) or a property read on a non-object payload — both "could not check"
    // on a credential guard's own decision path, never "nothing to check"
    // (the absent-input L15 and .env-skip L18 paths already exit 0 explicitly,
    // outside this catch). Fail closed: an unparseable payload must not let a
    // secret slip through unscanned.
    process.stderr.write(
      `BLOCKED: secret-guard could not parse/read the tool-call payload (${e && e.message ? e.message : "unknown error"}) — failing closed; content was not scanned for secrets.\n`,
    );
    process.exit(2);
  }
});
