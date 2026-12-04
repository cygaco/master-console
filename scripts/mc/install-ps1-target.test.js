const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const PATHEXT = process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD";
const SKIP =
  process.platform === "win32" && fs.existsSync(path.join(ROOT, "install.ps1")) &&
  spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], { windowsHide: true }).status === 0
    ? false
    : "powershell.exe is not available here";

test("install.ps1 accepts a -Target with a space and a trailing backslash", { skip: SKIP, timeout: 300000 }, (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-ps1-test-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, "My Projects", "app");
  fs.mkdirSync(dir, { recursive: true });
  const home = path.join(base, "home");
  fs.mkdirSync(home);
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "install.ps1"), "-Target", dir + "\\", "-DryRun"],
    { encoding: "utf8", windowsHide: true, timeout: 280000, env: { ...process.env, PATHEXT, HOME: home, USERPROFILE: home } },
  );
  assert.strictEqual(r.status, 0, (r.stdout + r.stderr).slice(-1500));
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test("install.ps1 exits non-zero when node cannot start, even after an earlier command that exited 0", { skip: SKIP, timeout: 300000 }, (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-ps1-nonode-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const fake = path.join(base, "fakebin");
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, "node.exe"), "this is not an executable\n");
  const target = path.join(base, "app");
  fs.mkdirSync(target);
  const home = path.join(base, "home");
  fs.mkdirSync(home);
  const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = path.join(ROOT, "install.ps1").replace(/'/g, "''");
  const cmd = `cmd /c exit 0; $env:PATH = '${fake.replace(/'/g, "''")};' + $env:PATH; & '${script}' -Target '${target.replace(/'/g, "''")}' -DryRun; exit $LASTEXITCODE`;
  const r = spawnSync(ps, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", cmd], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 280000,
    env: { ...process.env, PATHEXT, HOME: home, USERPROFILE: home },
  });
  assert.notStrictEqual(r.status, 0, (r.stdout + r.stderr).slice(-1500));
  assert.doesNotMatch(r.stdout + r.stderr, /Node\.js is needed/, (r.stdout + r.stderr).slice(-1500));
});
