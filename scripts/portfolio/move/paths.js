"use strict";
const fs = require("fs");
const path = require("path");

class MoveRefusal extends Error {
  constructor(text, code = 1) {
    super(text);
    this.name = "MoveRefusal";
    this.code = code;
  }
}

function platformGate(platform = process.platform) {
  if (platform === "win32") return null;
  return "Moving a project is proven on Windows only, so it is not available on this computer.";
}

function fwd(p) {
  let s = path.resolve(p).replace(/\\/g, "/");
  if (s.length > 3 && s.endsWith("/")) s = s.slice(0, -1);
  return s;
}
const bs = (p) => fwd(p).replace(/\//g, "\\");
const key = (p) => fwd(p).toLowerCase();
function isInside(child, parent) {
  const c = key(child);
  const p = key(parent);
  return c === p || c.startsWith(p.endsWith("/") ? p : p + "/");
}
const driveOf = (p) => path.parse(path.resolve(p)).root.toLowerCase();
const dataName = (p) => bs(p).replace(/[^A-Za-z0-9]/g, "-");

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

function spellingMap(p) {
  const f = fwd(p);
  const b = f.replace(/\//g, "\\");
  const j = b.replace(/\\/g, "\\\\");
  const m = f.match(/^([A-Za-z]):(.*)$/);
  return { json: j, back: b, fwd: f, bash: m ? "/" + m[1].toLowerCase() + m[2] : null };
}
function spellings(p) {
  const m = spellingMap(p);
  return [m.json, m.back, m.fwd, m.bash].filter(Boolean);
}

function aliasProblem(p) {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    return `${fwd(p)} cannot be looked at (${e.code || e.message}).`;
  }
  if (!st) return null;
  let real;
  try {
    real = fs.realpathSync.native(p);
  } catch (e) {
    return `${fwd(p)} cannot be resolved (${e.code || e.message}).`;
  }
  if (key(real) !== key(p)) {
    return `${fwd(p)} is not its own real name (it resolves to ${fwd(real)}): a junction, short name or alias is in the way.`;
  }
  return null;
}

const START_DRIVE = /(?:(?<=^|[\s"'`<>|=(\[{,;])|(?<=file:\/\/\/?))/.source;
const START_BASH = /(?<=^|[\s"'`<>|=(\[{,;:])/.source;
const AFTER_PATH = /(?=[\\/"'`]|\r?\n|$)/.source;
const DETECT_AFTER = /(?=[\\/"'`\s)\],;>]|$|[.:](?:\s|$))/.source;
const DETECT_COPY = /(?!\s+(?:copy\b|backup\b|bak\b|old\b|\(\d+\)|\(copy\)|-\s*copy\b))/i.source;

function makeRewriter(from, to, { detect = false } = {}) {
  const sf = spellingMap(from);
  const st = spellingMap(to);
  const ents = [];
  for (const style of ["json", "back", "fwd", "bash"]) {
    if (sf[style]) ents.push({ re: escRe(sf[style]), to: st[style], bash: style === "bash" });
  }
  const alt = ents.map((e) => "(" + (detect ? "" : e.bash ? START_BASH : START_DRIVE) + e.re + ")").join("|");
  const source = detect ? "(?<![A-Za-z0-9])(?:" + alt + ")" + DETECT_COPY + DETECT_AFTER : "(?:" + alt + ")" + AFTER_PATH;
  return (text) => {
    const re = new RegExp(source, "gi");
    let count = 0;
    const out = String(text).replace(re, (...a) => {
      count++;
      for (let g = 0; g < ents.length; g++) if (a[g + 1] !== undefined) return ents[g].to;
      return a[0];
    });
    return { text: out, count };
  };
}

module.exports = { MoveRefusal, platformGate, fwd, bs, key, spellings, dataName, driveOf, isInside, aliasProblem, makeRewriter };
