"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const mcEnv = require("../../hooks/lib/mc-env");
const { releaseFiles } = require("./own-files");

const BUILD = path.join(__dirname, "build.js");
const VALIDATE = path.join(__dirname, "validate.js");
const NOW = "9.9.1";
const BEFORE = "9.9.0";
const LIST = `framework/releases/${NOW}/framework-manifest.json`;
const DEMO = ".claude/commands/demo.md";
const LOG = ".claude/project/model-presets.log.jsonl";

function write(root, rel, body) {
  const full = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
}
const releaseList = (dests) =>
  JSON.stringify({ assets: { tool: dests.map((dest) => ({ dest, owner: "framework" })) }, generated_files: [] });
const record = (dests, installedVersion = NOW) =>
  JSON.stringify({
    $schema: "mc/framework-installed/v2",
    installId: "a1",
    installedVersion,
    source: "/a/clone/of/master-console",
    assets: dests.map((dest) => ({ dest, owner: "framework" })),
  });

function install(t, { files = [], shipped = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "own-files-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, "version.json", JSON.stringify({ name: "mc", version: NOW }));
  write(root, LIST, releaseList([DEMO, "version.json", ...shipped]));
  write(root, ".claude/framework-installed.json", record([DEMO]));
  write(root, "package.json", "{}\n");
  write(root, DEMO, "demo\n");
  write(root, "_mc/commands/demo.md", "demo\n");
  for (const rel of files) write(root, rel, `// ${rel}\n`);
  return root;
}

function run(script, root, args) {
  const env = { ...process.env };
  for (const name of Object.values(mcEnv.envNames("REPO_ROLE"))) delete env[name];
  return spawnSync(process.execPath, [script, "--root", root, ...args], { cwd: root, env, encoding: "utf8" });
}
const build = (root, prefix = "_mc", ...more) => run(BUILD, root, ["--source-prefix", prefix, ...more]);
function buildJson(root) {
  const r = build(root, "_mc", "--json");
  return { status: r.status, out: JSON.parse(r.stdout) };
}
function strict(root) {
  const r = run(VALIDATE, root, ["--strict", "--json"]);
  return { status: r.status, out: JSON.parse(r.stdout) };
}
const listed = (root) => JSON.parse(fs.readFileSync(path.join(root, "_mc", "MANIFEST.json"), "utf8")).paths;

test("a: a project's own source file does not stop the build, is not listed, and is counted", (t) => {
  const root = install(t, { files: ["src/index.js"] });
  const { status, out } = buildJson(root);
  assert.strictEqual(status, 0, out.error);
  assert.strictEqual(listed(root)["src/index.js"], undefined);
  assert.ok(listed(root)["package.json"]);
  assert.strictEqual(out.ownCount, 1);
  assert.strictEqual(out.leftoverCount, 0);
  assert.strictEqual(out.unclassifiedCount, 0);
  const plain = build(root);
  assert.strictEqual(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /your own files, not listed: 1;/);
});

test("b: the usual files of a product are its own", (t) => {
  const files = [
    "src/a.js", "app/page.tsx", "components/b.tsx", "public/c.svg",
    "tsconfig.json", "next.config.ts", "Dockerfile", ".claude/skills/x/SKILL.md",
  ];
  const root = install(t, { files });
  const { status, out } = buildJson(root);
  assert.strictEqual(status, 0, out.error);
  assert.strictEqual(out.ownCount, files.length);
});

test("c: a shipped file that no rule knows still stops the build and is named", (t) => {
  const root = install(t, { files: ["shipped.cfg"], shipped: ["shipped.cfg"] });
  const r = build(root);
  assert.strictEqual(r.status, 1, r.stdout);
  assert.match(r.stderr, /^ {2}shipped\.cfg$/m);
});

test("d: without a readable release list the build refuses as it did", (t) => {
  for (const [what, body] of [["missing", null], ["not JSON", "{ nope"], ["empty", releaseList([])]]) {
    const root = install(t, { files: ["src/index.js"] });
    if (body === null) fs.rmSync(path.join(root, ...LIST.split("/")));
    else write(root, LIST, body);
    const r = build(root);
    assert.strictEqual(r.status, 1, `${what}: ${r.stdout}`);
    assert.match(r.stderr, /^ {2}src\/index\.js$/m, what);
  }
});

test("e: with the prefix framework an unknown file stops the build with the same words", (t) => {
  const root = install(t, { files: ["src/index.js"] });
  const r = build(root, "framework");
  assert.strictEqual(r.status, 1, r.stdout);
  assert.strictEqual(
    r.stderr,
    "manifest build failed: 1 unclassified path(s); add a rule or pass --allow-unclassified\n" +
      "unclassified (showing first 10):\n  src/index.js\n",
  );
  const out = JSON.parse(build(root, "framework", "--json").stdout);
  assert.ok(!("ownCount" in out) && !("leftoverCount" in out), JSON.stringify(Object.keys(out)));
});

test("f: validate --strict passes on own files, and fails on a missing or unlisted framework file", (t) => {
  const root = install(t, { files: ["src/index.js", "tsconfig.json"] });
  assert.strictEqual(build(root).status, 0);
  const clean = strict(root);
  assert.strictEqual(clean.status, 0, JSON.stringify(clean.out.summary));
  assert.strictEqual(clean.out.ownCount, 2);
  assert.match(run(VALIDATE, root, ["--strict"]).stdout, /own files, not listed: +2/);

  fs.rmSync(path.join(root, ...DEMO.split("/")));
  const gone = strict(root);
  assert.strictEqual(gone.status, 1);
  assert.deepStrictEqual(gone.out.findings.missing.map((m) => m.path), [DEMO]);
  write(root, DEMO, "demo\n");

  write(root, LIST, releaseList([DEMO, "version.json", "shipped.cfg"]));
  assert.strictEqual(build(root).status, 0);
  write(root, "shipped.cfg", "x\n");
  const unlisted = strict(root);
  assert.strictEqual(unlisted.status, 1);
  assert.deepStrictEqual(unlisted.out.findings.unmanifested, ["shipped.cfg"]);
});

test("g: in the framework repository's own form an unlisted file is still a finding", (t) => {
  const root = install(t);
  assert.strictEqual(build(root).status, 0);
  fs.rmSync(path.join(root, ".claude", "framework-installed.json"));
  write(root, ".mc-canonical", "");
  write(root, "src/index.js", "x\n");
  const r = strict(root);
  assert.strictEqual(r.status, 1);
  assert.ok(r.out.findings.unmanifested.includes("src/index.js"));
  assert.ok(!("ownCount" in r.out));
});

test("i: the model preset log is listed as runtime and never stops the build", (t) => {
  const root = install(t, { files: [LOG] });
  fs.rmSync(path.join(root, ...LIST.split("/")));
  const r = build(root);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(listed(root)[LOG].owner, "runtime");
});

for (const planted of ["scripts/hooks/x.js", ".claude/hooks/x.js"]) {
  test(`j: ${planted}, put there after the list was built, is a finding`, (t) => {
    const root = install(t, { files: ["src/index.js"] });
    assert.strictEqual(build(root).status, 0);
    write(root, planted, "x\n");
    const r = strict(root);
    assert.strictEqual(r.status, 1);
    assert.deepStrictEqual(r.out.findings.unmanifested, [planted]);
    assert.strictEqual(r.out.ownCount, 1);
  });
}

test("k: files an earlier release shipped are counted as left over, never as the project's own", (t) => {
  const root = install(t, { files: ["src/index.js", "old/tool.cfg", "scripts/old-tool.js", "legacy.cfg"] });
  write(root, `framework/releases/${BEFORE}/framework-manifest.json`, releaseList([DEMO, "old/tool.cfg", "scripts/old-tool.js"]));
  write(root, ".claude/framework-installed.json", record([DEMO, "legacy.cfg"]));
  const { status, out } = buildJson(root);
  assert.strictEqual(status, 0, out.error);
  assert.strictEqual(out.ownCount, 1);
  assert.strictEqual(out.leftoverCount, 4);
  assert.strictEqual(listed(root)["scripts/old-tool.js"], undefined, "a retired file a rule matches is not listed");
  assert.strictEqual(listed(root)["old/tool.cfg"], undefined);
  assert.match(build(root).stdout, /left over from an earlier release: 4$/m);

  const r = strict(root);
  assert.strictEqual(r.out.ownCount, 1);
  assert.strictEqual(r.out.leftoverCount, 4);
  assert.deepStrictEqual(r.out.findings.unmanifested.sort(), ["legacy.cfg", "old/tool.cfg"]);
  assert.match(run(VALIDATE, root, ["--strict"]).stdout, /left over from an earlier release: +4/);
});

test("l: the regenerated .claude/framework-manifest.json naming a file does not make it shipped", (t) => {
  const root = install(t, { files: ["src/index.js"] });
  write(root, ".claude/framework-manifest.json", releaseList(["src/index.js"]));
  const { status, out } = buildJson(root);
  assert.strictEqual(status, 0, out.error);
  assert.strictEqual(out.ownCount, 1);
});

function refused(root, what, ...paths) {
  refusedWith([], root, what, ...paths);
}
function refusedWith(args, root, what, ...paths) {
  const r = build(root, "_mc", ...args);
  assert.strictEqual(r.status, 1, `${what}: ${r.stdout}${r.stderr}`);
  for (const rel of paths) assert.ok(r.stderr.split("\n").includes(`  ${rel}`), `${what}: ${r.stderr}`);
}
const olderList = `framework/releases/${BEFORE}/framework-manifest.json`;
const RECORD = ".claude/framework-installed.json";

test("m: with the prefix framework the model preset log stops the build as it did", (t) => {
  const root = install(t, { files: [LOG] });
  const r = build(root, "framework");
  assert.strictEqual(r.status, 1, r.stdout);
  assert.strictEqual(
    r.stderr,
    "manifest build failed: 1 unclassified path(s); add a rule or pass --allow-unclassified\n" +
      `unclassified (showing first 10):\n  ${LOG}\n`,
  );
});

test("n: a destination outside the list's own collections, or an empty one, is no list", (t) => {
  const bodies = [
    ["only metadata", JSON.stringify({ meta: { dest: "a.txt" }, assets: {}, generated_files: [] })],
    ["empty strings", releaseList(["", ""])],
    ["absolute or outside the root", releaseList(["/etc/x", "C:/x", "../x", "a/../../x"])],
  ];
  for (const [what, body] of bodies) {
    const root = install(t, { files: ["src/index.js"] });
    write(root, LIST, body);
    refused(root, what, "src/index.js");
  }
});

test("o: ./ and doubled slashes in a list name the same file", (t) => {
  const root = install(t, { files: ["shipped.cfg", "dir/x.cfg"], shipped: ["./shipped.cfg", "dir//x.cfg"] });
  refused(root, "shipped", "shipped.cfg", "dir/x.cfg");
});

test("q: a damaged older list or install record never makes a file the project's own", (t) => {
  const damage = [
    ["older list not JSON", (root) => write(root, olderList, "{ nope")],
    ["older list names nothing", (root) => write(root, olderList, releaseList([]))],
    ["older list not a plain file", (root) => fs.mkdirSync(path.join(root, ...olderList.split("/")), { recursive: true })],
    ["older list too large", (root) => write(root, olderList, releaseList([DEMO]) + " ".repeat(32 * 1024 * 1024))],
    ["install record not JSON", (root) => write(root, RECORD, "{ nope")],
  ];
  for (const [what, harm] of damage) {
    const root = install(t, { files: ["src/index.js"] });
    harm(root);
    refusedWith(["--mc-version", NOW], root, what, "src/index.js");
  }
  const root = install(t, { files: ["src/index.js"] });
  fs.rmSync(path.join(root, ...RECORD.split("/")));
  fs.mkdirSync(path.join(root, "framework", "releases", BEFORE), { recursive: true });
  assert.strictEqual(build(root, "_mc", "--mc-version", NOW).status, 0, "no record and no earlier list is fine");
});

test("r: a releases folder that cannot be listed is cannot-tell, a readable list still answers", (t) => {
  const root = install(t);
  write(root, RECORD, record(["legacy.cfg"]));
  t.mock.method(fs, "readdirSync", () => {
    throw Object.assign(new Error("denied"), { code: "EACCES" });
  });
  const release = releaseFiles(root);
  assert.strictEqual(release(DEMO), "shipped");
  assert.strictEqual(release("legacy.cfg"), "leftover");
  assert.strictEqual(release("src/index.js"), "cannot-tell");
});

test("s: a leftover that a project or runtime rule matches today is counted and not listed", (t) => {
  const files = ["_docs/note.md", "TRACKER.md"];
  const root = install(t, { files });
  write(root, olderList, releaseList([DEMO, ...files]));
  const { status, out } = buildJson(root);
  assert.strictEqual(status, 0, out.error);
  for (const rel of files) assert.strictEqual(listed(root)[rel], undefined);
  assert.strictEqual(out.leftoverCount, 3 );
  assert.strictEqual(strict(root).out.leftoverCount, 3 );
});

for (const name of ["constructor", "toString"]) {
  test(`t: a root file named ${name} is not listed just by its name`, (t) => {
    const own = install(t);
    assert.strictEqual(build(own).status, 0);
    write(own, name, "x\n");
    const mine = strict(own);
    assert.strictEqual(mine.status, 0, JSON.stringify(mine.out.findings));
    assert.strictEqual(mine.out.ownCount, 1);

    const shipped = install(t, { shipped: [name] });
    assert.strictEqual(build(shipped).status, 0);
    write(shipped, name, "x\n");
    const finding = strict(shipped);
    assert.strictEqual(finding.status, 1);
    assert.deepStrictEqual(finding.out.findings.unmanifested, [name]);
  });
}

test("u: an own file in Master Console's folders is counted apart and does not stop the build", (t) => {
  const files = [".claude/hooks/mine.js", ".claude/project/notes.txt"];
  const root = install(t, { files });
  const { status, out } = buildJson(root);
  assert.strictEqual(status, 0, out.error);
  assert.strictEqual(out.unlistedCount, 2);
  assert.strictEqual(out.ownCount, 0);
  for (const rel of files) assert.strictEqual(listed(root)[rel], undefined);
  assert.match(build(root).stdout, /^ {2}in Master Console's folders, shipped by no release: 2$/m);
  const r = strict(root);
  assert.strictEqual(r.status, 1);
  assert.deepStrictEqual(r.out.findings.unmanifested.sort(), files);
});

test("v: the install-in-progress mark is no list, not a damaged one", (t) => {
  const root = install(t, { files: ["src/index.js"] });
  write(root, RECORD, JSON.stringify({ $schema: "mc/framework-installed/v2", installId: "a1", installInProgress: true }));
  const r = build(root, "_mc", "--json", "--mc-version", NOW);
  assert.strictEqual(r.status, 0, r.stdout);
  assert.strictEqual(JSON.parse(r.stdout).ownCount, 1);
});

test("w: a list whose only destinations name a drive or a folder is unreadable", (t) => {
  for (const dest of ["./C:/x", "a/../C:/x", "dir/", "./dir//"]) {
    const root = install(t, { files: ["src/index.js"] });
    write(root, LIST, releaseList([dest]));
    const { status, out } = buildJson(root);
    assert.strictEqual(status, 1, dest);
    assert.ok(out.unclassified.includes("src/index.js"), dest);
  }
});

test("x: a list that does not name version.json is no release list, however its destinations are spelled", (t) => {
  for (const dests of [["dir/."], ["C:/../x"], ["a.txt", "b/c.txt"]]) {
    const root = install(t, { files: ["src/index.js"] });
    write(root, LIST, releaseList(dests));
    refused(root, dests.join(), "src/index.js");
  }
});

test("y: an earlier release's own list and checksums are left over too", (t) => {
  const root = install(t, { files: [`framework/releases/${BEFORE}/checksums.json`] });
  write(root, `framework/releases/${BEFORE}/framework-manifest.json`, releaseList(["version.json", "old.txt"]));
  assert.strictEqual(buildJson(root).out.leftoverCount, 2);
});

const appVersion = (root, version) => write(root, "version.json", JSON.stringify({ name: "app", version }));
const manifestVersion = (root) => JSON.parse(fs.readFileSync(path.join(root, "_mc", "MANIFEST.json"), "utf8")).mcVersion;

test("aa: version.json naming another release does not turn a shipped file into a leftover", (t) => {
  const root = install(t, { files: ["src/index.js", "shipped.cfg"], shipped: ["shipped.cfg"] });
  write(root, olderList, releaseList([DEMO, "version.json"]));
  appVersion(root, BEFORE);
  refused(root, "shipped", "shipped.cfg");
  assert.ok(!build(root).stderr.includes("src/index.js"), "src/index.js is own");
});

test("ab: the same through validate --strict", (t) => {
  const root = install(t, { files: ["src/index.js"], shipped: ["shipped.cfg"] });
  write(root, olderList, releaseList([DEMO, "version.json"]));
  assert.strictEqual(build(root).status, 0);
  write(root, "shipped.cfg", "x\n");
  appVersion(root, BEFORE);
  const r = strict(root);
  assert.strictEqual(r.status, 1);
  assert.deepStrictEqual(r.out.findings.unmanifested, ["shipped.cfg"]);
  assert.strictEqual(r.out.ownCount, 1);
  assert.strictEqual(r.out.leftoverCount, 1 );
});

test("ac: an app's own version.json is not read for the release or for mcVersion", (t) => {
  const root = install(t, { files: ["src/index.js"] });
  appVersion(root, "1.4.0");
  const { status, out } = buildJson(root);
  assert.strictEqual(status, 0, out.error);
  assert.strictEqual(out.ownCount, 1);
  assert.strictEqual(manifestVersion(root), NOW);
});

test("ad: with the record in progress and no --mc-version the build cannot tell, with it it can", (t) => {
  const root = install(t, { files: ["src/index.js"] });
  write(root, RECORD, JSON.stringify({ $schema: "mc/framework-installed/v2", installId: "a1", installInProgress: true }));
  refused(root, "in progress", "src/index.js");
  assert.strictEqual(releaseFiles(root)("src/index.js"), "cannot-tell");
  const r = build(root, "_mc", "--mc-version", NOW);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(manifestVersion(root), NOW);
});

test("ae: --mc-version naming a release with no folder is cannot-tell, for build and validate", (t) => {
  const root = install(t, { files: ["src/index.js"] });
  assert.strictEqual(build(root).status, 0);
  const r = build(root, "_mc", "--mc-version", "7.7.7");
  assert.strictEqual(r.status, 1, r.stdout);
  assert.match(r.stderr, /^ {2}src\/index\.js$/m);
  const v = run(VALIDATE, root, ["--strict", "--json", "--mc-version", "7.7.7"]);
  assert.strictEqual(v.status, 1, v.stderr);
  assert.deepStrictEqual(JSON.parse(v.stdout).findings.unmanifested, ["src/index.js"]);
});

for (const [what, installed] of [["a path", "../" + NOW], ["an array", [NOW]], ["a number", 9], ["an object", { major: 9 }]]) {
  test(`af: an installedVersion that is ${what} is cannot-tell, without an exception`, (t) => {
    const root = install(t, { files: ["src/index.js"] });
    assert.strictEqual(build(root).status, 0);
    write(root, "framework/" + NOW + "/framework-manifest.json", releaseList([DEMO, "version.json"]));
    write(root, RECORD, record([DEMO], installed));
    assert.strictEqual(releaseFiles(root)("src/index.js"), "cannot-tell");
    refused(root, what, "src/index.js");
    const v = run(VALIDATE, root, ["--strict", "--json"]);
    assert.strictEqual(v.status, 1, v.stderr);
    assert.ok(JSON.parse(v.stdout).findings.unmanifested.includes("src/index.js"), v.stderr);
  });
}

const many = () => Array.from({ length: 200001 }, () => ({ dest: "a" }));
const asked = (root) => releaseFiles(root)("src/index.js");

for (const [what, list] of [
  ["assets is a text", { assets: "text", generated_files: [{ dest: "version.json" }] }],
  ["a group of assets is a text", { assets: { tool: "text", more: [{ dest: "version.json" }] } }],
  ["assets is a number", { assets: 7, generated_files: [{ dest: "version.json" }] }],
  ["generated_files is a text", { assets: { tool: [{ dest: "version.json" }] }, generated_files: "text" }],
  ["it has over 200,000 entries", { assets: { tool: [{ dest: "version.json" }, ...many()] } }],
]) {
  test(`a release list where ${what} is unreadable`, (t) => {
    const root = install(t, { files: ["src/index.js"] });
    write(root, LIST, JSON.stringify(list));
    assert.strictEqual(asked(root), "cannot-tell");
    assert.strictEqual(releaseFiles(root)(DEMO), "cannot-tell");
  });
}

for (const [what, over] of [
  ["assets is a text", { assets: "text", generated: [{ dest: DEMO }] }],
  ["generated is a number", { generated: 7 }],
  ["it has over 200,000 entries", { assets: many() }],
]) {
  test(`an install record where ${what} is an unreadable earlier list`, (t) => {
    const root = install(t, { files: ["src/index.js"] });
    const named = () => releaseFiles(root, NOW)("src/index.js");
    assert.strictEqual(named(), "own");
    write(root, ".claude/framework-installed.json", JSON.stringify({ ...JSON.parse(record([DEMO])), ...over }));
    assert.strictEqual(named(), "cannot-tell");
  });
}

test("a retired list with over 200,000 entries is an unreadable earlier list", (t) => {
  const root = install(t, { files: ["src/index.js"] });
  const entry = `{"last":"9.0.0","sha256":["${"0".repeat(64)}"]}`;
  const files = Array.from({ length: 200001 }, (_, i) => `"f${i}":${entry}`).join(",");
  write(root, "framework/retired-files.json", `{"$schema":"mc/retired-files/v1","files":{${files}}}`);
  assert.strictEqual(asked(root), "cannot-tell");
});

test("a 30 MB text as assets or as hooks is answered quickly", (t) => {
  const root = install(t, { files: ["src/index.js"] });
  const big = "a".repeat(30 * 1024 * 1024);
  write(root, LIST, `{"assets":"${big}"}`);
  write(root, ".claude/settings.json", `{"hooks":"${big}"}`);
  const code = `const o = require(process.argv[1]); const t = Date.now(); const a = o.releaseFiles(process.argv[2])("src/index.js");
    const ms = Date.now() - t; o.loadedLeftovers(process.argv[2]); process.stdout.write(JSON.stringify({ a, ms }))`;
  const r = spawnSync(process.execPath, ["--max-old-space-size=256", "-e", code, path.join(__dirname, "own-files.js"), root], { encoding: "utf8", timeout: 60000 });
  assert.strictEqual(r.status, 0, (r.stderr || "").slice(0, 300));
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.a, "cannot-tell");
  assert.ok(out.ms < 1000, `${out.ms} ms`);
});

test("a 30 MB text as hooks, beside a usable list, gives no lines and no crash", (t) => {
  const root = install(t);
  write(root, "framework/retired-files.json", JSON.stringify({ $schema: "mc/retired-files/v1", files: { "scripts/old.js": { last: "9.0.0", sha256: ["0".repeat(64)] } } }));
  write(root, ".claude/settings.json", `{"hooks":"${"a".repeat(30 * 1024 * 1024)}"}`);
  const code = `process.stdout.write(JSON.stringify(require(process.argv[1]).loadedLeftovers(process.argv[2])))`;
  const r = spawnSync(process.execPath, ["--max-old-space-size=256", "-e", code, path.join(__dirname, "own-files.js"), root], { encoding: "utf8", timeout: 60000 });
  assert.strictEqual(r.status, 0, (r.stderr || "").slice(0, 300));
  assert.strictEqual(r.stdout, "[]");
});
