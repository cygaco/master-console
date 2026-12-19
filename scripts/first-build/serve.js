#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");
const { spawn, spawnSync } = require("node:child_process");
const { resolveTool, systemTool, childEnv } = require("../hooks/lib/tool-path");

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const GONE_WAIT_MS = 5000;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const oneLine = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, 200);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

function listening(pids) {
  const netstat = systemTool("netstat");
  if (!netstat) return false;
  const r = spawnSync(netstat, ["-ano"], { encoding: "utf8", windowsHide: true, timeout: 5000, maxBuffer: 16 * 1024 * 1024 });
  return String(r.stdout || "").split(/\r?\n/).some((l) => {
    const f = l.trim().split(/\s+/);
    return f[0] === "TCP" && /:0$/.test(f[2] || "") && pids.includes(Number(f[f.length - 1]));
  });
}

async function waitGone(pids, stillHolding = () => false) {
  const until = Date.now() + GONE_WAIT_MS;
  while (Date.now() < until && (pids.some(alive) || stillHolding(pids))) await sleep(50);
}

function stopTree(child) {
  const pid = child && child.pid;
  if (!pid) return Promise.resolve();
  try {
    if (process.platform === "win32") {
      const exited = child.exitCode !== null || child.signalCode !== null;
      const taskkill = systemTool("taskkill");
      if (!exited && taskkill) {
        const r = spawnSync(taskkill, ["/PID", String(pid), "/T", "/F"], { encoding: "utf8", windowsHide: true, timeout: 10000 });
        const stopped = String(r.stdout || "").split(/\r?\n/).map((l) => Number((l.match(/\d+/) || [0])[0])).filter((n) => n > 0);
        if (r.status !== 0) child.kill("SIGKILL");
        return waitGone([...new Set([pid, ...stopped])], listening);
      }
      if (!exited) child.kill("SIGKILL");
      return Promise.resolve();
    }
    try {
      process.kill(-pid, "SIGKILL");
      return waitGone([-pid]);
    } catch {
      child.kill("SIGKILL");
      return waitGone([pid]);
    }
  } catch {
    return Promise.resolve();
  }
}

function program(command, args) {
  if (/[\\/]/.test(command)) return { file: command, args };
  if (command === "node") return { file: process.execPath, args };
  if (command === "npm" || command === "npx") {
    const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", `${command}-cli.js`);
    if (fs.existsSync(cli)) return { file: process.execPath, args: [cli, ...args] };
  }
  const file = resolveTool(command);
  if (!file) throw new Error(`${command} was not found on the program path`);
  return { file, args };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function answers(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { res.resume(); resolve(res.statusCode > 0); });
    req.on("error", () => resolve(false));
    req.setTimeout(2000, () => { req.destroy(); resolve(false); });
  });
}

async function productServer(root, port, env) {
  const safefs = require("../hooks/lib/plain/safefs");
  const nextRel = "node_modules/next/dist/bin/next";
  const nextBin = path.join(root, nextRel);
  try { safefs.assertInside(root, nextRel); } catch { throw new Error("next is not installed in this product (run npm install)"); }
  if (!fs.existsSync(nextBin)) throw new Error("next is not installed in this product (run npm install)");
  if (require("./check").needsBuild(root)) {
    const b = await require("./design").defaultRunner([nextBin, "build"], { cwd: root, timeoutMs: 5 * 60 * 1000, env });
    if (b.status !== 0) throw new Error(`next build failed (exit ${b.status}${b.timedOut ? ", timed out" : ""})`);
  }
  return { command: process.execPath, args: [nextBin, "start", "-p", String(port), "-H", "127.0.0.1"] };
}

async function serveAndRun({ root = process.cwd(), server, walkthrough, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const children = [];
  let port = null;
  let over = false;
  let timer = null;
  let end;
  const ended = new Promise((resolve) => { end = resolve; });
  const finish = (code, line) => { if (!over) { over = true; end({ code, line: oneLine(line) }); } };
  const onSignal = () => finish(130, "interrupted: the server and the walkthrough were stopped");
  const onExit = () => { for (const c of children) stopTree(c); };
  for (const s of SIGNALS) process.on(s, onSignal);
  process.on("exit", onExit);

  const start = (input, env, stdio) => {
    const p = program(input.command, input.args || []);
    const child = spawn(p.file, p.args, { cwd: root, env, stdio, shell: false, windowsHide: true, detached: process.platform !== "win32" });
    children.push(child);
    return child;
  };

  const run = async () => {
    port = await freePort();
    const env = childEnv({ ...process.env, PORT: String(port), NEXT_TELEMETRY_DISABLED: "1" });
    const url = `http://127.0.0.1:${port}`;
    const spec = server || (await productServer(root, port, env));
    if (over) return;
    const web = start(spec, env, "ignore");
    let down = null;
    web.on("error", (e) => { down = e.message; });
    web.on("exit", (c, sig) => { down = `exit ${c === null ? sig : c}`; });
    while (!over) {
      if (down !== null) return finish(1, `the server stopped before it answered (${down})`);
      if (await answers(`${url}/`)) break;
      await sleep(200);
    }
    if (over) return;
    const walk = start(walkthrough, { ...env, BASE_URL: url }, "inherit");
    walk.on("error", (e) => finish(1, `the walkthrough could not be started: ${e.message}`));
    walk.on("exit", (c, sig) => finish(c === null ? 1 : c, c === null ? `the walkthrough was stopped (${sig})` : `the walkthrough exited ${c}`));
  };

  try {
    const input = walkthrough || {};
    if (!input.command) return { code: 2, line: "no walkthrough command was given", port };
    timer = setTimeout(() => finish(124, `the walkthrough timed out after ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    run().catch((e) => finish(1, e && e.message));
    const result = await ended;
    for (const c of [...children].reverse()) await stopTree(c);
    return { ...result, port };
  } finally {
    clearTimeout(timer);
    for (const s of SIGNALS) process.removeListener(s, onSignal);
    process.removeListener("exit", onExit);
  }
}

async function main(argv) {
  const at = argv.indexOf("--");
  const own = at < 0 ? [] : argv.slice(0, at);
  const rest = at < 0 ? [] : argv.slice(at + 1);
  const seconds = own.length === 2 && own[0] === "--timeout" ? Number(own[1]) : null;
  if (!rest.length || (own.length && !(seconds > 0))) {
    process.stderr.write("usage: node scripts/first-build/serve.js [--timeout <seconds>] -- <command> [args...]\n");
    return 2;
  }
  const result = await serveAndRun({
    walkthrough: { command: rest[0], args: rest.slice(1) },
    ...(seconds ? { timeoutMs: seconds * 1000 } : {}),
  });
  process.stderr.write(`[serve] ${result.line}\n`);
  return result.code;
}

module.exports = { serveAndRun, stopTree };

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
