"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { parseDockerignore, ignoreCovers } = require("./docker-secret-ignore.js");

const ROOT = path.resolve(__dirname, "..", "..");
const ig = parseDockerignore(fs.readFileSync(path.join(ROOT, ".dockerignore"), "utf8"));
const dockerfile = fs.readFileSync(path.join(ROOT, "oss-scanner", "Dockerfile"), "utf8");

const LEFT_OUT = [
  ".env", ".env.local", ".env.production", ".env.development", ".env.staging.local", "app/.env", "app/.env.production",
  "runtime/record.json", "runtime/a/b.txt",
  ".claude/runtime/dispatch-completions.jsonl",
  ".claude/settings.local.json",
  "node_modules/x/index.js",
];
const KEPT = [
  "package.json", "version.json", "oss-scanner/Dockerfile", "scripts/checks/run-tests.js", ".claude/settings.json",
  ".claude/manifest.json", "_mc/templates/app-scaffold/.env.local.example.tmpl", "docs/.env.example",
];

for (const p of LEFT_OUT) {
  test(`left out of the image: ${p}`, () => assert.equal(ignoreCovers(p, ig), true, `${p} would be copied into the image`));
}
for (const p of KEPT) {
  test(`kept in the image: ${p}`, () => assert.equal(ignoreCovers(p, ig), false, `${p} would be missing from the image`));
}

test("the build-time check stops the build when it fails (no fallback after it)", () => {
  const run = dockerfile.split(/\r?\n/).filter((l) => /^RUN node scripts\/checks\/run-tests\.js/.test(l));
  assert.equal(run.length, 1, "one build-time check");
  const i = dockerfile.indexOf(run[0]);
  const stmt = dockerfile.slice(i).split(/\r?\n(?=\S)/)[0];
  assert.doesNotMatch(stmt, /\|\|/, "a failing build-time check must fail the build");
});

test("the Dockerfile says the supported build is from a clean clone", () => {
  assert.match(dockerfile, /clean clone/i);
});
