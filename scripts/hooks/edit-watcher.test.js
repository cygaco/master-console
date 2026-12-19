"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const HOOK = path.join(__dirname, "edit-watcher.js");
const CANON = "requirements/00-canonical";
const OUTSIDE_TEXT = "outside bytes\n";
const NOT_MARKED = "[pulse] not marked (outside the project): ";

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

const graphText = (to) =>
  JSON.stringify({ edges: { explicit: [{ from: "requirements/source.md", to }] } });

function sandbox(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "edit-watcher-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const project = path.join(base, "project");
  const home = path.join(base, "home");
  fs.mkdirSync(home);
  put(path.join(project, "requirements", "source.md"), "b\n");
  return { base, project, home };
}

function runHook({ project, home }, rel = "requirements/source.md") {
  const system = process.platform === "win32" ? path.join(process.env.SystemRoot, "System32") : "/usr/bin";
  const env = {
    PATH: [path.dirname(process.execPath), system].join(path.delimiter),
    HOME: home,
    USERPROFILE: home,
    CLAUDE_PROJECT_DIR: project,
  };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const run = spawnSync(process.execPath, [HOOK], {
    cwd: project,
    env,
    encoding: "utf8",
    input: JSON.stringify({
      tool_name: "Edit",
      tool_input: { file_path: path.join(project, rel), old_string: "a", new_string: "b" },
    }),
  });
  assert.strictEqual(run.status, 0, run.stderr);
  return run.stderr;
}

const read = (file) => fs.readFileSync(file, "utf8");

test("a consumer above the project is not written", (t) => {
  const box = sandbox(t);
  const victim = put(path.join(box.base, "x.txt"), OUTSIDE_TEXT);
  put(path.join(box.project, CANON, "SPEC_GRAPH.json"), graphText(["../x.txt"]));
  const err = runHook(box);
  assert.strictEqual(read(victim), OUTSIDE_TEXT);
  assert.ok(err.includes(`${NOT_MARKED}../x.txt`), err);
});

test("an absolute consumer outside the project is not written, and is named", (t) => {
  const box = sandbox(t);
  const victim = put(path.join(box.base, "x.txt"), OUTSIDE_TEXT);
  put(path.join(box.project, CANON, "SPEC_GRAPH.json"), graphText([victim]));
  const err = runHook(box);
  assert.strictEqual(read(victim), OUTSIDE_TEXT);
  assert.ok(err.includes(`${NOT_MARKED}${victim}`), err);
});

test("a consumer through a linked folder that leads outside is not written", (t) => {
  const box = sandbox(t);
  const victim = put(path.join(box.base, "away", "x.txt"), OUTSIDE_TEXT);
  fs.symlinkSync(path.dirname(victim), path.join(box.project, "link"), "junction");
  put(path.join(box.project, CANON, "SPEC_GRAPH.json"), graphText(["link/x.txt"]));
  const err = runHook(box);
  assert.strictEqual(read(victim), OUTSIDE_TEXT);
  assert.ok(err.includes(`${NOT_MARKED}link/x.txt`), err);
});

test("a consumer that shares its file with one outside (hard link) leaves the outside bytes alone", (t) => {
  const box = sandbox(t);
  const victim = put(path.join(box.base, "x.txt"), OUTSIDE_TEXT);
  fs.linkSync(victim, path.join(box.project, "shared.txt"));
  put(path.join(box.project, CANON, "SPEC_GRAPH.json"), graphText(["shared.txt"]));
  runHook(box);
  assert.strictEqual(read(victim), OUTSIDE_TEXT);
});

test("a canonical_dir outside the project is not used; the default folder is, and the reason is named", (t) => {
  const box = sandbox(t);
  const victim = put(path.join(box.base, "victim.txt"), OUTSIDE_TEXT);
  const inside = put(path.join(box.project, "inside.md"), "inside\n");
  const other = put(path.join(box.project, "other.md"), "other\n");
  put(path.join(box.base, "canon", "SPEC_GRAPH.json"), graphText(["../victim.txt", "other.md"]));
  put(path.join(box.project, ".claude", "manifest.json"), JSON.stringify({ canonical_dir: "../canon" }));
  put(path.join(box.project, CANON, "SPEC_GRAPH.json"), graphText(["inside.md"]));
  const err = runHook(box);
  assert.strictEqual(read(victim), OUTSIDE_TEXT);
  assert.strictEqual(read(other), "other\n");
  assert.match(read(inside), /^<!-- STALE: requirements\/source\.md /);
  assert.match(err, /\[pulse\] canonical_dir not used .*\.\.\/canon/);
});

test("a graph in a canonical_dir outside the project is not rewritten", (t) => {
  const box = sandbox(t);
  const graph = put(path.join(box.base, "canon", "SPEC_GRAPH.json"), graphText([]));
  put(path.join(box.project, ".claude", "manifest.json"), JSON.stringify({ canonical_dir: "../canon" }));
  put(path.join(box.project, "requirements", "05-features", "f1", "NEW.md"), "b\n");
  runHook(box, "requirements/05-features/f1/NEW.md"); // path-literal-allowed: the watcher still reads the legacy feature folder
  assert.strictEqual(read(graph), graphText([]));
});

test("a default canonical folder that is a link leading outside is neither read nor rewritten", (t) => {
  const box = sandbox(t);
  const inside = put(path.join(box.project, "inside.md"), "inside\n");
  const graph = put(path.join(box.base, "canon", "SPEC_GRAPH.json"), graphText(["inside.md"]));
  fs.symlinkSync(path.dirname(graph), path.join(box.project, CANON), "junction");
  put(path.join(box.project, "requirements", "05-features", "f1", "NEW.md"), "b\n");
  runHook(box);
  runHook(box, "requirements/05-features/f1/NEW.md"); // path-literal-allowed: the watcher still reads the legacy feature folder
  assert.strictEqual(read(inside), "inside\n");
  assert.strictEqual(read(graph), graphText(["inside.md"]));
});

test("control: an inside consumer is still marked, and a new file type is still registered", (t) => {
  const box = sandbox(t);
  const inside = put(path.join(box.project, "docs", "consumer.md"), "consumer\n");
  const graph = put(path.join(box.project, CANON, "SPEC_GRAPH.json"), graphText(["docs/consumer.md"]));
  const err = runHook(box);
  assert.match(read(inside), /^<!-- STALE: requirements\/source\.md changed at .+ -->\nconsumer\n$/);
  assert.ok(!err.includes("outside the project"), err);
  put(path.join(box.project, "requirements", "05-features", "f1", "NEW.md"), "b\n");
  runHook(box, "requirements/05-features/f1/NEW.md"); // path-literal-allowed: the watcher still reads the legacy feature folder
  assert.deepStrictEqual(JSON.parse(read(graph)).file_types.discovered, ["NEW.md"]);
});
