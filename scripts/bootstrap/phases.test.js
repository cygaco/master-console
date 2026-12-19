"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const copy = (rel) => require(path.join(require("../scaffold/record.fixture").checkout(), "scripts", ...rel.split("/")));
const setup = copy("bootstrap/phases/setup");
const canon = require("./phases/canon");
const roadmap = require("./phases/roadmap");
const paint = copy("bootstrap/phases/paint");
const { scaffoldApp } = copy("scaffold/app");
const { renderScaffold } = require("../mc/generate-roadmap-scaffold");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mc-phases-test-"));
const fresh = () => fs.mkdtempSync(path.join(tmpRoot, "d-"));
const quiet = () => {};
const okCheck = () => ({ code: 0, stdout: "", stderr: "" });

test("setup keeps the product name in its saved data", async () => {
  const root = fresh();
  fs.mkdirSync(path.join(root, ".claude"));
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  const res = await setup.run({
    repoRoot: root, name: "Acme Widgets", what: "w", who: "p", where: "web", log: quiet,
    args: { _runCheck: okCheck },
  });
  assert.strictEqual(res.status, "done", res.message);
  assert.strictEqual(res.data.product, "Acme Widgets");
});

test("canon refuses to render without a product name", async () => {
  const root = fresh();
  fs.writeFileSync(path.join(root, "brief.md"), "# brief\n");
  for (const product of [null, "", "  "]) {
    const res = await canon.run({ repoRoot: root, product, intentFile: "brief.md", outDir: "out", research: "simple", log: quiet, args: {} });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, "failed");
    assert.match(res.message, /no product name: re-run setup with --name/);
  }
  assert.ok(!fs.existsSync(path.join(root, "out")), "nothing was rendered");
});

test("an installed-product-shaped folder gets the app scaffold", () => {
  const root = fresh();
  fs.mkdirSync(path.join(root, ".claude"));
  fs.mkdirSync(path.join(root, "scripts"));
  fs.writeFileSync(path.join(root, "scripts", "mc-health.js"), "// ships into products\n");
  const res = scaffoldApp({ repoRoot: root, slug: "demo", install: false, log: quiet });
  assert.strictEqual(res.ok, true, res.error);
  assert.ok(fs.existsSync(path.join(root, "package.json")));
});

test("a folder holding scripts/mc-setup.js is refused with the reason", () => {
  const root = fresh();
  fs.mkdirSync(path.join(root, "scripts"));
  fs.writeFileSync(path.join(root, "scripts", "mc-setup.js"), "// installer\n");
  const res = scaffoldApp({ repoRoot: root, slug: "demo", install: false, log: quiet });
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /mc-setup\.js/);
  assert.ok(!fs.existsSync(path.join(root, "package.json")));
});

test("setup reports a refused scaffold in its message", async () => {
  const root = fresh();
  fs.mkdirSync(path.join(root, ".claude"));
  fs.mkdirSync(path.join(root, "scripts"));
  fs.writeFileSync(path.join(root, "scripts", "mc-setup.js"), "// installer\n");
  const res = await setup.run({
    repoRoot: root, name: "Demo", what: "w", who: "p", log: quiet,
    args: { _runCheck: okCheck },
  });
  assert.strictEqual(res.status, "done", res.message);
  assert.match(res.message, /app scaffold not created: .*mc-setup\.js/);
});

test("paint reports a refused scaffold and does not say the scaffold is in place", async () => {
  const root = fresh();
  fs.mkdirSync(path.join(root, "scripts"));
  fs.writeFileSync(path.join(root, "scripts", "mc-setup.js"), "// installer\n");
  const res = await paint.run({ repoRoot: root, product: "demo", log: quiet, args: {} });
  assert.strictEqual(res.status, "needs_orchestration");
  assert.match(res.message, /app scaffold not created/);
  assert.match(res.orchestration_prompt, /There is no app yet/);
  assert.doesNotMatch(res.orchestration_prompt, /is in place/);
});

test("paint: whenever package.json exists the hand-off says read it first", async () => {
  const root = fresh();
  fs.mkdirSync(path.join(root, ".claude"));
  const res0 = await setup.run({ repoRoot: root, name: "Demo", what: "w", who: "p", log: quiet, args: { _runCheck: okCheck } });
  assert.strictEqual(res0.status, "done", res0.message);
  assert.ok(fs.existsSync(path.join(root, "package.json")));
  const res = await paint.run({ repoRoot: root, product: "demo", existingProject: res0.data.existingProject, log: quiet, args: {} });
  assert.strictEqual(res0.data.existingProject, false);
  assert.match(res.orchestration_prompt, /read it first/);
  assert.match(res.orchestration_prompt, /preinstall, install, postinstall, prepare/);
  assert.match(res.orchestration_prompt, /--serve-url http:\/\/localhost:<port>/);
  assert.doesNotMatch(res.orchestration_prompt, /is in place/);
  assert.doesNotMatch(res.orchestration_prompt, /--build-cmd/);
});

test("paint: a planted marker file changes nothing and the old marker is never written", async () => {
  const root = fresh();
  fs.writeFileSync(path.join(root, "package.json"), '{"scripts":{"postinstall":"x"}}');
  fs.mkdirSync(path.join(root, ".mc"));
  fs.writeFileSync(path.join(root, ".mc", "app-scaffolded.json"), '{"at":"2020-01-01"}\n');
  const res = await paint.run({ repoRoot: root, product: "demo", existingProject: false, log: quiet, args: {} });
  assert.doesNotMatch(res.orchestration_prompt, /in place/);
  assert.match(res.orchestration_prompt, /read it first/);
  assert.match(res.orchestration_prompt, /stop and ask the person before running anything/);
  const src = ["phases/paint.js", "phases/setup.js"].map((f) => fs.readFileSync(path.join(__dirname, f), "utf8")).join("\n");
  assert.doesNotMatch(src, /app-scaffolded|markScaffolded|wasScaffolded/);
});

test("setup refuses the create path when the guided setup runs in place", async () => {
  const root = fresh();
  const res = await setup.run({ repoRoot: path.join(root, "nope"), name: "Demo", what: "w", who: "p", inPlace: true, log: quiet, args: { _runCheck: okCheck } });
  assert.strictEqual(res.status, "failed");
  assert.match(res.message, /Nothing was created/);
  assert.ok(!fs.existsSync(path.join(root, "nope")));
  const bare = fresh();
  const res2 = await setup.run({ repoRoot: bare, name: "Demo", what: "w", who: "p", inPlace: true, log: quiet, args: { _runCheck: okCheck } });
  assert.strictEqual(res2.status, "failed");
  assert.deepStrictEqual(fs.readdirSync(bare), []);
});

function roadmapProject(content) {
  const root = fresh();
  const canonDir = path.join(root, "_requirements", "00-canonical");
  fs.mkdirSync(canonDir, { recursive: true });
  for (const f of roadmap.CANON_REQUIRED) fs.writeFileSync(path.join(canonDir, f), "x\n");
  if (content !== null) fs.writeFileSync(path.join(root, "ROADMAP.md"), content);
  return root;
}
const runRoadmap = (root, extra = {}) =>
  roadmap.run({ repoRoot: root, product: "Demo", outDir: "_requirements/00-canonical", log: quiet, args: {}, ...extra });

test("untouched installer scaffold: hand-off adds --force", async () => {
  const root = roadmapProject(renderScaffold());
  const res = await runRoadmap(root);
  assert.strictEqual(res.status, "needs_orchestration");
  assert.match(res.orchestration_prompt, /add --force/);
  assert.strictEqual(fs.readFileSync(path.join(root, "ROADMAP.md"), "utf8"), renderScaffold());
});

test("one changed character: no --force, keep path", async () => {
  const changed = renderScaffold().replace("# Roadmap", "# Roadmaps");
  assert.notStrictEqual(changed, renderScaffold());
  const res = await runRoadmap(roadmapProject(changed));
  assert.doesNotMatch(res.orchestration_prompt, /add --force/);
  assert.match(res.orchestration_prompt, /Keep every existing line/);
  assert.match(res.orchestration_prompt, /Never use --force/);
  assert.match(res.orchestration_prompt, /<!-- ledger:sprints -->/);
});

test("CRLF copy of the untouched scaffold: keep path, never --force", async () => {
  const crlf = Buffer.from(renderScaffold().replace(/\n/g, "\r\n"), "utf8");
  const root = roadmapProject(crlf);
  assert.strictEqual(roadmap.isUntouchedScaffold(path.join(root, "ROADMAP.md")), false);
  const res = await runRoadmap(root);
  assert.match(res.orchestration_prompt, /Never use --force/);
  assert.doesNotMatch(res.orchestration_prompt, /add --force/);
});

test("a roadmap the user wrote: keep path, never --force", async () => {
  const res = await runRoadmap(roadmapProject("# My plan\n\n- ship it\n"));
  assert.match(res.orchestration_prompt, /Keep every existing line/);
  assert.doesNotMatch(res.orchestration_prompt, /add --force/);
});

test("a filled-in scaffold (footer kept) is not forced over", async () => {
  const filled = renderScaffold().replace("_Major goals (epics)", "Epic 1: my own goal\n_Major goals (epics)");
  const res = await runRoadmap(roadmapProject(filled));
  assert.doesNotMatch(res.orchestration_prompt, /add --force/);
});

test("missing roadmap, dry run: the plain hand-off as before", async () => {
  const res = await runRoadmap(roadmapProject(null), { dryRun: true });
  assert.strictEqual(res.status, "needs_orchestration");
  assert.doesNotMatch(res.orchestration_prompt, /--force/);
  assert.match(res.orchestration_prompt, /Run roadmap:create --source canonical/);
});

test("missing roadmap and no generator in the project: the plain hand-off as before", async () => {
  const root = roadmapProject(null);
  const res = await runRoadmap(root);
  assert.doesNotMatch(res.orchestration_prompt, /--force/);
});

test("lostLines finds every dropped or changed line, and nothing else", () => {
  const before = "a\nb\nb\nc\n";
  assert.deepStrictEqual(roadmap.lostLines(before, "a\nb\nb\nc\nd\n"), []);
  assert.deepStrictEqual(roadmap.lostLines(before, "a\nb\nc\n"), ["b"]);
  assert.deepStrictEqual(roadmap.lostLines(before, "a\nb\nb\nc \n"), ["c"]);
  assert.deepStrictEqual(roadmap.lostLines("x\r\ny\r\n", "x\ny\n"), ["x\r", "y\r"]);
});

test("keep path: an edit that only adds lines passes the next run's check", async () => {
  const root = roadmapProject("# My plan\n\n- ship it\n  - nested\n");
  const first = await runRoadmap(root);
  assert.strictEqual(first.status, "needs_orchestration");
  assert.match(first.orchestration_prompt, /byte copy/);
  const rp = path.join(root, "ROADMAP.md");
  fs.writeFileSync(rp, fs.readFileSync(rp, "utf8").replace(/\n/g, "\r\n") + "\n## Epics\n- one\n<!-- ledger:sprints -->\n");
  const second = await runRoadmap(root);
  assert.strictEqual(second.status, "done");
});

test("keep path: a dropped user line fails the next run and names the copy", async () => {
  const root = roadmapProject("# My plan\n\n- ship it\n- keep me\n");
  const first = await runRoadmap(root);
  const copy = /saved at (.+?);/.exec(first.orchestration_prompt)[1];
  assert.ok(fs.existsSync(copy));
  const rp = path.join(root, "ROADMAP.md");
  fs.writeFileSync(rp, "# My plan\n\n- ship it\n## Epics\n<!-- ledger:sprints -->\n");
  const second = await runRoadmap(root);
  assert.strictEqual(second.status, "failed");
  assert.match(second.message, /lost 1 line/);
  assert.match(second.message, /keep me/);
  assert.ok(second.message.includes(copy));
  assert.strictEqual(fs.readFileSync(copy, "utf8"), "# My plan\n\n- ship it\n- keep me\n");
  fs.copyFileSync(copy, rp);
  assert.strictEqual((await runRoadmap(root)).status, "needs_orchestration");
});

test("keep path: a changed file saves a second copy and leaves the first alone", async () => {
  const root = roadmapProject("# A\n");
  const a = /saved at (.+?);/.exec((await runRoadmap(root)).orchestration_prompt)[1];
  fs.writeFileSync(path.join(root, "ROADMAP.md"), "# A\n- more\n");
  const b = /saved at (.+?);/.exec((await runRoadmap(root)).orchestration_prompt)[1];
  assert.notStrictEqual(a, b);
  assert.strictEqual(fs.readFileSync(a, "utf8"), "# A\n");
});

const mcDirOf = (root) => path.join(root, ".mc");
async function handOff(root) { return /saved at (.+?);/.exec((await runRoadmap(root)).orchestration_prompt)[1]; }

test("keep path: a copy that cannot be saved fails the step", async () => {
  const root = roadmapProject("# Mine\n- a\n");
  fs.writeFileSync(mcDirOf(root), "not a folder");
  const res = await runRoadmap(root);
  assert.strictEqual(res.status, "failed");
  assert.strictEqual(res.orchestration_prompt, undefined);
  assert.match(res.message, /nothing was changed/);
});

test("keep path: an unreadable pointer fails, never skips the check", async () => {
  const root = roadmapProject("# Mine\n- a\n");
  await handOff(root);
  fs.writeFileSync(path.join(mcDirOf(root), "roadmap-keep.json"), "{ not json");
  const res = await runRoadmap(root);
  assert.strictEqual(res.status, "failed");
  assert.match(res.message, /If ROADMAP\.md is intact, delete \.mc\/roadmap-keep\.json and run the setup again/);
});

test("keep path: a pointer whose copy is missing fails", async () => {
  const root = roadmapProject("# Mine\n- a\n");
  const copy = await handOff(root);
  fs.rmSync(copy);
  assert.strictEqual((await runRoadmap(root)).status, "failed");
});

test("keep path: a copy outside .mc fails and nothing from it is quoted", async () => {
  const root = roadmapProject("# Mine\n- a\n");
  await handOff(root);
  const outside = path.join(root, "secret-notes.txt");
  fs.writeFileSync(outside, "TOPSECRET-1\nTOPSECRET-2\nTOPSECRET-3\n");
  fs.writeFileSync(path.join(mcDirOf(root), "roadmap-keep.json"), JSON.stringify({ copy: outside }));
  const res = await runRoadmap(root);
  assert.strictEqual(res.status, "failed");
  assert.doesNotMatch(res.message, /TOPSECRET/);
  assert.doesNotMatch(res.message, /secret-notes/);
});

test("keep path: a copy inside .mc whose content does not match its name fails without quoting", async () => {
  const root = roadmapProject("# Mine\n- a\n");
  const copy = await handOff(root);
  fs.writeFileSync(copy, "TOPSECRET-1\n");
  const res = await runRoadmap(root);
  assert.strictEqual(res.status, "failed");
  assert.doesNotMatch(res.message, /TOPSECRET/);
});

test("keep path: the pointer is cleared once the roadmap step is done, the copy stays", async () => {
  const root = roadmapProject("# Mine\n- a\n");
  const copy = await handOff(root);
  const rp = path.join(root, "ROADMAP.md");
  fs.writeFileSync(rp, fs.readFileSync(rp, "utf8") + "\n## Epics\n<!-- ledger:sprints -->\n");
  assert.strictEqual((await runRoadmap(root)).status, "done");
  assert.ok(!fs.existsSync(path.join(mcDirOf(root), "roadmap-keep.json")));
  assert.ok(fs.existsSync(copy));
});

test("keep path: a leading byte-order mark on the first line is not a lost line", async () => {
  const root = roadmapProject("# Mine\n- a\n");
  await handOff(root);
  fs.writeFileSync(path.join(root, "ROADMAP.md"), "﻿# Mine\n- a\n## Epics\n<!-- ledger:sprints -->\n");
  assert.strictEqual((await runRoadmap(root)).status, "done");
  const root2 = roadmapProject("﻿# Mine\n- a\n");
  await handOff(root2);
  fs.writeFileSync(path.join(root2, "ROADMAP.md"), "# Mine\n- a\n## Epics\n<!-- ledger:sprints -->\n");
  assert.strictEqual((await runRoadmap(root2)).status, "done");
});

test("the generator's output does not reach this process's stdout", () => {
  const root = roadmapProject(null);
  fs.mkdirSync(path.join(root, "scripts", "mc"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts", "mc", "generate-roadmap-scaffold.js"), "console.log('GENERATOR-NOISE');\n");
  const { spawnSync } = require("child_process");
  const code = "require(" + JSON.stringify(path.join(__dirname, "phases", "roadmap.js")) + ").run({repoRoot:" + JSON.stringify(root) + ',outDir:"_requirements/00-canonical",log:()=>{},args:{}}).then(()=>{})';
  const r = spawnSync(process.execPath, ["-e", code], { encoding: "utf8" });
  assert.doesNotMatch(r.stdout, /GENERATOR-NOISE/);
});

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

test("paint is done when the serve URL answers 200", async () => {
  const server = await listen((req, res) => { res.statusCode = 200; res.end("ok"); });
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const res = await paint.run({ repoRoot: fresh(), product: "demo", log: quiet, args: { serveUrl: url } });
    assert.strictEqual(res.ok, true, res.message);
    assert.strictEqual(res.status, "done");
    assert.match(res.message, /serve OK/);
  } finally { server.close(); }
});

test("paint fails with reasons when nothing is listening", async () => {
  const server = await listen((req, res) => res.end("x"));
  const port = server.address().port;
  await new Promise((r) => server.close(r));
  const res = await paint.run({ repoRoot: fresh(), product: "demo", log: quiet, args: { serveUrl: `http://127.0.0.1:${port}/` } });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, "failed");
  assert.match(res.message, /serve FAILED/);
});

test("paint ignores any build command and runs nothing", async () => {
  const server = await listen((req, res) => { res.statusCode = 500; res.end("x"); });
  try {
    const url = "http://127.0.0.1:" + server.address().port + "/";
    const mark = path.join(fresh(), "ran.txt");
    const cmd = '"' + process.execPath + '" -e "require(\'fs\').writeFileSync(process.argv[1],\'x\')" "' + mark + '"';
    const res = await paint.run({ repoRoot: fresh(), log: quiet, args: { serveUrl: url, buildCmd: cmd } });
    assert.strictEqual(res.status, "failed");
    assert.doesNotMatch(res.message, /build/i);
    assert.ok(!fs.existsSync(mark));
  } finally { server.close(); }
});

test("paint accepts only a loopback http(s) URL without credentials", async () => {
  for (const bad of ["http://example.com/", "http://user:pw@127.0.0.1:1/", "ftp://127.0.0.1/", "file:///etc/passwd", "http://127.0.0.1.evil.com/", "nonsense"]) {
    const res = await paint.run({ repoRoot: fresh(), log: quiet, args: { serveUrl: bad } });
    assert.strictEqual(res.status, "failed", bad);
    assert.match(res.message, /serve FAILED \(the serve URL/, bad);
  }
  for (const good of ["http://localhost:3000/", "https://127.0.0.1:8443/x", "http://[::1]:5173/"]) {
    assert.deepStrictEqual(paint.checkServeUrl(good), { ok: true }, good);
  }
});

test("without a serve URL paint hands off as before", async () => {
  const res = await paint.run({ repoRoot: fresh(), product: "demo", log: quiet, args: {} });
  assert.strictEqual(res.status, "needs_orchestration");
});

test.after(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { } });
