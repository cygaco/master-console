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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-backup-test-"));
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
  return spawnSync(process.execPath, [SETUP, dir, ...args, "--skip-manifest-check"], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: 300000,
    windowsHide: true,
    maxBuffer: 1 << 26,
  });
}

const backups = (dir) => {
  const root = path.join(dir, ".mc-backup");
  return fs.existsSync(root) ? fs.readdirSync(root).sort() : [];
};
const manifestOf = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, ".mc-backup", name, "BACKUP_MANIFEST.json"), "utf8"));

test("the first backup is marked pre-install, a later re-run's is not", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = scratch(t);
  fs.writeFileSync(path.join(p.dir, "CLAUDE.md"), "# Mine\nMy own rule.\n");
  assert.strictEqual(install(p).status, 0);
  const file = path.join(p.dir, "CLAUDE.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(START, START + "\nstale line"));
  assert.strictEqual(install(p).status, 0);
  const all = backups(p.dir);
  assert.strictEqual(all.length, 2, all.join(","));
  assert.strictEqual(manifestOf(p.dir, all[0]).pre_install, true);
  assert.strictEqual(manifestOf(p.dir, all[1]).pre_install, false);
  assert.ok(fs.readFileSync(path.join(p.dir, ".mc-backup", all[0], "CLAUDE.md"), "utf8").startsWith("# Mine"));
});

test("the dry run names what each framework doc would get and writes nothing", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = scratch(t);
  fs.writeFileSync(path.join(p.dir, "CLAUDE.md"), "# Mine\n");
  const r = install(p, ["-y", "--dry-run"]);
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /CLAUDE\.md\s+append/);
  assert.match(r.stdout, /AGENTS\.md\s+create/);
  assert.deepStrictEqual(fs.readdirSync(p.dir).sort(), [".git", "CLAUDE.md"]);
});

test("settings.local.json is backed up when the carry will write it", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = scratch(t);
  assert.strictEqual(install(p).status, 0);
  const settings = path.join(p.dir, ".claude", "settings.json");
  const own = JSON.parse(fs.readFileSync(settings, "utf8"));
  delete own._compiledBy;
  own.env = { ...own.env, MY_OWN_SETTING: "1" };
  fs.writeFileSync(settings, JSON.stringify(own, null, 2));
  const local = path.join(p.dir, ".claude", "settings.local.json");
  fs.writeFileSync(local, JSON.stringify({ env: { KEEP_ME: "1" } }, null, 2));
  assert.strictEqual(install(p).status, 0);
  const last = backups(p.dir).pop();
  assert.ok(fs.existsSync(path.join(p.dir, ".mc-backup", last, ".claude", "settings.local.json")));
});

test("a later run's backup does not say uninstall restores from it", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = scratch(t);
  fs.writeFileSync(path.join(p.dir, "CLAUDE.md"), "# Mine\nMy own rule.\n");
  const first = install(p);
  assert.strictEqual(first.status, 0);
  assert.match(first.stdout, /\/mc:uninstall restores from this backup\./);
  const file = path.join(p.dir, "CLAUDE.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(START, START + "\nstale line"));
  const second = install(p);
  assert.strictEqual(second.status, 0);
  assert.strictEqual(backups(p.dir).length, 2);
  assert.doesNotMatch(second.stdout, /restores from this backup/);
  assert.match(second.stdout, /restores each file from the oldest backup that holds it/);
});

test("a re-run over a stale .gitignore block backs up the old .gitignore and does not say nothing was changed", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = scratch(t);
  assert.strictEqual(install(p).status, 0);
  const gi = path.join(p.dir, ".gitignore");
  const text = fs.readFileSync(gi, "utf8");
  const stale = text.replace(/(# >>> MC runtime[^\n]*\n)/, "$1stale-entry/\n");
  assert.notStrictEqual(stale, text);
  fs.writeFileSync(gi, stale);
  const before = backups(p.dir);
  const r = install(p);
  assert.strictEqual(r.status, 0);
  assert.doesNotMatch(r.stdout, /changes no file that already exists/);
  const added = backups(p.dir).filter((d) => !before.includes(d));
  assert.strictEqual(added.length, 1, r.stdout);
  assert.strictEqual(fs.readFileSync(path.join(p.dir, ".mc-backup", added[0], ".gitignore"), "utf8"), stale);
  assert.doesNotMatch(r.stdout, /restores from this backup/);
});

test("a re-run that takes no backup does not claim that no file changes", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = scratch(t);
  assert.strictEqual(install(p).status, 0);
  const r = install(p);
  assert.strictEqual(r.status, 0);
  assert.doesNotMatch(r.stdout, /changes no file that already exists/);
});
