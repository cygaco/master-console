"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const REPO = path.resolve(__dirname, "..", "..");
const { ASSET_DIRS, TOP_LEVEL_SCRIPTS, isExcluded } = require("../generate-framework-manifest.js");

function ships(rel) {
  if (isExcluded(rel)) return false;
  if (TOP_LEVEL_SCRIPTS.some((t) => t.src === rel)) return true;
  return ASSET_DIRS.some((d) => rel === d.src || rel.startsWith(d.src + "/"));
}
const toRel = (abs) => path.relative(REPO, abs).split(path.sep).join("/");
const read = (rel) => fs.readFileSync(path.join(REPO, ...rel.split("/")), "utf8");

function relativeRequires(rel) {
  const out = [];
  const text = read(rel);
  const re = /require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let target = path.resolve(path.dirname(path.join(REPO, rel)), m[1]);
    if (!path.extname(target)) target += ".js";
    out.push(toRel(target));
  }
  return [...new Set(out)];
}

const PATH_FILES = fs
  .readdirSync(path.join(REPO, "scripts", "first-build"))
  .filter((n) => n.endsWith(".js") && !n.endsWith(".test.js"))
  .map((n) => `scripts/first-build/${n}`);

test("the first-build scripts themselves are in the install set", () => {
  assert.ok(PATH_FILES.includes("scripts/first-build/start.js"), "start.js is where the path begins");
  const missing = PATH_FILES.filter((rel) => !ships(rel));
  assert.deepStrictEqual(missing, [], `not copied into a project by the installer: ${missing.join(", ")}`);
});

test("every file the first-build path loads or runs is in the install set", () => {
  const targets = new Set();
  for (const rel of [...PATH_FILES, "scripts/hooks/first-build-guard.js"]) for (const t of relativeRequires(rel)) targets.add(t);
  assert.ok(relativeRequires("scripts/hooks/plain-prompt.js").includes("scripts/first-build/start.js"), "the prompt hook loads the start");
  targets.add("scripts/first-build/start.js");
  const runs = [...read("scripts/first-build/start.js").matchAll(/runNode\(\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(runs.length >= 2, `start.js runs its steps through runNode (found ${runs.length})`);
  for (const r of runs) targets.add(r);
  assert.match(read("scripts/first-build/design.js"), /dispatch-agent\.js/);
  targets.add("scripts/dispatch-agent.js");
  const missing = [...targets].filter((rel) => fs.existsSync(path.join(REPO, ...rel.split("/"))) && !ships(rel));
  const absent = [...targets].filter((rel) => !fs.existsSync(path.join(REPO, ...rel.split("/"))));
  assert.deepStrictEqual(absent, [], `named by the path but not in this checkout: ${absent.join(", ")}`);
  assert.deepStrictEqual(missing, [], `loaded or run by the first-build path but not copied into a project: ${missing.join(", ")}`);
});
