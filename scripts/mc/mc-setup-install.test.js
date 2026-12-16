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
  assert.ok(!fs.existsSync(path.join(p.dir, ".claude", "framework-installed.json")), "no install record");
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
