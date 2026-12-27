"use strict";
const fs = require("fs");
const path = require("path");
const cp = require("child_process");

const WIN = () => process.platform === "win32";

function norm(p) {
  let r = path.resolve(p);
  try { r = fs.realpathSync.native(r); } catch { }
  return WIN() ? r.toLowerCase() : r;
}
function isInside(dir, root) {
  const rel = path.relative(root, dir);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

function avoidList(extra) {
  const out = [];
  const add = (p) => { if (p && typeof p === "string") out.push(p); };
  add(process.env.CLAUDE_PROJECT_DIR);
  try { add(process.cwd()); } catch { }
  for (const e of extra || []) add(e);
  return out.map(norm);
}

const cache = new Map();

function resolveTool(name, opts = {}) {
  if (typeof name !== "string" || !name || /[\\/]/.test(name)) return null;
  const pathVar = process.env.PATH || process.env.Path || "";
  const av = avoidList(opts.avoid);
  const exts = WIN() ? (opts.shims ? [".exe", ".com", ".cmd", ".bat"] : [".exe", ".com"]) : [""];
  const ck = [name, pathVar, exts.join(","), ...av].join("\u0000");
  if (cache.has(ck)) {
    const hit = cache.get(ck);
    if (hit === null) return null;
    try { if (fs.statSync(hit).isFile()) return hit; } catch { }
  }
  let found = null;
  for (const raw of pathVar.split(path.delimiter)) {
    const e = raw.trim().replace(/^"(.*)"$/, "$1");
    if (!e || !path.isAbsolute(e)) continue;
    const dir = norm(e);
    if (av.some((a) => isInside(dir, a))) continue;
    for (const x of exts) {
      const f = path.join(path.resolve(e), name + x);
      try { if (fs.statSync(f).isFile()) { found = f; break; } } catch { }
    }
    if (found) break;
  }
  cache.set(ck, found);
  return found;
}

function systemTool(name) {
  if (!WIN()) return resolveTool(name);
  const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  const f = path.join(root, "System32", name + ".exe");
  try { return fs.statSync(f).isFile() ? f : null; } catch { return null; }
}

function launch(bin, args) {
  if (WIN() && /\.(cmd|bat)$/i.test(bin)) {
    const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
    const cmdExe = path.join(root, "System32", "cmd.exe");
    for (const a of args) {
      if (/["%!^&|<>\r\n]/.test(String(a))) throw Object.assign(new Error("argument not allowed for a launcher"), { code: "EINVAL" });
    }
    const q = (a) => (/^[A-Za-z0-9_@+=:,.\\/-]+$/.test(a) ? a : `"${a.replace(/(\\+)$/, "$1$1")}"`);
    const line = [bin, ...args.map(String)].map(q).join(" ");
    return { file: cmdExe, argv: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
  }
  return { file: bin, argv: args.map(String), verbatim: false };
}

function childEnv(env) {
  const base = { ...(env || process.env) };
  const key = Object.keys(base).find((k) => k.toUpperCase() === "PATH");
  if (key) {
    base[key] = String(base[key])
      .split(path.delimiter)
      .filter((raw) => {
        const e = raw.trim().replace(/^"(.*)"$/, "$1");
        return e !== "" && path.isAbsolute(e);
      })
      .join(path.delimiter);
  }
  return { ...base, NoDefaultCurrentDirectoryInExePath: "1" };
}

function missing(name) {
  const e = new Error(`${name} was not found on the program path`);
  e.code = "ENOENT";
  return e;
}

function spawnTool(name, args, opts = {}) {
  const { shims, avoid, ...rest } = opts;
  const bin = resolveTool(name, { shims, avoid: [rest.cwd, ...(avoid || [])] });
  if (!bin) return { status: null, signal: null, stdout: null, stderr: null, pid: 0, output: null, error: missing(name) };
  let l;
  try { l = launch(bin, args || []); } catch (error) {
    return { status: null, signal: null, stdout: null, stderr: null, pid: 0, output: null, error };
  }
  const o = { windowsHide: true, ...rest, env: childEnv(rest.env) };
  if (l.verbatim) o.windowsVerbatimArguments = true;
  delete o.shell;
  return cp.spawnSync(l.file, l.argv, o);
}

function execTool(name, args, opts = {}) {
  const { shims, avoid, ...rest } = opts;
  const bin = resolveTool(name, { shims, avoid: [rest.cwd, ...(avoid || [])] });
  if (!bin) throw missing(name);
  const l = launch(bin, args || []);
  const o = { windowsHide: true, ...rest, env: childEnv(rest.env) };
  if (l.verbatim) o.windowsVerbatimArguments = true;
  delete o.shell;
  return cp.execFileSync(l.file, l.argv, o);
}

function nodeOnlyDir(parentDir) {
  if (WIN()) return path.dirname(process.execPath);
  try {
    const dir = path.join(path.resolve(String(parentDir)), "node-bin");
    fs.mkdirSync(dir, { recursive: true });
    const own = path.dirname(process.execPath);
    const link = (name, target) => {
      const l = path.join(dir, name);
      fs.rmSync(l, { force: true });
      fs.symlinkSync(target, l);
    };
    link("node", process.execPath);
    for (const name of ["npm", "npx", "corepack"]) {
      const src = path.join(own, name);
      if (fs.existsSync(src)) link(name, src);
    }
    return dir;
  } catch {
    return null;
  }
}

module.exports = { resolveTool, systemTool, spawnTool, execTool, avoidList, childEnv, nodeOnlyDir };
