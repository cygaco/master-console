"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const catalog = require("../dispatch/catalog");

const ROOT = path.resolve(__dirname, "..", "..");
const HOOK = path.join(__dirname, "served-model.js");
const LOG_REL = path.join(".claude", "runtime", "served-models.jsonl");
const OLD = "claude-opus-5-5";
const PIN = "claude-opus-5-6";
const MARKER = "MARKERTEXT9931";
const HEX = "0123456789abcdef";

function project(definitions = { gamma: PIN }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-served-hook-"));
  fs.mkdirSync(path.join(dir, ".claude", "agents", "president"), { recursive: true });
  for (const [name, model] of Object.entries(definitions)) {
    fs.writeFileSync(path.join(dir, ".claude", "agents", "president", `${name}-def.md`), `---\nname: ${name}\n${model === null ? "" : `model: ${model}\n`}---\nbody\n`);
  }
  return dir;
}

function run(dir, payload, nodeArgs = []) {
  const input = typeof payload === "string" ? payload : JSON.stringify(payload);
  return spawnSync(process.execPath, [...nodeArgs, HOOK], { cwd: dir, input, encoding: "utf8", timeout: 30000, env: { ...process.env, CLAUDE_PROJECT_DIR: dir } });
}

const payload = (toolInput, toolResponse, over = {}) => ({
  session_id: "11111111-2222-3333-4444-555555555555",
  transcript_path: "/nowhere/at/all.jsonl",
  hook_event_name: "PostToolUse",
  tool_name: "Agent",
  tool_input: { prompt: `${MARKER} prompt`, description: `${MARKER} description`, ...toolInput },
  tool_response: toolResponse,
  ...over,
});
const lines = (dir) => {
  try {
    return fs.readFileSync(path.join(dir, LOG_REL), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
const context = (r) => (r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : null);

const STATES = {
  completed: { status: "completed", agentId: "a4d2c8f1e0b3a297", resolvedModel: OLD, content: [{ type: "text", text: `${MARKER} result` }] },
  async_launched: { status: "async_launched", agentId: "a4d2c8f1e0b3a297", resolvedModel: OLD, prompt: `${MARKER}`, outputFile: `/x/${MARKER}` },
  teammate_spawned: { status: "teammate_spawned", agent_id: `aGamma-${MARKER}-${HEX}`, resolvedModel: OLD, name: `Gamma-${MARKER}` },
};

for (const [status, response] of Object.entries(STATES)) {
  test(`${status}: served ${OLD} against a ${PIN} pin gives the line and a log entry with both`, () => {
    const dir = project();
    const name = `Gamma-${MARKER}`;
    const r = run(dir, payload({ subagent_type: "gamma", name }, response));
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(
      context(r),
      `gamma was started on ${OLD}, not on ${PIN}, the model its definition names. This session may have been opened before the model was changed; a new session reads it again. Report ${OLD}.`,
    );
    assert.strictEqual(JSON.parse(r.stdout).hookSpecificOutput.hookEventName, "PostToolUse");
    const [row, ...rest] = lines(dir);
    assert.strictEqual(rest.length, 0);
    assert.deepStrictEqual(Object.keys(row).sort(), ["asked", "helper_id", "named", "served", "session_id", "source", "time", "type"]);
    assert.deepStrictEqual(
      [row.type, row.asked, row.named, row.served, row.source, row.session_id],
      ["gamma", null, PIN, OLD, "agent result", "11111111-2222-3333-4444-555555555555"],
    );
    assert.ok(row.helper_id, "a helper id");
    assert.ok(Number.isFinite(Date.parse(row.time)), "a time");
    const raw = fs.readFileSync(path.join(dir, LOG_REL), "utf8");
    assert.ok(!raw.includes(MARKER), `nothing of the prompt, the name, the description, a path or the result is logged: ${raw}`);
    assert.ok(!r.stdout.includes(MARKER), `nor said: ${r.stdout}`);
  });
}

test("a teammate's id is logged without the name in it", () => {
  const dir = project();
  run(dir, payload({ subagent_type: "gamma", name: `Gamma-${MARKER}` }, STATES.teammate_spawned));
  assert.strictEqual(lines(dir)[0].helper_id, `a${HEX}`);
});

test("equal: no line, the entry is still written", () => {
  const dir = project();
  const r = run(dir, payload({ subagent_type: "gamma" }, { status: "completed", agentId: "a4d2c8f1e0b3a297", resolvedModel: PIN }));
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, "");
  assert.strictEqual(lines(dir)[0].served, PIN);
});

test("a short name asked for, no pin: the full id the catalog gives it", () => {
  const dir = project({});
  const full = catalog.resolveModelAlias("opus");
  const r = run(dir, payload({ subagent_type: "general-purpose", model: "opus" }, { status: "completed", agentId: "a1b2c3d4e5f60718", resolvedModel: OLD }));
  assert.strictEqual(
    context(r),
    `general-purpose was started on ${OLD}, not on ${full}, which the short name "opus" stands for in a new session. This session may have been opened before the model was changed; a new session reads it again. Report ${OLD}.`,
  );
  assert.deepStrictEqual([lines(dir)[0].asked, lines(dir)[0].named], ["opus", null]);
  const same = run(dir, payload({ subagent_type: "general-purpose", model: "opus" }, { status: "completed", agentId: "a1b2c3d4e5f60719", resolvedModel: full }));
  assert.strictEqual(same.stdout, "");
});

test("no type: the line says \"A helper\", and the name is neither said nor logged", () => {
  const dir = project({});
  const r = run(dir, payload({ name: `Helper-${MARKER}`, model: "opus" }, { status: "teammate_spawned", agent_id: `aHelper-${MARKER}-${HEX}`, resolvedModel: OLD, name: `Helper-${MARKER}` }));
  assert.ok(context(r).startsWith(`A helper was started on ${OLD}, `), context(r));
  assert.strictEqual(lines(dir)[0].type, null);
  assert.ok(!r.stdout.includes(MARKER), r.stdout);
  assert.ok(!fs.readFileSync(path.join(dir, LOG_REL), "utf8").includes(MARKER));
});

test("a model text is a short name or a claude- id, and nothing else", () => {
  const { modelText } = require("./lib/served-model");
  for (const good of ["opus", "sonnet", "haiku", "fable", "best", "default", "inherit", "opusplan", "opus[1m]", PIN, `${PIN}[1m]`, "us.anthropic.claude-opus-4-20250514-v1:0", "claude-opus-4@20250514"]) {
    assert.strictEqual(modelText(good), good);
  }
  for (const bad of ["", "gpt-6.1-sol", `sk-${MARKER}`, "/opt/x/claude-notes", "C:\\x\\claude-opus", "claude_opus", "claude-opus-5-6 and more", `claude-${"x".repeat(94)}`, "<synthetic>", null, 5]) {
    assert.strictEqual(modelText(bad), null, String(bad));
  }
});

test("a token or a host name that merely contains claude- is no model text", () => {
  const { modelText } = require("./lib/served-model");
  for (const bad of [`sk-claude-${MARKER}`, "mail.claude-example", "claude-secret-9f3a", `claude-opus-${MARKER}`, "claude-", "claude-opus-5-6@token"]) assert.strictEqual(modelText(bad), null, bad);
  for (const good of ["claude-3-5-sonnet-20241022", "claude-3-5-sonnet-latest", "claude-opus-4-1@20250805", "claude-haiku-4-5-20251001"]) assert.strictEqual(modelText(good), good);
});

test("modelsUsed that holds a model and nothing readable beside it: unknown, no line", () => {
  for (const other of [null, 7, {}]) {
    const dir = project();
    const r = run(dir, payload({ subagent_type: "gamma" }, { status: "completed", agentId: "a4d2c8f1e0b3a297", resolvedModel: OLD, modelsUsed: [OLD, other] }));
    assert.deepStrictEqual([r.status, r.stdout, lines(dir)[0].served], [0, "", "unknown"], JSON.stringify(other));
  }
});

test("modelsUsed without resolvedModel: the line does not say on which model it was started", () => {
  const dir = project();
  const line = context(run(dir, payload({ subagent_type: "gamma" }, { status: "completed", agentId: "a4d2c8f1e0b3a297", modelsUsed: [OLD] })));
  assert.match(line, new RegExp(`^gamma ran on ${OLD}; its definition names ${PIN}\\.`));
  assert.ok(!/started/.test(line), line);
});

test("asked, named and served that are no model text: null, null and \"unknown\", and none of it is said", () => {
  for (const marker of [`sk-${MARKER}`, `/opt/${MARKER}/token`]) {
    const dir = project({ gamma: marker });
    const r = run(dir, payload({ subagent_type: "gamma", model: marker }, { status: "completed", agentId: "a4d2c8f1e0b3a297", resolvedModel: marker }));
    assert.deepStrictEqual([r.status, r.stdout, r.stderr], [0, "", ""], marker);
    assert.deepStrictEqual([lines(dir)[0].asked, lines(dir)[0].named, lines(dir)[0].served, lines(dir)[0].source], [null, null, "unknown", "none"], marker);
    assert.ok(!fs.readFileSync(path.join(dir, LOG_REL), "utf8").includes(MARKER), marker);
  }
  const asked = run(project(), payload({ subagent_type: "gamma", model: `sk-${MARKER}` }, { status: "completed", agentId: "a4d2c8f1e0b3a297", resolvedModel: OLD }));
  const named = run(project({ gamma: `sk-${MARKER}` }), payload({ subagent_type: "gamma", model: "opus" }, { status: "completed", agentId: "a4d2c8f1e0b3a297", resolvedModel: OLD }));
  const served = project();
  const one = run(served, payload({ subagent_type: "gamma" }, { status: "completed", agentId: "a4d2c8f1e0b3a297", resolvedModel: OLD, modelsUsed: [OLD, `sk-${MARKER}`] }));
  assert.ok(context(asked) && context(named), "the good values still give the line");
  assert.deepStrictEqual([one.stdout, lines(served)[0].served], ["", "unknown"]);
  for (const r of [asked, named, one]) assert.ok(!r.stdout.includes(MARKER), r.stdout);
});

test("a suffix such as [1m] is no difference, on either side", () => {
  for (const [named, served] of [[PIN, `${PIN}[1m]`], [`${PIN}[1m]`, PIN]]) {
    const dir = project({ gamma: named });
    const r = run(dir, payload({ subagent_type: "gamma" }, { status: "completed", agentId: "a4d2c8f1e0b3a297", resolvedModel: served }));
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout, "", `${served} against ${named}`);
  }
});

test("served is resolvedModel and all of modelsUsed, in order, without repeats; more than one has its own line", () => {
  for (const [response, served] of [
    [{ resolvedModel: PIN, modelsUsed: [PIN, OLD] }, [PIN, OLD]],
    [{ resolvedModel: OLD, modelsUsed: [PIN] }, [OLD, PIN]],
    [{ resolvedModel: OLD, modelsUsed: [OLD, PIN, OLD, "<synthetic>"] }, [OLD, PIN]],
  ]) {
    const dir = project();
    const r = run(dir, payload({ subagent_type: "gamma" }, { status: "completed", agentId: "a4d2c8f1e0b3a297", ...response }));
    assert.strictEqual(lines(dir)[0].served, served.join(", "));
    assert.strictEqual(context(r), `gamma ran on ${served[0]}, then ${served[1]}; its definition names ${PIN}. Report the models it ran on.`);
  }
});

test("no resolvedModel: served \"unknown\", source \"none\", no line", () => {
  const dir = project();
  const r = run(dir, payload({ subagent_type: "gamma" }, { status: "completed", agentId: "a4d2c8f1e0b3a297" }));
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, "");
  assert.deepStrictEqual([lines(dir)[0].served, lines(dir)[0].source], ["unknown", "none"]);
});

test("damaged input: exit 0, no output, nothing written", () => {
  for (const bad of ["", "not json", "[]", "null", "{}", JSON.stringify({ tool_name: "Agent" }), JSON.stringify({ tool_name: "Bash", tool_input: {}, tool_response: {} })]) {
    const dir = project();
    const r = run(dir, bad);
    assert.deepStrictEqual([r.status, r.stdout, r.stderr], [0, "", ""], `input ${JSON.stringify(bad)}`);
    assert.deepStrictEqual(lines(dir), [], `input ${JSON.stringify(bad)}`);
  }
});

test("no definition and no model asked: exit 0, no output, the entry says named null", () => {
  const dir = project({});
  const r = run(dir, payload({ subagent_type: "Explore" }, { status: "completed", agentId: "a4d2c8f1e0b3a297", resolvedModel: OLD }));
  assert.deepStrictEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
  assert.deepStrictEqual([lines(dir)[0].named, lines(dir)[0].served], [null, OLD]);
});

test("an unwritable log: exit 0, no output", () => {
  const dir = project();
  fs.mkdirSync(path.join(dir, LOG_REL), { recursive: true });
  const r = run(dir, payload({ subagent_type: "gamma" }, STATES.completed));
  assert.deepStrictEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
});

function fsPreload(dir, refuses) {
  const file = path.join(dir, "preload.js");
  const seen = path.join(dir, "refused.txt");
  fs.writeFileSync(file, `const fs = require("fs"); const path = require("path");
const append = fs.appendFileSync.bind(fs);
const refuses = ${refuses};
for (const target of [fs, fs.promises]) for (const name of Object.keys(target)) {
  const real = target[name];
  if (typeof real !== "function" || /^[A-Z_]/.test(name) || (target === fs && name === "promises")) continue;
  target[name] = function (p, ...rest) {
    if ((typeof p === "string" || Buffer.isBuffer(p) || p instanceof URL) && refuses(path.resolve(String(p)), name)) {
      append(${JSON.stringify(seen)}, name + "\\n");
      throw Object.assign(new Error("refused by the test"), { code: "EACCES" });
    }
    return real.call(this, p, ...rest);
  };
}
`);
  return { args: ["--require", file], refused: () => (fs.existsSync(seen) ? fs.readFileSync(seen, "utf8") : "") };
}

test("the hook reads no transcript: nothing below the projects folder is touched", () => {
  const dir = project();
  const config = path.join(dir, "claude-config");
  const projects = path.join(config, "projects");
  const session = path.join(projects, "p", "11111111-2222-3333-4444-555555555555");
  fs.mkdirSync(path.join(session, "subagents"), { recursive: true });
  const transcript = path.join(session, "subagents", "agent-a4d2c8f1e0b3a297.jsonl");
  fs.writeFileSync(transcript, "{}\n");
  const guard = fsPreload(dir, `(p) => p === ${JSON.stringify(projects)} || p.startsWith(${JSON.stringify(projects + path.sep)})`);
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  try {
    const probe = spawnSync(process.execPath, [...guard.args, "-e", `try { require("fs").readFileSync(${JSON.stringify(transcript)}); } catch (e) { process.stdout.write(e.code); }`], { encoding: "utf8" });
    assert.deepStrictEqual([probe.stdout, guard.refused()], ["EACCES", "readFileSync\n"]);
    fs.rmSync(path.join(dir, "refused.txt"));
    for (const response of Object.values(STATES)) {
      const r = run(dir, payload({ subagent_type: "gamma" }, response, { transcript_path: transcript }), guard.args);
      assert.strictEqual(r.status, 0, r.stderr);
      assert.ok(context(r), "the hook did its work");
    }
    assert.strictEqual(guard.refused(), "");
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});

test("a definition file or folder that cannot be read: no line", () => {
  const cases = {
    "the only definition file": [{ gamma: PIN }, `(p, n) => n.startsWith("readFile") && p.endsWith("gamma-def.md")`],
    "a folder of definitions": [{ gamma: PIN }, `(p, n) => n.startsWith("readdir") && path.basename(p) === "president"`],
    "a second file, beside a definition that says inherit": [{ gamma: "inherit", other: PIN }, `(p, n) => n.startsWith("readFile") && p.endsWith("other-def.md")`],
    "another file, with no definition of this type": [{ other: PIN }, `(p, n) => n.startsWith("readFile") && p.endsWith("other-def.md")`],
  };
  for (const [name, [definitions, refuses]] of Object.entries(cases)) {
    const dir = project(definitions);
    const guard = fsPreload(dir, refuses);
    const r = run(dir, payload({ subagent_type: "gamma", model: "opus" }, { status: "completed", agentId: "a4d2c8f1e0b3a297", resolvedModel: OLD }), guard.args);
    assert.ok(guard.refused(), `${name}: the lookup met it`);
    assert.deepStrictEqual([r.status, r.stdout, r.stderr], [0, "", ""], name);
    assert.deepStrictEqual([lines(dir)[0].named, lines(dir)[0].served], [null, OLD], name);
  }
  const dir = project({ gamma: PIN, other: PIN });
  const guard = fsPreload(dir, `(p, n) => n.startsWith("readFile") && p.endsWith("other-def.md")`);
  const r = run(dir, payload({ subagent_type: "gamma" }, STATES.completed), guard.args);
  assert.ok(guard.refused());
  assert.deepStrictEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
});

test("a closed stdout pipe: exit 0, nothing on stderr", async () => {
  const { spawn } = require("child_process");
  const dir = project();
  const child = spawn(process.execPath, [HOOK], { cwd: dir, env: { ...process.env, CLAUDE_PROJECT_DIR: dir }, stdio: ["pipe", "pipe", "pipe"], timeout: 30000 });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const closed = new Promise((resolve) => child.stdout.once("close", resolve));
  child.stdout.destroy();
  await closed;
  child.stdin.end(JSON.stringify(payload({ subagent_type: "gamma" }, STATES.completed)));
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.deepStrictEqual([code, stderr], [0, ""]);
  assert.strictEqual(lines(dir).length, 1, "it got as far as the line");
});

const registeredIn = (rel) => {
  const { hookEntryText } = require("./lib/hook-entry");
  const settings = JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
  const found = (settings.hooks.PostToolUse || []).filter((g) => (g.hooks || []).some((h) => hookEntryText(h).endsWith("scripts/hooks/served-model.js")));
  assert.deepStrictEqual(found.map((g) => g.matcher), ["Agent"], rel);
};

const registryRow = () => JSON.parse(fs.readFileSync(path.join(ROOT, "framework/hooks.registry.json"), "utf8")).hooks.find((h) => h.id === "served-model");

test("registered after the Agent tool in the settings, the defaults and the registry", () => {
  const read = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
  for (const rel of [".claude/settings.json", "_mc/settings/defaults.json"]) registeredIn(rel);
  const row = registryRow();
  assert.ok(row, "a registry row");
  assert.deepStrictEqual([row.failMode, row.enabled, row.registrations], ["fail-open", true, [{ event: "PostToolUse", matcher: "Agent" }]]);
  assert.ok(row.testFixtures.length && row.testFixtures.every((f) => fs.existsSync(path.join(ROOT, f))));
  assert.strictEqual(read("framework/paths.registry.json").paths.servedModelsLog.path, ".claude/runtime/served-models.jsonl");
});

const isPublicCopy = () => {
  const marker = path.join(ROOT, "ci", "GENERATED");
  return fs.existsSync(marker) && fs.readFileSync(marker, "utf8").startsWith("mc/public-repo-generated/");
};
const PUBLIC_COPY = isPublicCopy() && "a generated public copy (ci/GENERATED): it does not carry scripts/public-repo";
test("registered in the public settings seed, and its files are on the public list", { skip: PUBLIC_COPY }, () => {
  registeredIn("scripts/public-repo/seeds/.claude/settings.json");
  const allow = new Set(fs.readFileSync(path.join(ROOT, "scripts", "public-repo", "allowlist.txt"), "utf8").split(/\r?\n/));
  for (const rel of ["scripts/hooks/served-model.js", "scripts/hooks/served-model.test.js", "scripts/hooks/lib/served-model.js", "scripts/models/served.js", "scripts/models/served.test.js", "scripts/checks/agent-model-pins.test.js", ...registryRow().testFixtures]) {
    assert.ok(allow.has(rel), `${rel} in scripts/public-repo/allowlist.txt`);
  }
});

function outsideFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-served-outside-"));
  const file = path.join(dir, "served-models.jsonl");
  fs.writeFileSync(file, "mine\n");
  return { dir, file };
}
function symlink(t, target, at, type) {
  try {
    fs.symlinkSync(target, at, type);
    return true;
  } catch (e) {
    if (e.code !== "EPERM") throw e;
    t.skip("symbolic links to files are not allowed here");
    return false;
  }
}
const silent = (dir, name) => {
  const r = run(dir, payload({ subagent_type: "gamma" }, STATES.completed));
  assert.deepStrictEqual([r.status, r.signal, r.stdout, r.stderr], [0, null, "", ""], name);
};

test("a linked runtime folder: nothing is written through it, and no line", (t) => {
  const dir = project();
  const out = outsideFile();
  symlink(t, out.dir, path.join(dir, ".claude", "runtime"), "junction");
  silent(dir);
  assert.strictEqual(fs.readFileSync(out.file, "utf8"), "mine\n");
});

test("a linked .claude folder: no folder and no file is made through it, and no line", (t) => {
  const dir = project();
  const elsewhere = project();
  fs.rmSync(path.join(dir, ".claude"), { recursive: true });
  symlink(t, path.join(elsewhere, ".claude"), path.join(dir, ".claude"), "junction");
  silent(dir);
  assert.ok(!fs.existsSync(path.join(elsewhere, ".claude", "runtime")));
});

test("a log that is a second link to another file: that file is not touched, and no line", () => {
  const dir = project();
  const out = outsideFile();
  fs.mkdirSync(path.join(dir, ".claude", "runtime"), { recursive: true });
  fs.linkSync(out.file, path.join(dir, LOG_REL));
  silent(dir);
  assert.strictEqual(fs.readFileSync(out.file, "utf8"), "mine\n");
});

test("a log that is a symbolic link, to a file or to nothing: not followed, and no line", (t) => {
  const out = outsideFile();
  const missing = path.join(out.dir, "not-there.jsonl");
  for (const target of [out.file, missing]) {
    const dir = project();
    fs.mkdirSync(path.join(dir, ".claude", "runtime"), { recursive: true });
    if (!symlink(t, target, path.join(dir, LOG_REL), "file")) return;
    silent(dir, target);
  }
  assert.strictEqual(fs.readFileSync(out.file, "utf8"), "mine\n");
  assert.ok(!fs.existsSync(missing));
});

test("a log that is a pipe: the hook does not wait on it, and no line", { skip: process.platform === "win32" && "no named pipes in a folder on Windows" }, () => {
  const dir = project();
  fs.mkdirSync(path.join(dir, ".claude", "runtime"), { recursive: true });
  assert.strictEqual(spawnSync("mkfifo", [path.join(dir, LOG_REL)]).status, 0);
  silent(dir);
});

test("a project with no runtime folder yet: it is made and the entry is written", () => {
  const dir = project();
  run(dir, payload({ subagent_type: "gamma" }, STATES.completed));
  run(dir, payload({ subagent_type: "gamma" }, STATES.completed));
  assert.strictEqual(lines(dir).length, 2);
});

test("the log is read only when it is at most 8 MB", () => {
  const { readLog } = require("./lib/served-model");
  const dir = project();
  const file = path.join(dir, "log.jsonl");
  const row = `${JSON.stringify({ type: "gamma", helper_id: "a4d2c8f1e0b3a297" })}\n`;
  fs.writeFileSync(file, row);
  assert.strictEqual(readLog(file).length, 1);
  fs.writeFileSync(file, row + "\n".repeat(8 * 1024 * 1024));
  assert.deepStrictEqual(readLog(file), [], "over 8 MB");
});

test("the log is read only when it is a regular file, not a link to one", (t) => {
  const { readLog } = require("./lib/served-model");
  const dir = project();
  const file = path.join(dir, "log.jsonl");
  fs.writeFileSync(file, `${JSON.stringify({ type: "gamma" })}\n`);
  assert.strictEqual(readLog(dir).length, 0, "a folder");
  const link = path.join(dir, "link.jsonl");
  if (!symlink(t, file, link, "file")) return;
  assert.deepStrictEqual(readLog(link), [], "a link");
});
