"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const GATE = path.join(__dirname, "mc-ship-coverage.js");
const { scanScript } = require("./config-path-resolves");

function tree(files, shipped, extraRules = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ship-closure-"));
  const write = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  };
  for (const [rel, body] of Object.entries(files)) write(rel, body);
  write("_guides/placeholder.md", "# guide\n");
  const assets = [...shipped, "_guides/placeholder.md"].map((p) => ({ src: p, dest: p }));
  write(".claude/framework-manifest.json", JSON.stringify({ assets: { fixture: assets } }));
  write("_mc/MANIFEST.json", JSON.stringify({ paths: Object.fromEntries(Object.keys(files).map((p) => [p, { owner: "framework", kind: "file" }])) }));
  const unshipped = Object.keys(files).filter((p) => !shipped.includes(p));
  write("scripts/public-repo/ship-coverage-not-shipped.json", JSON.stringify({ knownNotShipped: [...unshipped.map((p) => ({ prefix: p, reason: "kept out of the install in this fixture" })), ...extraRules] }));
  return dir;
}
function check(dir) {
  const r = spawnSync(process.execPath, [GATE, "--root", dir, "--json"], { encoding: "utf8" });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { }
  return { code: r.status, json, out: r.stdout + r.stderr };
}

test("RED: a shipped script that requires a module the install does not receive is a closure gap", () => {
  const r = check(tree({ "scripts/tool/a.js": 'const b = require("./b");\n', "scripts/tool/b.js": "module.exports = 1;\n" }, ["scripts/tool/a.js"]));
  assert.strictEqual(r.code, 1, r.out);
  assert.deepStrictEqual(r.json.closure_gaps, ["scripts/tool/a.js:1 require ./b (not in the set)"]);
  assert.deepStrictEqual(r.json.info_gaps, [], "the module itself is a reviewed exclusion; only the closure is red");
});

test("GREEN: the same tree with the module shipped too passes", () => {
  const r = check(tree({ "scripts/tool/a.js": 'const b = require("./b");\n', "scripts/tool/b.js": "module.exports = 1;\n" }, ["scripts/tool/a.js", "scripts/tool/b.js"]));
  assert.strictEqual(r.code, 0, r.out);
  assert.deepStrictEqual(r.json.closure_gaps, []);
});

test("RED: a shipped script that spawns a script the install does not receive is a closure gap", () => {
  const body = 'const { spawnSync } = require("child_process");\nspawnSync(process.execPath, ["scripts/tool/helper.js"]);\n';
  const r = check(tree({ "scripts/tool/a.js": body, "scripts/tool/helper.js": "// helper\n" }, ["scripts/tool/a.js"]));
  assert.strictEqual(r.code, 1, r.out);
  assert.deepStrictEqual(r.json.closure_gaps, ["scripts/tool/a.js:2 spawn scripts/tool/helper.js (not in the set)"]);
});

const RULES = "scripts/path-lint.rules.generated.json";
const guarded = 'let rules = null;\ntry {\n  rules = require("./path-lint.rules.generated.json");\n} catch {\n  rules = null;\n}\n';
const unguarded = 'const rules = require("./path-lint.rules.generated.json");\n';

test("GREEN: a listed optional module required inside try/catch from its listed script is accepted and reported", () => {
  const r = check(tree({ "scripts/path-lint.js": guarded, [RULES]: "{}\n" }, ["scripts/path-lint.js"]));
  assert.strictEqual(r.code, 0, r.out);
  assert.deepStrictEqual(r.json.closure_optional, [`scripts/path-lint.js:3 ${RULES} (try)`]);
});

test("RED: the same optional require without the guard is a closure gap", () => {
  const r = check(tree({ "scripts/path-lint.js": unguarded, [RULES]: "{}\n" }, ["scripts/path-lint.js"]));
  assert.strictEqual(r.code, 1, r.out);
  assert.strictEqual(r.json.closure_gaps.length, 1, r.out);
  assert.match(r.json.closure_gaps[0], /^scripts\/path-lint\.js:1 require \.\/path-lint\.rules\.generated\.json -> scripts\/path-lint\.rules\.generated\.json \(an optional module reached without a try block/);
});

test("RED: a guarded require of a listed optional module from a script the entry does not list is a closure gap", () => {
  const body = 'try {\n  require("../path-lint.rules.generated.json");\n} catch {}\n';
  const r = check(tree({ "scripts/other/x.js": body, [RULES]: "{}\n" }, ["scripts/other/x.js"]));
  assert.strictEqual(r.code, 1, r.out);
  assert.match(r.json.closure_gaps[0], /this script is not one listed to reach it/);
});

test("RED: an optional-require entry whose listed script ships but no longer requires the module is stale", () => {
  const r = check(tree({ "scripts/path-lint.js": "// the rules are embedded now\n", [RULES]: "{}\n" }, ["scripts/path-lint.js"]));
  assert.strictEqual(r.code, 1, r.out);
  assert.deepStrictEqual(r.json.closure_stale_optional, [`${RULES} <- scripts/path-lint.js`]);
});

test("RED: a not-shipped rule that names only files the install does receive is a false entry", () => {
  const files = { "scripts/tool/a.js": "module.exports = 1;\n" };
  const r = check(tree(files, ["scripts/tool/a.js"], [{ prefix: "scripts/tool/", reason: "claims the tool is not shipped" }]));
  assert.strictEqual(r.code, 1, r.out);
  assert.deepStrictEqual(r.json.rules_naming_only_shipped, ["scripts/tool/ — every framework-owned path it matches is shipped"]);
  const fine = check(tree(files, ["scripts/tool/a.js"]));
  assert.strictEqual(fine.code, 0, fine.out);
});

test("a computed require is counted and listed as the check's limit, never resolved", () => {
  const body = 'const path = require("path");\nconst m = require(path.join(__dirname, "gone.js"));\nconst n = require("./" + "gone");\n';
  const r = check(tree({ "scripts/tool/a.js": body }, ["scripts/tool/a.js"]));
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(r.json.closure_computed_count, 2);
  assert.deepStrictEqual(r.json.closure_computed, ["scripts/tool/a.js:2", "scripts/tool/a.js:3"]);
});

test("the human output states the limit in one line with the count", () => {
  const dir = tree({ "scripts/tool/a.js": 'const m = require(process.env.X || "./a");\n' }, ["scripts/tool/a.js"]);
  const r = spawnSync(process.execPath, [GATE, "--root", dir], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /limit: 1 require\(<expression>\) call\(s\) in shipped scripts .* are not resolved/);
  assert.match(r.stdout, /scripts\/tool\/a\.js:1/);
});

test("the scanner skips requires written inside strings, template literals and comments, and reads guards", () => {
  const src = [
    "// require('./in-a-comment')",
    "/* require('./in-a-block-comment') */",
    "const doc = \"usage: require('./in-a-string')\";",
    "const tpl = `",
    "  const x = require('./in-a-template');",
    "`;",
    "const re = /require\\(\"\\.\\/in-a-regex\"\\)/;",
    "const real = require('./real');",
    "function f(p) {",
    "  if (!fs.existsSync(p)) return null;",
    "  return require('./after-exists');",
    "}",
    "function g() {",
    "  try { return require('./in-try'); } catch { return null; }",
    "}",
    "function h() { return require('./bare'); }",
    "const t = `${require('./in-substitution')}`;",
  ].join("\n");
  const s = scanScript(src);
  assert.deepStrictEqual(s.requires.map((r) => `${r.line}:${r.spec}:${r.guard}`), [
    "8:./real:null",
    "11:./after-exists:exists",
    "14:./in-try:try",
    "16:./bare:null",
    "17:./in-substitution:null",
  ]);
  assert.deepStrictEqual(s.computed, []);
});
