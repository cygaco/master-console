"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const LF = path.join(__dirname, "lf-normalize-target.js");
const PRUNE = path.join(__dirname, "prune-installed-assets.js");
const BOOTSTRAP = path.join(__dirname, "manifest", "bootstrap.js");
const LF_TEXT = "one\ntwo\n";
const CRLF_TEXT = "one\r\ntwo\r\n";
const HASH = crypto.createHash("sha256").update(LF_TEXT).digest("hex");

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function sandbox(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "mc-record-paths-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const target = path.join(base, "proj");
  fs.mkdirSync(path.join(target, ".claude"), { recursive: true });
  return { base, target };
}

function record(target, body) {
  write(path.join(target, ".claude", "framework-installed.json"), JSON.stringify(body));
}

const run = (script, args, cwd) =>
  spawnSync(process.execPath, [script, ...args], {
    cwd,
    env: { ...process.env, CLAUDE_PROJECT_DIR: cwd },
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
  });

function outsideAndLink({ base, target }) {
  const outside = path.join(base, "elsewhere");
  write(path.join(outside, "linked.txt"), CRLF_TEXT);
  fs.symlinkSync(outside, path.join(target, "linked"), process.platform === "win32" ? "junction" : "dir");
  return outside;
}

const skippedLine = (stderr, dest) => stderr.split(/\r?\n/).some((l) => /skipped/.test(l) && l.includes(JSON.stringify(dest)));

test("lf-normalize-target leaves a file outside the target alone and names the record's path", (t) => {
  const fx = sandbox(t);
  const up = path.join(fx.base, "outside.txt");
  write(up, CRLF_TEXT);
  const absolute = path.join(fx.base, "absolute.txt");
  write(absolute, CRLF_TEXT);
  const outside = outsideAndLink(fx);
  write(path.join(fx.target, "inside.txt"), CRLF_TEXT);
  const bad = ["../outside.txt", absolute, "linked/linked.txt"];
  record(fx.target, { assets: [...bad, "inside.txt"].map((dest) => ({ dest, installedHash: HASH })) });

  const r = run(LF, ["--target", fx.target], fx.target);

  assert.strictEqual(r.status, 0, r.stderr);
  for (const file of [up, absolute, path.join(outside, "linked.txt")]) {
    assert.strictEqual(fs.readFileSync(file, "utf8"), CRLF_TEXT, `${file} was written`);
  }
  for (const dest of bad) assert.ok(skippedLine(r.stderr, dest), `${dest} is not named:\n${r.stderr}`);
  assert.strictEqual(fs.readFileSync(path.join(fx.target, "inside.txt"), "utf8"), LF_TEXT);
  assert.deepStrictEqual(JSON.parse(r.stdout).counts, { already_lf: 0, normalized: 1, modified: 0, missing: 0 });
});

test("prune-installed-assets does not look through a record path that leaves the target, and keeps its entry", (t) => {
  const fx = sandbox(t);
  write(path.join(fx.base, "outside.txt"), "x\n");
  outsideAndLink(fx);
  write(path.join(fx.target, "inside.txt"), "x\n");
  const bad = ["../outside.txt", "../not-there.txt", path.join(fx.base, "absolute.txt"), "linked/not-there.txt"];
  record(fx.target, { assets: [...bad, "inside.txt", "gone.txt"].map((dest) => ({ dest })) });

  const r = run(PRUNE, ["--target", fx.target], fx.target);

  assert.strictEqual(r.status, 0, r.stderr);
  for (const dest of bad) assert.ok(skippedLine(r.stderr, dest), `${dest} is not named:\n${r.stderr}`);
  const after = JSON.parse(fs.readFileSync(path.join(fx.target, ".claude", "framework-installed.json"), "utf8"));
  assert.deepStrictEqual(after.assets.map((a) => a.dest), [...bad, "inside.txt"]);
});

function copySource(dir) {
  write(path.join(dir, "framework", "commands", "x.md"), "from that folder\n");
}

function installedProject(fx, source) {
  write(path.join(fx.target, ".claude", "settings.json"), "{}");
  record(fx.target, source ? { source } : {});
}

const PLANTS = [
  ["the install record's source", (fx) => {
    copySource(path.join(fx.base, "planted"));
    installedProject(fx, path.join(fx.base, "planted"));
  }],
  ...["master-console", "MC", "mc", "Warpos"].map((name) => [
    `a folder beside the project named ${name}`,
    (fx) => {
      copySource(path.join(fx.base, name));
      installedProject(fx);
    },
  ]),
];

for (const [name, plant] of PLANTS) {
  test(`bootstrap without --source does not copy from ${name}`, (t) => {
    const fx = sandbox(t);
    plant(fx);
    const r = run(BOOTSTRAP, ["--root", fx.target, "--skip-views", "--skip-validate"], fx.target);
    assert.ok(!fs.existsSync(path.join(fx.target, "_mc")), "files were copied");
    assert.strictEqual(r.status, 3, `${r.stdout}\n${r.stderr}`);
    assert.strictEqual(r.stderr.trim(), "bootstrap: pass the Master Console folder to copy from: --source <folder>.");
  });
}

test("bootstrap with --source plans the copy from that folder", (t) => {
  const fx = sandbox(t);
  copySource(path.join(fx.base, "chosen"));
  installedProject(fx, path.join(fx.base, "planted"));
  const r = run(BOOTSTRAP, ["--root", fx.target, "--source", path.join(fx.base, "chosen"), "--dry-run", "--json"], fx.target);
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.source, path.join(fx.base, "chosen"));
  assert.strictEqual(out.sourceVia, "--source flag");
  assert.strictEqual(out.filesCopied, 1);
});
