"use strict";
const mcEnv = require("../hooks/lib/mc-env");

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const SCHEMA_ID = "mc/portfolio-registry/v1";
const SCHEMA_PATH = path.resolve(
  __dirname,
  "../../schemas/portfolio/registry.schema.json"
);

function registryPath() {
  const override = mcEnv.readEnv("PORTFOLIO_REGISTRY");
  if (override) return path.resolve(override);
  const home = os.homedir();
  if (!home) {
    throw Object.assign(
      new Error(
        "cannot resolve HOME dir; set MC_PORTFOLIO_REGISTRY to override"
      ),
      { exitCode: 2 }
    );
  }
  const current = path.join(home, ".mc", "portfolio.json");
  const legacy = path.join(home, ".warpos", "portfolio.json");
  try {
    return require("../hooks/lib/mc-dirs").resolvePair(current, legacy).path;
  } catch {
    return fs.existsSync(current) || !fs.existsSync(legacy) ? current : legacy;
  }
}

function emptyRegistry() {
  return { schema: SCHEMA_ID, products: {} };
}

function load({ log = true } = {}) {
  const rp = registryPath();
  let doc;

  if (!fs.existsSync(rp)) {
    doc = emptyRegistry();
    if (log) _emitRegistryRead(rp, 0, true);
    return doc;
  }

  let raw;
  try {
    raw = fs.readFileSync(rp, "utf8");
  } catch (err) {
    throw Object.assign(
      new Error(`Portfolio registry is unreadable at ${rp}: ${err.message}`),
      { exitCode: 2 }
    );
  }

  try {
    doc = JSON.parse(raw.replace(/^﻿/, ""));
  } catch {
    throw Object.assign(
      new Error(
        `Portfolio registry is corrupt at ${rp}. Fix manually or delete to reset.`
      ),
      { exitCode: 2 }
    );
  }

  const count = doc.products ? Object.keys(doc.products).length : 0;
  if (log) _emitRegistryRead(rp, count, false);
  return doc;
}

function save(doc, { log = true } = {}) { // eslint-disable-line no-unused-vars
  const rp = registryPath();
  _writeAtomic(rp, Buffer.from(JSON.stringify(doc, null, 2) + "\n", "utf8"));
}

function _writeAtomic(target, bytes) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  let fd = null;
  try {
    fd = fs.openSync(tmp, "wx");
    let off = 0;
    while (off < bytes.length) {
      const n = fs.writeSync(fd, bytes, off, bytes.length - off);
      if (!(n > 0)) throw Object.assign(new Error("the project list could not be written in full"), { code: "EIO" });
      off += n;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    if (fs.statSync(tmp).size !== bytes.length) throw Object.assign(new Error("the project list was not written in full"), { code: "EIO" });
    fs.renameSync(tmp, target);
  } catch (err) {
    if (fd !== null) { try { fs.closeSync(fd); } catch { } }
    try { fs.unlinkSync(tmp); } catch { }
    throw err;
  }
}

function _sha(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function readRaw() {
  const rp = registryPath();
  let bytes = null;
  try {
    bytes = fs.readFileSync(rp);
  } catch (err) {
    if (err.code !== "ENOENT") {
      throw Object.assign(
        new Error(`Portfolio registry is unreadable at ${rp}: ${err.message}`),
        { exitCode: 2 }
      );
    }
  }
  return { path: rp, bytes, sha: bytes ? _sha(bytes) : null };
}

function restoreRaw(snap, { expectSha } = {}) {
  const own = registryPath();
  const same = (a, b) => (process.platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
  if (!snap || typeof snap.path !== "string" || !snap.path || !same(snap.path, own)) {
    return "left: the saved project list names another file than this computer's project list, so nothing was written";
  }
  const target = own;
  let cur = null;
  try {
    cur = fs.readFileSync(target);
  } catch (err) {
    if (err.code !== "ENOENT") return `left: cannot read the registry (${err.code || "error"})`;
  }
  const curSha = cur ? _sha(cur) : null;
  const snapSha = snap && snap.bytes ? _sha(snap.bytes) : null;
  if (curSha === snapSha) return "restored";
  if (curSha !== (expectSha === undefined ? null : expectSha)) {
    return "left: the registry was changed by something else since the move";
  }
  try {
    if (snap.bytes === null || snap.bytes === undefined) {
      fs.unlinkSync(target);
    } else {
      _writeAtomic(target, snap.bytes);
    }
  } catch (err) {
    return `left: could not write the registry (${err.code || "error"})`;
  }
  return "restored";
}

function _key(p) {
  const r = path.resolve(String(p));
  return process.platform === "win32" ? r.toLowerCase() : r;
}

function findByPath(p) {
  const want = _key(p);
  const doc = load({ log: false });
  return Object.keys(doc.products || {})
    .filter((slug) => {
      const rp = doc.products[slug] && doc.products[slug].repo_path;
      return typeof rp === "string" && _key(rp) === want;
    })
    .map((slug) => ({ slug, entry: doc.products[slug] }));
}

function _fail(msg, exitCode) {
  return Object.assign(new Error(msg), { exitCode });
}

function setRepoPath(slug, newPath, { log = true } = {}) {
  const doc = load({ log });
  const cur = doc.products && doc.products[slug];
  if (!cur) throw _fail(`'${slug}' is not registered.`, 4);
  if (typeof newPath !== "string" || !newPath.trim()) {
    throw _fail("The new path must be a non-empty string.", 2);
  }
  const abs = path.resolve(newPath);
  const before = { ...cur };
  const after = { ...cur, repo_path: abs, last_synced: new Date().toISOString() };
  try {
    const fi = path.join(abs, ".claude", "framework-installed.json");
    const data = JSON.parse(fs.readFileSync(fi, "utf8"));
    if (data.installedVersion) after.mc_version = data.installedVersion;
  } catch { }
  const { valid, errors } = validate(after);
  if (!valid) throw _fail(`Entry validation failed: ${errors.join("; ")}`, 2);
  doc.products[slug] = after;
  save(doc, { log });
  return { before, after };
}

function remove(slug, { log = true } = {}) {
  const doc = load({ log });
  const cur = doc.products && doc.products[slug];
  if (!cur) throw _fail(`'${slug}' is not registered.`, 4);
  delete doc.products[slug];
  save(doc, { log });
  return { removed: cur };
}

function list() {
  const doc = load();
  return Object.values(doc.products || {});
}

function findBySlug(slug) {
  const doc = load();
  return (doc.products && doc.products[slug]) || null;
}

function validate(entry) {
  const errors = [];

  if (!entry || typeof entry !== "object") {
    return { valid: false, errors: ["entry must be an object"] };
  }

  const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
  if (!entry.slug || !SLUG_RE.test(entry.slug)) {
    errors.push(
      `slug must match ^[a-z0-9][a-z0-9-]{0,63}$ (got: ${JSON.stringify(entry.slug)})`
    );
  }
  if (!entry.repo_path || typeof entry.repo_path !== "string") {
    errors.push("repo_path is required and must be a string");
  }
  const ROLES = ["framework", "product", "fork"];
  if (!entry.role || !ROLES.includes(entry.role)) {
    errors.push(`role must be one of ${ROLES.join("|")} (got: ${JSON.stringify(entry.role)})`);
  }
  if (!entry.last_synced || typeof entry.last_synced !== "string") {
    errors.push("last_synced is required and must be an ISO-8601 string");
  }

  if (entry.github_url !== undefined && entry.github_url !== null) {
    const GH_RE = /^(https:\/\/github\.com\/|git@github\.com:|git:\/\/github\.com\/)/;
    if (!GH_RE.test(entry.github_url)) {
      errors.push(
        `github_url must be a github.com URL (https://, git@, or git://) (got: ${JSON.stringify(entry.github_url)})`
      );
    }
  }
  const REMOTE_TYPES = ["github", "gitlab", "bitbucket", null, undefined];
  if (!REMOTE_TYPES.includes(entry.remote_type)) {
    errors.push(
      `remote_type must be one of github|gitlab|bitbucket|null (got: ${JSON.stringify(entry.remote_type)})`
    );
  }

  return { valid: errors.length === 0, errors };
}

function _emitRegistryRead(rp, productCount, wasCreated) {
  try {
    const loggerPath = path.resolve(
      __dirname,
      "../hooks/lib/logger.js"
    );
    const { log } = require(loggerPath);
    if (wasCreated) {
      log("portfolio", {
        type: "portfolio_registry_initialized",
        registry_path: _pathOffset(rp),
        created_at: new Date().toISOString(),
        schema: SCHEMA_ID,
      });
    } else {
      log("portfolio", {
        type: "portfolio_registry_read",
        product_count: productCount,
        registry_version: SCHEMA_ID,
      });
    }
  } catch {
  }
}

function _pathOffset(absPath) {
  try {
    return path.relative(os.homedir(), absPath);
  } catch {
    return "<path>";
  }
}

module.exports = {
  load, save, list, findBySlug, validate, registryPath, emptyRegistry,
  readRaw, restoreRaw, findByPath, setRepoPath, remove,
};
