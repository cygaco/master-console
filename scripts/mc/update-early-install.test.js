"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const { classify, buildInstalledSnapshot, removeHookEntries } = require("./update.js");
const cHash = require("./lib/content-hash");

const ROOT = path.resolve(__dirname, "..", "..");
const UPDATE_JS = path.join(__dirname, "update.js");
const SETTINGS = ".claude/settings.json";
const LOCAL = ".claude/settings.local.json";
const RECORD = ".claude/framework-installed.json";
const NEVER = "AGENT-STRUCTURE.md";

const json = (v) => JSON.stringify(v, null, 2) + "\n";
const hashText = (t) => cHash.contentHash(Buffer.from(t), { text: true });
function write(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}
const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8");
function tmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const SHIPPED = "the shipped text\n";

function decide(t, record, { local = null } = {}) {
  const root = tmp(t, "mc-early-a-");
  if (local !== null) write(root, NEVER, local);
  const capsule = { manifest: { assets: { doc: [{ id: "n", dest: NEVER, src: NEVER, owner: "framework", sha256: hashText(SHIPPED) }] } } };
  const installed = { assets: [{ id: "n", dest: NEVER, owner: "framework", installedHash: hashText(SHIPPED), ...record }] };
  const [d] = classify(installed, capsule, root, { emitEvents: false });
  return { d, root };
}

test("A: marked null and missing: never installed, so it is added", (t) => {
  assert.strictEqual(decide(t, { currentHashAtInstall: null }).d.category, "ADD_SAFE");
});

test("A: null means never installed only for the three files the early installers never wrote", (t) => {
  const marked = (dest) => {
    const capsule = { manifest: { assets: { doc: [{ id: "n", dest, src: dest, owner: "framework", sha256: hashText(SHIPPED) }] } } };
    const installed = { assets: [{ id: "n", dest, owner: "framework", installedHash: hashText(SHIPPED), currentHashAtInstall: null }] };
    return classify(installed, capsule, tmp(t, "mc-early-names-"), { emitEvents: false })[0].category;
  };
  for (const dest of [NEVER, "ANTIGRAVITY.md", "CODEX.md"]) assert.strictEqual(marked(dest), "ADD_SAFE", dest);
  for (const dest of ["CLAUDE.md", "scripts/hooks/path-guard.js", "docs/CODEX.md", "codex.md"]) assert.strictEqual(marked(dest), "DELETE_CONFLICT", dest);
});

test("A: a hash and missing: a deletion, still asked about", (t) => {
  assert.strictEqual(decide(t, { currentHashAtInstall: hashText(SHIPPED) }).d.category, "DELETE_CONFLICT");
});

test("A: no field, or any value that is not null, and missing: still asked about", (t) => {
  for (const record of [{}, { currentHashAtInstall: undefined }, { currentHashAtInstall: "" }, { currentHashAtInstall: 0 }, { currentHashAtInstall: false }]) {
    assert.strictEqual(decide(t, record).d.category, "DELETE_CONFLICT", JSON.stringify(record));
  }
});

test("A: marked null, but the person's own file is there: compared and kept", (t) => {
  const mine = "my own notes\n";
  const { d, root } = decide(t, { currentHashAtInstall: null }, { local: mine });
  assert.strictEqual(d.category, "LOCAL_CUSTOMIZED", d.reason);
  assert.strictEqual(read(root, NEVER), mine);
});

test("A: a deletion an update kept does not turn into 'never installed' in the new record", (t) => {
  const root = tmp(t, "mc-early-rec-");
  const capsule = {
    dir: root,
    headCommit: null,
    release: { version: "2.0.1" },
    manifest: { assets: { doc: [{ id: "n", dest: NEVER, owner: "framework", sha256: hashText("new\n") }] } },
  };
  const prior = { assets: [{ dest: NEVER, installedHash: hashText(SHIPPED), currentHashAtInstall: hashText(SHIPPED) }] };
  const kept = buildInstalledSnapshot("2.0.1", capsule, { counts: {} }, prior, root, null, [{ dest: NEVER, category: "DELETE_CONFLICT" }]);
  assert.strictEqual(typeof kept.assets[0].currentHashAtInstall, "string");
  const other = buildInstalledSnapshot("2.0.1", capsule, { counts: {} }, prior, root, null, [{ dest: NEVER, category: "ADD_SAFE" }]);
  assert.strictEqual(other.assets[0].currentHashAtInstall, null);
});

const shell = (script) => ({ type: "command", command: `node "$CLAUDE_PROJECT_DIR/scripts/hooks/${script}.js"` });
const exec = (script) => ({ type: "command", command: "node", args: [`\${CLAUDE_PROJECT_DIR}/scripts/hooks/${script}.js`] });
const SMART = shell("smart-context");
const SAVE = shell("save-session-lint");
const GUARD = shell("path-guard");

const lineOf = (name) => new RegExp(`${name} has been taken out of \\.claude/settings\\.json; the file as it was is in (\\.mc-backup/\\S+)\\.(?=\\r?$)`, "m");

const earlySettings = () => ({
  hooks: {
    UserPromptSubmit: [{ matcher: "", hooks: [SMART, shell("prompt-logger")] }],
    PreToolUse: [{ matcher: "Edit|Write", hooks: [GUARD] }],
    PostToolUse: [{ matcher: "Edit|Write", hooks: [shell("format"), SAVE, GUARD] }],
  },
});

const DEFAULTS = {
  hooks: {
    UserPromptSubmit: [{ matcher: "", hooks: [exec("prompt-logger")] }],
    PreToolUse: [{ matcher: "Edit|Write", hooks: [exec("path-guard")] }],
    PostToolUse: [{ matcher: "Edit|Write", hooks: [exec("format")] }],
  },
};

const row = (id, event, matcher, extra = {}) => ({ id, script: `scripts/hooks/${id}.js`, registrations: [{ event, matcher }], ...extra });
const REGISTRY = {
  $schema: "mc/hooks-registry/v1",
  version: 1,
  hooks: [
    row("smart-context", "UserPromptSubmit", "", { enabled: false }),
    row("prompt-logger", "UserPromptSubmit", ""),
    row("format", "PostToolUse", "Edit|Write"),
    row("path-guard", "PreToolUse", "Edit|Write"),
  ],
};

function withRequires(rels) {
  const seen = new Set();
  const visit = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    if (!rel.endsWith(".js")) return;
    for (const m of fs.readFileSync(path.join(ROOT, rel), "utf8").matchAll(/require\(\s*["'](\.[^"']+)["']\s*\)/g)) {
      const base = path.posix.join(path.posix.dirname(rel), m[1]);
      const found = [base, `${base}.js`, `${base}.json`].find((p) => fs.existsSync(path.join(ROOT, p)) && fs.statSync(path.join(ROOT, p)).isFile());
      if (found) visit(found);
    }
  };
  rels.forEach(visit);
  return [...seen];
}
const SCRIPTS = withRequires([
  "scripts/hooks/build.js",
  "scripts/hooks/lib/legacy-hook-commands.json",
  "scripts/checks/mc-manifest-honesty.js",
]);
const CHECKS = ["node scripts/checks/mc-manifest-honesty.js", "node scripts/hooks/build.js --check"];

function product(t, { settings = earlySettings(), local = null, layer = false, registry = REGISTRY, checks = CHECKS, from = "2.0.0" } = {}) {
  const base = tmp(t, "mc-early-");
  const target = path.join(base, "t");
  const source = path.join(base, "s");
  const capsule = "framework/releases/2.0.1";
  const assets = [];
  const ship = (dest, text) => {
    write(source, dest, text);
    assets.push({ id: dest, dest, src: dest, owner: "framework", sha256: cHash.contentHash(path.join(source, dest)) });
  };
  write(source, "version.json", JSON.stringify({ version: "2.0.1" }));
  write(source, ".claude/commands/c.md", "c\n");
  write(source, "scripts/mc/views/populate-source.js", `module.exports = require(${JSON.stringify(path.join(__dirname, "views/populate-source.js"))});\n`);
  ship(NEVER, SHIPPED);
  ship("_mc/settings/defaults.json", json(DEFAULTS));
  ship("framework/hooks.registry.json", json(registry));
  for (const rel of SCRIPTS) ship(rel, fs.readFileSync(path.join(ROOT, rel), "utf8"));
  write(source, `${capsule}/release.json`, JSON.stringify({ version: "2.0.1", migrations: [], postUpdateChecks: checks }));
  write(source, `${capsule}/framework-manifest.json`, JSON.stringify({ version: "2.0.1", assets: { doc: assets } }));
  write(source, `${capsule}/checksums.json`, JSON.stringify({ entries: {} }));

  write(target, RECORD, json({
    installedVersion: from,
    assets: [{ id: NEVER, dest: NEVER, owner: "framework", installedHash: hashText(SHIPPED), currentHashAtInstall: null }],
  }));
  write(target, SETTINGS, json(settings));
  if (local !== null) write(target, LOCAL, local);
  if (layer) write(target, "_mc/settings/defaults.json", json(DEFAULTS));
  return { target, source };
}

const CLAUDE_STUB = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-early-claude-"));
  fs.writeFileSync(path.join(dir, "claude.cmd"), "@echo 2.1.200 (Claude Code)\r\n");
  fs.writeFileSync(path.join(dir, "claude"), "#!/bin/sh\necho '2.1.200 (Claude Code)'\n", { mode: 0o755 });
  process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
})();

function update(fx, { preload = null, extra = [] } = {}) {
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
  env[pathKey] = CLAUDE_STUB + path.delimiter + (env[pathKey] || "");
  delete env.CLAUDE_PROJECT_DIR;
  for (const k of Object.keys(env)) if (/EVENTS_FILE/.test(k)) delete env[k];
  return spawnSync(
    process.execPath,
    [...(preload ? ["-r", preload] : []), UPDATE_JS, "--to", "2.0.1", "--source", fx.source, "--target", fx.target, "--no-handoff", "--skip-preflight", "--skip-postflight", "--apply", ...extra],
    { cwd: fx.target, env, encoding: "utf8", timeout: 180000 },
  );
}

const commands = (root, rel) =>
  Object.values(JSON.parse(read(root, rel)).hooks || {}).flat().flatMap((b) => b.hooks).map((h) => [h.command, ...(h.args || [])].join(" "));
const runs = (root, rel, script) => commands(root, rel).some((c) => c.includes(`${script}.js`));

function copies(root) {
  const base = path.join(root, ".mc-backup");
  if (!fs.existsSync(base)) return [];
  return fs.readdirSync(base).map((d) => path.join(base, d, SETTINGS)).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, "utf8"));
}

test("whole update of a 2.1.0-form install, plain command: exit 0, checks passed, the file added, the three entries out and named", (t) => {
  const local = json({ env: { MINE: "1" } });
  const fx = product(t, { local });
  const before = read(fx.target, SETTINGS);
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Post-update checks: 2 passed, 0 failed/);
  assert.strictEqual(read(fx.target, NEVER), SHIPPED);
  const [rec] = JSON.parse(read(fx.target, RECORD)).assets.filter((a) => a.dest === NEVER);
  assert.strictEqual(rec.currentHashAtInstall, hashText(SHIPPED));
  assert.ok(!runs(fx.target, SETTINGS, "smart-context"));
  assert.ok(!runs(fx.target, SETTINGS, "save-session-lint"));
  assert.ok(runs(fx.target, SETTINGS, "prompt-logger") && runs(fx.target, SETTINGS, "format"));
  for (const name of ["smart-context", "save-session-lint", "path-guard"]) assert.match(r.stdout, lineOf(name));
  assert.strictEqual(read(fx.target, LOCAL), local);
  assert.ok(copies(fx.target).includes(before), "a copy of settings.json as it was is under .mc-backup");
});

const at = (root, rel, event) => JSON.stringify((JSON.parse(read(root, rel)).hooks || {})[event] || []);

test("C: path-guard's old PostToolUse entry is out, not moved to settings.local.json, and path-guard still runs at PreToolUse", (t) => {
  const fx = product(t, { checks: [] });
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(!at(fx.target, SETTINGS, "PostToolUse").includes("path-guard"), at(fx.target, SETTINGS, "PostToolUse"));
  assert.ok(at(fx.target, SETTINGS, "PreToolUse").includes("path-guard"), read(fx.target, SETTINGS));
  assert.ok(!fs.existsSync(path.join(fx.target, LOCAL)) || !read(fx.target, LOCAL).includes("path-guard"), "not in settings.local.json");
});

test("C: each report line names a saved copy that exists and holds the old file, and none advises settings.local.json", (t) => {
  const fx = product(t, { checks: [] });
  const before = read(fx.target, SETTINGS);
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  for (const name of ["smart-context", "save-session-lint", "path-guard"]) {
    const found = lineOf(name).exec(r.stdout);
    assert.ok(found, r.stdout);
    assert.strictEqual(read(fx.target, found[1]), before);
  }
  for (const line of r.stdout.split(/\r?\n/).filter((l) => l.includes("taken out"))) assert.ok(!line.includes("settings.local"), line);
  assert.doesNotMatch(r.stdout, /add it to \.claude\/settings\.local\.json/);
});

test("C: path-guard's entry with another matcher stays, while the installer's own form goes", (t) => {
  const settings = { hooks: { PostToolUse: [{ matcher: "Edit", hooks: [GUARD] }, { matcher: "Edit|Write", hooks: [GUARD] }] } };
  const fx = product(t, { settings, checks: [] });
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const blocks = (JSON.parse(read(fx.target, SETTINGS)).hooks.PostToolUse || []).filter((b) => JSON.stringify(b).includes("path-guard"));
  const local = fs.existsSync(path.join(fx.target, LOCAL)) ? (JSON.parse(read(fx.target, LOCAL)).hooks || {}).PostToolUse || [] : [];
  assert.deepStrictEqual([...new Set([...blocks, ...local.filter((b) => JSON.stringify(b).includes("path-guard"))].map((b) => b.matcher))], ["Edit"]);
  assert.match(r.stdout, lineOf("path-guard"));
});

test("C: an entry whose script the new release has enabled at that event stays", (t) => {
  const registry = { ...REGISTRY, hooks: REGISTRY.hooks.map((h) => (h.id === "path-guard" ? { ...h, registrations: [...h.registrations, { event: "PostToolUse", matcher: "Edit" }] } : h)) };
  const fx = product(t, { registry, checks: [] });
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const kept = [SETTINGS, LOCAL].filter((rel) => fs.existsSync(path.join(fx.target, rel))).some((rel) => at(fx.target, rel, "PostToolUse").includes("path-guard"));
  assert.ok(kept, read(fx.target, SETTINGS));
  assert.doesNotMatch(r.stdout, lineOf("path-guard"));
  assert.match(r.stdout, lineOf("smart-context"));
});

test("C: the remover works on any settings object and any closed list of forms", () => {
  const handler = { type: "command", command: "node", args: ["x.js"] };
  const form = { event: "Stop", matcher: "", handler };
  const doc = { other: 1, hooks: { Stop: [{ matcher: "", hooks: [{ ...handler }] }], PreToolUse: [] } };
  assert.deepStrictEqual(removeHookEntries(doc, [form]), [form]);
  assert.deepStrictEqual(doc, { other: 1, hooks: { PreToolUse: [] } });
  for (const odd of [null, [], {}, { hooks: null }, { hooks: { Stop: "x" } }]) assert.deepStrictEqual(removeHookEntries(odd, [form]), []);
});

test("C: an entry that differs in event, matcher or command stays, and so does a hook of the person's own", (t) => {
  const edited = { ...SMART, command: `${SMART.command} --mine` };
  const timed = { ...SAVE, timeout: 5 };
  const own = { type: "command", command: "node my-guard.js" };
  const settings = {
    hooks: {
      UserPromptSubmit: [{ matcher: "", hooks: [edited] }],
      Stop: [{ matcher: "", hooks: [SMART] }],
      PreToolUse: [{ matcher: "Bash", hooks: [own] }],
      PostToolUse: [{ matcher: "Edit", hooks: [SAVE] }, { matcher: "Edit|Write", hooks: [timed] }],
    },
  };
  const fx = product(t, { settings, checks: [] });
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const s = JSON.parse(read(fx.target, SETTINGS));
  const text = JSON.stringify(s);
  assert.ok(text.includes("smart-context.js\\\" --mine"), text);
  assert.ok(JSON.stringify(s.hooks.Stop).includes("smart-context.js"), text);
  assert.ok(text.includes("node my-guard.js"), text);
  assert.ok((s.hooks.PostToolUse || []).some((b) => b.matcher === "Edit" && JSON.stringify(b).includes("save-session-lint")), text);
  assert.ok(text.includes('"timeout":5'), text);
  assert.ok(!r.stdout.includes("has been taken out"), r.stdout);
});

test("C: a hook whose script the new release has switched on is not taken out", (t) => {
  const registry = { ...REGISTRY, hooks: REGISTRY.hooks.map((h) => (h.id === "smart-context" ? { ...h, enabled: true } : h)) };
  const fx = product(t, { registry, checks: [] });
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(runs(fx.target, SETTINGS, "smart-context"));
  assert.doesNotMatch(r.stdout, lineOf("smart-context"));
});

test("C: a project with the settings layer: this rule takes nothing out", (t) => {
  const fx = product(t, { layer: true, checks: [] });
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(runs(fx.target, SETTINGS, "smart-context"));
  assert.ok(!r.stdout.includes("has been taken out"), r.stdout);
});

const C_SMART = exec("smart-context");
const C_SAVE = exec("save-session-lint");
const C_GUARD = exec("path-guard");
const block = (matcher, ...hooks) => ({ matcher, hooks });
const carried = () => ({
  UserPromptSubmit: [block("", C_SMART)],
  PostToolUse: [block("Edit|Write", C_SAVE, C_GUARD)],
});

const HEAD_TEXT = [
  "{",
  '\t"env": {"MINE":"1",   "OTHER": "a\\u0062"},',
  '\t"permissions": {',
  '\t\t"allow": ["Bash(ls *)","Bash(node scripts/hooks/smart-context.js)"],',
  '\t\t"deny":  [ "Read(./.env)" ],',
  '\t\t"ask": ["Bash(git push *)"]',
  "\t},",
  '\t"hooks": ',
].join("\n");
const TAIL_TEXT = ',\n\t"model":   "mine"\n}\n';
const localText = (hooks) => HEAD_TEXT + JSON.stringify(hooks) + TAIL_TEXT;

function compiledWith(hooks) {
  const out = JSON.parse(JSON.stringify(DEFAULTS));
  for (const [event, blocks] of Object.entries(hooks)) out.hooks[event] = [...(out.hooks[event] || []), ...blocks];
  return out;
}

const copied = (t, hooks, extra = {}) => product(t, { settings: compiledWith(hooks), local: localText(hooks), layer: true, ...extra });

const COMMITTED = { outcome: "committed", rollback: null };

function record(target, { from = "2.1.0", to = "2.0.0", settings = earlySettings(), local = null, header, stamp = "2026-01-01T00-00-00-000Z", result = COMMITTED, existed } = {}) {
  const dir = `.mc/transactions/${stamp}-mc-update-t`;
  write(target, `${dir}/header.json`, header !== undefined ? header : json({ fromVersion: from, toVersion: to }));
  if (result !== null) write(target, `${dir}/result.json`, typeof result === "string" ? result : json(result));
  write(target, `${dir}/settings-before/settings.json`, json(settings));
  if (local !== null) write(target, `${dir}/backup-meta/${LOCAL}`, json(local));
  write(target, `${dir}/snapshot.json`, json({
    entries: [],
    metadata: [{ dest: LOCAL, existed_pre_apply: existed ? existed.value : local !== null, backup_path: local !== null ? `backup-meta/${LOCAL}` : null }],
  }));
}

const localLine = (name) =>
  new RegExp(`${name} has been taken out of \\.claude/settings\\.local\\.json, where an earlier update had copied it; the file as it was is in (\\.mc-backup/\\S+)\\.(?=\\r?$)`, "m");
const localHooks = (root) => JSON.parse(read(root, LOCAL)).hooks || {};
const inLocal = (root, script) => JSON.stringify(localHooks(root)).includes(`${script}.js`);
const NAMES = ["smart-context", "save-session-lint", "path-guard"];

function updated(fx) {
  const r = update(fx);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  return r;
}

test("D: a carried hook goes; permissions, env and other keys keep their text byte for byte; the old file is saved", (t) => {
  const fx = copied(t, { UserPromptSubmit: [block("", C_SMART)] });
  const before = read(fx.target, LOCAL);
  const r = updated(fx);
  assert.ok(!inLocal(fx.target, "smart-context"), read(fx.target, LOCAL));
  const after = read(fx.target, LOCAL);
  assert.ok(after.startsWith(HEAD_TEXT), after);
  assert.ok(after.endsWith(TAIL_TEXT), after);
  const found = localLine("smart-context").exec(r.stdout);
  assert.ok(found, r.stdout);
  assert.strictEqual(read(fx.target, found[1]), before);
});

for (const layer of [true, false]) {
  test(`D: the three forms are out, saved and named, and all checks pass (${layer ? "with" : "without"} the settings layer)`, (t) => {
    const fx = copied(t, carried(), { layer });
    const before = read(fx.target, LOCAL);
    const r = updated(fx);
    assert.match(r.stdout, /Post-update checks: 2 passed, 0 failed/);
    for (const name of NAMES) {
      const found = localLine(name).exec(r.stdout);
      assert.ok(found, r.stdout);
      assert.strictEqual(read(fx.target, found[1]), before);
    }
    assert.ok(!runs(fx.target, SETTINGS, "smart-context") && !runs(fx.target, SETTINGS, "save-session-lint"), read(fx.target, SETTINGS));
    assert.ok(!at(fx.target, SETTINGS, "PostToolUse").includes("path-guard"), read(fx.target, SETTINGS));
    assert.deepStrictEqual(localHooks(fx.target), {});
  });
}

test("D: a record of the update that holds the hook, with no local file before it: taken out", (t) => {
  const fx = copied(t, carried());
  record(fx.target);
  const r = updated(fx);
  for (const name of NAMES) assert.match(r.stdout, localLine(name));
});

test("D: a record that does not hold the hook: it stays", (t) => {
  const fx = copied(t, carried(), { checks: [] });
  record(fx.target, { from: "2.3.0", settings: { hooks: { UserPromptSubmit: [block("", SMART)] } } });
  const r = updated(fx);
  assert.match(r.stdout, localLine("smart-context"));
  assert.ok(inLocal(fx.target, "save-session-lint") && inLocal(fx.target, "path-guard"), read(fx.target, LOCAL));
  assert.doesNotMatch(r.stdout, localLine("save-session-lint"));
});

test("D: a record that shows the hook was in the local file before that update: it stays", (t) => {
  const fx = copied(t, carried(), { checks: [] });
  record(fx.target, { from: "2.3.1", local: { hooks: { PostToolUse: [block("Edit|Write", SAVE)] } } });
  record(fx.target, { from: "2.3.1", stamp: "2026-01-02T00-00-00-000Z" });
  const r = updated(fx);
  assert.match(r.stdout, localLine("smart-context"));
  assert.ok(inLocal(fx.target, "save-session-lint"), read(fx.target, LOCAL));
  assert.doesNotMatch(r.stdout, localLine("save-session-lint"));
});

test("D: a record of an update from another release does not count: the form decides", (t) => {
  const fx = copied(t, carried());
  record(fx.target, { from: "2.4.0", settings: {} });
  const r = updated(fx);
  for (const name of NAMES) assert.match(r.stdout, localLine(name));
});

test("D: a record that cannot be read: the entry stays", (t) => {
  const control = copied(t, carried());
  record(control.target);
  assert.match(updated(control).stdout, localLine("smart-context"));
  const tx = ".mc/transactions/2026-01-01T00-00-00-000Z-mc-update-t";
  for (const broken of ["header.json", "result.json", "settings-before/settings.json", "snapshot.json", `backup-meta/${LOCAL}`]) {
    const fx = copied(t, carried(), { checks: [] });
    record(fx.target, { local: {} });
    write(fx.target, `${tx}/${broken}`, "{ not json");
    const before = read(fx.target, LOCAL);
    const r = updated(fx);
    assert.strictEqual(read(fx.target, LOCAL), before, broken);
    assert.ok(!r.stdout.includes("has been taken out"), r.stdout);
  }
});

test("D: the person's own hook, another matcher, another argument or an extra key: each stays", (t) => {
  const own = { type: "command", command: "node", args: ["my-guard.js"] };
  const otherArg = { ...C_SAVE, args: [...C_SAVE.args, "--mine"] };
  const extra = { ...C_GUARD, timeout: 5 };
  const hooks = {
    UserPromptSubmit: [block("", C_SMART, own)],
    PostToolUse: [block("Edit", C_SAVE, C_GUARD), block("Edit|Write", otherArg, extra)],
  };
  const fx = copied(t, hooks, { checks: [] });
  const r = updated(fx);
  assert.match(r.stdout, localLine("smart-context"));
  assert.deepStrictEqual(localHooks(fx.target), {
    UserPromptSubmit: [block("", own)],
    PostToolUse: [block("Edit", C_SAVE, C_GUARD), block("Edit|Write", otherArg, extra)],
  });
  assert.ok(read(fx.target, LOCAL).startsWith(HEAD_TEXT));
});

test("D: the new release runs that script at that event: the entry stays", (t) => {
  const registry = { ...REGISTRY, hooks: REGISTRY.hooks.map((h) => (h.id === "smart-context" ? { ...h, enabled: true } : h)) };
  const fx = copied(t, carried(), { registry, checks: [] });
  const r = updated(fx);
  assert.match(r.stdout, localLine("save-session-lint"));
  assert.ok(inLocal(fx.target, "smart-context"), read(fx.target, LOCAL));
  assert.doesNotMatch(r.stdout, localLine("smart-context"));
});

test("D: no copy can be saved: nothing is taken out, and one warning says so", (t) => {
  const fx = copied(t, carried(), { checks: [] });
  write(fx.target, ".mc-backup", "a file where the folder would go\n");
  const before = read(fx.target, LOCAL);
  const r = update(fx);
  assert.strictEqual(read(fx.target, LOCAL), before, r.stdout + r.stderr);
  const said = r.stdout.split(/\r?\n/).filter((l) => /no copy of \.claude\/settings\.local\.json could be saved/.test(l));
  assert.strictEqual(said.length, 1, r.stdout + r.stderr);
  assert.ok(!r.stdout.includes("has been taken out"), r.stdout);
});

test("D: an unreadable local file is not touched", (t) => {
  const control = copied(t, carried(), { layer: false, checks: [] });
  assert.match(updated(control).stdout, localLine("smart-context"));
  const broken = localText(carried()) + "}";
  const fx = product(t, { settings: compiledWith({}), local: broken, checks: [] });
  const r = update(fx);
  assert.strictEqual(read(fx.target, LOCAL), broken, r.stdout + r.stderr);
  assert.ok(!r.stdout.includes("has been taken out"), r.stdout);
});

test("D: a byte-order mark and CRLF line ends stay", (t) => {
  const text = "\ufeff" + localText(carried()).replace(/\n/g, "\r\n");
  const fx = product(t, { settings: compiledWith(carried()), local: text, layer: true });
  updated(fx);
  const after = read(fx.target, LOCAL);
  assert.ok(after.startsWith("\ufeff" + HEAD_TEXT.replace(/\n/g, "\r\n")), after);
  assert.ok(after.endsWith(TAIL_TEXT.replace(/\n/g, "\r\n")), after);
  assert.deepStrictEqual(JSON.parse(after.slice(1)).hooks, {});
});

test("D: a linked local file is not touched", (t) => {
  const fx = copied(t, carried(), { checks: [] });
  const real = path.join(fx.target, "mine.json");
  fs.renameSync(path.join(fx.target, LOCAL), real);
  try {
    fs.symlinkSync(real, path.join(fx.target, LOCAL), "file");
  } catch (err) {
    return t.skip(`no file links here (${err.code})`);
  }
  const before = read(fx.target, "mine.json");
  const r = update(fx);
  assert.strictEqual(read(fx.target, "mine.json"), before, r.stdout + r.stderr);
  assert.ok(fs.lstatSync(path.join(fx.target, LOCAL)).isSymbolicLink());
  assert.ok(!r.stdout.includes("has been taken out"), r.stdout);
});

test("D: a second update changes nothing", (t) => {
  const fx = copied(t, carried());
  updated(fx);
  const local = read(fx.target, LOCAL);
  assert.ok(!inLocal(fx.target, "save-session-lint"), local);
  const second = updated(fx);
  assert.strictEqual(read(fx.target, LOCAL), local);
  assert.ok(!second.stdout.includes("has been taken out"), second.stdout);
});

function stays(fx, label) {
  const before = read(fx.target, LOCAL);
  const r = updated(fx);
  assert.strictEqual(read(fx.target, LOCAL), before, label);
  assert.ok(!r.stdout.includes("has been taken out"), label + r.stdout);
}

test("E1: existed_pre_apply that is not a boolean: the record cannot be read, the entry stays", (t) => {
  for (const value of [undefined, null, "false", "", 0, 1]) {
    const fx = copied(t, carried(), { checks: [] });
    record(fx.target, { existed: { value } });
    stays(fx, `existed_pre_apply=${JSON.stringify(value)}`);
  }
});

test("E1: no local file before, yet a saved copy of one: the record contradicts itself, the entry stays", (t) => {
  const fx = copied(t, carried(), { checks: [] });
  record(fx.target, { local: {}, existed: { value: false } });
  stays(fx, "existed_pre_apply false with a backup_path");
});

test("E1: an outcome no update or rollback writes: the record cannot be read, the entry stays", (t) => {
  for (const outcome of ["unknown", "", "Committed", "committedish"]) {
    const fx = copied(t, carried(), { checks: [] });
    record(fx.target, { result: { outcome } });
    stays(fx, JSON.stringify(outcome));
  }
});

test("E2: two updates that count, and one does not hold the hook: it stays", (t) => {
  const fx = copied(t, carried(), { checks: [] });
  record(fx.target);
  record(fx.target, { settings: {}, stamp: "2026-01-02T00-00-00-000Z" });
  stays(fx, "one of two records lacks it");
});

const NOT_EVIDENCE = {
  abandoned: { result: null },
  "rolled back": { result: { outcome: "rolled-back", rollback: {} } },
  "partly rolled back": { result: { outcome: "rollback-partial", rollback: {} } },
  "to 2.9.0": { to: "2.9.0" },
  "to 3.0.0": { to: "3.0.0" },
};

test("E2: an abandoned, rolled back or 2.9.0 record does not count as a record: the form decides", (t) => {
  for (const [label, extra] of Object.entries(NOT_EVIDENCE)) {
    const fx = copied(t, carried());
    record(fx.target, { settings: {}, ...extra });
    const r = updated(fx);
    for (const name of NAMES) assert.match(r.stdout, localLine(name), label);
  }
});

test("E2: such a record is no evidence beside one that counts and does not hold the hook", (t) => {
  for (const [label, extra] of Object.entries(NOT_EVIDENCE)) {
    const fx = copied(t, carried(), { checks: [] });
    record(fx.target, { settings: {} });
    record(fx.target, { stamp: "2026-01-02T00-00-00-000Z", ...extra });
    stays(fx, label);
  }
});

test("E2: committed with post-check warnings or without a transaction is evidence", (t) => {
  for (const outcome of ["committed", "committed-with-postcheck-warnings", "committed-no-transaction"]) {
    const fx = copied(t, carried(), { checks: [] });
    record(fx.target, { settings: {}, result: { outcome, rollback: null } });
    stays(fx, outcome);
  }
});

test("E2: a header or result that cannot be read: nothing is touched", (t) => {
  for (const extra of [{ result: "{ not json" }, { result: {} }, { header: json({ fromVersion: "2.1.0" }) }, { header: json({ fromVersion: "2.1.0", toVersion: "soon" }) }]) {
    const fx = copied(t, carried(), { checks: [] });
    record(fx.target, extra);
    stays(fx, JSON.stringify(extra));
  }
});

test("E2: the running update's own transaction is never evidence", (t) => {
  const fx = copied(t, carried(), { from: "2.1.0" });
  const r = updated(fx);
  for (const name of NAMES) assert.match(r.stdout, localLine(name));
});

function failCompileInput(t) {
  const file = path.join(tmp(t, "mc-early-pre-"), "fail.js");
  fs.writeFileSync(file, `const fs = require("fs");
const write = fs.writeFileSync;
fs.writeFileSync = function (f, ...rest) {
  if (/settings\\.own[^\\\\/]*\\.json$/.test(String(f))) throw new Error("EACCES: refused by the test");
  return write.call(this, f, ...rest);
};
`);
  return file;
}

function projectFiles(root, rel = "", out = {}) {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const next = rel ? `${rel}/${e.name}` : e.name;
    if (next === ".mc" || next === ".mc-backup" || next === ".claude/project/events") continue;
    if (e.isDirectory()) projectFiles(root, next, out);
    else out[next] = read(root, next);
  }
  return out;
}

for (const [label, blocked, said] of [
  ["no copy can be saved", true, /a copy of \.claude\/settings\.json could not be saved \(.+\), so nothing was changed\. Run the update again/],
  ["the copy without them cannot be written", false, /the copy of \.claude\/settings\.json without the old hooks could not be written \(.+\), so nothing was changed\. Run the update again/],
]) {
  for (const extra of [[], ["--no-transaction"]]) {
    test(`E3: ${label}: the update stops and no file of the project changes ${extra.join(" ")}`, (t) => {
      const fx = product(t, { checks: [] });
      if (blocked) write(fx.target, ".mc-backup", "a file where the folder would go\n");
      const before = projectFiles(fx.target);
      const r = update(fx, { preload: blocked ? null : failCompileInput(t), extra });
      assert.notStrictEqual(r.status, 0, r.stdout + r.stderr);
      assert.deepStrictEqual(projectFiles(fx.target), before);
      const lines = (r.stdout + r.stderr).split(/\r?\n/).filter((l) => said.test(l));
      assert.strictEqual(lines.length, 1, r.stdout + r.stderr);
    });
  }
}

test("E4: the compile's input cannot be written: the local file stays as it was, one warning", (t) => {
  const fx = copied(t, carried(), { checks: [] });
  const before = read(fx.target, LOCAL);
  const r = update(fx, { preload: failCompileInput(t) });
  assert.strictEqual(read(fx.target, LOCAL), before, r.stdout + r.stderr);
  const said = r.stdout.split(/\r?\n/).filter((l) => /could not be written \(.*refused by the test/.test(l));
  assert.strictEqual(said.length, 1, r.stdout + r.stderr);
  assert.ok(!r.stdout.includes("has been taken out"), r.stdout);
});

test("E6: an early install updated twice by the documented command, preflight and postflight on", (t) => {
  const fx = product(t, { from: "2.0.0" });
  fs.cpSync(path.join(ROOT, "scripts"), path.join(fx.source, "scripts"), { recursive: true, force: false, errorOnExist: false });
  const gate = fs.readFileSync(path.join(ROOT, "scripts", "checks", "mc-structure-parity.js"), "utf8");
  for (const [, dir] of /REQUIRED_DIRS = \[([^\]]*)\]/.exec(gate)[1].matchAll(/"([^"]+)"/g)) fs.mkdirSync(path.join(fx.target, dir), { recursive: true });
  write(fx.target, ".claude/project/memory/learnings.jsonl", "");
  const documented = () => {
    const env = { ...process.env };
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
    env[pathKey] = CLAUDE_STUB + path.delimiter + (env[pathKey] || "");
    delete env.CLAUDE_PROJECT_DIR;
    for (const k of Object.keys(env)) if (/EVENTS_FILE/.test(k)) delete env[k];
    const script = path.join(fx.source, "scripts", "mc", "update.js");
    return spawnSync(process.execPath, [script, "--to", "2.0.1", "--target", ".", "--apply"], { cwd: fx.target, env, encoding: "utf8", timeout: 180000 });
  };
  const first = documented();
  assert.strictEqual(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /Preflight: 10\/10 GREEN/);
  assert.match(first.stdout, /Postflight: /);  for (const name of NAMES) assert.match(first.stdout, lineOf(name));
  const settings = read(fx.target, SETTINGS);
  const second = documented();
  assert.strictEqual(second.status, 0, second.stdout + second.stderr);
  const unstamped = (text) => text.replace(/"_compiledAt": "[^"]*"/, "");
  assert.strictEqual(unstamped(read(fx.target, SETTINGS)), unstamped(settings));
  assert.ok(!second.stdout.includes("has been taken out"), second.stdout);
});

test("E5: a customized entry beside the original does not hide the report line; two originals make one line", (t) => {
  const settings = { hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [SAVE, SAVE, { ...SAVE, timeout: 5 }] }] } };
  const fx = product(t, { settings, checks: [] });
  const r = updated(fx);
  assert.ok(read(fx.target, SETTINGS).includes('"timeout": 5'), read(fx.target, SETTINGS));
  assert.strictEqual(r.stdout.split(/\r?\n/).filter((l) => l.includes("save-session-lint has been taken out")).length, 1, r.stdout);
});
