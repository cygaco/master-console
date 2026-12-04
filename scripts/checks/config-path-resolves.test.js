"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SCRIPT = path.join(__dirname, "config-path-resolves.js");

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cpr-"));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === "string" ? body : JSON.stringify(body, null, 2));
  }
  const git = (...a) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  return dir;
}

function check(dir) {
  const r = spawnSync(process.execPath, [SCRIPT, "--root", dir, "--json"], { encoding: "utf8" });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { }
  return { code: r.status, json, out: r.stdout + r.stderr };
}

const POLICY = "scripts/checks/provider-api-policy.allowlist.json";
const SHIP = "scripts/checks/mc-ship-coverage.js";
const shipSource = (entries) => `"use strict";\nconst KNOWN_NOT_SHIPPED = [\n${entries.join(",\n")}\n];\nmodule.exports = { KNOWN_NOT_SHIPPED };\n`;

test("RED: a data allowlist entry naming a file the tree does not carry is DANGLING (exit 1, named)", () => {
  const dir = repo({
    "scripts/real.js": "// present\n",
    [POLICY]: { allow: [{ path: "scripts/real.js", reason: "present" }, { path: "GONE.md", reason: "a file this tree never had" }] },
  });
  const r = check(dir);
  assert.strictEqual(r.code, 1, r.out);
  assert.deepStrictEqual(r.json.dangling.map((d) => d.entry), ["GONE.md"]);
});

test("GREEN: the same allowlist without the dangling entry passes", () => {
  const dir = repo({
    "scripts/real.js": "// present\n",
    [POLICY]: { allow: [{ path: "scripts/real.js", reason: "present" }] },
  });
  const r = check(dir);
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(r.json.dangling.length, 0);
});

test("RED: a code allowlist prefix and a one-regex predicate that match nothing are DANGLING", () => {
  const dir = repo({
    "scripts/tool.js": "// present\n",
    [SHIP]: shipSource([
      `  { prefix: "scripts/tool.js", reason: "present" }`,
      `  { prefix: "scripts/scratch-brief.md", reason: "a scratch file this tree never had" }`,
      `  { match: (p) => /^scripts\\/[^/]+\\.js$/.test(p), reason: "matches scripts/tool.js" }`,
      `  { match: (p) => /^scripts\\/delta-[^/]+\\.txt$/.test(p), reason: "matches nothing" }`,
    ]),
  });
  const r = check(dir);
  assert.strictEqual(r.code, 1, r.out);
  assert.deepStrictEqual(r.json.dangling.map((d) => d.entry).sort(), ["/^scripts\\/delta-[^/]+\\.txt$/", "scripts/scratch-brief.md"]);
});

test("RED: a predicate the check cannot read as one regex is UNVERIFIABLE, never trusted", () => {
  const dir = repo({
    "scripts/tool.js": "// present\n",
    [SHIP]: shipSource([`  { match: (p) => p.endsWith(".tmp") || p.includes("x"), reason: "not a single regex" }`]),
  });
  const r = check(dir);
  assert.strictEqual(r.code, 1, r.out);
  assert.strictEqual(r.json.unverifiable.length, 1);
});

test("a path created at run time resolves only through RUNTIME_PATHS with a writer that names it", () => {
  const writer = "scripts/mc/manifest/build.js";
  const green = repo({ [writer]: "// default --out: <root>/_mc/MANIFEST.json\n", [SHIP]: shipSource([`  { prefix: "_mc/MANIFEST.json", reason: "build output" }`]) });
  const r1 = check(green);
  assert.deepStrictEqual(r1.json.dangling, [], r1.out);
  const noWriter = repo({ [SHIP]: shipSource([`  { prefix: "_mc/MANIFEST.json", reason: "build output" }`]) });
  assert.deepStrictEqual(check(noWriter).json.dangling.map((d) => d.entry), ["_mc/MANIFEST.json"]);
  const silentWriter = repo({ [writer]: "// writes nothing named\n", [SHIP]: shipSource([`  { prefix: "_mc/MANIFEST.json", reason: "build output" }`]) });
  assert.deepStrictEqual(check(silentWriter).json.dangling.map((d) => d.entry), ["_mc/MANIFEST.json"]);
});

test("a RUNTIME_PATHS key that no entry of its present source uses is reported stale", () => {
  const dir = repo({ "scripts/tool.js": "// present\n", [SHIP]: shipSource([`  { prefix: "scripts/tool.js", reason: "present" }`]) });
  const r = check(dir);
  assert.strictEqual(r.code, 1, r.out);
  assert.ok(r.json.staleRuntime.includes(`${SHIP}#KNOWN_NOT_SHIPPED: _mc/MANIFEST.json`), JSON.stringify(r.json.staleRuntime));
});

test("records resolve against their registries: a role and a lifecycle event", () => {
  const files = {
    ".claude/agents/_org/role-registry.json": { roles: { "quality-lead": {} } },
    ".claude/agents/_org/mode-lifecycle-hooks.json": { events: [{ event: "mode:init:before" }] },
    "scripts/checks/consult-roster-no-dispatch.js": `const KNOWN_EXEMPTIONS = new Map([\n  ["quality-lead", "real"],\n  ["retired-role", "gone"],\n]);\n`,
    "scripts/checks/mode-lifecycle-hooks-coverage.allowlist.json": { wiring_pending: { "mode:init:before": {}, "mode:never:fired": {} } },
  };
  const r = check(repo(files));
  assert.strictEqual(r.code, 1, r.out);
  assert.deepStrictEqual(r.json.dangling.map((d) => d.entry).sort(), ["mode:never:fired", "retired-role"]);
});

test("RUNNER ERROR: an unregistered allowlist-bearing file is exit 2, not a pass", () => {
  const r = check(repo({ "scripts/checks/new-thing.allowlist.json": { allow: [] } }));
  assert.strictEqual(r.code, 2, r.out);
  assert.match(r.json.error, /unregistered allowlist-bearing file: scripts\/checks\/new-thing\.allowlist\.json/);
});

test("RUNNER ERROR: a registered constant missing from a present source file is exit 2", () => {
  const r = check(repo({ [SHIP]: "\"use strict\";\nconst RENAMED_LIST = [];\n" }));
  assert.strictEqual(r.code, 2, r.out);
  assert.match(r.json.error, /KNOWN_NOT_SHIPPED not found/);
});

test("RUNNER ERROR: malformed allowlist JSON is exit 2", () => {
  const r = check(repo({ [POLICY]: "{ \"allow\": [ " }));
  assert.strictEqual(r.code, 2, r.out);
});

test("an absent source file is skipped, and a fixture allowlist is not a config source", () => {
  const r = check(repo({ "fixtures/x/foo.allowlist.json": { allow: [{ path: "nowhere" }] }, "README.md": "x\n" }));
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(r.json.skipped.some((s) => s.source.startsWith(SHIP)), JSON.stringify(r.json.skipped));
});

test("RED: a shipped script that requires or spawns a file the tree does not carry is UNRESOLVED", () => {
  const r = check(repo({
    "scripts/a.js": "const b = require(\"./b\");\nconst { spawnSync } = require(\"child_process\");\nspawnSync(process.execPath, [\"scripts/missing-tool.js\"]);\n",
  }));
  assert.strictEqual(r.code, 1, r.out);
  assert.deepStrictEqual(r.json.unresolvedRequires.map((u) => `${u.kind}:${u.entry}`).sort(), ["require:./b", "spawn:scripts/missing-tool.js"]);
});

test("GREEN: the same script with its targets tracked resolves; strings, tests and absence-guarded private modules are not followed", () => {
  const r = check(repo({
    "scripts/a.js": "const b = require(\"./b\");\nconst { spawnSync } = require(\"child_process\");\nspawnSync(process.execPath, [\"scripts/tool.js\"]);\nconst doc = \"usage: require('./not-a-real-module')\";\n",
    "scripts/b.js": "module.exports = 1;\n",
    "scripts/tool.js": "// a tool\n",
    "scripts/a.test.js": "require(\"./fixture-only-module\");\n",
    "scripts/checks/doc-ref-integrity.js": "try {\n  require(\"../open-source/partition-loader\");\n  require(\"../open-source/rename-mc\").renamePath;\n} catch {}\n",
  }));
  assert.deepStrictEqual(r.json.unresolvedRequires, [], r.out);
  assert.deepStrictEqual(r.json.optionalRequires.map((o) => `${o.source}:${o.line}:${o.guard}`), ["scripts/checks/doc-ref-integrity.js:2:try", "scripts/checks/doc-ref-integrity.js:3:try"]);
  assert.strictEqual(r.code, 0, r.out);
});

test("RED: an optional module required without a guard, or from a script its entry does not list, is UNRESOLVED", () => {
  const r = check(repo({
    "scripts/checks/doc-ref-integrity.js": "const loader = require(\"../open-source/partition-loader\");\ntry { require(\"../open-source/rename-mc\"); } catch {}\n",
    "scripts/a.js": "try { require(\"./open-source/partition-loader\"); } catch {}\n",
  }));
  assert.strictEqual(r.code, 1, r.out);
  assert.deepStrictEqual(r.json.unresolvedRequires.map((u) => `${u.source}:${u.line} ${u.why}`).sort(), [
    "scripts/a.js:1 an optional module, but this script is not one listed to reach it",
    "scripts/checks/doc-ref-integrity.js:1 an optional module reached without a try block or an existsSync() check before it",
  ]);
});

test("the watcher's start-lines module may be missing only for session-start.js, and only inside try/catch", () => {
  const guarded = "try {\n  const { startupLines } = require(\"../watch/startup-lines\");\n} catch {}\n";
  const ok = check(repo({ "scripts/hooks/session-start.js": guarded }));
  assert.strictEqual(ok.code, 0, ok.out);
  assert.deepStrictEqual(ok.json.optionalRequires.map((o) => `${o.source}:${o.target}:${o.guard}`), ["scripts/hooks/session-start.js:scripts/watch/startup-lines.js:try"]);
  const bare = check(repo({ "scripts/hooks/session-start.js": "const { startupLines } = require(\"../watch/startup-lines\");\n" }));
  assert.strictEqual(bare.code, 1, bare.out);
  const elsewhere = check(repo({ "scripts/hooks/session-start.js": guarded, "scripts/hooks/other-hook.js": guarded }));
  assert.strictEqual(elsewhere.code, 1, elsewhere.out);
  assert.deepStrictEqual(elsewhere.json.unresolvedRequires.map((u) => u.source), ["scripts/hooks/other-hook.js"]);
});

test("RED: an optional-require entry naming a script that no longer requires the module is STALE-OPTIONAL", () => {
  const r = check(repo({ "scripts/sprint/release.js": "// this release script no longer runs the regression-seed enforcer\n" }));
  assert.strictEqual(r.code, 1, r.out);
  assert.deepStrictEqual(r.json.staleOptional, [{ module: "scripts/testsuite/enforce.js", from: "scripts/sprint/release.js" }]);
  assert.deepStrictEqual([r.json.dangling, r.json.unresolvedRequires, r.json.staleRuntime], [[], [], []], "only the stale entry is red");
});

const LINT = "scripts/path-lint.js";
const lintSource = (entries) => `"use strict";\nconst SKIP_SUBSTRINGS = [\n${entries.map((e) => `  "${e}",`).join("\n")}\n];\n`;

test("RED: a path-lint skip entry no tracked path contains, and nothing vouches for, is DANGLING", () => {
  const r = check(repo({ "docs/kept.md": "x\n", [LINT]: lintSource(["docs/kept.md", "one-off/instance-only.js"]) }));
  assert.strictEqual(r.code, 1, r.out);
  assert.deepStrictEqual(r.json.dangling.map((d) => `${d.kind}:${d.entry}`), ["substring:one-off/instance-only.js"]);
});

test("a vouched run-time skip entry resolves, and its vouch is not stale where the path IS tracked", () => {
  const writers = { ".claude/paths.json": "{ \"runtime\": \".claude/runtime\" }\n" };
  const usedHere = (r) => !r.json.staleRuntime.some((s) => s.endsWith(": .claude/runtime/"));
  const fresh = check(repo({ ...writers, [LINT]: lintSource([".claude/runtime/"]) }));
  assert.deepStrictEqual(fresh.json.dangling, [], fresh.out);
  assert.ok(usedHere(fresh), JSON.stringify(fresh.json.staleRuntime));
  const tracked = check(repo({ ...writers, ".claude/runtime/x.json": "{}\n", [LINT]: lintSource([".claude/runtime/"]) }));
  assert.deepStrictEqual(tracked.json.dangling, [], tracked.out);
  assert.ok(usedHere(tracked), JSON.stringify(tracked.json.staleRuntime));
});

test("an instance-only allowlist registers through the instance-local file; without it, exit 2; malformed, exit 2", () => {
  const priv = "scripts/private/thing.denylist.json";
  const local = ".claude/project/memory/config-path-resolves.local.json";
  const without = check(repo({ [priv]: { deny: ["x"] } }));
  assert.strictEqual(without.code, 2, without.out);
  const dir = repo({ [priv]: { deny: ["x"] } });
  fs.mkdirSync(path.join(dir, ".claude", "project", "memory"), { recursive: true });
  fs.writeFileSync(path.join(dir, local), JSON.stringify({ dataSources: { [priv]: "instance-only, checked by its owner" } }));
  const withLocal = check(dir);
  assert.strictEqual(withLocal.code, 0, withLocal.out);
  assert.ok(withLocal.json.skipped.some((s) => s.source === priv && /instance-local/.test(s.reason)), JSON.stringify(withLocal.json.skipped));
  fs.writeFileSync(path.join(dir, local), "{ not json");
  assert.strictEqual(check(dir).code, 2);
});

test("RED: a vouch whose entry is tracked in this tree is used, not stale (the same source runs where it is not)", () => {
  const r = check(repo({
    "_mc/MANIFEST.json": "{}\n",
    "scripts/mc/manifest/build.js": "// writes _mc/MANIFEST.json\n",
    [SHIP]: shipSource([`  { prefix: "_mc/MANIFEST.json", reason: "build output" }`]),
  }));
  assert.ok(!r.json.staleRuntime.some((s) => s.endsWith(": _mc/MANIFEST.json")), JSON.stringify(r.json.staleRuntime));
});

const NOT_SHIPPED = "scripts/public-repo/ship-coverage-not-shipped.json";

test("RED: a not-shipped rule whose prefix matches no tracked path is DANGLING, though the file's name does not say allowlist", () => {
  const r = check(repo({
    "tests/kept.test.js": "// present\n",
    [NOT_SHIPPED]: { knownNotShipped: [{ prefix: "tests/", reason: "present" }, { prefix: "scripts/removed-tool/", reason: "a folder this tree no longer has" }] },
  }));
  assert.strictEqual(r.code, 1, r.out);
  assert.deepStrictEqual(r.json.dangling.map((d) => `${d.source}:${d.kind}:${d.entry}`), [`${NOT_SHIPPED}:prefix:scripts/removed-tool/`]);
});

test("GREEN: the same rules file with every prefix matching a tracked path passes and is counted as a checked source", () => {
  const r = check(repo({
    "tests/kept.test.js": "// present\n",
    [NOT_SHIPPED]: { knownNotShipped: [{ prefix: "tests/", reason: "present" }] },
  }));
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(r.json.sources.includes(NOT_SHIPPED), JSON.stringify(r.json.sources));
});

test("a tree without the rules file (the public copy, a product) passes and the output names it as absent", () => {
  const dir = repo({ "README.md": "x\n" });
  const r = check(dir);
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(r.json.absent.includes(NOT_SHIPPED), JSON.stringify(r.json.absent));
  const text = spawnSync(process.execPath, [SCRIPT, "--root", dir], { encoding: "utf8" });
  assert.match(text.stdout, new RegExp(`ABSENT {2}${NOT_SHIPPED.replace(/[.]/g, "\.")}: not in this tree`));
});

test("a list-named file under the top-level runtime/ folder is a run record, not a list to register; the same file elsewhere is", () => {
  const record = { allow: [{ path: "GONE.md" }] };
  const runRecord = check(repo({ "runtime/some-run/review/ALLOWLIST.txt": "src/a.js:3:accepted then\n", "runtime/x/foo.allowlist.json": record }));
  assert.strictEqual(runRecord.code, 0, runRecord.out);
  assert.ok(runRecord.json.skipped.some((s) => s.source === "runtime/" && /2 list-named run record/.test(s.reason)), JSON.stringify(runRecord.json.skipped));
  const nested = check(repo({ "docs/runtime/foo.allowlist.json": record }));
  assert.strictEqual(nested.code, 2, nested.out);
  assert.match(nested.json.error, /unregistered allowlist-bearing file: docs\/runtime\/foo\.allowlist\.json/);
});

test("the private delta final gauntlet entry may be missing only in a tree without the publishing tooling", () => {
  const BINDING = "scripts/checks/security-binding-lane.js";
  const binding = (entry) => `"use strict";\nconst CREEP_BACK_ALLOWLIST = {\n  "${entry}": { type: "reference-only", reason: "r" },\n};\n`;
  const danglingIn = (files) => {
    const r = check(repo(files));
    assert.ok(r.json, r.out);
    return r.json.dangling.map((d) => d.entry);
  };
  const PRIVATE = "scripts/delta-final-gauntlet.js";
  assert.deepStrictEqual(danglingIn({ [BINDING]: binding(PRIVATE) }), []);
  assert.deepStrictEqual(danglingIn({ [BINDING]: binding(PRIVATE), "scripts/public-repo/generate.js": "// publisher\n" }), [PRIVATE]);
  assert.deepStrictEqual(danglingIn({ [BINDING]: binding("scripts/some-other.js") }), ["scripts/some-other.js"]);
});
