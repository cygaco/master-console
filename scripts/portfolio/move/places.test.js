"use strict";
const test = require("node:test");
const assert = require("node:assert");
const WIN = { skip: process.platform !== "win32" && "the move is proven on Windows only" };
const fs = require("fs");
const path = require("path");
const tp = require("./test-places");
const { resolvePlaces, resolveProject } = require("./places");
const { MoveRefusal } = require("./paths");

const guard = tp.leakGuard();
const iso = tp.isolate();
test.after(() => { iso.restore(); guard.check(); });

const fakeRegistry = (products) => ({ load: (o) => { assert.deepStrictEqual(o, { log: false }); return { products }; } });

test("resolvePlaces: environment places, records beside the registry", () => {
  const p = resolvePlaces({ flags: {}, env: iso.env, homedir: iso.dirs.home });
  assert.strictEqual(p.registryPath, path.resolve(iso.env.MC_PORTFOLIO_REGISTRY));
  assert.strictEqual(p.recordsDir, path.join(path.dirname(p.registryPath), "move-records"));
  assert.strictEqual(p.claudeDir, path.resolve(iso.dirs.claude));
  assert.strictEqual(p.claudeJson, path.join(path.resolve(iso.dirs.claude), ".claude.json"));
  assert.ok(p.codexConfigs.includes(path.join(path.resolve(iso.dirs.codex), "config.toml")));
  const keys = p.codexConfigs.map((f) => f.toLowerCase());
  assert.strictEqual(new Set(keys).size, keys.length, "de-duplicated");
});

test("resolvePlaces: without CLAUDE_CONFIG_DIR the settings file sits beside the Claude folder in home", () => {
  const home = iso.dirs.home;
  const env = { MC_PORTFOLIO_REGISTRY: iso.env.MC_PORTFOLIO_REGISTRY };
  const p = resolvePlaces({ flags: {}, env, homedir: home });
  assert.strictEqual(p.claudeDir, path.join(home, ".claude"));
  assert.strictEqual(p.claudeJson, path.join(home, ".claude.json"));
  assert.ok(p.codexConfigs.includes(path.join(home, ".codex", "config.toml")));
});

test("resolvePlaces: flags beat the environment", () => {
  const p = resolvePlaces({
    flags: { claudeDir: path.join(iso.root, "fc"), claudeJson: path.join(iso.root, "fc.json"), records: path.join(iso.root, "rec"), codexConfig: path.join(iso.root, "x.toml") },
    env: iso.env,
    homedir: iso.dirs.home,
  });
  assert.strictEqual(p.claudeDir, path.join(iso.root, "fc"));
  assert.strictEqual(p.claudeJson, path.join(iso.root, "fc.json"));
  assert.strictEqual(p.recordsDir, path.join(iso.root, "rec"));
  assert.deepStrictEqual(p.codexConfigs, [path.join(iso.root, "x.toml")]);
});

test("resolveProject: a registered name gives its folder and slug", () => {
  const dir = path.join(iso.root, "proj");
  fs.mkdirSync(dir);
  const r = resolveProject("demo", { registry: fakeRegistry({ demo: { repo_path: dir } }) });
  assert.deepStrictEqual(r, { from: dir.replace(/\\/g, "/"), slug: "demo" });
});

test("resolveProject: an existing folder gives its slug when registered and null when not", WIN, () => {
  const dir = path.join(iso.root, "proj2");
  fs.mkdirSync(dir);
  const reg = fakeRegistry({ demo: { repo_path: dir } });
  assert.strictEqual(resolveProject(dir, { registry: reg }).slug, "demo");
  assert.strictEqual(resolveProject(dir.toUpperCase().replace(/^(.)/, dir[0]), { registry: fakeRegistry({}) }).slug, null);
});

test("resolveProject refuses an unknown name, a missing folder and an empty argument", () => {
  const reg = fakeRegistry({});
  assert.throws(() => resolveProject("nope", { registry: reg }), MoveRefusal);
  assert.throws(() => resolveProject(path.join(iso.root, "absent"), { registry: reg }), /does not exist/);
  assert.throws(() => resolveProject("", { registry: reg }), MoveRefusal);
});
