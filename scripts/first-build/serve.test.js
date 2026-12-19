"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");

const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
const tempDir = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); TEMP.push(d); return d; };

const CHILD_JS = `
const http = require("node:http"); const fs = require("node:fs"); const path = require("node:path"); const { spawn } = require("node:child_process");
const [out, label, depth] = process.argv.slice(2);
const srv = http.createServer((q, s) => s.end("ok"));
srv.listen(0, "127.0.0.1", () => {
  fs.writeFileSync(path.join(out, label + ".json"), JSON.stringify({ pid: process.pid, port: srv.address().port }));
  if (Number(depth) > 0) spawn(process.execPath, [__filename, out, "grandchild", "0"], { stdio: "ignore", windowsHide: true });
});
setInterval(() => {}, 1000);
`;
const SERVER_JS = `
const http = require("node:http"); const fs = require("node:fs"); const path = require("node:path"); const { spawn } = require("node:child_process");
const out = process.argv[2];
const port = Number(process.env.PORT);
http.createServer((q, s) => s.end("ok")).listen(port, "127.0.0.1", () => {
  fs.writeFileSync(path.join(out, "server.json"), JSON.stringify({ pid: process.pid, port }));
  spawn(process.execPath, [path.join(out, "child.js"), out, "child", "1"], { stdio: "ignore", windowsHide: true });
});
setInterval(() => {}, 1000);
`;
const WALK_JS = `
const fs = require("node:fs"); const path = require("node:path");
const [out, mode] = process.argv.slice(2);
fs.writeFileSync(path.join(out, "walk.json"), JSON.stringify({ pid: process.pid }));
const t0 = Date.now();
(function wait() {
  if (!fs.existsSync(path.join(out, "grandchild.json"))) { if (Date.now() - t0 < 15000) return setTimeout(wait, 50); process.exit(9); }
  fetch(process.env.BASE_URL).then((r) => r.text()).then((t) => {
    if (t !== "ok") process.exit(8);
    if (mode === "hang") setInterval(() => {}, 1000); else process.exit(Number(mode));
  }, () => process.exit(7));
})();
`;

function fixture() {
  const out = tempDir("serve-");
  fs.writeFileSync(path.join(out, "child.js"), CHILD_JS);
  fs.writeFileSync(path.join(out, "server.js"), SERVER_JS);
  fs.writeFileSync(path.join(out, "walk.js"), WALK_JS);
  return out;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const portFree = (port) => new Promise((resolve) => {
  const s = net.createServer();
  s.once("error", () => resolve(false));
  s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
});

async function assertTreeGone(out, labels) {
  const recs = labels.map((l) => ({ l, ...JSON.parse(fs.readFileSync(path.join(out, `${l}.json`), "utf8")) }));
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && recs.some((r) => alive(r.pid))) await sleep(100);
  for (const r of recs) assert.ok(!alive(r.pid), `${r.l} (pid ${r.pid}) outlived the helper`);
  for (const r of recs) if (r.port) assert.ok(await portFree(r.port), `${r.l}'s port ${r.port} is still held`);
}

function serve() { return require("./serve"); }
const call = (out, mode, extra = {}) => serve().serveAndRun({
  root: out,
  server: { command: process.execPath, args: [path.join(out, "server.js"), out] },
  walkthrough: { command: process.execPath, args: [path.join(out, "walk.js"), out, mode] },
  timeoutMs: 60000,
  ...extra,
});

test("a server with a child and a grandchild: all three are gone and their ports free after the helper returns", async () => {
  const out = fixture();
  const res = await call(out, "0");
  assert.strictEqual(res.code, 0, `the walkthrough's exit code; line: ${res.line}`);
  await assertTreeGone(out, ["server", "child", "grandchild", "walk"]);
});

test("a failing walkthrough: the tree is still stopped and the exit code is the walkthrough's", async () => {
  const out = fixture();
  const res = await call(out, "3");
  assert.strictEqual(res.code, 3);
  await assertTreeGone(out, ["server", "child", "grandchild", "walk"]);
});

test("the helper's own timeout: the tree and the walkthrough are stopped, a non-zero code and one line", async () => {
  const out = fixture();
  const res = await call(out, "hang", { timeoutMs: 6000 });
  assert.notStrictEqual(res.code, 0);
  assert.strictEqual(typeof res.line, "string");
  assert.ok(!/\n/.test(res.line.trim()), "one line");
  assert.match(res.line, /time/i);
  await assertTreeGone(out, ["server", "child", "grandchild", "walk"]);
});

test("a taskkill planted in the working folder (and first on PATH) is never the one that runs", { skip: process.platform !== "win32" && "Windows only" }, async () => {
  const out = fixture();
  const stand = path.join(process.env.SystemRoot || process.env.windir || "C:\\Windows", "System32", "hostname.exe");
  fs.copyFileSync(stand, path.join(out, "taskkill.exe"));
  fs.writeFileSync(path.join(out, "taskkill.cmd"), "@echo planted> \"%~dp0planted-ran.txt\"\r\n");
  const cwd = process.cwd();
  const oldPath = process.env.PATH;
  try {
    process.chdir(out);
    process.env.PATH = `${out}${path.delimiter}${oldPath || ""}`;
    const res = await call(out, "0");
    assert.strictEqual(res.code, 0);
  } finally {
    process.chdir(cwd);
    process.env.PATH = oldPath;
  }
  await assertTreeGone(out, ["server", "child", "grandchild", "walk"]);
  assert.ok(!fs.existsSync(path.join(out, "planted-ran.txt")), "the planted taskkill.cmd never ran");
});

test("the first-build check and design step stop their servers through the same helper, never a bare-name taskkill", () => {
  for (const f of ["check.js", "design.js"]) {
    const src = fs.readFileSync(path.join(__dirname, f), "utf8");
    assert.doesNotMatch(src, /spawn(Sync)?\(\s*["']taskkill/, `${f} calls no bare-name taskkill`);
    assert.match(src, /require\(["']\.\/serve(\.js)?["']\)/, `${f} uses ./serve`);
  }
});

test("the quality roles' text names the helper's form instead of a bare dev-server command", () => {
  const dir = path.join(ROOT, ".claude", "agents", "product", "quality");
  for (const f of ["design-quality.md", "visual-review.md", "test-runner.md"]) {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    assert.ok(!text.includes("PORT=3000 npm run dev"), `${f} no longer says "start with: PORT=3000 npm run dev"`);
    assert.match(text, /scripts\/first-build\/serve\.js/, `${f} names the helper`);
  }
});
