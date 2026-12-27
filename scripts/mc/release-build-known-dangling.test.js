"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const mcEnv = require("../hooks/lib/mc-env");

const ROOT = mcEnv.readEnv("KNOWN_DANGLING_ROOT") || path.join(__dirname, "..", "..");
const { KNOWN_DANGLING_REFS } = require(path.join(ROOT, "scripts", "mc", "release-build.js"));
const isFile = (rel) => fs.existsSync(path.join(ROOT, rel)) && fs.statSync(path.join(ROOT, rel)).isFile();
const cls = (row) => (/^\(([ABC])\)/.exec(row.reason) || [])[1];

test("every row carries a class (A), (B) or (C)", () => {
  const bad = KNOWN_DANGLING_REFS.filter((r) => !cls(r));
  assert.deepStrictEqual(bad, []);
});

test("(A) example paths do not exist as files", () => {
  const present = KNOWN_DANGLING_REFS.filter((r) => cls(r) === "A" && isFile(r.script)).map((r) => r.script);
  assert.deepStrictEqual(present, []);
});

test("(B) and (C) scripts exist in this tree", (t) => {
  const noPublishing = !fs.existsSync(path.join(ROOT, "scripts", "public-repo"));
  const skipped = (r) => noPublishing && r.script.startsWith("scripts/public-repo/");
  if (noPublishing) t.diagnostic("skipped: the publishing tooling rows; this copy does not carry that tooling");
  const missing = KNOWN_DANGLING_REFS.filter((r) => cls(r) !== "A" && !skipped(r) && !isFile(r.script)).map((r) => `${r.skill} -> ${r.script}`);
  assert.deepStrictEqual(missing, []);
});

test("no shipped skill of this tree names a script that neither ships nor is listed", (t) => {
  const marker = path.join(ROOT, "ci", "GENERATED");
  const publicCopy = fs.existsSync(marker) && fs.readFileSync(marker, "utf8").startsWith("mc/public-repo-generated/");
  if (publicCopy) return t.skip("a generated public copy (ci/GENERATED): releases are not built from it");
  const { skillScriptCompletenessGate } = require(path.join(ROOT, "scripts", "mc", "release-build.js"));
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude", "framework-manifest.json"), "utf8"));
  const result = skillScriptCompletenessGate(manifest);
  assert.deepStrictEqual(result.offenders.map((o) => `${o.skill} -> ${o.script}`), []);
});

test("every row's skill exists and still names its script", () => {
  const dead = KNOWN_DANGLING_REFS.filter((r) => !isFile(r.skill) || !fs.readFileSync(path.join(ROOT, r.skill), "utf8").includes(r.script))
    .map((r) => `${r.skill} -> ${r.script}`);
  assert.deepStrictEqual(dead, []);
});
