"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { populateSource, describeKept } = require("./populate-source");
const cHash = require("../lib/content-hash");

const A = ".claude/commands/qa/audit.md";
const A_MIRROR = "_mc/commands/qa/audit.md";
const SETTINGS = "_mc/settings/defaults.json";
const RECORD = ".mc/mirror-record.json";
const INSTALL = ".claude/framework-installed.json";
const OLD = "one\ntwo\n";
const NEW = "one\ntwo\nthree\n";
const OLD_SETTINGS = '{"v":1}\n';
const NEW_SETTINGS = '{"v":2}\n';

function write(root, rel, body) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}
const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8");
const has = (root, rel) => fs.existsSync(path.join(root, rel));
const manifest = (...dests) => ({ assets: { all: dests.map((d) => ({ src: d, dest: d })) } });
const readRecord = (root) => JSON.parse(read(root, RECORD)).files;
const hashText = (text) => cHash.contentHash(Buffer.from(text), { text: true });
const mirrorRecord = (files) => JSON.stringify({ files }) + "\n";

function git(root, ...args) {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_INDEX_FILE"]) delete env[k];
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args],
    { cwd: root, env, encoding: "utf8" },
  );
  assert.strictEqual(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ps-heal-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixture(t, { tag, repo = "own" } = {}) {
  const base = temp(t);
  const outer = path.join(base, "outer");
  const f = { mc: repo === "outer" ? path.join(outer, "mc") : path.join(base, "mc"), target: path.join(base, "t") };
  fs.mkdirSync(f.mc, { recursive: true });
  fs.mkdirSync(f.target);
  write(f.mc, A, OLD);
  write(f.mc, SETTINGS, OLD_SETTINGS);
  if (repo !== "none") {
    const top = repo === "outer" ? outer : f.mc;
    git(top, "init", "-q");
    git(top, "add", "-A");
    git(top, "commit", "-q", "--no-verify", "-m", "old");
    f.commit = git(top, "rev-parse", "HEAD");
    if (tag) git(top, "tag", "-a", tag, "-m", tag);
    write(f.mc, A, NEW);
    write(f.mc, SETTINGS, NEW_SETTINGS);
    git(top, "add", "-A");
    git(top, "commit", "-q", "--no-verify", "-m", "new");
  } else {
    write(f.mc, A, NEW);
    write(f.mc, SETTINGS, NEW_SETTINGS);
  }
  return f;
}
const installRecord = (f, installedCommit, assets = []) =>
  write(f.target, INSTALL, JSON.stringify({ installedCommit, assets }) + "\n");
const run = (f, extra = {}) => populateSource({ targetRoot: f.target, mcRoot: f.mc, shipManifest: manifest(A), ...extra });

function assertKept(f, r, rel, body, reason = "not recorded") {
  assert.strictEqual(read(f.target, rel), body, `${rel} stays`);
  assert.deepStrictEqual(r.adopted.filter((a) => a.mirror === rel), []);
  const kept = r.kept.find((k) => k.mirror === rel);
  assert.ok(kept, `${rel} is listed as kept`);
  assert.strictEqual(kept.reason, reason);
  assert.ok(has(f.target, `${rel}.mc-new`), "the new version is beside it");
}

test("an unrecorded file equal to the one at the installed commit is replaced, recorded and named", (t) => {
  const f = fixture(t);
  installRecord(f, f.commit);
  write(f.target, RECORD, mirrorRecord({}));
  write(f.target, A_MIRROR, OLD);
  write(f.target, SETTINGS, OLD_SETTINGS);
  write(f.target, `${A_MIRROR}.mc-new`, NEW);
  write(f.target, `${A_MIRROR}.mc-new.2`, "something else\n");

  const r = run(f);

  const evidence = `commit ${f.commit.slice(0, 7)}`;
  assert.deepStrictEqual(r.adopted, [
    { mirror: A_MIRROR, evidence },
    { mirror: SETTINGS, evidence },
  ]);
  assert.strictEqual(read(f.target, A_MIRROR), NEW);
  assert.strictEqual(read(f.target, SETTINGS), NEW_SETTINGS);
  assert.strictEqual(readRecord(f.target)[A_MIRROR], hashText(NEW));
  assert.strictEqual(readRecord(f.target)[SETTINGS], hashText(NEW_SETTINGS));
  assert.strictEqual(has(f.target, `${A_MIRROR}.mc-new`), false, "the sibling holding the new bytes is removed");
  assert.strictEqual(read(f.target, `${A_MIRROR}.mc-new.2`), "something else\n", "another sibling is left");
  assert.deepStrictEqual(r.kept, []);
});

test("a file equal to a release tag's copy but not the install commit's is kept with .mc-new beside", (t) => {
  const f = fixture(t, { tag: "mc@1.0.0" });
  write(f.mc, A, "installed\n");
  git(f.mc, "commit", "-q", "--no-verify", "-am", "installed");
  installRecord(f, git(f.mc, "rev-parse", "HEAD"));
  write(f.mc, A, NEW);
  write(f.target, A_MIRROR, OLD);
  assertKept(f, run(f), A_MIRROR, OLD);
});

test("a line-ending-only difference is kept", (t) => {
  const f = fixture(t);
  installRecord(f, f.commit);
  const crlf = OLD.replace(/\n/g, "\r\n");
  write(f.target, A_MIRROR, crlf);
  assertKept(f, run(f), A_MIRROR, crlf);
});

test("an installedCommit that is a short id or a branch name is not used", (t) => {
  const hexName = "a".repeat(64);
  const bad = [(f) => f.commit.slice(0, 7), (f) => f.commit.slice(0, 39), () => "abc1234", () => "installed", () => hexName];
  for (const make of bad) {
    const f = fixture(t);
    for (const name of ["abc1234", "installed", hexName]) git(f.mc, "branch", name, f.commit);
    installRecord(f, make(f));
    write(f.target, A_MIRROR, OLD);
    assertKept(f, run(f), A_MIRROR, OLD);
  }
});

const SIBLING = `${A_MIRROR}.mc-new`;
const SAVED = '{"user":true}\n';

function saveAroundMove(t, f, { before = () => {}, after = () => {} }) {
  const real = fs.renameSync;
  const sibling = path.join(f.target, SIBLING);
  t.mock.method(fs, "renameSync", (from, to) => {
    if (path.resolve(from) !== sibling) return real(from, to);
    before();
    real(from, to);
    after();
  });
}

function adoptableWithSibling(t) {
  const f = fixture(t);
  installRecord(f, f.commit);
  write(f.target, A_MIRROR, OLD);
  write(f.target, SIBLING, NEW);
  return f;
}
const strays = (f) => fs.readdirSync(path.join(f.target, "_mc/commands/qa")).filter((n) => n.endsWith(".tmp"));

test("a save into a sibling after it was compared survives and is listed as kept", (t) => {
  const f = adoptableWithSibling(t);
  saveAroundMove(t, f, { before: () => write(f.target, SIBLING, SAVED) });
  const r = run(f);
  assert.strictEqual(read(f.target, SIBLING), SAVED);
  assert.deepStrictEqual(r.kept, [{ mirror: SIBLING, reason: "changed while this ran", leftover: true }]);
  assert.strictEqual(describeKept(r.kept[0]), `kept ${SIBLING}: changed while this ran, left in place`);
  assert.deepStrictEqual(strays(f), []);
});

test("a save at the sibling's name after it was moved aside is left alone", (t) => {
  const f = adoptableWithSibling(t);
  saveAroundMove(t, f, { after: () => write(f.target, SIBLING, SAVED) });
  const r = run(f);
  assert.strictEqual(read(f.target, SIBLING), SAVED);
  assert.deepStrictEqual(r.kept, []);
  assert.deepStrictEqual(strays(f), []);
});

test("when the sibling's name is taken again, the moved file goes to the next free name", (t) => {
  const f = adoptableWithSibling(t);
  saveAroundMove(t, f, {
    before: () => write(f.target, SIBLING, SAVED),
    after: () => write(f.target, SIBLING, "saved later\n"),
  });
  const r = run(f);
  assert.strictEqual(read(f.target, SIBLING), "saved later\n");
  assert.strictEqual(read(f.target, `${SIBLING}.2`), SAVED);
  assert.deepStrictEqual(r.kept.map((k) => k.mirror), [`${SIBLING}.2`]);
  assert.deepStrictEqual(strays(f), []);
});

test("a sibling that stays held is left where it is and listed as kept", (t) => {
  const f = adoptableWithSibling(t);
  let tries = 0;
  saveAroundMove(t, f, {
    before: () => {
      tries += 1;
      throw Object.assign(new Error("EPERM: injected"), { code: "EPERM" });
    },
  });
  const r = run(f);
  assert.strictEqual(tries, 6);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(read(f.target, A_MIRROR), NEW);
  assert.strictEqual(read(f.target, SIBLING), NEW);
  assert.deepStrictEqual(r.kept, [{ mirror: SIBLING, reason: "held open by another program", leftover: true }]);
  assert.deepStrictEqual(strays(f), []);
});

test("other bytes are kept, and a file the user added under _mc/ is untouched", (t) => {
  const f = fixture(t, { tag: "mc@1.0.0" });
  installRecord(f, f.commit);
  write(f.target, A_MIRROR, "mine\n");
  write(f.target, "_mc/commands/qa/mine.md", OLD);
  const r = run(f);
  assertKept(f, r, A_MIRROR, "mine\n");
  assert.strictEqual(read(f.target, "_mc/commands/qa/mine.md"), OLD);
  assert.strictEqual(has(f.target, "_mc/commands/qa/mine.md.mc-new"), false);
});

test("a file this version no longer ships is not removed on the evidence of git", (t) => {
  const f = fixture(t, { tag: "mc@1.0.0" });
  installRecord(f, f.commit);
  write(f.target, A_MIRROR, OLD);
  write(f.target, "_mc/commands/qa/gone.md", OLD);
  const r = run(f);
  assert.deepStrictEqual(r.pruned, []);
  assert.strictEqual(read(f.target, "_mc/commands/qa/gone.md"), OLD);
});

test("a file recorded with a different hash is kept even when it equals a shipped version", (t) => {
  const f = fixture(t, { tag: "mc@1.0.0" });
  installRecord(f, f.commit);
  write(f.target, RECORD, mirrorRecord({ [A_MIRROR]: hashText("something recorded\n") }));
  write(f.target, A_MIRROR, OLD);
  assertKept(f, run(f), A_MIRROR, OLD, "changed since written");
});

test("a source folder without git keeps the file", (t) => {
  const f = fixture(t, { repo: "none" });
  installRecord(f, "0123456789abcdef");
  write(f.target, A_MIRROR, OLD);
  assertKept(f, run(f), A_MIRROR, OLD);
});

test("a source folder inside some other repository does not read that repository's history", (t) => {
  const f = fixture(t, { repo: "outer", tag: "mc@1.0.0" });
  installRecord(f, f.commit);
  write(f.target, A_MIRROR, OLD);
  assertKept(f, run(f), A_MIRROR, OLD);
});

test("an installed commit that is not a commit id is not used", (t) => {
  for (const bad of ["--all", "HEAD:x", "HEAD~1"]) {
    const f = fixture(t);
    installRecord(f, bad);
    write(f.target, A_MIRROR, OLD);
    assertKept(f, run(f), A_MIRROR, OLD);
  }
});

test("the install record handed in by the caller is used instead of the one on disk", (t) => {
  const f = fixture(t);
  installRecord(f, "0123456789abcdef");
  write(f.target, A_MIRROR, OLD);
  const r = run(f, { priorInstallRecord: { installedCommit: f.commit } });
  assert.deepStrictEqual(r.adopted.map((a) => a.mirror), [A_MIRROR]);
});

function blockWrite(t, f, code, first = () => {}) {
  const real = fs.renameSync;
  const blocked = path.join(f.target, A_MIRROR);
  return t.mock.method(fs, "renameSync", (from, to) => {
    if (path.resolve(to) !== blocked) return real(from, to);
    first();
    throw Object.assign(new Error(`${code}: injected`), { code });
  });
}

function installedProduct(t) {
  const f = fixture(t, { repo: "none" });
  installRecord(f, undefined, [{ dest: A, installedHash: hashText(OLD) }]);
  write(f.target, A_MIRROR, OLD);
  return f;
}

test("a proven file whose write fails is recorded as it is, and the next run replaces it", (t) => {
  const f = installedProduct(t);
  const block = blockWrite(t, f, "EPERM");

  const first = run(f);

  assert.strictEqual(first.ok, false);
  assert.deepStrictEqual(first.writeFailed.map((x) => x.mirror), [A_MIRROR]);
  assert.deepStrictEqual(first.failed, first.writeFailed);
  assert.strictEqual(read(f.target, A_MIRROR), OLD);
  assert.strictEqual(readRecord(f.target)[A_MIRROR], hashText(OLD));

  block.mock.restore();
  installRecord(f, undefined, [{ dest: A, installedHash: hashText(NEW) }]);
  const second = run(f);
  assert.strictEqual(second.ok, true);
  assert.strictEqual(read(f.target, A_MIRROR), NEW);
  assert.strictEqual(readRecord(f.target)[A_MIRROR], hashText(NEW));
});

test("a file edited after a failed write is kept on the next run, with the new version beside it", (t) => {
  const f = installedProduct(t);
  const block = blockWrite(t, f, "EPERM");
  run(f);
  block.mock.restore();
  write(f.target, A_MIRROR, "my edit\n");
  assertKept(f, run(f), A_MIRROR, "my edit\n", "changed since written");
});

test("a file that changed while its write was failing is not recorded", (t) => {
  const f = installedProduct(t);
  blockWrite(t, f, "EXDEV", () => write(f.target, A_MIRROR, "edited meanwhile\n"));
  const r = run(f);
  assert.deepStrictEqual(r.writeFailed.map((x) => x.mirror), [A_MIRROR]);
  assert.strictEqual(readRecord(f.target)[A_MIRROR], undefined);
});

test("an adopted file whose write fails is recorded as it is", (t) => {
  const f = fixture(t);
  installRecord(f, f.commit);
  write(f.target, A_MIRROR, OLD);
  blockWrite(t, f, "EXDEV");
  const r = run(f);
  assert.deepStrictEqual(r.adopted, []);
  assert.deepStrictEqual(r.writeFailed.map((x) => x.mirror), [A_MIRROR]);
  assert.strictEqual(readRecord(f.target)[A_MIRROR], hashText(OLD));
});

test("the install and update step reports each refreshed file and returns the write failures", (t) => {
  const f = fixture(t);
  installRecord(f, f.commit);
  write(f.target, A_MIRROR, OLD);
  write(f.mc, "scripts/mc/views/populate-source.js", `module.exports = require(${JSON.stringify(require.resolve("./populate-source"))});\n`);
  const lines = [];
  t.mock.method(console, "log", () => {});
  const out = require("../scaffold-core").populateMcMirror({
    target: f.target,
    mcRoot: f.mc,
    shipManifest: manifest(A),
    log: (status, msg) => lines.push(`${status} ${msg}`),
  });
  assert.deepStrictEqual(out.mirrorWriteFailures, []);
  assert.ok(
    lines.includes(`ok _mc/ mirror: refreshed ${A_MIRROR}: it held exactly the copy installed from commit ${f.commit.slice(0, 7)}`),
    lines.join("\n"),
  );
});
