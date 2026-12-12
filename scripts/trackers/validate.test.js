"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { findDuplicateRoadmapIds } = require("./validate");

const REPO = path.resolve(__dirname, "..", "..");
const read = (rel) => (fs.existsSync(path.join(REPO, rel)) ? fs.readFileSync(path.join(REPO, rel), "utf8") : "");

test("the real roadmap and its archive define every row id once", () => {
  const dups = findDuplicateRoadmapIds(read("ROADMAP.md"), read("trackers/ROADMAP-ARCHIVE.md"));
  assert.deepEqual(dups, []);
});

test("two definitions of one id fail, naming the id and both lines", () => {
  const text = "1. **RM-20260101-7 · First**: a\n2. **RM-20260101-7 · Second**: b\n";
  const dups = findDuplicateRoadmapIds(text, "");
  assert.equal(dups.length, 1);
  assert.equal(dups[0].id, "RM-20260101-7");
  assert.deepEqual(dups[0].where, ["ROADMAP.md:1", "ROADMAP.md:2"]);
});

test("a definition plus a later mention passes", () => {
  const text = "1. **RM-20260101-7 · First**: a\n2. **RM-20260101-7** — moved elsewhere\n3. see RM-20260101-7\n";
  assert.deepEqual(findDuplicateRoadmapIds(text, ""), []);
});
