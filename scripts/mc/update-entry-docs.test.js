"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

for (const k of Object.keys(process.env)) if (k.toUpperCase().startsWith("GIT_")) delete process.env[k];

function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toUpperCase().startsWith("GIT_")) delete env[k];
  return env;
}

const update = require("./update");
const tx = require("./transaction");
const scaffold = require("./scaffold-core");
const entry = require("./update-entry-docs");
const gi = require("../lib/ensure-gitignore-line");
const journal = require("../hooks/lib/journal-paths");

const DOCS = scaffold.FRAMEWORK_DOC_FILES;
const write = (root, rel, text) => {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
};
const read = (root, rel) => fs.readFileSync(path.join(root, rel));
const text = (root, rel) => read(root, rel).toString("utf8");
const silent = () => {};

async function quiet(fn) {
  const origError = console.error;
  const origWarn = console.warn;
  const origWrite = process.stderr.write;
  console.error = console.warn = silent;
  process.stderr.write = () => true;
  try {
    return await fn();
  } finally {
    console.error = origError;
    console.warn = origWarn;
    process.stderr.write = origWrite;
  }
}

const cHash = require("./lib/content-hash");
const frameworkText = (name, v) => `# ${name} framework text ${v}\nline two ${v}\n`;

function product(t, { eol = "\n" } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ued-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const target = path.join(base, "t");
  const source = path.join(base, "s");
  fs.mkdirSync(target, { recursive: true });
  fs.mkdirSync(source, { recursive: true });
  write(source, "version.json", JSON.stringify({ version: "2.3.1" }));
  write(source, "docs/new.md", "# new\n");
  fs.mkdirSync(path.join(source, "framework"), { recursive: true });
  fs.copyFileSync(
    path.join(__dirname, "..", "..", "framework", "paths.registry.json"),
    path.join(source, "framework", "paths.registry.json"),
  );
  const capsule = "framework/releases/2.3.1";
  write(source, `${capsule}/release.json`, JSON.stringify({ version: "2.3.1" }));
  write(source, `${capsule}/framework-manifest.json`, JSON.stringify({
    version: "2.3.1",
    assets: { doc: [{ id: "new", dest: "docs/new.md", src: "docs/new.md", owner: "framework", sha256: "0".repeat(64) }] },
  }));
  write(source, `${capsule}/checksums.json`, JSON.stringify({ entries: {} }));
  write(target, ".claude/framework-installed.json", JSON.stringify({ installedVersion: "2.3.0", assets: [] }) + "\n");

  for (const n of DOCS) write(source, n, frameworkText(n, "old"));
  write(target, ".claude/framework-installed.json", JSON.stringify({
    installedVersion: "2.3.0",
    assets: DOCS.map((n) => ({ id: n, dest: n, kind: "framework_doc", owner: "framework", installedHash: cHash.contentHash(path.join(source, n)) })),
  }) + "\n");
  for (const n of DOCS) write(target, n, `my own top of ${n}${eol}`);
  scaffold.installFrameworkDocs({ target, mcRoot: source, log: silent });
  for (const n of DOCS) fs.appendFileSync(path.join(target, n), `my own bottom of ${n}${eol}`);
  write(target, ".gitignore", `node_modules/${eol}my-secret.txt${eol}`);
  gi.ensureManagedBlock(target, { start: journal.START, end: journal.END, lines: ["old-line/"] });
  fs.appendFileSync(path.join(target, ".gitignore"), `after-block.log${eol}`);
  for (const n of DOCS) write(source, n, frameworkText(n, "new"));
  const opts = { to: "2.3.1", source, sourceRoot: source, target, apply: true, noDiscover: true, skipPreflight: true, skipPostflight: true, refreshEntryFiles: true };
  const snapshot = () => Object.fromEntries([...DOCS, ".gitignore"].map((n) => [n, read(target, n)]));
  return { target, source, opts, snapshot };
}

function outsideBlock(s) {
  const a = s.indexOf(scaffold.FRAMEWORK_BLOCK_START || "<!-- >>> Master Console framework");
  const b = s.indexOf("<!-- <<< Master Console framework <<< -->");
  return a < 0 ? s : s.slice(0, a) + s.slice(b + "<!-- <<< Master Console framework <<< -->".length);
}

for (const [label, eol] of [["LF", "\n"], ["CRLF", "\r\n"]]) {
  test(`an apply refreshes the framework block in all five entry files and keeps the own text (${label})`, async (t) => {
    const fx = product(t, { eol });
    const before = fx.snapshot();
    const r = await quiet(() => update.run(fx.opts));
    assert.strictEqual(r.committed, true, JSON.stringify(r.error));
    for (const n of DOCS) {
      const now = text(fx.target, n);
      assert.ok(now.includes(frameworkText(n, "new").replace(/\n/g, eol)), `${n} has the new text`);
      assert.ok(!now.includes("framework text old"), `${n} lost the old text`);
      assert.strictEqual(outsideBlock(now), outsideBlock(before[n].toString("utf8")), n);
    }
    const g = text(fx.target, ".gitignore");
    assert.ok(g.startsWith(`node_modules/${eol}my-secret.txt${eol}`));
    assert.ok(g.endsWith(`after-block.log${eol}`));
    assert.ok(!g.includes("old-line/"), "the managed block was refreshed");
    assert.ok(journal.journalIgnoreLines(fx.source).every((l) => g.includes(l)));
    assert.deepStrictEqual(r.entryDocs.docs.map((d) => d.action), DOCS.map(() => "update"));
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), "ued-fresh-"));
    t.after(() => fs.rmSync(fresh, { recursive: true, force: true }));
    scaffold.installFrameworkDocs({ target: fresh, mcRoot: fx.source, log: silent });
    for (const n of DOCS) assert.ok(text(fx.target, n).includes(text(fresh, n).replace(/\n$/, "").replace(/\n/g, eol)), n);
  });
}

test("a dry run writes nothing and lists each entry file and the .gitignore block", async (t) => {
  const fx = product(t);
  const before = fx.snapshot();
  const r = await quiet(() => update.run({ ...fx.opts, apply: false, dryRun: true }));
  assert.strictEqual(r.mode, "dry-run");
  assert.deepStrictEqual(fx.snapshot(), before);
  assert.deepStrictEqual(r.entryDocs.docs.map((d) => d.name), DOCS);
  assert.ok(r.entryDocs.docs.every((d) => d.action === "update"));
  assert.strictEqual(r.entryDocs.gitignore.status, "updated");
  const lines = entry.describeEntryDocs(r.entryDocs, { future: true }).join("\n");
  assert.match(lines, /would get the new framework text/);
  assert.match(lines, /\.gitignore block would be refreshed/);
});

test("an undone update leaves the five entry files and .gitignore byte for byte as before", async (t) => {
  const fx = product(t, { eol: "\r\n" });
  const before = fx.snapshot();
  const r = await quiet(() => update.run(fx.opts));
  assert.strictEqual(r.committed, true, JSON.stringify(r.error));
  assert.notDeepStrictEqual(fx.snapshot(), before, "the update changed them");
  const rb = await quiet(() => tx.rollbackTransaction(path.join(fx.target, r.transactionDir), { trigger: "operator" }));
  assert.strictEqual(rb.partial, false);
  assert.deepStrictEqual(fx.snapshot(), before);
});

test("a file with no framework markers from an older install is left alone and named", async (t) => {
  const fx = product(t);
  const legacy = `# mine\n${frameworkText("CODEX.md", "new")}more of mine\n`;
  write(fx.target, "CODEX.md", legacy);
  const r = await quiet(() => update.run(fx.opts));
  assert.strictEqual(r.committed, true, JSON.stringify(r.error));
  assert.strictEqual(text(fx.target, "CODEX.md"), legacy);
  const lines = entry.describeEntryDocs(r.entryDocs).join("\n");
  assert.match(lines, /CODEX\.md left as they are: framework text from an older install, without the managed markers/);
  assert.doesNotMatch(lines, /mc-setup|installer again|Not rewritten/);
});

test("an entry file that is a link out of the project is left alone and named", async (t) => {
  const fx = product(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "ued-out-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const real = path.join(outside, "AGENTS.md");
  fs.writeFileSync(real, "outside bytes\n");
  fs.rmSync(path.join(fx.target, "AGENTS.md"));
  try {
    fs.symlinkSync(real, path.join(fx.target, "AGENTS.md"), "file");
  } catch (e) {
    t.skip(`no symlinks here (${e.code})`);
    return;
  }
  const r = await quiet(() => update.run(fx.opts));
  assert.strictEqual(r.committed, true, JSON.stringify(r.error));
  assert.strictEqual(fs.readFileSync(real, "utf8"), "outside bytes\n");
  const d = r.entryDocs.docs.find((x) => x.name === "AGENTS.md");
  assert.strictEqual(d.action, "left");
  assert.match(entry.describeEntryDocs(r.entryDocs).join("\n"), /Left as it is: AGENTS\.md \(/);
});

test("the closing report carries the entry-file line", async (t) => {
  const fx = product(t);
  const cli = spawnSync(
    process.execPath,
    [path.join(__dirname, "update.js"), "--to", "2.3.1", "--source", fx.source, "--source-root", fx.source, "--no-discover", "--target", fx.target, "--apply", "--skip-preflight", "--skip-postflight", "--refresh-entry-files"],
    { encoding: "utf8", env: { ...cleanEnv(), CLAUDE_PROJECT_DIR: fx.target } },
  );
  assert.match(cli.stdout, /Framework text in the entry files: CLAUDE\.md, AGENTS\.md.* got the new framework text/, cli.stdout + cli.stderr);
});

function legacyProduct(t) {
  const fx = product(t);
  for (const n of DOCS) write(fx.target, n, frameworkText(n, "old"));
  const oldHash = cHash.contentHash(path.join(fx.target, "CLAUDE.md"));
  const newHash = cHash.contentHash(path.join(fx.source, "CLAUDE.md"));
  write(fx.source, "framework/releases/2.3.1/framework-manifest.json", JSON.stringify({
    version: "2.3.1",
    assets: {
      doc: [
        { id: "new", dest: "docs/new.md", src: "docs/new.md", owner: "framework", sha256: "0".repeat(64) },
        { id: "claude", dest: "CLAUDE.md", src: "CLAUDE.md", kind: "framework_doc", mergeStrategy: "append-if-exists", owner: "framework", sha256: newHash },
      ],
    },
  }));
  write(fx.target, ".claude/framework-installed.json", JSON.stringify({
    installedVersion: "2.3.0",
    assets: [{ id: "claude", dest: "CLAUDE.md", kind: "framework_doc", owner: "framework", installedHash: oldHash }],
  }) + "\n");
  return fx;
}
const stepOf = (r) => entry.fileStepWritten({ perFile: r.apply.perFile });

test("a marker-less entry file the file step wrote is reported as having got the new framework text", async (t) => {
  const fx = legacyProduct(t);
  write(fx.target, "AGENTS.md", frameworkText("AGENTS.md", "new"));
  const r = await quiet(() => update.run(fx.opts));
  assert.strictEqual(r.committed, true, JSON.stringify(r.error));
  assert.strictEqual(text(fx.target, "CLAUDE.md"), frameworkText("CLAUDE.md", "new"), "the file step rewrote it");
  const wrote = stepOf(r).written;
  assert.ok(wrote.includes("CLAUDE.md"), JSON.stringify(r.apply.perFile));
  const lines = entry.describeEntryDocs(r.entryDocs, { fileStepWrote: wrote }).join("\n");
  assert.match(lines, /CLAUDE\.md[^\n]*got the new framework text as framework files \(older form, without the managed markers\)/);
  assert.doesNotMatch(lines, /Not rewritten/);
  assert.doesNotMatch(lines, /run the installer again/);
  assert.match(lines, /AGENTS\.md[^\n]*left as they are: framework text from an older install, without the managed markers/);
});

test("a dry run says would get for a marker-less entry file the plan would update", async (t) => {
  const fx = legacyProduct(t);
  write(fx.target, "CLAUDE.md", frameworkText("CLAUDE.md", "new"));
  const dry = await quiet(() => update.run({ ...fx.opts, apply: false, dryRun: true }));
  assert.ok(dry.entryDocsFileStep.includes("CLAUDE.md"), JSON.stringify(dry.entryDocsFileStep));
  const lines = entry.describeEntryDocs(dry.entryDocs, { future: true, fileStepWrote: dry.entryDocsFileStep }).join("\n");
  assert.match(lines, /CLAUDE\.md[^\n]*would get the new framework text as framework files/);
});

test("a marker-less entry file the person edited and the file step did not write is left as it is, without installer advice", async (t) => {
  const fx = legacyProduct(t);
  const edited = `# mine\n${frameworkText("CLAUDE.md", "new")}my own edit\n`;
  write(fx.target, "CLAUDE.md", edited);
  const r = await quiet(() => update.run(fx.opts));
  assert.strictEqual(r.committed, true, JSON.stringify(r.error));
  assert.strictEqual(text(fx.target, "CLAUDE.md"), edited);
  const wrote = stepOf(r).written;
  assert.ok(!wrote.includes("CLAUDE.md"));
  const lines = entry.describeEntryDocs(r.entryDocs, { fileStepWrote: wrote }).join("\n");
  assert.match(lines, /CLAUDE\.md[^\n]*left as they are: framework text from an older install, without the managed markers/);
  assert.doesNotMatch(lines, /mc-setup|installer again|Not rewritten/);
});

const { execFileSync } = require("child_process");
function git(cwd, ...args) {
  const env = cleanEnv();
  return execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.autocrlf=false", "-c", "core.hooksPath=.none", "-c", "commit.gpgsign=false", ...args],
    { cwd, env, encoding: "utf8" },
  ).trim();
}
const paras = (a, c) => `# CLAUDE framework\n\npara A ${a}\n\npara B\n\npara C ${c}\n\npara D\n\npara E\n`;

function gitProduct(t, { markers }) {
  const fx = product(t);
  git(fx.source, "init", "-q");
  write(fx.source, "CLAUDE.md", paras("v1", "v1"));
  git(fx.source, "add", "--", "CLAUDE.md");
  git(fx.source, "commit", "-q", "-m", "v1");
  const v1 = git(fx.source, "rev-parse", "HEAD");
  const v1Hash = cHash.contentHash(path.join(fx.source, "CLAUDE.md"));
  write(fx.source, "CLAUDE.md", paras("v1", "v2"));
  const v2Hash = cHash.contentHash(path.join(fx.source, "CLAUDE.md"));
  write(fx.source, "framework/releases/2.3.1/framework-manifest.json", JSON.stringify({
    version: "2.3.1",
    assets: {
      doc: [
        { id: "new", dest: "docs/new.md", src: "docs/new.md", owner: "framework", sha256: "0".repeat(64) },
        { id: "claude", dest: "CLAUDE.md", src: "CLAUDE.md", kind: "framework_doc", mergeStrategy: "append-if-exists", owner: "framework", sha256: v2Hash },
      ],
    },
  }));
  write(fx.target, ".claude/framework-installed.json", JSON.stringify({
    installedVersion: "2.3.0",
    installedCommit: v1,
    assets: [{ id: "claude", dest: "CLAUDE.md", kind: "framework_doc", owner: "framework", installedHash: v1Hash }],
  }) + "\n");
  if (markers) {
    const v1Src = fs.mkdtempSync(path.join(os.tmpdir(), "ued-v1-"));
    t.after(() => fs.rmSync(v1Src, { recursive: true, force: true }));
    write(v1Src, "CLAUDE.md", paras("v1", "v1"));
    write(fx.target, "CLAUDE.md", "my own top\n");
    scaffold.installFrameworkDocs({ target: fx.target, mcRoot: v1Src, log: silent });
    const live = text(fx.target, "CLAUDE.md").replace("para A v1\n", "para A v1 MY EDIT INSIDE THE BLOCK\n");
    write(fx.target, "CLAUDE.md", live);
  } else {
    write(fx.target, "CLAUDE.md", paras("v1", "v1").replace("para A v1", "para A v1 MY EDIT"));
  }
  return fx;
}

test("the entry step's measure: the record's installedHash is the hash of the shipped file; the block holds it without its trailing newline", async (t) => {
  const fx = product(t);
  const rec = JSON.parse(text(fx.target, ".claude/framework-installed.json")).assets.find((a) => a.dest === "CLAUDE.md");
  const inner = text(fx.target, "CLAUDE.md").split("\n").slice(1, -2);
  const block = text(fx.target, "CLAUDE.md");
  const a = block.indexOf("\n", block.indexOf(">>> -->")) + 1;
  const b = block.indexOf("\n<!-- <<<");
  const blockText = block.slice(a, b);
  assert.ok(inner.length > 0);
  assert.notStrictEqual(cHash.contentHash(Buffer.from(blockText, "utf8"), { text: true }), rec.installedHash, "block text alone differs by the trailing newline");
  assert.strictEqual(cHash.contentHash(Buffer.from(blockText + "\n", "utf8"), { text: true }), rec.installedHash, "block text + one newline = the shipped file's hash");
});

test("(a) a marker-less entry file the file step MERGED is reported as merged, not left", async (t) => {
  const fx = gitProduct(t, { markers: false });
  const r = await quiet(() => update.run(fx.opts));
  assert.strictEqual(r.committed, true, JSON.stringify(r.error));
  const row = r.apply.perFile.find((p) => p.dest === "CLAUDE.md");
  assert.strictEqual(row.status, "merged", JSON.stringify(row));
  assert.match(text(fx.target, "CLAUDE.md"), /MY EDIT/);
  assert.match(text(fx.target, "CLAUDE.md"), /para C v2/);
  const step = entry.fileStepWritten({ perFile: r.apply.perFile });
  assert.ok(step.merged.includes("CLAUDE.md"));
  const lines = entry.describeEntryDocs(r.entryDocs, { fileStepWrote: step.written, fileStepMerged: step.merged }).join("\n");
  assert.match(lines, /CLAUDE\.md[^\n]*got the new framework text as framework files, merged with the text already in the file \(older form, without the managed markers\)/);
  assert.doesNotMatch(lines, /CLAUDE\.md[^\n]*left as they are/);
  assert.doesNotMatch(lines, /Not rewritten/);
});

test("(b) the dry run for the same file says would get ... would be merged", async (t) => {
  const fx = gitProduct(t, { markers: false });
  const dry = await quiet(() => update.run({ ...fx.opts, apply: false, dryRun: true }));
  const step = entry.fileStepWritten({ decisions: [{ dest: "CLAUDE.md", category: "MERGE_CLEAN" }] });
  assert.deepStrictEqual(step, { written: ["CLAUDE.md"], merged: ["CLAUDE.md"] });
  assert.deepStrictEqual(dry.entryDocsFileStepMerged, ["CLAUDE.md"], JSON.stringify(dry.entryDocsFileStepMerged));
  const lines = entry.describeEntryDocs(dry.entryDocs, { future: true, fileStepWrote: dry.entryDocsFileStep, fileStepMerged: dry.entryDocsFileStepMerged }).join("\n");
  assert.match(lines, /CLAUDE\.md[^\n]*would get the new framework text as framework files, would be merged with the text already in the file/);
});

test("(c) an edit the person made inside the framework block survives the update and is named", async (t) => {
  const fx = gitProduct(t, { markers: true });
  const r = await quiet(() => update.run(fx.opts));
  assert.strictEqual(r.committed, true, JSON.stringify(r.error));
  assert.strictEqual(r.apply.perFile.find((p) => p.dest === "CLAUDE.md").status, "merged", "the file step really merged the in-block edit");
  assert.match(text(fx.target, "CLAUDE.md"), /MY EDIT INSIDE THE BLOCK/, "the person's in-block line is still in the live file");
  const step = entry.fileStepWritten({ perFile: r.apply.perFile });
  assert.ok(step.merged.includes("CLAUDE.md"));
  const lines = entry.describeEntryDocs(r.entryDocs, { fileStepWrote: step.written, fileStepMerged: step.merged }).join("\n");
  assert.match(lines, /CLAUDE\.md got the new framework text as framework files, merged with the text already in the file \(the text inside the framework block was not the text the install wrote\)/);
  assert.doesNotMatch(lines, /CLAUDE\.md[^\n]*left as they are/);
});

test("(c2) an edited block the file step did NOT write is still reported as left, with the engine-folder pointer", async (t) => {
  const fx = gitProduct(t, { markers: true });
  const r = await quiet(() => update.run(fx.opts));
  const lines = entry.describeEntryDocs(r.entryDocs).join("\n");
  assert.match(lines, /CLAUDE\.md left as they are: the text inside the framework block is not the text the install wrote \(the text there is kept\); the new framework text is in the engine folder's CLAUDE\.md/);
});

test("(e) a block nobody edited, whose installed hash is missing from the record, is not reported as edited", async (t) => {
  const fx = product(t);
  write(fx.target, ".claude/framework-installed.json", JSON.stringify({ installedVersion: "2.3.0", assets: [] }) + "\n");
  const before = fx.snapshot();
  const plan = entry.planEntryDocs({ target: fx.target, mcRoot: fx.source, record: { assets: [] } });
  assert.ok(plan.docs.every((d) => d.action === "unverified"), JSON.stringify(plan.docs));
  const lines = entry.describeEntryDocs(plan).join("\n");
  assert.doesNotMatch(lines, /the text there is kept/);
  assert.match(lines, /CLAUDE\.md left as it is: the update could not tell whether the text inside the framework block was edited/);
  entry.applyEntryDocs({ target: fx.target, mcRoot: fx.source, record: { assets: [] } });
  for (const n of DOCS) assert.strictEqual(text(fx.target, n), before[n].toString("utf8"), `${n} is left byte for byte (the writes are unchanged)`);
});

test("(d) a block holding exactly the text the install wrote is refreshed; the own text outside stays byte for byte", async (t) => {
  const fx = product(t);
  const before = fx.snapshot();
  const r = await quiet(() => update.run(fx.opts));
  assert.strictEqual(r.committed, true, JSON.stringify(r.error));
  for (const n of DOCS) {
    assert.ok(text(fx.target, n).includes(frameworkText(n, "new")), n);
    assert.strictEqual(outsideBlock(text(fx.target, n)), outsideBlock(before[n].toString("utf8")), n);
  }
  assert.ok(r.entryDocs.docs.every((d) => d.action === "update"));
});

const OFF_LINE = /The separate refresh of the framework block in the entry files \(CLAUDE\.md and the like\) did not run: it is off in this release\. Run the update with --refresh-entry-files to turn it on\./;
const OFF_LINE_DRY = /The separate refresh of the framework block in the entry files \(CLAUDE\.md and the like\) will not run: it is off in this release\. Run the update with --refresh-entry-files to turn it on\./;
function cliUpdate(fx, extra) {
  return spawnSync(
    process.execPath,
    [path.join(__dirname, "update.js"), "--to", "2.3.1", "--source", fx.source, "--source-root", fx.source, "--no-discover", "--target", fx.target, "--skip-preflight", "--skip-postflight", ...extra],
    { encoding: "utf8", env: { ...cleanEnv(), CLAUDE_PROJECT_DIR: fx.target } },
  );
}

test("(off-i) an apply without --refresh-entry-files leaves the entry files byte for byte and prints the one line", (t) => {
  const fx = product(t);
  const before = fx.snapshot();
  const cli = cliUpdate(fx, ["--apply"]);
  assert.match(cli.stdout, OFF_LINE, cli.stdout + cli.stderr);
  assert.doesNotMatch(cli.stdout, /got the new framework text|the text there is kept/);
  for (const n of DOCS) assert.deepStrictEqual(read(fx.target, n), before[n], `${n} is as it was`);
  const rec = JSON.parse(text(fx.target, ".claude/framework-installed.json"));
  assert.strictEqual(rec.installedVersion, "2.3.1");
  assert.ok(fs.existsSync(path.join(fx.target, "docs/new.md")), "the other framework file arrived");
});

test("(off-ii) a dry run without the flag prints the 'will not run' line and plans no entry-file write", async (t) => {
  const fx = product(t);
  const before = fx.snapshot();
  const r = await quiet(() => update.run({ ...fx.opts, refreshEntryFiles: false, apply: false, dryRun: true }));
  assert.strictEqual(r.entryDocs.skipped, "off-by-default");
  const cli = cliUpdate(fx, ["--dry-run"]);
  assert.match(cli.stdout, OFF_LINE_DRY, cli.stdout + cli.stderr);
  assert.doesNotMatch(cli.stdout, /would get the new framework text|\.gitignore block would/);
  assert.deepStrictEqual(fx.snapshot(), before);
});

test("(off-iii) with --refresh-entry-files the block is refreshed and the report says so", (t) => {
  const fx = product(t);
  const cli = cliUpdate(fx, ["--apply", "--refresh-entry-files"]);
  assert.match(cli.stdout, /Framework text in the entry files: CLAUDE\.md, AGENTS\.md.* got the new framework text/, cli.stdout + cli.stderr);
  assert.doesNotMatch(cli.stdout, /refreshing their framework text is off/);
  for (const n of DOCS) assert.ok(text(fx.target, n).includes(frameworkText(n, "new")), n);
});

test("(off-iv) off, apply: a marker-less entry file the file step wrote is named as written, never 'left as they are'", (t) => {
  const fx = legacyProduct(t);
  const cli = cliUpdate(fx, ["--apply"]);
  assert.strictEqual(text(fx.target, "CLAUDE.md"), frameworkText("CLAUDE.md", "new"), "the file step rewrote it");
  assert.match(cli.stdout, OFF_LINE, cli.stdout + cli.stderr);
  assert.doesNotMatch(cli.stdout, /left as they are/);
  assert.doesNotMatch(cli.stdout, /was not refreshed/);
  assert.match(cli.stdout, /The update's file step wrote CLAUDE\.md/, cli.stdout);
});

test("(off-v) off, apply: a marker-less entry file the file step merged is named as merged", (t) => {
  const fx = gitProduct(t, { markers: false });
  const cli = cliUpdate(fx, ["--apply"]);
  assert.match(text(fx.target, "CLAUDE.md"), /para C v2/);
  assert.doesNotMatch(cli.stdout, /left as they are/);
  assert.match(cli.stdout, /The update's file step merged the new framework text into CLAUDE\.md/, cli.stdout);
});

test("(off-vi) off, dry run: the file step's planned write and merge are named and the JSON carries the lists", async (t) => {
  const fx = legacyProduct(t);
  write(fx.target, "CLAUDE.md", frameworkText("CLAUDE.md", "new"));
  const dry = await quiet(() => update.run({ ...fx.opts, refreshEntryFiles: false, apply: false, dryRun: true }));
  assert.strictEqual(dry.entryDocs.skipped, "off-by-default");
  assert.ok(dry.entryDocsFileStep.includes("CLAUDE.md"), JSON.stringify(dry.entryDocsFileStep));
  const cli = cliUpdate(fx, ["--dry-run"]);
  assert.match(cli.stdout, OFF_LINE_DRY, cli.stdout + cli.stderr);
  assert.doesNotMatch(cli.stdout, /left as they are/);
  assert.match(cli.stdout, /The update's file step will write CLAUDE\.md/, cli.stdout);
  const g = gitProduct(t, { markers: false });
  const gd = await quiet(() => update.run({ ...g.opts, refreshEntryFiles: false, apply: false, dryRun: true }));
  assert.deepStrictEqual(gd.entryDocsFileStepMerged, ["CLAUDE.md"]);
  assert.match(cliUpdate(g, ["--dry-run"]).stdout, /The update's file step will merge the new framework text into CLAUDE\.md/);
});

test("(off-vii) off, apply, no entry file touched: the new line only, nothing about file-step writes", (t) => {
  const fx = product(t);
  const cli = cliUpdate(fx, ["--apply"]);
  assert.match(cli.stdout, OFF_LINE, cli.stdout + cli.stderr);
  assert.doesNotMatch(cli.stdout, /file step (wrote|merged|will)|left as they are/);
});

function mixedProduct(t) {
  const fx = gitProduct(t, { markers: false });
  const mfPath = path.join(fx.source, "framework/releases/2.3.1/framework-manifest.json");
  const mf = JSON.parse(fs.readFileSync(mfPath, "utf8"));
  const oldAgents = frameworkText("AGENTS.md", "old");
  write(fx.target, "AGENTS.md", oldAgents);
  const newHash = cHash.contentHash(path.join(fx.source, "AGENTS.md"));
  mf.assets.doc.push({ id: "agents", dest: "AGENTS.md", src: "AGENTS.md", kind: "framework_doc", mergeStrategy: "append-if-exists", owner: "framework", sha256: newHash });
  fs.writeFileSync(mfPath, JSON.stringify(mf));
  const recPath = path.join(fx.target, ".claude/framework-installed.json");
  const rec = JSON.parse(fs.readFileSync(recPath, "utf8"));
  rec.assets.push({ id: "agents", dest: "AGENTS.md", kind: "framework_doc", owner: "framework", installedHash: cHash.contentHash(path.join(fx.target, "AGENTS.md")) });
  fs.writeFileSync(recPath, JSON.stringify(rec) + "\n");
  return fx;
}

async function withWriterSpies(fn) {
  const targets = [
    [entry, "applyEntryDocs"], [entry, "planEntryDocs"],
    [scaffold, "installFrameworkDocs"], [gi, "ensureManagedBlock"],
  ];
  const calls = [];
  const originals = targets.map(([m, k]) => m[k]);
  targets.forEach(([m, k], i) => { m[k] = function (...a) { calls.push(k); return originals[i].apply(this, a); }; });
  try {
    const result = await fn();
    return { result, calls };
  } finally {
    targets.forEach(([m, k], i) => { m[k] = originals[i]; });
  }
}

test("(off-viii) without --refresh-entry-files the entry-docs writer and installFrameworkDocs are never called, on apply and on dry run; the report names every entry file the file step wrote or merged", async (t) => {
  const a = mixedProduct(t);
  const ap = await withWriterSpies(() => quiet(() => update.run({ ...a.opts, refreshEntryFiles: false, apply: true, dryRun: false })));
  assert.deepStrictEqual(ap.calls, [], `no writer called on apply: ${ap.calls}`);
  const own = entry.fileStepWritten({ perFile: ap.result.apply.perFile });
  assert.deepStrictEqual([...own.written].sort(), ["AGENTS.md", "CLAUDE.md"], "the fixture's file step wrote AGENTS.md and, by merging, CLAUDE.md");
  assert.deepStrictEqual(own.merged, ["CLAUDE.md"], "the fixture's file step merged CLAUDE.md");
  assert.deepStrictEqual(ap.result.entryDocs.fileStepWrote, own.written);
  assert.deepStrictEqual(ap.result.entryDocs.fileStepMerged, own.merged);
  assert.strictEqual(text(a.target, "AGENTS.md"), frameworkText("AGENTS.md", "new"), "the file step really wrote it");
  assert.match(text(a.target, "CLAUDE.md"), /para C v2/, "the file step really merged it");

  const d = mixedProduct(t);
  const before = d.snapshot();
  const dr = await withWriterSpies(() => quiet(() => update.run({ ...d.opts, refreshEntryFiles: false, apply: false, dryRun: true })));
  assert.deepStrictEqual(dr.calls, [], `no writer called on dry run: ${dr.calls}`);
  assert.deepStrictEqual(dr.result.entryDocsFileStep, own.written);
  assert.deepStrictEqual(dr.result.entryDocsFileStepMerged, own.merged);
  assert.deepStrictEqual(d.snapshot(), before, "a dry run writes nothing");

  const on = mixedProduct(t);
  const onAp = await withWriterSpies(() => quiet(() => update.run({ ...on.opts, refreshEntryFiles: true, apply: true, dryRun: false })));
  assert.ok(onAp.calls.includes("applyEntryDocs"), `spy sees applyEntryDocs with the flag: ${onAp.calls}`);
  assert.ok(onAp.calls.includes("installFrameworkDocs"), `spy sees installFrameworkDocs with the flag: ${onAp.calls}`);
  const onDr = await withWriterSpies(() => quiet(() => update.run({ ...mixedProduct(t).opts, refreshEntryFiles: true, apply: false, dryRun: true })));
  assert.ok(onDr.calls.includes("planEntryDocs"), `spy sees planEntryDocs with the flag on a dry run: ${onDr.calls}`);
});

test("(u10c) unverified and legacy merged lines claim no edit the update cannot know", (t) => {
  const fx = product(t);
  const plan = entry.planEntryDocs({ target: fx.target, mcRoot: fx.source, record: { assets: [] } });
  assert.ok(plan.docs.every((d) => d.action === "unverified"), JSON.stringify(plan.docs));
  const legacyPlan = { ...plan, docs: plan.docs.map((d) => ({ ...d, action: "legacy" })) };
  for (const [p, group] of [[plan, "unverified"], [legacyPlan, "legacy"]]) {
    for (const future of [false, true]) {
      const lines = entry.describeEntryDocs(p, { future, fileStepWrote: ["CLAUDE.md"], fileStepMerged: ["CLAUDE.md"] }).join("\n");
      assert.match(lines, /CLAUDE\.md[^\n]*merged/, `${group} ${future}: ${lines}`);
      assert.doesNotMatch(lines, /your edit/i, `${group} ${future}: ${lines}`);
    }
  }
});

test("cleanEnv removes every GIT_* key in any letter case", () => {
  const saved = { a: process.env.git_index_file, b: process.env.GIT_DIR };
  process.env.git_index_file = "x"; process.env.GIT_DIR = "y";
  try {
    const left = Object.keys(cleanEnv()).filter((k) => k.toUpperCase().startsWith("GIT_"));
    assert.deepStrictEqual(left, []);
  } finally {
    if (saved.a === undefined) delete process.env.git_index_file; else process.env.git_index_file = saved.a;
    if (saved.b === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved.b;
  }
});

test("this process holds no GIT_* key (any letter case)", () => {
  const left = Object.keys(process.env).filter((k) => k.toUpperCase().startsWith("GIT_"));
  assert.deepStrictEqual(left, []);
});
