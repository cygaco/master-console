"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const sets = require("./sets.js");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SETUP = path.join(ROOT, "scripts", "mc-setup.js");
const SKIP = fs.existsSync(SETUP) ? false : "scripts/mc-setup.js is not here (the installer is not part of a product)";
const ROW_RULES = sets.DEFAULT_ROWS.flatMap((r) => r.rules);
const LOCAL = ".claude/settings.local.json";

function install(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "perm-tracked-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  const dir = path.join(base, "project");
  for (const d of [path.join(home, "AppData", "Roaming"), path.join(home, "AppData", "Local"), path.join(home, ".claude"), dir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    CLAUDE_PROJECT_DIR: dir,
  };
  const run = (cmd, args) =>
    spawnSync(cmd, args, { cwd: dir, env, input: "", encoding: "utf8", timeout: 300000, windowsHide: true, maxBuffer: 1 << 26 });
  const ok = (r) => {
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`.slice(-2000));
    return r.stdout;
  };
  const git = (...args) => ok(run("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]));
  git("init", "-q");
  fs.writeFileSync(path.join(dir, ".gitignore"), `node_modules/\n${LOCAL}\n`);
  ok(run(process.execPath, [SETUP, dir, "-y"]));
  git("add", "-A");
  git("commit", "-q", "-m", "installed");
  const script = (name, ...args) => ok(run(process.execPath, [`scripts/mc/permissions/${name}`, ...args]));
  return { dir, git, script };
}

function rowRulesIn(file) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
  } catch {
    return [];
  }
  const lists = Object.values((doc && doc.permissions) || {}).filter(Array.isArray);
  return ROW_RULES.filter((rule) => lists.some((l) => l.includes(rule)));
}

function trackedAreClean({ dir, git }, when) {
  const modified = git("status", "--porcelain").split("\n").filter((l) => l && !l.startsWith("??"));
  assert.deepEqual(modified, [], `${when}: tracked files were changed`);
  const tracked = git("ls-files", "-z").split("\0").filter(Boolean);
  assert.ok(tracked.includes(".claude/settings.json"), "settings.json is tracked");
  assert.ok(!tracked.includes(LOCAL), "settings.local.json is not tracked");
  for (const rel of tracked.filter((f) => f.endsWith(".json"))) {
    assert.deepEqual(rowRulesIn(path.join(dir, rel)), [], `${when}: ${rel} holds a default-row rule`);
  }
}

test("grant and ask-first leave every tracked file as it was", { skip: SKIP, timeout: 600000 }, (t) => {
  const p = install(t);
  trackedAreClean(p, "fresh install");

  p.script("grant.js", "default");
  trackedAreClean(p, "after the grant");
  assert.deepEqual(rowRulesIn(path.join(p.dir, LOCAL)), ROW_RULES);

  p.script("ask-first.js");
  trackedAreClean(p, "after ask-first");
  assert.deepEqual(rowRulesIn(path.join(p.dir, LOCAL)), []);
});
