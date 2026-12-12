"use strict";
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

function capsuleNamesCommit(release) {
  const r = release || {};
  return !!(r.commit || r.sourceCommit);
}

function gitOut(root, args) {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"]) delete env[k];
  const res = spawnSync("git", ["-C", root, ...args], {
    env, timeout: 15000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, shell: false,
  });
  if (res.error || res.status !== 0) return null;
  return res.stdout;
}

function headCommitForCapsule(sourceTreeRoot, version, capsuleDir) {
  try {
    if (!sourceTreeRoot || !version || !capsuleDir) return null;
    if (/[\s:]/.test(version) || version.startsWith("-")) return null;
    const top = gitOut(sourceTreeRoot, ["rev-parse", "--show-toplevel"]);
    if (!top) return null;
    const topDir = top.toString("utf8").replace(/\r?\n$/, "");
    if (fs.realpathSync.native(topDir) !== fs.realpathSync.native(sourceTreeRoot)) return null;
    const committed = gitOut(sourceTreeRoot, ["show", `HEAD:framework/releases/${version}/checksums.json`]);
    if (!committed) return null;
    const onDisk = fs.readFileSync(path.join(capsuleDir, "checksums.json"));
    if (!committed.equals(onDisk)) return null;
    const vj = gitOut(sourceTreeRoot, ["show", "HEAD:version.json"]);
    if (!vj) return null;
    let parsed;
    try { parsed = JSON.parse(vj.toString("utf8").replace(/^﻿/, "")); } catch (_) { return null; }
    if (!parsed || parsed.version !== version) return null;
    const head = gitOut(sourceTreeRoot, ["rev-parse", "HEAD"]);
    if (!head) return null;
    const sha = head.toString("utf8").trim();
    return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
  } catch (_) {
    return null;
  }
}

module.exports = { capsuleNamesCommit, headCommitForCapsule };
