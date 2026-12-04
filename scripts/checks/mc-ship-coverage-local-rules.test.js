"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const GATE = path.join(__dirname, "mc-ship-coverage.js");
const PLANTED = "_private-tree/example.md";

function fixture(localRules, publisherRules) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ship-local-"));
  fs.mkdirSync(path.join(dir, "_mc"), { recursive: true });
  fs.writeFileSync(path.join(dir, "_mc", "MANIFEST.json"), JSON.stringify({ paths: { [PLANTED]: { owner: "framework", kind: "file" } } }));
  fs.mkdirSync(path.join(dir, ".claude", "project", "memory"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".claude", "framework-manifest.json"), JSON.stringify({ assets: { guide: [{ src: "_guides/placeholder.md", dest: "_guides/placeholder.md" }] } }));
  if (publisherRules !== undefined) {
    fs.mkdirSync(path.join(dir, "scripts", "public-repo"), { recursive: true });
    fs.writeFileSync(path.join(dir, "scripts", "public-repo", "ship-coverage-not-shipped.json"), typeof publisherRules === "string" ? publisherRules : JSON.stringify(publisherRules));
  }
  if (localRules !== undefined) {
    fs.writeFileSync(path.join(dir, ".claude", "project", "memory", "mc-ship-coverage.local.json"), typeof localRules === "string" ? localRules : JSON.stringify(localRules));
  }
  return dir;
}
const run = (dir) => {
  const r = spawnSync(process.execPath, [GATE, "--root", dir, "--json"], { encoding: "utf8" });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { }
  return { code: r.status, json, stderr: r.stderr };
};

test("with the instance-local rule, the instance-only tree is a reviewed exclusion", () => {
  const r = run(fixture({ knownNotShipped: [{ prefix: "_private-tree/", reason: "instance-only tree" }] }));
  assert.ok(r.json, r.stderr);
  assert.ok(!(r.json.info_gaps || []).includes(PLANTED), JSON.stringify(r.json.info_gaps));
  assert.strictEqual(r.json.instance_rules, 1);
});

test("without the file, the same path is an unreviewed gap and the output says there are no instance rules", () => {
  const r = run(fixture(undefined));
  assert.strictEqual(r.code, 1, r.stderr);
  assert.ok((r.json.info_gaps || []).includes(PLANTED), JSON.stringify(r.json.info_gaps));
  assert.strictEqual(r.json.instance_rules, "none (no instance-local rules file)");
});

test("a malformed instance-local file exits 2", () => {
  const r = run(fixture("{ not json"));
  assert.strictEqual(r.code, 2, r.stderr);
});

test("RED: a new framework file with no ship decision anywhere is a gap, and the output says no publishing-repo rules were read", () => {
  const r = run(fixture(undefined, undefined));
  assert.strictEqual(r.code, 1, r.stderr);
  assert.deepStrictEqual(r.json.info_gaps, [PLANTED]);
  assert.strictEqual(r.json.publisher_rules, "none (no publishing-repo rules file in this tree)");
});

test("GREEN: a publishing-repo rule for the same file makes it a reviewed exclusion", () => {
  const r = run(fixture(undefined, { knownNotShipped: [{ prefix: "_private-tree/", reason: "only the publishing repository carries it" }] }));
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.json.publisher_rules, 1);
});

test("a malformed publishing-repo rules file exits 2", () => {
  assert.strictEqual(run(fixture(undefined, { knownNotShipped: [{ prefix: "_private-tree/" }] })).code, 2);
  assert.strictEqual(run(fixture(undefined, "{ not json")).code, 2);
});

test("the public copy, which carries no ownership manifest, is skipped; any other tree without it still exits 2", () => {
  const bare = ({ marker, publisher }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ship-public-"));
    const put = (rel, body) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), body);
    };
    if (marker) put("ci/GENERATED", marker);
    if (publisher) put("scripts/public-repo/generate.js", "// publisher\n");
    return dir;
  };
  const MARKER = "mc/public-repo-generated/v1\nsource: x\n";
  const skipped = run(bare({ marker: MARKER }));
  assert.strictEqual(skipped.code, 0, skipped.stderr);
  assert.ok(skipped.json.skipped, JSON.stringify(skipped.json));
  assert.strictEqual(run(bare({})).code, 2);
  assert.strictEqual(run(bare({ marker: "something else\n" })).code, 2);
  assert.strictEqual(run(bare({ marker: MARKER, publisher: true })).code, 2);
});
