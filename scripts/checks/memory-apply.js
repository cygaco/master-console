#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const stage = require("./memory-apply-stage.js");
const swap = require("./memory-apply-swap.js");
const { isNetworkPath, REFUSAL_MESSAGE } = require("../hooks/lib/network-path");
const { removeIndexLines, manifestDiff, Refusal } = stage;

const ROOT = process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, "..", "..");
const NAME = "memory-apply";

const VALID_ACTIONS = new Set(["none", "correct", "delete"]);
const VALID_CLASSIFICATIONS = new Set(["verified", "contradicted", "unverifiable"]);

const INVIS = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u206A-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB]/g;
const SPACE_MAP = /[\s\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g;

function hasVisibleText(s) {
  return String(s == null ? "" : s).replace(INVIS, "").replace(SPACE_MAP, "") !== "";
}

function isSafeStoreFilename(name) {
  if (typeof name !== "string") return false;
  const n = name;
  if (!n || n !== n.trim()) return false;
  if (n !== path.basename(n)) return false;
  if (path.isAbsolute(n)) return false;
  if (n === "." || n === "..") return false;
  if (n.includes("/") || n.includes("\\")) return false;
  if (n.includes(":")) return false;
  if (n.toLowerCase() === "memory.md") return false;
  return n.toLowerCase().endsWith(".md");
}

function canonicalStoreName(entries, name) {
  const lower = String(name == null ? "" : name).toLowerCase();
  const matches = (entries || []).filter((e) => e.toLowerCase() === lower);
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    const err = new Error(`ambiguous case-variant filenames for '${name}': ${matches.join(", ")}`);
    err.ambiguous = matches;
    throw err;
  }
  return matches[0];
}

function validatePlan(plan) {
  const violations = [];
  const planned = [];
  const changes = plan && Array.isArray(plan.changes) ? plan.changes : [];
  const seen = new Set();
  for (const ch of changes) {
    const file = (ch && typeof ch.file === "string" && ch.file) || "(missing file)";
    const action = ch && ch.action;
    const classification = ch && ch.classification;

    if (!VALID_ACTIONS.has(action) || !VALID_CLASSIFICATIONS.has(classification)) {
      violations.push({ file, reason: "invalid action/classification" });
      continue;
    }
    const dedupKey = file.toLowerCase();
    if (seen.has(dedupKey)) {
      violations.push({ file, reason: "duplicate file entry (one change per file, case-insensitive)" });
      continue;
    }
    seen.add(dedupKey);

    if (file !== file.trim()) {
      violations.push({ file, reason: "unsafe file path (a name with leading or trailing whitespace is refused)" });
      continue;
    }
    if (action === "none") {
      planned.push({ file, action });
      continue;
    }
    if (!isSafeStoreFilename(ch && ch.file)) {
      violations.push({ file, reason: "unsafe file path (must be a plain *.md filename inside the store)" });
      continue;
    }
    if (classification !== "contradicted") {
      violations.push({ file, reason: "only a contradicted memory may be mutated" });
      continue;
    }
    const evidence = ch && typeof ch.evidence === "string" ? ch.evidence : "";
    if (!hasVisibleText(evidence)) {
      violations.push({ file, reason: "mutation requires ground-truth evidence" });
      continue;
    }
    if (action === "correct") {
      const newBody = ch && typeof ch.newBody === "string" ? ch.newBody : "";
      if (!newBody.trim()) {
        violations.push({ file, reason: "correct requires newBody" });
        continue;
      }
      if (!newBody.isWellFormed()) {
        violations.push({ file, reason: "newBody is not well-formed text (it holds a lone surrogate)" });
        continue;
      }
      planned.push({ file, action, newBody });
      continue;
    }
    planned.push({ file, action });
  }
  return { ok: violations.length === 0, violations, planned };
}

const isMutation = (p) => p.action !== "none";

function entriesUnlike(pre, seen, where) {
  if (seen.state !== "present") return [];
  return manifestDiff(pre, seen.entries).map((name) => ({
    name,
    change: !pre.has(name) ? "added" : !seen.entries.has(name) ? "removed" : "changed",
    at: where,
  }));
}

const holds = (seen, manifest) =>
  Boolean(manifest) && seen.state === "present" && manifestDiff(seen.entries, manifest).length === 0;

const journalOf = (found, runId) => Boolean(found && found.journal && found.journal.runId === runId);

function observeRun(target, holdingDir) {
  const seen = {
    store: { state: "absent" },
    aside: { state: "absent" },
    leaseHeld: false,
    record: null,
    oldCopies: 0,
    problems: [],
  };
  if (holdingDir) {
    try {
      seen.oldCopies = fs.readdirSync(holdingDir).filter((n) => n.endsWith(".old")).length;
    } catch (e) {
      if (e.code !== "ENOENT") seen.problems.push(`counting the kept originals failed: ${e.code || e.message}`);
    }
  }
  if (!target) return seen;
  if (target.pre) seen.store = swap.observeDir(target.store);
  const files = target.files;
  if (!files) return seen;
  seen.aside = swap.observeDir(files.aside);
  const lease = swap.readJournal(files.journal);
  seen.leaseHeld = Boolean(lease) && (Boolean(lease.unreadable) || journalOf(lease, files.runId));
  const record = swap.readJournal(files.archive);
  if (journalOf(record, files.runId)) seen.record = record.journal;
  return seen;
}

function finish(facts) {
  const mode = facts.mode;
  const planned = facts.planned || [];
  const violations = [...(facts.violations || [])];
  const problems = [...(facts.problems || [])];
  const carriedFindings = facts.carriedFindings || [];
  const target = facts.target || null;
  const pre = (target && target.pre) || null;
  const expected = (target && target.expected) || null;
  const files = (target && target.files) || null;

  const holdingDir = facts.holdingDir || (files && files.holdingDir) || null;
  const store = facts.store || (target && target.store) || null;
  const removed = facts.removed || [];
  const seen = observeRun(target, holdingDir);
  problems.push(...seen.problems);

  const storeUnlike = pre ? entriesUnlike(pre, seen.store, target.store) : [];
  const asideUnlike = pre && files ? entriesUnlike(pre, seen.aside, files.aside) : [];
  const differs = [...storeUnlike, ...asideUnlike];
  const atPre = seen.store.state === "present" && storeUnlike.length === 0;
  const originalKept = Boolean(pre) && holds(seen.aside, pre);
  const planChanges = Boolean(pre && expected) && manifestDiff(pre, expected).length > 0;

  let outcome;
  if (!pre) outcome = "unchanged";
  else if (mode !== "dry-run" && planChanges && holds(seen.store, expected) && originalKept) outcome = "applied";
  else if (atPre && asideUnlike.length === 0) outcome = "unchanged";
  else if (seen.store.state !== "present") outcome = "unknown";
  else outcome = "diverged";

  const record = seen.record;
  const undoRecorded =
    outcome === "applied" &&
    Boolean(record && record.phase === "applied" && record.pre && record.expected) &&
    manifestDiff(swap.manifestFrom(record.pre), pre).length === 0 &&
    manifestDiff(swap.manifestFrom(record.expected), expected).length === 0;

  let reached;
  if (mode === "dry-run") reached = outcome === "unchanged";
  else if (mode === "recover") reached = !seen.leaseHeld && (outcome === "unchanged" || undoRecorded);
  else if (mode === "undo") reached = undoRecorded;
  else if (mode === "prune") reached = true;
  else reached = undoRecorded || (Boolean(pre) && outcome === "unchanged" && !planned.some(isMutation));
  const success = reached && violations.length === 0 && problems.length === 0;

  if (outcome === "diverged" || outcome === "unknown") {
    problems.push(
      outcome === "unknown"
        ? seen.store.state === "absent"
          ? `the store '${target.store}' is absent`
          : `the store '${target.store}' cannot be read (${seen.store.why})`
        : `the store or the directory moved aside is not as it was before this run: ${differs.map((d) => `${d.name} (${d.change} in '${d.at}')`).join(", ")}`,
    );
  }
  if (outcome === "applied" && !undoRecorded) problems.push("the plan is on disk but the undo record was not observed");
  if (!success && files && seen.aside.state !== "absent") {
    problems.push(`the directory this run moved aside is at '${files.aside}'`);
  }
  if (!success && mode !== "recover" && seen.leaseHeld) {
    problems.push(
      `the journal '${files.journal}' is still in place: run recover on this store (${swap.recoverCommand(target.store)})`,
    );
  }
  if (!success && !problems.length && !violations.length) {
    problems.push("the run did not reach a state it can report as a success");
  }

  const notes = [];
  if (mode === "recover" && !success && files && !seen.leaseHeld && seen.aside.state === "absent") {
    notes.push(
      "the crashed run never moved the store, or the store has been put back; no lease is held, so new runs can start. " +
        "Any difference listed in this result was left as it is",
    );
  }
  const count = planned.filter(isMutation).length;
  if (carriedFindings.length) {
    notes.push(`${carriedFindings.length} existing finding(s) on files this plan does not touch are carried unchanged`);
  }
  if (mode !== "dry-run" && mode !== "prune" && holdingDir && store) {
    notes.push(
      `the holding area '${holdingDir}' keeps ${seen.oldCopies} original cop(ies) of this store. Memory text deleted by ` +
        `an apply stays there, for undo, until removed with: ${swap.pruneCommand(store)}`,
    );
  }
  if (!success) notes.push(`outcome ${outcome} — fail-closed`);
  else if (mode === "dry-run") {
    notes.push(`dry-run: ${count} mutating op(s) planned of ${planned.length} change(s); nothing written (pass --apply to execute)`);
  } else if (mode === "recover") {
    notes.push(
      outcome === "applied"
        ? `recovered: the swap had completed and is now recorded as done; the replaced directory is kept at '${files.aside}'`
        : "recovered: the crashed run left the store as it was before it",
    );
  } else if (mode === "prune") {
    const left = facts.left || [];
    const unexplained = facts.unexplained || [];
    notes.push(
      `removed ${removed.length} item(s)${removed.length ? `: ${removed.join(", ")}` : ""}; ` +
        `${seen.oldCopies} original cop(ies) remain in '${holdingDir}'` +
        (left.length ? `; left because no record names them (--keep 0 removes them): ${left.join(", ")}` : "") +
        (unexplained.length
          ? `; kept because they differ from their record or could not be read ` +
            `(look at them before removing them by hand): ${unexplained.join(", ")}`
          : ""),
    );
  } else if (mode === "undo") {
    notes.push(
      `undid run ${files.runId}: the original directory is the store again; the applied one is kept at '${files.aside}'`,
    );
  } else if (outcome === "applied") {
    notes.push(
      `applied ${count} mutation(s); the original directory is kept at '${files.aside}'. ` +
        `To undo: ${swap.undoCommand(target.store, files.runId)}`,
    );
  } else notes.push("nothing to change: no file was written");

  return {
    ok: success,
    outcome,
    applied: outcome === "applied",
    dryRun: mode === "dry-run",
    exit: success ? 0 : 2,
    runId: files ? files.runId : null,
    differs,
    planned,
    violations,
    problems,
    carriedFindings,
    prospectiveFindings: facts.prospectiveFindings || [],
    holding: holdingDir,
    oldCopies: seen.oldCopies,
    removed,
    notes,
  };
}

const fromRecord = (checked, storeReal) => ({
  violations: checked.violations,
  problems: [...checked.problems],
  carriedFindings: checked.carriedFindings,
  prospectiveFindings: checked.blockingFindings,
  target: checked.pre ? { store: storeReal, pre: checked.pre, expected: checked.expected, files: null } : null,
});

const checkStore = (storeAbs, mutations, how) =>
  stage.stageAndCheck(storeAbs, mutations, { resolveName: canonicalStoreName, ...how });

const holdingOf = (opts, seams) => ({
  holdingRoot: opts.holdingRoot,
  storeKeyOf: seams.storeKeyOf,
  platform: seams.platform,
  modeOf: seams.modeOf,
});

function requireIndex(storeAbs) {
  try {
    fs.lstatSync(path.join(storeAbs, "MEMORY.md"));
  } catch (e) {
    if (e.code === "ENOENT") throw new Refusal(`'${storeAbs}' has no MEMORY.md (not a memory store)`);
    throw new Refusal(`lstat of the store's MEMORY.md failed: ${e.code || e.message}`);
  }
}

function removeEmpty(dirs, problems, cleanup) {
  for (const dir of dirs) {
    try {
      cleanup("holding-directory");
      fs.rmdirSync(dir);
    } catch (e) {
      if (e.code === "ENOENT") continue;
      if (e.code !== "ENOTEMPTY" && e.code !== "EEXIST") {
        problems.push(`could not remove the empty directory '${dir}': ${e.code || e.message}`);
      }
      return;
    }
  }
}

function releaseRun(files) {
  if (files.discard) fs.rmSync(files.discard, { recursive: true, force: true });
  fs.unlinkSync(files.journal);
}

function renameFailure(what, e) {
  if (e.code === "EXDEV") return `${what} failed: the store and the holding area are on different volumes (EXDEV)`;
  return `${what} failed: ${e.code || e.message} (is a file in the directory open, or a process working inside it?)`;
}

function swapDirectories({ store, files, journal, rename, reach, problems, state }) {
  try {
    swap.renameWithRetry(store, files.aside, rename);
  } catch (e) {
    throw new Refusal(renameFailure("moving the store aside", e));
  }
  state.storeAway = true;
  reach("after-rename-1");

  try {
    swap.renameWithRetry(files.incoming, store, rename);
  } catch (e) {
    problems.push(renameFailure("moving the replacement into place", e));
    swap.renameWithRetry(files.aside, store, rename);
    state.storeAway = false;
    return;
  }
  reach("after-rename-2");
  swap.archiveJournal(files, journal, () => reach("after-record"));
}

function stageAndSwap({ plan, planned, mutations, storeAbs, place, holding, startTimeOf, seams }) {
  const reach = seams.at || (() => {});
  const problems = [];
  const cleanup = seams.cleanup || (() => {});
  let made = [];
  let files = null;
  let checked = null;
  const state = { storeAway: false };
  try {
    const processStart = startTimeOf(process.pid);
    if (!processStart) throw new Refusal("this process's own start time cannot be read, so it cannot hold a lease");
    made = stage.createHolding(place, holding);
    stage.checkCreatedHolding(place, holding);
    const mine = swap.runFiles(place.holdingDir, place.name, swap.newRunId());
    const journal = { runId: mine.runId, pid: process.pid, processStart, store: place.storeReal, phase: "staging" };
    if (!swap.createLease(mine, journal)) {
      const lease = swap.readJournal(mine.journal);
      throw new Refusal(
        lease
          ? swap.describeLease(place, lease, startTimeOf)
          : "another run held the journal a moment ago; run this again, and run recover if it refuses",
      );
    }
    files = mine;
    reach("after-lease");

    checked = checkStore(storeAbs, mutations, {
      stagedDir: files.incoming,
      mkdir: holding.mkdir,
      readdir: seams.readdir,
      cleanup: seams.cleanup,
    });
    if (!checked.refused) {
      Object.assign(journal, {
        pre: swap.manifestRecord(checked.pre),
        expected: swap.manifestRecord(checked.expected),
        planSha256: stage.sha256(Buffer.from(JSON.stringify(plan.changes), "utf8")),
      });
      swap.rewriteJournal(files, journal);
      reach("after-stage");
      if (seams.afterStagedCheck) seams.afterStagedCheck({ stagedDir: files.incoming });

      journal.phase = "swapping";
      swap.rewriteJournal(files, journal);
      reach("after-swapping");
      const moved = manifestDiff(stage.snapshotDir(storeAbs, seams.readdir), checked.pre);
      if (moved.length) throw new Refusal(`the store changed during the run: ${moved.join(", ")}`);
      if (seams.beforeFirstRename) seams.beforeFirstRename();

      swapDirectories({ store: place.storeReal, files, journal, rename: seams.rename, reach, problems, state });
    }
  } catch (e) {
    problems.push(e.message);
  }

  if (!state.storeAway) {
    try {
      cleanup("apply");
      if (files) releaseRun(files);
      removeEmpty(made, problems, cleanup);
    } catch (e) {
      problems.push(`cleaning up the run failed: ${e.code || e.message}`);
    }
  }

  const facts = checked
    ? fromRecord(checked, place.storeReal)
    : { violations: [], problems: [], carriedFindings: [], prospectiveFindings: [], target: null };
  if (facts.target) facts.target.files = files;
  return finish({
    ...facts,
    mode: "apply",
    holdingDir: place.holdingDir,
    store: place.storeReal,
    planned,
    problems: [...facts.problems, ...problems],
  });
}

function executePlan(plan, opts, seams = {}) {
  const mode = opts.apply ? "apply" : "dry-run";
  let place = null;
  const where = () => (opts.apply && place ? { holdingDir: place.holdingDir, store: place.storeReal } : {});
  const refuse = (problem, planned) => finish({ ...where(), mode, planned, problems: [problem] });

  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    return refuse("plan JSON must be an object with a 'store' and 'changes'");
  }
  if (!Array.isArray(plan.changes)) {
    return refuse("plan.changes must be an array (a non-array is a malformed plan, not an empty one)");
  }
  if (!plan.store || typeof plan.store !== "string") return refuse("plan.store (memory store dir) is required");
  if (isNetworkPath(plan.store)) {
    return refuse(`${REFUSAL_MESSAGE("plan.store")}; the store was not opened`);
  }

  const v = validatePlan(plan);
  if (!v.ok) return finish({ mode, planned: v.planned, violations: v.violations });

  const mutations = v.planned.filter(isMutation);
  const storeAbs = path.resolve(ROOT, plan.store);
  const holding = { ...holdingOf(opts, seams), deviceOf: seams.deviceOf, mkdir: seams.mkdir };
  const startTimeOf = seams.processStartTime || swap.processStartTime;
  try {
    place = stage.locate(storeAbs, holding);
    const lease = swap.readJournal(swap.leasePath(place.holdingDir, place.name));
    if (lease) return refuse(swap.describeLease(place, lease, startTimeOf), v.planned);
    if (mutations.length) {
      requireIndex(storeAbs);
      stage.checkHolding(place, holding);
    }
  } catch (e) {
    return refuse(e.message, v.planned);
  }

  if (opts.apply && mutations.length && !stage.changesNothing(storeAbs, mutations, canonicalStoreName, seams.readdir)) {
    return stageAndSwap({ plan, planned: v.planned, mutations, storeAbs, place, holding, startTimeOf, seams });
  }
  const checked = checkStore(storeAbs, mutations, { dryRun: true, readdir: seams.readdir, cleanup: seams.cleanup });
  return finish({ ...fromRecord(checked, place.storeReal), ...where(), mode, planned: v.planned });
}

function found(label, where, seen, pre) {
  if (seen.state !== "present") return `${label} '${where}': ${seen.why ? `unreadable (${seen.why})` : seen.state}`;
  if (!pre) return `${label} '${where}': present`;
  const unlike = manifestDiff(pre, seen.entries);
  return `${label} '${where}': ${unlike.length ? `unlike before the run in ${unlike.join(", ")}` : "as before the run"}`;
}

function settle(journal, { store, pre, expected, files }, rename) {
  const live = swap.observeDir(store);
  const aside = swap.observeDir(files.aside);
  const incoming = swap.observeDir(files.incoming);

  const neverMoved = live.state === "present" && (aside.state === "absent" || (!pre && !files.discard));

  if (neverMoved) {
    releaseRun(files);
  } else if (live.state === "absent" && holds(aside, pre)) {
    swap.renameWithRetry(files.aside, store, rename);
    releaseRun(files);
  } else if (
    incoming.state === "absent" &&
    holds(live, expected) &&
    holds(aside, pre) &&
    (!holds(live, pre) || !manifestDiff(pre, expected).length)
  ) {
    swap.archiveJournal(files, journal);
  } else {
    throw new Refusal(
      "recover cannot decide from what is on disk, so it changed nothing. " +
        [
          found("store", store, live, pre),
          found("moved aside", files.aside, aside, pre),
          found("incoming", files.incoming, incoming, null),
          `journal '${files.journal}'`,
        ].join("; "),
    );
  }
}

function ownIdentity(startTimeOf) {
  const processStart = startTimeOf(process.pid);
  if (!processStart) throw new Refusal("this process's own start time cannot be read, so it cannot hold a lease");
  return { pid: process.pid, processStart };
}

function recoverStore(storeRel, opts, seams = {}) {
  const startTimeOf = seams.processStartTime || swap.processStartTime;
  const problems = [];
  let target = null;
  let known = {};
  let taken = null;
  try {
    if (!storeRel || typeof storeRel !== "string") throw new Refusal("the memory store directory is required");
    const storeAbs = path.resolve(ROOT, storeRel);
    const place = stage.locate(storeAbs, holdingOf(opts, seams));
    known = { holdingDir: place.holdingDir, store: place.storeReal };
    const journalFile = swap.leasePath(place.holdingDir, place.name);
    const lease = swap.readJournal(journalFile);
    if (!lease) throw new Refusal(`there is no in-flight journal at '${journalFile}': nothing to recover`);
    if (lease.unreadable) throw new Refusal(swap.describeLease(place, lease, startTimeOf));
    const journal = lease.journal;
    const owner = swap.leaseState(journal, startTimeOf);
    if (owner.state === "live" || (owner.state === "unknown" && !opts.ownerGone)) {
      throw new Refusal(
        owner.state === "live"
          ? `in flight: the journal '${journalFile}' belongs to a running process (id ${journal.pid}); nothing was changed`
          : `${swap.cannotTell(place, journal, owner.why)} Nothing was changed.`,
      );
    }
    if (stage.foldCase(journal.store) !== stage.foldCase(place.storeReal)) {
      throw new Refusal(`the journal '${journalFile}' is about '${journal.store}', not '${place.storeReal}'; nothing was changed`);
    }
    const files = swap.runFiles(place.holdingDir, place.name, journal.runId, journal.op);
    const mine = { ...journal, ...ownIdentity(swap.processStartTime) };
    if (seams.beforeTakeover) seams.beforeTakeover();
    swap.takeOverLease(files, place.name, journal, mine);
    taken = { files, journal };
    if (seams.afterTakeover) seams.afterTakeover();

    target = {
      store: place.storeReal,
      pre: journal.pre ? swap.manifestFrom(journal.pre) : null,
      expected: journal.expected ? swap.manifestFrom(journal.expected) : null,
      files,
    };
    settle(mine, target, seams.rename);
    taken = null;
  } catch (e) {
    problems.push(e.message);
  }
  if (taken) {
    try {
      if (seams.cleanup) seams.cleanup("recover");
      if (swap.readJournal(taken.files.journal)) swap.rewriteJournal(taken.files, taken.journal);
    } catch (e) {
      problems.push(`putting the journal '${taken.files.journal}' back failed: ${e.code || e.message}`);
    }
  }
  return finish({ ...known, mode: "recover", target, problems });
}

function undoRecordOf(archive, runId, storeReal) {
  const read = swap.readJournal(archive);
  if (!read) throw new Refusal(`there is no record of run ${runId} at '${archive}': nothing to undo`);
  if (!read.journal) throw new Refusal(`the record '${archive}' cannot be read (${read.unreadable})`);
  const record = read.journal;
  if (record.runId !== runId || record.phase !== "applied" || !record.pre || !record.expected) {
    throw new Refusal(`the file '${archive}' is not the record of an applied run ${runId}`);
  }
  if (stage.foldCase(record.store) !== stage.foldCase(storeReal)) {
    throw new Refusal(`the record '${archive}' is about '${record.store}', not '${storeReal}'`);
  }
  const before = swap.manifestFrom(record.pre);
  const after = swap.manifestFrom(record.expected);
  if (!manifestDiff(before, after).length) throw new Refusal(`the record '${archive}' describes no change`);
  return { before, after };
}

function storeRefusal(store, seen, files, { before, after }) {
  const runId = files.runId;
  const record = swap.readJournal(files.archive);
  const undone = journalOf(record, runId) && record.journal.phase === "applied";
  const lines = [
    `undo refused: ${undone ? `run ${runId} was already undone (its record is '${files.archive}'), and ` : ""}` +
      `the store is not what run ${runId} left, so nothing was moved.`,
  ];
  if (seen.state !== "present") {
    lines.push(`${found("store", store, seen, null)}.`);
  } else {
    const prior = manifestDiff(before, seen.entries);
    lines.push(
      `store '${store}': unlike what run ${runId} left in ${manifestDiff(after, seen.entries).join(", ")}; ` +
        `${prior.length ? `unlike before the run in ${prior.join(", ")}` : "as before the run"}.`,
    );
  }
  const kept = swap.observeDir(files.incoming);
  lines.push(
    holds(kept, before)
      ? `The kept original '${files.incoming}' holds the store as it was before the run; copy from it by hand to restore.`
      : `${found("kept original", files.incoming, kept, before)}.`,
  );
  return lines.join(" ");
}

function assertUndoable(store, files, { before, after }) {
  const must = (claim, label, where, wanted) => {
    const seen = swap.observeDir(where);
    if (!holds(seen, wanted)) {
      throw new Refusal(`undo refused: ${claim}, so nothing was moved. ${found(label, where, seen, wanted)}`);
    }
  };
  const seen = swap.observeDir(store);
  if (!holds(seen, after)) throw new Refusal(storeRefusal(store, seen, files, { before, after }));
  must("the kept original is not what it was", "kept original", files.incoming, before);
  if (swap.observeDir(files.aside).state !== "absent") {
    throw new Refusal(`undo refused: '${files.aside}' is already there, so nothing was moved`);
  }
}

function undoStore(storeRel, runId, opts, seams = {}) {
  const startTimeOf = seams.processStartTime || swap.processStartTime;
  const reach = seams.at || (() => {});
  const problems = [];
  let target = null;
  let files = null;
  const state = { storeAway: false };
  let known = {};
  try {
    if (!swap.isRunId(runId)) throw new Refusal(`'${runId}' is not a run id`);
    if (!storeRel || typeof storeRel !== "string") throw new Refusal("the memory store directory is required");
    const place = stage.locate(path.resolve(ROOT, storeRel), holdingOf(opts, seams));
    known = { holdingDir: place.holdingDir, store: place.storeReal };
    const lease = swap.readJournal(swap.leasePath(place.holdingDir, place.name));
    if (lease) throw new Refusal(swap.describeLease(place, lease, startTimeOf));
    const record = swap.runFiles(place.holdingDir, place.name, runId).archive;
    undoRecordOf(record, runId, place.storeReal);

    const mine = swap.runFiles(place.holdingDir, place.name, runId, "undo");
    const journal = { runId, op: "undo", ...ownIdentity(startTimeOf), store: place.storeReal, phase: "checking" };
    if (!swap.createLease(mine, journal)) {
      throw new Refusal("another run held the journal a moment ago; run this again, and run recover if it refuses");
    }
    files = mine;
    reach("after-lease");

    const claimed = undoRecordOf(record, runId, place.storeReal);
    assertUndoable(place.storeReal, files, claimed);
    target = { store: place.storeReal, pre: claimed.after, expected: claimed.before, files };
    Object.assign(journal, {
      pre: swap.manifestRecord(claimed.after),
      expected: swap.manifestRecord(claimed.before),
      phase: "swapping",
    });
    swap.rewriteJournal(files, journal);
    reach("after-swapping");
    if (seams.beforeFirstRename) seams.beforeFirstRename();
    assertUndoable(place.storeReal, files, claimed);

    swapDirectories({ store: place.storeReal, files, journal, rename: seams.rename, reach, problems, state });
  } catch (e) {
    problems.push(e.message);
  }
  if (files && !state.storeAway) {
    try {
      if (seams.cleanup) seams.cleanup("undo");
      releaseRun(files);
    } catch (e) {
      problems.push(`cleaning up the run failed: ${e.code || e.message}`);
    }
  }
  return finish({ ...known, mode: "undo", target, problems });
}

function pruneStore(storeRel, opts, seams = {}) {
  const startTimeOf = seams.processStartTime || swap.processStartTime;
  const problems = [];
  const removed = [];
  let left = [];
  let unexplained = [];
  let known = {};
  let files = null;
  try {
    const keep = opts.keep === undefined ? 1 : opts.keep;
    if (!Number.isSafeInteger(keep) || keep < 0) throw new Refusal("--keep takes a whole number, 0 or more");
    if (!storeRel || typeof storeRel !== "string") throw new Refusal("the memory store directory is required");
    const place = stage.locate(path.resolve(ROOT, storeRel), holdingOf(opts, seams));
    known = { holdingDir: place.holdingDir, store: place.storeReal };
    const lease = swap.readJournal(swap.leasePath(place.holdingDir, place.name));
    if (lease) throw new Refusal(swap.describeLease(place, lease, startTimeOf));
    requireIndex(place.storeReal);
    if (fs.existsSync(place.holdingDir)) {
      const mine = swap.runFiles(place.holdingDir, place.name, swap.newRunId());
      const who = ownIdentity(startTimeOf);
      const journal = { runId: mine.runId, op: "prune", ...who, store: place.storeReal, phase: "pruning" };
      if (!swap.createLease(mine, journal)) throw new Refusal("another run holds the journal; run this again");
      files = mine;
      ({ left, unexplained } = swap.pruneRuns(place.holdingDir, place.name, keep, removed, place.storeReal));
    }
  } catch (e) {
    problems.push(e.message);
  }
  if (files) {
    try {
      if (seams.cleanup) seams.cleanup("prune");
      fs.unlinkSync(files.journal);
    } catch (e) {
      problems.push(`removing the journal '${files.journal}' failed: ${e.code || e.message}`);
    }
  }
  return finish({ ...known, mode: "prune", removed, left, unexplained, problems });
}

function modeOf(opts) {
  if (opts.recover) return "recover";
  if (opts.prune) return "prune";
  if (typeof opts.undo === "string") return "undo";
  return opts.apply ? "apply" : "dry-run";
}

const WRITING_FLAGS = (opts) =>
  [opts.apply, opts.recover, opts.prune, typeof opts.undo === "string"].filter(Boolean).length;

const TAKES = {
  plan: "--plan takes a plan file",
  store: "--store takes a directory",
  undo: "--undo takes a run id",
  keep: "--keep takes a whole number, 0 or more",
};
const USES = {
  "dry-run": ["plan"],
  apply: ["plan"],
  recover: ["store"],
  undo: ["undo", "store"],
  prune: ["store", "keep"],
};
const MODE_NAMES = { "dry-run": "a dry run", apply: "--apply", recover: "--recover", undo: "--undo", prune: "--prune" };

function keepOf(keep) {
  if (keep === undefined || keep === null) return undefined;
  return /^\d+$/.test(String(keep)) ? Number(keep) : NaN;
}

function run(opts) {
  opts = opts || {};
  const mode = modeOf(opts);
  const refuse = (problem) => finish({ mode, problems: [problem] });

  if (opts.unknown && opts.unknown.length) {
    return refuse(`unknown argument(s): ${opts.unknown.join(" ")}; nothing was done`);
  }
  if (WRITING_FLAGS(opts) > 1) {
    return refuse("--apply, --recover, --undo and --prune are run one at a time; nothing was done");
  }
  if (opts.ownerGone && mode !== "recover") return refuse("--owner-gone goes with --recover; nothing was done");
  const foreign = Object.keys(TAKES).filter((k) => opts[k] !== undefined && opts[k] !== null && !USES[mode].includes(k));
  if (foreign.length) {
    const flags = foreign.map((k) => `--${k}`).join(", ");
    return refuse(`${MODE_NAMES[mode]} does not take ${flags}; nothing was done`);
  }
  if (opts.noValue && opts.noValue.length) {
    return refuse(opts.noValue.map((k) => `${TAKES[k]}, and none was given`).join("; ") + "; nothing was done");
  }
  if (mode === "recover") return recoverStore(opts.store, { ownerGone: opts.ownerGone });
  if (mode === "undo") return undoStore(opts.store, opts.undo, {});
  if (mode === "prune") return pruneStore(opts.store, { keep: keepOf(opts.keep) });

  const planPath = opts.plan;
  if (!planPath) return refuse("--plan <plan.json> is required");
  const planAbs = path.resolve(ROOT, planPath);
  let raw;
  try {
    raw = fs.readFileSync(planAbs, "utf8");
  } catch (e) {
    return refuse(`plan file unreadable: ${e.message}`);
  }
  let plan;
  try {
    plan = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch (e) {
    return refuse(`plan is not valid JSON: ${e.message}`);
  }
  return executePlan(plan, { apply: mode === "apply" });
}

const testSeams = (opts) => ({
  at: (point) => {
    if (point === opts.crashAt) process.exit(70);
  },
  afterStagedCheck: opts.afterStagedCheck,
  beforeFirstRename: opts.beforeFirstRename,
  rename: opts.rename,
  beforeTakeover: opts.beforeTakeover,
  afterTakeover: opts.afterTakeover,
  processStartTime: opts.processStartTime,
  storeKeyOf: opts.storeKeyOf,
  deviceOf: opts.deviceOf,
  platform: opts.platform,
  modeOf: opts.modeOf,
  mkdir: opts.mkdir,
  readdir: opts.readdir,
  cleanup: opts.cleanup,
});

function applyPlan(plan, opts = {}) {
  return executePlan(plan, { apply: Boolean(opts.apply), holdingRoot: opts.holdingRoot }, testSeams(opts));
}

function recover(store, opts = {}) {
  return recoverStore(store, { holdingRoot: opts.holdingRoot, ownerGone: opts.ownerGone }, testSeams(opts));
}

function prune(store, opts = {}) {
  return pruneStore(store, { holdingRoot: opts.holdingRoot, keep: opts.keep }, testSeams(opts));
}

function undo(store, runId, opts = {}) {
  return undoStore(store, runId, { holdingRoot: opts.holdingRoot }, testSeams(opts));
}

function parseArgs(argv) {
  const opts = { plan: null, apply: false, recover: false, prune: false, keep: null, undo: null, store: null, json: false, ownerGone: false, unknown: [], noValue: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") opts.apply = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--owner-gone") opts.ownerGone = true;
    else if (a === "--recover") opts.recover = true;
    else if (a === "--prune") opts.prune = true;
    else if (a.startsWith("--") && Object.prototype.hasOwnProperty.call(TAKES, a.slice(2))) {
      const key = a.slice(2);
      const given = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--");
      opts[key] = given ? argv[++i] : "";
      if (!opts[key]) opts.noValue.push(key);
    } else opts.unknown.push(a);
  }
  return opts;
}

function report(res, mode, json) {
  if (json) {
    process.stdout.write(JSON.stringify({ check: NAME, mode, ...res }, null, 2) + "\n");
  } else if (res.exit !== 0) {
    process.stderr.write(`ERROR  [${NAME}] (fail-closed) ${mode}\n`);
    for (const vio of res.violations) process.stderr.write(`  - REJECT ${vio.file}: ${vio.reason}\n`);
    for (const p of res.problems) process.stderr.write(`  - ${p}\n`);
    for (const f of res.prospectiveFindings) {
      process.stderr.write(`  - [${f.severity}] ${f.kind}: ${f.message}\n`);
    }
    process.stderr.write(`  (${res.notes.join(" · ")})\n`);
  } else {
    process.stdout.write(`${res.dryRun ? "DRY-RUN" : mode === "prune" ? "PRUNED" : res.outcome.toUpperCase()} [${NAME}] ${res.notes.join(" · ")}\n`);
    for (const p of res.planned) {
      const verb = p.action === "delete" ? "delete" : p.action === "correct" ? "correct" : null;
      const line = verb ? `${res.dryRun ? "would " : ""}${verb}` : "no-op";
      process.stdout.write(`  ~ ${line} ${p.file}\n`);
    }
  }
  process.exit(res.exit);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const mode = modeOf(opts);

  let res;
  try {
    res = run(opts);
  } catch (e) {
    res = finish({ mode, problems: [`runner error: ${String((e && e.message) || e)}`] });
  }
  report(res, mode, opts.json);
}

if (require.main === module) main();

module.exports = {
  validatePlan,
  isSafeStoreFilename,
  canonicalStoreName,
  removeIndexLines,
  hasVisibleText,
  INVIS,
  SPACE_MAP,
  run,
  NAME,
  VALID_ACTIONS,
  VALID_CLASSIFICATIONS,

  __testonly__: {
    applyPlan,
    recover,
    undo,
    prune,
    finish,
    stageAndCheck: checkStore,
  },
};
