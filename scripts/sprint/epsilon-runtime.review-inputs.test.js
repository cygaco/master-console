"use strict";
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync, spawnSync } = require("node:child_process");
const ROOT = path.resolve(__dirname, "..", "..");
require("../lib/hermetic-events-home").pin({ realRoot: ROOT, prefix: "ert-inputs-events-" });
const { test, after } = require("node:test");
const assert = require("node:assert");
const rt = require("./epsilon-runtime");
const rp = require("../dispatch/review-packets");
const SECURITY_ROLE = require("../dispatch/provenance-verifier").PANEL_ROLE;

const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(ROOT, ...p), "utf8").replace(/^﻿/, ""));
const HOOK_POINTS = readJson(".claude", "agents", "_org", "sprint-hook-points.json");
const ROLE_FILE = readJson(".claude", "agents", "_org", "role-registry.json");
const ROLES = ROLE_FILE.roles || ROLE_FILE;
const REVIEWERS = [...new Set(HOOK_POINTS.rows.filter((r) => r.step === "gauntlet").map((r) => r.role))]
  .filter((role) => ROLES[role] && ROLES[role].kind === "reviewer");
const IN_PROCESS = [rt.ROUTE.CLAUDE_AGENT, rt.ROUTE.AGENT_TOOL];
const IN_PROCESS_REVIEWERS = REVIEWERS.filter((role) => role !== SECURITY_ROLE && IN_PROCESS.includes(rt.resolveRoute(role, ROLES, false).route));

const SPRINT = `SP-REVIEW-INPUTS-T${process.pid}`;
const BASE = "b".repeat(40);
const HEAD = "c".repeat(40);
const DIFF = 'diff --git a/scripts/x.js b/scripts/x.js\n--- a/scripts/x.js\n+++ b/scripts/x.js\n@@ -1 +1 @@\n-const a = 1;\n+const a = "two";\n';
const DIFF_NOTE = "(made by scripts/dispatch/review-diff.js: changed source and text files of known kinds; every other changed file is named at its top, not shown)";
const NAMES = "M\0scripts/x.js\0";
const topOf = (diff) => `Review diff made by scripts/dispatch/review-diff.js: ${BASE}...${HEAD}, 1 changed file(s) shown, 0 left out, 0 key-shaped string(s) masked.\nsha256 of the text after this line: ${require("node:crypto").createHash("sha256").update(`\n${diff}`).digest("hex")}\n\n`;
const DIFF_TOP = topOf(DIFF);
const bigDiff = (n) => `diff --git a/scripts/x.js b/scripts/x.js\n@@ -0,0 +1 @@\n+${"x ".repeat(n / 2)}\n`;
const COMP = { unit_types: ["backend"], max_risk: "low", domains: [] };
const PROMPTS = path.join(ROOT, ".claude", "runtime", "epsilon-prompts");
const INPUTS = path.join(ROOT, ".claude", "runtime", "epsilon-review-inputs");
const BLOCK_START = "--- REVIEW INPUTS (written by the conductor; you have no shell) ---";
const SHELL_BLOCK_START = "--- REVIEW INPUTS (written by the conductor) ---";
const blockStartFor = (role) => (ROLES[role].keeps_shell ? SHELL_BLOCK_START : BLOCK_START);

after(() => {
  for (const dir of [PROMPTS, INPUTS]) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { }
    for (const n of names) if (n.startsWith(SPRINT)) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
  }
});

const noRequirements = () => ({ reqDir: path.join(ROOT, "no-such-requirements"), chunks: [] });
const rows = (...roles) => ({ rows: roles.map((role, i) => ({ role, step: "gauntlet", condition: "always", mode: "block", order: 10 + i })) });

function decision(roles, over = {}) {
  return {
    package: "touchpoint",
    base: BASE,
    head: HEAD,
    trailer: { change: "bugfix", blast: "minor" },
    security: { hit: false, by: [] },
    stages: [
      { stage: 1, name: "sanity", kind: "tests", files: ["scripts/x.test.js"], stop_on_fail: true },
      { stage: 2, name: "smoke", kind: "tests", files: [], stop_on_fail: true },
      { stage: 4, name: "review", kind: "agents", stop_on_fail: true, roster: roles.map((role) => ({ role, files: ["scripts/x.js"] })) },
    ],
    ...over,
  };
}

function harness(roles, { diff = DIFF, names = NAMES, fail = {}, extra = {} } = {}) {
  const calls = [];
  const spawns = [];
  const run = (bin, args, o) => {
    calls.push({ bin, args, o });
    if (bin !== "git") return { status: 0, stdout: "12 tests passed\n", stderr: "" };
    if (fail[args[0]]) return fail[args[0]];
    if (args[0] === "diff") return { status: 0, stdout: args.includes("--name-status") ? names : diff };
    if (args[0] === "rev-parse") return { status: 0, stdout: "work/topic\n" };
    if (args[0] === "worktree") return { status: 0, stdout: "/checkout cccccccc [work/topic]\n" };
    if (args[0] === "ls-files") return { status: 0, stdout: "scripts/x.js\nscripts/x.test.js\n" };
    return { status: 1, stdout: "", stderr: "unexpected" };
  };
  const opts = {
    registry: rows(...roles),
    roles: ROLES,
    dispatch: true,
    loadRequirements: noRequirements,
    logFn: () => {},
    run,
    spawn: (a, sid, o) => {
      spawns.push({ role: a.role, route: a.route, promptFile: o.promptFile, prompt: fs.readFileSync(o.promptFile, "utf8") });
      return { spawned: true, ok: true, recorded: true, route: a.route, review_verdict: "pass" };
    },
    verifyGauntlet: (args) => ({ ok: true, roles: args.roles.map((role) => ({ role, satisfied: true, status: "ran" })), labels: [] }),
    ...extra,
  };
  return { opts, calls, spawns };
}

const line = (prompt, label) => {
  const m = new RegExp(`^${label}: (.*)$`, "m").exec(prompt);
  return m ? m[1] : null;
};
const pathOf = (value) => value.split("  (")[0];

test("every in-process reviewer of the gauntlet step is handed the diff and test result files", () => {
  assert.ok(IN_PROCESS_REVIEWERS.length > 0, "the registries name at least one in-process reviewer");
  for (const role of IN_PROCESS_REVIEWERS) {
    const h = harness([role]);
    const out = rt.conductGauntletStep(COMP, SPRINT, decision([role]), h.opts);
    assert.strictEqual(h.spawns.length, 1, `${role}: ${JSON.stringify(out.dispatched)}`);
    const { prompt } = h.spawns[0];
    assert.ok(prompt.includes(blockStartFor(role)), `${role}: the header its registry row calls for`);
    assert.strictEqual(prompt.includes("you have no shell"), !ROLES[role].keeps_shell, `${role}: told it has no shell only when it has none`);
    assert.ok(prompt.indexOf("--- REVIEW SCOPE") < prompt.indexOf(blockStartFor(role)), `${role}: the block follows the review scope`);
    assert.ok(prompt.trimEnd().endsWith("--- END REVIEW INPUTS ---"), `${role}: paths only, no inline contents`);
    assert.strictEqual(line(prompt, "root"), ROOT);
    assert.strictEqual(line(prompt, "branch"), "work/topic");
    assert.strictEqual(line(prompt, "head"), HEAD);
    assert.strictEqual(line(prompt, "base"), BASE);
    assert.ok(line(prompt, "diff file").endsWith(`  ${DIFF_NOTE}`));
    const dir = path.join(INPUTS, `${SPRINT}-${out.gauntlet_run_id}`);
    const diffFile = pathOf(line(prompt, "diff file"));
    const testFile = pathOf(line(prompt, "test result file"));
    const factsFile = pathOf(line(prompt, "repo facts file"));
    assert.strictEqual(diffFile, path.join(dir, "diff.txt"));
    assert.strictEqual(testFile, path.join(dir, "tests.txt"));
    assert.strictEqual(factsFile, path.join(dir, "facts.txt"));
    assert.strictEqual(fs.readFileSync(diffFile, "utf8"), DIFF_TOP + DIFF, "the top line, then exactly what git printed");
    const diffCalls = h.calls.filter((c) => c.bin === "git" && c.args[0] === "diff");
    assert.strictEqual(diffCalls.length, 3, "the names, then every file whole to judge it, then the diff");
    assert.deepStrictEqual(diffCalls.map((c) => c.o.encoding), ["utf8", "latin1", "latin1"], "contents are read as bytes");
    for (const c of diffCalls) {
      assert.ok(c.args.includes(`${BASE}...${HEAD}`));
      assert.strictEqual(c.o.cwd, ROOT);
      assert.ok(c.o.timeout > 0);
    }
    const tests = fs.readFileSync(testFile, "utf8");
    assert.match(tests, /command: node scripts\/checks\/run-tests\.js --files scripts\/x\.test\.js --base [0-9a-f]{40}\nexit code: 0\n/);
    assert.match(tests, /12 tests passed/);
    assert.match(tests, /stage 2 \(smoke\) =====\nskipped: no files/);
    const facts = fs.readFileSync(factsFile, "utf8");
    assert.match(facts, /===== git worktree list =====\nexit code: 0\n/);
    assert.match(facts, /===== git ls-files =====\nexit code: 0\nscripts\/x\.js/);
    assert.strictEqual(/npm audit/.test(facts), fs.existsSync(path.join(ROOT, "package-lock.json")));
    assert.deepStrictEqual(out.stage_results[0], { stage: 1, name: "sanity", ok: true, exit_code: 0 }, "the step's own stage result is unchanged");
  }
});

test("the files are written once, before the first reviewer, and mechanical commands are recorded", () => {
  const role = IN_PROCESS_REVIEWERS[0];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ert-inputs-"));
  const dec = decision([role], {
    stages: [
      { stage: 3, name: "security-shallow", kind: "mechanical", cmds: ["scripts/checks/x.js"], stop_on_fail: true },
      { stage: 4, name: "review", kind: "agents", stop_on_fail: true, roster: [{ role, files: ["scripts/x.js"] }] },
      { stage: 5, name: "second review", kind: "agents", stop_on_fail: true, roster: [] },
    ],
  });
  const h = harness([role], { extra: { reviewInputsDir: dir } });
  let atSpawn = null;
  const spawn = h.opts.spawn;
  h.opts.spawn = (...a) => { atSpawn = fs.readdirSync(path.join(dir, fs.readdirSync(dir)[0])).sort(); return spawn(...a); };
  rt.conductGauntletStep(COMP, SPRINT, dec, h.opts);
  assert.deepStrictEqual(atSpawn, ["diff.txt", "facts.txt", "tests.txt"]);
  assert.strictEqual(fs.readdirSync(dir).length, 1, "one folder per run");
  const tests = fs.readFileSync(pathOf(line(h.spawns[0].prompt, "test result file")), "utf8");
  assert.match(tests, /stage 3 \(security-shallow\) =====\ncommand: node scripts\/checks\/x\.js\nexit code: 0\n/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a decision without base and head says so, and a failed or timed-out command is written as such", () => {
  const role = IN_PROCESS_REVIEWERS[0];
  const timedOut = { status: null, error: Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }) };
  const h = harness([role], { fail: { "ls-files": timedOut, worktree: { status: 128, stdout: "", stderr: "fatal: no repository\n" } } });
  rt.conductGauntletStep(COMP, SPRINT, decision([role], { base: null, head: null }), h.opts);
  const { prompt } = h.spawns[0];
  assert.strictEqual(line(prompt, "diff file"), "none (the gauntlet decision names no base and head)");
  assert.strictEqual(line(prompt, "base"), "none");
  assert.ok(!h.calls.some((c) => c.bin === "git" && c.args[0] === "diff"));
  const facts = fs.readFileSync(pathOf(line(prompt, "repo facts file")), "utf8");
  assert.match(facts, /===== git ls-files =====\nFAILED: timed out after 60s\n/);
  assert.match(facts, /===== git worktree list =====\nexit code: 128\n[\s\S]*fatal: no repository/);

  const broken = harness([role], { fail: { diff: { status: 128, stdout: "", stderr: "fatal: bad revision\n" } } });
  rt.conductGauntletStep(COMP, SPRINT, decision([role]), broken.opts);
  const diff = fs.readFileSync(pathOf(line(broken.spawns[0].prompt, "diff file")), "utf8");
  assert.match(diff, /FAILED: exit code 128\. There is no diff to review\./);
  assert.match(diff, /fatal: bad revision/);
});

test("a changed env file or key is named to every reviewer and its contents are never asked for", () => {
  const role = IN_PROCESS_REVIEWERS[0];
  const names = "M\0scripts/x.js\0A\0config/prod.env\0M\0.env\0A\0certs/server.key\0A\0data.bin\0";
  const dec = decision([role]);
  dec.stages[2].roster[0].files = ["scripts/x.js", ".env", "config/prod.env"];
  const h = harness([role], { names });
  rt.conductGauntletStep(COMP, SPRINT, dec, h.opts);
  const { prompt } = h.spawns[0];
  const diff = fs.readFileSync(pathOf(line(prompt, "diff file")), "utf8");
  assert.match(diff, /1 changed file\(s\) shown, 4 left out, 0 key-shaped string\(s\) masked\.\n[\s\S]*\n {2}A config\/prod\.env {2}\(.*\)\n {2}M \.env {2}\(.*\)\n {2}A certs\/server\.key {2}\(.*\)\n {2}A data\.bin {2}\(not a known kind of source or text\)\n\ndiff --git a\/scripts\/x\.js /);
  const content = h.calls.filter((c) => c.bin === "git" && c.args[0] === "diff" && !c.args.includes("--name-status"));
  assert.deepStrictEqual(content.map((c) => c.args.slice(c.args.indexOf("--") + 1)), Array(2).fill([":(top,literal)scripts/x.js"]));
  const [toRead, byName] = prompt.slice(prompt.indexOf("--- REVIEW SCOPE")).split("In scope by name only");
  assert.ok(toRead.includes('"scripts/x.js"') && !toRead.includes(".env"));
  assert.match(byName, /^: not a source or text file of a known kind, named like a secrets file, or it looks like a Kubernetes Secret\. Do not open them; say in your result that they were not reviewed:\n```\n"\.env"\n"config\/prod\.env"\n```\n/);
});

test("a change of which a review may show nothing is refused, not passed", () => {
  const role = IN_PROCESS_REVIEWERS[0];
  const dec = decision([role]);
  dec.stages[2].roster[0].files = ["nginx.conf", ".env"];
  const h = harness([role], { names: "M\0nginx.conf\0M\0.env\0" });
  const out = rt.conductGauntletStep(COMP, SPRINT, dec, h.opts);
  assert.strictEqual(h.spawns.length, 0);
  assert.strictEqual(out.dispatched[0].reason, "empty_review_scope_refused");
});

test("a name that turns into a secrets file's name when it is cleaned is not offered for reading", () => {
  const block = rt.reviewScopeBlock({ package: "touchpoint", files: ['credentials".json', '.en"v.js', "scripts/x.js"] });
  const [toRead, byName] = block.split("In scope by name only");
  assert.ok(toRead.includes("scripts/x.js") && !/credentials|env/.test(toRead));
  assert.ok(byName.includes("credentials.json") && byName.includes(".env.js"));
});

const SHELL_LESS = IN_PROCESS_REVIEWERS.filter((role) => !ROLES[role].keeps_shell);

const labRole = SHELL_LESS[0];
const LAB_ROLES = { ...ROLES, [labRole]: { provider: "openai", model: "m", kind: "reviewer" } };

const GEMINI_ROLES = { ...ROLES, [labRole]: { provider: "antigravity", model: "m", kind: "reviewer" } };

test("a reviewer routed to a command-line lab gets the diff and test results inline, and the repo facts' size only", () => {
  const h = harness([labRole], { extra: { roles: LAB_ROLES } });
  rt.conductGauntletStep(COMP, SPRINT, decision([labRole]), h.opts);
  assert.strictEqual(h.spawns[0].route, rt.ROUTE.DISPATCH_AGENT);
  const { prompt } = h.spawns[0];
  assert.ok(prompt.includes(BLOCK_START));
  const at = ["--- END REVIEW INPUTS ---", "\n--- DIFF ---\n", "\n--- TEST RESULTS ---\n"].map((s) => prompt.indexOf(s));
  assert.ok(at.every((v, i) => v >= 0 && (i === 0 || v > at[i - 1])), JSON.stringify(at));
  for (const [label, heading] of [["diff file", "--- DIFF ---"], ["test result file", "--- TEST RESULTS ---"]]) {
    assert.ok(prompt.includes(`${heading}\n${fs.readFileSync(pathOf(line(prompt, label)), "utf8")}`), `${label} is inline, whole`);
  }
  const facts = fs.readFileSync(path.join(path.dirname(pathOf(line(prompt, "diff file"))), "facts.txt"), "utf8");
  assert.strictEqual(line(prompt, "repo facts file"), `not inlined for this route (${facts.length} characters)`);
  assert.ok(!prompt.includes("--- REPO FACTS ---"));
  assert.ok(!prompt.includes(facts), "none of the repo facts is sent");
});

test("repo facts larger than the limit do not stop a command-line lab: they are not sent", () => {
  const big = { "ls-files": { status: 0, stdout: `${"f".repeat(rp.PACKET_COST_MAX * 2)}\n` } };
  for (const roles of [LAB_ROLES, GEMINI_ROLES]) {
    const h = harness([labRole], { fail: big, extra: { roles } });
    const out = rt.conductGauntletStep(COMP, SPRINT, decision([labRole]), h.opts);
    assert.strictEqual(h.spawns.length, 1, JSON.stringify(out.dispatched));
    assert.match(line(h.spawns[0].prompt, "repo facts file"), /^not inlined for this route \(\d+ characters\)$/);
    assert.ok(h.spawns[0].prompt.length < rp.PACKET_COST_MAX);
  }
});

test("the GPT route is not refused for size", () => {
  const diff = bigDiff(rp.PACKET_COST_MAX * 2);
  const h = harness([labRole], { diff, extra: { roles: LAB_ROLES } });
  const out = rt.conductGauntletStep(COMP, SPRINT, decision([labRole]), h.opts);
  assert.strictEqual(h.spawns.length, 1, JSON.stringify(out.dispatched));
  assert.strictEqual(h.spawns[0].route, rt.ROUTE.DISPATCH_AGENT);
  assert.ok(h.spawns[0].prompt.includes(`--- DIFF ---\n${topOf(diff)}${diff}`), "whole");
});

test("an inline prompt over the Gemini route's limit is refused and nothing is dispatched for it", () => {
  const other = IN_PROCESS_REVIEWERS.find((r) => r !== labRole);
  assert.ok(other, "a second in-process reviewer");
  const stale = path.join(PROMPTS, `${SPRINT}-gauntlet-${labRole}.txt`);
  fs.rmSync(stale, { force: true });
  const h = harness([labRole, other], { diff: bigDiff(rp.PACKET_COST_MAX), extra: { roles: GEMINI_ROLES } });
  const out = rt.conductGauntletStep(COMP, SPRINT, decision([labRole, other]), h.opts);
  assert.deepStrictEqual(h.spawns.map((s) => s.role), [other], "only the in-process reviewer is dispatched");
  const refused = out.dispatched.find((d) => d.role === labRole);
  assert.strictEqual(refused.spawned, false);
  assert.strictEqual(refused.ok, false);
  assert.ok(refused.reason.startsWith(`${rt.REVIEW_INPUTS_TOO_LARGE}:`), refused.reason);
  assert.match(refused.reason, new RegExp(`costs \\d+ characters.*limit of ${rp.PACKET_COST_MAX}$`));
  assert.ok(!fs.existsSync(stale), "no prompt is staged for it");
});

test("a role whose registry row keeps its shell is not told it has none", () => {
  const [keeper, other] = SHELL_LESS;
  const roles = { ...ROLES, [keeper]: { ...ROLES[keeper], keeps_shell: true }, [other]: { ...ROLES[other] } };
  delete roles[other].keeps_shell;
  const h = harness([keeper, other], { extra: { roles } });
  rt.conductGauntletStep(COMP, SPRINT, decision([keeper, other]), h.opts);
  const kept = h.spawns.find((s) => s.role === keeper).prompt;
  assert.ok(kept.includes("\n--- REVIEW INPUTS (written by the conductor) ---\n"), kept);
  assert.ok(!kept.includes("you have no shell"));
  assert.ok(kept.trimEnd().endsWith("--- END REVIEW INPUTS ---"));
  assert.ok(h.spawns.find((s) => s.role === other).prompt.includes(BLOCK_START), "every other reviewer's header is unchanged");
});

const securityPrompt = (scopeFiles) =>
  `Sprint ${SPRINT} — lifecycle step "gauntlet". You are dispatched as role "${SECURITY_ROLE}" (route ${rt.ROUTE.DISPATCH_AGENT}). ` +
  "Carry out your gauntlet-step responsibility per your role spec and return your result envelope." +
  "\n\n[no requirement artifacts at no-such-requirements/ — dispatching with the step directive ONLY. A real build needs prd.md / granular-stories.md / acceptance-criteria.md authored by the design phase first.]\n" +
  rt.reviewScopeBlock({ package: "touchpoint", files: scopeFiles });

test("the security review's prompt has no review inputs block and its bytes are unchanged", () => {
  const other = SHELL_LESS[0];
  const extra = { passesForRole: () => [{ key: "primary", provider: "openai" }], claudeOnlyOptIn: () => false, readTreeState: () => ({ code_sha: HEAD, clean: true }) };
  const h = harness([other, SECURITY_ROLE], { extra });
  rt.conductGauntletStep(COMP, SPRINT, decision([other, SECURITY_ROLE]), h.opts);
  const sec = h.spawns.find((s) => s.role === SECURITY_ROLE);
  assert.strictEqual(sec.route, rt.ROUTE.DISPATCH_AGENT);
  assert.strictEqual(sec.prompt, securityPrompt(["scripts/x.js"]));
  assert.ok(h.spawns.find((s) => s.role === other).prompt.includes(BLOCK_START));

  const alone = harness([SECURITY_ROLE], { extra });
  rt.conductGauntletStep(COMP, SPRINT, decision([SECURITY_ROLE]), alone.opts);
  assert.strictEqual(alone.spawns[0].prompt, securityPrompt(["scripts/x.js"]));
  assert.ok(!alone.calls.some((c) => c.bin === "git"), "a step with only the security review writes no input files");
});

test("a prompt written without review inputs is byte-identical", () => {
  const plan = { step: "gauntlet", role: SECURITY_ROLE, route: rt.ROUTE.DISPATCH_AGENT };
  const opts = { reviewScope: { package: "touchpoint", files: ["scripts/x.js"] }, loadRequirements: noRequirements };
  const file = rt.writeStepPrompt(plan, SPRINT, opts);
  assert.strictEqual(fs.readFileSync(file, "utf8"), securityPrompt(["scripts/x.js"]));
  assert.deepStrictEqual(Object.keys(rt.stepPromptParts(plan, SPRINT, opts)), ["header", "body", "scope"]);
});

const MADE_UP = "madeup-value-1";
const named = (separator, value) => ["password", separator, '"', value, '"'].join("");

test("a key that a test printed is masked in the results, for a reviewer here and for one at a command-line lab", () => {
  const printed = { status: 0, stdout: `login with ${named("=", MADE_UP)}\n12 tests passed\n`, stderr: "" };
  for (const [role, roles] of [[IN_PROCESS_REVIEWERS[0], ROLES], [labRole, LAB_ROLES]]) {
    const h = harness([role], { extra: { roles } });
    const run = h.opts.run;
    h.opts.run = (bin, args, o) => (bin === "git" ? run(bin, args, o) : printed);
    rt.conductGauntletStep(COMP, SPRINT, decision([role]), h.opts);
    const { prompt } = h.spawns[0];
    const written = fs.readFileSync(pathOf(line(prompt, "test result file")), "utf8");
    assert.match(written, /login with password="\[masked: a value with a telling name\]"\n12 tests passed/);
    assert.ok(!written.includes(MADE_UP) && !prompt.includes(MADE_UP), role);
  }
});

test("a key is masked in the form the test runner prints, and where the output is cut", () => {
  const role = IN_PROCESS_REVIEWERS[0];
  const value = MADE_UP + '"\n';
  for (const stdout of [
    `# DB_${"pass" + "word"}=${MADE_UP}\n# tests 1\n`,
    `${named("=", "").slice(0, -1)}${value}${"x".repeat(4000 - value.length - 1)}\n`,
  ]) {
    const h = harness([role]);
    const run = h.opts.run;
    h.opts.run = (bin, args, o) => (bin === "git" ? run(bin, args, o) : { status: 0, stdout, stderr: "" });
    rt.conductGauntletStep(COMP, SPRINT, decision([role]), h.opts);
    const written = fs.readFileSync(pathOf(line(h.spawns[0].prompt, "test result file")), "utf8");
    assert.ok(!written.includes(MADE_UP), written.slice(0, 400));
  }
});

const PROJECT_TEXTS = [...["PRD", "STORIES", "INPUTS"].map((n) => `_requirements/04-features/feat/${n}.md`), ".claude/agents/president/_system/oneshot/integration-map.md", "src/lib/types.ts"];

function builderFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ert-delta-"));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  for (const rel of ["scripts/delta-build-reviewer-prompt.js", "scripts/dispatch/review-inputs.js", "scripts/dispatch/review-diff.js", "scripts/dispatch/key-shapes.js", "scripts/hooks/lib/tool-path.js"]) put(rel, fs.readFileSync(path.join(ROOT, rel), "utf8"));
  put("scripts/hooks/lib/oneshot-store.js", 'module.exports = { readOneshotStore: () => ({ features: { feat: { files: ["src/a.js", ".env", "deploy/app.yaml"] } } }) };\n');
  put("wt/deploy/app.yaml", "apiVersion: v1\nkind: Secret\ndata:\n  p: madeupvalue\n");
  for (const rel of PROJECT_TEXTS) put(rel, `text of ${rel}\n${named(": ", MADE_UP)}\n`);
  put(".claude/manifest.json", JSON.stringify({ build: {} }));
  put("wt/src/a.js", `module.exports = { ${named(": ", MADE_UP)} };\n`);
  put("wt/.env", "A=madeupvalue\n");
  put("diff.txt", DIFF_TOP + DIFF);
  put("plain.txt", DIFF);
  put("cut.txt", (DIFF_TOP + DIFF).slice(0, -10));
  put("tests.txt", `command: node --test\nexit code: 0\nlogin with ${named("=", MADE_UP)}\n`);
  put("facts.txt", "===== git ls-files =====\nexit code: 0\nsrc/a.js\n");
  const wt = path.join(dir, "wt");
  execFileSync("git", ["init", "-q", wt], { stdio: "ignore" });
  const buildAs = (role, ...extra) => {
    const out = path.join(dir, "prompt.txt");
    fs.rmSync(out, { force: true });
    const r = spawnSync(process.execPath, [path.join(dir, "scripts/delta-build-reviewer-prompt.js"), role, "feat", wt, out, ...extra], { encoding: "utf8" });
    return { status: r.status, stderr: r.stderr, prompt: fs.existsSync(out) ? fs.readFileSync(out, "utf8") : null };
  };
  return { dir, wt, buildAs, build: (...extra) => buildAs("compliance", ...extra) };
}

test("no text of the project reaches a oneshot prompt unmasked, and a Kubernetes Secret among the built files is not shown", () => {
  const f = builderFixture();
  try {
    const seen = new Set();
    for (const role of ["reviewer", "evaluator", "compliance", "qa", "redteam"]) {
      const { status, stderr, prompt } = f.buildAs(role);
      assert.strictEqual(status, 0, stderr);
      assert.ok(!prompt.includes(MADE_UP), `${role}: a value with a telling name`);
      assert.ok(prompt.includes("--- BEGIN built file: deploy/app.yaml ---\n[NOT SHOWN:") && !prompt.includes("madeupvalue"), role);
      for (const rel of PROJECT_TEXTS) if (prompt.includes(`text of ${rel}`)) seen.add(rel);
    }
    assert.deepStrictEqual([...seen].sort(), [...PROJECT_TEXTS].sort(), "every one of them is in some role's prompt");
    const refused = f.build("--test-result-file", path.join(f.wt, ".env"));
    assert.strictEqual(refused.status, 1);
    assert.strictEqual(refused.prompt, null);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("a Kubernetes Secret with an ordinary name is not offered for reading, and alone it is no scope", () => {
  const dir = path.join(INPUTS, `${SPRINT}-manifests`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "tls.yaml"), "ki" + "nd: Secret\ndata: {}\n");
  fs.writeFileSync(path.join(dir, "app.yaml"), "kind: Deployment\n");
  const [toRead, byName] = rt.reviewScopeBlock({ package: "touchpoint", files: ["tls.yaml", "app.yaml"] }, dir).split("In scope by name only");
  assert.ok(toRead.includes("app.yaml") && !toRead.includes("tls.yaml"), toRead);
  assert.ok(byName.includes("tls.yaml"));
  const role = IN_PROCESS_REVIEWERS[0];
  const rel = path.relative(ROOT, path.join(dir, "tls.yaml")).split(path.sep).join("/");
  for (const files of [[rel], ['.en"v.js']]) {
    const dec = decision([role]);
    dec.stages[2].roster[0].files = files;
    const h = harness([role]);
    const out = rt.conductGauntletStep(COMP, SPRINT, dec, h.opts);
    assert.strictEqual(h.spawns.length, 0, files[0]);
    assert.strictEqual(out.dispatched[0].reason, "empty_review_scope_refused");
  }
});

test("the oneshot reviewer prompt carries the block and the file contents only when the files are given", () => {
  const f = builderFixture();
  try {
    const plain = f.build();
    assert.strictEqual(plain.status, 0, plain.stderr);
    assert.ok(!plain.prompt.includes("REVIEW INPUTS"));
    assert.ok(plain.prompt.includes("--- BEGIN built file: .env ---\n[NOT SHOWN:") && !plain.prompt.includes("madeupvalue"));
    assert.ok(plain.prompt.includes(named(": ", "[masked: a value with a telling name]")), "a key in a built file is masked");
    assert.ok(plain.prompt.endsWith("--- END built file ---"), "nothing is appended without the arguments");

    const file = (n) => path.join(f.dir, n);
    const full = f.build("--diff-file", file("diff.txt"), "--test-result-file", file("tests.txt"), "--repo-facts-file", file("facts.txt"));
    assert.strictEqual(full.status, 0, full.stderr);
    assert.ok(full.prompt.startsWith(plain.prompt), "the rest of the prompt is unchanged");
    const added = full.prompt.slice(plain.prompt.length);
    assert.ok(added.startsWith(`\n\n${BLOCK_START}\n`), added.slice(0, 120));
    assert.strictEqual(line(added, "root"), path.resolve(f.wt));
    assert.strictEqual(line(added, "base"), "none");
    assert.strictEqual(line(added, "diff file"), `${file("diff.txt")}  ${DIFF_NOTE}`);
    assert.strictEqual(pathOf(line(added, "test result file")), file("tests.txt"));
    assert.strictEqual(pathOf(line(added, "repo facts file")), file("facts.txt"));
    assert.ok(added.includes(`--- DIFF ---\n${DIFF_TOP}${DIFF}`));
    assert.ok(added.includes("--- TEST RESULTS ---\ncommand: node --test\nexit code: 0\nlogin with password=\"[masked: "));
    assert.ok(!full.prompt.includes(MADE_UP));
    assert.ok(added.includes("--- REPO FACTS ---\n===== git ls-files =====\n"));

    const one = f.build("--test-result-file", file("tests.txt"));
    assert.strictEqual(one.status, 0, one.stderr);
    assert.strictEqual(line(one.prompt, "diff file"), "none (not given)");
    assert.ok(one.prompt.includes("--- DIFF ---\nnone\n"));

    const missing = f.build("--diff-file", file("no-such.txt"));
    assert.strictEqual(missing.status, 1);
    assert.strictEqual(missing.prompt, null, "no prompt claims inputs it does not carry");
    assert.strictEqual(f.build("--diff-file").status, 1);

    for (const bad of ["plain.txt", "cut.txt"]) {
      const refused = f.build("--diff-file", file(bad));
      assert.strictEqual(refused.status, 1, `${bad} is refused`);
      assert.match(refused.stderr, /not made by scripts\/dispatch\/review-diff\.js, or it is cut or changed/);
      assert.strictEqual(refused.prompt, null);
    }
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});
