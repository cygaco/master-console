"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");

const ep = require("./lib/existing-project");
const setup = require(path.join(require("../scaffold/record.fixture").checkout(), "scripts", "bootstrap", "phases", "setup.js"));
const paint = require("./phases/paint");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mc-existing-test-"));
const fresh = () => fs.mkdtempSync(path.join(tmpRoot, "d-"));
const quiet = () => {};
const okCheck = () => ({ code: 0, stdout: "", stderr: "" });
const put = (root, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};

test("a folder holding only Master Console's own files is a new project", () => {
  const root = fresh();
  fs.mkdirSync(path.join(root, ".claude"));
  fs.mkdirSync(path.join(root, "scripts"));
  for (const f of ["CLAUDE.md", "ROADMAP.md", "TRACKER.md", ".gitignore"]) put(root, f, "x\n");
  assert.strictEqual(ep.isExistingProject(root), false);
});

test("each project signal makes the folder an existing project", () => {
  const files = ["package.json", "pyproject.toml", "requirements.txt", "setup.py", "Cargo.toml", "go.mod", "Gemfile",
    "pom.xml", "build.gradle", "App.csproj", "composer.json", "Makefile", "README.md", "readme.txt", "README"];
  for (const f of files) {
    const root = fresh();
    fs.mkdirSync(path.join(root, ".claude"));
    put(root, f, "x\n");
    assert.strictEqual(ep.isExistingProject(root), true, f);
  }
  for (const d of ["src", "app"]) {
    const root = fresh();
    fs.mkdirSync(path.join(root, d));
    assert.strictEqual(ep.isExistingProject(root), true, d);
  }
});

test("the README description skips headings, badges and code", () => {
  const root = fresh();
  put(root, "README.md", [
    "# Widget Co", "",
    "[![build](https://x/y.svg)](https://x) [![npm](https://x/z.svg)](https://x)", "",
    "```bash", "npm install", "```", "",
    "Widget Co tracks the widgets your shop sells and tells you when you run low.", "",
    "More text that is not used.", ""].join("\n"));
  const r = ep.readmeDescription(root);
  assert.strictEqual(r.text, "Widget Co tracks the widgets your shop sells and tells you when you run low.");
  assert.strictEqual(r.source, "README.md");
});

test("the name comes from package.json, then pyproject, then Cargo, then the folder", () => {
  const a = fresh(); put(a, "package.json", '{"name":"from-pkg"}');
  assert.strictEqual(ep.detectProject(a).name, "from-pkg");
  const b = fresh(); put(b, "pyproject.toml", '[project]\nname = "from-py"\n');
  assert.strictEqual(ep.detectProject(b).name, "from-py");
  const c = fresh(); put(c, "Cargo.toml", '[package]\nname = "from-cargo"\n');
  assert.strictEqual(ep.detectProject(c).name, "from-cargo");
  const d = fresh(); put(d, "README.md", "hello\n");
  assert.strictEqual(ep.detectProject(d).name, path.basename(d));
});

test("stack lines and commands come from the manifests", () => {
  const root = fresh();
  put(root, "package.json", JSON.stringify({ name: "a", scripts: { build: "x", test: "y", postinstall: "z" }, dependencies: { next: "1" } }));
  put(root, "go.mod", "module x\n");
  put(root, "Makefile", "test:\n\techo\nbuild:\n\techo\n");
  const d = ep.detectProject(root);
  assert.strictEqual(d.stack.fields.framework, "Next.js");
  assert.ok(d.stack.lines.includes("Go project"));
  assert.deepStrictEqual(d.commands.makeTargets, ["test", "build"]);
  assert.deepStrictEqual(d.appCommands.map((c) => c.command), ["npm test", "npm run build"]);
});

test("setup on an existing Python repo drafts the brief and adds no app", async () => {
  const root = fresh();
  fs.mkdirSync(path.join(root, ".claude"));
  put(root, "pyproject.toml", '[project]\nname = "snake"\n');
  put(root, "README.md", "# Snake\n\nSnake keeps score for the office table tennis league every week.\n");
  put(root, "main.py", "print(1)\n");
  put(root, ".gitignore", "venv/\n");
  const res = await setup.run({ repoRoot: root, inPlace: true, log: quiet, args: { _runCheck: okCheck } });
  assert.strictEqual(res.status, "done", res.message);
  assert.strictEqual(res.data.existingProject, true);
  assert.strictEqual(res.data.detected.name, "snake");
  assert.strictEqual(res.data.product, "snake");
  assert.ok(!fs.existsSync(path.join(root, "package.json")), "no app was added");
  assert.ok(!fs.existsSync(path.join(root, "next.config.js")) && !fs.existsSync(path.join(root, "next.config.mjs")));
  assert.strictEqual(fs.readFileSync(path.join(root, ".gitignore"), "utf8"), "venv/\n");
  const brief = fs.readFileSync(path.join(root, res.data.intentFile), "utf8");
  assert.match(brief, /Snake keeps score for the office table tennis league/);
  assert.match(brief, /Python project/);
  assert.doesNotMatch(brief, /needs input: what/);
});

test("the three answers override the drafted lines", async () => {
  const root = fresh();
  fs.mkdirSync(path.join(root, ".claude"));
  put(root, "package.json", '{"name":"old-name"}');
  put(root, "README.md", "# T\n\nThe drafted sentence about what this does for people.\n");
  const res = await setup.run({ repoRoot: root, name: "New Name", what: "My own sentence.", who: "Shops", log: quiet, args: { _runCheck: okCheck } });
  const brief = fs.readFileSync(path.join(root, res.data.intentFile), "utf8");
  assert.match(brief, /My own sentence\./);
  assert.doesNotMatch(brief, /drafted sentence/);
  assert.match(brief, /Shops/);
  assert.match(brief, /New Name/);
});

test("a new empty project keeps the app scaffold path", async () => {
  const root = fresh();
  fs.mkdirSync(path.join(root, ".claude"));
  const res = await setup.run({ repoRoot: root, name: "Demo", what: "w", who: "p", log: quiet, args: { _runCheck: okCheck } });
  assert.strictEqual(res.status, "done", res.message);
  assert.strictEqual(res.data.existingProject, false);
  assert.ok(fs.existsSync(path.join(root, "package.json")));
});

test("paint on an existing project asks for no web address and adds no app", async () => {
  const root = fresh();
  put(root, "pyproject.toml", "[project]\nname='x'\n");
  const res = await paint.run({ repoRoot: root, product: "x", log: quiet, args: {} });
  assert.strictEqual(res.status, "done");
  assert.deepStrictEqual(res.data.appCommands, []);
  assert.match(res.message, /I could not find how to run your app here; tell me the command you use and I will note it in the brief\./);
  assert.ok(!fs.existsSync(path.join(root, "package.json")));
});

test("paint names the Makefile target it saw but runs nothing", async () => {
  const root = fresh();
  put(root, "Makefile", "test:\n\techo hi\n");
  const res = await paint.run({ repoRoot: root, product: "x", log: quiet, args: { runApp: "test" } });
  assert.match(res.message, /make test/);
  assert.strictEqual(res.data.appRun.ran, false);
});

function nodeProject(scripts, withModules) {
  const root = fresh();
  put(root, "package.json", JSON.stringify({ name: "p", scripts }));
  if (withModules) fs.mkdirSync(path.join(root, "node_modules"));
  return root;
}

test("--run-app refuses install-type names and names that are not in package.json", async () => {
  const root = nodeProject({ test: "echo ok", install: "x", preinstall: "x", postinstall: "x", prepare: "x", ci: "x", "test:ci": "x", build: "npm install && echo", pretest: "npm ci" }, true);
  let started = 0;
  const spawnImpl = () => { started++; throw new Error("must not start"); };
  for (const name of ["install", "preinstall", "postinstall", "prepare", "ci", "test:ci", "build", "test", "nope", "../x", "test; rm -rf x", ""]) {
    const r = await ep.runAppScript(root, name, { spawnImpl });
    assert.strictEqual(r.ran, false, name);
  }
  assert.strictEqual(started, 0);
  const res = await paint.run({ repoRoot: root, product: "p", log: quiet, args: { runApp: "install" } });
  assert.strictEqual(res.data.appRun.ran, false);
  assert.deepStrictEqual(res.data.appCommands, []);
});

test("--run-app runs nothing and says to install first when node_modules is missing", async () => {
  const root = nodeProject({ test: "echo ok" }, false);
  const r = await ep.runAppScript(root, "test", { spawnImpl: () => { throw new Error("must not start"); } });
  assert.strictEqual(r.ran, false);
  assert.strictEqual(r.message, "Run `npm install` first, then I can run `npm test` for you.");
});

test("--run-app starts one script with an argument list and records the exit and last 20 lines", async () => {
  const root = nodeProject({ test: "echo ok" }, true);
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.emit("data", Buffer.from(Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n") + "\n"));
      child.emit("close", 0);
    });
    return child;
  };
  const r = await ep.runAppScript(root, "test", { spawnImpl });
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0].args.slice(-3), ["run", "--ignore-scripts", "test"]);
  assert.strictEqual(calls[0].opts.shell, false);
  assert.strictEqual(calls[0].cmd, process.execPath);
  assert.ok(!calls[0].args.some((a) => /install|\s/.test(String(a)) && !/npm-cli\.js$/.test(String(a)) && !/^[A-Za-z]:|^\//.test(String(a))));
  assert.strictEqual(r.ran, true);
  assert.strictEqual(r.exit, 0);
  assert.strictEqual(r.tail.length, 20);
  assert.strictEqual(r.tail[19], "line 30");
});

test("--run-app stops a script that runs past the time limit", async () => {
  const root = nodeProject({ test: "x" }, true);
  let killed = false;
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.kill = () => { killed = true; setImmediate(() => child.emit("close", null)); };
    return child;
  };
  const r = await ep.runAppScript(root, "test", { spawnImpl, timeoutMs: 20 });
  assert.strictEqual(killed, true);
  assert.strictEqual(r.timedOut, true);
  assert.strictEqual(r.exit, null);
});

test("--run-app really runs a package.json script that prints ok (empty node_modules)", async () => {
  const root = nodeProject({ test: "node -e \"console.log('ok')\"" }, true);
  const r = await ep.runAppScript(root, "test", { timeoutMs: 60000 });
  assert.strictEqual(r.ran, true, r.message);
  assert.strictEqual(r.exit, 0);
  assert.ok(r.tail.includes("ok"));
});

test("--run-app refuses a script name that starts with a dash", async () => {
  const root = nodeProject({ "-x": "echo hi", "--prefix": "echo hi", test: "echo ok" }, true);
  let started = 0;
  for (const name of ["-x", "--prefix", "-"]) {
    const r = await ep.runAppScript(root, name, { spawnImpl: () => { started++; throw new Error("must not start"); } });
    assert.strictEqual(r.ran, false, name);
  }
  assert.strictEqual(started, 0);
  assert.deepStrictEqual(ep.detectProject(root).appCommands.map((c) => c.script), ["test"]);
});

test("--run-app runs nothing when npm is not found next to Node", async () => {
  const root = nodeProject({ test: "echo ok" }, true);
  let started = 0;
  const r = await ep.runAppScript(root, "test", { findNpmCli: () => null, spawnImpl: () => { started++; throw new Error("must not start"); } });
  assert.strictEqual(started, 0);
  assert.strictEqual(r.ran, false);
  assert.strictEqual(r.message, "I could not find npm next to Node here; run `npm test` yourself to check your app.");
});

test("the confirm question carries the script's whole command, never cut", () => {
  const whole = `node build.js ${"x".repeat(200)}`;
  const root = nodeProject({ test: "node --test src", build: whole }, true);
  const [t, b] = ep.detectProject(root).appCommands;
  assert.strictEqual(t.question, "May I run your project's own scripts: `npm test` (it runs: `node --test src`) now, and its lint, type and format checks after each edit?");
  assert.strictEqual(b.body, whole);
  assert.ok(b.question.includes("`npm run build`") && b.question.includes(whole));
});

test("a script over 300 characters or on several lines is not offered and --run-app refuses it", async () => {
  const longOne = `node build.js ${"x".repeat(300)}`;
  const multi = "node a.js\nnode b.js";
  const root = nodeProject({ test: "node --test src", build: longOne, lint: multi }, true);
  const d = ep.detectProject(root);
  assert.deepStrictEqual(d.appCommands.map((c) => c.script), ["test"]);
  assert.deepStrictEqual(d.longScripts.map((l) => l.script).sort(), ["build", "lint"]);
  assert.match(ep.appCommandsSentence(d), /Your build script is long; run `npm run build` yourself/);
  for (const name of ["build", "lint"]) {
    const r = await ep.runAppScript(root, name, { spawnImpl: () => { throw new Error("must not start"); } });
    assert.strictEqual(r.ran, false);
    assert.strictEqual(r.message, `Your ${name} script is long; run \`npm run ${name}\` yourself if you want to check your app.`);
  }
  const exact = nodeProject({ test: "x".repeat(300) }, true);
  assert.strictEqual(ep.detectProject(exact).appCommands.length, 1);
});

test("the timeout runs Windows' taskkill by its full path, with an argument list and no shell", () => {
  const calls = [];
  const saved = process.env.SystemRoot;
  process.env.SystemRoot = "C:\\Win";
  try {
    ep.killTree({ pid: 4321, kill() {} }, { platform: "win32", execFileImpl: (cmd, args, o) => calls.push({ cmd, args, o }) });
  } finally {
    if (saved === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = saved;
  }
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].cmd, path.join("C:\\Win", "System32", "taskkill.exe"));
  assert.ok(path.isAbsolute(calls[0].cmd) || /^[A-Za-z]:/.test(calls[0].cmd));
  assert.deepStrictEqual(calls[0].args, ["/PID", "4321", "/T", "/F"]);
  assert.strictEqual(calls[0].o.shell, false);
});

test("setup does not wait for a process the script left running with the output pipe open", async () => {
  const root = nodeProject({ leave: "node leave.js" }, true);
  put(root, "leave.js", [
    "const { spawn } = require('child_process');",
    "const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'inherit', detached: true });",
    "c.unref();",
    "console.log('npm done');",
  ].join("\n"));
  const started = Date.now();
  const r = await ep.runAppScript(root, "leave", { timeoutMs: 15000, graceMs: 500 });
  const took = Date.now() - started;
  assert.strictEqual(r.ran, true, r.message);
  assert.strictEqual(r.timedOut, false);
  assert.strictEqual(r.exit, 0);
  assert.match(r.message, /a process your script started may still be running/i);
  assert.ok(took < 10000, `took ${took} ms`);
});

test("a timeout stops the whole process tree and returns at once", async () => {
  const root = nodeProject({ hang: "node hang.js" }, true);
  const pidFile = path.join(root, "child.pid");
  put(root, "hang.js", [
    "const { spawn } = require('child_process');",
    "const code = \"require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000)\";",
    `spawn(process.execPath, ['-e', code, ${JSON.stringify(pidFile)}], { stdio: 'inherit' });`,
    "setTimeout(() => {}, 60000);",
  ].join("\n"));
  const started = Date.now();
  const r = await ep.runAppScript(root, "hang", { timeoutMs: 3000 });
  const took = Date.now() - started;
  assert.strictEqual(r.timedOut, true, r.message);
  assert.strictEqual(r.exit, null);
  assert.match(r.message, /stopped after 3 s/);
  assert.ok(took < 8000, `took ${took} ms`);
  assert.ok(fs.existsSync(pidFile), "the grandchild started");
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  await new Promise((res) => setTimeout(res, 700));
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  assert.strictEqual(alive, false, "the grandchild is gone");
});

test("a README, manifest or src entry that is a link counts as a project signal", (t) => {
  let made = 0;
  for (const [name, isDir] of [["README.md", false], ["package.json", false], ["src", true], ["app", true]]) {
    const root = fresh();
    const target = path.join(tmpRoot, `target-${path.basename(root)}-${name}`);
    if (isDir) fs.mkdirSync(target); else fs.writeFileSync(target, "x\n");
    try { fs.symlinkSync(target, path.join(root, name), isDir ? "junction" : "file"); } catch (e) {
      console.log(`skipped ${name}: cannot create a symlink here (${e.code})`);
      continue;
    }
    made++;
    assert.strictEqual(ep.isExistingProject(root), true, name);
  }
  if (!made) t.skip("this OS cannot create a symlink for this user");
});

const ROOT = path.join(__dirname, "..", "..");
test("setup.md asks to run the exact command and runs it only on yes", () => {
  const t = fs.readFileSync(path.join(ROOT, ".claude", "commands", "mc", "setup.md"), "utf8");
  assert.match(t, /appCommands\[i\]\.question/);
  assert.match(t, /May I run your project's own scripts: `npm test` \(it runs: /);
  assert.match(t, /--project-checks yes/);
  assert.match(t, /only after the person's own yes, in their own message/);
  assert.match(t, /--run-app/);
  assert.match(t, /Never run an install step/);
  assert.match(t, /for a new or an existing project/);
});

test("spinup.md never tells the model to pass the GitHub option and hands over the person's line", () => {
  const t = fs.readFileSync(path.join(ROOT, ".claude", "commands", "bootstrap", "spinup.md"), "utf8");
  assert.doesNotMatch(t, /--github/);
  assert.match(t, /gh repo create <name> --private --source=\. --remote=origin --push/);
});
