"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const cHash = require("./lib/content-hash");

const UPDATE = path.join(__dirname, "update.js");
const FROM = "9.9.8";
const TO = "9.9.9";

function write(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

const hashText = (text) => cHash.contentHash(Buffer.from(text), { text: true });

function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-dry-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const source = path.join(base, "source");
  const target = path.join(base, "target");

  write(source, "version.json", JSON.stringify({ version: TO }));
  const shipped = {
    ".claude/commands/edited.md": "upstream changed it\n",
    ".claude/commands/same.md": "same\n",
    ".claude/commands/new.md": "new in this version\n",
  };
  const assets = Object.entries(shipped).map(([dest, text]) => {
    write(source, dest, text);
    return { id: dest, dest, src: dest, owner: "framework", sha256: hashText(text) };
  });
  const capsule = path.join("framework", "releases", TO);
  write(source, path.join(capsule, "release.json"), JSON.stringify({ version: TO }));
  write(source, path.join(capsule, "framework-manifest.json"), JSON.stringify({ version: TO, assets: { skill: assets } }));

  write(target, ".claude/commands/edited.md", "operator edit\n");
  write(target, ".claude/commands/same.md", "same\n");
  write(target, "_mc/commands/same.md", "same\n");
  write(
    target,
    ".claude/framework-installed.json",
    JSON.stringify(
      {
        $schema: "mc/framework-installed/v2",
        installedVersion: FROM,
        source,
        assets: [
          { id: "edited", dest: ".claude/commands/edited.md", owner: "framework", installedHash: hashText("as installed\n") },
          { id: "same", dest: ".claude/commands/same.md", owner: "framework", installedHash: hashText("same\n") },
        ],
        userModified: [],
      },
      null,
      2,
    ) + "\n",
  );
  return { source, target };
}

function runUpdate({ target }, extra) {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: target };
  return spawnSync(process.execPath, [UPDATE, "--to", TO, "--target", target, "--no-handoff", ...extra], {
    cwd: target,
    env,
    encoding: "utf8",
    timeout: 120_000,
  });
}

const lines = (stderr) => stderr.split(/\r?\n/);
const sourceLine = (source) => `[update] applying release ${TO} from ${source}`;

test("--apply names a --source in one line, ahead of its first write", (t) => {
  const fx = setup(t);
  const r = runUpdate(fx, ["--source", fx.source, "--apply", "--reconcile-baseline"]);
  const out = lines(r.stderr);
  const named = out.indexOf(sourceLine(fx.source));
  const wrote = out.findIndex((l) => l.includes("locally edited files recorded"));
  assert.ok(named >= 0, r.stderr);
  assert.ok(wrote > named, r.stderr);
});

test("--apply names a source it found by itself", (t) => {
  const fx = setup(t);
  const r = runUpdate(fx, ["--apply"]);
  assert.ok(lines(r.stderr).includes(sourceLine(fx.source)), r.stderr);
});

test("--apply names a separate --source-root in the same line", (t) => {
  const fx = setup(t);
  const r = runUpdate(fx, ["--source", fx.source, "--source-root", fx.source, "--apply"]);
  assert.ok(lines(r.stderr).includes(`${sourceLine(fx.source)}, files from ${fx.source}`), r.stderr);
});

test("a dry run does not print the line", (t) => {
  const fx = setup(t);
  const r = runUpdate(fx, ["--source", fx.source, "--dry-run"]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(!r.stderr.includes("applying release"), r.stderr);
});
