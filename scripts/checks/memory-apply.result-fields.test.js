"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const t = require("./memory-apply.test-support.js");
const { strayResultLiterals } = require("./memory-apply.result-scan.js");

const { test, done } = t.runner();
const ROOT = path.resolve(__dirname, "..", "..");
const REMOVED = /rolledBack|rollbackVerified|changedFilesAfterRollback/;
const SCANNED = ["scripts", ".claude/commands", ".claude/agents"];
const HISTORY = [
  ".claude/agents/president/_system/policy/adr/",
  ".claude/agents/president/_system/beta/judgement-model.md",
];
const isHistory = (rel) => HISTORY.some((h) => (h.endsWith("/") ? rel.startsWith(h) : rel === h));

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, out);
    else if (e.isFile()) out.push(abs);
  }
  return out;
}

test("the writer scan sees literal, shorthand, quoted and assigned keys", () => {
  for (const src of ["const r = { ok: true };", "const r = { a, applied };", 'const r = { "outcome": x };', "r.ok = true;"]) {
    assert.strictEqual(strayResultLiterals(src).length, 1, src);
  }
});

test("the writer scan allows finish(), reads, comments, strings and regexes", () => {
  const src =
    "function finish(o) { return { ok: true, applied: o, outcome: o }; }\n" +
    "// { ok: true }\nconst s = '{ ok: true }'; const re = /['\"]/; if (r.ok === true) f(a, ok, b);\n";
  assert.deepStrictEqual(strayResultLiterals(src), []);
  assert.strictEqual(strayResultLiterals("function validatePlan() { return { applied: true }; }").length, 1);
});

test("memory-apply.js writes result keys only inside finish()", () => {
  assert.deepStrictEqual(strayResultLiterals(fs.readFileSync(t.MODULE_PATH, "utf8")), []);
});

test("no script, command or agent file names a removed result field", () => {
  const files = SCANNED.flatMap((d) => walk(path.join(ROOT, d)));
  assert.ok(files.includes(t.MODULE_PATH), "the scan did not reach the module");
  const hits = files
    .filter((f) => f !== __filename && REMOVED.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(ROOT, f).split(path.sep).join("/"))
    .filter((rel) => !isHistory(rel));
  assert.deepStrictEqual(hits, [], `removed names still in: ${hits.join(", ")}`);
});

done();
