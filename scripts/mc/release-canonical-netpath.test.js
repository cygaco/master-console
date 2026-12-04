"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SCRIPT = path.join(__dirname, "release-canonical.js");
const PROBE = path.join(__dirname, "..", "hooks", "network-path-probe.test-helper.js");
const SHARES = [
  ["slashes", "//host.invalid/share"],
  ["backslashes", "\\\\host.invalid\\share"],
];

function sandbox(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "release-net-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = path.join(base, "product");
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  return { base, root };
}

function child(base, code, args) {
  const out = path.join(base, "calls.txt");
  const r = spawnSync(process.execPath, ["--require", PROBE, "-e", code, SCRIPT, ...args], {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, NETPATH_PROBE_OUT: out },
  });
  const calls = fs.existsSync(out) ? fs.readFileSync(out, "utf8").split(/\r?\n/).filter(Boolean) : [];
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls };
}

const LOCATE = "const [s, root, opt] = process.argv.slice(1); process.stdout.write(JSON.stringify(require(s).locateCanonical(opt || null, root)));";

for (const [shape, share] of SHARES) {
  test(`a network mc.source (${shape}) is refused with no fs call`, (t) => {
    const { base, root } = sandbox(t);
    fs.writeFileSync(path.join(root, ".claude", "manifest.json"), JSON.stringify({ mc: { source: share } }));
    const r = child(base, LOCATE, [root, ""]);
    assert.deepStrictEqual(r.calls, [], `fs calls carried the network path: ${r.calls.join(", ")}`);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout, "null");
    assert.match(r.stderr, /a network path is refused: \.claude\/manifest\.json mc\.source/);
    assert.ok(!/host\.invalid/i.test(r.stderr), "the value is not echoed");
  });

  test(`a network --canonical (${shape}) stops stage 0 with no fs call and no other folder taken`, (t) => {
    const { base, root } = sandbox(t);
    const sibling = path.join(base, "master-console");
    for (const sub of [".claude", "framework"]) fs.mkdirSync(path.join(sibling, sub), { recursive: true });
    fs.writeFileSync(path.join(sibling, "version.json"), "{}");
    const r = child(base, LOCATE, [root, share]);
    assert.deepStrictEqual(r.calls, [], `fs calls carried the network path: ${r.calls.join(", ")}`);
    assert.strictEqual(r.stdout, "null", r.stderr);
    const run = child(base, "const [s, c] = process.argv.slice(1); require(s).run({ canonical: c, version: 'patch', resumeFrom: 0, stopAfter: '0' }).then((x) => process.stdout.write(JSON.stringify(x)));", [share]);
    assert.deepStrictEqual(run.calls, []);
    const receipt = JSON.parse(run.stdout).receipts[0];
    assert.strictEqual(receipt.ok, false);
    assert.match(receipt.what, /a network path is refused: --canonical/);
  });
}
