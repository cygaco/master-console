"use strict";
const fs = require("fs");
const path = require("path");
const { isFrameworkViewDest, destToMirrorRel } = require("../views/populate-source");
const { safeValue } = require("../provider-defaults");
const { INSTALL_RECORD_REL } = require("./install-record");

const ACTION_FOLDERS = [
  ".claude/commands/",
  ".claude/agents/",
  ".claude/skills/",
  ".claude/output-styles/",
  ".claude/rules/",
  "_mc/commands/",
  "_mc/agents/",
  "_mc/skills/",
  "_mc/output-styles/",
  "_mc/rules/",
];

const FIRST_BUILD_STATE = [".mc/first-build.json", ".mc/first-build"];

const SETTINGS_DEFAULTS_REL = "_mc/settings/defaults.json";
const MAX_NAMED = 5;

const posix = (p) => String(p).replace(/\\/g, "/");
const isMd = (rel) => /\.md$/i.test(rel);
const inActionFolder = (rel) => ACTION_FOLDERS.some((f) => rel.startsWith(f));
const TEMPLATES_FOLDER = "_mc/templates/";
const inTemplates = (rel) => rel.startsWith(TEMPLATES_FOLDER);

function readShipManifest(mcRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(mcRoot, ".claude", "framework-manifest.json"), "utf8"));
  } catch {
    return null;
  }
}

function coveredPaths(mcRoot, shipManifest) {
  const covered = new Map();
  const add = (rel, srcRel) => {
    rel = posix(rel);
    if (!rel || path.isAbsolute(rel) || rel.split("/").includes("..")) return;
    if (covered.has(rel)) return;
    if (isMd(rel) && !inActionFolder(rel) && !inTemplates(rel)) return;
    covered.set(rel, path.join(mcRoot, srcRel));
  };
  for (const [kind, entries] of Object.entries((shipManifest && shipManifest.assets) || {})) {
    for (const entry of entries || []) {
      if (!entry || typeof entry.dest !== "string") continue;
      const src = entry.src || entry.dest;
      if (kind !== "framework_doc") add(entry.dest, src);
      if (isFrameworkViewDest(entry.dest)) add(destToMirrorRel(entry.dest), src);
    }
  }
  add(SETTINGS_DEFAULTS_REL, SETTINGS_DEFAULTS_REL);
  return covered;
}

function nodeShadows(rel) {
  const out = [];
  const m = /^(.*?)([^/]+)\.(js|json)$/i.exec(rel);
  if (!m) return out;
  const dir = m[1];
  const stem = m[2];
  const ext = m[3].toLowerCase();
  out.push(`${dir}${stem}`);
  if (ext === "json") out.push(`${dir}${stem}.js`);
  if (ext === "js" && stem === "index" && dir !== "") {
    const folder = dir.slice(0, -1);
    out.push(folder, `${folder}.js`, `${folder}.json`, `${folder}.node`, `${folder}/package.json`);
  }
  return out;
}

function shadowMap(covered) {
  const out = new Map();
  for (const rel of covered.keys()) {
    for (const shadow of nodeShadows(rel)) {
      if (!covered.has(shadow) && !out.has(shadow)) out.set(shadow, rel);
    }
  }
  return out;
}

const shadowPaths = (mcRoot, shipManifest) => [...shadowMap(coveredPaths(mcRoot, shipManifest)).keys()];

function shadowRefusals({ target, mcRoot, shipManifest }) {
  const found = [];
  for (const [shadow, rel] of shadowMap(coveredPaths(mcRoot, shipManifest))) {
    let st;
    try {
      st = fs.lstatSync(path.join(target, ...shadow.split("/")));
    } catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") found.push({ rel: shadow, why: `cannot be checked (${e.code || "error"})` });
      continue;
    }
    if (st.isDirectory() && !st.isSymbolicLink()) continue;
    found.push({ rel: shadow, why: st.isSymbolicLink() ? "is a link" : `sits where Node looks before ${rel}` });
  }
  return found;
}

function shippedTemplatePaths(shipManifest) {
  const out = [];
  for (const entries of Object.values((shipManifest && shipManifest.assets) || {})) {
    for (const entry of entries || []) {
      if (entry && typeof entry.dest === "string" && inTemplates(posix(entry.dest))) out.push(posix(entry.dest));
    }
  }
  return out;
}

function scanTemplatesFolder(target, shipped, flag) {
  const walk = (rel) => {
    let names;
    try {
      names = fs.readdirSync(path.join(target, ...rel.split("/")));
    } catch (e) {
      if (e.code === "ENOENT" || e.code === "ENOTDIR") return;
      flag(rel, `cannot be checked (${e.code || "error"})`);
      return;
    }
    for (const name of names) {
      const entryRel = `${rel}/${name}`;
      let st;
      try {
        st = fs.lstatSync(path.join(target, ...entryRel.split("/")));
      } catch (e) {
        flag(entryRel, `cannot be checked (${e.code || "error"})`);
        continue;
      }
      if (st.isSymbolicLink()) flag(entryRel, "is a link");
      else if (st.isDirectory()) walk(entryRel);
      else if (!st.isFile()) flag(entryRel, "is not a plain file");
      else if (!shipped.has(entryRel)) flag(entryRel, "is not one of this version's template files");
    }
  };
  let top;
  try {
    top = fs.lstatSync(path.join(target, "_mc", "templates"));
  } catch {
    return;
  }
  if (top.isSymbolicLink()) return flag("_mc/templates", "is a link");
  if (!top.isDirectory()) return flag("_mc/templates", "is not a plain file or folder");
  walk("_mc/templates");
}

const OWN_WRITE_FOLDERS = [
  ".claude/runtime",
  ".claude/runtime/dispatch-backups",
  ".claude/agents/.system/dispatch-backups",
  ".claude/project",
  ".mc",
  ".mc/transactions",
  ".mc-backup",
];

function gateRels(mcRoot, shipManifest) {
  const covered = [...coveredPaths(mcRoot, shipManifest).keys()];
  return [...covered, ...covered.flatMap(nodeShadows), "_mc/templates", ...OWN_WRITE_FOLDERS.map((f) => `${f}/.`)];
}

function linkedParents(target, rels) {
  const found = [];
  let root;
  try {
    root = fs.realpathSync.native(target);
  } catch (e) {
    if (e.code === "ENOENT") return found;
    return [{ rel: ".", why: `cannot be checked (${e.code || "error"})` }];
  }
  const seen = new Map();
  for (const rel of rels) {
    const parts = posix(rel).split("/").filter(Boolean);
    let folder = "";
    for (let i = 0; i < parts.length - 1; i++) {
      folder = folder ? `${folder}/${parts[i]}` : parts[i];
      let onward = seen.get(folder);
      if (onward === undefined) {
        onward = false;
        try {
          if (fs.lstatSync(path.join(root, ...folder.split("/"))).isSymbolicLink()) found.push({ rel: folder, why: "is a link" });
          else onward = true;
        } catch (e) {
          if (e.code !== "ENOENT" && e.code !== "ENOTDIR") found.push({ rel: folder, why: `cannot be checked (${e.code || "error"})` });
        }
        seen.set(folder, onward);
      }
      if (!onward) break;
    }
  }

  const walked = new Set();
  const walkBelow = (folder) => {
    if (walked.has(folder)) return;
    walked.add(folder);
    const unchecked = (rel, e) => {
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") found.push({ rel, why: `cannot be checked (${e.code || "error"})` });
    };
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, ...folder.split("/")), { withFileTypes: true });
    } catch (e) {
      return unchecked(folder, e);
    }
    for (const entry of entries) {
      if (entry.isFile()) continue;
      const rel = `${folder}/${entry.name}`;
      let st;
      try {
        st = fs.lstatSync(path.join(root, ...rel.split("/")));
      } catch (e) {
        unchecked(rel, e);
        continue;
      }
      if (st.isDirectory()) walkBelow(rel);
      else if (st.isSymbolicLink() && !seen.has(rel)) found.push({ rel, why: "is a link" });
    }
  };
  for (const folder of OWN_WRITE_FOLDERS) if (seen.get(folder)) walkBelow(folder);
  return found;
}

function preexistingRefusals({ target, mcRoot, shipManifest }) {
  const covered = coveredPaths(mcRoot, shipManifest);
  const found = new Map();
  const flag = (rel, why) => {
    if (!found.has(rel)) found.set(rel, why);
  };

  for (const { rel, why } of linkedParents(target, gateRels(mcRoot, shipManifest))) flag(rel, why);

  for (const [rel, srcAbs] of covered) {
    const abs = path.join(target, ...rel.split("/"));
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch (e) {
      if (e.code === "ENOENT" || e.code === "ENOTDIR") continue;
      flag(rel, `cannot be checked (${e.code || "error"})`);
      continue;
    }
    if (!st.isFile()) {
      flag(rel, st.isSymbolicLink() ? "is a link" : "is not a plain file");
      continue;
    }
    let shippedBytes;
    try {
      shippedBytes = fs.readFileSync(srcAbs);
    } catch {
      flag(rel, "this version has no copy of it to compare with");
      continue;
    }
    let bytes;
    try {
      bytes = fs.readFileSync(abs);
    } catch (e) {
      flag(rel, `cannot be read (${e.code || "error"})`);
      continue;
    }
    if (!bytes.equals(shippedBytes)) flag(rel, "is not this version's copy");
  }

  for (const rel of FIRST_BUILD_STATE) {
    const parts = rel.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const sub = parts.slice(0, i).join("/");
      let st;
      try {
        st = fs.lstatSync(path.join(target, ...parts.slice(0, i)));
      } catch (e) {
        if (e.code === "ENOENT") break;
        flag(sub, `cannot be checked (${e.code || "error"})`);
        break;
      }
      if (i === parts.length) {
        flag(rel, "is the first build's own state, which only a first build started after the install writes");
        break;
      }
      if (st.isDirectory() && !st.isSymbolicLink()) continue;
      flag(sub, st.isSymbolicLink() ? "is a link where Master Console keeps its first-build state" : "is not a folder where Master Console keeps its first-build state");
      break;
    }
  }

  try {
    if (fs.lstatSync(path.join(target, ...INSTALL_RECORD_REL.split("/"))).isSymbolicLink()) flag(INSTALL_RECORD_REL, "is a link");
  } catch {
  }

  for (const { rel, why } of shadowRefusals({ target, mcRoot, shipManifest })) flag(rel, why);

  scanTemplatesFolder(target, new Set([...covered.keys(), ...shippedTemplatePaths(shipManifest)]), flag);

  return [...found.entries()].map(([rel, why]) => ({ rel, why })).sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

function refusalLines(refusals, { verbose = false } = {}) {
  const isLink = (r) => r.why === "is a link";
  const isFirstBuild = (r) => r.rel === ".mc" || FIRST_BUILD_STATE.includes(r.rel);
  const firstBuild = refusals.filter((r) => !isLink(r) && isFirstBuild(r));
  const others = refusals.filter((r) => !isLink(r) && !isFirstBuild(r));
  const named = others.slice(0, MAX_NAMED).map((r) => safeValue(r.rel));
  const more = others.length - named.length;
  const lines = [];
  if (others.length > 0) {
    lines.push(
      `Not installed: ${others.length} file(s) here sit at Master Console's own paths or where Node would load them before its files, ` +
        `and are not this version's copies, so the installer runs nothing in this folder: ${named.join(", ")}${more > 0 ? ` and ${more} more; --verbose lists them` : ""}. ` +
        "Move them out of the way, or put back this version's copy of one that sits at one of its own paths, then run the installer line again. " +
        "If one of them is your project's own file, leave it: Master Console cannot be installed beside it in this version. " +
        "A project that already runs Master Console updates with /mc:update.",
    );
  } else if (firstBuild.length === 0) {
    lines.push("Not installed: a folder on the way to Master Console's files, or a file at one of their paths, is a link, so nothing was installed.");
  }
  if (firstBuild.length > 0) {
    lines.push(
      `${others.length > 0 ? "Also here" : "Not installed, so nothing was changed"}: ${firstBuild.map((r) => safeValue(r.rel)).join(", ")}. ` +
        "That is where a first build that Master Console started in this project keeps its state; " +
        "if you started this project's first build here, move `.mc/first-build.json` and `.mc/first-build` out of the project, run the installer line again, then put them back; " +
        "if you did not, leave them out: your install did not write them.",
    );
  }
  if (verbose) for (const r of refusals) lines.push(`  ${safeValue(r.rel)}: ${r.why}`);
  else for (const r of refusals.filter(isLink)) lines.push(`  ${safeValue(r.rel)}: is a link, so nothing is written through it`);
  return lines;
}

function gateLines({ target, mcRoot, verbose = false }) {
  const shipManifest = readShipManifest(mcRoot);
  if (!shipManifest) return null;
  const refusals = preexistingRefusals({ target, mcRoot, shipManifest });
  return refusals.length === 0 ? null : refusalLines(refusals, { verbose });
}

module.exports = {
  preexistingRefusals,
  shadowPaths,
  shadowRefusals,
  linkedParents,
  gateRels,
  refusalLines,
  gateLines,
  readShipManifest,
  ACTION_FOLDERS,
  OWN_WRITE_FOLDERS,
  FIRST_BUILD_STATE,
};
