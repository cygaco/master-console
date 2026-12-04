"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const GUARD = path.join(__dirname, "dispatch-route-guard.js");
const PROBE = path.join(__dirname, "network-path-probe.test-helper.js");
const ROOT = path.resolve(__dirname, "..", "..");

const tmps = [];
const tmp = (p) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  tmps.push(d);
  return d;
};
test.after(() => { for (const d of tmps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const HOME = tmp("drg-net-home-");
fs.mkdirSync(path.join(HOME, ".claude"), { recursive: true });
fs.copyFileSync(path.join(ROOT, ".claude", "paths.json"), path.join(HOME, ".claude", "paths.json"));

const OUTSIDE = tmp("drg-net-outside-");

function run(command) {
  const out = path.join(tmp("drg-net-probe-"), "calls.txt");
  const r = spawnSync(process.execPath, ["--require", PROBE, GUARD], {
    cwd: HOME,
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: OUTSIDE }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: HOME, NETPATH_PROBE_OUT: out },
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
  });
  const calls = fs.existsSync(out) ? fs.readFileSync(out, "utf8").split(/\r?\n/).filter(Boolean) : [];
  return { status: r.status, blocked: /"decision"\s*:\s*"block"/.test(r.stdout || ""), calls };
}

const SHARES = [
  ["slashes", "//host.invalid/share"],
  ["slashes, quoted", '"//host.invalid/share"'],
  ["backslashes, single quotes", "'\\\\host.invalid\\share'"],
  ["backslashes, double quotes", '"\\\\\\\\host.invalid\\\\share"'],
];
const FORMS = [
  ["cd", (d) => `cd ${d} && codex exec hi`],
  ["pushd", (d) => `pushd ${d} && codex exec hi`],
  ["codex exec -C", (d) => `codex exec -C ${d} hi`],
  ["--cd", (d) => `codex exec --cd ${d} hi`],
  ["--cd=", (d) => `codex exec --cd=${d} hi`],
  ["--chdir", (d) => `codex exec --chdir ${d} hi`],
  ["--add-dir", (d) => `codex exec --add-dir ${d} hi`],
  ["git -C", (d) => `git -C ${d} log | codex exec hi`],
  ["env -C", (d) => `env -C ${d} claude -p --agent builder hi`],
  ["env -C attached", (d) => `env -C${d} claude -p --agent builder hi`],
  ["env --chdir=", (d) => `env --chdir=${d} claude -p --agent builder hi`],
  ["sudo -D", (d) => `sudo -D ${d} claude -p --agent builder hi`],
  ["sudo --chdir", (d) => `sudo --chdir ${d} claude -p --agent builder hi`],
];

for (const [form, command] of FORMS) {
  for (const [shape, share] of SHARES) {
    test(`${form} (${shape}): no fs or git call carries the share, and the command is judged as home`, () => {
      const r = run(command(share));
      assert.strictEqual(r.status, 0);
      assert.deepStrictEqual(r.calls, [], `calls carried the network path: ${r.calls.join(", ")}`);
      assert.ok(r.blocked, "an unread directory is judged as home");
    });
  }
}

test("a share named by a command with no dispatch in it is not refused", () => {
  const r = run("cd //host.invalid/share && ls");
  assert.deepStrictEqual(r.calls, []);
  assert.ok(!r.blocked);
});
