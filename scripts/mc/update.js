
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { printHumanReport, renderKeptEdits } = require("./report-format");
const { describeEntryDocs, fileStepWritten } = require("./update-entry-docs");
const migrationsLoader = require("./migrations-loader");
const mcEnv = require("../hooks/lib/mc-env");
const { isNetworkPath, REFUSAL_MESSAGE } = require("../hooks/lib/network-path");
const preflightModule = require("./preflight");
const hookEntry = require("../hooks/lib/hook-entry");
const { readPriorRecord, NEVER_WRITTEN_BY_EARLY_INSTALLERS } = require("./lib/install-record");
const transactionModule = require("./transaction");
const postflightModule = require("./postflight");
const cHash = require("./lib/content-hash");
const updateEvents = require("./lib/update-events");
const ownMergeLocal = require("./lib/merge-local");
const capsuleCommit = require("./lib/capsule-commit");
const { validatePublicCapsule } = require("./lib/public-capsule");

const REPO_ROOT = path.resolve(__dirname, "..", "..");

const ORPHAN_KEPT_LABEL = "kept (differs from the shipped text)";
const ORPHAN_UNVERIFIED_LABEL = "kept (cannot verify it is unmodified)";
const LOCAL_KEPT_LABEL = "differs from the shipped file; this version does not change it — left as it is";
const USER_MODIFIED_CATEGORIES = new Set([
  "MERGE_CONFLICT",
  "LOCAL_CUSTOMIZED",
  "MERGE_CLEAN",
  "MERGE_KEPT_LOCAL",
]);

const stripBom = (s) => (typeof s === "string" ? s.replace(/^﻿/, "") : s);

function sha256File(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return cHash.contentHash(filePath);
}

function sha256FileLfNormalized(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return cHash.contentHash(filePath, { text: true });
}

const hashMatches = cHash.hashMatches;

function readJSON(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(stripBom(fs.readFileSync(file, "utf8")));
  } catch {
    return fallback;
  }
}

function findRepoRootFromCapsule(capsuleDir) {
  let current = path.resolve(capsuleDir);
  for (let i = 0; i < 6; i++) {
    if (
      fs.existsSync(path.join(current, "version.json")) &&
      fs.existsSync(path.join(current, ".claude")) &&
      fs.existsSync(path.join(current, "framework"))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error(
    `Could not resolve MC repo root from capsule: ${capsuleDir}`,
  );
}

function loadCapsule(sourceRoot, version) {
  const capsuleDir = path.join(sourceRoot, "framework", "releases", version);
  const releaseFile = path.join(capsuleDir, "release.json");
  const manifestFile = path.join(capsuleDir, "framework-manifest.json");
  const checksumsFile = path.join(capsuleDir, "checksums.json");
  if (!fs.existsSync(releaseFile)) {
    throw new Error(
      `Capsule ${version} missing release.json at ${releaseFile}`,
    );
  }
  if (!fs.existsSync(manifestFile)) {
    throw new Error(
      `Capsule ${version} missing framework-manifest.json snapshot`,
    );
  }
  if (fs.existsSync(checksumsFile)) {
    const checksums = JSON.parse(stripBom(fs.readFileSync(checksumsFile, "utf8")));
    const drift = [];
    for (const [file, expected] of Object.entries(checksums.entries || {})) {
      const abs = path.resolve(capsuleDir, file);
      if (!fs.existsSync(abs)) continue;
      const actual = sha256File(abs);
      if (actual !== expected) {
        drift.push({
          file,
          expected: expected.slice(0, 8),
          actual: (actual || "").slice(0, 8),
        });
      }
    }
    if (drift.length > 0) {
      throw new Error(
        `Capsule ${version} checksum drift detected (${drift.length} file(s)): ${drift
          .slice(0, 3)
          .map((d) => `${d.file}:${d.expected}≠${d.actual}`)
          .join(
            "; ",
          )}. Refuse to trust. Re-run scripts/mc/release-build.js ${version}`,
      );
    }
  } else {
    process.stderr.write(
      `[update] WARN: capsule ${version} missing checksums.json — proceeding without integrity check\n`,
    );
  }
  return {
    dir: capsuleDir,
    release: JSON.parse(stripBom(fs.readFileSync(releaseFile, "utf8"))),
    manifest: JSON.parse(stripBom(fs.readFileSync(manifestFile, "utf8"))),
  };
}

function flattenAssets(manifest) {
  const out = new Map();
  for (const kind of Object.keys(manifest.assets || {})) {
    for (const a of manifest.assets[kind]) {
      out.set(a.dest, { ...a, kind });
    }
  }
  return out;
}

function loadMergeLocal() {
  try {
    return require("./lib/merge-local");
  } catch {
    return null;
  }
}

function resolveTrueConflict({ dest, asset, mergeStrategy, localPath, root, baseHash, installedCommit, sourceTreeRoot, mergeLocal }) {
  const isJson = mergeStrategy === "json_union";
  if (!isJson && mergeStrategy !== "three_way_markdown" && !/\.md$/i.test(dest)) {
    return null;
  }
  let merged = null;
  let kept = [];
  let mergedFrom = null;
  let notUtf8 = null;
  const srcAbs = sourceTreeRoot && asset.src ? path.join(sourceTreeRoot, asset.src) : null;
  if (mergeLocal && srcAbs && fs.existsSync(srcAbs)) {
    try {
      const decodeUtf8Strict = mergeLocal.decodeUtf8Strict || ownMergeLocal.decodeUtf8Strict;
      const localBytes = fs.readFileSync(localPath);
      mergedFrom = transactionModule.sha256Buffer(localBytes);
      const localText = decodeUtf8Strict(localBytes);
      const targetText = decodeUtf8Strict(fs.readFileSync(srcAbs));
      if (localText === null) notUtf8 = "your file";
      else if (targetText === null) notUtf8 = "the new version";
      const baseAt = { sourceRoot: sourceTreeRoot, installedCommit, src: asset.src, expectedHash: baseHash };
      const readBase = mergeLocal.readInstalledBaseResult || ownMergeLocal.readInstalledBaseResult;
      const base = !notUtf8 && baseHash ? readBase(baseAt) : null;
      if (base && base.notUtf8) notUtf8 = "the installed version";
      const baseText = base && !base.notUtf8 ? base.text : null;
      if (notUtf8) {
      } else if (isJson) {
        const r = mergeLocal.mergeJsonUnion({
          localText,
          targetText,
          ...(typeof baseText === "string" ? { baseText } : {}),
        });
        if (r && r.ok && typeof r.text === "string") {
          merged = r.text;
          kept = Array.isArray(r.kept) ? r.kept : [];
        }
      } else if (typeof baseText === "string") {
        const r = mergeLocal.mergeMarkdown3({ localText, baseText, targetText });
        if (r && r.clean && typeof r.text === "string") merged = r.text;
      }
    } catch {
      merged = null;
    }
  }
  if (merged !== null) {
    return {
      category: "MERGE_CLEAN",
      reason:
        "differs from the shipped file and changed in this version — both sets of changes merged" +
        (kept.length ? `; ${kept.length} kept, not in this release` : ""),
      mergedText: merged,
      mergedFromSha256: mergedFrom,
      ...(kept.length ? { keptNotInRelease: kept } : {}),
    };
  }
  if (isJson && !notUtf8) return null;
  const sibling = freeSibling(root, dest + ".mc-new");
  return {
    category: "MERGE_KEPT_LOCAL",
    reason:
      "differs from the shipped file and changed in this version — " +
      (notUtf8 ? `${notUtf8} is not UTF-8 text, so it was not merged; ` : "") +
      "yours kept; the new version is written beside it as " + sibling,
    ...(notUtf8 ? { notUtf8 } : {}),
  };
}

function classify(installed, capsule, targetRoot, options = {}) {
  const mergeLocal =
    options.mergeLocal !== undefined ? options.mergeLocal : loadMergeLocal();
  const events =
    options.emitEvents === false
      ? { emitOwnershipTransitioned() {}, emitContentHashMismatch() {} }
      : updateEvents;
  const userModified = new Set(
    installed && Array.isArray(installed.userModified)
      ? installed.userModified
      : [],
  );
  const targetAssets = flattenAssets(capsule.manifest);
  const installedAssets =
    installed && installed.assets
      ? new Map((installed.assets || []).map((a) => [a.dest, a]))
      : new Map();

  const decisions = [];
  const root = targetRoot || REPO_ROOT;

  for (const [dest, asset] of targetAssets) {
    const localPath = path.join(root, dest);
    const installedRecord = installedAssets.get(dest);
    const localExists = fs.existsSync(localPath);
    const localSha = localExists ? sha256File(localPath) : null;
    const targetSha = asset.sha256 || null;

    let category = "UNKNOWN";
    let reason = "";
    let mergedText;
    let mergedFromSha256;
    let keptNotInRelease;
    let notUtf8;

    if (asset.owner === "framework_template" && localExists) {
      const matches = hashMatches(localSha, targetSha);
      if (!matches) {
        events.emitOwnershipTransitioned(root, {
          txId: null,
          file: dest,
          from: "framework_template",
          to: "project_owned",
          reason: "consumer_edit_detected",
        });
        category = "LOCAL_CUSTOMIZED";
        reason =
          "owner=framework_template promoted to project_owned (the file differs from the shipped text); left as it is.";
        decisions.push({
          id: asset.id,
          dest,
          kind: asset.kind,
          owner: "project_owned",
          previousOwner: "framework_template",
          category,
          reason,
        });
        continue;
      }
    }

    if (asset.owner === "generated") {
      category = "GENERATED_REBUILD";
      reason = "Owner=generated; will be regenerated by post-update gate.";
    } else if (!localExists && !installedRecord) {
      category = "ADD_SAFE";
      reason = "New asset, not present locally and not previously installed.";
    } else if (!localExists && installedRecord && installedRecord.currentHashAtInstall === null && NEVER_WRITTEN_BY_EARLY_INSTALLERS.includes(dest)) {
      category = "ADD_SAFE";
      reason = "Listed by the install, which never wrote it: added.";
    } else if (!localExists && installedRecord) {
      category = "DELETE_CONFLICT";
      reason =
        "Was installed but file is missing — possible local delete; do not silently re-add.";
    } else if (localExists && !installedRecord) {
      category = "LOCAL_ONLY";
      reason = "Local file exists outside framework; will not be touched.";
    } else if (hashMatches(localSha, targetSha)) {
      category = "UPDATE_SAFE";
      reason = "Already at target version (sha matches).";
    } else if (
      targetSha &&
      hashMatches(sha256FileLfNormalized(localPath), targetSha)
    ) {
      category = "UPDATE_SAFE";
      reason =
        "Already at target version (sha matches under LF normalization).";
      events.emitContentHashMismatch(root, {
        txId: null,
        file: dest,
        contentHashLocal: localSha,
        rawHashLocal: cHash.rawHash(localPath),
        expectedHash: targetSha,
        kind: "lf_only",
      });
    } else if (
      installedRecord &&
      !userModified.has(dest) &&
      hashMatches(localSha, installedRecord.installedHash)
    ) {
      category = "UPDATE_SAFE";
      reason =
        "Local matches the version originally installed → upstream change is safe to apply.";
    } else if (
      installedRecord &&
      !userModified.has(dest) &&
      installedRecord.installedHash &&
      hashMatches(
        sha256FileLfNormalized(localPath),
        installedRecord.installedHash,
      )
    ) {
      category = "UPDATE_SAFE";
      reason =
        "Local matches installed snapshot under LF normalization → upstream change is safe to apply.";
    } else {
      const mergeStrategy =
        asset.mergeStrategy ||
        installedRecord?.mergeStrategy ||
        "replace_if_unmodified";
      const baseHash =
        (userModified.has(dest)
          ? installedRecord.baseHash
          : installedRecord.installedHash) || null;
      if (baseHash && targetSha && hashMatches(baseHash, targetSha)) {
        category = "LOCAL_CUSTOMIZED";
        reason = LOCAL_KEPT_LABEL;
      } else if (mergeStrategy === "regenerate") {
        category = "GENERATED_REBUILD";
        reason =
          "Local customized but file is regenerable — overwriting with regenerated content.";
      } else if (mergeStrategy === "keep_local") {
        category = "LOCAL_CUSTOMIZED";
        reason = "Local customized, mergeStrategy=keep_local — leave as-is.";
      } else {
        const resolved = resolveTrueConflict({
          dest,
          asset,
          mergeStrategy,
          localPath,
          root,
          baseHash,
          installedCommit: (installed && installed.installedCommit) || null,
          sourceTreeRoot: options.sourceTreeRoot || null,
          mergeLocal,
        });
        if (resolved) {
          ({ category, reason, mergedText, mergedFromSha256, keptNotInRelease, notUtf8 } = resolved);
        } else {
          category = "MERGE_CONFLICT";
          reason = "Local customized, mergeStrategy=" + mergeStrategy + " — changed both locally and in this version; requires human review.";
        }
        if (targetSha) {
          events.emitContentHashMismatch(root, {
            txId: null,
            file: dest,
            contentHashLocal: localSha,
            rawHashLocal: localExists ? cHash.rawHash(localPath) : null,
            expectedHash: targetSha,
            kind: "real_drift",
          });
        }
      }
    }

    decisions.push({
      id: asset.id,
      dest,
      kind: asset.kind,
      owner: asset.owner || "framework",
      category,
      reason,
      ...(mergedText !== undefined ? { mergedText } : {}),
      ...(mergedFromSha256 !== undefined ? { mergedFromSha256 } : {}),
      ...(keptNotInRelease ? { keptNotInRelease } : {}),
      ...(notUtf8 ? { notUtf8 } : {}),
    });
  }

  for (const [dest, rec] of installedAssets) {
    if (!targetAssets.has(dest)) {
      const localPath = path.join(root, dest);
      const localExists = fs.existsSync(localPath);
      const localSha = localExists ? sha256File(localPath) : null;
      let category = "DELETE_SAFE";
      let reason =
        "Removed in target version, local matches installed (safe to delete).";
      let keptBecause;
      if (!localExists) {
        category = "DELETE_SAFE";
        reason = "Already gone locally.";
      } else if (!rec.installedHash) {
        category = "ORPHAN_KEPT";
        reason = ORPHAN_UNVERIFIED_LABEL;
        keptBecause = "unverified";
      } else if (
        !cHash.hashMatches(localSha, rec.installedHash) ||
        userModified.has(dest)
      ) {
        category = "ORPHAN_KEPT";
        reason = ORPHAN_KEPT_LABEL;
        keptBecause = "modified";
      }
      decisions.push({
        id: rec.id || dest,
        dest,
        kind: rec.kind || "unknown",
        owner: rec.owner || "framework",
        category,
        reason,
        ...(keptBecause ? { keptBecause } : {}),
      });
    }
  }

  return decisions;
}

function summarize(decisions) {
  const counts = {};
  for (const d of decisions) counts[d.category] = (counts[d.category] || 0) + 1;
  return counts;
}

function planClass(decisions) {
  const map = {
    ADD_SAFE: "A",
    UPDATE_SAFE: "A",
    DELETE_SAFE: "A",
    ORPHAN_KEPT: "A",

    GENERATED_REBUILD: "A",
    MERGE_SAFE: "B",
    MERGE_CLEAN: "A",
    MERGE_KEPT_LOCAL: "B",
    RENAME_SAFE: "B",
    MIGRATION_REQUIRED: "B",
    LOCAL_ONLY: "A",
    LOCAL_CUSTOMIZED: "A",
    MERGE_CONFLICT: "C",
    DELETE_CONFLICT: "C",
    RENAME_CONFLICT: "C",
  };
  const out = { A: [], B: [], C: [] };
  for (const d of decisions) {
    const cls = map[d.category] || "C";
    out[cls].push(d);
  }
  return out;
}

function backupFile(targetRoot, txDir, relPath) {
  const abs = path.join(targetRoot, relPath);
  if (!fs.existsSync(abs)) return null;
  const dest = path.join(txDir, "backup", relPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(abs, dest);
  return dest;
}

const { freeSibling } = require("./lib/free-sibling");

function mustRecordDelta(txDir, entry) {
  if (!transactionModule.recordDelta(txDir, entry)) {
    throw new Error(`could not record rollback delta for ${entry.dest}`);
  }
}

function writeSiblingRecorded(txDir, targetRoot, siblingRel, bytes, preservesFor) {
  const abs = path.join(targetRoot, siblingRel);
  ensureDir(path.dirname(abs));
  fs.writeFileSync(abs, bytes, { flag: "wx" });
  try {
    mustRecordDelta(txDir, {
      kind: "keep-local-sibling",
      dest: siblingRel,
      sha256: transactionModule.sha256Buffer(bytes),
      ...(preservesFor ? { preservesFor } : {}),
    });
  } catch (err) {
    try {
      fs.unlinkSync(abs);
    } catch {
    }
    throw err;
  }
}

function replaceLiveRecorded(txDir, targetRoot, rel, src, kind, expectSha256) {
  const abs = path.join(targetRoot, rel);
  if (expectSha256 !== undefined) assertUnchanged(abs, rel, expectSha256);
  backupFile(targetRoot, txDir, rel);
  mustRecordDelta(txDir, {
    kind,
    dest: rel,
    sha256: Buffer.isBuffer(src)
      ? transactionModule.sha256Buffer(src)
      : src
        ? transactionModule.sha256File(src)
        : null,
  });
  if (src === null) {
    fs.unlinkSync(abs);
    return;
  }
  ensureDir(path.dirname(abs));
  writeViaTemp(abs, src, expectSha256 !== undefined ? () => assertUnchanged(abs, rel, expectSha256) : null, {
    replaces: true,
  });
}

const { writeViaTemp, assertUnchanged } = require("./lib/write-via-temp");

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function flattenSourceAssets(manifest) {
  const out = new Map();
  for (const kind of Object.keys(manifest.assets || {})) {
    for (const a of manifest.assets[kind]) {
      out.set(a.dest, { ...a, kind });
    }
  }
  return out;
}

function keepLocalOwnerClass(dest) {
  const d = String(dest || "").replace(/\\/g, "/");
  if (/\.md$/i.test(d)) return "content";
  return "engine";
}

function applyUpdateDecisions(
  sourceTreeRoot,
  targetRoot,
  decisions,
  capsuleManifest,
  txDir,
  opts,
) {
  const counts = {
    added: 0,
    updated: 0,
    unchanged: 0,
    deleted: 0,
    deletes_skipped: 0,
    kept_modified: 0,
    kept_unverified: 0,
    merge_conflicts_held: 0,
    skipped_no_op: 0,
    errors: 0,
    backups: 0,
    local_kept: 0,
    local_took_target: 0,
    merged: 0,
    kept_edited: 0,
    kept_new_beside: 0,
    kept_not_written: 0,
    refused_link: 0,
    changed_during_update: 0,
  };
  const errors = [];
  const perFile = [];
  const savedConflicts = [];
  const localOverrides = [];

  const sourceAssets = flattenSourceAssets(capsuleManifest);

  for (const d of decisions) {
    const dstAbs = path.join(targetRoot, d.dest);
    let journaled = false;
    let refused = false;
    const journal = (sha256) => {
      mustRecordDelta(txDir, { kind: "entry-written", dest: d.dest, sha256 });
      journaled = true;
    };
    const refusedLink = (abs, action) => {
      const outside = transactionModule.outsideRoot(targetRoot, abs);
      if (!outside) return false;
      refused = true;
      const reason = `${outside} — not ${action} through the link`;
      counts.refused_link += 1;
      perFile.push({ dest: d.dest, status: "refused_link", category: d.category, reason });
      process.stderr.write(`mc:update: ${reason}\n`);
      return true;
    };
    try {
      switch (d.category) {
        case "ADD_SAFE":
        case "UPDATE_SAFE":
        case "GENERATED_REBUILD": {
          const asset = sourceAssets.get(d.dest);
          if (!asset) {
            counts.errors += 1;
            errors.push({
              dest: d.dest,
              error: "asset not in source manifest",
            });
            perFile.push({ dest: d.dest, status: "error", category: d.category, error: "asset not in source manifest" });
            break;
          }
          const srcAbs = path.join(sourceTreeRoot, asset.src);
          if (!fs.existsSync(srcAbs)) {
            counts.errors += 1;
            errors.push({
              dest: d.dest,
              error: `source missing: ${asset.src}`,
            });
            perFile.push({ dest: d.dest, status: "error", category: d.category, error: `source missing: ${asset.src}` });
            break;
          }
          if (
            d.category === "UPDATE_SAFE" &&
            fs.existsSync(dstAbs) &&
            cHash.contentHash(srcAbs) === cHash.contentHash(dstAbs)
          ) {
            counts.unchanged += 1;
            perFile.push({ dest: d.dest, status: "unchanged", category: d.category });
            break;
          }
          if (refusedLink(dstAbs, "written")) break;
          if (d.category === "ADD_SAFE") {
            ensureDir(path.dirname(dstAbs));
            const writtenDigest = transactionModule.sha256File(srcAbs);
            try {
              fs.copyFileSync(srcAbs, dstAbs, fs.constants.COPYFILE_EXCL);
            } catch (e) {
              if (e.code !== "EEXIST") throw e;
              journal(null);
              const sibling = freeSibling(targetRoot, `${d.dest}.mc-new`);
              try {
                writeSiblingRecorded(txDir, targetRoot, sibling, fs.readFileSync(srcAbs));
              } catch (err) {
                const why = err.code === "EEXIST"
                  ? `${sibling} was taken at that moment, and is left as it is`
                  : `writing ${sibling} failed: ${err.code || err.message}`;
                const reason = `created while the update ran — yours kept; the new version was not written (${why})`;
                counts.kept_not_written += 1;
                perFile.push({ dest: d.dest, status: "kept_not_written", category: d.category, reason });
                process.stderr.write(`mc:update: ${d.dest} ${reason}\n`);
                if (err.code !== "EEXIST") throw err;
                break;
              }
              counts.kept_new_beside += 1;
              const installedHash = cHash.contentHash(dstAbs);
              const incomingHash = cHash.contentHash(srcAbs);
              localOverrides.push({
                path: d.dest, class: "content", action: "kept-local",
                installedHash, incomingHash, sibling,
                newerAvailable: installedHash !== incomingHash,
                recordedAt: new Date().toISOString(),
              });
              const reason = `created while the update ran — yours kept; the new version is beside it as ${sibling}`;
              perFile.push({ dest: d.dest, status: "kept_with_new_beside", category: d.category, sibling, reason });
              process.stderr.write(`mc:update: ${d.dest} ${reason}\n`);
              break;
            }
            journal(writtenDigest);
            counts.added += 1;
            perFile.push({ dest: d.dest, status: "added", category: d.category });
            break;
          }
          const existedBefore = fs.existsSync(dstAbs);
          if (existedBefore) {
            backupFile(targetRoot, txDir, d.dest);
            counts.backups += 1;
          }
          const writtenDigest = transactionModule.sha256File(srcAbs);
          ensureDir(path.dirname(dstAbs));
          fs.copyFileSync(srcAbs, dstAbs);
          journal(writtenDigest);
          counts.updated += 1;
          perFile.push({ dest: d.dest, status: "repaired", category: d.category });
          break;
        }
        case "MERGE_CONFLICT": {
          if (opts.keepLocal) {
            const asset = sourceAssets.get(d.dest);
            const srcAbs = asset ? path.join(sourceTreeRoot, asset.src) : null;
            if (fs.existsSync(dstAbs) && srcAbs && fs.existsSync(srcAbs)) {
              if (refusedLink(dstAbs, "written")) break;
              const cls = keepLocalOwnerClass(d.dest);
              const installedHash = cHash.contentHash(dstAbs);
              const incomingHash = cHash.contentHash(srcAbs);
              if (cls === "content") {
                const sibling = freeSibling(targetRoot, `${d.dest}.mc-new`);
                writeSiblingRecorded(txDir, targetRoot, sibling, fs.readFileSync(srcAbs));
                counts.local_kept += 1;
                localOverrides.push({
                  path: d.dest, class: "content", action: "kept-local",
                  installedHash, incomingHash, sibling,
                  newerAvailable: installedHash !== incomingHash,
                  recordedAt: new Date().toISOString(),
                });
                perFile.push({ dest: d.dest, status: "kept_local", category: d.category, reason: `local kept live; incoming written beside as ${sibling}` });
              } else {
                const fromV = opts.fromVersion || "local";
                const sibling = freeSibling(targetRoot, `${d.dest}.local-${fromV}`);
                writeSiblingRecorded(txDir, targetRoot, sibling, fs.readFileSync(dstAbs), d.dest);
                replaceLiveRecorded(txDir, targetRoot, d.dest, srcAbs, "keep-local-engine-restore");
                counts.backups += 1;
                counts.local_took_target += 1;
                localOverrides.push({
                  path: d.dest, class: "engine", action: "took-target",
                  installedHash, incomingHash, sibling,
                  newerAvailable: false,
                  recordedAt: new Date().toISOString(),
                });
                perFile.push({ dest: d.dest, status: "took_target_saved_local", category: d.category, reason: `target version applied; local saved as ${sibling}` });
              }
              break;
            }
          }
          if (opts.saveConflicts && opts.conflictsDir) {
            const asset = sourceAssets.get(d.dest);
            const srcAbs = asset ? path.join(sourceTreeRoot, asset.src) : null;
            if (fs.existsSync(dstAbs) && srcAbs && fs.existsSync(srcAbs)) {
              if (refusedLink(dstAbs, "written")) break;
              let savedAbs = path.join(opts.conflictsDir, d.dest);
              if (fs.existsSync(savedAbs)) {
                let n = 2;
                while (fs.existsSync(`${savedAbs}.${n}`)) n++;
                savedAbs = `${savedAbs}.${n}`;
              }
              if (refusedLink(savedAbs, "saved")) break;
              ensureDir(path.dirname(savedAbs));
              fs.copyFileSync(dstAbs, savedAbs);
              replaceLiveRecorded(txDir, targetRoot, d.dest, srcAbs, "conflict-restore");
              counts.backups += 1;
              const savedRel = path.relative(targetRoot, savedAbs).replace(/\\/g, "/");
              counts.conflicts_saved = (counts.conflicts_saved || 0) + 1;
              savedConflicts.push({ dest: d.dest, savedTo: savedRel });
              perFile.push({ dest: d.dest, status: "conflict_saved", category: d.category, reason: `local saved to ${savedRel}; target version applied` });
              break;
            }
          }
          counts.merge_conflicts_held += 1;
          perFile.push({ dest: d.dest, status: "conflict", category: d.category, reason: d.reason || "" });
          break;
        }
        case "DELETE_SAFE": {
          if (!opts.confirmDeletes) {
            counts.deletes_skipped += 1;
            perFile.push({ dest: d.dest, status: "delete_skipped", category: d.category });
            break;
          }
          if (fs.existsSync(dstAbs)) {
            if (refusedLink(dstAbs, "deleted")) break;
            backupFile(targetRoot, txDir, d.dest);
            counts.backups += 1;
            fs.unlinkSync(dstAbs);
            journal(null);
            counts.deleted += 1;
            perFile.push({ dest: d.dest, status: "deleted", category: d.category });
          } else {
            counts.skipped_no_op += 1;
            perFile.push({ dest: d.dest, status: "unchanged", category: d.category });
          }
          break;
        }
        case "ORPHAN_KEPT": {
          if (d.keptBecause === "unverified") {
            counts.kept_unverified += 1;
            perFile.push({ dest: d.dest, status: "kept_unverified", category: d.category, reason: d.reason || ORPHAN_UNVERIFIED_LABEL });
          } else {
            counts.kept_modified += 1;
            perFile.push({ dest: d.dest, status: "kept_modified", category: d.category, reason: d.reason || ORPHAN_KEPT_LABEL });
          }
          break;
        }
        case "DELETE_CONFLICT": {
          if (opts.keepLocal && fs.existsSync(dstAbs)) {
            if (refusedLink(dstAbs, "deleted")) break;
            const fromV = opts.fromVersion || "local";
            const sibling = freeSibling(targetRoot, `${d.dest}.local-${fromV}`);
            const installedHash = cHash.contentHash(dstAbs);
            writeSiblingRecorded(txDir, targetRoot, sibling, fs.readFileSync(dstAbs), d.dest);
            replaceLiveRecorded(txDir, targetRoot, d.dest, null, "keep-local-engine-restore");
            counts.backups += 1;
            counts.deleted += 1;
            counts.local_took_target += 1;
            localOverrides.push({
              path: d.dest, class: "engine", action: "deleted-saved-local",
              installedHash, incomingHash: null, sibling,
              newerAvailable: false,
              recordedAt: new Date().toISOString(),
            });
            perFile.push({ dest: d.dest, status: "delete_conflict_saved", category: d.category, reason: `removed in target; local saved as ${sibling}` });
            break;
          }
          counts.skipped_no_op += 1;
          perFile.push({ dest: d.dest, status: "delete_conflict", category: d.category, reason: d.reason || "" });
          break;
        }
        case "LOCAL_ONLY":
          counts.skipped_no_op += 1;
          perFile.push({ dest: d.dest, status: "local_only", category: d.category });
          break;
        case "MERGE_CLEAN": {
          if (typeof d.mergedText !== "string") {
            throw new Error("MERGE_CLEAN decision carries no merged text");
          }
          if (typeof d.mergedFromSha256 !== "string") {
            throw new Error("MERGE_CLEAN decision carries no digest of the file it merged");
          }
          if (refusedLink(dstAbs, "written")) break;
          try {
            replaceLiveRecorded(
              txDir, targetRoot, d.dest, Buffer.from(d.mergedText, "utf8"), "keep-local-engine-restore", d.mergedFromSha256,
            );
          } catch (e) {
            if (e.code !== "ECHANGED") throw e;
            counts.changed_during_update += 1;
            const reason = "changed during the update — kept as it is; the merged version was not written";
            perFile.push({ dest: d.dest, status: "changed_during_update", category: d.category, reason });
            process.stderr.write(`mc:update: ${d.dest} ${reason}\n`);
            break;
          }
          counts.backups += 1;
          counts.merged += 1;
          perFile.push({
            dest: d.dest, status: "merged", category: d.category, reason: d.reason || "",
            ...(d.keptNotInRelease ? { keptNotInRelease: d.keptNotInRelease } : {}),
          });
          break;
        }
        case "MERGE_KEPT_LOCAL": {
          const asset = sourceAssets.get(d.dest);
          const srcAbs = asset ? path.join(sourceTreeRoot, asset.src) : null;
          if (!srcAbs || !fs.existsSync(srcAbs)) {
            throw new Error("source missing: " + (asset ? asset.src : "asset not in source manifest"));
          }
          if (refusedLink(dstAbs, "written")) break;
          const sibling = freeSibling(targetRoot, d.dest + ".mc-new");
          writeSiblingRecorded(txDir, targetRoot, sibling, fs.readFileSync(srcAbs));
          counts.kept_new_beside += 1;
          const installedHash = cHash.contentHash(dstAbs);
          const incomingHash = cHash.contentHash(srcAbs);
          localOverrides.push({
            path: d.dest, class: "content", action: "kept-local",
            installedHash, incomingHash, sibling,
            newerAvailable: installedHash !== incomingHash,
            recordedAt: new Date().toISOString(),
          });
          const why = d.notUtf8 ? `${d.notUtf8} is not UTF-8 text, so it was not merged; ` : "";
          perFile.push({
            dest: d.dest, status: "kept_with_new_beside", category: d.category, sibling,
            reason: why + "yours kept; the new version is beside it as " + sibling,
            ...(d.notUtf8 ? { notUtf8: d.notUtf8 } : {}),
          });
          break;
        }
        case "LOCAL_CUSTOMIZED":
          counts.kept_edited += 1;
          counts.skipped_no_op += 1;
          perFile.push({ dest: d.dest, status: "local_customized", category: d.category, reason: d.reason || "" });
          break;
        default:
          counts.skipped_no_op += 1;
          perFile.push({ dest: d.dest, status: "skipped", category: d.category });
      }
      if (!journaled && !refused && transactionModule.SNAPSHOT_CATEGORIES.has(d.category)) {
        journal(transactionModule.sha256File(dstAbs));
      }
    } catch (e) {
      counts.errors += 1;
      errors.push({ dest: d.dest, category: d.category, error: e.message });
      perFile.push({ dest: d.dest, status: "error", category: d.category, error: e.message });
    }
  }

  return { ok: counts.errors === 0, counts, errors, perFile, savedConflicts, localOverrides };
}

function sourceHeadCommit(capsule) {
  if (capsuleCommit.capsuleNamesCommit(capsule.release)) return null;
  if (capsule.headCommit !== undefined) return capsule.headCommit;
  try {
    return capsuleCommit.headCommitForCapsule(findRepoRootFromCapsule(capsule.dir), capsule.release.version, capsule.dir);
  } catch (_) {
    return null;
  }
}

function buildInstalledSnapshot(
  version,
  capsule,
  applyResult,
  prior,
  targetRoot,
  migrationsResult,
  decisions,
  installId = require("crypto").randomBytes(16).toString("hex"),
) {
  const root = targetRoot || REPO_ROOT;
  const assets = [];
  for (const kind of Object.keys(capsule.manifest.assets || {})) {
    for (const a of capsule.manifest.assets[kind]) {
      const localPath = path.join(root, a.dest);
      const localHash = fs.existsSync(localPath) ? sha256File(localPath) : null;
      assets.push({
        id: a.id,
        kind,
        dest: a.dest,
        owner: a.owner || "framework",
        mergeStrategy: a.mergeStrategy,
        installedHash: localHash || a.sha256,
        currentHashAtInstall: localHash,
        introducedIn: a.introducedIn || version,
      });
    }
  }
  const priorApplied = (prior && Array.isArray(prior.migrationsApplied))
    ? prior.migrationsApplied
    : [];
  const newApplied = (migrationsResult && Array.isArray(migrationsResult.newlyApplied))
    ? migrationsResult.newlyApplied
    : [];
  const migrationsApplied = Array.from(new Set([...priorApplied, ...newApplied])).sort();

  const priorUserModified = (prior && Array.isArray(prior.userModified))
    ? prior.userModified
    : [];
  const newlyUserModified = Array.isArray(decisions)
    ? decisions
        .filter(
          (d) =>
            USER_MODIFIED_CATEGORIES.has(d.category) ||
            (d.category === "ORPHAN_KEPT" && d.keptBecause === "modified"),
        )
        .map((d) => d.dest)
    : [];
  const perFile = (applyResult && Array.isArray(applyResult.perFile)) ? applyResult.perFile : [];
  const destsWith = (status) => perFile.filter((p) => p.status === status).map((p) => p.dest);
  const mergeNotWritten = new Set(destsWith("changed_during_update"));
  const modifiedSet = new Set([
    ...priorUserModified, ...newlyUserModified, ...destsWith("kept_with_new_beside"), ...destsWith("kept_not_written"),
  ]);
  const decisionByDest = new Map(
    (Array.isArray(decisions) ? decisions : []).map((d) => [d.dest, d]),
  );
  const targetAssets = flattenAssets(capsule.manifest);
  for (const rec of assets) {
    const targetSha = targetAssets.get(rec.dest)?.sha256;
    if (!targetSha) continue;
    if (rec.currentHashAtInstall && hashMatches(rec.currentHashAtInstall, targetSha)) {
      modifiedSet.delete(rec.dest);
      continue;
    }
    const decision = decisionByDest.get(rec.dest);
    const sitsOnTarget =
      !!decision &&
      !mergeNotWritten.has(rec.dest) &&
      (decision.category === "MERGE_CLEAN" ||
        (decision.category === "LOCAL_CUSTOMIZED" &&
          decision.reason === LOCAL_KEPT_LABEL));
    if (modifiedSet.has(rec.dest) && sitsOnTarget) {
      rec.baseHash = targetSha;
    }
  }
  const userModified = Array.from(modifiedSet).sort();

  const priorByDest = new Map(((prior && prior.assets) || []).map((a) => [a.dest, a]));
  for (const rec of assets) {
    if (rec.currentHashAtInstall !== null || decisionByDest.get(rec.dest)?.category !== "DELETE_CONFLICT") continue;
    const before = priorByDest.get(rec.dest) || {};
    rec.currentHashAtInstall = before.currentHashAtInstall || before.installedHash || rec.installedHash;
  }

  const priorOverrides = (prior && Array.isArray(prior.localOverrides)) ? prior.localOverrides : [];
  const newOverrides = (applyResult && Array.isArray(applyResult.localOverrides)) ? applyResult.localOverrides : [];
  const overrideByPath = new Map();
  for (const o of priorOverrides) if (o && o.path) overrideByPath.set(o.path, o);
  for (const o of newOverrides) if (o && o.path) overrideByPath.set(o.path, o);
  const localOverrides = Array.from(overrideByPath.values()).sort((a, b) => a.path.localeCompare(b.path));

  const targetVersionJson = readJSON(path.join(targetRoot, "version.json"), {});
  const derivedPathRegistryVersion =
    (String(targetVersionJson.pathRegistrySchema || "").match(/v\d+$/) || [])[0] || "v5";

  return {
    $schema: "mc/framework-installed/v2",
    installedVersion: version,
    installedCommit:
      capsule.release.commit ||
      capsule.release.sourceCommit ||
      sourceHeadCommit(capsule) ||
      (prior && prior.installedCommit) ||
      null,
    installedAt: new Date().toISOString(),
    installId,
    source: capsule.dir,
    target: root,
    pathRegistryVersion: derivedPathRegistryVersion,
    manifestSchema: "mc/framework-manifest/v2",
    assets,
    generated: [
      ".claude/paths.json",
      ".claude/manifest.json",
      ".claude/settings.json",
      ".claude/agents/store.json",
      ".claude/framework-installed.json",
    ],
    applyCounts: applyResult.counts,
    migrationsApplied,
    userModified,
    localOverrides,
  };
}

function migrationChain(fromVersion, toVersion) {
  try {
    return migrationsLoader
      .listMigrations(fromVersion, toVersion)
      .map((f) => path.relative(migrationsLoader.MIGRATIONS_ROOT, f).replace(/\\/g, "/"));
  } catch {
    return [];
  }
}

async function runMigrations(fromVersion, toVersion, targetRoot, alreadyApplied) {
  const files = migrationsLoader.listMigrations(fromVersion, toVersion);
  if (files.length === 0) {
    return {
      ran: 0,
      failed: 0,
      skipped_already_applied: 0,
      log: [],
      status: "skipped",
      reason: `no migrations directory migrations/${fromVersion}-to-${toVersion}/ exists`,
    };
  }
  try {
    const log = await migrationsLoader.applyAll(fromVersion, toVersion, {
      targetRoot,
      alreadyApplied: alreadyApplied instanceof Set ? alreadyApplied : new Set(),
    });
    const skipped = log.filter((e) => e.skipped).length;
    const ran = log.length - skipped;
    const failed = log.filter((e) => e.result && e.result.ok === false).length;
    const newlyApplied = log
      .filter((e) => !e.skipped && e.result && e.result.ok)
      .map((e) => e.migration);
    return {
      ran,
      failed,
      skipped_already_applied: skipped,
      newlyApplied,
      log,
      status: failed === 0 ? "passed" : "failed",
    };
  } catch (e) {
    return {
      ran: 0,
      failed: 1,
      skipped_already_applied: 0,
      newlyApplied: [],
      log: [{ error: e.message }],
      status: "failed",
    };
  }
}

function gitignoreLines(targetRoot) {
  try {
    return fs.readFileSync(path.join(targetRoot, ".gitignore"), "utf8").split("\n").map((l) => l.trimEnd());
  } catch {
    return [];
  }
}

function describeUntracked(files, ignoreLines, { onDiskBefore, onDisk, inHead }) {
  const gone = files.filter((f) => !onDiskBefore.has(f) || !onDisk(f));
  const stagedOnly = files.filter((f) => !inHead.has(f));
  const note = (f) => {
    const notes = [];
    if (!onDiskBefore.has(f)) notes.push("already gone from disk before the update");
    else if (!onDisk(f)) notes.push("no longer on disk");
    if (!inHead.has(f)) notes.push("not in your last commit: no longer staged to be added");
    return notes.length ? ` (${notes.join("; ")})` : "";
  };
  const disk = gone.length === 0 ? "The files are still on disk." : "A file with no note about the disk is still on it.";
  const lines = [
    `git index: this update stopped tracking ${files.length} file(s). ${disk}`,
    ...files.map((f) => `  stopped tracking: ${f}${note(f)}`),
    ...ignoreLines.map((l) => `  added to .gitignore: ${l}`),
  ];
  if (stagedOnly.length === 0) {
    lines.push("These removals are STAGED, not committed: your next commit records them.");
  } else if (stagedOnly.length < files.length) {
    lines.push(
      "The removals of committed files are STAGED, not committed: your next commit records them. It records nothing for a file that is not in your last commit.",
    );
  }
  const rules = ignoreLines.length
    ? " and remove from .gitignore only the lines this update added (listed above)."
    : " (this update added no line to .gitignore).";
  lines.push(`To keep tracking a file: ${transactionModule.UNDO_ADD}${rules}`);
  lines.push("If you track such a file again by hand and commit it, the next update stops tracking it again.");
  if (gone.some((f) => inHead.has(f))) {
    lines.push('For a committed file that is not on disk: git --literal-pathspecs reset -q -- "<file>"');
  }
  return lines;
}

function rollbackNames(rollback) {
  return {
    restored: rollback.restored || [],
    removed: rollback.removed || [],
    leftInPlace: rollback.leftInPlace || [],
    notRestored: rollback.notRestored || [],
  };
}

function describeRolledBack(targetRoot, files, rollback) {
  let missing = files;
  let unread = "";
  try {
    const tracked = new Set(transactionModule.trackedPaths(targetRoot, files));
    missing = files.filter((f) => !tracked.has(f));
  } catch (e) {
    unread = ` (${e.message})`;
  }
  const what = rollback.failed ? "the rollback failed" : "the update was rolled back";
  const index =
    missing.length === 0
      ? "the files listed above as no longer tracked are tracked again."
      : `could NOT re-add (run ${transactionModule.UNDO_ADD} yourself): ${missing.join(", ")}${unread}`;
  const rest = (rollback.notRestored || []).filter((f) => !missing.includes(f));
  const others = rest.length ? ` | also not restored: ${rest.join(", ")}` : "";
  return `git index: ${what}; ${index}${others}`;
}

function headPaths(targetRoot) {
  const { git } = require("../lib/ensure-gitignore-line");
  if (git(targetRoot, ["rev-parse", "-q", "--verify", "HEAD"]).status !== 0) return new Set();
  const r = git(targetRoot, ["ls-tree", "-r", "-z", "--name-only", "HEAD"]);
  if (r.status !== 0) throw new Error(`git ls-tree failed: ${(r.stderr || "").trim()}`);
  return new Set(r.stdout.split("\0").filter(Boolean));
}

const FORCING_STEP = "001-untrack-mc-transients";

const UNTRACK_STEP = path.join(__dirname, "..", "..", "migrations", "2.3.1-to-2.3.2", "001-untrack-transients.js");

function forcedUntrackRefusal(targetRoot) {
  const { git, isGitWorkTree } = require("../lib/ensure-gitignore-line");
  if (!isGitWorkTree(targetRoot) || require("./repo-role").isCanonicalDir(targetRoot)) return null;
  const listed = git(targetRoot, ["ls-files", "-z", "--", ".mc"]);
  if (listed.status !== 0) {
    const said = (listed.stderr || (listed.error && listed.error.message) || "").trim();
    throw new Error(`git ls-files failed: ${said}`);
  }
  const files = [...new Set(listed.stdout.split("\0").filter(Boolean))];
  const broken = files.find((f) => /[\r\n]/.test(f));
  if (broken) {
    return `a tracked file name contains a line break: ${JSON.stringify(broken)}. Rename or untrack it, then run the update again`;
  }
  if (!fs.existsSync(UNTRACK_STEP)) {
    return "the staged-work check for this update is missing from this copy of Master Console (migrations/2.3.1-to-2.3.2). Run the update from a complete Master Console checkout, such as the release tag's worktree";
  }
  const { untrackRefusal } = require("../../migrations/2.3.1-to-2.3.2/001-untrack-transients");
  return untrackRefusal(targetRoot, files);
}

async function runUntrackStep(targetRoot, log) {
  if (!fs.existsSync(UNTRACK_STEP)) {
    console.error("[update] this copy of Master Console does not carry the step that stops tracking committed run state and logs, so it was not run.");
    return null;
  }
  const step = require("../../migrations/2.3.1-to-2.3.2/001-untrack-transients");
  if (log.some((e) => e.migration === step.id && !e.skipped)) return null;
  return step.apply({ targetRoot });
}

async function runBeforePreflightMigrations(fromVersion, toVersion, targetRoot, alreadyApplied) {
  const exists = (f) => fs.existsSync(path.join(targetRoot, f));
  const entryPath = (e) => e.slice(e.indexOf("\t") + 1);
  let entries;
  let trackedBefore;
  let inHead;
  const stop = (error) => ({ ok: false, error, log: [], newlyApplied: [], untracked: [], entries: [], ignoreLines: [], notice: [] });
  try {
    const planned = await migrationsLoader.listBeforePreflight(fromVersion, toVersion);
    if (planned.some((m) => m.id === FORCING_STEP && !alreadyApplied.has(m.id))) {
      const refused = forcedUntrackRefusal(targetRoot);
      if (refused) return stop(refused);
    }
    entries = transactionModule.indexEntries(targetRoot, ["."]);
    trackedBefore = [...new Set(entries.map(entryPath))];
    inHead = trackedBefore.length ? headPaths(targetRoot) : new Set();
  } catch (e) {
    return stop(e.message);
  }
  const onDiskBefore = new Set(trackedBefore.filter(exists));
  const ignoredBefore = new Set(gitignoreLines(targetRoot));
  const done = () => {
    const ignoreLines = gitignoreLines(targetRoot).filter(
      (l) => l && !l.startsWith("#") && !ignoredBefore.has(l),
    );
    let files;
    try {
      const still = new Set(trackedBefore.length ? transactionModule.trackedPaths(targetRoot, ["."]) : []);
      files = trackedBefore.filter((p) => !still.has(p));
    } catch (e) {
      return { ok: false, error: e.message, untracked: trackedBefore, entries, ignoreLines, notice: [] };
    }
    const gone = new Set(files);
    const notice = files.length
      ? describeUntracked(files, ignoreLines, { onDiskBefore, onDisk: exists, inHead })
      : [];
    for (const line of notice) process.stderr.write(`[update] ${line}\n`);
    return { untracked: files, entries: entries.filter((e) => gone.has(entryPath(e))), ignoreLines, notice };
  };
  let log;
  try {
    log = await migrationsLoader.applyAll(fromVersion, toVersion, {
      targetRoot,
      alreadyApplied,
      phase: migrationsLoader.BEFORE_PREFLIGHT,
    });
  } catch (e) {
    return { ok: false, error: e.message, log: [], newlyApplied: [], ...done() };
  }
  for (const e of log) {
    process.stderr.write(`[update] before-preflight migration ${e.migration}: ${JSON.stringify(e.result)}\n`);
  }
  const failed = "a step before the checks reported a failure";
  const bad = log.find((e) => e.result && e.result.ok === false);
  let error = bad ? bad.result.error || failed : null;
  if (!bad) {
    try {
      const extra = await runUntrackStep(targetRoot, log);
      if (extra && !extra.ok) error = extra.error || failed;
    } catch (e) {
      error = e.message;
    }
  }
  return {
    ok: error === null,
    error,
    log,
    newlyApplied: log.filter((e) => !e.skipped && e.result && e.result.ok).map((e) => e.migration),
    ...done(),
  };
}

function withBeforePreflight(result, before) {
  if (before.log.length === 0) return result;
  const ran = before.log.filter((e) => !e.skipped).length;
  return {
    ...result,
    ran: result.ran + ran,
    skipped_already_applied: result.skipped_already_applied + (before.log.length - ran),
    newlyApplied: [...before.newlyApplied, ...(result.newlyApplied || [])],
    log: [...before.log, ...result.log],
    status: result.status === "skipped" ? "passed" : result.status,
    reason: result.status === "skipped" ? undefined : result.reason,
  };
}

function runPostUpdateChecks(checks, targetRoot) {
  const out = [];
  for (const check of checks || []) {
    if (typeof check !== "string" || !check.trim()) {
      out.push({ check, status: "degraded", reason: "empty/invalid entry" });
      continue;
    }
    const trimmed = check.trim();
    const m = trimmed.match(/^node\s+(\S+)(?:\s+(.*))?$/);
    if (!m) {
      out.push({
        check,
        status: "degraded",
        reason: "non-node check; cannot run automatically",
      });
      continue;
    }
    const scriptRel = m[1];
    const args = m[2] ? m[2].split(/\s+/) : [];
    const scriptAbs = path.join(targetRoot, scriptRel);
    if (!fs.existsSync(scriptAbs)) {
      out.push({
        check,
        status: "degraded",
        reason: `script missing in target: ${scriptRel}`,
      });
      continue;
    }
    const r = spawnSync(process.execPath, [scriptAbs, ...args], {
      cwd: targetRoot,
      env: { ...process.env, CLAUDE_PROJECT_DIR: targetRoot },
      encoding: "utf8",
      timeout: 60_000,
    });
    out.push({
      check,
      status: r.status === 0 ? "passed" : "failed",
      exitCode: r.status,
      stderr: (r.stderr || "").slice(0, 200),
    });
  }
  return out;
}

function runGenerators(targetRoot, decisions) {
  const generatedRebuilds = Array.isArray(decisions)
    ? decisions.filter((d) => d.category === "GENERATED_REBUILD").length
    : 0;
  const generators = [
    "scripts/paths/build.js",
    "scripts/hooks/build.js",
    "scripts/generate-framework-manifest.js",
  ];
  const log = [];
  for (const rel of generators) {
    const abs = path.join(targetRoot, rel);
    if (!fs.existsSync(abs)) {
      log.push({ generator: rel, status: "skipped", reason: "not present in target" });
      continue;
    }
    const refusals = rel === "scripts/paths/build.js" ? require("./scaffold-core").pathsGeneratorRefusals(targetRoot, abs) : [];
    if (refusals.length > 0) {
      for (const s of refusals) {
        process.stderr.write(`mc:update: ${s} — the paths generator was not run, so nothing is written through the link\n`);
      }
      log.push({ generator: rel, status: "skipped", reason: refusals.join("; ") });
      continue;
    }
    const r = spawnSync(process.execPath, [abs], {
      cwd: targetRoot,
      env: { ...process.env, CLAUDE_PROJECT_DIR: targetRoot },
      encoding: "utf8",
      timeout: 120_000,
    });
    log.push({
      generator: rel,
      status: r.status === 0 ? "ran" : "failed",
      exitCode: r.status,
      stderr: (r.stderr || "").slice(0, 200),
      ...(rel === "scripts/hooks/build.js" && r.status === EXIT_LEFT_AS_IS
        ? { settingsLeft: settingsLeftEntry(r.stderr) }
        : {}),
    });
  }
  return { ran: true, generatedRebuilds, log };
}

const EXIT_LEFT_AS_IS = 3;
const RECORD_NOT_WRITABLE = "UPDATE STOPPED: .claude/framework-installed.json cannot be written, so nothing was changed.";
function settingsLeftEntry(stderr) {
  const obj = stderr && typeof stderr === "object" ? stderr : null;
  const text = (obj ? obj.error : stderr) || "";
  if (obj && obj.reason === "copy-not-saved") {
    return {
      file: ".claude/settings.json",
      reason: `was read, but a copy of it could not be saved (${obj.copyError || "no reason given"}); the compile did not change its allow rules`,
      kind: "copy",
    };
  }
  const m = /settings(\.local)?\.json (is not .*?); left as it is/.exec(text);
  let kind = "other";
  if (m && m[2] === "is not inside the project (it leads out through a link)") kind = "link";
  else if (/settings(\.local)?\.json (is not valid JSON|is not UTF-8 text|could not be read)/.test(text)) kind = "unreadable";
  const quoted = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0];
  return {
    file: m && m[1] ? ".claude/settings.local.json" : ".claude/settings.json",
    reason: m ? m[2] : quoted ? `could not be updated; the script said: ${quoted.slice(0, 300)}` : "could not be updated (the script gave no reason)",
    kind,
  };
}

const SETTINGS_REL = ".claude/settings.json";
const SETTINGS_LOCAL_REL = ".claude/settings.local.json";
const settingsCompile = () => require("./settings/compile.js");

function unreadableLocalSettings(targetRoot) {
  if (!fs.existsSync(mcProjectPath(targetRoot, "_mc/settings/defaults.json"))) return null;
  const file = path.join(targetRoot, SETTINGS_LOCAL_REL);
  let why;
  try {
    why = settingsCompile().localRewriteRefusal(file);
  } catch (err) {
    why = `could not be read (${err.code || err.message})`;
  }
  return why ? `${SETTINGS_LOCAL_REL} ${why}` : null;
}

const earlyForm = (event, matcher, name) => {
  const script = `scripts/hooks/${name}.js`;
  const handler = Object.freeze({ type: "command", command: `node "$CLAUDE_PROJECT_DIR/${script}"` });
  return Object.freeze({ event, matcher, handler, name, script });
};
const EARLY_HOOKS = Object.freeze([
  earlyForm("UserPromptSubmit", "", "smart-context"),
  earlyForm("PostToolUse", "Edit|Write", "save-session-lint"),
  earlyForm("PostToolUse", "Edit|Write", "path-guard"),
]);

function retiredEarlyHooks(sourceTreeRoot) {
  const registry = readObject(path.join(sourceTreeRoot, "framework", "hooks.registry.json"));
  if (!registry || !Array.isArray(registry.hooks)) return [];
  return EARLY_HOOKS.filter(
    (form) =>
      !registry.hooks.some(
        (h) => h && h.enabled !== false && h.script === form.script && (h.registrations || []).some((r) => r.event === form.event),
      ),
  );
}

function removeHookEntries(doc, forms) {
  return forms.filter((form) => {
    const blocks = doc?.hooks?.[form.event];
    if (!Array.isArray(blocks)) return false;
    const handler = JSON.stringify(form.handler);
    let found = false;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const block = blocks[i];
      if (!block || block.matcher !== form.matcher || !Array.isArray(block.hooks)) continue;
      const kept = block.hooks.filter((h) => JSON.stringify(h) !== handler);
      if (kept.length === block.hooks.length) continue;
      found = true;
      block.hooks = kept;
      if (kept.length === 0 && Object.keys(block).every((k) => k === "hooks" || k === "matcher")) blocks.splice(i, 1);
    }
    if (found && blocks.length === 0) delete doc.hooks[form.event];
    return found;
  });
}

function takeOutEarlyHooks(targetRoot, sourceTreeRoot, before) {
  const nothing = { found: [], backup: null };
  if (before.hadLayer || !before.ownFrom) return nothing;
  const doc = readObject(before.ownFrom);
  const found = removeHookEntries(doc, retiredEarlyHooks(sourceTreeRoot));
  if (found.length === 0) return nothing;
  const stop = (what, err) =>
    new Error(`UPDATE STOPPED: ${what} (${String(err.message).replace(/\s+/g, " ")}), so nothing was changed. Run the update again.`);
  let backup;
  try {
    const outside = transactionModule.outsideRoot(targetRoot, path.join(targetRoot, ".mc-backup", "copy"));
    if (outside) throw new Error(outside);
    backup = settingsCompile().backupSettingsBefore(path.resolve(targetRoot, SETTINGS_REL), fs.readFileSync(before.ownFrom));
  } catch (err) {
    throw stop(`a copy of ${SETTINGS_REL} could not be saved`, err);
  }
  const without = path.join(path.dirname(before.ownFrom), "settings.own.json");
  try {
    fs.writeFileSync(without, JSON.stringify(doc, null, 2) + "\n");
  } catch (err) {
    throw stop(`the copy of ${SETTINGS_REL} without the old hooks could not be written`, err);
  }
  before.ownFrom = without;
  return { found, backup };
}

function earlyHookLines(targetRoot, { found, backup }) {
  const now = readObject(path.join(targetRoot, SETTINGS_REL));
  const gone = (form) =>
    removeHookEntries(structuredClone(now), [form, { ...form, handler: hookEntry.execHookEntry(form.script) }]).length === 0;
  return found
    .filter((form) => now && gone(form))
    .map((form) => `${form.name} has been taken out of ${SETTINGS_REL}; the file as it was is in ${backup}.`);
}

const EARLY_VERSIONS = Object.freeze(["2.1.0", "2.3.0", "2.3.1"]);

const FIRST_TAKING_VERSION = "2.9.0";
const ROLLED_BACK_OUTCOMES = Object.freeze(["rolled-back", "rollback-partial"]);

function earlyUpdateRecords(targetRoot) {
  const root = path.join(targetRoot, ".mc", "transactions");
  let names;
  try {
    names = fs.readdirSync(root);
  } catch (err) {
    return err.code === "ENOENT" ? [] : null;
  }
  const records = [];
  for (const name of names.filter((n) => transactionModule.isUpdateTransactionId(n))) {
    const dir = path.join(root, name);
    const header = readObject(path.join(dir, "header.json"));
    if (!header || typeof header.fromVersion !== "string") return null;
    if (!EARLY_VERSIONS.includes(header.fromVersion)) continue;
    const reached = compareSemver(header.toVersion, FIRST_TAKING_VERSION);
    if (reached === null) return null;
    if (reached >= 0) continue;
    const resultFile = path.join(dir, "result.json");
    if (!fs.existsSync(resultFile)) continue;
    const result = readObject(resultFile);
    if (!result || typeof result.outcome !== "string") return null;
    if (ROLLED_BACK_OUTCOMES.includes(result.outcome)) continue;
    if (!/^committed(-|$)/.test(result.outcome) || result.rollback) return null;
    const settings = readObject(path.join(dir, "settings-before", "settings.json"));
    const metadata = readObject(path.join(dir, "snapshot.json"))?.metadata;
    const entry = Array.isArray(metadata) ? metadata.find((m) => m && m.dest === SETTINGS_LOCAL_REL) : null;
    if (!settings || !entry || typeof entry.existed_pre_apply !== "boolean") return null;
    if (entry.existed_pre_apply !== Boolean(entry.backup_path)) return null;
    const local = entry.existed_pre_apply ? readObject(path.join(dir, String(entry.backup_path))) : {};
    if (!local) return null;
    records.push({ settings, local });
  }
  return records;
}

function holdsHook(doc, form) {
  const blocks = doc?.hooks?.[form.event];
  return (Array.isArray(blocks) ? blocks : []).some(
    (b) => b && b.matcher === form.matcher && Array.isArray(b.hooks) && b.hooks.some((h) => hookEntry.hookEntryText(h).includes(form.script)),
  );
}

function copiedHookForms(targetRoot, sourceTreeRoot) {
  const records = earlyUpdateRecords(targetRoot);
  if (!records) return [];
  return retiredEarlyHooks(sourceTreeRoot)
    .filter(
      (early) =>
        records.length === 0 ||
        (records.every((r) => removeHookEntries(structuredClone(r.settings), [early]).length > 0) &&
          !records.some((r) => holdsHook(r.local, early))),
    )
    .map((early) => ({ ...early, handler: hookEntry.execHookEntry(early.script) }));
}

function withoutHooks(bytes, forms) {
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const doc = JSON.parse(text);
  const found = removeHookEntries(doc, forms);
  if (found.length === 0) return { found, bytes };
  const { start, end } = settingsCompile().scanJson(text).props.filter((p) => p.key === "hooks").pop().node;
  const indent = /\n([ \t]+)\S/.exec(text)?.[1] || "  ";
  const lead = /[ \t]*/.exec(text.slice(text.lastIndexOf("\n", start) + 1))[0];
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const hooks = JSON.stringify(doc.hooks, null, indent).replace(/\n/g, eol + lead);
  const next = (bom ? "\ufeff" : "") + text.slice(0, start) + hooks + text.slice(end);
  return { found, bytes: Buffer.from(next, "utf8") };
}

function takeOutCopiedHooks(targetRoot, sourceTreeRoot, before) {
  const nothing = { found: [], backup: null };
  const file = path.join(targetRoot, SETTINGS_LOCAL_REL);
  let bytes;
  try {
    if (!fs.lstatSync(file).isFile()) return nothing;
    if (transactionModule.outsideRoot(targetRoot, file) || settingsCompile().localRewriteRefusal(file)) return nothing;
    bytes = fs.readFileSync(file);
  } catch {
    return nothing;
  }
  const forms = copiedHookForms(targetRoot, sourceTreeRoot);
  if (forms.length === 0) return nothing;
  const next = withoutHooks(bytes, forms);
  if (next.found.length === 0) return nothing;
  const stayed = "so hooks an earlier update had copied there were not taken out of it";
  let without = null;
  if (before.ownFrom) {
    try {
      const own = withoutHooks(fs.readFileSync(before.ownFrom), next.found);
      if (own.found.length > 0) {
        without = path.join(path.dirname(before.ownFrom), "settings.own-local.json");
        fs.writeFileSync(without, own.bytes);
      }
    } catch (err) {
      throw new Error(`the copy of ${SETTINGS_REL} without them could not be written (${err.message}), ${stayed} (${SETTINGS_LOCAL_REL})`);
    }
  }
  let backup;
  try {
    const outside = transactionModule.outsideRoot(targetRoot, path.join(targetRoot, ".mc-backup", "copy"));
    if (outside) throw new Error(outside);
    backup = settingsCompile().backupLocalFile(file);
  } catch (err) {
    throw new Error(`no copy of ${SETTINGS_LOCAL_REL} could be saved (${err.message}), ${stayed}`);
  }
  try {
    const read = transactionModule.sha256Buffer(bytes);
    writeViaTemp(file, next.bytes, () => assertUnchanged(file, SETTINGS_LOCAL_REL, read), { replaces: true });
  } catch (err) {
    throw new Error(`${SETTINGS_LOCAL_REL} could not be rewritten (${err.message}), ${stayed}`);
  }
  if (without) before.ownFrom = without;
  return { found: next.found, backup };
}

function copiedHookLines(targetRoot, { found, backup }) {
  const now = readObject(path.join(targetRoot, SETTINGS_LOCAL_REL));
  return found
    .filter((form) => now && removeHookEntries(structuredClone(now), [form]).length === 0)
    .map((form) => `${form.name} has been taken out of ${SETTINGS_LOCAL_REL}, where an earlier update had copied it; the file as it was is in ${backup}.`);
}

function captureSettingsBefore(targetRoot, txDir) {
  const out = { ownFrom: null, priorDefaults: null, error: null, statError: null, hadLayer: true };
  try {
    out.hadLayer = fs.existsSync(mcProjectPath(targetRoot, "_mc/settings/defaults.json"));
    const dir = path.join(txDir, "settings-before");
    fs.mkdirSync(dir, { recursive: true });
    const take = (src, name) => {
      try {
        if (!fs.statSync(src).isFile()) return null;
        if (name === "settings.json" && transactionModule.outsideRoot(targetRoot, src)) return null;
      } catch (err) {
        if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return null;
        if (!out.statError) out.statError = { file: path.relative(targetRoot, src).replace(/\\/g, "/"), code: err && err.code, message: err && err.message };
        return null;
      }
      const dst = path.join(dir, name);
      try {
        fs.copyFileSync(src, dst);
      } catch (err) {
        if (name === "settings.json") {
        if (!out.statError) out.statError = { file: path.relative(targetRoot, src).replace(/\\/g, "/"), code: err && err.code, message: err && err.message, copying: true };
          return null;
        }
        throw err;
      }
      return dst;
    };
    out.ownFrom = take(path.join(targetRoot, SETTINGS_REL), "settings.json");
    out.priorDefaults = take(mcProjectPath(targetRoot, "_mc/settings/defaults.json"), "defaults.json");
  } catch (err) {
    out.error = err.message;
  }
  return out;
}

function hooksOfSettingsFile(file) {
  const out = [];
  let doc;
  try {
    doc = JSON.parse(stripBom(fs.readFileSync(file, "utf8")));
  } catch {
    return out;
  }
  if (!doc || typeof doc !== "object" || !doc.hooks || typeof doc.hooks !== "object") return out;
  for (const [event, blocks] of Object.entries(doc.hooks)) {
    for (const b of Array.isArray(blocks) ? blocks : []) {
      for (const h of b && Array.isArray(b.hooks) ? b.hooks : []) out.push({ event, matcher: (b && b.matcher) || "*", h });
    }
  }
  return out;
}

function withHookNotes(lines, targetRoot, settingsBeforeFile) {
  const notes = [];
  const warned = new Set();
  for (const rel of [SETTINGS_REL, SETTINGS_LOCAL_REL]) {
    for (const { event, matcher, h } of hooksOfSettingsFile(path.join(targetRoot, rel))) {
      const why = hookEntry.projectDirWarning(h);
      const text = hookEntry.hookEntryText(h);
      if (!why || warned.has(text)) continue;
      warned.add(text);
      notes.push(`${rel.replace(/^\.claude\//, "")}: hook ${event} (matcher ${matcher}): ${text} — ${why}`);
    }
  }
  const kept = lines.filter((l) => !(/^settings\.local\.json: hook /.test(l) && [...warned].some((t) => l.includes(`: ${t} — `))));
  let rewritten = 0;
  if (settingsBeforeFile) {
    const place = (event, matcher, h) => JSON.stringify([event, matcher, hookEntry.hookEntryIdentity(h)]);
    const compiled = new Set();
    for (const rel of [SETTINGS_REL, SETTINGS_LOCAL_REL]) {
      for (const { event, matcher, h } of hooksOfSettingsFile(path.join(targetRoot, rel))) {
        if (hookEntry.hookEntryText(h) !== "") compiled.add(place(event, matcher, h));
      }
    }
    const counted = new Set();
    for (const { event, matcher, h } of hooksOfSettingsFile(settingsBeforeFile)) {
      if (!hookEntry.isLegacyFrameworkEntry(h)) continue;
      const k = place(event, matcher, hookEntry.toExecEntry(h));
      if (compiled.has(k) && !counted.has(k)) {
        counted.add(k);
        rewritten++;
      }
    }
  }
  if (rewritten > 0) kept.push(`${rewritten} framework hook${rewritten === 1 ? "" : "s"} now start${rewritten === 1 ? "s" : ""} without a shell`);
  return [...kept, ...notes];
}

const readObject = (file) => {
  try {
    const v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(file)));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};

function ownEntriesLost(targetRoot, before) {
  const defaultsFile = mcProjectPath(targetRoot, "_mc/settings/defaults.json");
  if (!before.ownFrom || !fs.existsSync(defaultsFile)) return [];
  const own = readObject(before.ownFrom);
  const now = readObject(defaultsFile);
  if (!own || !now) return [];
  const sc = settingsCompile();
  const local = readObject(path.join(targetRoot, SETTINGS_LOCAL_REL)) || {};
  const prior = before.priorDefaults ? readObject(before.priorDefaults) : null;
  const current = sc.flatten(readObject(path.join(targetRoot, SETTINGS_REL)) || {});
  const sha = (file) => require("crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const ownSha = own._defaultsSha;
  let known = false;
  let priorUsed = prior;
  if (typeof ownSha === "string") {
    if (before.priorDefaults && prior && sha(before.priorDefaults) === ownSha) known = true;
    else if (sha(defaultsFile) === ownSha) {
      priorUsed = now;
      known = true;
    }
  }
  const mine = sc.findOwn({ own, now, prior: priorUsed, local, known }).carried;
  return mine
    .filter((e) => !current.has(e.id) || JSON.stringify(current.get(e.id).value) !== JSON.stringify(e.value))
    .map((e) => sc.describe(e));
}

function createNewlyIntroducedDirs(targetRoot, toVersion) {
  const regFile = path.join(targetRoot, "framework", "paths.registry.json");
  if (!fs.existsSync(regFile)) return { created: [], reason: "no registry" };
  let reg;
  try {
    reg = JSON.parse(stripBom(fs.readFileSync(regFile, "utf8")));
  } catch {
    return { created: [], reason: "registry unparseable" };
  }
  const created = [];
  for (const [key, entry] of Object.entries((reg && reg.paths) || {})) {
    if (!entry || entry.removedIn) continue;
    if (entry.kind !== "dir") continue;
    if (entry.introducedIn !== toVersion) continue;
    const abs = path.join(targetRoot, entry.path);
    if (fs.existsSync(abs)) continue;
    try {
      fs.mkdirSync(abs, { recursive: true });
      created.push(key);
    } catch {
    }
  }
  return { created };
}

function keptNotInReleaseLines(rows) {
  const out = [];
  for (const r of rows || []) {
    for (const k of r.keptNotInRelease || []) {
      const what = Object.prototype.hasOwnProperty.call(k, "entry") ? `${k.path} ${JSON.stringify(k.entry)}` : k.path;
      out.push(`${r.dest}: kept, not in this release: ${what}`);
    }
  }
  return out;
}

function notUtf8Lines(rows) {
  return (rows || []).filter((r) => r.notUtf8).map((r) => `${r.dest}: ${r.reason}`);
}

function refuseLinkOut(targetRoot, abs, action) {
  const outside = transactionModule.outsideRoot(targetRoot, abs);
  if (outside) throw new Error(`${outside} — not ${action} through the link`);
}

async function run(opts) {
  const pending = { targetRoot: null, paths: [], entries: [] };
  try {
    return await runUpdate(opts, pending);
  } finally {
    if (pending.paths.length > 0) {
      const r = transactionModule.retrackPaths(pending.targetRoot, pending.paths, pending.entries);
      process.stderr.write(`[update] the update stopped early: ${transactionModule.describeRetrack(r)}\n`);
    }
  }
}

async function runUpdate(opts, pending) {
  const target = opts.to;
  const apply = !!opts.apply;
  const dryRun = !!opts.dryRun || !apply;

  for (const [flag, value] of [["--source", opts.source], ["--source-root", opts.sourceRoot]]) {
    if (isNetworkPath(value)) throw new Error(REFUSAL_MESSAGE(flag));
  }

  const sourceRoot = opts.source ? path.resolve(opts.source) : REPO_ROOT;
  const targetRoot = opts.target ? path.resolve(opts.target) : REPO_ROOT;

  if (!opts.source && target && !fs.existsSync(path.join(REPO_ROOT, "framework", "releases", target, "release.json"))) {
    return {
      ok: false,
      mode: dryRun ? "dry-run" : "apply",
      error: `The release ${target} is not in this copy of Master Console. Pass the folder that holds it: --source <folder>.`,
    };
  }

  const installedFile = path.join(
    targetRoot,
    ".claude",
    "framework-installed.json",
  );
  const frameworkManifestFile = path.join(
    targetRoot,
    ".claude",
    "framework-manifest.json",
  );

  const recordedBefore = fs.existsSync(installedFile);
  let installed = readPriorRecord(targetRoot);
  const priorInstallRecord = installed ? structuredClone(installed) : null;
  const currentManifest = readJSON(frameworkManifestFile, { version: "0.0.0" });
  const fromVersion =
    (installed && installed.installedVersion) ||
    currentManifest.version ||
    "0.0.0";

  if (!target) throw new Error("Missing --to <version>");

  if (!dryRun) {
    const claude = hookEntry.checkClaudeCodeVersion({ run: opts.claudeVersionRun });
    if (claude.ok === false) {
      return {
        ok: false,
        mode: "apply",
        error: `${claude.message} The update was not started and nothing was changed.`,
      };
    }
    if (!claude.found) {
      process.stderr.write(`[update] Could not read the Claude Code version. Hooks will not run on Claude Code older than ${hookEntry.MIN_CLAUDE_CODE_VERSION}.\n`);
    }
  }

  if (!dryRun) {
    const unreadable = unreadableLocalSettings(targetRoot);
    if (unreadable) {
      return {
        ok: false,
        mode: "apply",
        error: `SETTINGS REFUSED: ${unreadable}. The update was not started and nothing was changed. Fix the error in that file (or move it away), then run the update again.`,
      };
    }
  }

  let reconciledEdits = null;
  if (opts.reconcileBaseline) {
    if (!installed && fs.existsSync(installedFile)) {
      throw new Error(
        `RECONCILE-BASELINE FAILED: ${installedFile} could not be parsed. Nothing was changed.`,
      );
    }
    const { inspectAssets } = require("../checks/mc-manifest-honesty");
    const edited = installed
      ? inspectAssets(targetRoot, installed.assets || []).edited.map(
          (i) => i.file,
        )
      : [];
    if (edited.length > 0) {
      const prior = Array.isArray(installed.userModified)
        ? installed.userModified
        : [];
      installed = {
        ...installed,
        userModified: Array.from(new Set([...prior, ...edited])).sort(),
      };
    }
    reconciledEdits = edited;
    if (dryRun) {
      process.stderr.write(
        `[update] reconcile-baseline: ${edited.length} locally edited files found (dry run, nothing written); the update keeps them\n`,
      );
    }
  }

  const capsule = loadCapsule(sourceRoot, target);
  if (capsule.release.version !== target) {
    throw new Error(
      `Capsule version mismatch: requested ${target}, capsule says ${capsule.release.version}`,
    );
  }

  let sourceIsPublicCopy = false;
  if (!capsuleCommit.capsuleNamesCommit(capsule.release)) {
    try {
      sourceIsPublicCopy = fs.statSync(path.join(findRepoRootFromCapsule(capsule.dir), "ci", "GENERATED")).isFile();
    } catch { sourceIsPublicCopy = false; }
  }
  if (sourceIsPublicCopy) {
    const checked = validatePublicCapsule(capsule.dir);
    if (!checked.ok) {
      throw new Error(`release ${target} is not a complete release capsule, so nothing was changed: ${checked.problems[0]}`);
    }
  }

  {
    const gate = require("./lib/install-preexisting");
    const linked = gate.linkedParents(targetRoot, gate.gateRels(sourceRoot, capsule.manifest));
    if (linked.length > 0) {
      const { safeValue } = require("./provider-defaults");
      const more = linked.length > 1 ? ` (and ${linked.length - 1} more such folder(s))` : "";
      return {
        ok: false,
        mode: dryRun ? "dry-run" : "apply",
        error: `UPDATE STOPPED: ${safeValue(linked[0].rel)} ${linked[0].why}${more}, on the way to where Master Console installs or keeps its files, so nothing was changed.`,
      };
    }
    const shadows = gate.shadowRefusals({ target: targetRoot, mcRoot: sourceRoot, shipManifest: capsule.manifest });
    if (shadows.length > 0) {
      const { safeValue } = require("./provider-defaults");
      const more = shadows.length > 1 ? ` (and ${shadows.length - 1} more such path(s))` : "";
      return {
        ok: false,
        mode: dryRun ? "dry-run" : "apply",
        error: `UPDATE STOPPED: ${safeValue(shadows[0].rel)} ${shadows[0].why}${more}, so nothing was changed.`,
      };
    }
    if (!dryRun && recordedBefore && !transactionModule.outsideRoot(targetRoot, installedFile)) {
      try {
        fs.closeSync(fs.openSync(installedFile, "r+"));
      } catch {
        return { ok: false, mode: "apply", error: RECORD_NOT_WRITABLE };
      }
    }
  }

  if (!dryRun) {
    const files = opts.sourceRoot ? `, files from ${path.resolve(opts.sourceRoot)}` : "";
    process.stderr.write(`[update] applying release ${target} from ${sourceRoot}${files}\n`);
  }

  if (reconciledEdits && !dryRun) {
    if (reconciledEdits.length > 0) {
      refuseLinkOut(targetRoot, installedFile, "written");
      writeViaTemp(installedFile, Buffer.from(JSON.stringify(installed, null, 2) + "\n", "utf8"));
    }
    process.stderr.write(
      `[update] reconcile-baseline: ${reconciledEdits.length} locally edited files recorded; the update keeps them\n`,
    );
  }

  let sourceTreeRoot;
  if (opts.sourceRoot) {
    sourceTreeRoot = path.resolve(opts.sourceRoot);
  } else {
    sourceTreeRoot = findRepoRootFromCapsule(capsule.dir);
  }

  if (!capsuleCommit.capsuleNamesCommit(capsule.release)) {
    capsule.headCommit = capsuleCommit.headCommitForCapsule(sourceTreeRoot, target, capsule.dir);
  }
  const decisions = classify(installed, capsule, targetRoot, { sourceTreeRoot, emitEvents: !dryRun });
  const counts = summarize(decisions);
  const byClass = planClass(decisions);

  const report = {
    fromVersion,
    toVersion: target,
    dryRun,
    sourceRoot,
    targetRoot,
    sourceTreeRoot,
    counts,
    classCounts: {
      A: byClass.A.length,
      B: byClass.B.length,
      C: byClass.C.length,
    },
    migrations: capsule.release.migrations || [],
    migrationChain: migrationChain(fromVersion, target),
    postUpdateChecks: capsule.release.postUpdateChecks || [],
  };

  if (dryRun) {
    for (const line of [...notUtf8Lines(decisions), ...keptNotInReleaseLines(decisions)]) {
      process.stderr.write(`mc:update: ${line}\n`);
    }
    const asRow = (d) => ({ id: d.id, dest: d.dest, category: d.category, reason: d.reason });
    const result = {
      ok: true,
      mode: "dry-run",
      report,
      sample: {
        A: byClass.A.slice(0, 5).map(asRow),
        B: byClass.B.slice(0, 5).map(asRow),
        C: byClass.C.slice(0, 5).map(asRow),
      },
    };
    try {
      result.providerDefaults = require("./provider-defaults").applyProviderDefaults(targetRoot, false).report;
    } catch (err) {
      result.providerDefaults = [`not moved: ${require("./provider-defaults").safeValue(err.message)}`];
    }
    const done = new Set((installed && installed.migrationsApplied) || []);
    if (!opts.refreshEntryFiles) {
      const stepPlan = require("./update-entry-docs").fileStepWritten({ decisions });
      result.entryDocs = { skipped: "off-by-default", fileStepWrote: stepPlan.written, fileStepMerged: stepPlan.merged };
      result.entryDocsFileStep = stepPlan.written;
      result.entryDocsFileStepMerged = stepPlan.merged;
    } else try {
      result.entryDocs = require("./update-entry-docs").planEntryDocs({ target: targetRoot, mcRoot: sourceTreeRoot, record: priorInstallRecord });
      const stepPlan = require("./update-entry-docs").fileStepWritten({ decisions });
      result.entryDocsFileStep = stepPlan.written;
      result.entryDocsFileStepMerged = stepPlan.merged;
    } catch (err) {
      result.entryDocs = null;
      process.stderr.write(`mc:update: entry files not planned (${err.message})\n`);
    }
    result.beforePreflight = (await migrationsLoader.listBeforePreflight(fromVersion, target))
      .filter((m) => !done.has(m.id))
      .map((m) => ({ id: m.id, description: m.description }));
    if (opts.fullPlan) {
      result.fullPlan = {
        A: byClass.A.map(asRow),
        B: byClass.B.map(asRow),
        C: byClass.C.map(asRow),
      };
    }
    return result;
  }

  if (byClass.C.length > 0 && !opts.saveConflicts && !opts.keepLocal) {
    const offenders = byClass.C.slice(0, 10).map(
      (d) => `${d.category}: ${d.dest}`,
    );
    return {
      ok: false,
      mode: "apply",
      error: `ESCALATE: ${byClass.C.length} Class C item(s) must be resolved before --apply. Sample:\n  ${offenders.join("\n  ")}\n  (re-run with --keep-local to resolve each by ownerClass keeping both versions — content stays local with a .mc-new sibling, engine takes the target with a .local-<v> sibling — or --save-conflicts to save each local copy aside and take the target version; never a silent overwrite.)`,
      report,
    };
  }

  const beforePreflight = await runBeforePreflightMigrations(
    fromVersion,
    target,
    targetRoot,
    new Set((installed && installed.migrationsApplied) || []),
  );
  pending.targetRoot = targetRoot;
  pending.paths = beforePreflight.untracked;
  pending.entries = beforePreflight.entries;
  if (!beforePreflight.ok) {
    return {
      ok: false,
      mode: "apply",
      error: `BEFORE-PREFLIGHT MIGRATION FAILED: ${beforePreflight.error}. The update stopped here; no framework file was copied.${
        beforePreflight.ignoreLines.length
          ? ` Lines added to .gitignore are still there: ${beforePreflight.ignoreLines.join(", ")}`
          : ""
      }`,
      report,
    };
  }

  let preflightReport = null;
  if (!opts.skipPreflight) {
    const diagnostic = !!opts.allRed || !!opts.diagnostic;
    preflightReport = preflightModule.runPreflight({
      targetRoot,
      sourceTreeRoot,
      toVersion: target,
      sourceRoot,
      allowStale: !!opts.allowStale,
      forceFresh: !!opts.forceFresh,
      allowVersionDrift: !!opts.allowVersionDrift,
      operatorOverrides: opts.operatorOverrides,
      overrideReason: opts.overrideReason,
      operator: opts.operator,
      allRed: diagnostic,
    });
    if (!preflightReport.ok) {
      let fullReport = preflightReport;
      if (!diagnostic) {
        try {
          fullReport = preflightModule.runPreflight({
            targetRoot,
            sourceTreeRoot,
            toVersion: target,
            sourceRoot,
            allowStale: !!opts.allowStale,
            forceFresh: !!opts.forceFresh,
            allowVersionDrift: !!opts.allowVersionDrift,
            operatorOverrides: opts.operatorOverrides,
            overrideReason: opts.overrideReason,
            operator: opts.operator,
            allRed: true,
          });
        } catch {
          fullReport = preflightReport;
        }
      }
      const reds = fullReport.gates.filter((g) => g.status === "red");
      const lines = reds.map((g, i) => {
        const rem = g.remediation
          ? `\n      Remediation: ${g.remediation.split("\n").join("\n      ")}`
          : "\n      Remediation: (none provided by gate)";
        return `  ${i + 1}. ${g.name} — ${g.reason || "(no reason)"}${rem}`;
      });
      const error =
        `PREFLIGHT BLOCKED: ${reds.length} red gate(s) must be resolved before --apply:\n` +
        lines.join("\n") +
        `\n\n  Tip: re-run with --diagnostic (alias --all-red) to evaluate every gate in one pass. ` +
        `Per-gate overrides: --operator-override <gate> --override-reason "<text>".`;
      return {
        ok: false,
        mode: "apply",
        error,
        report,
        preflight: fullReport,
      };
    }
  }

  let txId, txDir;
  if (opts.noTransaction) {
    txId = `${transactionModule.newTransactionId(targetRoot)}-notx`;
    txDir = path.join(targetRoot, ".mc", "transactions", txId);
    const journalOutside = transactionModule.outsideRoot(targetRoot, path.dirname(txDir));
    if (journalOutside) {
      return {
        ok: false,
        mode: "apply",
        error: `TRANSACTION BEGIN FAILED (ELINKOUT): the update journal folder ${journalOutside} — not writing through the link. Make .mc/ a real folder inside the project, then re-run.`,
        report,
        preflight: preflightReport,
      };
    }
    fs.mkdirSync(txDir, { recursive: true });
    fs.writeFileSync(
      path.join(txDir, "header.json"),
      JSON.stringify(
        {
          kind: "mc:update",
          txId,
          fromVersion,
          toVersion: target,
          sourceRoot,
          targetRoot,
          sourceTreeRoot,
          startedAt: new Date().toISOString(),
          noTransaction: true,
        },
        null,
        2,
      ) + "\n",
    );
    fs.writeFileSync(
      path.join(txDir, "plan.json"),
      JSON.stringify(decisions, null, 2) + "\n",
    );
    fs.writeFileSync(
      path.join(txDir, "capsule.json"),
      JSON.stringify({ dir: capsule.dir, release: capsule.release }, null, 2) +
        "\n",
    );
  } else {
    try {
      const txBegin = transactionModule.beginTransaction({
        targetRoot,
        sourceTreeRoot,
        fromVersion,
        toVersion: target,
        sourceRoot,
        decisions,
        capsule,
        allowStale: !!opts.allowStale,
        forceFresh: !!opts.forceFresh,
        allowVersionDrift: !!opts.allowVersionDrift,
        operatorOverrides: opts.operatorOverrides,
        overrideReason: opts.overrideReason,
        operator: opts.operator,
        skipFastPreflight: !!opts.skipPreflight,
      });
      txId = txBegin.txId;
      txDir = txBegin.txDir;
    } catch (e) {
      return {
        ok: false,
        mode: "apply",
        error: `TRANSACTION BEGIN FAILED (${e.code || "unknown"}): ${e.message}`,
        report,
        preflight: preflightReport,
      };
    }
  }

  const settingsBefore = captureSettingsBefore(targetRoot, txDir);
  let earlyHooks;
  try {
    earlyHooks = takeOutEarlyHooks(targetRoot, sourceTreeRoot, settingsBefore);
  } catch (err) {
    if (!opts.noTransaction) transactionModule.clearActiveLock(targetRoot);
    fs.rmSync(txDir, { recursive: true, force: true });
    return { ok: false, mode: "apply", error: err.message, report, preflight: preflightReport };
  }

  const installId = require("crypto").randomBytes(16).toString("hex");
  if (!transactionModule.outsideRoot(targetRoot, installedFile)) {
    const bytes = Buffer.from(JSON.stringify({ $schema: "mc/framework-installed/v2", installId, installInProgress: true }, null, 2) + "\n", "utf8");
    try {
      fs.mkdirSync(path.dirname(installedFile), { recursive: true });
      fs.writeFileSync(installedFile, bytes);
    } catch {
      if (!opts.noTransaction) {
        transactionModule.clearActiveLock(targetRoot);
        fs.rmSync(txDir, { recursive: true, force: true });
      }
      return { ok: false, mode: "apply", error: RECORD_NOT_WRITABLE, report, preflight: preflightReport };
    }
    if (!opts.noTransaction) {
      transactionModule.recordDelta(txDir, {
        kind: "metadata-written",
        dest: ".claude/framework-installed.json",
        sha256: transactionModule.sha256Buffer(bytes),
      });
    }
  }

  const applyStartedAt = Date.now();
  let applyResult;
  let migrationsResult;
  try {
    if (settingsBefore.statError) {
      const se = settingsBefore.statError;
      throw new Error(`could not ${se.copying ? "copy" : "look at"} ${se.file} (${se.code || "error"}: ${se.message}); stopped before anything was rebuilt. Close whatever holds the file and run the update again`);
    }
    if (pending.paths.length > 0) {
      if (
        !opts.noTransaction &&
        !transactionModule.recordDelta(txDir, { kind: "untracked", paths: pending.paths, entries: pending.entries })
      ) {
        throw new Error("could not record rollback delta for the untracked files");
      }
      pending.paths = [];
    }
    applyResult = applyUpdateDecisions(
      sourceTreeRoot,
      targetRoot,
      decisions,
      capsule.manifest,
      txDir,
      {
        confirmDeletes: !!opts.confirmDeletes,
        saveConflicts: !!opts.saveConflicts,
        conflictsDir: opts.saveConflicts
          ? path.join(targetRoot, ".mc", `pre-${target}-conflicts`)
          : null,
        keepLocal: !!opts.keepLocal,
        fromVersion,
      },
    );
    if (!applyResult.ok) {
      const firstErr = (applyResult.errors && applyResult.errors[0]) || {
        dest: "<unknown>",
        error: "apply reported errors but no detail",
      };
      throw new Error(
        `apply phase failed at ${firstErr.dest}: ${firstErr.error}`,
      );
    }

    const priorApplied = (installed && Array.isArray(installed.migrationsApplied))
      ? new Set(installed.migrationsApplied)
      : new Set();
    migrationsResult = withBeforePreflight(
      await runMigrations(fromVersion, target, targetRoot, priorApplied),
      beforePreflight,
    );
    if (migrationsResult.status === "failed") {
      throw new Error(
        `migration phase failed: ${migrationsResult.failed} migration(s) failed during ${fromVersion}->${target}`,
      );
    }
  } catch (err) {
    const sayRolledBack = (rollback) => {
      const { untracked, ignoreLines, notice } = beforePreflight;
      if (opts.noTransaction || pending.paths.length > 0 || untracked.length === 0) return {};
      const line = describeRolledBack(targetRoot, untracked, rollback);
      process.stderr.write(`[update] ${line}\n`);
      return { gitIndex: { untracked, ignoreLines, notice: [...notice, line] } };
    };
    const rollback = { failed: false, why: null, notRestored: [], restored: [], removed: [], leftInPlace: [] };
    if (!opts.noTransaction) {
      try {
        const r = transactionModule.rollbackTransaction(txDir, {
          trigger: applyResult && !applyResult.ok ? "apply" : "migration",
          failedAt:
            (applyResult &&
              applyResult.errors &&
              applyResult.errors[0] &&
              applyResult.errors[0].dest) ||
            null,
          errorMessage: err.message,
          expectedTarget: targetRoot,
        });
        Object.assign(rollback, {
          restored: r.restored || [],
          removed: r.removed || [],
          leftInPlace: r.leftInPlace || [],
          notRestored: r.notRestored || [],
        });
        if (r.partial || r.error || rollback.leftInPlace.length) {
          rollback.failed = true;
          rollback.why = r.error || (r.partial ? "partial rollback" : "files changed after the update were left in place");
        }
      } catch (rbErr) {
        Object.assign(rollback, { failed: true, why: rbErr.message });
      }
      if (rollback.failed) {
        const notBack = [...new Set([...rollback.notRestored, ...rollback.leftInPlace])];
        const left = notBack.length ? ` | not restored: ${notBack.join(", ")}` : "";
        return {
          ok: false,
          mode: "apply",
          error: `APPLY FAILED + ROLLBACK FAILED: ${err.message} | rollback: ${rollback.why}${left}`,
          rollbackReport: rollbackNames(rollback),
          ...sayRolledBack(rollback),
          report,
          preflight: preflightReport,
          transaction: txId,
          transactionDir: path.relative(targetRoot, txDir).replace(/\\/g, "/"),
        };
      }
    }
    return {
      ok: false,
      mode: "apply",
      error: opts.noTransaction
        ? `APPLY FAILED (--no-transaction: nothing was rolled back): ${err.message}`
        : `APPLY ROLLED BACK: ${err.message}`,
      rollbackReport: rollbackNames(rollback),
      ...sayRolledBack(rollback),
      report,
      preflight: preflightReport,
      apply: applyResult,
      migrations: migrationsResult,
      transaction: txId,
      transactionDir: path.relative(targetRoot, txDir).replace(/\\/g, "/"),
    };
  }
  const applyDurationMs = Date.now() - applyStartedAt;

  const warnings = [];
  const noteWarning = (msg) => warnings.push(String(msg).replace(/\s+/g, " ").trim());
  const warn = (msg) => {
    noteWarning(msg);
    console.warn(msg);
  };
  for (const p of applyResult.perFile) {
    if (["refused_link", "kept_not_written", "changed_during_update"].includes(p.status)) {
      noteWarning(`${p.dest}: ${p.reason}`);
    }
  }

  for (const capsuleMetaFile of ["checksums.json", "framework-manifest.json"]) {
    const srcMeta = path.join(sourceTreeRoot, "framework", "releases", target, capsuleMetaFile);
    const dstMeta = path.join(targetRoot, "framework", "releases", target, capsuleMetaFile);
    if (!fs.existsSync(srcMeta)) {
      throw new Error(
        `mc:update: capsule metadata missing at ${srcMeta} — broken release layout (upgrade-gate step 3c fail-closed)`,
      );
    }
    const metaOutside = transactionModule.outsideRoot(targetRoot, dstMeta);
    if (metaOutside) {
      process.stderr.write(`mc:update: ${metaOutside} — not written through the link\n`);
      noteWarning(`${metaOutside} — not written through the link`);
      continue;
    }
    fs.mkdirSync(path.dirname(dstMeta), { recursive: true });
    fs.copyFileSync(srcMeta, dstMeta);
  }

  const refusedAtApply = new Set(
    applyResult.perFile.filter((p) => p.status === "refused_link").map((p) => p.dest),
  );
  const generatedOutside = (d) =>
    transactionModule.outsideRoot(targetRoot, path.join(targetRoot, d.dest));
  const skippedGenerated = new Set();
  const skipGenerated = (d, why) => {
    skippedGenerated.add(d.dest);
    process.stderr.write(`mc:update: generated file skipped: ${why} — no digest read or recorded through the link\n`);
    noteWarning(`generated file skipped: ${why} — no digest read or recorded through the link`);
  };
  const generated = [];
  for (const d of decisions) {
    if (d.category !== "GENERATED_REBUILD") continue;
    const outside = generatedOutside(d);
    if (outside || refusedAtApply.has(d.dest)) skipGenerated(d, outside || `${d.dest} was refused as a link`);
    else generated.push(d);
  }
  const digestOf = (d) => transactionModule.sha256File(path.join(targetRoot, d.dest));
  const beforeGenerators = new Map(generated.map((d) => [d.dest, digestOf(d)]));
  const generatorsResult = runGenerators(
    targetRoot,
    decisions.filter((d) => !skippedGenerated.has(d.dest)),
  );
  if (!opts.noTransaction) {
    for (const d of generated) {
      const outside = generatedOutside(d);
      if (outside) {
        skipGenerated(d, outside);
        continue;
      }
      const after = digestOf(d);
      if (after !== beforeGenerators.get(d.dest)) {
        transactionModule.recordDelta(txDir, { kind: "entry-written", dest: d.dest, sha256: after });
      }
    }
  }
  const settingsLeft = [];
  let settingsOwn = { carried: [], overrides: [], back: [], notApplied: [], asked: [], notes: [], lines: [], compiled: false };
  const noteSettingsLeft = (entry) => {
    if (settingsLeft.some((s) => s.file === entry.file)) return;
    settingsLeft.push(entry);
    const line = `${entry.file} ${entry.reason}; ${entry.kind === "copy" ? "" : "it was left as it is, so "}the framework's settings in it were not updated`;
    noteWarning(line);
    console.warn(`mc:update: ${line}`);
  };
  if (generatorsResult.ran) {
    for (const g of generatorsResult.log) {
      if (g.status === "skipped" && g.reason !== "not present in target") {
        noteWarning(`generator ${g.generator} was not run — generated artifacts may be stale: ${g.reason}`);
      }
      if (g.settingsLeft) {
        noteSettingsLeft(g.settingsLeft);
      } else if (g.status === "failed") {
        warn(
          `mc:update: generator ${g.generator} exited ${g.exitCode} — generated artifacts may be stale. stderr: ${g.stderr}`,
        );
      }
    }
  }

  const newDirsResult = createNewlyIntroducedDirs(targetRoot, target);
  if (newDirsResult.created.length > 0) {
    process.stderr.write(
      `mc:update: created ${newDirsResult.created.length} newly-introduced dir(s): ${newDirsResult.created.join(", ")}\n`,
    );
  }

  const scaffoldLog = (...a) => {
    process.stderr.write(`mc:update: scaffold — ${a.filter(Boolean).join(" ")}\n`);
    if (a[0] === "warn" || a[0] === "fail") noteWarning(a.slice(1).filter(Boolean).join(" "));
  };
  try {
    const scaffoldCore = require("./scaffold-core");
    if (scaffoldCore && typeof scaffoldCore.scaffoldProduct === "function") {
      scaffoldCore.scaffoldProduct({
        target: targetRoot,
        mcRoot: sourceTreeRoot,
        log: scaffoldLog,
      });
    }
  } catch (err) {
    warn(
      `mc:update: scaffold-core skipped (${err.message}) — structure skeleton/ROADMAP/PROJECT may be incomplete.`,
    );
  }

  let providerDefaults = [];
  try {
    const sc = require("./scaffold-core");
    if (sc && typeof sc.writeProductManifest === "function") {
      const update = { priorId: (priorInstallRecord && priorInstallRecord.installId) || null, installId };
      sc.writeProductManifest({ target: targetRoot, mcVersion: target, log: scaffoldLog, update });
      try {
        providerDefaults = require("./provider-defaults").applyProviderDefaults(targetRoot, true).report;
      } catch (err) {
        providerDefaults = [`not moved: ${require("./provider-defaults").safeValue(err.message)}`];
      }
      if (!opts.noTransaction) {
        const manifestFile = path.join(targetRoot, ".claude", "manifest.json");
        const manifestOutside = transactionModule.outsideRoot(targetRoot, manifestFile);
        if (manifestOutside) {
          process.stderr.write(`mc:update: ${manifestOutside} — no digest read or recorded through the link\n`);
          noteWarning(`${manifestOutside} — no digest read or recorded through the link`);
        } else {
          transactionModule.recordDelta(txDir, {
            kind: "metadata-written",
            dest: ".claude/manifest.json",
            sha256: transactionModule.sha256File(manifestFile),
          });
        }
      }
    }
  } catch (err) {
    warn(`mc:update: manifest mc.version restamp skipped (${err.message}).`);
  }

  let mirrorWriteFailures = [];
  let adopted = [];
  try {
    const scaffoldCore = require("./scaffold-core");
    if (scaffoldCore && typeof scaffoldCore.populateMcMirror === "function") {
      const mirror = scaffoldCore.populateMcMirror({
        target: targetRoot,
        mcRoot: sourceTreeRoot,
        shipManifest: capsule.manifest,
        log: scaffoldLog,
        priorInstallRecord,
        evidenceRecord: installed,
      });
      mirrorWriteFailures = (mirror && mirror.mirrorWriteFailures) || [];
      adopted = (mirror && mirror.adopted) || [];
    }
  } catch (err) {
    warn(
      `mc:update: _mc/ mirror skipped (${err.message}) — regenerate.js may stay inert downstream.`,
    );
  }

  try {
    const sc = require("./scaffold-core");
    if (sc && typeof sc.regenerateMcManifest === "function") {
      sc.regenerateMcManifest({
        target: targetRoot,
        mcRoot: targetRoot,
        release: target,
        log: scaffoldLog,
      });
    }
  } catch (err) {
    warn(`mc:update: _mc/MANIFEST regeneration skipped (${err.message}).`);
  }

  let entryDocs = null;
  if (!opts.refreshEntryFiles) {
    const stepDone = fileStepWritten({ perFile: (applyResult && applyResult.perFile) || [] });
    entryDocs = { skipped: "off-by-default", fileStepWrote: stepDone.written, fileStepMerged: stepDone.merged };
  } else try {
    entryDocs = require("./update-entry-docs").applyEntryDocs({
      target: targetRoot,
      mcRoot: sourceTreeRoot,
      log: scaffoldLog,
      record: priorInstallRecord,
    });
  } catch (err) {
    warn(`mc:update: entry files skipped (${err.message}) — the framework text in them may be old.`);
  }

  let copiedHooks = { found: [], backup: null };
  try {
    copiedHooks = takeOutCopiedHooks(targetRoot, sourceTreeRoot, settingsBefore);
  } catch (err) {
    noteWarning(err.message);
  }

  try {
    const settingsDefaultsFile = mcProjectPath(targetRoot, "_mc/settings/defaults.json");
    if (fs.existsSync(settingsDefaultsFile)) {
      const compileScript = path.join(__dirname, "settings", "compile.js");
      if (fs.existsSync(compileScript)) {
        const settingsLocalFile = path.join(targetRoot, ".claude/settings.local.json");
        const settingsOutFile = path.join(targetRoot, ".claude/settings.json");
        const compileArgs = [
          compileScript,
          "--defaults", settingsDefaultsFile,
          "--out", settingsOutFile,
          "--json",
          "--update-local-hooks",
        ];
        compileArgs.push("--local", settingsLocalFile);
        if (settingsBefore.ownFrom) compileArgs.push("--own-from", settingsBefore.ownFrom);
        if (settingsBefore.priorDefaults) compileArgs.push("--prior-defaults", settingsBefore.priorDefaults);
        const { spawnSync } = require("child_process");
        const cr = spawnSync(process.execPath, compileArgs, {
          cwd: targetRoot,
          env: { ...process.env, CLAUDE_PROJECT_DIR: targetRoot },
          encoding: "utf8",
        });
        let compiled = null;
        try {
          compiled = JSON.parse(cr.stdout);
        } catch {
        }
        if (cr.status === 0 && compiled && compiled.report) {
          settingsOwn = { ...compiled.report, compiled: true };
          try {
            settingsOwn.lines = settingsCompile().endingWith(
              withHookNotes(settingsOwn.lines || [], targetRoot, settingsBefore.ownFrom),
              settingsOwn.olderBroadRules,
            );
          } catch {
          }
        } else if (cr.status === EXIT_LEFT_AS_IS) {
          noteSettingsLeft(settingsLeftEntry(compiled && compiled.error ? compiled : cr.stderr));
        } else if (cr.status !== 0) {
          warn(
            `mc:update: compile.js exited ${cr.status} — settings.json may be stale. stderr: ${(cr.stderr || (compiled && compiled.error) || "").slice(0, 200)}`,
          );
        }
      }
    }
  } catch (err) {
    warn(`mc:update: compile.js spawn failed (${err.message}) — settings.json may be stale.`);
  }
  if (!settingsOwn.compiled) {
    try {
      const lost = ownEntriesLost(targetRoot, settingsBefore);
      if (lost.length > 0) {
        const shown = lost.slice(0, 20).join("; ") + (lost.length > 20 ? `; and ${lost.length - 20} more` : "");
        const kept = path.relative(targetRoot, settingsBefore.ownFrom).replace(/\\/g, "/");
        noteWarning(
          `settings of yours that are no longer in .claude/settings.json (the settings compile did not finish): ${shown}. The settings.json from before the update is kept at ${kept}`,
        );
      }
    } catch (err) {
      noteWarning(`could not tell whether settings of yours were dropped from .claude/settings.json: ${err.message}`);
    }
  }
  const takenOut = [...earlyHookLines(targetRoot, earlyHooks), ...copiedHookLines(targetRoot, copiedHooks)];
  if (takenOut.length > 0) {
    const lines = [...(settingsOwn.lines || []), ...takenOut];
    settingsOwn.lines = settingsOwn.olderBroadRules ? settingsCompile().endingWith(lines, settingsOwn.olderBroadRules) : lines;
  }
  if (settingsBefore.error) {
    noteWarning(`could not keep a copy of .claude/settings.json before the update (${settingsBefore.error}), so settings of yours in it may not have been carried`);
  }

  const newInstalled = buildInstalledSnapshot(
    target,
    capsule,
    applyResult,
    installed,
    targetRoot,
    migrationsResult,
    decisions,
    installId,
  );
  const installedBytes = Buffer.from(JSON.stringify(newInstalled, null, 2) + "\n", "utf8");
  const installedOutside = transactionModule.outsideRoot(targetRoot, installedFile);
  if (installedOutside) {
    process.stderr.write(`mc:update: ${installedOutside} — not written through the link; the installed version is not recorded\n`);
    noteWarning(`${installedOutside} — not written through the link; the installed version is not recorded`);
  } else {
    try {
      fs.writeFileSync(installedFile, installedBytes);
    } catch (e) {
      if (!opts.noTransaction) {
        transactionModule.commitTransaction(txDir, { apply: applyResult, migrations: migrationsResult, applyDurationMs });
      }
      return {
        ok: false,
        mode: "apply",
        error: `UPDATE NOT FINISHED: .claude/framework-installed.json could not be written (${e.code || e.message}), so it is left marked in progress.`,
        report,
        preflight: preflightReport,
        transaction: txId,
        transactionDir: path.relative(targetRoot, txDir).replace(/\\/g, "/"),
      };
    }
    if (!opts.noTransaction) {
      transactionModule.recordDelta(txDir, {
        kind: "metadata-written",
        dest: ".claude/framework-installed.json",
        sha256: transactionModule.sha256Buffer(installedBytes),
      });
    }
  }
  const postUpdateResults = runPostUpdateChecks(
    capsule.release.postUpdateChecks || [],
    targetRoot,
  );

  for (const line of renderKeptEdits(applyResult)) {
    process.stderr.write("mc:update: " + line + "\n");
  }
  for (const line of [...notUtf8Lines(applyResult.perFile), ...keptNotInReleaseLines(applyResult.perFile)]) {
    process.stderr.write("mc:update: " + line + "\n");
  }

  if (!opts.noTransaction) {
    transactionModule.commitTransaction(txDir, {
      apply: applyResult,
      migrations: migrationsResult,
      postUpdateChecks: postUpdateResults,
      applyDurationMs,
    });
  } else {
    fs.writeFileSync(
      path.join(txDir, "result.json"),
      JSON.stringify(
        {
          completedAt: new Date().toISOString(),
          outcome: "committed-no-transaction",
          apply: applyResult,
          migrations: migrationsResult,
          postUpdateChecks: postUpdateResults,
          rollback: null,
        },
        null,
        2,
      ) + "\n",
    );
  }

  fs.writeFileSync(
    path.join(txDir, "ROLLBACK.md"),
    [
      "# Rollback instructions",
      "",
      `Transaction ${txId}.`,
      "",
      "Backups of files this update overwrote or deleted live in:",
      "",
      `    ${path.relative(targetRoot, txDir).replace(/\\/g, "/")}/backup/`,
      "",
      "Preferred automated path:",
      "",
      `    node scripts/mc/update.js --rollback ${txId}`,
      "",
      "Manual restore of a single file:",
      "",
      "    cp <transaction>/backup/<rel-path> <rel-path>",
      "",
      "Manual restore of everything:",
      "",
      "    cp -r <transaction>/backup/* .",
      "",
      "The automated path also restores .claude/framework-installed.json (the installed",
      "version claim) and .claude/manifest.json. A file edited after the update wrote it",
      "is left in place and named in the output (one you deleted stays deleted). One",
      "limit: an edit made to a generated file while the update's generators were",
      "running is taken as the update's write, so the rollback replaces that edit with",
      "the pre-update copy (or removes the file, if the update created it). Where",
      "the transaction has no record of what the update wrote (an older updater made",
      "it), a current file that differs from its pre-update copy is saved to",
      "<transaction>/rollback-undo/ before it is restored or removed. Nothing is",
      "restored or removed through a link that leads out of the project; each such",
      "file is named.",
      "",
      "A manual restore makes none of these checks. The pre-update copies of the",
      "installed version claim and .claude/manifest.json are in",
      "<transaction>/backup-meta/. Then check `git status`.",
      "",
    ].join("\n"),
  );

  let postflightReport = null;
  if (!opts.skipPostflight) {
    try {
      postflightReport = postflightModule.runPostflight({
        targetRoot,
        txId,
        txDir,
        capsule: { release: capsule.release },
        strict: !!opts.strictPostflight,
      });
    } catch (pfErr) {
      postflightReport = {
        ok: false,
        checkCount: 0,
        redCount: 0,
        yellowCount: 0,
        greenCount: 0,
        degradedCount: 1,
        checks: [],
        evidencePath: null,
        operatorAction: "review-then-decide",
        error: pfErr.message,
      };
    }
  }

  const strictBlock =
    !!opts.strictPostflight &&
    postflightReport &&
    postflightReport.redCount > 0;

  const postCheckFailed = postUpdateResults.some((c) => c.status === "failed");

  const checksOk =
    applyResult.ok &&
    migrationsResult.status !== "failed" &&
    !postCheckFailed &&
    !strictBlock;
  const allOk = checksOk && mirrorWriteFailures.length === 0 && settingsLeft.length === 0;

  const outcome = allOk
    ? "committed"
    : checksOk
      ? mirrorWriteFailures.length > 0
        ? "committed-with-mirror-write-failures"
        : "committed-with-settings-left"
      : "committed-with-postcheck-warnings";

  let loadedLeftovers = [];
  try {
    loadedLeftovers = require("./manifest/own-files").loadedLeftovers(targetRoot, target);
  } catch {
    loadedLeftovers = [];
  }

  return {
    ok: allOk,
    committed: true,
    outcome,
    committedWithWarnings: !allOk,
    checksFailed: !checksOk,
    warnings: [...new Set(warnings)],
    mirrorWriteFailures,
    settingsLeft,
    settingsOwn,
    adopted,
    loadedLeftovers,
    entryDocs,
    mode: "apply",
    report,
    preflight: preflightReport,
    apply: applyResult,
    generators: generatorsResult,
    newDirs: newDirsResult,
    migrations: migrationsResult,
    providerDefaults,
    gitIndex: {
      untracked: beforePreflight.untracked,
      ignoreLines: beforePreflight.ignoreLines,
      notice: beforePreflight.notice,
    },
    postUpdateChecks: postUpdateResults,
    postflight: postflightReport,
    installRecordWritten: !installedOutside,
    transaction: txId,
    transactionDir: path.relative(targetRoot, txDir).replace(/\\/g, "/"),
  };
}

function mcProjectPath(root, rel) {
  try {
    return require("../hooks/lib/mc-dirs").resolveProjectPath(root, rel);
  } catch {
    return path.join(root, rel);
  }
}

function runRollbackCli(txId, opts) {
  const targetRoot = opts.target ? path.resolve(opts.target) : REPO_ROOT;
  const txDir = mcProjectPath(targetRoot, `.mc/transactions/${txId}`);
  if (!fs.existsSync(txDir)) {
    const msg = `rollback: transaction directory not found at ${txDir}\n  txId: ${txId}\n  target: ${targetRoot}\n  hint: list available transactions with: ls ${path.join(targetRoot, ".mc", "transactions")}`;
    if (opts.json) {
      console.log(
        JSON.stringify(
          { ok: false, mode: "rollback", error: msg, txId, txDir },
          null,
          2,
        ),
      );
    } else {
      console.error(msg);
    }
    process.exit(4);
  }
  const headerFile = path.join(txDir, "header.json");
  if (!fs.existsSync(headerFile)) {
    const msg = `rollback: header.json missing in ${txDir} — transaction directory is corrupt or unrelated to /mc:update`;
    if (opts.json) {
      console.log(
        JSON.stringify(
          { ok: false, mode: "rollback", error: msg, txId, txDir },
          null,
          2,
        ),
      );
    } else {
      console.error(msg);
    }
    process.exit(4);
  }
  let header;
  try {
    header = JSON.parse(stripBom(fs.readFileSync(headerFile, "utf8")));
  } catch (e) {
    const msg = `rollback: failed to parse header.json: ${e.message}`;
    if (opts.json) {
      console.log(
        JSON.stringify(
          { ok: false, mode: "rollback", error: msg, txId, txDir },
          null,
          2,
        ),
      );
    } else {
      console.error(msg);
    }
    process.exit(4);
  }
  if (header.noTransaction) {
    const msg = `rollback: transaction ${txId} was created with --no-transaction (no snapshot envelope to roll back). Restore manually from ${path.relative(targetRoot, txDir).replace(/\\/g, "/")}/backup/`;
    if (opts.json) {
      console.log(
        JSON.stringify(
          { ok: false, mode: "rollback", error: msg, txId, txDir, header },
          null,
          2,
        ),
      );
    } else {
      console.error(msg);
    }
    process.exit(4);
  }
  let result;
  try {
    result = transactionModule.rollbackTransaction(txDir, {
      trigger: "operator",
      expectedTarget: targetRoot,
      reason: "manual-cli-rollback",
      operator:
        process.env.USER ||
        process.env.USERNAME ||
        process.env.LOGNAME ||
        "unknown",
      errorMessage: `Manual CLI rollback by operator (${process.env.USER || process.env.USERNAME || "unknown"})`,
    });
  } catch (e) {
    const msg = `rollback: rollbackTransaction threw: ${e.message}`;
    if (opts.json) {
      console.log(
        JSON.stringify(
          { ok: false, mode: "rollback", error: msg, txId, txDir, header },
          null,
          2,
        ),
      );
    } else {
      console.error(msg);
    }
    process.exit(5);
  }
  if (result.refused) {
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, mode: "rollback", txId, txDir, error: result.error }, null, 2));
    } else {
      console.error(`rollback: ${result.error}`);
    }
    process.exit(1);
  }
  const left = (result.leftInPlace || []).slice();
  const notRestored = (result.notRestored || []).slice();
  const fullSuccess = !result.partial && !result.error && left.length === 0 && notRestored.length === 0;
  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          ok: fullSuccess,
          mode: "rollback",
          txId,
          txDir,
          fromVersion: header.fromVersion,
          toVersion: header.toVersion,
          restoredCount: result.restoredCount,
          unlinkedCount: result.unlinkedCount,
          partial: result.partial,
          restored: result.restored || [],
          removed: result.removed || [],
          leftInPlace: left,
          notRestored,
          error: result.error || null,
        },
        null,
        2,
      ),
    );
  } else {
    const status = fullSuccess ? "OK" : result.partial || left.length || notRestored.length ? "PARTIAL" : "ERROR";
    console.log(
      `[${status}] rollback ${txId}: restored=${result.restoredCount} unlinked=${result.unlinkedCount} partial=${result.partial}`,
    );
    console.log(`  txDir:        ${txDir}`);
    console.log(
      `  fromVersion:  ${header.fromVersion} (would have been ${header.toVersion})`,
    );
    for (const f of result.restored || []) console.log(`  restored:     ${f}`);
    for (const f of result.removed || []) console.log(`  removed:      ${f}`);
    for (const f of left) console.log(`  left in place: ${f} (changed after the update)`);
    for (const f of notRestored) if (!left.includes(f)) console.log(`  not restored: ${f} (see diagnostics.log for the reason)`);
    if (result.error) console.log(`  error:        ${result.error}`);
    if (!fullSuccess) {
      console.log(
        `  inspect:      ${path.join(txDir, "diagnostics.log")} and ${path.join(txDir, "result.json")}`,
      );
    }
  }
  process.exit(fullSuccess ? 0 : 1);
}

function runStatusCli(opts) {
  const targetRoot = opts.target ? path.resolve(opts.target) : REPO_ROOT;
  const validateScript = path.join(
    targetRoot,
    "scripts",
    "mc",
    "manifest",
    "validate.js",
  );
  if (!fs.existsSync(validateScript)) {
    const fallback = path.join(
      __dirname,
      "manifest",
      "validate.js",
    );
    if (!fs.existsSync(fallback)) {
      const msg = `--status: validate.js not found at ${validateScript} or ${fallback}`;
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, mode: "status", error: msg }, null, 2));
      } else {
        console.error(msg);
      }
      process.exit(2);
    }
  }
  const script = fs.existsSync(validateScript) ? validateScript : path.join(__dirname, "manifest", "validate.js");
  const validateArgs = ["--root", targetRoot, "--json"];
  if (opts.strict) validateArgs.push("--strict");
  const res = require("child_process").spawnSync(
    process.execPath,
    [script, ...validateArgs],
    { encoding: "utf8" },
  );
  if (res.error) {
    const msg = `--status: failed to spawn validate.js: ${res.error.message}`;
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, mode: "status", error: msg }, null, 2));
    } else {
      console.error(msg);
    }
    process.exit(2);
  }
  let parsed;
  try {
    parsed = JSON.parse(res.stdout);
  } catch (e) {
    const msg = `--status: validate.js did not emit parseable JSON: ${e.message}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`;
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, mode: "status", error: msg }, null, 2));
    } else {
      console.error(msg);
    }
    process.exit(2);
  }
  const findingsForExit = parsed.findings || {};
  const totalFindingsForExit = Object.values(findingsForExit).reduce(
    (n, arr) => n + (Array.isArray(arr) ? arr.length : 0),
    0,
  );
  if (opts.json) {
    console.log(JSON.stringify({ mode: "status", ...parsed }, null, 2));
    process.exit(totalFindingsForExit === 0 ? 0 : 1);
  }
  console.log(`/mc:update --status — manifest validator`);
  console.log(`  manifest: ${parsed.manifestPath || "(not found)"}`);
  console.log(`  root:     ${parsed.root || targetRoot}`);
  if (typeof parsed.pathCount === "number") {
    console.log(`  paths:    ${parsed.pathCount} total`);
  }
  if (parsed.ownerCounts) {
    const oc = parsed.ownerCounts;
    console.log(
      `  owners:   framework=${oc.framework || 0} generated=${oc.generated || 0} project=${oc.project || 0} runtime=${oc.runtime || 0}` +
        (oc.other ? ` other=${oc.other}` : ""),
    );
  }
  console.log("");
  const findings = parsed.findings || {};
  const classes = ["missing", "drift", "schema_violation", "user_modified", "unmanifested"];
  let totalFindings = 0;
  for (const cls of classes) {
    const items = findings[cls] || [];
    if (items.length === 0) continue;
    totalFindings += items.length;
    console.log(`${cls.toUpperCase().padEnd(18)} (${items.length})`);
    for (const item of items.slice(0, 40)) {
      if (typeof item === "string") {
        console.log(`  ${item}`);
      } else if (item && typeof item === "object") {
        const p = item.path || item.file || JSON.stringify(item);
        const d = item.detail || item.reason || "";
        console.log(`  ${p}${d ? ` — ${d}` : ""}`);
      }
    }
    if (items.length > 40) {
      console.log(`  …and ${items.length - 40} more`);
    }
    console.log("");
  }
  if (totalFindings === 0) {
    console.log(`CLEAN — manifest matches on-disk state.`);
    process.exit(0);
  }
  console.log(`${totalFindings} finding(s). Re-run with --json for the full payload.`);
  process.exit(1);
}

function compareSemver(a, b) {
  const parse = (v) =>
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      String(v || "").trim(),
    );
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return Math.sign(d);
  }
  if (!x[4] || !y[4]) return x[4] ? -1 : y[4] ? 1 : 0;
  return Math.sign(x[4].localeCompare(y[4], "en", { numeric: true }));
}

function comparableRoot(dir) {
  let real = path.resolve(dir);
  try {
    real = fs.realpathSync.native(real);
  } catch {
  }
  return process.platform === "win32" ? real.toLowerCase() : real;
}

function handoffToNewerEngine(args) {
  if (mcEnv.readEnv("UPDATE_HANDOFF")) return null;
  if (args.includes("--no-handoff")) return null;
  const localOnly = (a) =>
    a === "--status" || a === "--rollback" || a.startsWith("--rollback=");
  if (args.some(localOnly)) return null;
  const i = args.indexOf("--source");
  const source = i === -1 ? null : args[i + 1];
  if (!source || source.startsWith("--")) return null;
  if (isNetworkPath(source)) return null;
  const sourceDir = path.resolve(source);
  if (comparableRoot(sourceDir) === comparableRoot(REPO_ROOT)) return null;
  const engine = path.join(sourceDir, "scripts", "mc", "update.js");
  if (!fs.existsSync(engine)) return null;
  const versionOf = (root) => {
    const v = readJSON(path.join(root, "version.json"), null);
    return v && v.version;
  };
  const theirs = versionOf(sourceDir);
  const ours = versionOf(REPO_ROOT);
  if (compareSemver(theirs, ours) !== 1) return null;
  process.stderr.write(
    `[update] using the newer update engine from ${sourceDir} (v${theirs}; this copy is v${ours})\n`,
  );
  const childArgs = [engine, ...args];
  if (!args.includes("--target")) childArgs.push("--target", REPO_ROOT);
  const child = spawnSync(process.execPath, childArgs, {
    stdio: "inherit",
    env: { ...process.env, ...mcEnv.envPair("UPDATE_HANDOFF", "1") },
  });
  if (child.error) {
    process.stderr.write(
      `[update] could not start the newer engine: ${child.error.message}\n`,
    );
  }
  return child.status ?? 1;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const get = (flag) => {
    const i = args.indexOf(flag);
    if (i === -1) return null;
    return args[i + 1];
  };
  const getEqOrPositional = (flag) => {
    for (let i = 0; i < args.length; i++) {
      if (args[i].startsWith(`${flag}=`)) return args[i].slice(flag.length + 1);
      if (args[i] === flag) return args[i + 1] || null;
    }
    return null;
  };
  if (args.includes("--status")) {
    runStatusCli({
      target: get("--target"),
      json: args.includes("--json"),
      strict: args.includes("--strict"),
    });
    return;
  }
  const rollbackArg = getEqOrPositional("--rollback");
  if (rollbackArg !== null) {
    if (!rollbackArg || rollbackArg.startsWith("--")) {
      console.error(
        "Usage: node scripts/mc/update.js --rollback <txId> [--target <install-path>] [--json]\n  txId is the directory name under <target>/.mc/transactions/.",
      );
      process.exit(2);
    }
    runRollbackCli(rollbackArg, {
      target: get("--target"),
      json: args.includes("--json"),
    });
    return;
  }
  const handoffStatus = handoffToNewerEngine(args);
  if (handoffStatus !== null) process.exit(handoffStatus);
  const operatorOverrides = new Set();
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--operator-override" && i + 1 < args.length) {
      operatorOverrides.add(args[i + 1]);
    }
  }
  for (const g of operatorOverrides) {
    if (!preflightModule.KNOWN_GATE_NAMES.has(g)) {
      console.error(
        `unknown gate "${g}" for --operator-override. Valid: ${[...preflightModule.KNOWN_GATE_NAMES].sort().join(", ")}`,
      );
      process.exit(2);
    }
  }
  let overrideReason = null;
  if (operatorOverrides.size > 0) {
    overrideReason = preflightModule.validateOverrideReason(
      get("--override-reason"),
    );
    if (!overrideReason) {
      console.error(
        '--operator-override requires --override-reason "<text>" (8-500 chars after trim). No override applied.',
      );
      process.exit(2);
    }
  }
  const opts = {
    to: get("--to"),
    apply: args.includes("--apply"),
    dryRun: args.includes("--dry-run"),
    json: args.includes("--json"),
    confirmDeletes: args.includes("--confirm-deletes"),
    source: get("--source"),
    target: get("--target"),
    sourceRoot: get("--source-root"),
    forceFresh: args.includes("--force-fresh"),
    allowStale: args.includes("--allow-stale"),
    allowVersionDrift: args.includes("--allow-version-drift"),
    skipPreflight: args.includes("--skip-preflight"),
    noTransaction: args.includes("--no-transaction"),
    skipPostflight: args.includes("--skip-postflight"),
    refreshEntryFiles: args.includes("--refresh-entry-files"),
    strictPostflight: args.includes("--strict-postflight"),
    reconcileBaseline:
      args.includes("--reconcile-baseline") ||
      args.includes("--accept-local-drift"),
    diagnostic: args.includes("--diagnostic"),
    allRed: args.includes("--all-red"),
    fullPlan: args.includes("--full-plan"),
    saveConflicts: args.includes("--save-conflicts"),
    keepLocal: args.includes("--keep-local"),
    operatorOverrides,
    overrideReason,
    operator: get("--operator") || null,
  };
  if (!opts.to) {
    console.error(
      "Usage: node scripts/mc/update.js --to <version> [--source <mc-repo>] [--target <install-path>] [--dry-run | --apply] [--confirm-deletes] [--force-fresh] [--allow-stale] [--allow-version-drift] [--reconcile-baseline|--accept-local-drift] [--diagnostic|--all-red] [--no-transaction] [--skip-postflight] [--strict-postflight] [--no-handoff] [--no-discover]\n       --source: the Master Console folder to install from; without it only this copy's own release is used.\n       --no-discover: accepted, changes nothing (no folder is ever looked for).\n       --reconcile-baseline | --accept-local-drift: no longer needed; kept for compatibility (local edits are kept by default; the flag only records them in framework-installed.json#userModified).\n         --no-handoff: run this copy of the engine even when --source ships a newer one.\n       node scripts/mc/update.js --rollback <txId> [--target <install-path>] [--json]\n       node scripts/mc/update.js --status [--target <install-path>] [--json] [--strict]",
    );
    process.exit(2);
  }
  run(opts)
    .then((r) => {
      if (opts.json) {
        console.log(JSON.stringify(r, null, 2));
        if (!r.ok) {
          process.exit(1);
        }
        return;
      }
      if (!r.ok && !r.committed) {
        console.error(r.error || "Update failed.");
        if (r.report) console.error(JSON.stringify(r.report, null, 2));
        process.exit(1);
      }
      const mirrorFailed = r.mirrorWriteFailures || [];
      if (r.committed && mirrorFailed.length > 0) {
        console.warn(
          `WARNING: update COMMITTED (${r.report.fromVersion} → ${r.report.toVersion}) but ${mirrorFailed.length} file(s) of the _mc/ mirror could not be written. The update is applied and stays applied — this is NOT a rollback.`,
        );
      }
      const settingsLeft = r.settingsLeft || [];
      if (r.committed && settingsLeft.length > 0) {
        console.warn(
          `WARNING: update COMMITTED (${r.report.fromVersion} → ${r.report.toVersion}) but ${settingsLeft.map((s) => `${s.file} ${s.kind === "copy" ? "" : "was left as it is: it "}${s.reason}`).join("; ")}. The rest of the update is applied.`,
        );
      }
      if (!r.ok && r.committed && r.checksFailed) {
        console.warn(
          `WARNING: update COMMITTED (${r.report.fromVersion} → ${r.report.toVersion}) but one or more post-update checks failed. ${r.installRecordWritten ? "The files were applied and the installed version was updated" : "The files were applied, but the installed version was NOT recorded"} — this is NOT a rollback. Review the failed checks below; re-run them after fixing, or roll back explicitly with: node scripts/mc/update.js --rollback ${r.transaction}`,
        );
      }
      console.log(
        `Update plan ${r.report.fromVersion} → ${r.report.toVersion} (${r.mode})`,
      );
      console.log(`  source:  ${r.report.sourceRoot}`);
      console.log(`  target:  ${r.report.targetRoot}`);
      console.log(`  Class A (auto):           ${r.report.classCounts.A}`);
      console.log(`  Class B (apply+review):   ${r.report.classCounts.B}`);
      console.log(`  Class C (escalate):       ${r.report.classCounts.C}`);
      console.log("  Counts by category:");
      for (const [k, v] of Object.entries(r.report.counts)) {
        console.log(`    ${k.padEnd(22)} ${v}`);
      }
      console.log(`  Migrations: ${r.report.migrationChain.length}`);
      console.log(`  Post-update checks: ${r.report.postUpdateChecks.length}`);
      for (const m of r.beforePreflight || []) {
        console.log(`  will run before the checks: ${m.id} — ${m.description}`);
      }
      if (r.entryDocs && r.entryDocs.skipped) {
        const dry = r.mode !== "apply";
        console.log(`  The separate refresh of the framework block in the entry files (CLAUDE.md and the like) ${dry ? "will not run" : "did not run"}: it is off in this release. Run the update with --refresh-entry-files to turn it on.`);
        const wrote = r.entryDocs.fileStepWrote || [];
        const merged = r.entryDocs.fileStepMerged || [];
        const plainWrote = wrote.filter((n) => !merged.includes(n));
        if (plainWrote.length) console.log(`  The update's file step ${dry ? "will write" : "wrote"} ${plainWrote.join(", ")}.`);
        if (merged.length) console.log(`  The update's file step ${dry ? "will merge" : "merged"} the new framework text into ${merged.join(", ")}.`);
      } else if (r.entryDocs) {
        const step =
          r.mode === "apply"
            ? fileStepWritten({ perFile: (r.apply && r.apply.perFile) || [] })
            : { written: r.entryDocsFileStep || [], merged: r.entryDocsFileStepMerged || [] };
        for (const line of describeEntryDocs(r.entryDocs, { future: r.mode !== "apply", fileStepWrote: step.written, fileStepMerged: step.merged })) console.log(`  ${line}`);
      }
      const isApply = r.mode === "apply" && r.apply;
      if (Array.isArray(r.providerDefaults) && r.providerDefaults.length) {
        console.log("Provider defaults:");
        for (const line of r.providerDefaults) console.log(`  ${line}`);
      }
      const ac = isApply ? r.apply.counts : null;
      if (isApply) {
        console.log("");
        console.log(
          `Apply: added=${ac.added} repaired=${ac.updated} unchanged=${ac.unchanged || 0} conflict=${ac.merge_conflicts_held} conflict-saved=${ac.conflicts_saved || 0} kept-local=${ac.local_kept || 0} took-target=${ac.local_took_target || 0} deleted=${ac.deleted} (skipped=${ac.deletes_skipped}) kept-modified=${ac.kept_modified || 0} kept-unverified=${ac.kept_unverified || 0} backups=${ac.backups} no-op=${ac.skipped_no_op} errors=${ac.errors}`,
        );
        const saved = r.apply.savedConflicts || [];
        if (saved.length) {
          console.log("");
          console.log(`Saved ${saved.length} conflicted local copy(ies) aside before applying the target version (review and re-apply your customizations):`);
          for (const s of saved) console.log(`  ${s.dest}  ->  ${s.savedTo}`);
        }
        const overrides = r.apply.localOverrides || [];
        if (overrides.length) {
          const kept = overrides.filter((o) => o.action === "kept-local");
          const took = overrides.filter((o) => o.action === "took-target");
          const newer = kept.filter((o) => o.newerAvailable).length;
          console.log("");
          const removed = overrides.filter((o) => o.action === "deleted-saved-local").length;
          console.log(`Kept local versions: ${overrides.length} total — ${kept.length} content file(s) kept as yours (${newer} with a newer framework version beside it as .mc-new), ${took.length} engine file(s) took the target version (your copy saved as .local-<v>)${removed ? `, ${removed} removed file(s) (your copy saved as .local-<v>)` : ""}. Listed by /mc:doctor.`);
          for (const o of overrides) {
            console.log(`  [${o.class}/${o.action}] ${o.path}  ->  ${o.sibling}`);
          }
        }
        const perFile = r.apply.perFile || [];
        const verboseFiles = process.argv.includes("--verbose-files");
        const interesting = perFile.filter((p) => p.status !== "unchanged");
        const shown = verboseFiles ? perFile : interesting.slice(0, 20);
        if (shown.length > 0) {
          console.log("");
          console.log("Per-file:");
          for (const p of shown) {
            const tag = p.status.toUpperCase().padEnd(16);
            const note = p.error || (p.notUtf8 || ["kept_modified", "kept_unverified", "refused_link"].includes(p.status) ? p.reason : "");
            console.log(`  ${tag} ${p.dest}${note ? "  [" + note + "]" : ""}`);
          }
          if (!verboseFiles && interesting.length > 20) {
            console.log(`  ... ${interesting.length - 20} more interesting entries (re-run with --verbose-files for full list, including ${ac.unchanged || 0} unchanged)`);
          } else if (!verboseFiles && (ac.unchanged || 0) > 0) {
            console.log(`  (${ac.unchanged} unchanged entries omitted; --verbose-files to include)`);
          }
        }
        if (r.migrations) {
          console.log(
            `Migrations: ran=${r.migrations.ran} failed=${r.migrations.failed} status=${r.migrations.status}`,
          );
        }
        if (r.postUpdateChecks && r.postUpdateChecks.length > 0) {
          const pass = r.postUpdateChecks.filter(
            (c) => c.status === "passed",
          ).length;
          const fail = r.postUpdateChecks.filter(
            (c) => c.status === "failed",
          ).length;
          const degr = r.postUpdateChecks.filter(
            (c) => c.status === "degraded",
          ).length;
          console.log(
            `Post-update checks: ${pass} passed, ${fail} failed, ${degr} degraded`,
          );
          for (const c of r.postUpdateChecks) {
            const tag = c.status.toUpperCase().padEnd(8);
            console.log(`  ${tag} ${c.check}`);
            if (c.reason) console.log(`           ${c.reason}`);
          }
        }
        if (r.transactionDir) {
          console.log(
            `Transaction: ${r.transactionDir} (rollback instructions inside)`,
          );
        }
        if (r.preflight) {
          console.log(
            `Preflight: ${r.preflight.greenCount}/${r.preflight.gateCount} GREEN, ${r.preflight.redCount} RED, ${r.preflight.yellowCount} YELLOW, ${r.preflight.degradedCount} DEGRADED`,
          );
        }
        if (r.postflight) {
          console.log(
            `Postflight: ${r.postflight.greenCount}/${r.postflight.checkCount} GREEN, ${r.postflight.redCount} RED, ${r.postflight.yellowCount} YELLOW, ${r.postflight.degradedCount} DEGRADED (operatorAction=${r.postflight.operatorAction})`,
          );
          if (r.postflight.evidencePath) {
            console.log(
              `  evidence: ${path.relative(r.report.targetRoot, r.postflight.evidencePath).replace(/\\/g, "/")}`,
            );
          }
        }
      }
      const risks = [];
      if (isApply) {
        if (r.report.classCounts.C > 0) risks.push(`${r.report.classCounts.C} Class C item(s)`);
        if (r.checksFailed) risks.push("One or more migration/post-check failed — see details.");
        if (ac.deletes_skipped > 0) {
          risks.push(
            r.installRecordWritten
              ? `${ac.deletes_skipped} file(s) this release removed were left in place. A re-run will not remove them; you can delete them by hand:`
              : `${ac.deletes_skipped} file(s) this release removed were left in place. The install record was not updated, so a re-run reads the old one: it leaves them again, and with --confirm-deletes it removes each one still unchanged. You can delete them by hand:`,
            ...r.apply.perFile.filter((p) => p.status === "delete_skipped").map((p) => p.dest),
          );
        }
        risks.push(...(r.loadedLeftovers || []));
        for (const f of mirrorFailed) risks.push(`_mc/ mirror: could not write ${f.mirror} (${f.reason})`);
        risks.push(...(r.warnings || []));
      }
      const closeAndRerun = mirrorFailed.length
        ? `Close the program that holds ${mirrorFailed.map((f) => f.mirror).join(", ")}, then run the update again; the file is replaced then. The update itself is applied and stays applied.`
        : null;
      const postCheckAdvice = `Re-run the failed post-update check(s) after fixing; the update is applied. Roll back only if needed: node scripts/mc/update.js --rollback ${r.transaction}`;
      const rebuiltNote =
        settingsLeft.length && fs.existsSync(path.join(r.report.targetRoot, "_mc/settings/defaults.json"))
          ? " settings.json is rebuilt from _mc/settings/defaults.json and .claude/settings.local.json, so settings of your own belong in .claude/settings.local.json."
          : "";
      const leftOfKind = (kind) => settingsLeft.filter((s) => s.kind === kind).map((s) => s.file).join(", ");
      const linked = leftOfKind("link");
      const unread = leftOfKind("unreadable");
      const other = leftOfKind("other");
      const copy = leftOfKind("copy");
      const advice = [
        unread && `Fix the error in that file, then run the update again: ${unread}.`,
        linked && `${linked} is not inside the project, so the update does not write it. To have it updated, make it a file inside the project (not a link), then run the update again.`,
        copy && `A copy of the file could not be saved, so the compile did not change its allow rules; make the backup folder writable, then run the update again: ${copy}.`,
        other && `Not updated, for the reason printed above: ${other}.`,
      ].filter(Boolean).join(" ");
      const fixAndRerun = settingsLeft.length ? `${advice}${rebuiltNote}` : null;
      printHumanReport("mc:update", {
        verdict:
          isApply && (mirrorFailed.length > 0 || settingsLeft.length > 0)
            ? "Update applied with failures"
            : r.report.classCounts.C > 0
              ? "Needs human decision"
              : isApply
                ? r.ok
                  ? "Update applied"
                  : "Update applied with failures"
                : "Dry-run plan ready",
        whatChanged: isApply
          ? [
              `${r.report.fromVersion} → ${r.report.toVersion}; ${ac.added + ac.updated + ac.deleted} files written/removed; ${r.migrations?.ran || 0} migration(s) ran`,
              ...(r.adopted || []).map((a) => `refreshed ${a.mirror} (it held exactly the copy installed from ${a.evidence})`),
              ...((r.settingsOwn && r.settingsOwn.lines) || []),
            ]
          : `${r.report.fromVersion} -> ${r.report.toVersion}; ${Object.keys(r.report.counts).length} categories classified`,
        why: "Classifies local framework assets against the target release capsule, runs migrations + post-update checks, writes transaction record.",
        risksRemaining: isApply
          ? risks.length
            ? risks
            : "None — verify with /mc:doctor."
          : r.report.classCounts.C > 0
            ? `${r.report.classCounts.C} Class C item(s)`
            : "Run --apply to execute the plan.",
        whatWasRejected:
          r.mode === "dry-run"
            ? "No files were changed."
            : isApply
              ? ac.errors > 0
                ? `${ac.errors} write(s) failed — see error list.`
                : ac.merge_conflicts_held > 0
                  ? `${ac.merge_conflicts_held} merge-conflict(s) preserved (Class C).`
                  : "Class C items (none surfaced)."
              : "Apply path refused.",
        whatWasTested: `${r.migrations?.ran || 0}/${r.report.migrationChain.length} migration(s) ran, ${r.postUpdateChecks?.length || 0} post-update check(s) executed`,
        needsHumanDecision: fixAndRerun
          ? [fixAndRerun, closeAndRerun, r.report.classCounts.C > 0 ? "Resolve Class C items too." : null].filter(Boolean).join(" ")
          : isApply && closeAndRerun && !r.checksFailed
            ? "Close the program holding the file(s) named above, then run the update again."
            : r.report.classCounts.C > 0
              ? "Resolve Class C items before apply."
              : isApply
                ? r.ok
                  ? "Run /mc:doctor to verify the install is healthy."
                  : "Inspect transaction record + ROLLBACK.md to recover."
                : "None for dry-run.",
        recommendedNextAction: isApply
          ? r.ok
            ? "node scripts/mc/release-gates.js (or /mc:doctor)"
            : r.committed
              ? [fixAndRerun, closeAndRerun, r.checksFailed ? postCheckAdvice : null].filter(Boolean)
              : `Inspect ${r.transactionDir}/ and consider rollback.`
          : "Review the plan; pass --apply to execute, or /mc:doctor to verify pre-flight.",
      });
      for (const line of (r.gitIndex && r.gitIndex.notice) || []) console.log(line);
      if (!r.ok) process.exit(1);
    })
    .catch((e) => {
      console.error(`update: ${e.message}`);
      process.exit(2);
    });
}

module.exports = {
  removeHookEntries,
  run,
  classify,
  planClass,
  summarize,
  applyUpdateDecisions,
  buildInstalledSnapshot,
  keepLocalOwnerClass,
  findRepoRootFromCapsule,
  loadCapsule,
  runStatusCli,
  runPostUpdateChecks,
  runGenerators,
  compareSemver,
  ownEntriesLost,
};
