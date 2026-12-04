"use strict";
const fs = require("fs");
const path = require("path");
const P = require("./paths");
const { git, readWorktreeRecords, findForeign, configHits, alternatesEntries, realish } = require("./git");
const journalMod = require("./journal");
const { addSnap, restoreSnap, shaFile } = require("./snapshot");
const { saveAsIs, undoSaveAsIs, saveAsIsNote } = require("./save-as-is");
const { copyClaudeData, removeClaudeCopy } = require("./claude-copy");
const { inspect, planId } = require("./inspect");
const { registryEntries } = require("./places");

const { fwd, key, isInside, makeRewriter, MoveRefusal } = P;
const refuse = (text, code = 1) => new MoveRefusal(text, code);
const exists = (p) => { try { fs.lstatSync(p); return true; } catch (e) { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } };
const sleep = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const lines = (s) => String(s).split(/\r?\n/).filter(Boolean);

function locateString(text, keys) {
  let i = 0;
  const n = text.length;
  const ws = () => { while (i < n && /\s/.test(text[i])) i++; };
  const str = () => {
    const s = i + 1;
    i++;
    while (i < n && text[i] !== '"') { if (text[i] === "\\") i++; i++; }
    const e = i;
    i++;
    return { s, e };
  };
  const skip = () => {
    ws();
    const c = text[i];
    if (c === '"') { str(); return; }
    if (c === "{" || c === "[") {
      const close = c === "{" ? "}" : "]";
      i++;
      ws();
      while (i < n && text[i] !== close) {
        if (c === "{") { ws(); str(); ws(); i++; }
        skip();
        ws();
        if (text[i] === ",") i++;
        ws();
      }
      i++;
      return;
    }
    while (i < n && !/[,}\]\s]/.test(text[i])) i++;
  };
  let found = null;
  const walk = (depth) => {
    ws();
    if (text[i] !== "{") { skip(); return; }
    i++;
    ws();
    while (i < n && text[i] !== "}") {
      ws();
      if (text[i] !== '"') return;
      const k = str();
      let name;
      try { name = JSON.parse('"' + text.slice(k.s, k.e) + '"'); } catch (e) { return; }
      ws();
      i++;
      ws();
      if (name === keys[depth]) {
        if (depth === keys.length - 1) {
          if (text[i] === '"') { const v = str(); found = { start: v.s, end: v.e }; } else skip();
        } else walk(depth + 1);
      } else skip();
      if (found) return;
      ws();
      if (text[i] === ",") i++;
      ws();
    }
  };
  walk(0);
  return found;
}

function rewriteJsonString(text, keys, rw) {
  const loc = locateString(text, keys);
  if (!loc) return null;
  const raw = text.slice(loc.start, loc.end);
  let decoded;
  try { decoded = JSON.parse('"' + raw + '"'); } catch (e) { return null; }
  const want = rw(decoded);
  if (!want.count) return null;
  const out = text.slice(0, loc.start) + rw(raw).text + text.slice(loc.end);
  let back;
  try { back = keys.reduce((o, k) => o[k], JSON.parse(out.replace(/^﻿/, ""))); } catch (e) { return null; }
  return back === want.text ? out : null;
}

function renameRetry(a, b, say) {
  for (let i = 1; i <= 5; i++) {
    try { fs.renameSync(a, b); return; } catch (e) {
      if (e.code === "EXDEV") throw refuse("The new place is on another drive. Nothing has changed.");
      if (!["EPERM", "EBUSY", "EACCES"].includes(e.code) || i === 5) throw e;
      if (say) say(`A program is still holding the folder; trying again in 2 seconds (${i}/5).`);
      sleep(2000);
    }
  }
}
function origKey(file, k) {
  try {
    const v = k.split(".").pop();
    const m = fs.readFileSync(file, "utf8").match(new RegExp("^[ \\t]*(" + escRe(v) + ")[ \\t]*=", "im"));
    return m ? k.slice(0, k.length - v.length) + m[1] : k;
  } catch (e) { return k; }
}
function worktreeList(repo) {
  const r = git(["worktree", "list", "--porcelain"], repo);
  return lines(r.stdout).filter((l) => l.startsWith("worktree ")).map((l) => fwd(l.slice(9)));
}
function trackedChanges(repo) {
  const r = git(["status", "--porcelain", "--untracked-files=no"], repo);
  if (r.code !== 0) return null;
  return lines(r.stdout).map((l) => l.slice(3).replace(/^"|"$/g, ""));
}
function upstreamOf(repo, name) {
  const rem = git(["config", "--get", `branch.${name}.remote`], repo).stdout.trim();
  const mer = git(["config", "--get", `branch.${name}.merge`], repo).stdout.trim();
  return rem && mer ? `${rem}/${mer.replace(/^refs\/heads\//, "")}` : null;
}
function linkProblems(mainRepo, recs) {
  const bad = [];
  for (const w of recs) {
    const dotGit = path.join(w.path, ".git");
    let g = "";
    try { g = fs.readFileSync(dotGit, "utf8").trim(); } catch (e) { bad.push("a work folder has no link file"); continue; }
    const m = g.match(/^gitdir:\s*(.*)$/m);
    const admin = path.join(mainRepo, ".git", "worktrees", w.id);
    if (!m || key(realish(path.resolve(w.path, m[1].trim()))) !== key(realish(admin))) { bad.push("a work folder's link to the project is wrong"); continue; }
    let back = "";
    try { back = fs.readFileSync(path.join(admin, "gitdir"), "utf8").trim(); } catch (e) { bad.push("a work-folder record is missing"); continue; }
    if (key(realish(path.resolve(admin, back))) !== key(realish(dotGit))) { bad.push("a work-folder record points elsewhere"); continue; }
    const r = git(["rev-parse", "--git-common-dir"], w.path);
    if (r.code !== 0 || key(path.resolve(w.path, r.stdout.trim())) !== key(path.join(mainRepo, ".git"))) bad.push("git does not find the project from a work folder");
  }
  return bad;
}
function foreignProblem(f) {
  const r = git(["rev-parse", "--git-common-dir"], f.folder);
  if (r.code !== 0 || key(path.resolve(f.folder, r.stdout.trim())) !== key(path.join(f.mainRepo, ".git"))) return "a work folder of another project is not linked properly";
  let g = "";
  try { g = fs.readFileSync(path.join(f.adminDir, "gitdir"), "utf8").trim(); } catch (e) { return "the record of another project's work folder cannot be read"; }
  if (key(path.resolve(f.adminDir, g)) !== key(path.join(f.folder, ".git"))) return "the record of another project's work folder points elsewhere";
  return null;
}

function prepare(plan) {
  const out = JSON.parse(JSON.stringify(plan));
  if (!out.worktrees || !out.worktrees.missing) return out;
  const fixable = out.worktrees.missing.filter((r) => r.foundAt);
  const foreignBad = (out.foreign || []).some((f) => {
    const back = f.adminGitdirText ? key(path.resolve(f.adminDir, f.adminGitdirText)) : null;
    return back !== key(path.join(f.folder, ".git"));
  });
  if (fixable.length && !foreignBad) {
    const lift = new Set(fixable.map((r) => key(r.adminDir)));
    out.blockers = out.blockers.filter((b) => !(b.code === "WORK_FOLDER_LINK_BROKEN" && b.record && lift.has(b.record)));
    out.notes.push(`${fixable.length} work-folder ${fixable.length === 1 ? "record names" : "records name"} a folder that is gone but exists elsewhere; the link is repaired before the move. Nothing is removed.`);
  }
  return out;
}

function undoLine(ctx, from, to) {
  const rec = ctx.recordsFlag ? ` --records "${fwd(ctx.recordsFlag)}"` : "";
  return `node "${fwd(ctx.tool)}" --undo "${fwd(from)}" "${fwd(to)}"${rec}`;
}

function entryFor(jr, file, from) {
  const k = key(file);
  jr.files = jr.files || [];
  if (jr.files.some((e) => e.k === k)) return null;
  const snap = addSnap(jr, file);
  const rel = isInside(file, from) ? fwd(file).slice(fwd(from).length + 1) : null;
  const e = { k, rel, snap, afterSha: undefined };
  jr.files.push(e);
  return e;
}
function curPath(e, root) { return e.rel !== null && e.rel !== "" ? path.join(root, e.rel) : e.snap.file; }
function settleAll(jr, root) { for (const e of jr.files || []) e.afterSha = shaFile(curPath(e, root)); }
function diskRoot(jr) { return exists(jr.to) && !exists(jr.from) ? jr.to : jr.from; }

function discard(jr, recordsDir) {
  try { fs.unlinkSync(jr.file); } catch (e) { }
  try { fs.rmSync(path.join(path.dirname(jr.file), "snaps", jr.stamp), { recursive: true, force: true }); } catch (e) { }
  try { fs.rmdirSync(path.join(path.dirname(jr.file), "snaps")); } catch (e) { }
  try { fs.rmdirSync(recordsDir); } catch (e) { }
}

function undoCore(ctx, jr, { checkProcesses = true, rollback = false } = {}) {
  const say = ctx.say;
  const { from, to } = jr;
  const fromE = exists(from);
  const toE = exists(to);
  if (fromE && toE) throw refuse("Both the old and the new folder exist, so it is not clear what to put back. Nothing was changed.");
  if (!fromE && !toE) throw refuse("Neither the old nor the new folder exists. Nothing was changed.");
  const root = toE ? to : from;
  if (isInside(process.cwd(), root)) throw refuse("This window is inside the project. Open a new window somewhere else and run it again.");
  if (checkProcesses && toE) {
    const procFn = ctx.processes || require("./processes").processesUsing;
    const pr = procFn(to);
    if (pr.error) throw refuse(pr.error);
    if (pr.names && pr.names.length) throw refuse(`Programs are still using the project: ${pr.names.join(", ")}. Close them first.`);
  }
  jr.state = "undoing";
  journalMod.saveJ(jr);
  const left = [];

  for (const e of [...(jr.files || [])].reverse()) {
    const cur = curPath(e, root);
    const r = restoreSnap({ ...e.snap, file: cur }, { expectSha: e.afterSha });
    if (r !== "restored") left.push(`${fwd(cur)}: ${r.replace(/^left: /, "")}`);
  }
  if (jr.registry) {
    let bytes = null;
    try { bytes = fs.readFileSync(jr.registry.store); } catch (e) { }
    if (!bytes) left.push("the project list: the saved copy cannot be read");
    else {
      const left0 = typeof jr.registry.afterSha === "string" ? jr.registry.afterSha : "no-record-of-what-the-move-left";
      const r = ctx.registry.restoreRaw({ path: jr.registry.path, bytes, sha: jr.registry.sha }, { expectSha: left0 });
      if (r !== "restored") left.push(`the project list: ${r.replace(/^left: /, "")}`);
    }
  }
  for (const d of [...(jr.data || [])].reverse()) {
    if (d.state === "published") {
      const r = removeClaudeCopy(d);
      if (r !== "removed") left.push(`the Claude history copy: ${r.replace(/^left: /, "")}`);
    }
  }
  journalMod.saveJ(jr);

  if (toE) {
    try { renameRetry(to, from, say); } catch (e) { left.push(`the folder could not be renamed back (${e.code || e.message})`); }
  }
  if (jr.saveAsIs && Array.isArray(jr.saveAsIs.snaps) && jr.saveAsIs.snaps.length) {
    if (left.length) {
      left.push(saveAsIsNote(jr));
    } else {
      for (const r of undoSaveAsIs(jr)) if (r.result !== "restored") left.push(r.file ? `${fwd(r.file)}: ${r.result.replace(/^left: /, "")}` : r.result.replace(/^left: /, ""));
    }
  }
  jr.state = left.length ? "undo-incomplete" : rollback ? "rolledback" : "undone";
  jr.undoneAt = new Date().toISOString();
  journalMod.saveJ(jr);
  return left;
}

function undo(ctx, { from, to } = {}) {
  const say = ctx.say;
  const { recordsDir } = ctx.places;
  try {
    if (!from || !to) throw refuse("Say which move to undo: the old place and the new place.");
    journalMod.acquireLock(recordsDir);
  } catch (e) {
    if (e instanceof MoveRefusal) { say(e.message); return { code: 1 }; }
    throw e;
  }
  try {
    const jr = journalMod.findJournal(recordsDir, { from, to });
    if (!jr) throw refuse("There is no record of a move between these two places, so nothing was changed.");
    journalMod.validateJournal(jr, {
      recordsDir,
      claudeDir: ctx.places.claudeDir,
      registryPath: ctx.registry.registryPath(),
      products: registryEntries(ctx.registry)
        .filter((x) => x.entry && typeof x.entry.repo_path === "string")
        .map((x) => path.join(x.entry.repo_path, ".claude", "framework-installed.json")),
    });
    if (["undone", "rolledback", "undone-with-notes"].includes(jr.state)) throw refuse("That move was already undone. Nothing was changed.");
    const left = undoCore(ctx, jr, {});
    if (left.length) {
      say("The undo is NOT complete. These were left as they are:");
      for (const l of left) say(`  ${l}`);
      say(`Fix them and run the same line again: ${undoLine(ctx, from, to)}`);
      return { code: 3, journal: jr, left };
    }
    say("Undone: the project is back at its old place and the files the move changed are back as they were.");
    if ((jr.data || []).length) say("The Claude history copy was removed; the original was never touched.");
    if (jr.saveAsIs && jr.saveAsIs.commit) say("Git's stored commit data is not part of this: a save-as-is commit leaves its (now unreferenced) commit in git's object store.");
    return { code: 0, journal: jr, left };
  } catch (e) {
    if (e instanceof MoveRefusal) { say(e.message); return { code: e.code || 1 }; }
    throw e;
  } finally {
    journalMod.releaseLock(recordsDir);
    try { fs.rmdirSync(recordsDir); } catch (e) { }
  }
}

function verify(ctx, plan, jr) {
  const { from, to } = plan;
  const rw = makeRewriter(from, to);
  const map = (p) => { const r = realish(p); return isInside(r, from) ? to + r.slice(fwd(from).length) : r; };
  const items = [];
  const ok = (text) => items.push({ ok: true, text });
  const bad = (text) => items.push({ ok: false, text });

  if (exists(from)) bad("The old folder exists again."); else ok("The old folder is gone.");

  const rewritten = new Set((jr.rewrittenFiles || []).map((f) => key(f)));
  const tc = trackedChanges(to);
  if (tc === null) bad("Git could not report the state of the project at the new place.");
  else {
    const stray = tc.filter((f) => !rewritten.has(key(path.join(to, f))));
    if (stray.length) bad(`${stray.length} tracked ${stray.length === 1 ? "file shows" : "files show"} as changed.`);
    else ok("No tracked file changed except the install record the move rewrote." );
  }

  const recs = readWorktreeRecords(to);
  const pre = jr.worktreePre || { records: [], list: [] };
  if (recs.length !== pre.records.length) bad(`There are ${recs.length} work-folder records now and there were ${pre.records.length}.`);
  const goneNow = recs.filter((r) => r.missing);
  for (const r of goneNow) bad(`A work-folder record names the folder ${r.recPath}, which is gone.`);
  const mapped = recs.filter((r) => !r.missing).map((r) => ({ id: r.id, path: r.recPath }));
  const lp = linkProblems(to, mapped);
  if (lp.length) bad(`${lp.length} work-folder link${lp.length === 1 ? " is" : "s are"} not right (${lp[0]}).`);
  else if (!goneNow.length) ok(`Work-folder links are right in both directions (${mapped.length}).`);
  const goneKeys = new Set(pre.records.filter((r) => r.missing).map((r) => key(r.recPath)));
  const want = pre.list.map((x) => (goneKeys.has(key(realish(x))) ? key(realish(x)) : key(map(x)))).sort();
  const now = worktreeList(to).map((x) => key(realish(x))).sort();
  if (now.length !== want.length || now.some((x, i) => x !== want[i])) bad("The list of work folders is not the list from before the move (with the old place mapped to the new).");
  else ok("The list of work folders is the same as before.");
  for (const f of pre.foreign || []) {
    const p = foreignProblem({ folder: map(f.folder), mainRepo: map(f.mainRepo), adminDir: map(f.adminDir) });
    if (p) bad(`${p}.`);
  }

  for (const n of pre.nested || []) {
    const nrecs = readWorktreeRecords(map(n.repo));
    if (nrecs.length !== n.records.length) bad(`A repo inside the project has ${nrecs.length} work-folder records now and had ${n.records.length}.`);
    const nGone = nrecs.filter((r) => r.missing);
    for (const r of nGone) bad(`A work-folder record of a repo inside the project names the folder ${r.recPath}, which is gone.`);
    const nl = linkProblems(map(n.repo), nrecs.filter((r) => !r.missing).map((r) => ({ id: r.id, path: r.recPath })));
    if (nl.length) bad(`${nl.length} work-folder link${nl.length === 1 ? " of a repo inside the project is" : "s of repos inside the project are"} not right (${nl[0]}).`);
    else if (!nGone.length && nrecs.length) ok("Work-folder links of a repo inside the project are right in both directions.");
  }

  const left = configHits(to, from);
  if (left.length) bad(`${left.length} git ${left.length === 1 ? "setting still names" : "settings still name"} the old place.`);
  else ok("No git setting names the old place.");

  const altRepos = [to, ...(pre.nested || []).map((n) => map(n.repo))];
  const altAll = [];
  for (const r of altRepos) altAll.push(...alternatesEntries(r));
  const altBad = altAll.filter((a) => a.target === null);
  for (const a of altBad) bad(`An object-store entry in ${a.file} names ${a.entry}, which is not a folder that exists now: git cannot reach the history kept there.`);
  if (altAll.length && !altBad.length) ok(`Every object-store entry names a folder that exists (${altAll.length}).`);

  const hp = git(["config", "--local", "core.hooksPath"], to).stdout.trim();
  if (hp) {
    if (!isDir(path.resolve(to, hp))) bad("The folder the project's git hooks come from does not exist.");
    else ok("The git hooks folder exists.");
  }

  for (const r of plan.git.remotes) {
    if (!r.answered) continue;
    const url = git(["config", "--get", `remote.${r.name}.url`], to).stdout.trim();
    if (url !== r.url) bad("A remote's address is not what it was.");
    const ls = git(["ls-remote", "--heads", "--", r.name], to, { timeoutMs: 30000 });
    if (ls.code !== 0) bad(`A remote (${r.kind === "github" ? "GitHub" : r.name}) did not answer at the new place.`);
    else ok(`The remote ${r.kind === "github" ? "on GitHub " : ""}answers.`);
  }
  const upBad = plan.git.branches.filter((b) => upstreamOf(to, b.name) !== b.upstream);
  if (upBad.length) bad(`${upBad.length} ${upBad.length === 1 ? "branch has" : "branches have"} a different upstream than before.`);
  else ok("Every branch has the same upstream as before.");

  for (const d of jr.data || []) if (d.state !== "published") bad("The Claude history copy is not complete.");
  return items;
}

function move(ctx, planIn, opts = {}) {
  const say = ctx.say;
  const { places } = ctx;
  const { from, to } = planIn;
  const recordsDir = places.recordsDir;
  try {
    journalMod.acquireLock(recordsDir);
  } catch (e) {
    if (e instanceof MoveRefusal) { say(e.message); return { code: 1 }; }
    throw e;
  }
  let jr = null;
  let changed = false;
  let renamed = false;
  try {
    const fresh = prepare(inspect({ from, to, places, registry: ctx.registry, journal: journalMod, host: ctx.host || null, processes: ctx.processes || null, platform: ctx.platform }));
    if (planId(fresh) !== planId(planIn)) throw refuse("Something changed since the list was made. Nothing was changed; run it again without --apply to see the new list.");
    if (fresh.blockers.length) throw refuse(fresh.blockers[0].text);
    const plan = fresh;
    if (plan.git.dirty.length && !opts.saveAsIs) {
      throw refuse("Tracked files have unsaved changes. Run the same line again with --save-as-is to save them as one commit first, or save them yourself. Nothing was changed.");
    }
    const rw = makeRewriter(from, to);
    const map = (p) => (isInside(p, from) ? to + fwd(p).slice(fwd(from).length) : fwd(p));

    jr = journalMod.openJournal(recordsDir, { from, to, tool: "move" });
    jr.files = [];
    journalMod.saveJ(jr);

    if (plan.git.dirty.length) {
      changed = true;
      const r = saveAsIs(from, jr, { message: "Save unsaved changes before a folder move (local commit, not pushed)" });
      say(r.commit ? "Saved the tracked changes as one local commit (nothing was pushed)." : "There was nothing to save.");
    }

    const linkFiles = (recs) => {
      for (const r of recs) {
        entryFor(jr, path.join(r.adminDir, "gitdir"), from);
        if (!r.missing) entryFor(jr, path.join(r.recPath, ".git"), from);
      }
    };
    linkFiles(readWorktreeRecords(from));
    for (const n of plan.nested || []) linkFiles(readWorktreeRecords(n.repo));
    journalMod.saveJ(jr);

    const found = plan.worktrees.missing.filter((r) => r.foundAt);
    if (found.length) {
      changed = true;
      for (const r of found) {
        entryFor(jr, path.join(r.adminDir, "gitdir"), from);
        entryFor(jr, path.join(r.foundAt, ".git"), from);
      }
      journalMod.saveJ(jr);
      const rep = git(["worktree", "repair", ...found.map((r) => r.foundAt)], from, { write: true });
      if (rep.code !== 0) throw refuse("A work folder's link could not be repaired, so nothing was moved.");
      const still = readWorktreeRecords(from).filter((r) => r.missing && found.some((f) => key(f.adminDir) === key(r.adminDir)));
      if (still.length) throw refuse("A work folder's link could not be repaired, so nothing was moved.");
      say(`Repaired the link of ${found.length} work ${found.length === 1 ? "folder" : "folders"} before the move.`);
    }
    settleAll(jr, from);

    const recsPre = readWorktreeRecords(from);
    const foreign = findForeign(from);
    jr.worktreePre = {
      records: recsPre.map((r) => ({ id: r.id, adminDir: r.adminDir, recPath: r.recPath, missing: r.missing })),
      list: worktreeList(from),
      foreign: foreign.map((f) => ({ folder: f.folder, mainRepo: f.mainRepo, adminDir: f.adminDir })),
      nested: (plan.nested || []).map((n) => ({ repo: n.repo, records: readWorktreeRecords(n.repo).map((r) => ({ id: r.id, adminDir: r.adminDir, recPath: r.recPath, missing: r.missing })) })),
    };
    const hits = configHits(from, from);
    const sources = [];
    for (const r of recsPre) if (!r.missing) { sources.push(path.join(r.adminDir, "gitdir")); sources.push(path.join(r.recPath, ".git")); }
    for (const f of foreign) { sources.push(path.join(f.adminDir, "gitdir")); sources.push(path.join(f.folder, ".git")); }
    for (const n of jr.worktreePre.nested) for (const r of n.records) { sources.push(path.join(r.adminDir, "gitdir")); if (!r.missing) sources.push(path.join(r.recPath, ".git")); }
    for (const h of hits) sources.push(h.file);
    if (plan.installRecord) sources.push(plan.installRecord.file);
    if (plan.manifestSource) sources.push(plan.manifestSource.file);
    for (const p of plan.products) sources.push(p.file);
    for (const f of sources) entryFor(jr, f, from);
    let regRaw = null;
    if (plan.registry) {
      regRaw = ctx.registry.readRaw();
      if (regRaw && regRaw.bytes) {
        const s = addSnap(jr, regRaw.path);
        jr.registry = { slug: plan.registry.slug, path: regRaw.path, store: s.store, sha: regRaw.sha, afterSha: undefined };
      }
    }
    jr.snapshotted = true;
    journalMod.saveJ(jr);

    changed = true;
    jr.state = "renaming";
    journalMod.saveJ(jr);
    try { renameRetry(from, to, say); } catch (e) {
      if (e instanceof MoveRefusal) throw e;
      throw refuse(`The folder could not be renamed (${e.code || e.message}). Close every program that uses it and run the line again.`);
    }
    renamed = true;
    jr.state = "renamed";
    journalMod.saveJ(jr);
    say("Renamed the project folder.");

    const post = (fn) => {
      let failed = null;
      try { fn(); } catch (e) { failed = e; }
      try { settleAll(jr, to); journalMod.saveJ(jr); } catch (e) { if (!failed) failed = e; }
      if (failed) throw failed;
    };
    const written = (file) => {
      const k = key(isInside(file, to) ? from + fwd(file).slice(fwd(to).length) : file);
      const e = (jr.files || []).find((x) => x.k === k);
      if (e) { e.afterSha = shaFile(curPath(e, to)); journalMod.saveJ(jr); }
    };

    post(() => {
      const done = new Set();
      for (const h of configHits(to, from)) {
        if (h.key === "alternates") {
          const k = `${h.file}|alt`;
          if (done.has(k)) continue;
          done.add(k);
          const t = fs.readFileSync(h.file, "utf8");
          try { fs.writeFileSync(h.file, rw(t).text); } finally { written(h.file); }
          continue;
        }
        if (h.value === null) continue;
        const k = `${key(h.file)}|${h.key}|${h.value}`;
        if (done.has(k)) continue;
        done.add(k);
        const r = git(["config", "--file", h.file, "--fixed-value", "--replace-all", "--", origKey(h.file, h.key), rw(h.value).text, h.value], to, { write: true });
        written(h.file);
        if (r.code !== 0) throw new Error("a git setting could not be rewritten");
      }
    });

    post(() => {
      const paths = jr.worktreePre.records.filter((r) => !r.missing).map((r) => map(r.recPath));
      let batch = [];
      let len = 0;
      const flush = () => {
        if (!batch.length) return;
        const r = git(["worktree", "repair", ...batch], to, { write: true });
        settleAll(jr, to); journalMod.saveJ(jr);
        if (r.code !== 0) throw new Error("work-folder links could not be repaired");
        batch = [];
        len = 0;
      };
      for (const p of paths) { if (len + p.length + 3 > 7000) flush(); batch.push(p); len += p.length + 3; }
      flush();
      for (const f of jr.worktreePre.foreign) {
        const r = git(["worktree", "repair", map(f.folder)], map(f.mainRepo), { write: true });
        settleAll(jr, to); journalMod.saveJ(jr);
        if (r.code !== 0) throw new Error("a work folder of another project could not be repaired");
      }
      for (const n of jr.worktreePre.nested) {
        const named = n.records.filter((r) => !r.missing).map((r) => map(r.recPath));
        if (!named.length) continue;
        const r = git(["worktree", "repair", ...named], map(n.repo), { write: true });
        settleAll(jr, to); journalMod.saveJ(jr);
        if (r.code !== 0) throw new Error("a work folder of a repo inside the project could not be repaired");
      }
    });
    say("Repaired the work-folder links and the git settings that named the old place.");

    if (plan.claude.exists) {
      const c = copyClaudeData({ srcDir: plan.claude.dataFrom, dstDir: plan.claude.dataTo, J: jr });
      say(`Claude history: ${c.files} ${c.files === 1 ? "file was" : "files were"} copied to the new place's history folder; the old one is kept.`);
    } else say("Claude history: none was found for this folder, so none was copied.");

    jr.rewrittenFiles = [];
    post(() => {
      const edit = (file, keys, label) => {
        const text = fs.readFileSync(file, "utf8");
        const out = rewriteJsonString(text, keys, rw);
        if (out === null) throw new Error(`${label} could not be rewritten`);
        try { fs.writeFileSync(file, out); } finally { written(file); }
      };
      if (plan.installRecord) {
        const f = map(plan.installRecord.file);
        edit(f, ["target"], "the install record");
        jr.rewrittenFiles.push(f);
      }
      if (plan.manifestSource) {
        const f = map(plan.manifestSource.file);
        edit(f, ["mc", "source"], "the manifest");
        jr.rewrittenFiles.push(f);
      }
      for (const p of plan.products) edit(p.file, ["source"], "a registered product's record");
    });
    if (plan.installRecord || plan.manifestSource) say("Updated the project's own install record to the new place.");
    if (plan.products.length) say(`Updated ${plan.products.length} registered ${plan.products.length === 1 ? "product" : "products"} that pointed into this project.`);

    if (jr.registry) {
      try { ctx.registry.setRepoPath(plan.registry.slug, to, { log: false }); }
      finally { jr.registry.afterSha = ctx.registry.readRaw().sha; journalMod.saveJ(jr); }
      say("Updated the project list entry.");
    }
    jr.state = "rewritten";
    journalMod.saveJ(jr);

    say("");
    say("Checking that everything is as expected...");
    const items = verify(ctx, plan, jr);
    for (const it of items) say(`  ${it.ok ? "ok" : "NOT OK"}: ${it.text}`);
    say(`No fetch was run; to update from GitHub run: git -C "${to}" fetch`);

    say("");
    if (plan.claude.entryFieldNames.length) say(`Claude Code keeps settings for the old folder in its own user-level file (fields: ${plan.claude.entryFieldNames.join(", ")}); they were not edited.`);
    if (plan.claude.codexEntries) say(`${plan.claude.codexEntries} Codex ${plan.claude.codexEntries === 1 ? "entry names" : "entries name"} the old folder; not edited.`);
    say("Claude Code will ask again to trust the new folder and for the tool permissions it stores per folder.");

    const allOk = items.every((i) => i.ok);
    jr.state = allOk ? "done" : "done-with-notes";
    jr.finishedAt = new Date().toISOString();
    journalMod.saveJ(jr);
    say("");
    say(`To undo, run: ${undoLine(ctx, from, to)}`);
    if (allOk) { say("DONE: everything is as expected."); return { code: 0, journal: jr, items }; }
    say(`NOT AS EXPECTED: ${items.filter((i) => !i.ok).map((i) => i.text).join(" ")}`);
    return { code: 3, journal: jr, items };
  } catch (e) {
    const text = e instanceof MoveRefusal ? e.message : `The move stopped: ${e && e.message ? e.message : e}`;
    if (!jr) { say(text); return { code: 1 }; }
    if (!renamed) {
      if (!changed) { discard(jr, recordsDir); say(text); return { code: 1 }; }
      try {
        settleAll(jr, from);
        const left = undoCore(ctx, jr, { checkProcesses: false, rollback: true });
        if (!left.length) { say(text); say("Nothing has changed: everything that was touched is back as it was."); return { code: 1, journal: jr }; }
        say(text);
        say("Some files could not be put back: " + left.join("; "));
        say(`To finish going back, run: ${undoLine(ctx, from, to)}`);
        return { code: 3, journal: jr };
      } catch (e2) {
        say(text);
        say(`Going back also stopped (${e2.message}). To finish, run: ${undoLine(ctx, from, to)}`);
        return { code: 3, journal: jr };
      }
    }
    jr.state = "stopped";
    try { journalMod.saveJ(jr); } catch (e3) { }
    say(text);
    say(`The folder was renamed but the move did not finish. To put everything back, run: ${undoLine(ctx, from, to)}`);
    return { code: 3, journal: jr };
  } finally {
    journalMod.releaseLock(recordsDir);
    try { fs.rmdirSync(recordsDir); } catch (e) { }
  }
}

module.exports = { prepare, move, verify, undo, undoLine, locateString, rewriteJsonString, renameRetry };
