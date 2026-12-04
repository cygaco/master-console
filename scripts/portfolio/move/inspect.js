"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { platformGate, fwd, key, isInside, driveOf, dataName, aliasProblem, makeRewriter } = require("./paths");
const { git, protect, readWorktreeRecords, findForeign, findNestedRepos, configHits, gitSafety, gitBusy, relativeAlternatesOutside, realish } = require("./git");
const { registryEntries } = require("./places");

function isNetworkPath(p) {
  return typeof p === "string" && /^[\\/]{2}/.test(p);
}
function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  }
}
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
  } catch (e) {
    return null;
  }
}

function inventory(root) {
  let files = 0;
  let bytes = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      continue;
    }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) stack.push(full);
      else {
        files++;
        try { bytes += fs.lstatSync(full).size; } catch (err) { }
      }
    }
  }
  return { files, bytes };
}

function dotGitFiles(roots, { maxDepth, maxEntries = 40000 }) {
  const out = [];
  let seen = 0;
  for (const root of roots) {
    const stack = [{ dir: root, depth: 0 }];
    while (stack.length && seen < maxEntries) {
      const { dir, depth } = stack.pop();
      let ents;
      try {
        ents = fs.readdirSync(dir, { withFileTypes: true });
      } catch (e) {
        continue;
      }
      for (const e of ents) {
        seen++;
        if (e.name === ".git") {
          if (e.isFile()) {
            try { out.push({ folder: fwd(dir), text: fs.readFileSync(path.join(dir, ".git"), "utf8") }); } catch (err) { }
          }
          continue;
        }
        if (e.isDirectory() && !e.isSymbolicLink() && e.name !== "node_modules" && depth < maxDepth) stack.push({ dir: path.join(dir, e.name), depth: depth + 1 });
      }
    }
  }
  return out;
}

function linksBackTo(r) {
  const m = typeof r.dotGitText === "string" && r.dotGitText.match(/^gitdir:s*(.*)$/m);
  return !!m && key(realish(path.resolve(r.recPath, m[1].trim()))) === key(realish(r.adminDir));
}

function goneText(r, repo) {
  return `A work-folder record of the git folder at ${fwd(repo)} names the folder ${r.recPath}, which is gone and was not found. The record is left alone and no command to remove it is printed here: a removal command deletes whatever is still in that folder. To see what git lists, run: git -C "${fwd(repo)}" worktree list. Tell us where the folder is, or settle the record yourself.`;
}

function findMissingElsewhere(records, from) {
  const wanted = new Map(records.map((r) => [key(r.adminDir), r]));
  const found = new Map();
  const roots = [path.resolve(from)];
  const parent = path.dirname(path.resolve(from));
  if (key(parent) !== key(from)) roots.push(parent);
  for (const f of dotGitFiles(roots, { maxDepth: 4 })) {
    const m = f.text.match(/^gitdir:\s*(.*)$/m);
    if (!m) continue;
    const admin = key(path.resolve(f.folder, m[1].trim()));
    if (wanted.has(admin) && !found.has(admin)) found.set(admin, f.folder);
  }
  return found;
}

function codexEntries(files, folder) {
  let n = 0;
  for (const f of files) {
    let txt;
    try { txt = fs.readFileSync(f, "utf8"); } catch (e) { continue; }
    for (const line of txt.split(/\r?\n/)) {
      const m = line.match(/^\s*\[projects\.(['"])(.*?)\1\]/);
      if (m && isInside(m[2].replace(/\\\\/g, "\\"), folder)) n++;
    }
  }
  return n;
}

function inspect({ from, to, places, registry, journal, host = null, platform = process.platform, processes = null, remoteTimeoutMs } = {}) {
  const plan = {
    version: 1, from: from ? fwd(from) : from, to: to ? fwd(to) : to, slug: null,
    blockers: [], offers: [], notes: [],
    git: null, worktrees: { inside: [], outside: [], missing: [] }, foreign: [], nested: [], configHits: [],
    claude: { dataFrom: null, dataTo: null, exists: false, files: 0, bytes: 0, entryFieldNames: [], codexEntries: 0 },
    installRecord: null, manifestSource: null, registry: null, products: [], processes: [],
  };
  const block = (code, text) => plan.blockers.push({ code, text });

  const gate = platformGate(platform);
  if (gate) {
    block("NOT_WINDOWS", gate);
    return plan;
  }
  if (isNetworkPath(from) || isNetworkPath(to)) {
    block("ALIAS", "A network path is not supported: use a folder on a local drive.");
    return plan;
  }
  from = plan.from;
  to = plan.to;
  protect(from, to);

  const fromAlias = lstatOrNull(from) && aliasProblem(from);
  if (fromAlias) {
    block("ALIAS", `The project folder: ${fromAlias}`);
    return plan;
  }
  const dotGit = lstatOrNull(path.join(from, ".git"));
  if (!dotGit || !dotGit.isDirectory()) {
    block("NOT_A_GIT_PROJECT", "This folder is not the main copy of a git project (it has no .git folder).");
    return plan;
  }
  const top = git(["rev-parse", "--show-toplevel"], from);
  if (top.code !== 0 || key(top.stdout.trim()) !== key(from)) {
    block("NOT_A_GIT_PROJECT", "Git does not see this folder as the top of its project.");
    return plan;
  }

  const cwd = process.cwd();
  if (isInside(cwd, from) || isInside(cwd, to)) block("CWD_INSIDE", "This window is inside the project. Open a new window somewhere else and run it again.");
  if (isInside(to, from) || isInside(from, to)) block("TARGET_EXISTS", "The new place and the project overlap.");
  else if (lstatOrNull(to)) block("TARGET_EXISTS", "Something already exists at the new place.");
  if (!lstatOrNull(path.dirname(to))) block("TARGET_PARENT_MISSING", "The folder that should hold the new place does not exist.");
  if (driveOf(from) !== driveOf(to)) block("OTHER_DRIVE", "The new place is on another drive; a move here only renames, so it must stay on the same drive.");
  for (const [p, what] of [[path.dirname(to), "The folder that holds the new place"], [places.claudeDir, "The Claude folder"]]) {
    const prob = p && aliasProblem(p);
    if (prob) block("ALIAS", `${what}: ${prob}`);
  }
  for (const [p, what] of [[places.recordsDir, "the records folder"], [places.claudeDir, "the Claude folder"], [places.claudeJson, "the Claude settings file"], [places.registryPath, "the project list"]]) {
    if (p && isInside(p, from)) block("PLACE_INSIDE_PROJECT", `${what[0].toUpperCase()}${what.slice(1)} sits inside the project, so it would move with it.`);
  }
  let unfinished = [];
  try { unfinished = (journal && journal.unfinished(places.recordsDir)) || []; } catch (e) { unfinished = []; block("UNFINISHED_MOVE", "The records of an earlier move could not be read. Look at them before moving anything."); }
  if (unfinished.length) block("UNFINISHED_MOVE", "An earlier move did not finish. Finish or undo it first.");

  const busy = gitBusy(from);
  if (busy.length) block("GIT_BUSY", "Git is in the middle of something in this project (a merge, rebase or similar). Finish it first.");

  const procFn = processes || require("./processes").processesUsing;
  const pr = procFn(from);
  if (pr.error) block("PROGRAM_IN_THE_WAY", pr.error);
  else {
    plan.processes = pr.names || [];
    if (plan.processes.length) block("PROGRAM_IN_THE_WAY", `Programs are still using the project: ${plan.processes.join(", ")}. Close them first.`);
  }

  plan.git = gitSafety(from, { remoteTimeoutMs });
  for (const line of plan.git.unreadable) block("GIT_UNREADABLE", `${line} Nothing can be listed truthfully until it can be read; fix that first.`);
  for (const r of plan.git.remotes) {
    let visibility = "unknown";
    let triggers = { deployments: null, pushWorkflows: null };
    if (host && r.kind === "github") {
      try { visibility = host.visibility(r.url) || "unknown"; } catch (e) { visibility = "unknown"; }
      try { triggers = host.triggers(r.url) || triggers; } catch (e) { }
    }
    r.visibility = ["private", "public"].includes(visibility) ? visibility : "unknown";
    r.triggers = triggers;
  }
  if (plan.git.dirty.length) plan.offers.push({ code: "SAVE_AS_IS", text: "Save the changed tracked files as one commit first (git hooks run)." });
  const onlyHere = plan.git.branches.some((b) => b.onlyHere || (b.aheadOfRemote || 0) > 0) || plan.git.stashes > 0;
  if (onlyHere) {
    if (plan.git.remotes.some((r) => r.kind === "github" && r.answered && r.visibility === "private")) {
      plan.offers.push({ code: "BACKUP_PUSH", text: "Copy the work that exists only here into a private backup area on GitHub (nothing ordinary is pushed)." });
    } else plan.notes.push("No backup copy is offered: it needs a private GitHub repository that answers.");
  }

  const records = readWorktreeRecords(from);
  const elsewhere = records.some((r) => r.missing) ? findMissingElsewhere(records.filter((r) => r.missing), from) : new Map();
  for (const r of records) {
    if (r.missing) {
      const foundAt = elsewhere.get(key(r.adminDir)) || null;
      plan.worktrees.missing.push({ ...r, foundAt });
      if (foundAt) plan.blockers.push({ code: "WORK_FOLDER_LINK_BROKEN", record: key(r.adminDir), text: "A work folder's record names a folder that is gone, but the folder exists elsewhere. Repair the link first; nothing is removed." });
      else block("WORK_FOLDER_GONE", goneText(r, from));
    } else {
      if (isInside(realish(r.recPath), realish(from))) plan.worktrees.inside.push(r);
      else plan.worktrees.outside.push(r);
      if (!linksBackTo(r)) block("WORK_FOLDER_NOT_OURS", "A work folder is recorded by this project but its own link file does not point back here, so it may belong to another project. It is left alone; look at it first.");
    }
  }
  plan.foreign = findForeign(from);
  for (const f of plan.foreign) {
    const back = f.adminGitdirText ? key(path.resolve(f.adminDir, f.adminGitdirText)) : null;
    if (back !== key(path.join(f.folder, ".git"))) {
      block("WORK_FOLDER_LINK_BROKEN", "A work folder of another project inside this one is already linked wrongly. Repair it first.");
      break;
    }
  }
  const nested = findNestedRepos(from);
  for (const repo of nested.repos) {
    const recs = readWorktreeRecords(repo);
    if (!recs.length) continue;
    plan.nested.push({ repo, records: recs });
    for (const r of recs) {
      if (r.missing) block("WORK_FOLDER_GONE", goneText(r, repo));
      if (!r.missing && !linksBackTo(r)) {
        block("WORK_FOLDER_NOT_OURS", "A work folder of a repo inside this project does not link back to that repo, so it may belong to another project. It is left alone; look at it first.");
        break;
      }
    }
  }
  if (nested.bounded) plan.notes.push(`Repos inside the project were looked for down to ${nested.maxDepth} levels; anything deeper was not looked at.`);
  plan.configHits = configHits(from, from);
  for (const repo of [from, ...nested.repos]) {
    for (const a of relativeAlternatesOutside(repo, from)) {
      block("ALTERNATES_RELATIVE", `The git object store list ${a.file} has the relative entry "${a.entry}", which points outside the project and would point somewhere else after the move. Change it to a full path first.`);
    }
  }

  const dataFrom = fwd(path.join(places.claudeDir, "projects", dataName(from)));
  const dataTo = fwd(path.join(places.claudeDir, "projects", dataName(to)));
  plan.claude.dataFrom = dataFrom;
  plan.claude.dataTo = dataTo;
  const dst = lstatOrNull(dataTo);
  if (dst) block("TARGET_EXISTS", "The Claude history folder for the new place already exists; it is not merged.");
  if (lstatOrNull(dataFrom)) {
    plan.claude.exists = true;
    const inv = inventory(dataFrom);
    plan.claude.files = inv.files;
    plan.claude.bytes = inv.bytes;
  }
  const cj = places.claudeJson && readJson(places.claudeJson);
  if (cj && cj.projects && typeof cj.projects === "object") {
    const names = new Set();
    for (const k of Object.keys(cj.projects)) {
      if (key(k.replace(/\\/g, "/")) === key(from)) Object.keys(cj.projects[k] || {}).forEach((n) => names.add(n));
    }
    plan.claude.entryFieldNames = [...names].sort();
  }
  plan.claude.codexEntries = codexEntries(places.codexConfigs || [], from);

  const rw = makeRewriter(from, to);
  const irFile = path.join(from, ".claude", "framework-installed.json");
  const ir = readJson(irFile);
  if (ir && typeof ir.target === "string" && rw(ir.target).count > 0) {
    plan.installRecord = { file: fwd(irFile), fields: [{ name: "target", old: ir.target, new: rw(ir.target).text }] };
  }
  const mfFile = path.join(from, ".claude", "manifest.json");
  const mf = readJson(mfFile);
  const src = mf && mf.mc && typeof mf.mc.source === "string" ? mf.mc.source : null;
  if (src && rw(src).count > 0) plan.manifestSource = { file: fwd(mfFile), old: src, new: rw(src).text };

  for (const { slug, entry } of registryEntries(registry)) {
    if (entry && typeof entry.repo_path === "string" && key(entry.repo_path) === key(from)) {
      plan.slug = slug;
      plan.registry = { slug, entry };
    }
    if (entry && typeof entry.repo_path === "string") {
      const file = path.join(entry.repo_path, ".claude", "framework-installed.json");
      const rec = readJson(file);
      if (rec && typeof rec.source === "string" && isInside(rec.source, from) && key(entry.repo_path) !== key(from)) {
        plan.products.push({ slug, file: fwd(file) });
      }
    }
  }
  return plan;
}

function canonical(v, parentKey) {
  if (Array.isArray(v)) return v.map((x) => canonical(x));
  if (v && typeof v === "object") {
    const o = {};
    for (const k of Object.keys(v).sort()) {
      if (k === "lastFetchAt" || (k === "deployments" && parentKey === "triggers")) continue;
      o[k] = canonical(v[k], k);
    }
    return o;
  }
  return v;
}
function planId(plan) {
  return crypto.createHash("sha256").update(JSON.stringify(canonical(plan))).digest("hex");
}

module.exports = { inspect, planId };
