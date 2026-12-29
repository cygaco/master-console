#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { readCanonicalStack } = require("../canon/tech-stack");
const { renderFoundersChecklist } = require("./founders-checklist");
const cHash = require("../mc/lib/content-hash");
const { readTrustedRecord } = require("../mc/lib/install-record");

const REPO_ROOT = path.resolve(__dirname, "..", "..");

function templatesDir() {
  const fallback = path.join(REPO_ROOT, "_mc", "templates", "app-scaffold");
  try {
    const reg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, ".claude", "paths.json"), "utf8"),
    );
    const rel = reg.appScaffoldTemplates;
    return rel ? path.join(REPO_ROOT, rel) : fallback;
  } catch {
    return fallback;
  }
}

const GITIGNORE_BLOCK = [
  "# --- MC app-scaffold (managed) ---",
  "/node_modules",
  "/.next/",
  "/out/",
  "/build",
  "next-env.d.ts",
  "*.tsbuildinfo",
  ".env*.local",
  "/test-results/",
  "/playwright-report/",
  "/blob-report/",
  ".DS_Store",
  "# --- end MC app-scaffold ---",
];

const PROFILES = ["full", "base"];
const BASE_FILES = new Set([
  "package.json", "tsconfig.json", "next.config.ts", "postcss.config.mjs", "components.json",
  "playwright.config.ts", "DESIGN_SYSTEM.md", "README.scaffold.md",
  "eslint.config.mjs", "scripts/check.mjs", "scripts/report-card.mjs", ".dependency-cruiser.cjs", "knip.json",
  "src/app/globals.css", "src/app/layout.tsx", "src/app/page.tsx", "src/app/not-found.tsx",
  "src/components/ui/button.tsx", "src/components/ui/card.tsx", "src/components/ui/dialog.tsx",
  "src/components/ui/input.tsx", "src/components/ui/label.tsx", "src/components/ui/textarea.tsx",
  "src/lib/utils.ts",
  "src/lib/telemetry/chain.ts", "src/lib/telemetry/events.ts", "src/lib/telemetry/sink.ts", "src/lib/telemetry/track.ts",
  "tests/smoke.spec.ts",
]);
const BASE_DROP_DEPS = [/^@supabase\//, /^pg$/, /^vitest$/];
const BASE_DROP_SCRIPTS = ["test:unit", "test:auth-hardblock", "test:auth-redirect", "verify:auth", "check:auth-seam"];

function basePackageJson(text) {
  const pkg = JSON.parse(text);
  for (const k of ["dependencies", "devDependencies"]) {
    if (!pkg[k]) continue;
    for (const d of Object.keys(pkg[k])) if (BASE_DROP_DEPS.some((re) => re.test(d))) delete pkg[k][d];
  }
  for (const s of BASE_DROP_SCRIPTS) delete pkg.scripts[s];
  if (pkg.scripts.lint) pkg.scripts.lint = pkg.scripts.lint.split(" ").filter((a) => !a.startsWith("scripts/") || BASE_FILES.has(a)).join(" ");
  return JSON.stringify(pkg, null, 2) + "\n";
}

function defaultSlug(repoRoot) {
  const base = path.basename(path.resolve(repoRoot));
  const slug = base.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "");
  return slug || "app";
}

function templateContext(repoRoot, slug) {
  const declaredStack = readCanonicalStack(repoRoot);
  return {
    slug,
    foundersChecklist: renderFoundersChecklist({ declaredStack }),
  };
}

function renderTemplate(content, ctx) {
  return content
    .replace(/\{\{SLUG\}\}/g, ctx.slug)
    .replace(/\{\{FOUNDERS_CHECKLIST\}\}/g, ctx.foundersChecklist);
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  }
}

function safeDestination(root, rel, opts) {
  const isDir = !!(opts && opts.dir);
  try {
    const parts = String(rel).split(/[\\/]+/).filter(Boolean);
    if (parts.length === 0 || parts.includes("..")) return { ok: false, why: "not a path inside the project" };
    const rootReal = fs.realpathSync.native(root);
    let cur = root;
    for (let i = 0; i < parts.length; i++) {
      cur = path.join(cur, parts[i]);
      const st = lstatOrNull(cur);
      if (!st) break;
      if (st.isSymbolicLink()) return { ok: false, why: "is a link" };
      const last = i === parts.length - 1;
      if (!last && !st.isDirectory()) return { ok: false, why: "a folder above it is not a folder" };
      if (last) {
        if (isDir && !st.isDirectory()) return { ok: false, why: "is not a folder" };
        if (!isDir && st.isDirectory()) return { ok: false, why: "is a folder" };
        if (!isDir && st.nlink > 1) return { ok: false, why: "has more than one link" };
      }
    }
    let parent = path.dirname(path.join(root, ...parts));
    while (!lstatOrNull(parent) && parent !== path.dirname(parent)) parent = path.dirname(parent);
    if (!isInside(rootReal, fs.realpathSync.native(parent))) return { ok: false, why: "is outside the project" };
    return { ok: true, abs: path.join(root, ...parts) };
  } catch (e) {
    return { ok: false, why: `cannot be checked (${e.code || "error"})` };
  }
}

function ensureDirs(root, relDir) {
  const parts = String(relDir).split(/[\\/]+/).filter(Boolean);
  let acc = "";
  for (const part of parts) {
    acc = acc ? path.join(acc, part) : part;
    const v = safeDestination(root, acc, { dir: true });
    if (!v.ok) return { rel: acc, why: v.why };
    if (!lstatOrNull(v.abs)) fs.mkdirSync(v.abs);
  }
  return null;
}

function loadShippedTemplates(recordRoot, srcDir, opts) {
  const fail = (error) => ({ ok: false, error });
  const prefixRel = path.relative(recordRoot, srcDir).split(path.sep).join("/");
  if (!prefixRel || prefixRel.startsWith("..") || path.isAbsolute(prefixRel)) {
    return fail("the templates are not inside the project that holds the install record: nothing was written");
  }
  const claudeDir = path.join(recordRoot, ".claude");
  const recFile = path.join(claudeDir, "framework-installed.json");
  let record;
  try {
    for (const p of [claudeDir, recFile]) {
      if (fs.lstatSync(p).isSymbolicLink()) return fail("the install record cannot be used (a link): nothing was written");
    }
    if (!fs.lstatSync(recFile).isFile()) return fail("the install record cannot be used (not a file): nothing was written");
    record = readTrustedRecord(recordRoot);
  } catch {
    record = null;
  }
  if (!record) {
    return fail("no readable install record (.claude/framework-installed.json), or one left unfinished: which template files are shipped cannot be told, so nothing was written");
  }
  const rows = (Array.isArray(record && record.assets) ? record.assets : []).filter(
    (a) => a && typeof a.dest === "string" && typeof a.installedHash === "string" && a.dest.startsWith(prefixRel + "/"),
  );
  if (rows.length === 0) {
    return fail("the install record lists no template files for this folder: nothing was written");
  }
  const files = [];
  for (const row of rows) {
    const relInSrc = row.dest.slice(prefixRel.length + 1);
    if (!relInSrc || relInSrc.split("/").includes("..")) return fail(`the install record names a bad template path: nothing was written`);
    const abs = path.join(recordRoot, ...row.dest.split("/"));
    const folder = safeDestination(recordRoot, row.dest.split("/").slice(0, -1).join("/"), { dir: true });
    if (!folder.ok) return fail(`template ${relInSrc} cannot be used (a folder on the way to it ${folder.why}): nothing was written`);
    let buf;
    try {
      const st = fs.lstatSync(abs);
      if (!st.isFile()) return fail(`template ${relInSrc} is not a plain file: nothing was written`);
      buf = fs.readFileSync(abs);
    } catch {
      return fail(`template ${relInSrc} is listed but cannot be read: nothing was written`);
    }
    const have = cHash.contentHash(buf, { text: cHash.isTextAsset(row.dest) });
    if (!cHash.hashMatches(have, row.installedHash)) {
      return fail(`template ${relInSrc} is not the shipped copy (its bytes changed): nothing was written`);
    }
    files.push({ relInSrc, buf });
  }
  files.sort((x, y) => (x.relInSrc < y.relInSrc ? -1 : 1));
  if (opts && opts.closed) {
    const why = unlistedEntry(srcDir, new Set(files.map((f) => f.relInSrc)));
    if (why) return fail(`${why}: nothing was written`);
  }
  return { ok: true, files };
}

function unlistedEntry(srcDir, listed) {
  const pending = [""];
  while (pending.length) {
    const dir = pending.pop();
    let names;
    try {
      names = fs.readdirSync(path.join(srcDir, ...dir.split("/").filter(Boolean))).sort();
    } catch (e) {
      return `the template folder cannot be read (${e.code || "error"})`;
    }
    for (const name of names) {
      const rel = dir ? `${dir}/${name}` : name;
      const shown = rel.replace(/[\x00-\x1f\x7f]/g, "?");
      let st;
      try {
        st = fs.lstatSync(path.join(srcDir, ...rel.split("/")));
      } catch (e) {
        return `${shown} in the template folder cannot be checked (${e.code || "error"})`;
      }
      if (st.isSymbolicLink()) return `${shown} in the template folder is a link`;
      if (st.isDirectory()) pending.push(rel);
      else if (!listed.has(rel)) return `${shown} in the template folder is not a shipped template file`;
    }
  }
  return null;
}

function materialize(files, destRoot, ctx, created, skipped, refused, filter, transform) {
  if (!Array.isArray(refused)) throw new TypeError("materialize: the refused list is required");
  for (const f of files) {
    const relParts = f.relInSrc.split("/");
    const last = relParts.length - 1;
    if (relParts[last].endsWith(".tmpl")) relParts[last] = relParts[last].slice(0, -5);
    const rel = relParts.join("/");
    if (filter && !filter(rel)) continue;
    const dirRel = relParts.slice(0, last).join("/");
    const v = safeDestination(destRoot, rel);
    if (!v.ok) {
      refused.push({ rel, why: v.why });
      continue;
    }
    if (lstatOrNull(v.abs)) {
      skipped.push(rel);
      continue;
    }
    if (dirRel) {
      const bad = ensureDirs(destRoot, dirRel);
      if (bad) {
        refused.push({ rel: bad.rel.split(path.sep).join("/"), why: bad.why });
        continue;
      }
    }
    let content = renderTemplate(f.buf.toString("utf8"), ctx);
    if (transform) content = transform(rel, content);
    fs.writeFileSync(v.abs, content, { encoding: "utf8", flag: "wx" });
    created.push(rel);
  }
}

const GITIGNORE_STORAGE_BLOCK = [
  "# --- MC app-scaffold local storage (managed) ---",
  ".env",
  ".env.*",
  "!.env*.example",
  "!.env*.sample",
  "!.env*.template",
  "*.db",
  "*.db-*",
  "*.sqlite*",
  "/.data/",
  "/.mc/check/",
  "# --- end MC app-scaffold local storage ---",
];

function ensureGitignore(repoRoot, refused) {
  const refuse = (why) => {
    if (Array.isArray(refused)) refused.push({ rel: ".gitignore", why });
    return false;
  };
  const v = safeDestination(repoRoot, ".gitignore");
  if (!v.ok) return refuse(v.why);
  const gi = v.abs;
  let bytes = Buffer.alloc(0);
  try {
    if (lstatOrNull(gi)) bytes = fs.readFileSync(gi);
  } catch (e) {
    if (e.code !== "ENOENT" && e.code !== "ENOTDIR") return refuse("cannot be read");
  }
  let body;
  try {
    body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return refuse("is not UTF-8");
  }
  const have = new Set(body.split(/\r?\n/));
  const missing = [];
  for (const block of [GITIGNORE_BLOCK, GITIGNORE_STORAGE_BLOCK]) {
    if (!have.has(block[0])) missing.push(block);
    else {
      const rules = block.slice(1).filter((l) => !have.has(l));
      if (rules.length) missing.push([block[0], ...rules]);
    }
  }
  if (missing.length === 0) return false;
  const sep = body && !body.endsWith("\n") ? "\n" : "";
  const added = missing.map((block) => block.join("\n") + "\n").join("\n");
  fs.appendFileSync(gi, sep + (body ? "\n" : "") + added, "utf8");
  return true;
}

function defaultRunCmd(cmd, args, cwd) {
  const { spawnTool } = require("../hooks/lib/tool-path");
  const r = spawnTool(cmd, args, { cwd, encoding: "utf8", stdio: "inherit", timeout: 600_000, shims: true });
  return { code: r.status == null ? 1 : r.status, error: r.error ? r.error.message : null };
}

function scaffoldApp(opts) {
  const o = opts || {};
  const repoRoot = o.repoRoot;
  if (!repoRoot || !fs.existsSync(repoRoot)) {
    return { ok: false, error: `repoRoot does not exist: ${repoRoot}` };
  }
  if (fs.existsSync(path.join(repoRoot, "scripts", "mc-setup.js"))) {
    return { ok: false, error: "refusing to scaffold into the MC repo root itself (scripts/mc-setup.js is present: this is the framework source checkout) — target a product repo, not canonical" };
  }
  const profile = o.profile || "full";
  if (!PROFILES.includes(profile)) {
    return { ok: false, error: `unknown profile: ${profile} (use ${PROFILES.join(" or ")})` };
  }
  const slug = o.slug || defaultSlug(repoRoot);
  const srcDir = o.srcDir || templatesDir();
  const runCmd = typeof o.runCmd === "function" ? o.runCmd : defaultRunCmd;
  const log = typeof o.log === "function" ? o.log : () => {};

  if (!fs.existsSync(srcDir)) {
    return { ok: false, error: `scaffold templates not found: ${srcDir}` };
  }

  const pkgExists = fs.existsSync(path.join(repoRoot, "package.json"));
  const alreadyPresent = pkgExists && !o.force;

  const created = [];
  const skipped = [];
  const refused = [];
  if (!alreadyPresent) {
    const recordRoot = o.recordRoot || REPO_ROOT;
    const shipped = loadShippedTemplates(recordRoot, srcDir);
    if (!shipped.ok) return { ok: false, error: shipped.error, refused, created, skipped };
    const isBase = profile === "base";
    materialize(
      shipped.files, repoRoot, templateContext(repoRoot, slug), created, skipped, refused,
      isBase ? (rel) => BASE_FILES.has(rel) : null,
      isBase ? (rel, text) => (rel === "package.json" ? basePackageJson(text) : text) : null,
    );
    log(`scaffold: ${created.length} file(s) created, ${skipped.length} preserved`);
  } else {
    log("scaffold: package.json present — already scaffolded (use --force to re-materialize)");
  }

  const gitignoreUpdated = ensureGitignore(repoRoot, refused);
  if (refused.length) log(`scaffold: ${refused.length} destination(s) refused (a link, a hard link, outside the project or unreadable): ${refused.map((x) => x.rel).join(", ")}`);

  let installed = false;
  let installCode;
  if (o.install) {
    log("scaffold: running npm install (network)...");
    const r = runCmd("npm", ["install"], repoRoot);
    installCode = r.code;
    installed = r.code === 0;
    if (!installed) log(`scaffold: npm install exited ${r.code}${r.error ? ` (${r.error})` : ""}`);
  }

  const refusedNote = refused.length
    ? `${refused.length} destination(s) refused (a link, a hard link, outside the project or unreadable): ${refused.slice(0, 5).map((r) => r.rel).join(", ")}`
    : undefined;
  return {
    ok: refused.length === 0,
    ...(refusedNote ? { error: refusedNote } : {}),
    refused,
    repoRoot,
    slug,
    profile,
    alreadyPresent,
    created,
    skipped,
    gitignoreUpdated,
    installed,
    installCode,
  };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const json = argv.includes("--json");
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i !== -1 ? argv[i + 1] : null;
  };
  const positional = argv.filter((a, i) => {
    if (a.startsWith("--")) return false;
    for (const f of ["--slug", "--profile"]) {
      const fi = argv.indexOf(f);
      if (fi !== -1 && i === fi + 1) return false;
    }
    return true;
  });
  const target = positional[0];
  if (!target) {
    process.stderr.write("Usage: node scripts/scaffold/app.js <repoRoot> [--slug <name>] [--profile full|base] [--install] [--force] [--json]\n");
    process.exit(2);
  }
  const result = scaffoldApp({
    repoRoot: path.resolve(target),
    slug: flag("--slug") || undefined,
    profile: flag("--profile") || undefined,
    install: argv.includes("--install"),
    force: argv.includes("--force"),
    log: (m) => process.stdout.write(m + "\n"),
  });
  if (json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (!result.ok) {
    process.stderr.write(`scaffold failed: ${result.error}\n`);
    process.exit(1);
  }
  if (!result.alreadyPresent && !result.installed) {
    process.stdout.write(`\nNext: cd "${result.repoRoot}" && npm install && npm run dev\n`);
  }
  process.exit(0);
}

module.exports = { scaffoldApp, PROFILES, BASE_FILES, ensureGitignore, safeDestination, ensureDirs, loadShippedTemplates, materialize, defaultSlug, templatesDir, GITIGNORE_BLOCK, GITIGNORE_STORAGE_BLOCK };
