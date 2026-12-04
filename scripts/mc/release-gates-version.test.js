"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");

const DRIFT = path.join("scripts", "checks", "emit-drift-vs-published.js");
const realSpawnSync = cp.spawnSync;
cp.spawnSync = function routed(cmd, args, opts) {
  if (Array.isArray(args) && typeof args[0] === "string" && args[0].endsWith(DRIFT)) return { status: 2, stdout: "", stderr: "stub" };
  return realSpawnSync.apply(this, arguments);
};
const { run, versionConsistency } = require("./release-gates.js");

const ROOT = path.resolve(__dirname, "..", "..");
const GATE = "version_consistency";
const MANIFEST = ".claude/framework-manifest.json";
const CAPSULE = "framework/releases/3.1.1/release.json";
const readmeAt = (v) => `# X\n\n**Version:** ${v}\n\n## New in 3.1.0\n`;
const agreeing = () => ({
  "version.json": JSON.stringify({ version: "3.1.1" }),
  [MANIFEST]: JSON.stringify({ version: "3.1.1" }),
  "package.json": JSON.stringify({ version: "3.1.1" }),
  "README.md": readmeAt("3.1.1"),
  [CAPSULE]: JSON.stringify({ version: "3.1.1" }),
});

function tree(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "version-gate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, body] of Object.entries(files)) {
    if (body === undefined) continue;
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}
const judge = (t, override) => versionConsistency(tree(t, { ...agreeing(), ...override }));
const assertRed = (g, ...patterns) => {
  assert.strictEqual(g.severity, "red", g.message);
  assert.strictEqual(g.ok, false);
  for (const p of patterns) assert.match(g.message, p);
};

test("all sources agreeing is green", (t) => {
  const g = judge(t, {});
  assert.strictEqual(g.severity, "green", g.message);
  assert.match(g.message, /package\.json.*README\.md/);
});

test("package.json one version behind is red and names package.json only", (t) => {
  const g = judge(t, { "package.json": JSON.stringify({ version: "3.1.0" }) });
  assertRed(g, /package\.json=3\.1\.0/);
  assert.doesNotMatch(g.message, /README/);
});

test("a README Version line one version behind is red and names README.md only", (t) => {
  const g = judge(t, { "README.md": readmeAt("3.1.0") });
  assertRed(g, /README\.md.*3\.1\.0/);
  assert.doesNotMatch(g.message, /package\.json/);
});

test("a missing README, a missing Version line, or a missing or unreadable package.json is red", (t) => {
  assertRed(judge(t, { "README.md": undefined }), /README\.md/);
  assertRed(judge(t, { "README.md": "# X\n\nVersion 3.1.1\n" }), /README\.md.*MISSING/);
  assertRed(judge(t, { "package.json": undefined }), /package\.json/);
  assertRed(judge(t, { "package.json": "{" }), /package\.json/);
  assertRed(judge(t, { "package.json": "{}" }), /package\.json/);
});

test("version.json without a version string is red, even if every other source lacks one too", (t) => {
  assertRed(judge(t, { "version.json": "{}", [MANIFEST]: "{}", "package.json": "{}" }), /version\.json/);
});

test("the framework manifest and the release capsule are still compared", (t) => {
  assertRed(judge(t, { [MANIFEST]: JSON.stringify({ version: "3.1.0" }) }), /framework-manifest\.json=3\.1\.0/);
  assertRed(judge(t, { [CAPSULE]: JSON.stringify({ version: "3.1.0" }) }), /capsule=3\.1\.0/);
});

test("a missing capsule is yellow, and never softens a stale source to yellow", (t) => {
  assert.strictEqual(judge(t, { [CAPSULE]: undefined }).severity, "yellow");
  assertRed(judge(t, { [CAPSULE]: undefined, "package.json": JSON.stringify({ version: "3.1.0" }) }), /package\.json=3\.1\.0/);
});

const RELEASE_2_3_1 = "70b74b121c7488cedf3da2ee091389cead090934";
const haveRelease = realSpawnSync("git", ["cat-file", "-e", `${RELEASE_2_3_1}^{commit}`], { cwd: ROOT }).status === 0;

test(
  "the files of the real 2.3.1 release commit are red, naming package.json and README.md",
  { skip: haveRelease ? false : "this clone does not hold the 2.3.1 release commit" },
  (t) => {
    const rels = ["version.json", MANIFEST, "package.json", "README.md", "framework/releases/2.3.1/release.json"];
    const files = {};
    for (const rel of rels) {
      const r = realSpawnSync("git", ["show", `${RELEASE_2_3_1}:${rel}`], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      assert.strictEqual(r.status, 0, r.stderr);
      files[rel] = r.stdout;
    }
    const g = versionConsistency(tree(t, files));
    assertRed(g, /package\.json=2\.3\.0/, /README\.md.*2\.3\.0/);
    assert.doesNotMatch(g.message, /framework-manifest\.json=|capsule=/);
  },
);

test("release-gates runs this logic on its own tree", () => {
  const all = [...fs.readFileSync(path.join(__dirname, "release-gates.js"), "utf8").matchAll(/\bgate\("([a-z0-9_]+)"/g)].map((m) => m[1]);
  const result = run({ skip: all.filter((g) => g !== GATE) }).results.find((r) => r.name === GATE);
  assert.deepStrictEqual(result, { name: GATE, ...versionConsistency(ROOT) });
});
