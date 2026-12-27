"use strict";
const test = require("node:test");
const assert = require("node:assert");
const WIN = { skip: process.platform !== "win32" && "the move is proven on Windows only" };
const fs = require("fs");
const path = require("path");
const tp = require("./test-places");
const { processesUsing, listProcesses, powershellLaunch } = require("./processes");

const guard = tp.leakGuard();
const iso = tp.isolate();
test.after(() => { iso.restore(); guard.check(); });

const folder = "C:/Work/App";
const procs = (extra) => ({ ok: true, procs: [
  { pid: process.pid, ppid: 1, name: "node.exe", cmd: `node ${folder}/x.js`, cwd: folder },
  { pid: 11, ppid: 1, name: "editor.exe", cmd: "editor", cwd: folder + "/src" },
  { pid: 12, ppid: 1, name: "shell.exe", cmd: `sh -c "cd ${folder}"`, cwd: "C:/elsewhere" },
  { pid: 13, ppid: 1, name: "other.exe", cmd: "other", cwd: "C:/Work/App-two" },
  { pid: 14, ppid: 1, name: "locked.exe", cmd: "", cwd: "?denied" },
  ...(extra || []),
] });

test("names only: a program in the folder, or naming it on its command line; this program itself is ignored", WIN, () => {
  const r = processesUsing(folder, { list: () => procs() });
  assert.deepStrictEqual(r, { names: ["editor.exe", "shell.exe"] });
});

test("a program in a sibling folder with the same prefix is not in the way", () => {
  const r = processesUsing(folder, { list: () => procs() });
  assert.ok(!r.names.includes("other.exe"));
});

test("when the scan cannot run the answer is an error text, not an empty list", () => {
  const r = processesUsing(folder, { list: () => ({ ok: false, error: "helper failed" }) });
  assert.match(r.error, /could not run/);
  assert.strictEqual(r.names, undefined);
});

test("off Windows the scan reports it cannot run (it is never called there)", (t) => {
  if (process.platform === "win32") return t.skip("only meaningful off Windows");
  assert.strictEqual(listProcesses().ok, false);
});

test("PowerShell is started by its absolute path under the system folder, from that folder", () => {
  const a = powershellLaunch({ SystemRoot: "D:\\Win" });
  assert.strictEqual(a.exe, "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.strictEqual(a.cwd, "D:\\Win\\System32");
  const b = powershellLaunch({});
  assert.strictEqual(b.exe, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  for (const l of [a, b]) assert.ok(path.win32.isAbsolute(l.exe) && path.win32.isAbsolute(l.cwd) && l.exe !== "powershell.exe");
});

test("the real scan on Windows finds a program started inside a folder, by name only", { skip: process.platform !== "win32" && "Windows-only scan" }, () => {
  const dir = path.join(iso.root, "busy");
  fs.mkdirSync(dir);
  const cp = require("child_process");
  const starter = "const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{detached:true,stdio:'ignore',windowsHide:true});console.log(c.pid);c.unref()";
  const out = cp.spawnSync(process.execPath, ["-e", starter], { cwd: dir, encoding: "utf8", windowsHide: true });
  const pid = parseInt(out.stdout.trim(), 10);
  try {
    const r = processesUsing(dir.replace(/\\/g, "/"));
    assert.ok(r.names, JSON.stringify(r));
    assert.ok(r.names.some((n) => /^node/i.test(n)), JSON.stringify(r));
    for (const n of r.names) assert.strictEqual(typeof n, "string");
  } finally {
    try { process.kill(pid); } catch (e) { }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
});
