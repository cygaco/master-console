"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { claudeCodeVersionAllowsInstall } = require("./scaffold-core");

const ROOT = path.resolve(__dirname, "..", "..");
const ran = (stdout, status = 0) => () => ({ status, stdout });

function gate(run) {
  const out = [];
  const err = [];
  const ok = claudeCodeVersionAllowsInstall({ out: (m) => out.push(m), err: (m) => err.push(m), run });
  return { ok, out, err };
}

test("an old version is refused with its message", () => {
  const r = gate(ran("2.1.100 (Claude Code)\n"));
  assert.strictEqual(r.ok, false);
  assert.match(r.err.join("\n"), /2\.1\.100.*2\.1\.139 or later/);
});

test("a new enough version passes quietly", () => {
  const r = gate(ran("2.1.139 (Claude Code)\n"));
  assert.deepStrictEqual([r.ok, r.out, r.err], [true, [], []]);
});

test("an unreadable version passes with one line naming the minimum", () => {
  const r = gate(ran("", 1));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.out.length, 1);
  assert.match(r.out[0], /older than 2\.1\.139/);
});

test("the installer writes nothing and exits non-zero when claude is too old", (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "mc-fake-claude-"));
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "mc-gate-proj-"));
  t.after(() => { fs.rmSync(bin, { recursive: true, force: true }); fs.rmSync(proj, { recursive: true, force: true }); });
  if (process.platform === "win32") fs.writeFileSync(path.join(bin, "claude.cmd"), "@echo 2.1.100 (Claude Code)\r\n");
  else { fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\necho 2.1.100 '(Claude Code)'\n"); fs.chmodSync(path.join(bin, "claude"), 0o755); }
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, HOME: proj, USERPROFILE: proj, CLAUDE_PROJECT_DIR: proj };
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "mc-setup.js"), proj, "--yes"], { encoding: "utf8", env, timeout: 120000 });
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /2\.1\.100/);
  assert.deepStrictEqual(fs.readdirSync(proj), []);
});
