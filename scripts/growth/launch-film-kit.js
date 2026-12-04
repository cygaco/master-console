#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { isNetworkPath, REFUSAL_MESSAGE } = require("../hooks/lib/network-path");

const USAGE = "usage: node scripts/growth/launch-film-kit.js --to <folder> [--dry-run] [--json]";
const INSTALL_OUTPUTS = ["package-lock.json", "node_modules"];

class Refusal extends Error {
  constructor(code, message, conflicts) {
    super(message);
    this.code = code;
    this.conflicts = conflicts || [];
  }
}

function parseArgs(argv) {
  const opts = { to: null, dryRun: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--to" && opts.to === null && argv[i + 1] && !argv[i + 1].startsWith("--")) opts.to = argv[++i];
    else throw new Refusal(2, USAGE);
  }
  if (opts.to === null) throw new Refusal(2, USAGE);
  return opts;
}

function insideTarget(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function lstatOrNull(io, p) {
  try {
    return io.lstatSync(p);
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return null;
    throw err;
  }
}

const linkRefusal = (p) =>
  new Refusal(5, `refused: there is a link or junction on the way: ${p}\nName a folder that is reached without links. Nothing was written.`);

function walkAncestors(io, target) {
  const { root } = path.parse(target);
  let current = root;
  let deepest = { path: root, isDirectory: true };
  for (const part of target.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = lstatOrNull(io, current);
    if (!stat) break;
    if (stat.isSymbolicLink()) throw linkRefusal(current);
    deepest = { path: current, isDirectory: stat.isDirectory() };
  }
  return deepest;
}

function refuseLinksInside(io, dir) {
  const pending = [dir];
  while (pending.length) {
    const here = pending.pop();
    for (const name of io.readdirSync(here)) {
      const p = path.join(here, name);
      const stat = io.lstatSync(p);
      if (stat.isSymbolicLink()) throw linkRefusal(p);
      if (stat.isDirectory()) pending.push(p);
    }
  }
}

function gitTopLevel(dir) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("GIT_")));
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8", env, timeout: 30000, windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}

function refuseFrameworkRepo({ io, git, repoRoot, target, existing }) {
  const refuse = () => {
    throw new Refusal(3, `refused: ${target} is inside the framework's own repository.\nChoose a folder outside it. Nothing was written.`);
  };
  const real = (p) => (io.realpathSync.native || io.realpathSync)(p);
  const dir = existing.isDirectory ? existing.path : path.dirname(existing.path);
  const realRepo = real(repoRoot);
  const realTarget = path.join(real(dir), path.relative(dir, target));
  if (path.relative(realRepo, realTarget) === "" || insideTarget(realRepo, realTarget)) refuse();
  const top = git(dir);
  if (top && path.relative(realRepo, real(top)) === "") refuse();
  for (let p = realTarget; ; p = path.dirname(p)) {
    if (lstatOrNull(io, path.join(p, "scripts", "mc-setup.js"))) refuse();
    if (path.dirname(p) === p) break;
  }
}

function templatesDirFor(io, repoRoot) {
  const fallback = path.join(repoRoot, "_mc", "templates", "launch-film");
  try {
    const rel = JSON.parse(io.readFileSync(path.join(repoRoot, ".claude", "paths.json"), "utf8")).launchFilmTemplates;
    return rel ? path.join(repoRoot, rel) : fallback;
  } catch {
    return fallback;
  }
}

function listTemplates(io, dir, prefix = "") {
  const files = [];
  for (const name of io.readdirSync(path.join(dir, prefix)).sort()) {
    const relName = prefix ? `${prefix}/${name}` : name;
    const from = path.join(dir, relName);
    const stat = io.lstatSync(from);
    if (stat.isSymbolicLink()) throw new Refusal(1, `the kit itself contains a link, which is not copied: ${from}`);
    if (stat.isDirectory()) {
      files.push(...listTemplates(io, dir, relName));
      continue;
    }
    let rel = relName.endsWith(".tmpl") ? relName.slice(0, -".tmpl".length) : relName;
    if (rel === "gitignore") rel = ".gitignore";
    files.push({ from, rel });
  }
  return files;
}

function findConflicts(io, target, files) {
  const found = new Set();
  for (const rel of [...files.map((f) => f.rel), ...INSTALL_OUTPUTS]) {
    const parts = rel.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const shown = parts.slice(0, i).join("/");
      const stat = lstatOrNull(io, path.join(target, shown));
      if (!stat) break;
      if (i === parts.length || !stat.isDirectory()) {
        found.add(shown);
        break;
      }
    }
  }
  return [...found].sort();
}

function copy(opts, deps) {
  if (isNetworkPath(opts.to)) throw new Refusal(2, REFUSAL_MESSAGE(opts.to));

  const io = deps.fs || fs;
  const git = deps.git || gitTopLevel;
  const target = path.resolve(opts.to);
  if (isNetworkPath(target)) throw new Refusal(2, REFUSAL_MESSAGE(target));
  if (process.platform === "win32") {
    const parts = target.slice(path.parse(target).root.length).split(path.sep).filter(Boolean);
    if (parts.some((p) => /[:*?"<>|]|[. ]$/.test(p))) {
      throw new Refusal(2, `not a plain folder name for this system: ${target}`);
    }
  }

  const existing = walkAncestors(io, target);
  const repoRoot = deps.repoRoot || path.resolve(__dirname, "..", "..");
  refuseFrameworkRepo({ io, git, repoRoot, target, existing });
  if (existing.path === target && !existing.isDirectory) {
    throw new Refusal(4, `refused: ${target} is a file, not a folder. Nothing was written.`, ["."]);
  }
  if (!existing.isDirectory) {
    throw new Refusal(4, `refused: ${existing.path} is a file, so no folder can be made there. Nothing was written.`, [existing.path]);
  }
  if (existing.path === target) refuseLinksInside(io, target);

  const files = listTemplates(io, deps.templatesDir || templatesDirFor(io, repoRoot));
  if (!files.length) throw new Refusal(1, "the kit has no files to copy");
  for (const f of files) {
    f.to = path.join(target, f.rel);
    if (!insideTarget(target, f.to)) throw new Refusal(1, `a kit file would land outside the folder: ${f.rel}`);
  }

  const conflicts = findConflicts(io, target, files);
  if (conflicts.length) {
    throw new Refusal(
      4,
      `refused: these already exist in ${target}:\n${conflicts.map((c) => `  ${c}`).join("\n")}\nNothing was written. Use a new, empty folder.`,
      conflicts,
    );
  }

  const written = [];
  if (!opts.dryRun) {
    try {
      for (const f of files) {
        io.mkdirSync(path.dirname(f.to), { recursive: true });
        walkAncestors(io, path.dirname(f.to));
        io.writeFileSync(f.to, io.readFileSync(f.from), { flag: "wx" });
        written.push(f.rel);
      }
    } catch (err) {
      const stopped = err instanceof Refusal ? err : new Refusal(1, `could not finish the copy: ${err.message}`);
      stopped.message += `\nFiles already written: ${written.join(", ") || "none"}`;
      stopped.written = written;
      throw stopped;
    }
  }
  const names = files.map((f) => f.rel);
  const head = opts.dryRun ? `dry run: would write ${names.length} file(s) to ${target}` : `copied ${names.length} file(s) to ${target}`;
  return { code: 0, to: target, files: names, conflicts: [], message: [head, ...names.map((n) => `  ${n}`)].join("\n") };
}

function run(argv, deps = {}) {
  let opts = { json: argv.includes("--json"), dryRun: false };
  try {
    opts = parseArgs(argv);
    return { ...copy(opts, deps), dryRun: opts.dryRun, json: opts.json };
  } catch (err) {
    const code = err instanceof Refusal ? err.code : 1;
    const message = err instanceof Refusal ? err.message : `could not copy the kit: ${err.message}`;
    return { code, message, files: err.written || [], conflicts: err.conflicts || [], dryRun: opts.dryRun, json: opts.json };
  }
}

if (require.main === module) {
  const { json, ...result } = run(process.argv.slice(2));
  if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else (result.code === 0 ? process.stdout : process.stderr).write(`${result.message}\n`);
  process.exitCode = result.code;
}

module.exports = { run, insideTarget };
