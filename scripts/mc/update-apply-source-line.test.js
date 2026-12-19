"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const cHash = require("./lib/content-hash");
const { noToolsEnv } = require("./lib/older-install.fixture");

const UPDATE = path.join(__dirname, "update.js");
const FROM = "9.9.8";
const TO = "9.9.9";
const NOT_HERE = `The release ${TO} is not in this copy of Master Console. Pass the folder that holds it: --source <folder>.`;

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

test("--apply without --source does not take the folder the install record names", (t) => {
  const fx = setup(t);
  const r = runUpdate(fx, ["--apply"]);
  assert.notStrictEqual(r.status, 0, r.stderr);
  assert.ok(lines(r.stderr).includes(NOT_HERE), r.stderr);
  assert.ok(!r.stderr.includes("applying release"), r.stderr);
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

function releaseFolder(dir, { marker } = {}) {
  const hook = "// shipped hook\n";
  write(dir, "version.json", JSON.stringify({ version: TO }));
  write(dir, ".claude/keep", "");
  write(dir, "scripts/hooks/shipped-hook.js", hook);
  const asset = { id: "shipped-hook", dest: "scripts/hooks/shipped-hook.js", src: "scripts/hooks/shipped-hook.js", owner: "framework", sha256: hashText(hook) };
  write(dir, `framework/releases/${TO}/release.json`, JSON.stringify({ version: TO }));
  write(dir, `framework/releases/${TO}/checksums.json`, JSON.stringify({ entries: {} }));
  write(dir, `framework/releases/${TO}/framework-manifest.json`, JSON.stringify({ version: TO, assets: { hook: [asset] } }));
  for (const name of ["mc-install-baseline", "mc-manifest-honesty", "mc-tracked-transients"]) {
    write(
      dir,
      `scripts/checks/${name}.js`,
      (marker ? `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n` : "") +
        `process.stdout.write(JSON.stringify({ name: ${JSON.stringify(name)}, status: "green", reason: "test" }));\n`,
    );
  }
}

function tree(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const rel = path.relative(root, abs);
      if (e.isDirectory()) {
        out.push(`${rel}/`);
        walk(abs);
      } else out.push(`${rel} ${cHash.rawHash(fs.readFileSync(abs))}`);
    }
  };
  walk(root);
  return out.sort();
}

function project(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "mc-src-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const target = path.join(base, "proj");
  write(target, "README.md", "my project\n");
  return { base, target, marker: path.join(base, "marker.txt") };
}

function update({ base, target }, extra) {
  return spawnSync(process.execPath, [UPDATE, "--to", TO, "--target", target, "--no-handoff", "--skip-postflight", ...extra], {
    cwd: target,
    env: { ...noToolsEnv(base), CLAUDE_PROJECT_DIR: target },
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
  });
}

const record = (source) => JSON.stringify({ installedVersion: FROM, source, assets: [] });

const PLANTS = [
  ["the manifest's mc.source", ({ base, target, marker }) => {
    const dir = path.join(base, "planted");
    releaseFolder(dir, { marker });
    write(target, ".claude/manifest.json", JSON.stringify({ mc: { source: dir } }));
  }],
  ["the install record's source", ({ base, target, marker }) => {
    const dir = path.join(base, "planted");
    releaseFolder(dir, { marker });
    write(target, ".claude/framework-installed.json", record(dir));
  }],
  ["a relative install record source inside the project", ({ target, marker }) => {
    releaseFolder(path.join(target, "planted"), { marker });
    write(target, ".claude/framework-installed.json", record("planted"));
  }],
  ...["master-console", "MC", "mc"].map((name) => [
    `a folder beside the project named ${name}`,
    ({ base, marker }) => releaseFolder(path.join(base, name), { marker }),
  ]),
];

for (const [name, plant] of PLANTS) {
  test(`without --source, ${name} is not taken: one line, nothing changed, nothing run`, (t) => {
    const fx = project(t);
    plant(fx);
    const before = tree(fx.target);
    const r = update(fx, ["--apply"]);
    assert.ok(!fs.existsSync(fx.marker), `the planted folder's script ran:\n${r.stderr}`);
    assert.notStrictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stderr.trim(), NOT_HERE);
    assert.deepStrictEqual(tree(fx.target), before, "the project changed");
    assert.ok(!fs.existsSync(path.join(fx.target, ".mc", "transactions")), "a transaction was opened");
  });
}

test("a dry run and --no-discover stop with the same line", (t) => {
  const fx = project(t);
  releaseFolder(path.join(fx.base, "master-console"));
  for (const extra of [["--dry-run"], ["--apply", "--no-discover"]]) {
    const r = update(fx, extra);
    assert.notStrictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stderr.trim(), NOT_HERE);
  }
});

test("with --source the named folder is applied, whatever the project's own files name", (t) => {
  const fx = project(t);
  const planted = path.join(fx.base, "planted");
  releaseFolder(planted, { marker: fx.marker });
  releaseFolder(path.join(fx.base, "master-console"), { marker: fx.marker });
  write(fx.target, ".claude/manifest.json", JSON.stringify({ mc: { source: planted } }));
  write(fx.target, ".claude/framework-installed.json", record(planted));
  const chosen = path.join(fx.base, "chosen");
  releaseFolder(chosen);
  const r = update(fx, ["--source", chosen, "--apply"]);
  assert.strictEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.ok(lines(r.stderr).includes(sourceLine(chosen)), r.stderr);
  assert.ok(fs.existsSync(path.join(fx.target, "scripts", "hooks", "shipped-hook.js")), "the hook was not installed");
  assert.ok(!fs.existsSync(fx.marker), "a planted folder's script ran");
});
