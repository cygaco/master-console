"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), "utf8");
const command = () => read(".claude", "commands", "growth", "research.md");
const method = (name) => read("_knowledge", "research-methods", name);
const FILES = ["README.md", "REVIEW-CRAWL.md", "registry.json", "_domain.json"];
const FETCH = "These limits are instructions this session follows for its own web reading. Nothing in Master Console enforces them there: no code checks which pages the session reads, how often, or whether a page needed a sign-in.";
const QUOTES = "The checker shows only that each quote is found in the excerpt this run stored, ignoring differences in spacing. Excerpts are not fetched again, so it does not show what a source said.";

test("the command names the checker, the content path and the run folder prefix", () => {
  const text = command();
  for (const part of ["scripts/checks/transformation-map-check.js", "paths.content", "growth-research-"]) assert.ok(text.includes(part), part);
});

test("the command and the methods README carry the fetch sentence exactly", () => {
  assert.ok(command().includes(FETCH), "command");
  assert.ok(method("README.md").includes(FETCH), "README");
});

test("the command carries the quotes sentence exactly", () => {
  assert.ok(command().includes(QUOTES));
});

test("the command and method files avoid the barred words and phrases", () => {
  const texts = [["research.md", command()], ...FILES.map((f) => [f, method(f)])];
  const phrases = ["apply-handoff", "fact_check", "fact-check", "gap-scan", "research-artifact-check", "status_history", "critic", "--write", "local only"];
  for (const [name, text] of texts) {
    assert.doesNotMatch(text, /\b(verified|verbatim)\b/i, name);
    for (const phrase of phrases) assert.ok(!text.toLowerCase().includes(phrase), `${name}: ${phrase}`);
  }
});

test("every method card has exactly the card keys and a unique id", () => {
  const cards = JSON.parse(method("registry.json")).methods;
  assert.ok(cards.length > 0);
  for (const card of cards) assert.deepEqual(Object.keys(card).sort(), ["collector", "cost", "id", "name", "output", "route", "rules"]);
  assert.equal(new Set(cards.map((c) => c.id)).size, cards.length);
});

test("the command names the router, the collector, every project type and where yield notes go", () => {
  const text = command();
  const types = Object.keys(JSON.parse(method("registry.json")).archetypes);
  assert.equal(types.length, 7);
  for (const part of [...types, "scripts/research/source-router.js", "scripts/collect-sources.mjs", "method-yield.json", "--brief", "--pull --avatar", "--export-hook-seed", "BRAVE_SEARCH_API_KEY"]) {
    assert.ok(text.includes(part), part);
  }
});

test("the research lead names the map schema and checker that exist", () => {
  const text = read(".claude", "agents", "growth", "research-lead.md");
  assert.ok(text.includes("scripts/checks/transformation-map.schema.json"));
  assert.ok(text.includes("transformation-map-check.js"));
  assert.ok(!text.includes("schemas/contracts/transformation_map"));
});

test("the command makes a run id with a random part and never reuses a run folder", () => {
  const text = command();
  assert.ok(text.includes("The run id is the UTC time to the millisecond plus a hyphen and four random hex characters"));
  assert.ok(text.includes("If the run folder already exists, stop with one line saying so."));
  assert.ok(!text.includes("mkdir -p <run-folder>"));
  assert.ok(!text.includes("they stay in the run folder"));
});
