"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const core = require("./scaffold-core");
const update = require("./update");
const tx = require("./transaction");

const MANIFEST = ".claude/manifest.json";
const pd = require("./provider-defaults");
const step = () => ({ apply: async ({ targetRoot }) => ({ ok: true, ...pd.applyProviderDefaults(targetRoot, true) }) });

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mc-pdef-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  return root;
}
const file = (root) => path.join(root, MANIFEST);
const put = (root, obj) => fs.writeFileSync(file(root), JSON.stringify(obj, null, 2) + "\n");
const bytes = (root) => fs.readFileSync(file(root));

const OLD_LINE = "agy --model {model} --print-timeout 90s -p";
function manifest(over = {}) {
  return {
    project: { name: "example", home: "C:/Users/<user>/proj" },
    mc: { version: "2.7.0" },
    providers: {
      claude: { cli: "claude", default_model: "sonnet", invocation: "native" },
      openai: { cli: "codex", default_model: "gpt-5.5", fallback: "claude", syntax: "codex exec -m {model} -" },
      antigravity: { cli: "agy", default_model: "gemini-4-argon-high", fallback: "openai", syntax: OLD_LINE },
    },
    ...over,
  };
}
const NOW = () => core.SHIPPED_PROVIDER_DEFAULTS;

test("the shipped defaults are one exported constant", () => {
  const d = NOW();
  assert.strictEqual(typeof d.claude.default_model, "string");
  assert.strictEqual(typeof d.openai.default_model, "string");
  assert.strictEqual(typeof d.antigravity.default_model, "string");
  assert.strictEqual(typeof d.antigravity.syntax, "string");
});

test("a new install writes the same providers block as before the constant", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mc-pnew-"));
  try {
    fs.mkdirSync(path.join(root, ".claude"));
    core.writeProductManifest({ target: root, interview: { projectName: "example" }, stack: "unknown", framework: "unknown", mcVersion: "9.9.9", log() {} });
    const golden = fs.readFileSync(path.join(__dirname, "fixtures", "new-install-manifest.golden.json"), "utf8");
    assert.strictEqual(fs.readFileSync(path.join(root, MANIFEST), "utf8"), golden);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a project with the defaults of earlier releases is moved to today's, and each line is reported", async (t) => {
  const root = project(t);
  put(root, manifest());
  const r = await step().apply({ targetRoot: root });
  assert.strictEqual(r.ok, true);
  const got = JSON.parse(bytes(root).toString("utf8"));
  assert.strictEqual(got.providers.openai.default_model, NOW().openai.default_model);
  assert.strictEqual(got.providers.antigravity.default_model, NOW().antigravity.default_model);
  assert.strictEqual(got.providers.antigravity.syntax, NOW().antigravity.syntax);
  assert.strictEqual(got.providers.claude.default_model, "sonnet");
  assert.strictEqual(got.project.home, "C:/Users/<user>/proj");
  assert.ok(r.report.includes(`openai default model: gpt-5.5 -> ${NOW().openai.default_model} (a default an earlier Master Console shipped)`), r.report.join("\n"));
  assert.ok(r.report.includes(`antigravity default model: gemini-4-argon-high -> ${NOW().antigravity.default_model} (a default an earlier Master Console shipped)`), r.report.join("\n"));
  assert.ok(r.report.includes("Google call line: moved to match (not used by calls; updated to match)"), r.report.join("\n"));
  assert.ok(r.report.includes("claude default model sonnet already current"), r.report.join("\n"));
});

test("every default an earlier release shipped moves", async (t) => {
  for (const [key, olds] of [["openai", ["gpt-5.4", "gpt-5.5", "gpt-5.6-sol", "gpt-6.1-sol"]], ["antigravity", ["gemini-3.1-pro-high", "gemini-4-argon-high"]]]) {
    for (const old of olds) {
      const root = project(t);
      const m = manifest();
      m.providers[key].default_model = old;
      put(root, m);
      await step().apply({ targetRoot: root });
      assert.strictEqual(JSON.parse(bytes(root).toString("utf8")).providers[key].default_model, NOW()[key].default_model, `${key} ${old}`);
    }
  }
});

test("a project with its own values is kept byte for byte, and says so", async (t) => {
  const root = project(t);
  const m = manifest();
  m.providers.openai.default_model = "my-own-model";
  m.providers.antigravity.default_model = "my-google-model";
  m.providers.antigravity.syntax = "agy --model {model} --print-timeout 45s -p";
  put(root, m);
  const before = bytes(root);
  const r = await step().apply({ targetRoot: root });
  assert.ok(bytes(root).equals(before));
  assert.ok(r.report.includes("openai default model my-own-model kept: set in this project"), r.report.join("\n"));
  assert.ok(r.report.includes("antigravity default model my-google-model kept: set in this project"), r.report.join("\n"));
  assert.ok(r.report.includes("Google call line kept: set in this project"), r.report.join("\n"));
});

test("a project with no providers block is untouched", async (t) => {
  const root = project(t);
  put(root, { project: { name: "example" }, mc: { version: "2.7.0" } });
  const before = bytes(root);
  const r = await step().apply({ targetRoot: root });
  assert.strictEqual(r.ok, true);
  assert.ok(bytes(root).equals(before));
});

test("a project with no manifest is untouched", async (t) => {
  const root = project(t);
  const r = await step().apply({ targetRoot: root });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(fs.existsSync(file(root)), false);
});

test("a second run changes nothing", async (t) => {
  const root = project(t);
  put(root, manifest());
  await step().apply({ targetRoot: root });
  const once = bytes(root);
  const r = await step().apply({ targetRoot: root });
  assert.ok(bytes(root).equals(once));
  assert.ok(r.report.includes(`openai default model ${NOW().openai.default_model} already current`), r.report.join("\n"));
  assert.ok(!r.report.some((l) => /kept: set in this project/.test(l)), r.report.join("\n"));
});

test("a manifest that does not round-trip is not written", async (t) => {
  for (const text of [
    JSON.stringify(manifest(), null, 2).replace(/\n/g, "\r\n") + "\r\n",
    "\uFEFF" + JSON.stringify(manifest(), null, 2) + "\n",
    JSON.stringify(manifest(), null, 4) + "\n",
  ]) {
    const root = project(t);
    fs.writeFileSync(file(root), text);
    const r = await step().apply({ targetRoot: root });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(fs.readFileSync(file(root), "utf8"), text);
    assert.deepStrictEqual(r.report, ["not moved: the file is not in the form this step writes"]);
  }
});

test("a manifest that is a link leading out of the project is refused", async (t) => {
  const root = project(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "mc-pout-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, "m.json"), JSON.stringify(manifest(), null, 2) + "\n");
  try {
    fs.symlinkSync(path.join(outside, "m.json"), file(root), "file");
  } catch (e) {
    return t.skip(`no link can be made here (${e.code})`);
  }
  const before = fs.readFileSync(path.join(outside, "m.json"));
  const r = await step().apply({ targetRoot: root });
  assert.strictEqual(r.ok, true);
  assert.ok(fs.readFileSync(path.join(outside, "m.json")).equals(before));
  assert.ok(r.report.some((l) => /not written through the link/.test(l)), JSON.stringify(r));
});

test("a rollback restores the manifest bytes the step replaced", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-prb-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const target = path.join(base, "t");
  const sourceTreeRoot = path.join(base, "s");
  fs.mkdirSync(path.join(target, ".claude"), { recursive: true });
  fs.mkdirSync(sourceTreeRoot, { recursive: true });
  put(target, manifest());
  const before = bytes(target);
  const begun = tx.beginTransaction({
    targetRoot: target, sourceTreeRoot, fromVersion: "2.7.0", toVersion: "2.7.1",
    capsule: { dir: sourceTreeRoot, release: { version: "2.7.1" }, manifest: { assets: {} } },
    decisions: [], skipFastPreflight: true,
  });
  const r = await step().apply({ targetRoot: target });
  assert.ok(!bytes(target).equals(before), "the step wrote");
  tx.commitTransaction(begun.txDir, {});
  const rb = tx.rollbackTransaction(begun.txDir, { trigger: "operator" });
  assert.strictEqual(rb.partial, false, JSON.stringify(rb));
  assert.ok(bytes(target).equals(before));
  assert.ok(r.ok);
});

test("a .claude folder that is a junction leading out of the project is refused", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mc-pjn-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "mc-pjo-"));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(outside, "manifest.json"), JSON.stringify(manifest(), null, 2) + "\n");
  try {
    fs.symlinkSync(outside, path.join(root, ".claude"), "junction");
  } catch (e) {
    return t.skip(`no link can be made here (${e.code})`);
  }
  const before = fs.readFileSync(path.join(outside, "manifest.json"));
  const r = await step().apply({ targetRoot: root });
  assert.strictEqual(r.ok, true);
  assert.ok(fs.readFileSync(path.join(outside, "manifest.json")).equals(before));
  assert.ok(r.report.some((l) => /not written through the link/.test(l)), JSON.stringify(r));
});

const { spawnSync } = require("child_process");
const cHash = require("./lib/content-hash");
const mcEnv = require("../hooks/lib/mc-env");

const UPDATE = path.join(__dirname, "update.js");
const FROM = "2.0.0";
const TO = "2.0.1";
const ALLOW = ".claude/allow.json";
const jtext = (v) => JSON.stringify(v, null, 2) + "\n";
const hashText = (text) => cHash.contentHash(Buffer.from(text), { text: true });
function writeRel(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

function seeded(t, mod) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-pdu-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const source = path.join(base, "source");
  const target = path.join(base, "target");
  writeRel(source, "version.json", JSON.stringify({ version: TO }));
  const shipped = jtext({ allow: ["a"] });
  writeRel(source, ALLOW, shipped);
  const capsule = path.join("framework", "releases", TO);
  writeRel(source, path.join(capsule, "release.json"), JSON.stringify({ version: TO }));
  writeRel(source, path.join(capsule, "checksums.json"), JSON.stringify({ entries: {} }));
  writeRel(source, path.join(capsule, "framework-manifest.json"), JSON.stringify({
    version: TO,
    assets: { config: [{ id: "allow", dest: ALLOW, src: ALLOW, owner: "framework", mergeStrategy: "json_union", sha256: hashText(shipped) }] },
  }));
  writeRel(target, ALLOW, shipped);
  writeRel(target, ".claude/framework-installed.json", jtext({
    $schema: "mc/framework-installed/v2",
    installedVersion: FROM,
    source,
    assets: [{ id: "allow", kind: "config", dest: ALLOW, owner: "framework", mergeStrategy: "json_union", installedHash: hashText(shipped) }],
    userModified: [],
  }));
  const m = manifest({ mc: { version: FROM } });
  if (mod) mod(m);
  writeRel(target, MANIFEST, jtext(m));
  return { source, target };
}
function runUpdate({ source, target }, extra, to = TO) {
  const env = { ...process.env };
  for (const name of Object.values(mcEnv.envNames("EVENTS_FILE"))) delete env[name];
  delete env.CLAUDE_PROJECT_DIR;
  return spawnSync(process.execPath, [UPDATE, "--to", to, "--source", source, "--target", target, "--no-handoff", "--no-discover", ...extra], {
    cwd: target, env, encoding: "utf8", timeout: 180_000,
  });
}
const APPLY = ["--apply", "--skip-preflight", "--skip-postflight"];
const OPENAI_LINE = () => `openai default model: gpt-5.5 -> ${NOW().openai.default_model} (a default an earlier Master Console shipped)`;

test("an update apply moves an old shipped default and prints the line under Provider defaults:", (t) => {
  const fx = seeded(t);
  const r = runUpdate(fx, APPLY);
  assert.strictEqual(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.strictEqual(JSON.parse(fs.readFileSync(file(fx.target), "utf8")).providers.openai.default_model, NOW().openai.default_model);
  assert.ok(/^Provider defaults:$/m.test(r.stdout), r.stdout);
  assert.ok(r.stdout.includes(OPENAI_LINE()), r.stdout);
});

test("a second update apply prints already current and changes no byte", (t) => {
  const fx = seeded(t);
  const first = runUpdate(fx, APPLY);
  assert.strictEqual(first.status, 0, `stdout=${first.stdout}\nstderr=${first.stderr}`);
  const once = bytes(fx.target);
  const r = runUpdate(fx, APPLY);
  assert.ok(bytes(fx.target).equals(once));
  assert.ok(r.stdout.includes(`openai default model ${NOW().openai.default_model} already current`), r.stdout + r.stderr);
});

test("an update dry run prints what it would move and writes nothing", (t) => {
  const fx = seeded(t);
  const before = bytes(fx.target);
  const r = runUpdate(fx, ["--dry-run"]);
  assert.strictEqual(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.ok(bytes(fx.target).equals(before));
  assert.ok(/^Provider defaults:$/m.test(r.stdout), r.stdout);
  assert.ok(r.stdout.includes(OPENAI_LINE()), r.stdout);
});

test("with mc.keepProviderDefaults true an old shipped default is kept byte for byte and the line is printed", async (t) => {
  const root = project(t);
  put(root, manifest({ mc: { version: "2.7.0", keepProviderDefaults: true } }));
  const before = bytes(root);
  const r = await step().apply({ targetRoot: root });
  assert.ok(bytes(root).equals(before));
  assert.ok(r.report.includes("openai default model gpt-5.5 kept: mc.keepProviderDefaults is true"), r.report.join("\n"));
  assert.ok(r.report.includes("antigravity default model gemini-4-argon-high kept: mc.keepProviderDefaults is true"), r.report.join("\n"));
  assert.ok(r.report.includes("Google call line kept: mc.keepProviderDefaults is true"), r.report.join("\n"));
});

test("with mc.keepProviderDefaults false, a string or absent, an old shipped default moves", async (t) => {
  for (const v of [false, "true", 1, undefined]) {
    const root = project(t);
    const mc = { version: "2.7.0" };
    if (v !== undefined) mc.keepProviderDefaults = v;
    put(root, manifest({ mc }));
    await step().apply({ targetRoot: root });
    assert.strictEqual(JSON.parse(bytes(root).toString("utf8")).providers.openai.default_model, NOW().openai.default_model, String(v));
  }
});

test("a dry run of the module writes nothing and says what an apply would do", (t) => {
  const root = project(t);
  put(root, manifest());
  const before = bytes(root);
  const r = pd.applyProviderDefaults(root, false);
  assert.strictEqual(r.moved, false);
  assert.ok(bytes(root).equals(before));
  assert.ok(r.report.includes(OPENAI_LINE()), r.report.join("\n"));
});

const hostile = (v) => {
  const m = manifest();
  m.providers.openai.default_model = v;
  return m;
};
for (const [name, value] of [
  ["an escape sequence", "x\u001b[2Jy"],
  ["a C1 control", "\u009b31m"],
  ["a newline", "a\nb: forged line"],
]) {
  for (const apply of [false, true]) {
    test(`${name} in a default is printed as one escaped line (${apply ? "apply" : "dry run"})`, (t) => {
      const root = project(t);
      put(root, hostile(value));
      const { report } = pd.applyProviderDefaults(root, apply);
      for (const line of report) assert.ok(/^[\x20-\x7e]*$/.test(line), `raw control character in: ${JSON.stringify(line)}`);
      const mine = report.filter((l) => l.startsWith("openai default model"));
      assert.strictEqual(mine.length, 1);
      assert.ok(mine[0].includes('"') && mine[0].includes("\\u{"), mine[0]);
    });
  }
}

test("a long value is cut at 100 characters and the cut is said", (t) => {
  const root = project(t);
  put(root, hostile("m".repeat(150) + " x"));
  const line = pd.applyProviderDefaults(root, false).report.find((l) => l.startsWith("openai"));
  assert.ok(line.includes("..."), line);
  assert.ok(!line.includes("m".repeat(101)), line);
});

test("a normal model name prints as it is", (t) => {
  const root = project(t);
  put(root, hostile("my-model.v2"));
  const line = pd.applyProviderDefaults(root, false).report.find((l) => l.startsWith("openai"));
  assert.strictEqual(line, "openai default model my-model.v2 kept: set in this project");
});

test("a change made after the read and before the rename is kept, and the report says so", (t) => {
  const root = project(t);
  put(root, manifest());
  const changed = Buffer.from(JSON.stringify(manifest(), null, 2) + "\n\n");
  const orig = fs.chmodSync;
  let fired = false;
  fs.chmodSync = (...a) => {
    if (!fired) {
      fired = true;
      fs.writeFileSync(file(root), changed);
    }
    return orig(...a);
  };
  let res;
  try {
    res = pd.applyProviderDefaults(root, true);
  } finally {
    fs.chmodSync = orig;
  }
  assert.ok(fired);
  assert.strictEqual(res.moved, false);
  assert.deepStrictEqual(res.report, ["not moved: .claude/manifest.json changed while the update ran; nothing written"]);
  assert.ok(bytes(root).equals(changed));
  assert.deepStrictEqual(fs.readdirSync(path.join(root, ".claude")), ["manifest.json"]);
});

test("an unchanged file still moves and writes", (t) => {
  const root = project(t);
  put(root, manifest());
  const res = pd.applyProviderDefaults(root, true);
  assert.strictEqual(res.moved, true);
  assert.strictEqual(JSON.parse(bytes(root)).providers.openai.default_model, NOW().openai.default_model);
});
