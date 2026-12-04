"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const read = (name) => fs.readFileSync(path.join(REPO, ".claude", "commands", "mc", name), "utf8");

test("the permissions command shows the screen, waits, and only then grants", () => {
  const doc = read("permissions.md");
  const screen = doc.indexOf("node scripts/mc/permissions/screen.js");
  const wait = doc.search(/wait for the person's (own )?answer/i);
  const grant = doc.indexOf("node scripts/mc/permissions/grant.js default");
  assert.ok(screen >= 0 && wait > screen && grant > wait, `${screen} ${wait} ${grant}`);
  assert.ok(doc.includes("node scripts/mc/permissions/screen.js --chart"));
  assert.ok(doc.includes("node scripts/mc/permissions/grant.js default --without"));
  assert.ok(doc.includes("node scripts/mc/permissions/ask-first.js"));
  assert.match(doc, /Claude Code will ask you once to confirm/);
  assert.match(doc, /never[^.]*--yes/i);
  assert.doesNotMatch(doc, /grant\.js[^\n`]*--yes/);
  assert.doesNotMatch(doc, /grant\.js ask-first/);
});

test("setup asks about permissions before its questions while no choice is recorded", () => {
  const doc = read("setup.md");
  const step = doc.indexOf("Permissions, once");
  const questions = doc.indexOf("Questions, once");
  assert.ok(step >= 0 && step < questions, `${step} ${questions}`);
  const body = doc.slice(step, questions);
  assert.ok(body.includes(".claude/runtime/permissions-choice.jsonl"));
  assert.ok(body.includes("/mc:permissions"));
  assert.match(body, /missing/);
});

test("the permissions command never promises that the agent will ask first", () => {
  const doc = read("permissions.md");
  assert.doesNotMatch(doc, /have it ask first|stays on asking first/);
  assert.match(doc, /Never tell the person the agent asks first unless the script printed/);
});

test("every grant command the doc gives is one the rule matcher tests", () => {
  const { grantCommands } = require("./settings-files.js");
  const doc = read("permissions.md");
  const commands = [...doc.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  for (const block of doc.matchAll(/```[a-z]*\r?\n([\s\S]*?)```/g)) commands.push(...block[1].split(/\r?\n/));
  const runs = commands.filter((c) => /^node .*grant\.js/.test(c.trim()));
  assert.ok(runs.length >= 2, runs.join(" | "));
  for (const command of runs) {
    assert.ok(grantCommands(REPO).includes(command.trim().replace("<ids>", "R2")), command);
  }
});
