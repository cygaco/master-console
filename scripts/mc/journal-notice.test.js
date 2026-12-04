"use strict";
const test = require("node:test");
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const notice = read(".claude/project/reference/journal-notice.txt").trim();

const MAP = [
  ["Nothing is sent to us: no telemetry.", []],
  ["Master Console keeps a journal of your sessions in this project's folder; setup adds the journal's folders to this project's .gitignore.", [
    ["scripts/hooks/lib/logger.js", "events.jsonl"],
    ["scripts/hooks/lib/journal-paths.js", "/.claude/agents/**/events.jsonl"],
  ]],
  ["At session start a short recap goes to Claude so it can pick up where you left off.", [
    ["scripts/hooks/session-start.js", "additionalContext: ctx"],
    ["scripts/hooks/session-start.js", "Use this context to continue seamlessly"],
  ]],
  ["When you ask for a review or a second opinion, the parts it needs go to the AI tool doing it (Claude, or Codex or Gemini if you signed in to them).", [
    ["scripts/dispatch-agent.js", "codex"],
    ["scripts/dispatch-agent.js", "agy"],
  ]],
  ["`/mc:journal off` turns the journal off for new entries (the safety checks keep working); then these stop: picking up where you left off, automatic session handoffs and recaps, event search, learning from your prompts, the retro reminder.", [
    [".claude/commands/mc/journal.md", "scripts/mc/journal.js"],
    ["scripts/mc/journal.js", "The safety checks keep working."],
    ["scripts/hooks/journal-off.test.js", "writes no live snapshot"],
    ["scripts/hooks/journal-off.test.js", "writes no handoff and no retro reminder"],
    ["scripts/hooks/journal-off.test.js", "writes no prompt line"],
    ["scripts/hooks/journal-off.test.js", "writes no tool line, plan copy or checkpoint"],
    ["scripts/hooks/journal-off.test.js", "secret guard still refuses"],
  ]],
  ["For a new project, setup writes `\"sessionClipboard\": false` under `mc` in .claude/manifest.json, so the wrap is not copied to your clipboard; set it to true to have it copied.", [
    ["scripts/mc/scaffold-core.js", "sessionClipboard: false"],
    ["scripts/hooks/session-stop.js", "getSessionClipboard"],
  ]],
];

test("the notice is the mapped sentences, in order, and no others", () => {
  const sentences = notice.split(/(?<=\.)\s+(?=[A-Z`])/);
  assert.ok(sentences.length <= 6, "at most 6 short sentences");
  assert.deepStrictEqual(sentences, MAP.map((m) => m[0]), "a sentence has no mapping (or a mapping has no sentence)");
});

test("each sentence's mapped code exists", () => {
  for (const [sentence, proofs] of MAP) {
    for (const [file, str] of proofs) {
      assert.ok(read(file).includes(str), `${sentence} -> ${file} lacks "${str}"`);
    }
  }
});

test("the notice makes no promise about law, price or privacy", () => {
  for (const w of [/\bnever\b/i, /update check/i, /private/i, /secure/i, /leaves? this machine/i]) {
    assert.ok(!w.test(notice), String(w));
  }
});
