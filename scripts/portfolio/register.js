"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { load, save, validate, setRepoPath, remove } = require("./registry");

const RESERVED = new Set([
  "list", "register", "open", "new", "adopt", "status",
  "dispatch", "sync", "bootstrap", "clone", "ponder", "import", "move",
]);

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const GH_RE = /^(https:\/\/github\.com\/|git@github\.com:|git:\/\/github\.com\/)/;

function emitTrace(slug, status, rejectionReason) {
  try {
    const loggerPath = path.resolve(__dirname, "../hooks/lib/logger.js");
    const { log } = require(loggerPath);
    const payload = { type: "portfolio_register", slug, status };
    if (rejectionReason) payload.rejection_reason = rejectionReason;
    log("portfolio", payload);
  } catch {
  }
}

const USAGE =
  "Usage: register.js <slug> <path> [<github-url>]\n" +
  "       register.js --update <slug> <new-path>\n" +
  "       register.js --remove <slug>";

function samePath(a, b) {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function run(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const fail = (code, msg) => ({ code, out: msg + "\n" });

  if (args[0] === "--remove") {
    const slug = args[1];
    if (!slug || args.length !== 2) return fail(2, USAGE);
    try {
      remove(slug);
    } catch (err) {
      return fail(err.exitCode || 2, err.message);
    }
    return { code: 0, out: `removed: ${slug}
` };
  }

  if (args[0] === "--update") {
    const slug = args[1];
    const rawNew = args[2];
    if (!slug || !rawNew || args.length !== 3) return fail(2, USAGE);
    const newPath = path.resolve(rawNew);
    if (!fs.existsSync(newPath)) return fail(4, `Directory does not exist: ${newPath}`);
    try {
      const { after } = setRepoPath(slug, newPath);
      return { code: 0, out: `updated: ${slug} → ${after.repo_path}
` };
    } catch (err) {
      return fail(err.exitCode || 2, err.message);
    }
  }

  const slug = args[0];
  const rawPath = args[1];
  const githubUrl = args[2] || null;

  if (!slug || !rawPath) return fail(2, USAGE);

  if (!SLUG_RE.test(slug)) {
    const normalized = slug.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^[^a-z0-9]+/, "");
    emitTrace(slug, "rejected", "invalid_slug");
    return fail(2, `Invalid slug '${slug}'. Slugs must match ^[a-z0-9][a-z0-9-]{0,63}$.
Suggested: ${normalized || "<fix slug>"}`);
  }
  if (RESERVED.has(slug)) {
    emitTrace(slug, "rejected", "reserved_slug");
    return fail(2, `'${slug}' collides with a reserved /portfolio:* skill name. Choose a different slug.`);
  }

  if (githubUrl && !GH_RE.test(githubUrl)) {
    emitTrace(slug, "rejected", "invalid_github_url");
    return fail(2, `Invalid github-url '${githubUrl}'. Only github.com URLs supported in v1 (https://, git@github.com:, git://).`);
  }

  const repoPath = path.resolve(rawPath);
  if (!fs.existsSync(repoPath)) {
    emitTrace(slug, "rejected", "path_not_found");
    return fail(4, `Directory does not exist: ${repoPath}`);
  }

  let doc;
  try {
    doc = load();
  } catch (err) {
    return fail(2, err.message);
  }

  const existing = doc.products[slug];
  if (existing) {
    if (samePath(existing.repo_path, repoPath)) {
      return { code: 0, out: `already registered: ${slug} → ${repoPath}
` };
    }
    emitTrace(slug, "rejected", "slug_conflict");
    return fail(2, `'${slug}' is already registered at ${existing.repo_path}. Unregister it first with /portfolio:register --remove ${slug}, or point it at the new folder with /portfolio:register --update ${slug} <new-path>.`);
  }

  let mcVersion = null;
  try {
    const fi = path.join(repoPath, ".claude", "framework-installed.json");
    const data = JSON.parse(fs.readFileSync(fi, "utf8"));
    mcVersion = data.installedVersion || null;
  } catch {
  }

  const entry = {
    slug,
    repo_path: repoPath,
    github_url: githubUrl,
    mc_version: mcVersion,
    last_synced: new Date().toISOString(),
    role: "product",
    remote_type: githubUrl ? "github" : null,
  };

  const { valid, errors } = validate(entry);
  if (!valid) {
    emitTrace(slug, "rejected", "validation_failed");
    return fail(2, `Entry validation failed:
${errors.map(e => "  " + e).join("\n")}`);
  }

  doc.products[slug] = entry;
  try {
    save(doc);
  } catch (err) {
    return fail(err.exitCode || 2, err.message);
  }

  emitTrace(slug, "registered");
  return { code: 0, out: `registered: ${slug} → ${repoPath} (github_url: ${githubUrl || "none"})
` };
}

if (require.main === module) {
  const { code, out } = run(process.argv.slice(2));
  (code === 0 ? process.stdout : process.stderr).write(out);
  process.exit(code);
}

module.exports = { run };
