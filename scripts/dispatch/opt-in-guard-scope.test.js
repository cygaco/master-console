#!/usr/bin/env node
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const HERE = __dirname;
const ROOT = path.resolve(HERE, "..", "..");

let passed = 0;
const failures = [];
function test(n, fn) {
  try {
    fn();
    passed++;
  } catch (e) {
    failures.push(`${n}: ${e.message}`);
  }
}

const REGISTRY_REL = path.join(".claude", "agents", "_org", "role-registry.json");
const GUARDS = {
  "registry-roles.test.js": {
    manifestTest: "the shipped manifest has no reviewPasses block and no security fallback switch",
    shims: { "scripts/dispatch/registry-roles.js": "module" },
  },
  "security-choice.test.js": {
    manifestTest: "the shipped manifest and the shipped role registry carry no opt-in",
    shims: {
      "scripts/dispatch/security-choice.js": "module",
      "scripts/hooks/lib/mc-env.js": "module",
      "scripts/dispatch-review.js": "script",
    },
  },
};

function put(root, rel, body) {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body);
}

function shimBody(real, kind) {
  const r = JSON.stringify(real);
  if (kind === "module") return `module.exports = require(${r});\n`;
  return (
    `if (require.main === module) {\n` +
    `  const res = require("child_process").spawnSync(process.execPath, [${r}, ...process.argv.slice(2)], { stdio: "inherit" });\n` +
    `  process.exit(res.status === null ? 1 : res.status);\n` +
    `} else module.exports = require(${r});\n`
  );
}

const TREE_VERSION = "0.0.0";
function tree(guard, { shape, optIn, registryOptIn = false }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `optin-scope-${shape}-`));
  const m = { repoRole: shape === "source" ? "canonical" : "product", agentProviders: {}, mc: { version: TREE_VERSION } };
  if (optIn) m.mc.securityClaudeOnlyFallback = true;
  put(root, path.join(".claude", "manifest.json"), JSON.stringify(m, null, 2) + "\n");
  const reg = JSON.parse(fs.readFileSync(path.join(ROOT, REGISTRY_REL), "utf8"));
  if (registryOptIn) reg._doc = `${reg._doc} securityClaudeOnlyFallback`;
  put(root, REGISTRY_REL, JSON.stringify(reg, null, 2) + "\n");
  if (shape === "source") put(root, path.join("scripts", "public-repo", "generate.js"), "// publishing tooling\n");
  else put(root, path.join(".claude", "framework-installed.json"), JSON.stringify({ installedVersion: TREE_VERSION }) + "\n");
  put(root, path.join("scripts", "dispatch", guard), fs.readFileSync(path.join(HERE, guard)));
  for (const [rel, kind] of Object.entries(GUARDS[guard].shims)) put(root, rel, shimBody(path.join(ROOT, rel), kind));
  return root;
}

function run(guard, shape) {
  const root = tree(guard, shape);
  try {
    const r = spawnSync(process.execPath, [path.join(root, "scripts", "dispatch", guard)], { encoding: "utf8", timeout: 120000 });
    const failed = [];
    for (const l of (r.stderr || "").split(/\r?\n/)) {
      if (l.startsWith("  - ")) failed.push(l.slice(4));
      else if (failed.length) failed[failed.length - 1] += `\n${l}`;
    }
    return { code: r.status, stdout: r.stdout || "", stderr: r.stderr || "", failed };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const show = (r) => `exit ${r.code}\n${r.stdout}${r.stderr}`;
const manifestFailure = (r, guard) => r.failed.filter((f) => f.startsWith(`${GUARDS[guard].manifestTest}:`));

for (const guard of Object.keys(GUARDS)) {
  test(`${guard}: an installed project whose own manifest switches the opt-in on passes, and says the check was skipped`, () => {
    const r = run(guard, { shape: "installed", optIn: true });
    assert.deepStrictEqual(manifestFailure(r, guard), [], show(r));
    assert.strictEqual(r.code, 0, show(r));
    const skips = r.stdout.split(/\r?\n/).filter((l) => l.startsWith("SKIP"));
    assert.strictEqual(skips.length, 1, show(r));
    assert.match(skips[0], /scripts\/public-repo\//, skips[0]);
  });
  test(`${guard}: the framework's source tree with the opt-in on still fails, on the manifest check alone`, () => {
    const r = run(guard, { shape: "source", optIn: true });
    assert.strictEqual(r.code, 1, show(r));
    assert.strictEqual(manifestFailure(r, guard).length, 1, show(r));
    assert.strictEqual(r.failed.length, 1, show(r));
    assert.ok(!/^SKIP/m.test(r.stdout), show(r));
  });
  test(`${guard}: the framework's source tree with the opt-in off passes`, () => {
    const r = run(guard, { shape: "source", optIn: false });
    assert.strictEqual(r.code, 0, show(r));
  });
}
test("security-choice.test.js: the role-registry check still holds in an installed project", () => {
  const guard = "security-choice.test.js";
  const r = run(guard, { shape: "installed", optIn: true, registryOptIn: true });
  assert.strictEqual(r.code, 1, show(r));
  assert.strictEqual(manifestFailure(r, guard).length, 1, show(r));
});

if (failures.length) {
  process.stderr.write(`FAIL [opt-in-guard-scope.test] ${failures.length} failure(s):\n${failures.map((f) => `  - ${f}`).join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`OK   [opt-in-guard-scope.test] ${passed} passed\n`);
