"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const cHash = require("./lib/content-hash");
const mcEnv = require("../hooks/lib/mc-env");

const ROOT = path.resolve(__dirname, "..", "..");
const UPDATE = path.join(__dirname, "update.js");
const FROM = "2.0.0";
const TO = "2.0.1";
const CMD = ".claude/commands/c.md";
const MIRROR = "_mc/commands/c.md";
const CLEAN = "None — verify with /mc:doctor.";

function write(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}
const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8");
const hashText = (text) => cHash.contentHash(Buffer.from(text), { text: true });
const json = (v) => JSON.stringify(v, null, 2) + "\n";

function setup(t, { to = TO, declared = [], manifestBuildExit = 0, postUpdateChecks = [] } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-close-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const source = path.join(base, "source");
  const target = path.join(base, "target");

  write(source, "version.json", JSON.stringify({ version: to }));
  write(source, CMD, "v2\n");
  write(
    source,
    "scripts/mc/views/populate-source.js",
    `module.exports = require(${JSON.stringify(path.join(__dirname, "views", "populate-source.js"))});\n`,
  );
  const capsule = `framework/releases/${to}`;
  write(source, `${capsule}/release.json`, JSON.stringify({ version: to, migrations: declared, postUpdateChecks }));
  write(source, `${capsule}/checksums.json`, JSON.stringify({ entries: {} }));
  write(source, `${capsule}/framework-manifest.json`, JSON.stringify({
    version: to,
    assets: { skill: [{ id: "c", dest: CMD, src: CMD, owner: "framework", sha256: hashText("v2\n") }] },
  }));

  write(target, CMD, "v1\n");
  write(target, MIRROR, "v1\n");
  write(target, ".claude/paths.json", "{}\n");
  write(target, "scripts/mc/manifest/build.js", `process.exit(${manifestBuildExit});\n`);
  write(target, ".claude/framework-installed.json", json({
    $schema: "mc/framework-installed/v2",
    installedVersion: FROM,
    source,
    assets: [{ id: "c", kind: "skill", dest: CMD, owner: "framework", installedHash: hashText("v1\n") }],
    userModified: [],
  }));
  return { base, source, target, to };
}

function runUpdate(f, { engine = UPDATE, lockedFile = null, flags = ["--apply"], preloads = [] } = {}) {
  const env = { ...process.env };
  for (const name of Object.values(mcEnv.envNames("EVENTS_FILE"))) delete env[name];
  delete env.CLAUDE_PROJECT_DIR;
  const node = preloads.flatMap((p) => ["-r", p]);
  if (lockedFile) {
    const preload = path.join(f.base, "locked.js");
    fs.writeFileSync(preload, [
      'const fs = require("fs");',
      'const path = require("path");',
      "const real = fs.renameSync;",
      `const locked = ${JSON.stringify(path.resolve(f.target, lockedFile))};`,
      "fs.renameSync = (from, to) => {",
      '  if (path.resolve(to) === locked) throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });',
      "  return real(from, to);",
      "};",
      "",
    ].join("\n"));
    node.push("-r", preload);
  }
  return spawnSync(
    process.execPath,
    [...node, engine, "--to", f.to, "--source", f.source, "--target", f.target,
      "--no-handoff", "--no-discover", "--skip-preflight", "--skip-postflight", ...flags],
    { cwd: f.target, env, encoding: "utf8", timeout: 180_000 },
  );
}

function section(stdout, title) {
  const lines = stdout.split(/\r?\n/);
  const at = lines.indexOf(`${title}:`);
  assert.ok(at >= 0, `no "${title}" section:\n${stdout}`);
  const out = [];
  for (let i = at + 1; i < lines.length && lines[i].startsWith("- "); i++) out.push(lines[i].slice(2));
  return out;
}
const txResult = (f) => {
  const dir = path.join(f.target, ".mc", "transactions");
  const tx = fs.readdirSync(dir).filter((n) => fs.statSync(path.join(dir, n)).isDirectory()).sort().pop();
  return JSON.parse(read(dir, `${tx}/result.json`));
};

test("a clean apply reports no risks", (t) => {
  const f = setup(t);
  const r = runUpdate(f);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.deepStrictEqual(section(r.stdout, "Verdict"), ["Update applied"]);
  assert.deepStrictEqual(section(r.stdout, "Risks remaining"), [CLEAN], r.stderr);
  assert.strictEqual(read(f.target, MIRROR), "v2\n");
});

test("a kept mirror file is named under Risks remaining, and the run exits 0", (t) => {
  const f = setup(t);
  write(f.target, MIRROR, "my own\n");
  const r = runUpdate(f);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  const risks = section(r.stdout, "Risks remaining");
  assert.ok(risks.some((l) => l.includes(`kept ${MIRROR}:`)), risks.join("\n"));
  assert.ok(!risks.includes(CLEAN));
});

test("a failed manifest build is named under Risks remaining, and the run exits 0", (t) => {
  const f = setup(t, { manifestBuildExit: 1 });
  const r = runUpdate(f);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  const risks = section(r.stdout, "Risks remaining");
  assert.ok(risks.some((l) => l.includes("manifest build.js exited 1")), risks.join("\n"));
});

function setupWithOwnFile(t) {
  const f = setup(t);
  const manifestFile = `framework/releases/${f.to}/framework-manifest.json`;
  const manifest = JSON.parse(read(f.source, manifestFile));
  const version = read(f.source, "version.json");
  manifest.assets.skill.push({ id: "v", dest: "version.json", src: "version.json", owner: "framework", sha256: hashText(version) });
  write(f.source, manifestFile, JSON.stringify(manifest));
  const real = JSON.stringify(path.join(__dirname, "manifest", "build.js"));
  write(f.target, "scripts/mc/manifest/build.js", [
    'const { spawnSync } = require("child_process");',
    `const r = spawnSync(process.execPath, [${real}, ...process.argv.slice(2)], { stdio: "inherit" });`,
    "process.exit(r.status);",
    "",
  ].join("\n"));
  write(f.target, "src/index.js", "// the product's own\n");
  return f;
}

test("a project's own files are no risk after an update", (t) => {
  const f = setupWithOwnFile(t);
  const r = runUpdate(f);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.deepStrictEqual(section(r.stdout, "Risks remaining"), [CLEAN], r.stderr);
  const paths = JSON.parse(read(f.target, "_mc/MANIFEST.json")).paths;
  assert.strictEqual(paths["src/index.js"], undefined);
});

test("an app's own version.json that is kept does not make the manifest step a risk", (t) => {
  const f = setupWithOwnFile(t);
  const own = JSON.stringify({ name: "app", version: "1.4.0" });
  write(f.target, "version.json", own);
  const r = runUpdate(f);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.strictEqual(read(f.target, "version.json"), own, "the app's version.json is kept");
  const risks = section(r.stdout, "Risks remaining");
  assert.ok(!risks.some((l) => l.includes("manifest build.js")), risks.join("\n"));
  const manifest = JSON.parse(read(f.target, "_mc/MANIFEST.json"));
  assert.strictEqual(manifest.mcVersion, TO);
  assert.strictEqual(manifest.paths["src/index.js"], undefined);
});

test("a mirror file that cannot be written ends the run with failures, applied and not rolled back", (t) => {
  const f = setup(t);
  const r = runUpdate(f, { lockedFile: MIRROR });

  assert.strictEqual(r.status, 1, r.stderr + r.stdout);
  assert.deepStrictEqual(section(r.stdout, "Verdict"), ["Update applied with failures"]);
  const risks = section(r.stdout, "Risks remaining");
  assert.ok(risks.some((l) => l.includes(`could not write ${MIRROR}`)), risks.join("\n"));
  assert.deepStrictEqual(section(r.stdout, "Recommended next action"), [
    `Close the program that holds ${MIRROR}, then run the update again; the file is replaced then. The update itself is applied and stays applied.`,
  ]);
  assert.match(r.stderr, /The update is applied and stays applied — this is NOT a rollback\./);
  assert.doesNotMatch(r.stdout + r.stderr, /post-update checks failed|consider rollback|--rollback/);
  assert.strictEqual(txResult(f).outcome, "committed");
  assert.strictEqual(read(f.target, CMD), "v2\n");
  assert.strictEqual(JSON.parse(read(f.target, ".claude/framework-installed.json")).installedVersion, TO);
  assert.strictEqual(read(f.target, MIRROR), "v1\n");

  const again = runUpdate(f);
  assert.strictEqual(again.status, 0, again.stderr + again.stdout);
  assert.strictEqual(read(f.target, MIRROR), "v2\n");
});

test("--json carries the warnings and the mirror write failures, and exits 1", (t) => {
  const f = setup(t, { manifestBuildExit: 1 });
  const r = runUpdate(f, { lockedFile: MIRROR, flags: ["--apply", "--json"] });
  assert.strictEqual(r.status, 1, r.stderr);
  const out = JSON.parse(r.stdout.slice(r.stdout.indexOf("{\n")));
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.committed, true);
  assert.strictEqual(out.checksFailed, false);
  assert.strictEqual(out.outcome, "committed-with-mirror-write-failures");
  assert.deepStrictEqual(out.mirrorWriteFailures.map((x) => x.mirror), [MIRROR]);
  assert.ok(out.warnings.some((w) => w.includes("manifest build.js exited 1")), out.warnings.join("\n"));
});

function setupAdoptable(t) {
  const f = setup(t);
  const added = ".claude/commands/d.md";
  const settings = "_mc/settings/defaults.json";
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_INDEX_FILE"]) delete env[k];
  const git = (...args) => {
    const r = spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args],
      { cwd: f.source, env, encoding: "utf8" },
    );
    assert.strictEqual(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  write(f.source, added, "d1\n");
  write(f.source, settings, '{"v":1}\n');
  git("init", "-q");
  git("add", added, settings);
  git("commit", "-q", "--no-verify", "-m", "installed");
  const commit = git("rev-parse", "HEAD");
  write(f.source, added, "d2\n");
  write(f.source, settings, '{"v":2}\n');

  const manifestFile = `framework/releases/${f.to}/framework-manifest.json`;
  const manifest = JSON.parse(read(f.source, manifestFile));
  manifest.assets.skill.push({ id: "d", dest: added, src: added, owner: "framework", sha256: hashText("d2\n") });
  write(f.source, manifestFile, JSON.stringify(manifest));
  const record = JSON.parse(read(f.target, ".claude/framework-installed.json"));
  write(f.target, ".claude/framework-installed.json", json({ ...record, installedCommit: commit }));
  write(f.target, "_mc/commands/d.md", "d1\n");
  write(f.target, settings, '{"v":1}\n');
  return { ...f, commit, adopted: ["_mc/commands/d.md", settings] };
}

test("every mirror file replaced because it held the installed copy is named under What changed", (t) => {
  const f = setupAdoptable(t);
  const r = runUpdate(f);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.deepStrictEqual(
    section(r.stdout, "What changed").slice(1),
    f.adopted.map((m) => `refreshed ${m} (it held exactly the copy installed from commit ${f.commit.slice(0, 7)})`),
    r.stderr,
  );
});

test("--json carries the files replaced because they held the installed copy", (t) => {
  const f = setupAdoptable(t);
  const r = runUpdate(f, { flags: ["--apply", "--json"] });
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.slice(r.stdout.indexOf("{\n")));
  assert.deepStrictEqual(out.adopted, f.adopted.map((mirror) => ({ mirror, evidence: `commit ${f.commit.slice(0, 7)}` })));
});

test("after a failed check, the version is called updated only when the install record was written", (t) => {
  const failing = () => {
    const f = setup(t, { postUpdateChecks: ["node scripts/fail.js"] });
    write(f.target, "scripts/fail.js", "process.exit(1);\n");
    return f;
  };
  const written = runUpdate(failing());
  assert.strictEqual(written.status, 1, written.stderr + written.stdout);
  assert.match(written.stderr, /post-update checks failed\. The files were applied and the installed version was updated —/);

  const f = failing();
  const preload = path.join(f.base, "outside.js");
  fs.writeFileSync(preload, [
    `const tx = require(${JSON.stringify(path.join(__dirname, "transaction.js"))});`,
    "const real = tx.outsideRoot;",
    'tx.outsideRoot = (root, abs) => (String(abs).endsWith("framework-installed.json") ? "the install record is a link out" : real(root, abs));',
    "",
  ].join("\n"));
  const refused = runUpdate(f, { preloads: [preload] });
  assert.strictEqual(refused.status, 1, refused.stderr + refused.stdout);
  assert.match(refused.stderr, /post-update checks failed\. The files were applied, but the installed version was NOT recorded —/);
  assert.doesNotMatch(refused.stderr, /installed version was updated/);
  assert.strictEqual(JSON.parse(read(f.target, ".claude/framework-installed.json")).installedVersion, FROM);
});

const partial = fs.existsSync(path.join(ROOT, "scripts", "mc", "migrations-loader.js")) ? false : "the engine is not in this copy";

test("the planned and ran migration counts count the same chain, before-check steps included", { skip: partial }, (t) => {
  const f = setup(t, { to: "2.0.2", declared: ["001-first"] });
  const engine = path.join(f.base, "engine");
  fs.cpSync(path.join(ROOT, "scripts"), path.join(engine, "scripts"), { recursive: true });
  const step = (dir, from, to, phase) =>
    write(engine, `migrations/${dir}/001-step.js`,
      `module.exports = { id: ${JSON.stringify(dir)}, from: "${from}", to: "${to}", description: "step"${phase}, apply: () => ({ ok: true }) };\n`);
  step("2.0.0-to-2.0.1", "2.0.0", "2.0.1", ', phase: "before-preflight"');
  step("2.0.1-to-2.0.2", "2.0.1", "2.0.2", "");

  const r = runUpdate(f, { engine: path.join(engine, "scripts", "mc", "update.js") });

  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /^ {2}Migrations: 2$/m);
  assert.match(section(r.stdout, "What changed")[0], /; 2 migration\(s\) ran$/);
  assert.match(section(r.stdout, "What was tested")[0], /^2\/2 migration\(s\) ran,/);
});

const RETIRED_SKILL = ".claude/commands/old-skill.md";
const SKILL_LINE = `a skill that a past release retired is still installed, and Claude Code still loads it: ${RETIRED_SKILL}; delete it by hand`;
function setupRetired(t, { body = "old\n", named = false } = {}) {
  const f = setup(t);
  const manifestFile = `framework/releases/${f.to}/framework-manifest.json`;
  const manifest = JSON.parse(read(f.source, manifestFile));
  const version = read(f.source, "version.json");
  manifest.assets.skill.push({ id: "v", dest: "version.json", src: "version.json", owner: "framework", sha256: hashText(version) });
  write(f.source, manifestFile, JSON.stringify(manifest));
  write(f.target, "framework/retired-files.json", json({
    $schema: "mc/retired-files/v1",
    files: { [RETIRED_SKILL]: { last: "1.9.0", sha256: [hashText("old\n")] } },
  }));
  if (body !== null) write(f.target, RETIRED_SKILL, body);
  if (named) {
    write(f.target, "framework/releases/0.0.1/framework-manifest.json", json({ assets: { skill: [{ dest: RETIRED_SKILL }] } }));
  }
  return f;
}
const retiredLines = (r) => r.stdout.split(/\r?\n/).filter((l) => l.includes("a past release retired"));

test("a retired skill still installed is named once under Risks remaining, an edited or absent one is not", (t) => {
  const r = runUpdate(setupRetired(t));
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.deepStrictEqual(retiredLines(r), [`- ${SKILL_LINE}`], r.stdout + r.stderr);
  assert.ok(section(r.stdout, "Risks remaining").includes(SKILL_LINE));
  for (const body of [null, "my own words\n"]) {
    const other = runUpdate(setupRetired(t, { body }));
    assert.strictEqual(other.status, 0, other.stderr + other.stdout);
    assert.deepStrictEqual(retiredLines(other), [], String(body));
  }
});

test("a failure to tell which retired files still load gives no line and does not fail the update", (t) => {
  const good = runUpdate(setupRetired(t));
  assert.deepStrictEqual(retiredLines(good), [`- ${SKILL_LINE}`], good.stdout + good.stderr);

  const damaged = setupRetired(t);
  write(damaged.target, "framework/retired-files.json", "{ nope");
  const thrown = setupRetired(t);
  const preload = path.join(thrown.base, "boom.js");
  fs.writeFileSync(preload, [
    'const path = require("path");',
    "const join = path.join;",
    "path.join = (...parts) => {",
    '  if (parts.includes("retired-files.json") && /\\bloadedLeftovers\\b/.test(new Error().stack)) throw new Error("boom");',
    "  return join(...parts);",
    "};",
    "",
  ].join("\n"));
  for (const r of [runUpdate(damaged), runUpdate(thrown, { preloads: [preload] })]) {
    assert.strictEqual(r.status, 0, r.stderr + r.stdout);
    assert.deepStrictEqual(section(r.stdout, "Verdict"), ["Update applied"]);
    assert.deepStrictEqual(retiredLines(r), []);
  }
});

test("an edited retired skill that an old release list names is not offered for deleting", (t) => {
  const shipped = runUpdate(setupRetired(t, { named: true }));
  assert.deepStrictEqual(retiredLines(shipped), [`- ${SKILL_LINE}`], shipped.stdout + shipped.stderr);
  const edited = runUpdate(setupRetired(t, { named: true, body: "my own words\n" }));
  assert.strictEqual(edited.status, 0, edited.stderr + edited.stdout);
  assert.deepStrictEqual(retiredLines(edited), []);
});
