const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { contentHash } = require("./lib/content-hash");

const ROOT = path.resolve(__dirname, "..", "..");
const SETUP = path.join(ROOT, "scripts", "mc-setup.js");
const SKIP = fs.existsSync(SETUP) ? false : "scripts/mc-setup.js is not here (the installer is not part of a product)";

const old = (name) => ({ type: "command", command: `node "$CLAUDE_PROJECT_DIR/scripts/hooks/${name}.js"` });
const USER = { type: "command", command: "node my-own-hook.js", timeout: 3 };

function olderInstall(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-older-install-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  fs.mkdirSync(path.join(home, "AppData", "Roaming"), { recursive: true });
  fs.mkdirSync(path.join(home, "AppData", "Local"), { recursive: true });
  const dir = path.join(base, "project");
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(dir, "_mc", "settings"), { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: dir, windowsHide: true });
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# Mine\n");

  const oldDefaults = Buffer.from(JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [old("merge-guard"), old("path-guard")] }] } }, null, 2));
  fs.writeFileSync(path.join(dir, "_mc/settings/defaults.json"), oldDefaults);
  fs.mkdirSync(path.join(dir, ".mc"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".mc/mirror-record.json"),
    JSON.stringify({ $schema: "mc/mirror-record/v1", files: { "_mc/settings/defaults.json": contentHash(oldDefaults, { text: true }) } }, null, 2),
  );
  fs.writeFileSync(
    path.join(dir, ".claude/settings.json"),
    JSON.stringify({
      _compiledBy: "older",
      _defaultsSha: crypto.createHash("sha256").update(oldDefaults).digest("hex"),
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [old("merge-guard"), old("path-guard"), USER] }] },
    }, null, 2),
  );
  fs.writeFileSync(path.join(dir, ".claude/settings.local.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [old("merge-guard")] }] } }, null, 2));

  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"), CLAUDE_PROJECT_DIR: dir };
  return { base, dir, env, oldDefaults };
}

test("the installer does not install over an older install's defaults.json: it stops, naming the file, and writes nothing", { skip: SKIP, timeout: 600000 }, (t) => {
  const { base, dir, env, oldDefaults } = olderInstall(t);
  const before = fs.readFileSync(path.join(dir, ".claude/settings.json"), "utf8");
  const beforeLocal = fs.readFileSync(path.join(dir, ".claude/settings.local.json"), "utf8");
  const r = spawnSync(process.execPath, [SETUP, dir, "-y"], { cwd: base, env, encoding: "utf8", timeout: 300000, windowsHide: true, maxBuffer: 1 << 26 });
  assert.strictEqual(r.status, 2, (r.stdout + r.stderr).slice(-1500));
  assert.ok(r.stdout.includes("_mc/settings/defaults.json"), r.stdout);
  assert.ok(oldDefaults.equals(fs.readFileSync(path.join(dir, "_mc/settings/defaults.json"))), "defaults.json was touched");
  assert.strictEqual(fs.readFileSync(path.join(dir, ".claude/settings.json"), "utf8"), before);
  assert.strictEqual(fs.readFileSync(path.join(dir, ".claude/settings.local.json"), "utf8"), beforeLocal);
  assert.ok(!fs.existsSync(path.join(dir, ".mc-backup")), "a backup was made");
  assert.deepStrictEqual(fs.readdirSync(base).sort(), ["home", "project"]);
});

test("an earlier framework hook kept in settings.local.json is not left next to the same hook in settings.json", { skip: SKIP, timeout: 600000 }, (t) => {
  const { base, dir } = olderInstall(t);
  const core = require("./scaffold-core");
  const shipManifest = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude", "framework-manifest.json"), "utf8"));
  const lines = [];
  const log = (status, msg) => lines.push(`${status} ${msg}`);
  const carry = core.snapshotSettingsForCarry(dir);
  try {
    const warned = new Set();
    const first = core.writeProductSettings({ target: dir, mcRoot: ROOT, log, carry, warned });
    assert.ok(!first.settingsLeft, lines.join("\n"));
    core.populateMcMirror({ target: dir, mcRoot: ROOT, shipManifest, log, priorInstallRecord: null });
    const late = core.writeProductSettings({ target: dir, mcRoot: ROOT, log, carry, warned, updateLocalHooks: true });
    assert.ok(!late.settingsLeft, lines.join("\n"));
  } finally {
    carry.cleanup();
  }

  const entries = [];
  for (const f of [".claude/settings.json", ".claude/settings.local.json"]) {
    const doc = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    for (const b of (doc.hooks || {}).PreToolUse || []) if (b.matcher === "Bash") for (const h of b.hooks) entries.push({ f, h });
  }
  const guard = entries.filter((e) => JSON.stringify(e.h).includes("scripts/hooks/merge-guard.js"));
  assert.strictEqual(guard.length, 1, JSON.stringify(guard));
  assert.strictEqual(guard[0].f, ".claude/settings.json");
  const mine = entries.filter((e) => e.f === ".claude/settings.json" && e.h.command === USER.command);
  assert.deepStrictEqual(mine.map((e) => e.h), [USER]);

  assert.deepStrictEqual(fs.readdirSync(base).sort(), ["home", "project"]);
});
