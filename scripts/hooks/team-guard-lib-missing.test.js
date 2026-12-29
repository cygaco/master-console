"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const BASE_COMMIT = "3a14c237e";
const GUARD = "scripts/hooks/team-guard.js";

const MODES = ["vibe", "adhoc", "sprint", null];
const REVIEWERS = ["frontend-reviewer", "backend-reviewer", "qa-reviewer", "security-reviewer"];
const OTHERS = ["beta", "gamma", "Explore", "Plan", "general-purpose"];
const NAME = "worker";
const AT_ONCE = 8;

const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
const tempDir = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); TEMP.push(d); return d; };

const BASE_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^(MC_|WARPOS_)/i.test(k) && k !== "CLAUDE_PROJECT_DIR"),
);

const git = (args, input) =>
  spawnSync("git", args, { cwd: ROOT, input, maxBuffer: 256 * 1024 * 1024 });

const isData = (rel) => rel === ".claude/paths.json" || /^\.claude\/agents\/(.*\.md|_org\/[^/]*\.json)$/.test(rel);

function project(prefix, names, read) {
  const dir = tempDir(prefix);
  const queue = [GUARD, ...names.filter(isData)];
  const seen = new Set();
  while (queue.length) {
    const rel = queue.pop();
    if (seen.has(rel)) continue;
    seen.add(rel);
    const body = read(rel);
    assert.ok(body !== null, `not there to copy: ${rel}`);
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
    if (!rel.endsWith(".js")) continue;
    for (const [, spec] of String(body).matchAll(/require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) {
      const at = path.posix.join(path.posix.dirname(rel), spec);
      const found = [at, `${at}.js`, `${at}.json`, `${at}/index.js`].find((c) => read(c) !== null);
      if (found) queue.push(found);
    }
  }
  return dir;
}

const once = (make) => { let made; return () => (made ??= make()); };

const copyOfThisCheckout = once(() => {
  const names = [".claude/paths.json", ...fs.readdirSync(path.join(ROOT, ".claude", "agents"), { recursive: true })
    .map((n) => `.claude/agents/${n.replace(/\\/g, "/")}`)];
  return project("tglm-new-", names, (rel) => {
    try { return fs.readFileSync(path.join(ROOT, rel)); } catch { return null; }
  });
});

const copyOfBaseRelease = once(() => {
  const tree = git(["ls-tree", "-r", "-z", BASE_COMMIT, "--",
    "scripts/hooks", "scripts/dispatch", "scripts/checks", ".claude/agents", ".claude/paths.json"]);
  assert.strictEqual(tree.status, 0, String(tree.stderr));
  const files = String(tree.stdout).split("\0").filter(Boolean)
    .map((line) => {
      const [meta, rel] = line.split("\t");
      return { sha: meta.split(" ")[2], rel };
    });
  const batch = git(["cat-file", "--batch"], files.map((f) => `${f.sha}\n`).join(""));
  assert.strictEqual(batch.status, 0, String(batch.stderr));
  const bodies = new Map();
  let at = 0;
  for (const f of files) {
    const eol = batch.stdout.indexOf(10, at);
    const size = Number(String(batch.stdout.subarray(at, eol)).split(" ")[2]);
    bodies.set(f.rel, batch.stdout.subarray(eol + 1, eol + 1 + size));
    at = eol + 1 + size + 1;
  }
  return project("tglm-283-", [...bodies.keys()], (rel) => bodies.get(rel) ?? null);
});

function without(dir, ...libs) {
  const lib = path.join(dir, "scripts", "hooks", "lib");
  for (const name of ["mode.js", "mode-lifecycle.js"]) {
    const file = path.join(lib, name);
    if (fs.existsSync(`${file}.aside`)) fs.renameSync(`${file}.aside`, file);
    if (libs.includes(name) && fs.existsSync(file)) fs.renameSync(file, `${file}.aside`);
  }
  return dir;
}

function save(dir, mode) {
  const runtime = path.join(dir, ".claude", "runtime");
  fs.mkdirSync(runtime, { recursive: true });
  const file = path.join(runtime, "mode.json");
  if (mode === null) fs.rmSync(file, { force: true });
  else fs.writeFileSync(file, JSON.stringify({ mode }));
}

function guard(dir, home, type, name) {
  const event = { tool_name: "Agent", tool_input: { subagent_type: type, name, description: "d", prompt: "p" } };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(dir, "scripts", "hooks", "team-guard.js")], {
      cwd: dir,
      env: { ...BASE_ENV, CLAUDE_PROJECT_DIR: dir, HOME: home, USERPROFILE: home },
      timeout: 60000,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("error", reject);
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(event));
    child.on("close", (status) => {
      if (status !== 0) return reject(new Error(`${type}: the guard exited ${status}: ${stderr}`));
      let block = null;
      try {
        const out = JSON.parse(stdout);
        if (out.decision === "block") block = out;
      } catch { }
      resolve(block);
    });
  });
}

const newBuildChain = () => [...require("../dispatch/org-roles").gammaOnlyTypes()];

async function each(items, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

const CASES = [
  { title: "lib/mode.js missing", libs: ["mode.js"] },
  { title: "lib/mode.js and lib/mode-lifecycle.js missing", libs: ["mode.js", "mode-lifecycle.js"] },
];

for (const { title, libs } of CASES) {
  test(`${title}: saved adhoc, a frontend-builder spawn is refused`, async () => {
    const dir = without(copyOfThisCheckout(), ...libs);
    save(dir, "adhoc");
    const block = await guard(dir, tempDir("tglm-home-"), "frontend-builder");
    assert.ok(block, "the builder passed");
    assert.match(block.reason, /mode library could not load/);
  });

  test(`${title}: every build-chain type is refused in every saved mode`, async () => {
    const dir = without(copyOfThisCheckout(), ...libs);
    const home = tempDir("tglm-home-");
    for (const mode of MODES) {
      save(dir, mode);
      const passed = [];
      await each(newBuildChain(), async (type) => {
        if (!(await guard(dir, home, type, NAME))) passed.push(type);
      });
      assert.deepStrictEqual(passed, [], `saved ${mode}`);
    }
  });

  test(`${title}: only the teammates, Explore and Plan pass, in every saved mode`, async () => {
    const dir = without(copyOfThisCheckout(), ...libs);
    const home = tempDir("tglm-home-");
    for (const mode of MODES) {
      save(dir, mode);
      for (const type of ["general-purpose", "epsilon", "some-other-agent"]) {
        const block = await guard(dir, home, type);
        assert.ok(block, `saved ${mode}: ${type} passed`);
        assert.match(block.reason, /mode library could not load/);
      }
      for (const type of ["beta", "gamma", "Explore", "Plan"]) {
        assert.strictEqual(await guard(dir, home, type), null, `saved ${mode}: ${type}`);
      }
    }
  });
}

const hasBase = git(["cat-file", "-e", `${BASE_COMMIT}^{commit}`]).status === 0;

test("with lib/mode.js missing, everything 2.8.3 refuses is refused", {
  skip: hasBase ? false : `the 2.8.3 release commit ${BASE_COMMIT} is not in this repository, so there is nothing to compare with`,
}, async (t) => {
  const base = without(copyOfBaseRelease(), "mode.js");
  const next = without(copyOfThisCheckout(), "mode.js");
  const baseHome = tempDir("tglm-home-");
  const nextHome = tempDir("tglm-home-");

  const baseRoles = spawnSync(process.execPath, ["-e",
    "process.stdout.write(JSON.stringify([...require('./scripts/dispatch/org-roles').gammaOnlyTypes()]))",
  ], { cwd: base, env: { ...BASE_ENV, CLAUDE_PROJECT_DIR: base }, encoding: "utf8" });
  assert.strictEqual(baseRoles.status, 0, baseRoles.stderr);
  const buildChain = new Set([...JSON.parse(baseRoles.stdout), ...newBuildChain()]);
  assert.ok(REVIEWERS.every((r) => buildChain.has(r)), "the copy did not load its role map");
  const types = [...new Set([...buildChain, ...REVIEWERS, ...OTHERS])];

  let events = 0;
  let refusedByBase = 0;
  let refusedByNext = 0;
  const lost = [];
  const added = [];
  for (const mode of MODES) {
    save(base, mode);
    save(next, mode);
    await each(types, async (type) => {
      const [was, is] = await Promise.all([
        guard(base, baseHome, type, NAME),
        guard(next, nextHome, type, NAME),
      ]);
      const label = `saved ${mode}: ${type}`;
      events++;
      if (was) refusedByBase++;
      if (is) refusedByNext++;
      if (was && !is) lost.push(label);
      if (is && !was) added.push({ label, type });
    });
  }

  t.diagnostic(`events=${events} refused_by_283=${refusedByBase} refused_by_new=${refusedByNext}`);
  for (const a of added.map((x) => x.label).sort()) t.diagnostic(`new refuses, 2.8.3 allowed: ${a}`);
  assert.ok(refusedByBase > 0, "2.8.3 refused nothing, so the comparison proves nothing");
  assert.deepStrictEqual(lost.sort(), [], "2.8.3 refused these and the new guard lets them pass");
  assert.deepStrictEqual(
    added.filter((a) => !buildChain.has(a.type) && a.type !== "general-purpose").map((a) => a.label).sort(),
    [],
    "only build-chain roles and general-purpose may be refused over what 2.8.3 refused",
  );
});
