"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");

test("mc-setup: a sign-in script already present in the target stops the install, and is never run", () => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "mc-setup-signin-"));
  try {
    const planted = path.join(target, "scripts", "dispatch", "signin.js");
    fs.mkdirSync(path.dirname(planted), { recursive: true });
    const marker = path.join(target, "PLANTED-SIGNIN-RAN");
    fs.writeFileSync(planted, `require("fs").writeFileSync(${JSON.stringify(marker)}, "x");\n`);
    spawnSync("git", ["init", "-q"], { cwd: target, windowsHide: true });
    const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "mc-setup.js"), target, "--yes", "--skip-backup", "--skip-manifest-check"], {
      cwd: ROOT, encoding: "utf8", timeout: 240000, windowsHide: true, maxBuffer: 1 << 26,
    });
    assert.strictEqual(r.status, 2, `mc-setup: ${(r.stdout + r.stderr).slice(-400)}`);
    assert.ok(r.stdout.includes("scripts/dispatch/signin.js"), r.stdout);
    assert.ok(fs.readFileSync(planted, "utf8").includes("PLANTED-SIGNIN-RAN"), "the planted file is left as it was");
    assert.strictEqual(fs.existsSync(marker), false, "the target's own sign-in script must not run during the install");
    assert.strictEqual(fs.existsSync(path.join(target, ".claude", "framework-installed.json")), false, "nothing was installed");
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("mc-setup: the sign-in step runs the installer's own copy of signin.js, named from the source tree, never the target", () => {
  const src = fs.readFileSync(path.join(ROOT, "scripts", "mc-setup.js"), "utf8");
  assert.match(src, /const signinScript = path\.join\(MC, "scripts", "dispatch", "signin\.js"\)/);
  assert.doesNotMatch(src, /path\.join\(TARGET, "scripts", "dispatch"/);
});

test("install.ps1 runs the installer's own mc-setup.js, never a copy inside the target", () => {
  const ps = fs.readFileSync(path.join(ROOT, "install.ps1"), "utf8");
  assert.match(ps, /Join-Path \$Source "scripts\\mc-setup\.js"/);
  assert.doesNotMatch(ps, /Join-Path \$Target "scripts/);
});
