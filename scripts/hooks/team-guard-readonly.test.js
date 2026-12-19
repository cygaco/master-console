"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const HOOK = path.join(__dirname, "team-guard.js");
const AGENTS = path.join(ROOT, ".claude", "agents");

const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
const tempDir = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); TEMP.push(d); return d; };

const BASE_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^(MC_|WARPOS_)/i.test(k) && k !== "CLAUDE_PROJECT_DIR"),
);

function specFileOf(role) {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".md")) {
        const head = fs.readFileSync(p, "utf8").split(/\r?\n---/)[0];
        if (new RegExp(`^name:\\s*${role.replace(/[-_]/g, "[-_]")}\\s*$`, "m").test(head)) out.push(p);
      }
    }
  })(AGENTS);
  assert.strictEqual(out.length, 1, `exactly one role file names ${role} in this checkout`);
  return out[0];
}

function project({ files = {}, slug, extra = {} } = {}) {
  const proj = tempDir("tgro-proj-");
  fs.mkdirSync(path.join(proj, ".claude", "runtime"), { recursive: true });
  fs.writeFileSync(path.join(proj, ".claude", "runtime", "mode.json"), JSON.stringify({ mode: "sprint" }));
  fs.writeFileSync(path.join(proj, ".claude", "runtime", ".session-id"), "s-test");
  if (slug) fs.writeFileSync(path.join(proj, ".claude", "manifest.json"), JSON.stringify({ project: { slug } }));
  for (const [rel, body] of Object.entries({ ...files, ...extra })) {
    const p = path.join(proj, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return proj;
}

function realSpecs(roles) {
  const files = {};
  for (const r of roles) {
    const f = specFileOf(r);
    files[path.relative(ROOT, f)] = fs.readFileSync(f, "utf8");
  }
  return files;
}

function run(proj, agentType, { home, env = {}, name = "worker" } = {}) {
  const h = home || tempDir("tgro-home-");
  const event = { tool_name: "Agent", tool_input: { subagent_type: agentType, name, description: "d", prompt: "p" } };
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(event),
    env: { ...BASE_ENV, CLAUDE_PROJECT_DIR: proj, HOME: h, USERPROFILE: h, ...env },
    encoding: "utf8",
    timeout: 30000,
  });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

const blockOf = (r) => {
  for (const line of r.stdout.split(/\r?\n/)) {
    try { const j = JSON.parse(line); if (j && j.decision === "block") return j; } catch { }
  }
  return null;
};
function allowed(r, label) {
  assert.strictEqual(r.status, 0, `${label}: exit 0 expected, got ${r.status}; ${r.stderr}`);
  assert.strictEqual(blockOf(r), null, `${label}: no block expected; stdout ${r.stdout}`);
}
function blocked(r, label) {
  assert.ok(blockOf(r) || r.status === 2, `${label}: a block expected; status ${r.status}; stdout ${r.stdout}`);
}

const READ_ONLY = ["security_claude_hunter", "qa-reviewer", "frontend-reviewer", "backend-reviewer", "security-reviewer", "director-of-engineering"];
const WRITERS = ["frontend-builder", "backend-fixer", "security-fixer", "quality-lead", "frontend-lead", "design-quality", "visual-review", "test-runner"];

const fm = (lines, body = "Body.") => `---\n${lines.join("\n")}\n---\n\n${body}\n`;
const roleFile = (tools, more = []) => fm(["name: qa-reviewer", "description: Reads the change.", ...(tools === null ? [] : [tools]), ...more]);
const QA = ".claude/agents/product/quality/qa-reviewer.md";

test("sprint, no team evidence: the read-only reviewers and directors are allowed by role", () => {
  const proj = project({ files: realSpecs([...READ_ONLY, ...WRITERS]) });
  for (const role of READ_ONLY) allowed(run(proj, role), role);
});

test("sprint, no team evidence: builders, fixers, roles with a shell or the Agent tool, built-in and unknown types stay blocked", () => {
  const proj = project({ files: realSpecs([...READ_ONLY, ...WRITERS]) });
  for (const role of [...WRITERS, "general-purpose", "claude", "no-such-role"]) blocked(run(proj, role), role);
});

test("the block reason no longer tells the model how to switch the guard off", () => {
  const proj = project({ files: realSpecs(["frontend-builder"]) });
  const r = run(proj, "frontend-builder");
  blocked(r, "frontend-builder");
  const text = `${r.stdout}\n${r.stderr}`;
  assert.doesNotMatch(text, /team-gate-off/);
  assert.doesNotMatch(text, /DISABLE_TEAM_GATE/);
});

test("planted project files change no verdict (a team-state file, a mode file claiming a team)", () => {
  const planted = {
    ".claude/runtime/team-state.json": JSON.stringify({ team: "mc-sprint", active: true, members: [{ name: "epsilon", agentType: "epsilon" }, { name: "beta", agentType: "beta" }] }),
  };
  const proj = project({ files: realSpecs(["frontend-builder", "qa-reviewer"]), extra: planted });
  fs.writeFileSync(path.join(proj, ".claude", "runtime", "mode.json"), JSON.stringify({ mode: "sprint", team: "mc-sprint", teamActive: true, members: ["epsilon", "beta"] }));
  blocked(run(proj, "frontend-builder"), "builder with planted files");
  allowed(run(proj, "qa-reviewer"), "reviewer with planted files");
});

test("a team record of ANOTHER project changes no verdict", () => {
  const proj = project({ files: realSpecs(["frontend-builder"]), slug: "invented-app" });
  const home = tempDir("tgro-home-");
  const cfg = path.join(home, ".claude", "teams", "other-product-sprint");
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, "config.json"), JSON.stringify({ name: "other-product-sprint", members: [{ name: "epsilon", agentType: "epsilon", cwd: path.join(os.tmpdir(), "elsewhere") }] }));
  blocked(run(proj, "frontend-builder", { home }), "builder with a foreign team record");
});

test("a reviewer role file that gains Write, Bash, an MCP tool or the Agent tool is blocked again", () => {
  for (const tools of ["tools: Read, Grep, Glob, Write", "tools: Read, Grep, Glob, Bash", "tools: Read, Grep, Glob, mcp__playwright__browser_navigate", "tools: [Read, Grep, Glob, Agent]", "tools: Read, Grep, Glob, NotebookEdit"]) {
    const proj = project({ files: { [QA]: roleFile(tools) } });
    blocked(run(proj, "qa-reviewer"), tools);
  }
});

test("exactly Read, Grep and Glob is allowed in each written form", () => {
  for (const tools of ["tools: Read, Grep, Glob", "tools: [Glob, Read, Grep]", "tools:\n  - Read\n  - Grep\n  - Glob"]) {
    const proj = project({ files: { [QA]: roleFile(tools) } });
    allowed(run(proj, "qa-reviewer"), tools);
  }
});

test("no tools line, an unparseable one, or a tools line only in the body fails closed", () => {
  const cases = {
    "no tools line": roleFile(null),
    "unparseable": roleFile("tools: [Read, Grep"),
    "empty": roleFile("tools:"),
    "body only": "name: qa-reviewer\ntools: Read, Grep, Glob\n\nNo frontmatter fence.\n",
  };
  for (const [label, text] of Object.entries(cases)) {
    const proj = project({ files: { [QA]: text } });
    blocked(run(proj, "qa-reviewer"), label);
  }
});

test("frontmatter that widens a role past reading (MCP servers, hooks) fails closed", () => {
  const cases = {
    "mcpServers": roleFile("tools: Read, Grep, Glob", ["mcpServers:", "  - helper"]),
    "hooks": roleFile("tools: Read, Grep, Glob", ["hooks:", "  PreToolUse:", "    - command: echo hi"]),
  };
  for (const [label, text] of Object.entries(cases)) {
    const proj = project({ files: { [QA]: text } });
    blocked(run(proj, "qa-reviewer"), label);
  }
});

test("a second role file with the same name anywhere the host loads from decides too (dot folder, other folder, user folder)", () => {
  const writer = fm(["name: qa-reviewer", "description: Copy.", "tools: Read, Grep, Glob, Bash"]);
  for (const rel of [".claude/agents/.backup/old/qa-reviewer.md", ".claude/agents/zz-copy/review.md"]) {
    const proj = project({ files: { [QA]: roleFile("tools: Read, Grep, Glob"), [rel]: writer } });
    blocked(run(proj, "qa-reviewer"), rel);
  }
  const proj = project({ files: { [QA]: roleFile("tools: Read, Grep, Glob") } });
  const home = tempDir("tgro-home-");
  const userFile = path.join(home, ".claude", "agents", "qa-reviewer.md");
  fs.mkdirSync(path.dirname(userFile), { recursive: true });
  fs.writeFileSync(userFile, writer);
  blocked(run(proj, "qa-reviewer", { home }), "user-folder copy with Bash");
});

test("a role with no role file at all is blocked", () => {
  const proj = project({ files: {} });
  blocked(run(proj, "qa-reviewer"), "qa-reviewer without a file");
});

test("the person's switch still opens the gate (it stays named in the file's header)", (t) => {
  const proj = project({ files: realSpecs(["frontend-builder"]) });
  const envName = require("./lib/mc-env").envPair("DISABLE_TEAM_GATE", "1");
  allowed(run(proj, "frontend-builder", { env: envName }), "switch on");
  const src = fs.readFileSync(HOOK, "utf8");
  const header = src.slice(0, src.search(/^\s*(const|let|var)\s|require\(/m));
  if (!/\/\/|\/\*/.test(header) && !fs.existsSync(path.join(ROOT, "scripts", "public-repo"))) {
    t.diagnostic("the hook's header holds no comment (a copy with its comments stripped): not read");
    return;
  }
  assert.match(header, /DISABLE_TEAM_GATE/, "the switch is named in the header comment, before the first statement");
});

test("the guard decides by role only through the library: one exported function, no role list of its own", () => {
  const lib = require("./lib/read-only-role");
  assert.strictEqual(typeof lib.isReadOnlyRole, "function");
  const proj = project({ files: { [QA]: roleFile("tools: Read, Grep, Glob") } });
  const verdict = lib.isReadOnlyRole("qa-reviewer", { projectDir: proj, homeDir: tempDir("tgro-home-") });
  assert.strictEqual(verdict && verdict.readOnly, true);
  assert.strictEqual(lib.isReadOnlyRole("frontend-builder", { projectDir: proj, homeDir: tempDir("tgro-home-") }).readOnly, false);
  const src = fs.readFileSync(HOOK, "utf8");
  assert.match(src, /require\(["']\.\/lib\/read-only-role["']\)/);
  for (const lit of ["qa-reviewer", "security_claude_hunter", "frontend-reviewer", "backend-reviewer", "security-reviewer", "director-of-"]) {
    assert.ok(!src.includes(lit), `team-guard.js holds no role literal ${lit}`);
  }
  assert.doesNotMatch(src, /ADVISORY ONLY: it never blocks/, "the stale comment is made true to the code");
});

test("the guard never reads the experimental teams flag", () => {
  for (const f of [HOOK, path.join(__dirname, "lib", "read-only-role.js")]) {
    assert.doesNotMatch(fs.readFileSync(f, "utf8"), /EXPERIMENTAL_AGENT_TEAMS/, path.basename(f));
  }
});
