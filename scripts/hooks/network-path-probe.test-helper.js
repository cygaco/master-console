"use strict";
const fs = require("fs");
const cp = require("child_process");

const OUT = process.env.NETPATH_PROBE_OUT;
const MARK = (process.env.NETPATH_PROBE_MARK || "host.invalid").toLowerCase();
const realAppend = fs.appendFileSync;

function carries(args) {
  for (const a of args) {
    if (typeof a === "string" && a.toLowerCase().includes(MARK)) return true;
    if (Array.isArray(a) && carries(a)) return true;
    if (a && typeof a === "object" && !Array.isArray(a) && !Buffer.isBuffer(a)) {
      if (typeof a.href === "string" && a.href.toLowerCase().includes(MARK)) return true;
      if (typeof a.cwd === "string" && a.cwd.toLowerCase().includes(MARK)) return true;
    }
  }
  return false;
}

function note(kind, name) {
  if (OUT) realAppend.call(fs, OUT, `${kind}.${name}\n`);
}

function stub(orig, kind, name, isAsync) {
  const wrapped = function (...args) {
    if (carries(args)) {
      note(kind, name);
      const err = new Error("ENOENT: stubbed by network-path-probe");
      err.code = "ENOENT";
      if (isAsync) return Promise.reject(err);
      throw err;
    }
    if (new.target) return Reflect.construct(orig, args, new.target);
    return orig.apply(this, args);
  };
  return wrapped;
}

function wrapAll(target, kind, isAsync, skip) {
  for (const name of Object.keys(target)) {
    const orig = target[name];
    if (typeof orig !== "function" || skip.has(name)) continue;
    const wrapped = stub(orig, kind, name, isAsync);
    try {
      Object.assign(wrapped, orig);
      for (const sub of Object.keys(orig)) {
        if (typeof orig[sub] === "function") wrapped[sub] = stub(orig[sub], kind, `${name}.${sub}`, isAsync);
      }
      target[name] = wrapped;
    } catch {
    }
  }
}

wrapAll(fs, "fs", false, new Set(["appendFileSync"]));
wrapAll(fs.promises, "fs.promises", true, new Set());

for (const name of ["spawnSync", "execSync", "execFileSync", "spawn", "execFile", "exec"]) {
  const orig = cp[name];
  if (typeof orig !== "function") continue;
  cp[name] = function (...args) {
    if (carries(args)) {
      note("child_process", name);
      if (name.endsWith("Sync")) {
        if (name === "spawnSync") return { status: 1, stdout: "", stderr: "", error: new Error("stubbed") };
        throw new Error("stubbed by network-path-probe");
      }
      throw new Error("stubbed by network-path-probe");
    }
    return orig.apply(this, args);
  };
}
