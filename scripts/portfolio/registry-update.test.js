"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const mcEnv = require("../hooks/lib/mc-env");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const REAL_HOME = os.homedir();
const REAL_FILES = [
  path.join(REAL_HOME, ".mc", "portfolio.json"),
  path.join(REAL_HOME, ".warpos", "portfolio.json"),
];
function fingerprint() {
  return REAL_FILES.map((f) => {
    try {
      return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
    } catch {
      return null;
    }
  });
}
const BEFORE = fingerprint();

test.after(() => {
  assert.deepStrictEqual(
    fingerprint(),
    BEFORE,
    "STOP: a test changed the real portfolio registry. A test forgot to point the registry at a throwaway folder."
  );
});

const KEYS = ["MC_PORTFOLIO_REGISTRY", "WARPOS_PORTFOLIO_REGISTRY", "HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR"];
const created = [];
function tmp(label) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `reg-${label}-`));
  created.push(d);
  return d;
}
test.after(() => {
  for (const d of created) fs.rmSync(d, { recursive: true, force: true });
});

function makeEnv() {
  const base = tmp("env");
  const project = path.join(base, "project");
  fs.mkdirSync(project);
  const env = {
    MC_PORTFOLIO_REGISTRY: path.join(base, "reg", "portfolio.json"),
    HOME: path.join(base, "home"),
    USERPROFILE: path.join(base, "home"),
    CLAUDE_CONFIG_DIR: path.join(base, "claude"),
    CLAUDE_PROJECT_DIR: project,
  };
  fs.mkdirSync(env.HOME);
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR);
  fs.mkdirSync(path.dirname(env.MC_PORTFOLIO_REGISTRY));
  return { base, project, env };
}

function withEnv(env, fn) {
  const saved = {};
  for (const k of KEYS) saved[k] = process.env[k];
  mcEnv.unsetEnv("PORTFOLIO_REGISTRY");
  Object.assign(process.env, env);
  const prevCwd = process.cwd();
  process.chdir(env.CLAUDE_PROJECT_DIR);
  try {
    return fn();
  } finally {
    process.chdir(prevCwd);
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

function freshRegistry() {
  return require("./registry");
}
const { run } = require("./register");

function entry(slug, repoPath, extra = {}) {
  return {
    slug,
    repo_path: repoPath,
    github_url: "https://github.com/example/" + slug,
    mc_version: "1.2.3",
    last_synced: "2020-01-01T00:00:00.000Z",
    role: "product",
    remote_type: "github",
    ...extra,
  };
}

function seed(ctx, products) {
  const doc = { schema: "mc/portfolio-registry/v1", products: {} };
  for (const e of products) doc.products[e.slug] = e;
  fs.writeFileSync(ctx.env.MC_PORTFOLIO_REGISTRY, JSON.stringify(doc, null, 2) + "\n");
  return doc;
}

function dirs(ctx) {
  const a = path.join(ctx.base, "a");
  const b = path.join(ctx.base, "b");
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  return { a, b };
}

test("update keeps every other field and refreshes last_synced", () => {
  const ctx = makeEnv();
  const { a, b } = dirs(ctx);
  seed(ctx, [entry("alpha", a), entry("beta", b)]);
  withEnv(ctx.env, () => {
    const reg = freshRegistry();
    const { before, after } = reg.setRepoPath("alpha", b, { log: false });
    assert.strictEqual(before.repo_path, a);
    assert.strictEqual(after.repo_path, path.resolve(b));
    for (const k of ["slug", "github_url", "mc_version", "role", "remote_type"]) {
      assert.strictEqual(after[k], before[k], k);
    }
    assert.notStrictEqual(after.last_synced, before.last_synced);
    const doc = reg.load({ log: false });
    assert.strictEqual(doc.products.alpha.repo_path, path.resolve(b));
    assert.deepStrictEqual(doc.products.beta, entry("beta", b));
  });
});

test("update reads mc_version from the new folder's install record when present", () => {
  const ctx = makeEnv();
  const { a, b } = dirs(ctx);
  fs.mkdirSync(path.join(b, ".claude"));
  fs.writeFileSync(path.join(b, ".claude", "framework-installed.json"), JSON.stringify({ installedVersion: "9.9.9" }));
  seed(ctx, [entry("alpha", a)]);
  withEnv(ctx.env, () => {
    const { after } = freshRegistry().setRepoPath("alpha", b, { log: false });
    assert.strictEqual(after.mc_version, "9.9.9");
  });
});

test("remove deletes only the named entry", () => {
  const ctx = makeEnv();
  const { a, b } = dirs(ctx);
  seed(ctx, [entry("alpha", a), entry("beta", b)]);
  withEnv(ctx.env, () => {
    const reg = freshRegistry();
    const { removed } = reg.remove("alpha", { log: false });
    assert.strictEqual(removed.slug, "alpha");
    const doc = reg.load({ log: false });
    assert.deepStrictEqual(Object.keys(doc.products), ["beta"]);
  });
});

test("unknown slug throws exit code 4 for update and remove", () => {
  const ctx = makeEnv();
  seed(ctx, []);
  withEnv(ctx.env, () => {
    const reg = freshRegistry();
    assert.throws(() => reg.setRepoPath("nope", ctx.base, { log: false }), (e) => e.exitCode === 4);
    assert.throws(() => reg.remove("nope", { log: false }), (e) => e.exitCode === 4);
  });
});

test("an invalid new path is refused with exit code 2 and the registry is unchanged", () => {
  const ctx = makeEnv();
  const { a } = dirs(ctx);
  seed(ctx, [entry("alpha", a)]);
  const before = fs.readFileSync(ctx.env.MC_PORTFOLIO_REGISTRY);
  withEnv(ctx.env, () => {
    const reg = freshRegistry();
    assert.throws(() => reg.setRepoPath("alpha", "", { log: false }), (e) => e.exitCode === 2);
    assert.throws(() => reg.setRepoPath("alpha", undefined, { log: false }), (e) => e.exitCode === 2);
  });
  assert.ok(before.equals(fs.readFileSync(ctx.env.MC_PORTFOLIO_REGISTRY)));
});

test("findByPath matches the resolved path", () => {
  const ctx = makeEnv();
  const { a, b } = dirs(ctx);
  seed(ctx, [entry("alpha", a), entry("beta", b)]);
  withEnv(ctx.env, () => {
    const reg = freshRegistry();
    const hit = reg.findByPath(path.join(a, "..", "a"));
    assert.deepStrictEqual(hit.map((h) => h.slug), ["alpha"]);
    assert.deepStrictEqual(reg.findByPath(path.join(ctx.base, "nothing")), []);
    if (process.platform === "win32") {
      assert.deepStrictEqual(reg.findByPath(a.toUpperCase()).map((h) => h.slug), ["alpha"]);
    }
  });
});

for (const [label, bytes] of [
  ["a BOM", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"schema":"mc/portfolio-registry/v1","products":{}}\n')])],
  ["CRLF line endings", Buffer.from('{\r\n  "schema": "mc/portfolio-registry/v1",\r\n  "products": {}\r\n}\r\n')],
]) {
  test(`readRaw and restoreRaw are byte-exact with ${label}`, () => {
    const ctx = makeEnv();
    fs.writeFileSync(ctx.env.MC_PORTFOLIO_REGISTRY, bytes);
    withEnv(ctx.env, () => {
      const reg = freshRegistry();
      const snap = reg.readRaw();
      assert.ok(snap.bytes.equals(bytes));
      assert.strictEqual(snap.sha, crypto.createHash("sha256").update(bytes).digest("hex"));
      const doc = reg.load({ log: false });
      doc.products.zed = entry("zed", ctx.base);
      reg.save(doc, { log: false });
      const left = reg.readRaw();
      assert.notStrictEqual(left.sha, snap.sha);
      assert.strictEqual(reg.restoreRaw(snap, { expectSha: left.sha }), "restored");
      assert.ok(fs.readFileSync(ctx.env.MC_PORTFOLIO_REGISTRY).equals(bytes));
    });
  });
}

test("restoreRaw deletes a registry that did not exist before", () => {
  const ctx = makeEnv();
  withEnv(ctx.env, () => {
    const reg = freshRegistry();
    const snap = reg.readRaw();
    assert.strictEqual(snap.bytes, null);
    assert.strictEqual(snap.sha, null);
    reg.save({ schema: "mc/portfolio-registry/v1", products: {} }, { log: false });
    const left = reg.readRaw();
    assert.strictEqual(reg.restoreRaw(snap, { expectSha: left.sha }), "restored");
    assert.ok(!fs.existsSync(ctx.env.MC_PORTFOLIO_REGISTRY));
  });
});

test("restoreRaw leaves a file someone changed since", () => {
  const ctx = makeEnv();
  const { a } = dirs(ctx);
  seed(ctx, [entry("alpha", a)]);
  withEnv(ctx.env, () => {
    const reg = freshRegistry();
    const snap = reg.readRaw();
    reg.remove("alpha", { log: false });
    const left = reg.readRaw();
    const doc = reg.load({ log: false });
    doc.products.other = entry("other", ctx.base);
    reg.save(doc, { log: false });
    const theirs = fs.readFileSync(ctx.env.MC_PORTFOLIO_REGISTRY);
    const result = reg.restoreRaw(snap, { expectSha: left.sha });
    assert.match(result, /^left: /);
    assert.ok(fs.readFileSync(ctx.env.MC_PORTFOLIO_REGISTRY).equals(theirs));
  });
});

test("restoreRaw writes nothing unless the saved path is this computer's project list", () => {
  const ctx = makeEnv();
  const { a } = dirs(ctx);
  seed(ctx, [entry("alpha", a)]);
  const sentinel = path.join(ctx.base, "sentinel.txt");
  fs.writeFileSync(sentinel, "precious");
  const sentinelSha = crypto.createHash("sha256").update(fs.readFileSync(sentinel)).digest("hex");
  withEnv(ctx.env, () => {
    const reg = freshRegistry();
    const regBefore = fs.readFileSync(ctx.env.MC_PORTFOLIO_REGISTRY);
    for (const bad of [sentinel, path.join(ctx.base, "other", "portfolio.json"), undefined, ""]) {
      const r = reg.restoreRaw({ path: bad, bytes: Buffer.from("evil"), sha: "x" }, { expectSha: sentinelSha });
      assert.match(r, /^left: /);
    }
    assert.strictEqual(reg.restoreRaw(null, {}).slice(0, 6), "left: ");
    assert.ok(fs.readFileSync(sentinel).equals(Buffer.from("precious")));
    assert.ok(fs.readFileSync(ctx.env.MC_PORTFOLIO_REGISTRY).equals(regBefore));
    assert.ok(!fs.existsSync(path.join(ctx.base, "other")));
  });
});

test("save leaves no temp file and keeps the written format", () => {
  const ctx = makeEnv();
  withEnv(ctx.env, () => {
    const reg = freshRegistry();
    const doc = { schema: "mc/portfolio-registry/v1", products: { x: entry("x", ctx.base) } };
    reg.save(doc);
    reg.save(doc, { log: false });
    assert.deepStrictEqual(fs.readdirSync(path.dirname(ctx.env.MC_PORTFOLIO_REGISTRY)), ["portfolio.json"]);
    assert.strictEqual(fs.readFileSync(ctx.env.MC_PORTFOLIO_REGISTRY, "utf8"), JSON.stringify(doc, null, 2) + "\n");
  });
});

test("load({ log: false }) writes nothing in the working folder or project folder", () => {
  const ctx = makeEnv();
  const { a } = dirs(ctx);
  const snapshot = () =>
    fs.readdirSync(ctx.project, { recursive: true }).map(String).sort();
  seed(ctx, [entry("alpha", a)]);
  withEnv(ctx.env, () => {
    const reg = freshRegistry();
    const before = snapshot();
    reg.load({ log: false });
    reg.findByPath(a);
    reg.setRepoPath("alpha", a, { log: false });
    reg.remove("alpha", { log: false });
    fs.rmSync(ctx.env.MC_PORTFOLIO_REGISTRY);
    reg.load({ log: false });
    assert.deepStrictEqual(snapshot(), before);
  });
});

test("register.js --update and --remove through run()", () => {
  const ctx = makeEnv();
  const { a, b } = dirs(ctx);
  seed(ctx, [entry("alpha", a)]);
  withEnv(ctx.env, () => {
    let r = run(["--update", "alpha", b]);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /updated: alpha/);
    assert.strictEqual(freshRegistry().load({ log: false }).products.alpha.repo_path, path.resolve(b));

    r = run(["--update", "alpha", path.join(ctx.base, "missing")]);
    assert.strictEqual(r.code, 4);
    r = run(["--update", "nope", b]);
    assert.strictEqual(r.code, 4);
    r = run(["--update", "alpha"]);
    assert.strictEqual(r.code, 2);

    r = run(["--remove", "nope"]);
    assert.strictEqual(r.code, 4);
    r = run(["--remove"]);
    assert.strictEqual(r.code, 2);
    r = run(["--remove", "alpha"]);
    assert.strictEqual(r.code, 0, r.out);
    assert.deepStrictEqual(Object.keys(freshRegistry().load({ log: false }).products), []);
  });
});

test("register.js reserves 'move' and the conflict message names working flags", () => {
  const ctx = makeEnv();
  const { a, b } = dirs(ctx);
  seed(ctx, [entry("alpha", a)]);
  withEnv(ctx.env, () => {
    assert.strictEqual(run(["move", a]).code, 2);
    const r = run(["alpha", b]);
    assert.strictEqual(r.code, 2);
    assert.match(r.out, /--remove alpha/);
    assert.match(r.out, /--update alpha/);
    assert.strictEqual(run(["alpha", a]).code, 0);
    if (process.platform === "win32") {
      assert.strictEqual(run(["alpha", a.toUpperCase()]).code, 0);
    }
  });
});

test("register.js as a script: exit codes and no registry outside the throwaway place", () => {
  const ctx = makeEnv();
  const { a, b } = dirs(ctx);
  seed(ctx, [entry("alpha", a)]);
  const script = path.join(__dirname, "register.js");
  const childEnv = { ...process.env, ...ctx.env };
  delete childEnv.WARPOS_PORTFOLIO_REGISTRY;
  const go = (...args) => spawnSync(process.execPath, [script, ...args], { env: childEnv, cwd: ctx.project, encoding: "utf8" });
  assert.strictEqual(go("--update", "alpha", b).status, 0);
  assert.strictEqual(go("--update", "alpha", path.join(ctx.base, "missing")).status, 4);
  assert.strictEqual(go("--remove", "alpha").status, 0);
  assert.strictEqual(go("--remove", "alpha").status, 4);
});
