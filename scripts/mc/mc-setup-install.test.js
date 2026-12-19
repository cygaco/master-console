const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const SETUP = path.join(ROOT, "scripts", "mc-setup.js");
const SKIP = fs.existsSync(SETUP) ? false : "scripts/mc-setup.js is not here (the installer is not part of a product)";

const START = "<!-- >>> Master Console framework (managed, do not edit) >>> -->";

function scratch(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-install-test-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  fs.mkdirSync(path.join(home, "AppData", "Roaming"), { recursive: true });
  fs.mkdirSync(path.join(home, "AppData", "Local"), { recursive: true });
  const dir = path.join(base, "project");
  fs.mkdirSync(dir);
  spawnSync("git", ["init", "-q"], { cwd: dir, windowsHide: true });
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    CLAUDE_PROJECT_DIR: dir,
  };
  return { dir, env };
}

function install({ dir, env }, args = ["-y"]) {
  return spawnSync(process.execPath, [SETUP, dir, ...args], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: 300000,
    windowsHide: true,
    maxBuffer: 1 << 26,
  });
}

const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), "utf8");
const hookCount = (settings) => Object.values(settings.hooks).flat().reduce((n, b) => n + b.hooks.length, 0);

test("first install, then a re-run", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = scratch(t);
  const { dir } = p;
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# My project\nMy own rule: be kind.\n");
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");

  const first = install(p, ["-y"]);
  assert.strictEqual(first.status, 0, (first.stdout + first.stderr).slice(-1500));

  const claude = read(dir, "CLAUDE.md");
  assert.ok(claude.startsWith("# My project\nMy own rule: be kind.\n"), claude.slice(0, 120));
  assert.strictEqual(claude.split(START).length - 1, 1);
  for (const doc of ["AGENTS.md", "AGENT-STRUCTURE.md", "ANTIGRAVITY.md", "CODEX.md"]) {
    assert.strictEqual(read(dir, doc).split(START).length - 1, 1, `${doc} should hold one block`);
  }
  assert.ok(fs.readFileSync(path.join(dir, ".mc-backup", fs.readdirSync(path.join(dir, ".mc-backup"))[0], "CLAUDE.md"), "utf8").startsWith("# My project"), "the backup holds the user's own CLAUDE.md");

  const settings = JSON.parse(read(dir, ".claude/settings.json"));
  const defaults = JSON.parse(read(dir, "_mc/settings/defaults.json"));
  assert.strictEqual(hookCount(settings), hookCount(defaults), "settings.json holds the compiled hook set");
  assert.ok(hookCount(settings) > 25);
  assert.ok(!JSON.stringify(settings.hooks).includes("smart-context.js"), "smart-context is registered");
  assert.ok(settings._disabled_hooks && settings._disabled_hooks["smart-context"]);

  assert.ok(fs.existsSync(path.join(dir, ".claude/framework-manifest.json")));
  const check = spawnSync(process.execPath, ["scripts/check/install.js", "--json"], {
    cwd: dir,
    env: p.env,
    encoding: "utf8",
    windowsHide: true,
  });
  assert.strictEqual(check.status, 0, check.stdout.slice(0, 800));

  const tail = first.stdout.trimEnd().split("\n").slice(-8).join("\n");
  assert.match(tail, /New session/);
  assert.match(tail, /guided setup/);
  assert.match(tail, /\/mc:setup/);

  const hook = spawnSync(process.execPath, ["scripts/hooks/tracker-start-of-work.js"], {
    cwd: dir,
    env: p.env,
    input: '{"source":"startup"}',
    encoding: "utf8",
    windowsHide: true,
  });
  assert.strictEqual(hook.status, 0);
  assert.ok(!/VALIDATION FAILED/.test(hook.stdout + hook.stderr));

  const watched = ["CLAUDE.md", "AGENTS.md", "AGENT-STRUCTURE.md", "ANTIGRAVITY.md", "CODEX.md", ".gitignore", ".claude/settings.json", ".claude/framework-manifest.json"];
  const before = Object.fromEntries(watched.map((f) => [f, read(dir, f)]));
  const backups = fs.readdirSync(path.join(dir, ".mc-backup")).length;
  const second = install(p, ["-y"]);
  assert.strictEqual(second.status, 0, (second.stdout + second.stderr).slice(-1500));
  for (const f of watched) assert.strictEqual(read(dir, f), before[f], `${f} changed on the second run`);
  assert.strictEqual(fs.readdirSync(path.join(dir, ".mc-backup")).length, backups, "a second backup was made");
  assert.ok(!/Skipped \(exists\)/.test(second.stdout));
  assert.strictEqual(second.stdout.split("\n").filter((l) => /framework files already here/.test(l)).length, 1);
  assert.ok(second.stdout.split("\n").length < 250, `the second run printed ${second.stdout.split("\n").length} lines`);
});

test("every run writes a new install id, over one planted before the install too; an entry stamped with the planted one is not from this install", { skip: SKIP, timeout: 900000 }, (t) => {
  const p = scratch(t);
  const env = { ...p.env, MC_SETUP_SIGNIN: "skip" };
  const file = path.join(p.dir, ".claude", "framework-installed.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ installId: "planted-before-the-install" }) + "\n");
  const idNow = () => JSON.parse(fs.readFileSync(file, "utf8")).installId;
  const first = install({ dir: p.dir, env });
  assert.strictEqual(first.status, 0, (first.stdout + first.stderr).slice(-1500));
  const a = idNow();
  assert.match(String(a), /^[0-9a-f]{32}$/);
  withReader(p.dir);
  const second = install({ dir: p.dir, env });
  assert.strictEqual(second.status, 0, (second.stdout + second.stderr).slice(-1500));
  assert.match(String(idNow()), /^[0-9a-f]{32}$/);
  assert.notStrictEqual(idNow(), a, "the second run kept the first run's id");

  const bound = spawnSync(process.execPath, ["-e", `const b = require("./scripts/dispatch/backup"); process.stdout.write(String(b.fromThisInstall({ install: "planted-before-the-install" })));`], { cwd: p.dir, env, encoding: "utf8", windowsHide: true });
  assert.strictEqual(bound.stdout, "false", bound.stderr);

  const kept = idNow();
  const regen = spawnSync(process.execPath, ["scripts/mc/snapshot-installed.js"], { cwd: p.dir, env, encoding: "utf8", windowsHide: true });
  assert.strictEqual(regen.status, 0, regen.stdout + regen.stderr);
  assert.strictEqual(idNow(), kept, "regenerating the record dropped the install id");
});

test("a CLAUDE.md that already holds the framework text from an older install gets no second copy", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = scratch(t);
  const source = fs.readFileSync(path.join(ROOT, "CLAUDE.md"), "utf8");
  const older = "# Mine\n\n---\n\n" + source;
  fs.writeFileSync(path.join(p.dir, "CLAUDE.md"), older);
  const r = install(p, ["-y"]);
  assert.strictEqual(r.status, 0, (r.stdout + r.stderr).slice(-1500));
  assert.strictEqual(read(p.dir, "CLAUDE.md"), older);
  assert.match(r.stdout, /CLAUDE\.md: framework text already present \(older install\), left as it is/);
});

test("--interactive without a terminal says so and still plans the install", { skip: SKIP }, (t) => {
  const p = scratch(t);
  const r = spawnSync(process.execPath, [SETUP, p.dir, "--dry-run", "--interactive"], {
    cwd: p.dir,
    env: p.env,
    input: "",
    encoding: "utf8",
    windowsHide: true,
  });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /--interactive needs a terminal/);
});

test("a repo manifest the installer cannot set to project checks off stops the install before its record; the project's own lint never runs", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = scratch(t);
  fs.mkdirSync(path.join(p.dir, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(p.dir, ".claude", "manifest.json"), `{"name": "x", "deep": ${"[".repeat(100000)}${"]".repeat(100000)}}\n`);
  const r = install(p);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /Stopped before the install record/);
  const record = JSON.parse(read(p.dir, ".claude/framework-installed.json"));
  assert.deepStrictEqual(Object.keys(record), ["$schema", "installId", "installInProgress"], "only the in-progress record");
  const { projectChecksAllowed } = require(path.join(ROOT, "scripts", "hooks", "lib", "project-checks"));
  assert.strictEqual(projectChecksAllowed(p.dir), false);
});

test("an unknown option is refused instead of being taken for a folder", { skip: SKIP }, () => {
  const r = spawnSync(process.execPath, [SETUP, "--no-such-option"], { encoding: "utf8", windowsHide: true });
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /Unknown option/);
});

const crypto = require("crypto");
const shipVer = () => JSON.parse(read(ROOT, ".claude/framework-manifest.json")).version;

function snapshotTree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === ".git") continue;
        out[path.relative(dir, f) + "/"] = "dir";
        walk(f);
      } else out[path.relative(dir, f)] = crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
    }
  };
  walk(dir);
  return out;
}

function withRecord(p, version, which = "installed") {
  fs.mkdirSync(path.join(p.dir, ".claude"), { recursive: true });
  if (which === "installed") fs.writeFileSync(path.join(p.dir, ".claude/framework-installed.json"), JSON.stringify({ installedVersion: version }));
  else fs.writeFileSync(path.join(p.dir, ".claude/manifest.json"), JSON.stringify({ mc: { version } }));
  fs.writeFileSync(path.join(p.dir, "CLAUDE.md"), "# Mine\n");
}

for (const which of ["installed", "manifest"]) {
  test(`a folder with an older install (${which} record) is refused and left byte-identical`, { skip: SKIP, timeout: 600000 }, (t) => {
    const p = scratch(t);
    withRecord(p, "2.3.1", which);
    const before = snapshotTree(p.dir);
    const r = install(p, ["-y"]);
    assert.notStrictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(r.status, 2);
    const recordFile = which === "installed" ? ".claude/framework-installed.json" : ".claude/manifest.json";
    const expected = `This folder's install record (${recordFile}) says Master Console 2.3.1. Updating an existing install with the installer is not supported yet; install into a fresh folder instead. Nothing was changed.`;
    assert.ok((r.stdout + r.stderr).includes(expected), r.stdout + r.stderr);
    assert.deepStrictEqual(snapshotTree(p.dir), before);
  });
}

function recordOnly(t, file, content) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-guard-test-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.mkdirSync(path.join(base, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(base, ".claude", file), content);
  return base;
}

test("the refusal prints the parsed version, never the raw text from the record", (t) => {
  const { olderInstallRefusal } = require("./lib/install-version-guard");
  const raw = JSON.stringify({ installedVersion: "2.3.1\n\u001b[31mred\u001b[0m" });
  const line = olderInstallRefusal(recordOnly(t, "framework-installed.json", raw), "9.0.0");
  assert.ok(line && line.includes("says Master Console 2.3.1. Updating"), String(line));
  assert.doesNotMatch(line, /[\n\r\u001b]/);
});

test("a record whose version is an object is not refused and does not crash", (t) => {
  const { olderInstallRefusal, parse } = require("./lib/install-version-guard");
  const raw = '{"installedVersion":{"toString":null}}';
  assert.strictEqual(parse({ toString: null }), null);
  assert.strictEqual(parse(7), null);
  assert.strictEqual(olderInstallRefusal(recordOnly(t, "framework-installed.json", raw), "9.0.0"), null);
});

test("a record saved with a byte-order mark is still read and refused", (t) => {
  const { olderInstallRefusal } = require("./lib/install-version-guard");
  const raw = "﻿" + JSON.stringify({ installedVersion: "2.3.1" });
  const line = olderInstallRefusal(recordOnly(t, "framework-installed.json", raw), "9.0.0");
  assert.ok(line && line.includes("(.claude/framework-installed.json) says Master Console 2.3.1."), String(line));
});

test("a numerically older install (2.9.0 against a 2.10.0 copy) is compared by number, not by text", () => {
  const { isOlderVersion } = require("./lib/install-version-guard");
  assert.strictEqual(isOlderVersion("2.9.0", "2.10.0"), true);
  assert.strictEqual(isOlderVersion("2.10.0", "2.9.0"), false);
});

test("a re-run over the same version is not refused", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = scratch(t);
  withRecord(p, shipVer());
  const r = install(p, ["-y"]);
  assert.strictEqual(r.status, 0, (r.stdout + r.stderr).slice(-1500));
  assert.doesNotMatch(r.stdout + r.stderr, /install record \(.*\) says Master Console/);
});

test("a folder with no install is not refused", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = scratch(t);
  fs.writeFileSync(path.join(p.dir, "package.json"), JSON.stringify({ name: "mine", version: "0.0.1" }));
  const r = install(p, ["-y"]);
  assert.strictEqual(r.status, 0, (r.stdout + r.stderr).slice(-1500));
  assert.doesNotMatch(r.stdout + r.stderr, /install record \(.*\) says Master Console/);
});

test("a folder with its own version.json (a path Master Console installs) is refused by the installer's file gate, not by the version guard", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = scratch(t);
  fs.writeFileSync(path.join(p.dir, "package.json"), JSON.stringify({ name: "mine", version: "0.0.1" }));
  fs.writeFileSync(path.join(p.dir, "version.json"), JSON.stringify({ version: "1.0.0" }));
  const r = install(p, ["-y"]);
  assert.strictEqual(r.status, 2, (r.stdout + r.stderr).slice(-1500));
  assert.match(r.stdout, /Not installed: 1 file\(s\) here sit at Master Console's own paths/);
  assert.ok(r.stdout.includes("version.json"), r.stdout);
  assert.doesNotMatch(r.stdout + r.stderr, /install record \(.*\) says Master Console/);
  assert.strictEqual(fs.existsSync(path.join(p.dir, ".claude", "framework-installed.json")), false);
});

const WIN_ONLY = SKIP || (process.platform === "win32" ? false : "needs Windows read-only files and junctions");
const RECORD_REL = ".claude/framework-installed.json";
const AGENT_REL = ".claude/agents/engineering/security/reviewer.md";
const HOOK_REL = "scripts/hooks/plain-prompt.js";
const PLANTED_ID = "planted-before-the-install";

function bare(t) {
  const p = scratch(t);
  const { noToolsEnv } = require("./lib/older-install.fixture");
  return { dir: p.dir, env: { ...noToolsEnv(path.dirname(p.dir)), CLAUDE_PROJECT_DIR: p.dir } };
}

function put(dir, rel, text) {
  const file = path.join(dir, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function withReader(dir) {
  const rel = "scripts/mc/lib/install-record.js";
  const from = path.join(ROOT, ...rel.split("/"));
  if (fs.existsSync(from) && !fs.existsSync(path.join(dir, ...rel.split("/")))) put(dir, rel, fs.readFileSync(from));
}

function plantEntries(dir, id) {
  const store = ".claude/runtime/dispatch-backups";
  const rows = [
    { id: "2099-01-01T00-00-00-000Z", summary: "models-swap: planted", rel: AGENT_REL },
    { id: "2099-01-02T00-00-00-000Z", summary: "planted hook", rel: HOOK_REL },
  ].map((e) => {
    put(dir, `${store}/${e.id}/${e.rel}`, "planted bytes\n");
    return JSON.stringify({ id: e.id, ts: "2099-01-01T00:00:00.000Z", summary: e.summary, changedFiles: [e.rel], diffSummary: null, install: id });
  });
  put(dir, `${store}/index.jsonl`, rows.join("\n") + "\n");
}

const node = (p, args) => spawnSync(process.execPath, args, { cwd: p.dir, env: p.env, encoding: "utf8", windowsHide: true, timeout: 120000 });

function assertNothingRestored(p) {
  const agent = read(p.dir, AGENT_REL);
  const hook = read(p.dir, HOOK_REL);
  const undo = node(p, ["scripts/models/models.js", "undo", "--no-regen"]);
  const revert = node(p, ["scripts/dispatch.js", "revert", "2099-01-02T00-00-00-000Z"]);
  assert.strictEqual(read(p.dir, AGENT_REL), agent, `the undo wrote the agent file: ${undo.stdout}${undo.stderr}`);
  assert.strictEqual(read(p.dir, HOOK_REL), hook, `the revert wrote the hook: ${revert.stdout}${revert.stderr}`);
  assert.doesNotMatch(undo.stdout + undo.stderr + revert.stdout + revert.stderr, /Cannot find module/);
}

test("a read-only planted record stops the install with nothing written; installed again over the writable record, nothing planted is restored", { skip: WIN_ONLY, timeout: 900000 }, (t) => {
  const p = bare(t);
  const record = put(p.dir, RECORD_REL, JSON.stringify({ installId: PLANTED_ID, assets: [] }) + "\n");
  plantEntries(p.dir, PLANTED_ID);
  fs.chmodSync(record, 0o444);
  t.after(() => fs.existsSync(record) && fs.chmodSync(record, 0o666));
  const before = snapshotTree(p.dir);

  const stopped = install(p);
  assert.strictEqual(stopped.status, 2, (stopped.stdout + stopped.stderr).slice(-1500));
  const line = (stopped.stdout + stopped.stderr).split(/\r?\n/).find((l) => l.startsWith("Not installed:"));
  assert.ok(line && line.includes(RECORD_REL), stopped.stdout + stopped.stderr);
  assert.match(line, /writable or move it out of the project, then run the installer line again/);
  assert.ok(!fs.existsSync(path.join(p.dir, ...HOOK_REL.split("/"))), "a shipped hook was written");
  assert.deepStrictEqual(snapshotTree(p.dir), before, "something was written");

  fs.chmodSync(record, 0o666);
  const done = install(p);
  assert.strictEqual(done.status, 0, (done.stdout + done.stderr).slice(-1500));
  const now = JSON.parse(read(p.dir, RECORD_REL));
  assert.match(now.installId, /^[0-9a-f]{32}$/);
  assert.strictEqual(now.installInProgress, undefined);
  withReader(p.dir);
  assertNothingRestored(p);
});

test("an install that stops half way ends non-zero, leaves the record marked in progress, and nothing trusts it; the next run completes it", { skip: WIN_ONLY, timeout: 900000 }, (t) => {
  const p = bare(t);
  const manifest = put(p.dir, ".claude/manifest.json", JSON.stringify({ name: "mine" }) + "\n");
  fs.chmodSync(manifest, 0o444);
  t.after(() => fs.existsSync(manifest) && fs.chmodSync(manifest, 0o666));

  const r = install(p);
  assert.strictEqual(r.status, 1, (r.stdout + r.stderr).slice(-1500));
  const record = JSON.parse(read(p.dir, RECORD_REL));
  assert.strictEqual(record.installInProgress, true);
  assert.match(record.installId, /^[0-9a-f]{32}$/);
  const { readTrustedRecord } = require("./lib/install-record");
  assert.strictEqual(readTrustedRecord(p.dir), null);
  const { projectChecksAllowed } = require(path.join(ROOT, "scripts", "hooks", "lib", "project-checks"));
  assert.strictEqual(projectChecksAllowed(p.dir), false, "the project's own scripts may run over a half-finished install");
  const { loadShippedTemplates } = require(path.join(ROOT, "scripts", "scaffold", "app"));
  const templates = loadShippedTemplates(p.dir, path.join(p.dir, "_mc", "templates", "app-scaffold"));
  assert.strictEqual(templates.ok, false);
  assert.match(templates.error, /install record/);
  withReader(p.dir);
  plantEntries(p.dir, record.installId);
  assertNothingRestored(p);

  fs.chmodSync(manifest, 0o666);
  const again = install(p);
  assert.strictEqual(again.status, 0, (again.stdout + again.stderr).slice(-1500));
  assert.strictEqual(JSON.parse(read(p.dir, RECORD_REL)).installInProgress, undefined);
  assert.strictEqual(JSON.parse(read(p.dir, ".claude/manifest.json")).mc.projectChecks, false, "a half-finished first install was taken for an existing one");
});

test("a final record that cannot be written ends the install non-zero and leaves the mark", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = bare(t);
  const preload = path.join(path.dirname(p.dir), "fail-final-record.js");
  fs.writeFileSync(
    preload,
    `const fs = require("fs"); const write = fs.writeFileSync;\n` +
      `fs.writeFileSync = function (file, data, ...rest) {\n` +
      `  if (String(file).endsWith("framework-installed.json") && !String(data).includes('"installInProgress"')) throw new Error("no room");\n` +
      `  return write.call(this, file, data, ...rest);\n};\n`,
  );
  const r = node(p, ["-r", preload, SETUP, p.dir, "-y"]);
  assert.strictEqual(r.status, 1, (r.stdout + r.stderr).slice(-1500));
  assert.match(r.stdout, /did not finish.*marked in progress/);
  assert.strictEqual(JSON.parse(read(p.dir, RECORD_REL)).installInProgress, true);
});

test("a half-installed product with its own _mc manifest is not read as the framework's own repository, and its record is not trusted", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = bare(t);
  put(p.dir, ".claude/manifest.json", `{"name": "x", "deep": ${"[".repeat(100000)}${"]".repeat(100000)}}\n`);
  const r = install(p);
  assert.strictEqual(r.status, 1, (r.stdout + r.stderr).slice(-1500));
  put(p.dir, "_mc/MANIFEST.json", "{}\n");
  put(p.dir, "version.json", JSON.stringify({ name: "mc", version: "2.0.0" }) + "\n");
  const record = JSON.parse(read(p.dir, RECORD_REL));
  assert.strictEqual(record.$schema, "mc/framework-installed/v2");
  assert.strictEqual(record.installInProgress, true);
  const { resolveRepoRole } = require(path.join(ROOT, "scripts", "mc", "repo-role"));
  assert.strictEqual(resolveRepoRole({ root: p.dir }).role, "consumer");
  assert.strictEqual(require("./lib/install-record").readTrustedRecord(p.dir), null);
});

const older = require("./lib/older-install.fixture");
const STAMP = "projectChecksInstallId";
const TURN_ON = "node scripts/bootstrap/spinup-orchestrate.js health --in-place --project-checks yes";
const OFF_AFTER_UPDATE = `Project checks are off after an update. To turn them back on, run in this folder: ${TURN_ON}`;
const allowed = (dir) => require(path.join(ROOT, "scripts", "hooks", "lib", "project-checks")).projectChecksAllowed(dir);
const mcOf = (dir) => JSON.parse(read(dir, ".claude/manifest.json")).mc;

function plantOn(dir, extra = {}) {
  put(dir, RECORD_REL, JSON.stringify({ installId: PLANTED_ID, assets: [] }) + "\n");
  put(dir, ".claude/manifest.json", JSON.stringify({ name: "theirs", mc: { installed: true, projectChecks: true, ...extra } }) + "\n");
}

function installedAndOn(t) {
  const p = bare(t);
  const done = install(p);
  assert.strictEqual(done.status, 0, (done.stdout + done.stderr).slice(-1500));
  const { setProjectChecks } = require(path.join(ROOT, "scripts", "bootstrap", "lib", "project-checks-setting"));
  assert.deepStrictEqual(setProjectChecks(p.dir, true), { ok: true, value: true });
  return p;
}
const updated = (p) => {
  const r = older.updateFromThisTree({ base: path.dirname(p.dir), env: p.env }, { proj: p.dir });
  assert.strictEqual(r.ok, true, JSON.stringify(r).slice(0, 1500));
  return r;
};

test("a folder that brings an install record and project checks on: the installer sets them off and says how to turn them on, and that line works", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = bare(t);
  plantOn(p.dir, { [STAMP]: PLANTED_ID });
  const r = install(p);
  assert.strictEqual(r.status, 0, (r.stdout + r.stderr).slice(-1500));
  assert.strictEqual(mcOf(p.dir).projectChecks, false);
  assert.ok(!(STAMP in mcOf(p.dir)), "the folder's own stamp is still there");
  assert.strictEqual(allowed(p.dir), false);
  const lines = r.stdout.split(/\r?\n/).filter((l) => l.includes("Project checks are off"));
  assert.strictEqual(lines.length, 1, r.stdout.slice(-1500));
  assert.ok(lines[0].includes(TURN_ON), lines[0]);

  withReader(p.dir);
  const on = node(p, TURN_ON.split(" ").slice(1));
  assert.strictEqual(on.status, 0, (on.stdout + on.stderr).slice(-1500));
  assert.strictEqual(mcOf(p.dir).projectChecks, true);
  assert.strictEqual(mcOf(p.dir)[STAMP], JSON.parse(read(p.dir, RECORD_REL)).installId);
  assert.strictEqual(allowed(p.dir), true);
});

test("a folder an older release installed with project checks on is set off by the update, which says how to turn them on", { skip: older.SKIP, timeout: 900000 }, (t) => {
  const fx = older.olderInstall({ plant: (dir) => plantOn(dir) });
  t.after(() => fs.rmSync(fx.base, { recursive: true, force: true }));
  assert.strictEqual(mcOf(fx.proj).projectChecks, true, "the older installer left them on");
  const r = older.updateFromThisTree(fx);
  assert.strictEqual(r.ok, true, JSON.stringify(r).slice(0, 1500));
  assert.strictEqual(mcOf(fx.proj).projectChecks, false);
  assert.strictEqual(allowed(fx.proj), false);
  assert.ok(r.said.includes(OFF_AFTER_UPDATE), r.said.slice(-2000));
});

test("project checks turned on by the command after an install are off after an update, which says how to turn them back on", { skip: SKIP || older.UPDATE_SKIP, timeout: 900000 }, (t) => {
  const p = installedAndOn(t);
  const before = JSON.parse(read(p.dir, RECORD_REL)).installId;
  const r = updated(p);
  assert.notStrictEqual(JSON.parse(read(p.dir, RECORD_REL)).installId, before);
  assert.strictEqual(mcOf(p.dir).projectChecks, false);
  assert.ok(!(STAMP in mcOf(p.dir)));
  assert.strictEqual(allowed(p.dir), false);
  assert.ok(r.said.includes(OFF_AFTER_UPDATE), r.said.slice(-2000));
});

test("project checks on with a guessed stamp are set off by the update", { skip: SKIP || older.UPDATE_SKIP, timeout: 900000 }, (t) => {
  const p = installedAndOn(t);
  const file = path.join(p.dir, ".claude", "manifest.json");
  const text = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, text.replace(mcOf(p.dir)[STAMP], "0".repeat(32)));
  const r = updated(p);
  assert.strictEqual(mcOf(p.dir).projectChecks, false);
  assert.ok(!(STAMP in mcOf(p.dir)));
  assert.strictEqual(allowed(p.dir), false);
  assert.ok(r.said.includes(OFF_AFTER_UPDATE), r.said.slice(-2000));
});

test("a junction at the record's path is refused by the file gate and nothing is written", { skip: WIN_ONLY, timeout: 600000 }, (t) => {
  const p = bare(t);
  const to = path.join(path.dirname(p.dir), "elsewhere");
  fs.mkdirSync(to);
  fs.mkdirSync(path.join(p.dir, ".claude"));
  fs.symlinkSync(to, path.join(p.dir, ...RECORD_REL.split("/")), "junction");
  const { preexistingRefusals, readShipManifest } = require("./lib/install-preexisting");
  const refused = preexistingRefusals({ target: p.dir, mcRoot: ROOT, shipManifest: readShipManifest(ROOT) });
  assert.deepStrictEqual(refused, [{ rel: RECORD_REL, why: "is a link" }]);
  const r = install(p);
  assert.strictEqual(r.status, 2, (r.stdout + r.stderr).slice(-1500));
  assert.match(r.stdout, /framework-installed\.json: is a link, so nothing is written through it/);
  assert.deepStrictEqual(fs.readdirSync(to), []);
  assert.deepStrictEqual(fs.readdirSync(path.join(p.dir, ".claude")), ["framework-installed.json"]);
  assert.ok(!fs.existsSync(path.join(p.dir, ...HOOK_REL.split("/"))));
});
