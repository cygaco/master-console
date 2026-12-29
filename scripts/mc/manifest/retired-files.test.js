"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const mcEnv = require("../../hooks/lib/mc-env");
const { contentHash } = require("../lib/content-hash");
const { releaseFiles, loadedLeftovers } = require("./own-files");

const BUILD = path.join(__dirname, "build.js");
const VALIDATE = path.join(__dirname, "validate.js");
const REGENERATE = path.join(__dirname, "..", "views", "regenerate.js");
const NOW = "9.9.1";
const LIST = `framework/releases/${NOW}/framework-manifest.json`;
const RETIRED = "framework/retired-files.json";
const RECORD = ".claude/framework-installed.json";
const DEMO = ".claude/commands/demo.md";
const SKILL = ".claude/commands/scan/old-skill.md";
const BODY = "the old skill\nas shipped\n";

function write(root, rel, body) {
  const full = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
}
const releaseList = (dests, generated = []) =>
  JSON.stringify({ assets: { tool: dests.map((dest) => ({ dest, owner: "framework" })) }, generated_files: generated });
const sha = (body) => contentHash(Buffer.from(body), { text: true });
const retiredList = (files) =>
  JSON.stringify({
    $schema: "mc/retired-files/v1",
    files: Object.fromEntries(Object.entries(files).map(([rel, body]) => [rel, { last: "9.0.0", sha256: [sha(body)] }])),
  });

function install(t, { files = {}, retired = { [SKILL]: BODY } } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "retired-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, "version.json", JSON.stringify({ name: "mc", version: NOW }));
  write(root, LIST, releaseList([DEMO, "version.json", RETIRED]));
  write(
    root,
    RECORD,
    JSON.stringify({
      $schema: "mc/framework-installed/v2",
      installId: "a1",
      installedVersion: NOW,
      source: "/a/clone/of/master-console",
      assets: [{ dest: DEMO }],
      generated: [RECORD],
    }),
  );
  if (retired) write(root, RETIRED, retiredList(retired));
  write(root, "package.json", "{}\n");
  write(root, DEMO, "demo\n");
  write(root, "_mc/commands/demo.md", "demo\n");
  for (const [rel, body] of Object.entries(files)) write(root, rel, body);
  return root;
}

function run(script, root, args) {
  const env = { ...process.env };
  for (const name of Object.values(mcEnv.envNames("REPO_ROLE"))) delete env[name];
  return spawnSync(process.execPath, [script, "--root", root, ...args], { cwd: root, env, encoding: "utf8" });
}
const build = (root, prefix = "_mc", ...more) => run(BUILD, root, ["--source-prefix", prefix, ...more]);
const validate = (root, ...more) => run(VALIDATE, root, more);
const json = (r) => ({ status: r.status, out: JSON.parse(r.stdout) });

const CHANGED_LINE = /at a path an earlier release used \(changed by you, or your own\): (.*)$/m;

test("a: a retired file, content as shipped, is named as a leftover by the step and by validate", (t) => {
  const root = install(t, { files: { [SKILL]: BODY.replace(/\n/g, "\r\n") } });
  const step = json(build(root, "_mc", "--json"));
  assert.strictEqual(step.status, 0, step.out.error);
  assert.strictEqual(step.out.leftoverCount, 1);
  assert.deepStrictEqual(step.out.leftovers, [SKILL]);
  assert.deepStrictEqual(step.out.changedAtRetiredPaths, []);
  const plain = build(root);
  assert.strictEqual(plain.status, 0, plain.stderr);
  assert.ok(plain.stdout.includes(`  left over: ${SKILL}\n`), plain.stdout);
  assert.doesNotMatch(plain.stdout, CHANGED_LINE);

  const strict = json(validate(root, "--strict", "--json"));
  assert.strictEqual(strict.status, 0, JSON.stringify(strict.out.findings));
  assert.strictEqual(strict.out.leftoverCount, 1);
  assert.deepStrictEqual(strict.out.leftovers, [SKILL]);
  const text = validate(root, "--strict");
  assert.strictEqual(text.status, 0, text.stdout);
  assert.ok(text.stdout.includes(`  left over: ${SKILL}\n`), text.stdout);
});

test("b: the same path with other content is not a leftover and is named apart", (t) => {
  const root = install(t, { files: { [SKILL]: "my own words\n" } });
  const step = json(build(root, "_mc", "--json"));
  assert.strictEqual(step.status, 0, step.out.error);
  assert.strictEqual(step.out.leftoverCount, 0);
  assert.deepStrictEqual(step.out.leftovers, []);
  assert.deepStrictEqual(step.out.changedAtRetiredPaths, [SKILL]);
  assert.strictEqual(build(root).stdout.match(CHANGED_LINE)?.[1], SKILL);
  const strict = json(validate(root, "--strict", "--json"));
  assert.strictEqual(strict.status, 0, JSON.stringify(strict.out.findings));
  assert.deepStrictEqual(strict.out.leftovers, []);
  assert.deepStrictEqual(strict.out.changedAtRetiredPaths, [SKILL]);
  assert.strictEqual(validate(root, "--strict").stdout.match(CHANGED_LINE)?.[1], SKILL);
});

test("c: a file of the person's at a path no public release used is in neither group", (t) => {
  const root = install(t, { files: { ".claude/commands/mine.md": BODY, "src/a.js": BODY } });
  const step = json(build(root, "_mc", "--json"));
  assert.strictEqual(step.status, 0, step.out.error);
  assert.deepStrictEqual(step.out.leftovers, []);
  assert.deepStrictEqual(step.out.changedAtRetiredPaths, []);
  assert.doesNotMatch(build(root).stdout, /left over: |at a path an earlier release used/);
});

test("d: the install record is not counted as a leftover after an update", (t) => {
  const root = install(t);
  write(root, "framework/releases/9.9.0/framework-manifest.json", releaseList(["version.json"], [RECORD]));
  const step = json(build(root, "_mc", "--json"));
  assert.strictEqual(step.status, 0, step.out.error);
  assert.strictEqual(step.out.leftoverCount, 1, "the earlier list itself");
  assert.ok(!step.out.leftovers.includes(RECORD));
});

test("d2: files of an earlier release's folder are counted, not named", (t) => {
  const root = install(t, { files: { "old.txt": "x\n" } });
  write(root, "framework/releases/9.9.0/framework-manifest.json", releaseList(["version.json", "old.txt"]));
  const step = json(build(root, "_mc", "--json"));
  assert.strictEqual(step.out.leftoverCount, 2);
  assert.strictEqual(step.out.leftovers.length, 2, "--json carries the full list");
  const plain = build(root).stdout;
  assert.ok(plain.includes("  left over: old.txt\n"), plain);
  assert.ok(!plain.includes("9.9.0"), plain);
});

test("e: a damaged retired-files.json is cannot-tell, a missing one changes nothing", (t) => {
  const damage = [
    "{ nope",
    "{}",
    JSON.stringify({ $schema: "mc/retired-files/v1", files: {} }),
    JSON.stringify({ $schema: "mc/retired-files/v1", files: { [SKILL]: { last: "9.0.0", sha256: "abc" } } }),
    JSON.stringify({ $schema: "mc/retired-files/v1", files: { [SKILL]: { last: "9.0.0", sha256: ["abc"] } } }),
  ];
  for (const body of damage) {
    const root = install(t, { files: { "src/a.js": "x\n" } });
    write(root, RETIRED, body);
    const r = build(root);
    assert.strictEqual(r.status, 1, `${body}: ${r.stdout}`);
    assert.match(r.stderr, /^ {2}src\/a\.js$/m, body);
  }
  const root = install(t, { retired: null, files: { "src/a.js": "x\n", [SKILL]: BODY } });
  const step = json(build(root, "_mc", "--json"));
  assert.strictEqual(step.status, 0, step.out.error);
  assert.strictEqual(step.out.leftoverCount, 0);
  assert.strictEqual(step.out.ownCount, 1);
  assert.strictEqual(step.out.unlistedCount, 0, "a rule lists the skill");
});

test("e2: a retired file that no rule lists does not turn strict red", (t) => {
  const root = install(t, { retired: { "old.cfg": BODY }, files: { "old.cfg": BODY } });
  assert.strictEqual(build(root).status, 0);
  const strict = json(validate(root, "--strict", "--json"));
  assert.strictEqual(strict.status, 0, JSON.stringify(strict.out.findings));
  assert.deepStrictEqual(strict.out.leftovers, ["old.cfg"]);
  assert.strictEqual(strict.out.ownCount, 0);
});

test("e3: with an unreadable earlier list a retired file leaves both exit codes as they were", (t) => {
  const root = install(t, { retired: { "old.cfg": BODY }, files: { "old.cfg": BODY } });
  assert.strictEqual(build(root).status, 0);
  write(root, "framework/releases/9.9.0/framework-manifest.json", "{ nope");
  const r = build(root);
  assert.strictEqual(r.status, 1, r.stdout);
  assert.match(r.stderr, /^ {2}old\.cfg$/m);
  assert.strictEqual(validate(root, "--strict").status, 1);
});

test("e4: with the prefix framework the retired list changes nothing", (t) => {
  const files = { [SKILL]: BODY, "src/a.js": "x\n" };
  const without = install(t, { retired: null, files });
  const withList = install(t, { files });
  const a = build(without, "framework");
  const b = build(withList, "framework");
  assert.deepStrictEqual([b.status, b.stdout, b.stderr], [a.status, a.stdout, a.stderr]);
});

test("g: more than 20 are named as 20 and 'and N more', --json carries them all", (t) => {
  const left = Array.from({ length: 23 }, (_, i) => `.claude/commands/old/l${String(i).padStart(2, "0")}.md`);
  const mine = Array.from({ length: 21 }, (_, i) => `.claude/commands/old/m${String(i).padStart(2, "0")}.md`);
  const root = install(t, {
    retired: Object.fromEntries([...left, ...mine].map((rel) => [rel, BODY])),
    files: Object.fromEntries([...left.map((rel) => [rel, BODY]), ...mine.map((rel) => [rel, "mine\n"])]),
  });
  for (const text of [build(root).stdout, validate(root).stdout]) {
    assert.ok(text.includes(`  left over: ${left.slice(0, 20).join(", ")} and 3 more\n`), text);
    assert.strictEqual(text.match(CHANGED_LINE)?.[1], `${mine.slice(0, 20).join(", ")} and 1 more`);
  }
  assert.deepStrictEqual(json(build(root, "_mc", "--json")).out.leftovers, left);
  assert.deepStrictEqual(json(validate(root, "--json")).out.changedAtRetiredPaths, mine);
});

test("h: a sha256 entry that is no string is a damaged list, without an exception", (t) => {
  const root = install(t, { files: { "src/a.js": "x\n" } });
  const answers = (body) => {
    write(root, RETIRED, body);
    return [build(root), validate(root, "--strict")].map((r) => [r.status, r.stdout, r.stderr]);
  };
  const damaged = answers("{ nope");
  assert.strictEqual(damaged[0][0], 1);
  for (const hash of [[sha(BODY)], { toString: null }]) {
    const list = { $schema: "mc/retired-files/v1", files: { [SKILL]: { last: "9.0.0", sha256: [hash] } } };
    assert.deepStrictEqual(answers(JSON.stringify(list)), damaged, JSON.stringify(hash));
  }
});

function reads(t, rel, ask) {
  const spy = t.mock.method(fs, "readFileSync");
  ask();
  spy.mock.restore();
  return spy.mock.calls.filter((call) => String(call.arguments[0]).endsWith(path.basename(rel))).length;
}

test("i: a file over 4 MB is not the published content and is not read", (t) => {
  const big = "x".repeat(4 * 1024 * 1024 + 1);
  const root = install(t, { retired: { [SKILL]: big }, files: { [SKILL]: big } });
  const release = releaseFiles(root);
  const count = reads(t, SKILL, () => {
    assert.strictEqual(release(SKILL), "own");
    assert.strictEqual(release.changedAtRetiredPath(SKILL), true);
  });
  assert.strictEqual(count, 0);
});

test("j: a retired path is read once, and both groups agree", (t) => {
  const root = install(t, { files: { [SKILL]: "my own words\n" } });
  const release = releaseFiles(root);
  const count = reads(t, SKILL, () => {
    assert.strictEqual(release(SKILL), "own");
    assert.strictEqual(release.changedAtRetiredPath(SKILL), true);
  });
  assert.strictEqual(count, 1);
});

const listedPaths = (root) => JSON.parse(fs.readFileSync(path.join(root, "_mc", "MANIFEST.json"), "utf8")).paths;
const loads = (what, rel) =>
  `a${what === "agent" ? "n" : ""} ${what} that a past release retired is still installed, and Claude Code still loads it: ${rel}; delete it by hand`;
const reads_ = (rel) =>
  `an instruction file that a past release retired is still installed, and an AI tool may still read it: ${rel}; delete it by hand`;
const loaded = (root) => json(validate(root, "--json")).out.loadedLeftovers;

test("k: a retired file, shipped or edited, is not listed in _mc/MANIFEST.json and no exit changes", (t) => {
  for (const [body, group] of [[BODY, "leftovers"], ["my own words\n", "changedAtRetiredPaths"]]) {
    const root = install(t, { files: { [SKILL]: body } });
    const step = json(build(root, "_mc", "--json"));
    assert.strictEqual(step.status, 0, step.out.error);
    assert.deepStrictEqual(step.out[group], [SKILL]);
    assert.strictEqual(listedPaths(root)[SKILL], undefined, group);
    assert.ok(listedPaths(root)[DEMO], "a shipped file stays listed");
    const strict = json(validate(root, "--strict", "--json"));
    assert.strictEqual(strict.status, 0, JSON.stringify(strict.out.findings));
    assert.deepStrictEqual(strict.out[group], [SKILL]);
    fs.rmSync(path.join(root, ...SKILL.split("/")));
    const gone = json(validate(root, "--strict", "--json"));
    assert.strictEqual(gone.status, 0, JSON.stringify(gone.out.findings));
  }
});

test("l: a leftover that was a finding of strict stays one, one that was none stays none", (t) => {
  const root = install(t, { files: { "old.cfg": BODY, [SKILL]: BODY } });
  write(root, "framework/releases/9.9.0/framework-manifest.json", releaseList(["version.json", "old.cfg", SKILL]));
  assert.strictEqual(build(root).status, 0);
  assert.strictEqual(listedPaths(root)["old.cfg"], undefined);
  assert.strictEqual(listedPaths(root)[SKILL], undefined);
  const strict = json(validate(root, "--strict", "--json"));
  assert.strictEqual(strict.status, 1);
  assert.deepStrictEqual(strict.out.findings.unmanifested, ["old.cfg"]);
});

test("m: validate names the leftovers that still load, a hook only when the settings name it", (t) => {
  const AGENT = ".claude/agents/old/helper.md";
  const HOOK = "scripts/hooks/old-hook.js";
  const LOCAL_HOOK = ".claude/hooks/old-local.js";
  const CHECK = "scripts/checks/old-check.js";
  const files = Object.fromEntries([SKILL, AGENT, "GEMINI.md", HOOK, LOCAL_HOOK, CHECK].map((rel) => [rel, BODY]));
  const root = install(t, { retired: files, files });
  assert.strictEqual(build(root).status, 0);
  const without = [loads("agent", AGENT), loads("skill", SKILL), reads_("GEMINI.md")];
  assert.deepStrictEqual(loaded(root), without);

  const hooks = (hook) => JSON.stringify({ hooks: { Stop: [{ matcher: "", hooks: [hook] }] } });
  write(root, ".claude/settings.json", hooks({ type: "command", command: "node", args: [`\${CLAUDE_PROJECT_DIR}/${HOOK}`] }));
  write(root, ".claude/settings.local.json", hooks({ type: "command", command: `node "$CLAUDE_PROJECT_DIR/${LOCAL_HOOK}" --x` }));
  assert.deepStrictEqual(loaded(root), [loads("agent", AGENT), loads("skill", SKILL), reads_("GEMINI.md"), loads("hook", LOCAL_HOOK), loads("hook", HOOK)].sort(
    (a, b) => (a.split(": ")[1] < b.split(": ")[1] ? -1 : 1),
  ));
  const text = validate(root).stdout;
  assert.ok(text.includes(`  ${loads("hook", HOOK)}\n`), text);
  assert.ok(!text.includes(CHECK + "; delete"), text);

  write(root, ".claude/settings.json", hooks({ type: "command", command: `node other/${HOOK}` }));
  fs.rmSync(path.join(root, ".claude", "settings.local.json"));
  write(root, SKILL, "my own words\n");
  write(root, "GEMINI.md", "my own words\n");
  assert.deepStrictEqual(loaded(root), [loads("agent", AGENT)]);
});

test("n: more than 20 lines are cut to 20 and 'and N more', and none advises --confirm-deletes", (t) => {
  const left = Array.from({ length: 23 }, (_, i) => `.claude/commands/old/l${String(i).padStart(2, "0")}.md`);
  const files = Object.fromEntries(left.map((rel) => [rel, BODY]));
  const root = install(t, { retired: files, files });
  assert.strictEqual(build(root).status, 0);
  const lines = loaded(root);
  assert.deepStrictEqual(lines, [...left.slice(0, 20).map((rel) => loads("skill", rel)), "and 3 more"]);
  assert.ok(!lines.join("\n").includes("--confirm-deletes"));
});

test("o: only a content a public release shipped gets a line, also when a release list or the record names the path", (t) => {
  const OLDER = "framework/releases/9.9.0/framework-manifest.json";
  const UNKNOWN = ".claude/commands/old/unknown.md";
  const root = install(t, { files: { [SKILL]: BODY, [UNKNOWN]: BODY } });
  write(root, OLDER, releaseList(["version.json", SKILL, UNKNOWN]));
  assert.deepStrictEqual(loadedLeftovers(root), [loads("skill", SKILL)], "not in the retired file: no line");

  write(root, SKILL, "my own words\n");
  assert.deepStrictEqual(loadedLeftovers(root), [], "edited, named by an old list");
  assert.strictEqual(build(root).status, 0);
  assert.deepStrictEqual(loaded(root), []);
  assert.ok(json(validate(root, "--json")).out.leftovers.includes(SKILL), "it is counted as before");

  fs.rmSync(path.join(root, ...OLDER.split("/")));
  const record = JSON.parse(fs.readFileSync(path.join(root, ...RECORD.split("/")), "utf8"));
  record.assets.push({ dest: SKILL });
  write(root, RECORD, JSON.stringify(record));
  assert.deepStrictEqual(loadedLeftovers(root), [], "edited, named by the install record");
});

test("o2: validate --json advises nothing for an edited file an old release list names", (t) => {
  const root = install(t, { files: { [SKILL]: "my own words\n" } });
  write(root, "framework/releases/9.9.0/framework-manifest.json", releaseList(["version.json", SKILL]));
  assert.strictEqual(build(root).status, 0);
  assert.deepStrictEqual(loaded(root), []);
});

const copyOf = (rel) => rel.replace(/^\.claude\//, "_mc/");

test("p: the _mc/ source copy of a retired file is judged like the file: not listed, named, no line, no exit change", (t) => {
  const AGENT = ".claude/agents/old/helper.md";
  const copies = [copyOf(AGENT), copyOf(SKILL)];
  for (const [body, group] of [[BODY, "leftovers"], ["my own words\n", "changedAtRetiredPaths"]]) {
    const files = Object.fromEntries(copies.map((rel) => [rel, body]));
    const root = install(t, { retired: { [AGENT]: BODY, [SKILL]: BODY }, files });
    const step = json(build(root, "_mc", "--json"));
    assert.strictEqual(step.status, 0, step.out.error);
    assert.deepStrictEqual(step.out[group], copies, group);
    for (const rel of copies) assert.strictEqual(listedPaths(root)[rel], undefined, `${group}: ${rel}`);
    assert.ok(listedPaths(root)["_mc/commands/demo.md"], "the copy of a shipped file stays listed");
    const strict = json(validate(root, "--strict", "--json"));
    assert.strictEqual(strict.status, 0, JSON.stringify(strict.out.findings));
    assert.deepStrictEqual(strict.out[group], copies);
    assert.deepStrictEqual(strict.out.loadedLeftovers, []);
  }
});

test("q: the copy of a path the installed release still ships stays listed", (t) => {
  const root = install(t, { retired: { [DEMO]: "demo\n" } });
  assert.strictEqual(build(root).status, 0);
  assert.ok(listedPaths(root)["_mc/commands/demo.md"]);
  assert.deepStrictEqual(json(validate(root, "--strict", "--json")).out.leftovers, []);
});

test("r: a retired file deleted by hand is not brought back from _mc/ by the step and regenerate.js", (t) => {
  const root = install(t, { files: { [SKILL]: BODY, [copyOf(SKILL)]: BODY } });
  write(root, "_mc/MANIFEST.json", JSON.stringify({ $schema: "mc/manifest/v1", paths: { [SKILL]: { owner: "framework", source: copyOf(SKILL) } } }));
  const view = path.join(root, ...SKILL.split("/"));
  fs.rmSync(view);
  const step = build(root, "_mc", "--mc-version", NOW);
  assert.strictEqual(step.status, 0, step.stderr);
  const views = run(REGENERATE, root, []);
  assert.strictEqual(views.status, 0, views.stdout + views.stderr);
  assert.strictEqual(fs.existsSync(view), false);
});

const hookSettings = (hook) => JSON.stringify({ hooks: { Stop: [{ matcher: "", hooks: [hook] }] } });
const OLD_HOOK = "scripts/hooks/old.js";

test("s: a linked .claude/commands folder is not followed", (t) => {
  const root = install(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "outside-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  write(outside, SKILL.slice(".claude/commands/".length), BODY);
  const link = path.join(root, ".claude", "commands");
  fs.rmSync(link, { recursive: true, force: true });
  fs.symlinkSync(outside, link, "junction");
  assert.ok(fs.existsSync(path.join(root, ...SKILL.split("/"))), "the file is reachable through the link");
  assert.deepStrictEqual(loadedLeftovers(root), []);
});

test("t: a hook path is a whole word or a whole quoted word, not the end of a longer path", (t) => {
  const root = install(t, { retired: { [OLD_HOOK]: BODY }, files: { [OLD_HOOK]: BODY } });
  const named = (hook) => {
    write(root, ".claude/settings.json", hookSettings({ type: "command", ...hook }));
    return loadedLeftovers(root);
  };
  const line = [loads("hook", OLD_HOOK)];
  assert.deepStrictEqual(named({ command: `node "other ${OLD_HOOK}"` }), [], "quoted path with a space before it");
  assert.deepStrictEqual(named({ command: `node 'other dir/${OLD_HOOK}'` }), []);
  assert.deepStrictEqual(named({ command: `node other/${OLD_HOOK}` }), []);
  assert.deepStrictEqual(named({ command: `node ${OLD_HOOK}.bak` }), []);
  assert.deepStrictEqual(named({ command: "node", args: [`other ${OLD_HOOK}`] }), []);
  assert.deepStrictEqual(named({ command: `node "$CLAUDE_PROJECT_DIR/${OLD_HOOK}"` }), line);
  assert.deepStrictEqual(named({ command: `node "$CLAUDE_PROJECT_DIR"/${OLD_HOOK} --x` }), line);
  assert.deepStrictEqual(named({ command: `node "${path.join(root, OLD_HOOK)}"` }), line);
  assert.deepStrictEqual(named({ command: `cd x && node '${OLD_HOOK.replace(/\//g, "\\")}';true` }), line);
  assert.deepStrictEqual(named({ command: "node", args: [`./${OLD_HOOK}`] }), line);
});

test("t2: a retired file that is no script is no hook, also when a hook names it", (t) => {
  const rel = "fixtures/hooks/old.json";
  const root = install(t, { retired: { [rel]: BODY }, files: { [rel]: BODY } });
  write(root, ".claude/settings.json", hookSettings({ type: "command", command: `node scripts/now.js --config ${rel}` }));
  assert.deepStrictEqual(loadedLeftovers(root), []);
});

test("u: hooks of another shape in settings give no hook line and no exception", (t) => {
  const root = install(t, { retired: { [OLD_HOOK]: BODY }, files: { [OLD_HOOK]: BODY } });
  const shapes = [
    { hooks: `node ${OLD_HOOK}` },
    { hooks: { Stop: `node ${OLD_HOOK}` } },
    { hooks: { Stop: [`node ${OLD_HOOK}`] } },
    { hooks: { Stop: [{ hooks: `node ${OLD_HOOK}` }] } },
    { hooks: { Stop: [{ hooks: [`node ${OLD_HOOK}`, { command: [OLD_HOOK], args: OLD_HOOK }] }] } },
    [OLD_HOOK],
    null,
  ];
  for (const shape of shapes) {
    write(root, ".claude/settings.json", JSON.stringify(shape));
    assert.deepStrictEqual(loadedLeftovers(root), [], JSON.stringify(shape));
  }
});

test("v: a retired path is not listed when the installed release's list is missing, damaged or names no version.json", (t) => {
  const lists = { missing: null, damaged: "{ nope", "no version.json": releaseList([DEMO]) };
  for (const [what, list] of Object.entries(lists)) {
    for (const body of [BODY, "my own words\n"]) {
      const files = { [SKILL]: body, [copyOf(SKILL)]: body, ".claude/commands/mine.md": "mine\n" };
      const root = install(t, { files });
      if (list === null) fs.rmSync(path.join(root, ...LIST.split("/")));
      else write(root, LIST, list);
      const step = json(build(root, "_mc", "--json", "--allow-unclassified"));
      assert.strictEqual(step.status, 0, `${what}: ${step.out.error}`);
      assert.strictEqual(listedPaths(root)[SKILL], undefined, `${what}: ${body}`);
      assert.strictEqual(listedPaths(root)[copyOf(SKILL)], undefined, `${what}: the copy`);
      assert.ok(listedPaths(root)[".claude/commands/mine.md"], `${what}: the person's file stays listed`);
      const release = releaseFiles(root);
      assert.strictEqual(release.fromLists(SKILL), "cannot-tell", what);
      assert.strictEqual(release(SKILL), "cannot-tell", what);
      const strict = json(validate(root, "--strict", "--json"));
      assert.strictEqual(strict.status, 0, `${what}: ${JSON.stringify(strict.out.findings)}`);
      assert.deepStrictEqual(strict.out.loadedLeftovers, [], what);
    }
  }
});

test("w: a failure while telling which retired files still load gives an empty list, also through validate", (t) => {
  const root = install(t, { files: { [SKILL]: BODY } });
  assert.strictEqual(build(root).status, 0);
  assert.deepStrictEqual(loaded(root), [loads("skill", SKILL)]);
  const preload = path.join(root, "..", `${path.basename(root)}-boom.js`);
  t.after(() => fs.rmSync(preload, { force: true }));
  fs.writeFileSync(preload, [
    'const path = require("path");',
    "const join = path.join;",
    "path.join = (...parts) => {",
    '  if (parts.includes("retired-files.json") && /\\bloadedLeftovers\\b/.test(new Error().stack)) throw new Error("boom");',
    "  return join(...parts);",
    "};",
    "",
  ].join("\n"));
  const env = { ...process.env };
  for (const name of Object.values(mcEnv.envNames("REPO_ROLE"))) delete env[name];
  const failing = (...args) =>
    spawnSync(process.execPath, ["-r", preload, VALIDATE, "--root", root, ...args], { cwd: root, env, encoding: "utf8" });
  for (const flags of [[], ["--strict"]]) {
    const text = failing(...flags);
    assert.strictEqual(text.status, 0, text.stdout + text.stderr);
    assert.doesNotMatch(text.stdout, /a past release retired/);
    const out = json(failing(...flags, "--json"));
    assert.strictEqual(out.status, 0, JSON.stringify(out.out));
    assert.deepStrictEqual(out.out.loadedLeftovers, []);
  }
});

test("x: a retired SKILL.md under .claude/skills is named as a skill, another file there is not", (t) => {
  const files = { ".claude/skills/old/SKILL.md": BODY, ".claude/skills/old/notes.md": BODY };
  const root = install(t, { retired: files, files });
  assert.deepStrictEqual(loadedLeftovers(root), [loads("skill", ".claude/skills/old/SKILL.md")]);
});
