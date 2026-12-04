"use strict";

const fs = require("fs");
const path = require("path");
const { isNetworkPath, REFUSAL_MESSAGE } = require("./network-path.js");

const WIN = process.platform === "win32";
const fold = (s) => (WIN ? s.toLowerCase() : s);

function realLocation(target) {
  const rest = [];
  let cursor = target;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cursor), ...rest);
    } catch {
      let there = true;
      try {
        fs.lstatSync(cursor);
      } catch {
        there = false;
      }
      const parent = path.dirname(cursor);
      if (there || parent === cursor) return null;
      rest.unshift(path.basename(cursor));
      cursor = parent;
    }
  }
}

function isProtected(parts) {
  const [a, b] = parts;
  if (a === ".claude") return b === "hooks" || /^settings[^/]*\.json$/.test(b || "");
  return (a === "scripts" || a === ".git") && b === "hooks";
}

function refuseArg(value, { kind, root, flag } = {}) {
  const where = `${flag ? `${flag} ` : ""}${JSON.stringify(value)}`;
  if (isNetworkPath(value)) return REFUSAL_MESSAGE(where);
  if (kind === "name") {
    const plain = typeof value === "string" && value !== "" && value !== "." && value !== ".." && !/[\\/:\0]/.test(value);
    return plain ? null : `not a plain name, refused: ${where}`;
  }
  const outside = `a path outside the project is refused: ${where}`;
  if (typeof value !== "string" || value === "" || value.includes("\0") || isNetworkPath(root)) return outside;
  const realRoot = realLocation(path.resolve(root));
  const real = realRoot && realLocation(path.resolve(root, value));
  if (!real) return outside;
  const base = fold(realRoot).replace(/[\\/]+$/, "") + path.sep;
  const full = fold(real);
  if (full !== base.slice(0, -1) && !full.startsWith(base)) return outside;
  let parts = full.slice(base.length).split(path.sep).filter(Boolean);
  if (WIN) parts = parts.map((p) => p.split(":")[0].replace(/[. ]+$/, ""));
  return isProtected(parts) ? `a protected file is refused: ${where}` : null;
}

function refuseWrite(rel, root, flag) {
  const refusal = refuseArg(rel, { kind: "path", root, flag });
  if (refusal) return refusal;
  try {
    if (fs.lstatSync(path.resolve(root, rel)).isSymbolicLink()) return `a link is refused as a file to write: ${flag ? `${flag} ` : ""}${JSON.stringify(rel)}`;
  } catch {
  }
  return null;
}

module.exports = { refuseArg, refuseWrite };
