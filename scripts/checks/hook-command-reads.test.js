"use strict";
const test = require("node:test");
const os = require("os");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const SCAN_ROOT = path.join(ROOT, "scripts");
const OWNER = "scripts/hooks/lib/hook-entry.js";

const NON_HANDLER_RECEIVERS = new Set(["tool_input", "toolInput", "ti", "input", "inp", "sc"]);

const ALLOWED_FILES = {
  "scripts/agent-dashboard.js": [2, "provider config objects: the CLI command a provider runs"],
  "scripts/check/node-procs.js": [1, "process list rows: the command line of a running process"],
  "scripts/checks/mc-enforcer-shippability.js": [2, "enforcer initializer: the script an enforcer runs"],
  "scripts/dispatch.js": [1, "a dispatch preview: the command about to run"],
  "scripts/learn-events-analyze.js": [1, "an event log row: the Bash command the event recorded"],
  "scripts/regen-maps.js": [1, "package.json script rows in the tools map"],
  "scripts/sprint/checkpoint.js": [1, "checkpoint arguments: the sprint command name"],
  "scripts/bootstrap/lib/existing-project.js": [1, "a detected app command: the project's own script line shown to the person"],
  "scripts/sprint/epsilon-runtime.js": [1, "a test-log entry: the command a stage ran"],
  "scripts/turbo/apply.js": [1, "a turbo step: the command the operator runs"],
  "scripts/hooks/lib/shell-command.js": [2, "the one shell-command reader: the PowerShell parameter named command, and the command field of its own result - the tool text, not a settings handler"],
  "scripts/turbo/walkaway.js": [30, "a walk-away list item: the exact command the person named, compared as text"],
  "scripts/watch/lib/records.js": [1, "a recorded Bash tool call"],
  "scripts/mc/scaffold-core.js": [2, "base-write merge: an entry counts as present only when it has a command (a presence check), then it is identified through hookEntryIdentity"],
  "scripts/mc/settings/compile.js": [4, "handlerIdent reads command (with prompt and url) to tell handlers apart; describe and the override report line print a label built from the handler; the exec-form text edit writes the converted command"],
  "scripts/turbo/install-hook.js": [2, "finds its own gate entry: a presence check, then the exact comparison with the old command text"],
};

const PATTERNS = [
  { name: "dot", re: /([A-Za-z_$][\w$]*)\s*\??\.\s*command\b(?!\s*\()/g, receiver: (m) => m[1] },
  { name: "bracket", re: /([A-Za-z_$][\w$]*)\s*\??\.?\s*\[\s*["']command["']\s*\]/g, receiver: (m) => m[1] },
  { name: "destructure", re: /\{[^{}\n]*\bcommand\b[^{}\n]*\}\s*(?:=[^=>]|\)\s*=>|=>|of\b)/g, receiver: () => null },
];

function listFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "runtime" || e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) listFiles(full, out);
    else if (e.name.endsWith(".js") && !e.name.endsWith(".test.js") && !e.name.startsWith("test-")) out.push(full);
  }
  return out;
}

function reads(source) {
  const found = [];
  source.split(/\r?\n/).forEach((text, i) => {
    if (/^\s*(\/\/|\/?\*)/.test(text)) return;
    for (const p of PATTERNS) {
      p.re.lastIndex = 0;
      let m;
      while ((m = p.re.exec(text))) {
        const recv = p.receiver(m);
        if (recv && NON_HANDLER_RECEIVERS.has(recv)) continue;
        found.push({ line: i + 1, text: text.trim() });
      }
    }
  });
  return found;
}

function scan(scanRoot = SCAN_ROOT, root = ROOT) {
  const out = new Map();
  for (const file of listFiles(scanRoot)) {
    const rel = path.relative(root, file).replace(/\\/g, "/");
    if (rel === OWNER) continue;
    const r = reads(fs.readFileSync(file, "utf8"));
    if (r.length) out.set(rel, r);
  }
  return out;
}

test("no code reads a hook handler's command outside hook-entry.js, apart from the listed files", () => {
  const problems = [];
  for (const [rel, found] of scan()) {
    const allowed = ALLOWED_FILES[rel];
    if (!allowed) {
      for (const f of found) problems.push(`${rel}:${f.line}: reads .command (${f.text})`);
    } else if (found.length !== allowed[0]) {
      problems.push(`${rel}: ${found.length} reads of command, allowed ${allowed[0]} (${allowed[1]}); at ` + found.map((f) => f.line).join(", "));
    }
  }
  assert.deepStrictEqual(problems, [], "read a handler through hookEntryText / hookEntryIdentity from scripts/hooks/lib/hook-entry.js instead");
});

test("every allowed file still reads command (a stale allowance is removed)", () => {
  const seen = scan();
  const stale = Object.keys(ALLOWED_FILES).filter((rel) => fs.existsSync(path.join(ROOT, rel)) && !seen.has(rel));
  assert.deepStrictEqual(stale, []);
});

test("the scanner catches each form of read and skips the tool input", () => {
  assert.strictEqual(reads("const a = h.command;").length, 1);
  assert.strictEqual(reads("const a = h?.command || '';").length, 1);
  assert.strictEqual(reads("const a = h['command'];").length, 1);
  assert.strictEqual(reads('const a = h["command"];').length, 1);
  assert.strictEqual(reads("const { type, command } = h;").length, 1);
  assert.strictEqual(reads("hooks.map(({ command }) => command);").length, 1);
  assert.strictEqual(reads("const a = payload.tool_input.command;").length, 0);
  assert.strictEqual(reads("const a = toolInput.command;").length, 0);
  assert.strictEqual(reads("// h.command is not code").length, 0);
  assert.strictEqual(reads("run(h.command());").length, 0);
});

test("a handler read added to a new file under scripts/ fails with its file and line", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hook-reads-"));
  try {
    fs.mkdirSync(path.join(tmp, "scripts"));
    fs.writeFileSync(path.join(tmp, "scripts", "zz-scratch-hook-read.js"), ["const h = {};", "const s = h.command;", ""].join("\n"));
    const hit = scan(path.join(tmp, "scripts"), tmp).get("scripts/zz-scratch-hook-read.js");
    assert.ok(hit, "the scratch read was not seen");
    assert.strictEqual(hit[0].line, 2);
    assert.strictEqual(ALLOWED_FILES["scripts/zz-scratch-hook-read.js"], undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
