"use strict";
const fs = require("fs");
const path = require("path");
const scaffold = () => require("./scaffold-core");
const ensureManagedBlock = (...a) => require("../lib/ensure-gitignore-line").ensureManagedBlock(...a);

function gitignoreSpec(mcRoot) {
  const journal = require("../hooks/lib/journal-paths");
  return { start: journal.START, end: journal.END, lines: journal.journalIgnoreLines(mcRoot) };
}

const cHash = () => require("./lib/content-hash");

function blockInside(target, name) {
  const { FRAMEWORK_BLOCK_START: A, FRAMEWORK_BLOCK_END: B } = scaffold();
  const lines = fs.readFileSync(path.join(target, name), "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  const a = lines.findIndex((l) => l.trim() === A);
  const b = lines.findIndex((l, i) => i > a && l.trim() === B);
  return a < 0 || b < 0 ? null : lines.slice(a + 1, b).join("\n");
}

function blockState(target, name, record) {
  try {
    const rec = ((record && record.assets) || []).find((a) => a && a.dest === name);
    if (!rec || !rec.installedHash) return "unverified";
    const inner = blockInside(target, name);
    if (inner === null) return "unverified";
    const same = ["", "\n", "\n\n"].some((tail) =>
      ["", "\uFEFF"].some((bom) => cHash().hashMatches(cHash().contentHash(Buffer.from(bom + inner + tail, "utf8"), { text: true }), rec.installedHash)),
    );
    return same ? "installed" : "edited";
  } catch {
    return "unverified";
  }
}

function planEntryDocs({ target, mcRoot, record }) {
  const docs = scaffold().FRAMEWORK_DOC_FILES.map((name) => {
    const p = scaffold().planFrameworkDoc({ target, mcRoot, name });
    const state = p.action === "update" ? blockState(target, name, record) : "installed";
    const action = state === "installed" ? p.action : state;
    return { name, action, ...(p.why ? { why: p.why } : {}) };
  }).filter((d) => d.action !== "no-source");
  let gitignore;
  try {
    gitignore = ensureManagedBlock(target, gitignoreSpec(mcRoot), { check: true });
  } catch (e) {
    gitignore = { status: "not-written", reason: e.message };
  }
  return { docs, gitignore };
}

function applyEntryDocs({ target, mcRoot, log, record }) {
  const plan = planEntryDocs({ target, mcRoot, record });
  const skip = plan.docs.filter((d) => d.action === "edited" || d.action === "unverified").map((d) => d.name);
  scaffold().installFrameworkDocs({ target, mcRoot, log: log || (() => {}), skip });
  let gitignore;
  try {
    gitignore = ensureManagedBlock(target, gitignoreSpec(mcRoot));
  } catch (e) {
    gitignore = { status: "not-written", reason: e.message };
  }
  return { docs: plan.docs, gitignore };
}

function fileStepWritten({ perFile, decisions } = {}) {
  const names = new Set(scaffold().FRAMEWORK_DOC_FILES);
  const norm = (p) => String(p).replace(/\\/g, "/");
  const APPLY = ["added", "repaired", "took_target_saved_local", "conflict_saved", "merged"];
  const DRY = ["ADD_SAFE", "UPDATE_SAFE", "GENERATED_REBUILD", "MERGE_CLEAN"];
  const rows = [
    ...(perFile || []).filter((p) => APPLY.includes(p.status)).map((p) => ({ dest: norm(p.dest), merged: p.status === "merged" })),
    ...(decisions || []).filter((d) => DRY.includes(d.category)).map((d) => ({ dest: norm(d.dest), merged: d.category === "MERGE_CLEAN" })),
  ].filter((r) => names.has(r.dest));
  return { written: [...new Set(rows.map((r) => r.dest))], merged: [...new Set(rows.filter((r) => r.merged).map((r) => r.dest))] };
}

const WRITES = new Set(["create", "append", "update"]);

function describeEntryDocs(res, { future = false, fileStepWrote = [], fileStepMerged = [] } = {}) {
  const fileStep = new Set((fileStepWrote || []).map((n) => String(n).replace(/\\/g, "/")));
  const mergedSet = new Set((fileStepMerged || []).map((n) => String(n).replace(/\\/g, "/")));
  const out = [];
  const wrote = res.docs.filter((d) => WRITES.has(d.action)).map((d) => d.name);
  const same = res.docs.filter((d) => d.action === "same").map((d) => d.name);
  const left = res.docs.filter((d) => d.action === "left");
  const legacyAll = res.docs.filter((d) => d.action === "legacy").map((d) => d.name);
  const legacyMerged = legacyAll.filter((n) => mergedSet.has(n));
  const legacyWritten = legacyAll.filter((n) => fileStep.has(n) && !mergedSet.has(n));
  const editedAll = res.docs.filter((d) => d.action === "edited").map((d) => d.name);
  const editedMerged = editedAll.filter((n) => mergedSet.has(n));
  const edited = editedAll.filter((n) => !mergedSet.has(n));
  const unverifiedAll = res.docs.filter((d) => d.action === "unverified").map((d) => d.name);
  const unverifiedMerged = unverifiedAll.filter((n) => mergedSet.has(n));
  const unverified = unverifiedAll.filter((n) => !mergedSet.has(n));
  const legacyLeft = legacyAll.filter((n) => !fileStep.has(n));
  const g = res.gitignore || {};
  const gi =
    g.status === "added"
      ? future ? "the .gitignore block would be added" : "the .gitignore block was added"
      : g.status === "updated"
        ? future ? "the .gitignore block would be refreshed" : "the .gitignore block was refreshed"
        : g.status === "current"
          ? ".gitignore block already current"
          : `.gitignore left as it is (${g.reason || "unknown reason"})`;
  const verb = future ? "would get" : "got";
  out.push(
    `Framework text in the entry files: ${wrote.length ? `${wrote.join(", ")} ${verb} the new framework text` : "nothing to refresh"}${same.length && !wrote.length ? " (already current)" : ""}; ${gi}.`,
  );
  if (left.length) out.push(`Left as it is: ${left.map((d) => `${d.name} (${d.why})`).join("; ")}.`);
  for (const name of edited) {
    out.push(
      `${name} left as they are: the text inside the framework block is not the text the install wrote (the text there is kept); the new framework text is in the engine folder's ${name}.`,
    );
  }
  for (const name of unverified) {
    out.push(
      `${name} left as it is: the update could not tell whether the text inside the framework block was edited (the install record has no usable copy of the text it wrote); the new framework text is in the engine folder's ${name}.`,
    );
  }
  if (editedMerged.length) {
    out.push(
      `${editedMerged.join(", ")} ${future ? "would get the new framework text as framework files, would be merged with the text already in the file" : "got the new framework text as framework files, merged with the text already in the file"} (the text inside the framework block was not the text the install wrote).`,
    );
  }
  if (unverifiedMerged.length) {
    out.push(
      `${unverifiedMerged.join(", ")} ${future ? "would get the new framework text as framework files, would be merged with the text already in the file" : "got the new framework text as framework files, merged with the text already in the file"} (the update could not tell whether the text inside the framework block was edited).`,
    );
  }
  if (legacyMerged.length) {
    out.push(
      `${legacyMerged.join(", ")} ${future ? "would get the new framework text as framework files, would be merged with the text already in the file" : "got the new framework text as framework files, merged with the text already in the file"} (older form, without the managed markers).`,
    );
  }
  if (legacyWritten.length) {
    out.push(
      `${legacyWritten.join(", ")} ${future ? "would get" : "got"} the new framework text as framework files (older form, without the managed markers).`,
    );
  }
  if (legacyLeft.length) {
    out.push(`${legacyLeft.join(", ")} left as they are: framework text from an older install, without the managed markers.`);
  }
  return out;
}

module.exports = { planEntryDocs, applyEntryDocs, describeEntryDocs, fileStepWritten };
