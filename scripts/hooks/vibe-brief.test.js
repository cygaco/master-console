#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const HOOK = path.join(__dirname, "vibe-brief.js");
const SESSION_START = path.join(__dirname, "session-start.js");
const PAGE = ".claude/commands/mode/vibe.md";
const MISSING = `Vibe's session brief is missing from ${PAGE}; /mc:update restores it.`;

const MAX_OUTPUT_BYTES = 4096;

const tempDirs = [];
let pass = 0;
let fail = 0;
function ok(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    fail++;
    console.log(`FAIL  ${name}\n      ${e.message}`);
  }
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const count = (s, part) => s.split(part).length - 1;

function block() {
  const lines = read(PAGE).split(/\r?\n/);
  const from = lines.indexOf("<!-- session-brief:start -->");
  const to = lines.indexOf("<!-- session-brief:end -->");
  assert.ok(from >= 0 && to > from + 1, "the vibe page has one marked session-brief block");
  return lines.slice(from + 1, to).join("\n");
}

function tempDir(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

function sealed({ saved = null, page = true } = {}) {
  const proj = tempDir("vbh-proj-");
  const home = tempDir("vbh-home-");
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true });
    fs.writeFileSync(path.join(proj, rel), text);
  };
  put(".claude/agents/_org/mode-lifecycle.json", read(".claude/agents/_org/mode-lifecycle.json"));
  put(".claude/runtime/.session-id", "s-vbh");
  if (saved !== null) put(".claude/runtime/mode.json", JSON.stringify({ mode: saved }));
  if (page) put(PAGE, read(PAGE));
  return { proj, home, put };
}

function run(hook, box, input = JSON.stringify({ source: "startup" })) {
  const r = spawnSync(process.execPath, [hook], {
    input,
    cwd: box.proj,
    env: { ...process.env, CLAUDE_PROJECT_DIR: box.proj, HOME: box.home, USERPROFILE: box.home },
    encoding: "utf8",
    windowsHide: true,
    timeout: 60000,
  });
  assert.strictEqual(r.status, 0, `${path.basename(hook)} exits 0: ${r.stderr}`);
  const out = r.stdout ? JSON.parse(r.stdout) : null;
  return { raw: r.stdout, out, context: (out && out.hookSpecificOutput.additionalContext) || "" };
}

for (const source of ["startup", "clear", "compact"]) {
  ok(`source ${source} => the block alone, byte for byte, once`, () => {
    const { out } = run(HOOK, sealed(), JSON.stringify({ source }));
    assert.deepStrictEqual(out, {
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: `${block()}\n\n` },
    });
  });
}

ok("source resume, another mode and unreadable input => no output at all", () => {
  assert.strictEqual(run(HOOK, sealed(), JSON.stringify({ source: "resume" })).raw, "");
  for (const saved of ["solo", "agile", "oneshot", "turbo"]) {
    assert.strictEqual(run(HOOK, sealed({ saved })).raw, "", saved);
  }
  assert.strictEqual(run(HOOK, sealed(), "not json").raw, "");
});

ok("no vibe page => the missing line alone, and the session-start hook does not say it", () => {
  const box = sealed({ page: false });
  assert.strictEqual(run(HOOK, box).context, `${MISSING}\n\n`);
  assert.ok(!run(SESSION_START, box).context.includes("session brief is missing"));
});

ok("with a long hand-over, session-start prints none of the block and the block is still printed whole", () => {
  const box = sealed();
  const long = (mark, kb) => `${mark}\n${`${mark} line of an earlier session\n`.repeat(Math.ceil((kb * 1024) / (mark.length + 30)))}`;
  box.put("DUMP.md", long("DUMP-TEXT", 90));
  box.put(".claude/runtime/handoff.md", long("HANDOFF-TEXT", 27));
  box.put(".claude/runtime/handoff-live-s-vbh.md", long("LIVE-TEXT", 27));
  const earlier = new Date(Date.now() - 3600000);
  fs.utimesSync(path.join(box.proj, ".claude/runtime/handoff.md"), earlier, earlier);

  const { context } = run(SESSION_START, box);
  assert.ok(context.includes("HANDOFF-TEXT") && context.includes("LIVE-TEXT"), "both hand-over files are loaded");
  assert.ok(Buffer.byteLength(context) > 50 * 1024, `${Buffer.byteLength(context)} bytes`);
  for (const line of block().split("\n").filter((l) => l.trim())) {
    assert.ok(!context.includes(line), `session-start prints a line of the brief: ${line.slice(0, 60)}`);
  }
  assert.strictEqual(count(run(HOOK, box).context, block()), 1);
});

ok(`the whole output for the shipped page is at most ${MAX_OUTPUT_BYTES} bytes`, () => {
  const size = Buffer.byteLength(run(HOOK, sealed()).raw);
  console.log(`      ${size} bytes`);
  assert.ok(size > 0 && size <= MAX_OUTPUT_BYTES, `${size} bytes`);
});

function settingsOrder(rel) {
  return JSON.parse(read(rel))
    .hooks.SessionStart.flatMap((group) => group.hooks)
    .map((h) => JSON.stringify(h.args || h.command).match(/scripts\/hooks\/([\w-]+\.js)/)?.[1]);
}

function followsSessionStart(order, label) {
  assert.strictEqual(order.filter((s) => s === "vibe-brief.js").length, 1, `${label}: registered once`);
  assert.strictEqual(order[order.indexOf("session-start.js") + 1], "vibe-brief.js", `${label}: ${order.join(", ")}`);
}

ok("the hooks registry has it right after session-start, fail-open and owned by the framework", () => {
  const { hooks } = JSON.parse(read("framework/hooks.registry.json"));
  const starting = hooks.filter((h) => h.enabled !== false && h.registrations.some((r) => r.event === "SessionStart"));
  followsSessionStart(starting.map((h) => path.basename(h.script)), "framework/hooks.registry.json");
  const entry = starting.find((h) => h.id === "vibe-brief");
  assert.deepStrictEqual([entry.owner, entry.failMode, entry.registrations], ["framework", "fail-open", [{ event: "SessionStart", matcher: "" }]]);
});

for (const rel of [".claude/settings.json", "_mc/settings/defaults.json", "scripts/public-repo/seeds/.claude/settings.json"]) {
  if (!fs.existsSync(path.join(ROOT, rel))) {
    console.log(`skip  ${rel} is not in this tree`);
    continue;
  }
  ok(`${rel} starts it right after session-start, in the same form`, () => {
    followsSessionStart(settingsOrder(rel), rel);
    const handlers = JSON.parse(read(rel)).hooks.SessionStart.flatMap((group) => group.hooks);
    const form = (name) => JSON.stringify(handlers.find((h) => JSON.stringify(h).includes(`/${name}"`))).replace(name, "<hook>");
    assert.strictEqual(form("vibe-brief.js"), form("session-start.js"));
  });
}

ok("the hook manifest lists it", () => {
  const entry = JSON.parse(read("scripts/hooks/hook-manifest.json")).hooks["vibe-brief.js"];
  assert.ok(entry, "vibe-brief.js is listed");
  assert.deepStrictEqual(entry.events, [{ hookEvent: "SessionStart", matcher: "" }]);
});

for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
console.log(`\nvibe-brief: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
