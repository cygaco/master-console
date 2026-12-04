"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SCRIPTS = path.join(__dirname, "..");
const UPDATE = path.join(__dirname, "update.js");
const LISTER = path.join(__dirname, "list-decisions.js");
const BOOTSTRAP = path.join(__dirname, "manifest", "bootstrap.js");
const RESOLVABLE = path.join(SCRIPTS, "checks", "mc-capsule-resolvable.js");
const PRESENCE = path.join(SCRIPTS, "checks", "mc-migration-presence.js");
const STALENESS = path.join(SCRIPTS, "checks", "mc-staleness.js");
const PROBE = path.join(SCRIPTS, "hooks", "network-path-probe.test-helper.js");
const SHARES = [
  ["slashes", "//host.invalid/MC/framework/releases/0.0.1"],
  ["backslashes", "\\\\host.invalid\\MC\\framework\\releases\\0.0.1"],
];
const VERSION = "99.99.99";

function sandbox(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "update-net-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = path.join(base, "product");
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  return { base, root };
}

function record(root, name, value) {
  fs.writeFileSync(path.join(root, ".claude", name), JSON.stringify(value));
}

function child(base, root, script, args) {
  const out = path.join(base, "calls.txt");
  fs.rmSync(out, { force: true });
  const env = { ...process.env, NETPATH_PROBE_OUT: out, CLAUDE_PROJECT_DIR: root };
  delete env.MC_CANONICAL;
  delete env.WARPOS_CANONICAL;
  const r = spawnSync(process.execPath, ["--require", PROBE, script, ...args], {
    encoding: "utf8",
    windowsHide: true,
    cwd: root,
    env,
  });
  const calls = fs.existsSync(out) ? fs.readFileSync(out, "utf8").split(/\r?\n/).filter(Boolean) : [];
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, said: `${r.stdout}\n${r.stderr}`, calls };
}

function noCalls(r) {
  assert.deepStrictEqual(r.calls, [], `calls carried the network path: ${r.calls.join(", ")}\n${r.said}`);
  assert.ok(!/host\.invalid/i.test(r.said), `the value is not echoed:\n${r.said}`);
}

function goodSibling(base) {
  const dir = path.join(base, "master-console");
  const capsule = path.join(dir, "framework", "releases", VERSION);
  fs.mkdirSync(capsule, { recursive: true });
  fs.writeFileSync(path.join(dir, "version.json"), JSON.stringify({ version: VERSION }));
  fs.writeFileSync(path.join(capsule, "release.json"), JSON.stringify({ version: VERSION }));
}

for (const [shape, share] of SHARES) {
  for (const mode of ["--dry-run", "--apply"]) {
    for (const flag of ["--source", "--source-root"]) {
      test(`update ${mode}: a network ${flag} (${shape}) stops the run with no call and no other source taken`, (t) => {
        const { base, root } = sandbox(t);
        goodSibling(base);
        const r = child(base, root, UPDATE, ["--to", VERSION, "--target", root, flag, share, mode]);
        noCalls(r);
        assert.notStrictEqual(r.status, 0, r.said);
        assert.match(r.stderr, new RegExp(`a network path is refused: ${flag}\\b`));
        assert.ok(!/using canonical at|using the newer update engine/.test(r.said), r.said);
      });
    }

    for (const [name, value, where] of [
      ["manifest.json", { mc: { source: share } }, /a network path is refused: \.claude\/manifest\.json mc\.source/],
      ["framework-installed.json", { source: share }, /a network path is refused: \.claude\/framework-installed\.json source/],
    ]) {
      test(`update ${mode}: a network source in ${name} (${shape}) is refused with no call`, (t) => {
        const { base, root } = sandbox(t);
        record(root, name, value);
        const r = child(base, root, UPDATE, ["--to", VERSION, "--target", root, mode]);
        noCalls(r);
        assert.match(r.stderr, where);
      });
    }
  }

  test(`the capsule check: network hints (${shape}) are refused with no call`, (t) => {
    const { base, root } = sandbox(t);
    record(root, "manifest.json", { mc: { source: share } });
    record(root, "framework-installed.json", { source: share });
    const r = child(base, root, RESOLVABLE, ["--to", VERSION, "--target", root, "--json"]);
    noCalls(r);
    assert.match(r.stderr, /a network path is refused: \.claude\/manifest\.json mc\.source/);
    assert.match(r.stderr, /a network path is refused: \.claude\/framework-installed\.json source/);
    assert.strictEqual(JSON.parse(r.stdout).status, "red");
  });

  test(`the capsule check: a network --source (${shape}) is red with no call and no other source taken`, (t) => {
    const { base, root } = sandbox(t);
    goodSibling(base);
    const r = child(base, root, RESOLVABLE, ["--to", VERSION, "--target", root, "--source", share, "--json"]);
    noCalls(r);
    const out = JSON.parse(r.stdout);
    assert.strictEqual(out.status, "red");
    assert.match(out.reason, /a network path is refused: --source/);
  });

  test(`the migration check: a network --source (${shape}) is red with no call`, (t) => {
    const { base, root } = sandbox(t);
    const r = child(base, root, PRESENCE, ["--to", VERSION, "--target", root, "--source", share, "--json"]);
    noCalls(r);
    const out = JSON.parse(r.stdout);
    assert.strictEqual(out.status, "red");
    assert.match(out.reason, /a network path is refused: --source/);
  });

  test(`the staleness check: a network install source (${shape}) is refused with no call`, (t) => {
    const { base, root } = sandbox(t);
    record(root, "framework-installed.json", { installedVersion: "0.0.1", source: share });
    const r = child(base, root, STALENESS, ["--json"]);
    noCalls(r);
    assert.match(r.stderr, /a network path is refused: \.claude\/framework-installed\.json source/);
    assert.match(JSON.parse(r.stdout).reason, /a network path is refused/);
  });

  test(`the decision lister: a network --source (${shape}) is refused with no call`, (t) => {
    const { base, root } = sandbox(t);
    const r = child(base, root, LISTER, ["--to", VERSION, "--target", root, "--source", share]);
    noCalls(r);
    assert.notStrictEqual(r.status, 0, r.said);
    assert.match(r.stderr, /a network path is refused: --source/);
  });

  test(`the bootstrap: a network --source (${shape}) is refused with no call and no other source taken`, (t) => {
    const { base, root } = sandbox(t);
    goodSibling(base);
    const r = child(base, root, BOOTSTRAP, ["--root", root, "--source", share, "--dry-run"]);
    noCalls(r);
    assert.strictEqual(r.status, 3, r.said);
    assert.match(r.stderr, /^a network path is refused: --source\r?$/m);
    assert.ok(!/sibling-clone/.test(r.said), r.said);
  });

  test(`the bootstrap: a network install source (${shape}) is refused with no call`, (t) => {
    const { base, root } = sandbox(t);
    record(root, "framework-installed.json", { source: share });
    const r = child(base, root, BOOTSTRAP, ["--root", root, "--dry-run"]);
    noCalls(r);
    assert.match(r.stderr, /^a network path is refused: \.claude\/framework-installed\.json source\r?$/m);
  });
}
