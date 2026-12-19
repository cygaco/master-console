"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const GUARD = path.join(__dirname, "plain-guard.js");

const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
const tempDir = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); TEMP.push(d); return d; };

const BASE_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/PLAIN_(OFF|HOME)$/i.test(k) && k !== "CLAUDE_PROJECT_DIR"));
const HEADLESS = { CLAUDE_CODE_ENTRYPOINT: "sdk-cli", CLAUDE_CODE_SESSION_ATTENDED: "0", CI: "", GITHUB_ACTIONS: "" };
const fm = (lines) => `---\n${lines.join("\n")}\n---\n\nBody text.\n`;

function project() {
  const dir = tempDir("plain-headless-");
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, ".claude", "paths.json"), path.join(dir, ".claude", "paths.json"));
  const files = {
    "commands/session/turbo.md": fm(["description: The walk-away mode.", "ask-first: true"]),
    "commands/sprint/deploy.md": fm(["description: Deploy the release.", "ask-first: true"]),
  };
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(dir, ".claude", rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return dir;
}

function run(dir, skill) {
  const home = tempDir("plain-headless-home-");
  const r = spawnSync(process.execPath, [GUARD], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Skill", tool_input: { skill } }),
    env: { ...BASE_ENV, ...HEADLESS, CLAUDE_PROJECT_DIR: dir, USERPROFILE: home, HOME: home },
    encoding: "utf8",
    timeout: 30000,
  });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

test("headless: the refusal of the walk-away mode says it cannot be switched on in a session with nobody at the keyboard", () => {
  const r = run(project(), "session:turbo");
  assert.strictEqual(r.status, 2, `refused with exit 2; stderr: ${r.stderr}`);
  assert.match(r.stderr, /walk-away mode cannot be switched on/i);
  assert.match(r.stderr, /nobody at the keyboard/i);
  assert.match(r.stderr, /Do not retry it/);
});

test("headless: another ask-first skill keeps its own reason (only the walk-away refusal gains the sentence)", () => {
  const r = run(project(), "sprint:deploy");
  assert.strictEqual(r.status, 2, `refused with exit 2; stderr: ${r.stderr}`);
  assert.doesNotMatch(r.stderr, /walk-away/i);
});

test("/mode:sprint step 6 says the walk-away mode cannot be switched on in a session with nobody at the keyboard", () => {
  const text = fs.readFileSync(path.join(ROOT, ".claude", "commands", "mode", "sprint.md"), "utf8");
  const start = text.indexOf("### Step 6");
  assert.ok(start >= 0, "step 6 exists");
  const rest = text.slice(text.indexOf("\n", start) + 1);
  const end = rest.search(/^#{2,3} /m);
  const step6 = end >= 0 ? rest.slice(0, end) : rest;
  assert.match(step6, /nobody at the keyboard/i);
  assert.match(step6, /cannot be switched on/i);
});
