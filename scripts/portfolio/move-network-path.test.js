"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const PROBE = path.resolve(__dirname, "..", "hooks", "network-path-probe.test-helper.js");
const MOVE = path.join(__dirname, "move.js");
const BACKUP = path.join(__dirname, "move-backup.js");
const VALUES = [String.raw`\\host.invalid\share`, "//host.invalid/share"];
const LOCAL = "C:/Users/example/local-folder";

function runCmd(script, args) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mvnetprobe-")), "calls.txt");
  const r = spawnSync(process.execPath, ["--require", PROBE, script, ...args], {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, NETPATH_PROBE_OUT: out },
  });
  const calls = fs.existsSync(out) ? fs.readFileSync(out, "utf8").split(/\r?\n/).filter(Boolean) : [];
  return { status: r.status, text: (r.stdout || "") + (r.stderr || ""), calls };
}

function assertRefused(r) {
  assert.deepStrictEqual(r.calls, [], `a file call carried the network path: ${r.calls.join(", ")}`);
  assert.notStrictEqual(r.status, 0);
  assert.ok(/A network path is refused/.test(r.text), r.text);
  assert.ok(!/host\.invalid/i.test(r.text), "the value is not echoed");
  assert.ok(!/\n\s+at /.test(r.text), "no stack");
}

const winOnly = { skip: process.platform !== "win32" && "the move commands refuse other systems before reading arguments" };

for (const v of VALUES) {
  const tag = v.startsWith("//") ? "//host/share" : String.raw`\\host\share`;
  test(`move.js refuses ${tag} as the project`, winOnly, () => assertRefused(runCmd(MOVE, [v, LOCAL])));
  test(`move.js refuses ${tag} as the new place`, winOnly, () => assertRefused(runCmd(MOVE, [LOCAL, v])));
  test(`move.js --undo refuses ${tag} as a positional`, winOnly, () => {
    assertRefused(runCmd(MOVE, ["--undo", v, LOCAL]));
    assertRefused(runCmd(MOVE, ["--undo", LOCAL, v]));
  });
  for (const flag of ["--records", "--registry", "--claude-dir", "--claude-json", "--codex-config"]) {
    test(`move.js refuses ${tag} after ${flag}`, winOnly, () => {
      const r = runCmd(MOVE, [LOCAL, LOCAL + "-2", flag, v]);
      if (flag === "--registry") {
        assert.deepStrictEqual(r.calls, []);
        assert.notStrictEqual(r.status, 0);
      } else assertRefused(r);
    });
    test(`move.js --undo refuses ${tag} after ${flag}`, winOnly, () => {
      const r = runCmd(MOVE, ["--undo", LOCAL, LOCAL + "-2", flag, v]);
      if (flag === "--registry") {
        assert.deepStrictEqual(r.calls, []);
        assert.notStrictEqual(r.status, 0);
      } else assertRefused(r);
    });
  }
  test(`move-backup.js refuses ${tag} as the project`, winOnly, () => assertRefused(runCmd(BACKUP, [v])));
  test(`move-backup.js refuses ${tag} with --apply`, winOnly, () => assertRefused(runCmd(BACKUP, [v, "--apply", "--plan", "abc"])));
}

test("move.js still gives its usage for a local mistake", winOnly, () => {
  const r = runCmd(MOVE, [LOCAL]);
  assert.strictEqual(r.status, 2);
  assert.ok(/Usage/.test(r.text));
});
