#!/usr/bin/env node
"use strict";

const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const safeSpawn = require("../../dispatch/safe-spawn");
const { buildProviderArgv, runProvider } = require("./providers");

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failures.push(`${name}: ${e.message}`); }
}

const READ = ["exec", "--disable", "code_mode_host", "--sandbox", "read-only", "-m", "gpt-test", "-"];
const WRITE = ["exec", "--sandbox", "workspace-write", "-m", "gpt-test", "-"];

function argvFor(opts) {
  const { argv } = buildProviderArgv("openai", "gpt-test", [], opts);
  const check = safeSpawn.assertArgs("codex", argv);
  assert.strictEqual(check.ok, true, JSON.stringify(check.violations));
  return argv;
}

test("a reviewer role gets the reading form", () => {
  assert.deepStrictEqual(argvFor({ role: "backend-reviewer" }), READ);
});
test("a role whose spec lists Write gets workspace-write", () => {
  assert.deepStrictEqual(argvFor({ role: "ops-analyst" }), WRITE);
});
test("a legacy role name resolves to the same sandbox as its current name", () => {
  assert.deepStrictEqual(argvFor({ role: "learner" }), WRITE);
  assert.deepStrictEqual(argvFor({ role: "redteam" }), READ);
});
test("an unknown role, a missing role and a prototype key get the reading form", () => {
  for (const role of ["no-such-role", undefined, "__proto__", "constructor"]) assert.deepStrictEqual(argvFor({ role }), READ, String(role));
});
test("a caller's explicit sandbox can narrow a writing role and never widens a reading one", () => {
  assert.deepStrictEqual(argvFor({ role: "ops-analyst", sandbox: "read-only" }), READ);
  assert.deepStrictEqual(argvFor({ role: "ops-analyst", sandbox: "workspace-write" }), WRITE);
  for (const role of ["backend-reviewer", "no-such-role", undefined]) {
    assert.deepStrictEqual(argvFor({ role, sandbox: "workspace-write" }), READ, String(role));
  }
});
test("an explicit sandbox that is neither of the two gets the reading form", () => {
  assert.deepStrictEqual(argvFor({ role: "ops-analyst", sandbox: "danger-full-access" }), READ);
});

function inProject(specs, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mc-sandbox-test-"));
  try {
    const roles = {};
    for (const [role, text] of Object.entries(specs)) {
      roles[role] = { provider: "openai", spec: `${role}.md` };
      if (text !== null) fs.writeFileSync(path.join(root, `${role}.md`), text);
    }
    const registryPath = path.join(root, "registry.json");
    fs.writeFileSync(registryPath, JSON.stringify({ roles }));
    fn({ projectRoot: root, registryPath });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const spec = (line) => `---\nname: x\n${line}\n---\nbody mentions Write and Edit\n`;

test("the tools line alone decides, in either list spelling", () => {
  inProject({
    plain: spec("tools: Read, Edit"),
    bracket: spec("tools: [Read, \"Write\"]"),
    reader: spec("tools: Read, Grep, NotebookEdit"),
    denies: spec("disallowedTools: Write, Edit"),
    nofront: "tools: Write\n",
    missing: null,
  }, (seam) => {
    assert.deepStrictEqual(argvFor({ role: "plain", ...seam }), WRITE);
    assert.deepStrictEqual(argvFor({ role: "bracket", ...seam }), WRITE);
    for (const role of ["reader", "denies", "nofront", "missing"]) assert.deepStrictEqual(argvFor({ role, ...seam }), READ, role);
  });
});
test("an unreadable role registry gets the reading form", () => {
  assert.deepStrictEqual(argvFor({ role: "ops-analyst", registryPath: path.join(os.tmpdir(), "mc-no-such-registry.json") }), READ);
});

function spawnedArgv(role, extra = {}) {
  const real = safeSpawn.safeSpawnSync;
  let seen = null;
  safeSpawn.safeSpawnSync = (toolId, argv) => {
    seen = argv;
    return { ok: true, reaped: false, stdout: "ok\n", stderr: "", exitCode: 0 };
  };
  try {
    runProvider(role, "probe", { provider: "openai", model: "gpt-test", strict: false, timeoutMs: 5000, cliAvailable: () => true, ...extra });
  } finally {
    safeSpawn.safeSpawnSync = real;
  }
  assert.ok(seen, "nothing was spawned");
  return seen;
}
test("runProvider spawns a reviewer read-only with the shell off, and a writing role with workspace-write", () => {
  const reader = spawnedArgv("backend-reviewer");
  assert.deepStrictEqual(reader.slice(0, 5), READ.slice(0, 5));
  const writer = spawnedArgv("ops-analyst");
  assert.deepStrictEqual(writer.slice(0, 3), WRITE.slice(0, 3));
  assert.ok(!writer.includes("--disable"));
});

test("runProvider passes a caller's sandbox through: it narrows a writing role and widens nothing", () => {
  assert.deepStrictEqual(spawnedArgv("ops-analyst", { sandbox: "read-only" }).slice(0, 5), READ.slice(0, 5));
  assert.deepStrictEqual(spawnedArgv("backend-reviewer", { sandbox: "workspace-write" }).slice(0, 5), READ.slice(0, 5));
});

test("across the whole role registry, workspace-write goes to exactly the roles whose tools list Write or Edit", () => {
  const root = path.resolve(__dirname, "..", "..", "..");
  const { roles } = JSON.parse(fs.readFileSync(path.join(root, ".claude", "agents", "_org", "role-registry.json"), "utf8"));
  let writers = 0;
  for (const [role, entry] of Object.entries(roles)) {
    const head = fs.readFileSync(path.join(root, entry.spec), "utf8").split(/^---\s*$/m)[1] || "";
    const line = (/^tools:(.*)$/m.exec(head) || [])[1] || "";
    const writes = /(^|[\s,["'])(Write|Edit)($|[\s,\]"'])/.test(line);
    if (writes) writers++;
    assert.deepStrictEqual(argvFor({ role }), writes ? WRITE : READ, role);
    assert.deepStrictEqual(argvFor({ role, sandbox: "workspace-write" }), writes ? WRITE : READ, `${role}, asked to write`);
    assert.deepStrictEqual(argvFor({ role, sandbox: "read-only" }), READ, `${role}, asked to read`);
  }
  assert.ok(writers > 0 && writers < Object.keys(roles).length, "both classes must be present");
});

for (const f of failures) console.error(`FAIL ${f}`);
console.log(`providers-sandbox: ${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
