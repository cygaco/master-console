"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { validatePublicCapsule, scriptsOf } = require("./public-capsule.js");
const { contentHash } = require("./content-hash.js");

const V = "3.0.0";
function build(mut) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mc-pubcap-"));
  const dir = path.join(root, "framework", "releases", V);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts", "check.js"), "// check\n");
  const w = (n, o) => fs.writeFileSync(path.join(dir, n), JSON.stringify(o, null, 2) + "\n");
  w("release.json", { version: V, migrations: [], postUpdateChecks: ["node scripts/check.js --check"] });
  w("framework-manifest.json", { version: V, assets: {} });
  const entries = {};
  for (const n of ["release.json", "framework-manifest.json"]) entries[n] = contentHash(path.join(dir, n));
  w("checksums.json", { version: V, entries });
  if (mut) mut(dir, root, w);
  return { root, dir, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const problemsOf = (mut) => { const b = build(mut); try { return validatePublicCapsule(b.dir); } finally { b.done(); } };

test("a well-formed capsule is ok", () => {
  const r = problemsOf();
  assert.deepEqual(r, { ok: true, problems: [] });
});
test("refuses a capsule with no checksums", () => {
  const r = problemsOf((d) => fs.rmSync(path.join(d, "checksums.json")));
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /checksums\.json is missing/.test(p)), r.problems.join("|"));
});
test("refuses a checksum drift", () => {
  const r = problemsOf((d) => fs.appendFileSync(path.join(d, "release.json"), " \n"));
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /does not match the file: release\.json/.test(p)), r.problems.join("|"));
});
test("refuses a version mismatch", () => {
  const r = problemsOf((d, root, w) => w("framework-manifest.json", { version: "9.9.9", assets: {} }));
  assert.ok(r.problems.some((p) => /framework-manifest\.json version/.test(p)), r.problems.join("|"));
});
test("refuses a commit value (and a 40-hex value under any key)", () => {
  const r = problemsOf((d, root, w) => w("release.json", { version: V, commit: "abc", migrations: [], postUpdateChecks: [] }));
  assert.ok(r.problems.some((p) => /carries a commit value/.test(p)), r.problems.join("|"));
  const r2 = problemsOf((d, root, w) => w("release.json", { version: V, other: "0123456789abcdef0123456789abcdef01234567", migrations: [], postUpdateChecks: [] }));
  assert.ok(r2.problems.some((p) => /commit-like id/.test(p)), r2.problems.join("|"));
});
test("refuses a missing check script", () => {
  const r = problemsOf((d, root) => fs.rmSync(path.join(root, "scripts", "check.js")));
  assert.ok(r.problems.some((p) => /script that is not in the source: scripts\/check\.js/.test(p)), r.problems.join("|"));
});
test("scriptsOf finds the .js paths of a command", () => {
  assert.deepEqual(scriptsOf("node scripts/a/b.js --x scripts/c.js"), ["scripts/a/b.js", "scripts/c.js"]);
});
test("refuses a post-update check that names no script (H5); a check naming an existing script passes", () => {
  const bad = problemsOf((d, root, w) => w("release.json", { version: V, migrations: [], postUpdateChecks: ["npm run verify"] }));
  assert.ok(bad.problems.some((p) => /a post-update check names no script/.test(p)), bad.problems.join("|"));
  const good = problemsOf((d, root, w) => w("release.json", { version: V, migrations: [], postUpdateChecks: ["node scripts/check.js --check"] }));
  assert.ok(!good.problems.some((p) => /names no script/.test(p)), good.problems.join("|"));
});
