"use strict";

const { spawnTool } = require("../../hooks/lib/tool-path");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { isDeepStrictEqual } = require("util");
const cHash = require("./content-hash");

const GIT_TIMEOUT_MS = 15000;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

function gitEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_OBJECT_DIRECTORY;
  return env;
}

function git(args, cwd, input) {
  return spawnTool("git", args, {
    cwd,
    input,
    env: gitEnv(),
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    windowsHide: true,
  });
}

const FULL_OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

function isTreePath(src) {
  return (
    typeof src === "string" &&
    src !== "" &&
    !/^[-/]|^[A-Za-z]:|[\\\x00-\x1f]/.test(src) &&
    !src.split("/").includes("..")
  );
}

function isOwnRepoRoot(root) {
  const res = git(["-C", root, "rev-parse", "--show-toplevel"]);
  if (res.error || res.status !== 0) return false;
  const top = res.stdout.toString("utf8").replace(/\r?\n$/, "");
  return !!top && fs.realpathSync.native(top) === fs.realpathSync.native(root);
}

function readBlobs(root, specs) {
  const res = git(["-C", root, "cat-file", "--batch"], undefined, specs.join("\n") + "\n");
  if (res.error || res.status !== 0) return [];
  const out = [];
  let at = 0;
  for (let index = 0; index < specs.length; index++) {
    const eol = res.stdout.indexOf(10, at);
    if (eol < 0) break;
    const header = /^[0-9a-f]+ ([a-z]+) (\d+)$/.exec(res.stdout.toString("utf8", at, eol));
    at = eol + 1;
    if (!header) continue;
    const size = Number(header[2]);
    if (header[1] === "blob") out.push({ index, bytes: res.stdout.subarray(at, at + size) });
    at += size + 1;
  }
  return out;
}

function openInstalledCopy(sourceRoot, installedCommit) {
  let usable = null;
  const isUsable = () => {
    if (typeof installedCommit !== "string" || !FULL_OBJECT_ID.test(installedCommit)) return false;
    if (!isOwnRepoRoot(sourceRoot)) return false;
    const res = git(["-C", sourceRoot, "rev-parse", "--verify", "--quiet", `${installedCommit}^{commit}`]);
    return !res.error && res.status === 0 && res.stdout.toString("utf8").trim() === installedCommit.toLowerCase();
  };
  return (src) => {
    try {
      if (!isTreePath(src)) return null;
      if (usable === null) usable = isUsable();
      if (!usable) return null;
      const [blob] = readBlobs(sourceRoot, [`${installedCommit}^{commit}:${src}`]);
      return blob ? { evidence: `commit ${installedCommit.slice(0, 7)}`, bytes: blob.bytes } : null;
    } catch {
      return null;
    }
  };
}

function decodeUtf8Strict(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

function toLf(text) {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function readVerifiedBase(opts) {
  try {
    const { sourceRoot, installedCommit, src, expectedHash } = opts;
    for (const v of [sourceRoot, installedCommit, src, expectedHash]) {
      if (typeof v !== "string" || !v) return null;
    }
    if (/^-|[\s:]/.test(installedCommit)) return null;
    const res = git(["-C", sourceRoot, "show", `${installedCommit}:${src}`]);
    if (res.error || res.status !== 0) return null;
    const hash = cHash.contentHash(res.stdout, { text: true });
    return cHash.hashMatches(hash, expectedHash) ? res.stdout : null;
  } catch {
    return null;
  }
}

function readInstalledBaseResult(opts) {
  const bytes = readVerifiedBase(opts);
  if (bytes === null) return null;
  const text = decodeUtf8Strict(bytes);
  return text === null ? { notUtf8: true } : { text };
}

function readInstalledBase(opts) {
  const result = readInstalledBaseResult(opts);
  return result && !result.notUtf8 ? result.text : null;
}

function mergeMarkdown3(opts) {
  const localText = opts ? opts.localText : undefined;
  const failed = { clean: false, text: localText };
  let dir = null;
  try {
    const { baseText, targetText } = opts;
    const inputs = [localText, baseText, targetText];
    if (inputs.some((t) => typeof t !== "string")) return failed;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "m3-"));
    ["l", "b", "t"].forEach((name, i) => {
      fs.writeFileSync(path.join(dir, name), toLf(inputs[i]), "utf8");
    });
    const res = git(["merge-file", "-p", "l", "b", "t"], dir);
    if (res.error || res.status !== 0) return failed;
    const merged = decodeUtf8Strict(res.stdout);
    if (merged === null) return failed;
    return {
      clean: true,
      text: localText.includes("\r\n") ? merged.replace(/\n/g, "\r\n") : merged,
    };
  } catch {
    return failed;
  } finally {
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
      }
    }
  }
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function unionValue(local, target, keyPath, kept) {
  if (Array.isArray(local) && Array.isArray(target)) {
    if (![...local, ...target].every((v) => typeof v === "string")) {
      throw new Error(`array of non-strings at ${keyPath || "<root>"}`);
    }
    const inTarget = new Set(target);
    for (const entry of new Set(local)) {
      if (!inTarget.has(entry)) kept.push({ path: keyPath || "<root>", entry });
    }
    return [...new Set([...target, ...local])];
  }
  if (isPlainObject(local) && isPlainObject(target)) {
    const out = new Map(Object.entries(target));
    for (const [key, value] of Object.entries(local)) {
      const at = keyPath ? `${keyPath}.${key}` : key;
      if (out.has(key)) {
        out.set(key, unionValue(value, out.get(key), at, kept));
      } else {
        out.set(key, value);
        kept.push({ path: at });
      }
    }
    return Object.fromEntries(out);
  }
  if (!isDeepStrictEqual(local, target)) {
    throw new Error(`no installed base and the values differ at ${keyPath || "<root>"}`);
  }
  return target;
}

function jsonType(v) {
  if (Array.isArray(v)) return "array";
  return v === null ? "null" : typeof v;
}

function childPath(keyPath, key) {
  return keyPath ? `${keyPath}.${key}` : key;
}

function has(obj, key) {
  return obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
}

function assertSameShape(sides, keyPath) {
  if (new Set(sides.map(jsonType)).size > 1) {
    throw new Error(`types differ at ${keyPath || "<root>"}`);
  }
  if (Array.isArray(sides[0])) {
    if (!sides.flat(1).every((v) => typeof v === "string")) {
      throw new Error(`array of non-strings at ${keyPath || "<root>"}`);
    }
  }
}

function assertCompatible(a, b, keyPath) {
  assertSameShape([a, b], keyPath);
  if (!isPlainObject(a)) return;
  for (const [key, value] of Object.entries(a)) {
    if (has(b, key)) assertCompatible(value, b[key], childPath(keyPath, key));
  }
}

function setMergeValue(local, target, base, keyPath) {
  assertSameShape(
    base === undefined ? [local, target] : [local, target, base],
    keyPath,
  );
  if (Array.isArray(target)) {
    const was = new Set(base || []);
    const mine = new Set(local);
    const added = local.filter((v) => !was.has(v));
    return [...new Set([...target, ...added])].filter(
      (v) => mine.has(v) || !was.has(v),
    );
  }
  if (!isPlainObject(target)) {
    if (base !== undefined) {
      if (isDeepStrictEqual(local, base)) return target;
      if (isDeepStrictEqual(target, base)) return local;
    }
    if (isDeepStrictEqual(local, target)) return target;
    throw new Error(`both changed ${keyPath || "<root>"}`);
  }
  const out = new Map();
  for (const [key, value] of Object.entries(target)) {
    const at = childPath(keyPath, key);
    const baseValue = has(base, key) ? base[key] : undefined;
    if (has(local, key)) {
      out.set(key, setMergeValue(local[key], value, baseValue, at));
    } else if (baseValue === undefined) {
      out.set(key, value);
    } else {
      assertCompatible(baseValue, value, at);
      deletedOnOneSide(value, baseValue, at);
    }
  }
  for (const [key, value] of Object.entries(local)) {
    if (has(target, key)) continue;
    const at = childPath(keyPath, key);
    if (!has(base, key)) {
      out.set(key, value);
      continue;
    }
    assertCompatible(base[key], value, at);
    deletedOnOneSide(value, base[key], at);
  }
  return Object.fromEntries(out);
}

function deletedOnOneSide(other, base, keyPath) {
  if (!isDeepStrictEqual(other, base)) {
    throw new Error(`deleted on one side and changed on the other at ${keyPath || "<root>"}`);
  }
}

function parseJson(text, side) {
  try {
    return JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    throw new Error(`${side} is not valid JSON: ${e.message}`);
  }
}

function mergeJsonUnion(opts) {
  try {
    const { localText, targetText, baseText } = opts;
    const threeWay = baseText !== undefined && baseText !== null;
    const local = parseJson(localText, "local");
    const target = parseJson(targetText, "target");
    const base = threeWay ? parseJson(baseText, "base") : undefined;
    const sides = threeWay ? [local, target, base] : [local, target];
    if (!sides.every(isPlainObject)) {
      return { ok: false, reason: "top level must be a JSON object on every side" };
    }
    const indent = (/^([ \t]+)\S/m.exec(localText) || [])[1] || 2;
    const kept = [];
    const merged = threeWay
      ? setMergeValue(local, target, base, "")
      : unionValue(local, target, "", kept);
    return { ok: true, text: JSON.stringify(merged, null, indent) + "\n", kept };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) };
  }
}

module.exports = { readInstalledBase, mergeMarkdown3, mergeJsonUnion, openInstalledCopy, decodeUtf8Strict, readInstalledBaseResult };
