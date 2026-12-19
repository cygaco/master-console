"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const update = require("./update");
const scaffoldCore = require("./scaffold-core");
const cHash = require("./lib/content-hash");

const KEY = "securityClaudeOnlyFallback";
const hashText = (text) => cHash.contentHash(Buffer.from(text), { text: true });
const quiet = () => {};

function write(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}
const readJson = (root, rel) => JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));

function tempDir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mc-claude-only-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

function manifestWith(mcExtra) {
  return { project: { name: "demo" }, mc: { version: "1.0.0", installed: true, ...mcExtra }, notes: { keep: "me" } };
}

const CASES = [
  ["true", { [KEY]: true }],
  ["false", { [KEY]: false }],
  ["absent", {}],
];

test("a fresh manifest has the setting exactly true", (t) => {
  const root = tempDir(t);
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  scaffoldCore.writeProductManifest({ target: root, mcVersion: "2.0.0", log: quiet });
  const m = readJson(root, ".claude/manifest.json");
  assert.strictEqual(m.mc[KEY], true);
});

for (const [label, extra] of CASES) {
  test(`an existing manifest with the setting ${label} is unchanged apart from mc.version and project checks set off`, (t) => {
    const root = tempDir(t);
    const before = manifestWith(extra);
    write(root, ".claude/manifest.json", JSON.stringify(before, null, 2) + "\n");
    write(root, ".claude/framework-installed.json", "{}");
    scaffoldCore.writeProductManifest({ target: root, mcVersion: "2.0.0", log: quiet });
    const after = readJson(root, ".claude/manifest.json");
    assert.strictEqual(after.mc.version, "2.0.0");
    assert.strictEqual(Object.prototype.hasOwnProperty.call(after.mc, KEY), Object.prototype.hasOwnProperty.call(before.mc, KEY));
    assert.deepStrictEqual(after, { ...before, mc: { ...before.mc, version: "2.0.0", projectChecks: false } });
  });
}

for (const [label, extra] of CASES) {
  test(`an update over a manifest with the setting ${label} keeps it as it was`, async (t) => {
    const base = tempDir(t);
    const target = path.join(base, "t");
    const source = path.join(base, "s");
    write(source, "version.json", JSON.stringify({ version: "2.0.1" }));
    write(source, "docs/a.md", "a from 2.0.1\n");
    const capsule = "framework/releases/2.0.1";
    write(source, `${capsule}/release.json`, JSON.stringify({ version: "2.0.1" }));
    write(source, `${capsule}/framework-manifest.json`, JSON.stringify({
      version: "2.0.1",
      assets: { doc: [{ id: "a", dest: "docs/a.md", src: "docs/a.md", owner: "framework", sha256: hashText("a from 2.0.1\n") }] },
    }));
    write(source, `${capsule}/checksums.json`, JSON.stringify({ entries: {} }));
    write(target, "docs/a.md", "a from 2.0.0\n");
    write(target, ".claude/framework-installed.json", JSON.stringify({
      installedVersion: "2.0.0",
      assets: [{ id: "a", kind: "doc", dest: "docs/a.md", owner: "framework", installedHash: hashText("a from 2.0.0\n") }],
    }) + "\n");
    const before = manifestWith(extra);
    write(target, ".claude/manifest.json", JSON.stringify(before, null, 2) + "\n");

    const orig = { error: console.error, warn: console.warn, log: console.log, write: process.stderr.write };
    console.error = console.warn = console.log = () => {};
    process.stderr.write = () => true;
    let r;
    try {
      r = await update.run({
        to: "2.0.1", source, sourceRoot: source, target, apply: true, noDiscover: true,
        skipPreflight: true, skipPostflight: true,
      });
    } finally {
      console.error = orig.error; console.warn = orig.warn; console.log = orig.log; process.stderr.write = orig.write;
    }
    assert.strictEqual(r.committed, true, JSON.stringify(r.error));
    const after = readJson(target, ".claude/manifest.json");
    assert.strictEqual(after.mc.version, "2.0.1", "the update restamped the version through its own manifest step");
    assert.strictEqual(Object.prototype.hasOwnProperty.call(after.mc, KEY), Object.prototype.hasOwnProperty.call(before.mc, KEY));
    assert.deepStrictEqual(after, { ...before, mc: { ...before.mc, version: "2.0.1", projectChecks: false } });
  });
}

test("this repository's own manifest does not carry the setting", () => {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", ".claude", "manifest.json"), "utf8"));
  assert.ok(!m.mc || !Object.prototype.hasOwnProperty.call(m.mc, KEY));
});
