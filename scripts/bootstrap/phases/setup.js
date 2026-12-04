#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const { scaffoldProductApp, createProductRepo } = require("../../portfolio/new-lib");
const existing = require("../lib/existing-project");

const PLATFORMS = new Set(["android", "ios", "web", "desktop-pc", "desktop-mac"]);
const DEFAULT_PLATFORM = "web";
const NATIVE_PLATFORMS = new Set(["android", "ios", "desktop-pc", "desktop-mac"]);

function loadCloneEngine(repoRoot) {
  return require(path.join(repoRoot, "scripts", "portfolio", "clone.js"));
}

function briefsRootRel(repoRoot) {
  const fallback = "_docs/briefs";
  try {
    const reg = JSON.parse(fs.readFileSync(path.join(repoRoot, "framework", "paths.registry.json"), "utf8"));
    const entries = reg.paths || reg;
    return (entries.briefsRoot && entries.briefsRoot.path) || fallback;
  } catch {
    return fallback;
  }
}

function deriveSlug(repoRoot, name) {
  if (!name) return null;
  try {
    return loadCloneEngine(repoRoot).deriveSlug({ slug: null, name: String(name), urlObj: null }) || null;
  } catch {
    return String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || null;
  }
}

function planClone(repoRoot, cloneTarget) {
  const engine = loadCloneEngine(repoRoot);
  const raw = String(cloneTarget).trim();
  let urlObj = null;
  if (/^https?:\/\//i.test(raw)) {
    try { urlObj = new URL(raw); } catch { urlObj = null; }
  }
  const isUrl = Boolean(urlObj);
  const slug = engine.deriveSlug({ slug: null, name: isUrl ? null : raw, urlObj });
  const cliFlag = isUrl ? "--url" : "--name";
  const outputDirRel = path.posix.join("_docs", "clones", slug);
  const docRel = path.posix.join(outputDirRel, `${slug}.clone.md`);
  return { slug, cliFlag, isUrl, outputDirRel, docRel };
}

function findExistingBrief(repoRoot, product) {
  const slug = deriveSlug(repoRoot, product);
  if (!slug) return null;
  const dirRel = path.posix.join(briefsRootRel(repoRoot), slug);
  const dirAbs = path.join(repoRoot, dirRel);
  if (!fs.existsSync(dirAbs)) return null;
  let docName = null;
  try {
    const files = fs.readdirSync(dirAbs);
    docName = files.find((f) => f === `${slug}.brief.md`) || files.find((f) => f.endsWith(".md")) || null;
  } catch { return null; }
  if (!docName) return null;
  return path.posix.join(dirRel, docName);
}

function stackFromCtx(ctx) {
  const s = (ctx && ctx.stack) || {};
  const args = (ctx && ctx.args) || {};
  return {
    framework: ctx.framework || args.framework || args.stackFramework || s.framework || "",
    database: ctx.database || args.database || args.stackDatabase || s.database || "",
    auth: ctx.auth || args.auth || args.stackAuth || s.auth || "",
    payments: ctx.payments || args.payments || args.stackPayments || s.payments || "",
    hosting: ctx.hosting || args.hosting || args.stackHosting || s.hosting || "",
    analytics: ctx.analytics || args.analytics || args.stackAnalytics || s.analytics || "",
  };
}

function stackLine(value, field) {
  return value && String(value).trim() ? String(value).trim() : `*needs input: ${field}*`;
}

function writeStructuredBrief(ctx, slug, detected) {
  const rel = path.posix.join(briefsRootRel(ctx.repoRoot), slug, `${slug}.brief.md`);
  const abs = path.join(ctx.repoRoot, rel);
  const d = detected || null;
  const name = ctx.name || ctx.product || (d && d.name) || slug;
  const platform = resolvePlatform(ctx);
  const given = stackFromCtx(ctx);
  const found = (d && d.stack && d.stack.fields) || {};
  const stack = {};
  for (const k of Object.keys(given)) stack[k] = given[k] || found[k] || "";
  const what = (ctx.what && ctx.what.trim()) || (d && d.description) || "*needs input: what*";
  const extra = [];
  if (d) {
    if (d.stack.lines.length) extra.push("## Found in the project", "", ...d.stack.lines.map((l) => `- ${l}`), "");
    const cmds = [];
    if (d.commands.packageScripts.length) cmds.push(`- package.json scripts: ${d.commands.packageScripts.join(", ")}`);
    if (d.commands.makeTargets.length) cmds.push(`- Makefile targets: ${d.commands.makeTargets.join(", ")}`);
    if (cmds.length) extra.push("## The project's own commands", "", ...cmds, "");
  }
  const body = [
    `# ${name} — Founding brief`,
    "",
    "> RAW intake captured by the bootstrap:spinup `setup` step. This is the INTENT",
    "> artifact ONLY — the canon step synthesizes vision/JTBD/cohorts/golden-paths",
    "> from it. Raw user input never lands in canon.",
    "",
    `- **Slug:** ${slug}`,
    `- **Platform target:** ${platform}${NATIVE_PLATFORMS.has(platform) ? " (v1 ships the web/PWA baseline; native packaging is a follow-on)" : ""}`,
    "",
    "## Tech Stack",
    "",
    `- Framework: ${stackLine(stack.framework, "tech_stack_framework")}`,
    `- Database: ${stackLine(stack.database, "tech_stack_database")}`,
    `- Authentication: ${stackLine(stack.auth, "tech_stack_auth")}`,
    `- Payments: ${stackLine(stack.payments, "tech_stack_payments")}`,
    `- Hosting: ${stackLine(stack.hosting, "tech_stack_hosting")}`,
    `- Analytics: ${stackLine(stack.analytics, "tech_stack_analytics")}`,
    "",
    ...extra,
    "## What (problem / JTBD — raw)",
    "",
    what,
    "",
    "## Who (target cohorts — raw)",
    "",
    (ctx.who || "*needs input: who*").trim(),
    "",
  ].join("\n");
  if (!ctx.dryRun) {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body, "utf8");
  }
  return rel;
}

function resolvePlatform(ctx) {
  const w = (ctx.where || (ctx.args && ctx.args.where) || DEFAULT_PLATFORM).toLowerCase();
  return PLATFORMS.has(w) ? w : DEFAULT_PLATFORM;
}

function defaultRunCheck(repoRoot) {
  const script = path.join(repoRoot, "scripts", "check", "install.js");
  const r = spawnSync(process.execPath, [script, "--json"], { cwd: repoRoot, encoding: "utf8" });
  return { code: r.status == null ? 1 : r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

function wouldCreate(ctx) {
  const root = ctx.repoRoot;
  const name = ctx.name || ctx.product || null;
  return !fs.existsSync(root) || (!fs.existsSync(path.join(root, ".claude")) && !!name);
}

async function run(ctx) {
  const { repoRoot, dryRun, log } = ctx;

  const whereRaw = ctx.where || (ctx.args && ctx.args.where) || null;
  if (whereRaw && !PLATFORMS.has(String(whereRaw).toLowerCase())) {
    return {
      ok: false,
      status: "failed",
      message: `bad --where "${whereRaw}" (android|ios|web|desktop-pc|desktop-mac)`,
    };
  }
  const platform = resolvePlatform(ctx);

  let effectiveRoot = repoRoot;
  let scaffoldNote = "";
  const isExisting = typeof ctx.existingProject === "boolean"
    ? ctx.existingProject
    : (!wouldCreate(ctx) && existing.isExistingProject(repoRoot));
  let detected = null;
  let githubLine = null;
  const createName = ctx.name || ctx.product || null;
  if (wouldCreate(ctx) && ctx.inPlace === true) {
    return {
      ok: false,
      status: "failed",
      message: "this folder is not an installed MC project, and guided setup only works inside one. Nothing was created. Run the installer in this folder first, then start setup again.",
    };
  }
  if (wouldCreate(ctx)) {
    const slug = deriveSlug(repoRoot, createName);
    if (!slug) {
      return {
        ok: false,
        status: "failed",
        message: `setup needs a product --name to create a new repo at ${repoRoot} (or point --repo-root at an installed MC repo)`,
      };
    }
    if (dryRun) {
      log(`[dry-run] would create product repo "${slug}" via createProductRepo (platform ${platform})`);
    } else {
      log(`creating product repo "${slug}" (reusing portfolio:new create()/scaffold())...`);
      const r = createProductRepo({
        slug,
        wantNoScaffold: false,
        log: (m) => log(m),
        errorLog: (m) => {
          log(m);
          if (/app scaffold skipped/.test(String(m))) scaffoldNote = ` — ${m}`;
        },
      });
      if (!r.ok) return { ok: false, status: "failed", message: `create failed: ${r.error}` };
      effectiveRoot = r.repoPath;
      githubLine = `gh repo create ${slug} --private --source=. --remote=origin --push`;
    }
  } else {
    if (isExisting) {
      log("found an existing project here; no app is added to it");
    } else if (!fs.existsSync(path.join(repoRoot, "package.json"))) {
      const slug = deriveSlug(repoRoot, ctx.product || path.basename(repoRoot)) || "app";
      if (dryRun) {
        log(`[dry-run] would scaffold web/PWA baseline (platform ${platform}) via scaffoldProductApp`);
      } else {
        const res = scaffoldProductApp({ repoRoot, slug, install: false, log: (m) => log(`  ${m}`) });
        if (res && res.ok && !res.alreadyPresent) {
          log(`app scaffold materialized (${(res.created || []).length} files; web/PWA baseline for platform "${platform}")`);
        } else if (res && !res.ok) {
          scaffoldNote = ` — app scaffold not created: ${res.error}`;
          log(`app scaffold not created: ${res.error}`);
        }
      }
    }
    if (NATIVE_PLATFORMS.has(platform)) {
      log(`note: --where ${platform} recorded; v1 scaffolds the web/PWA baseline. Native packaging is a follow-on epic (see /mc:flag native-scaffold).`);
    }
  }

  let intentFile = null;
  let mode = null;

  if (ctx.cloneTarget) {
    let plan;
    try { plan = planClone(effectiveRoot, ctx.cloneTarget); }
    catch (e) { return { ok: false, status: "failed", message: `cannot plan clone for '${ctx.cloneTarget}': ${e.message}` }; }
    if (!plan.slug) {
      return { ok: false, status: "failed", message: `--clone '${ctx.cloneTarget}' produced an empty slug; pass a competitor name or http(s) URL` };
    }
    const cloneScript = path.join(effectiveRoot, "scripts", "portfolio", "clone.js");
    if (dryRun) {
      log(`[dry-run] would run clone.js ${plan.cliFlag} "${ctx.cloneTarget}" --slug ${plan.slug} → ${plan.docRel}`);
      intentFile = plan.docRel; mode = "clone";
    } else {
      log(`deriving intent from competitor '${ctx.cloneTarget}' (reusing clone.js)...`);
      const r = spawnSync(process.execPath, [cloneScript, plan.cliFlag, ctx.cloneTarget, "--slug", plan.slug],
        { cwd: effectiveRoot, env: { ...process.env, CLAUDE_PROJECT_DIR: effectiveRoot }, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
      if (r.error) return { ok: false, status: "failed", message: `clone.js failed to spawn: ${r.error.message}` };
      if (r.status !== 0) return { ok: false, status: "failed", message: `clone.js exited ${r.status} for '${ctx.cloneTarget}'` };
      const docAbs = path.join(effectiveRoot, plan.outputDirRel, `${plan.slug}.clone.md`);
      if (!fs.existsSync(docAbs)) return { ok: false, status: "failed", message: `clone.js exited 0 but expected doc is missing: ${plan.docRel}` };
      intentFile = plan.docRel; mode = "clone";
      log(`clone doc written → ${plan.docRel}`);
    }
  } else if (ctx.intentFile) {
    const abs = path.isAbsolute(ctx.intentFile) ? ctx.intentFile : path.join(effectiveRoot, ctx.intentFile);
    if (!fs.existsSync(abs) && !dryRun) {
      return { ok: false, status: "failed", message: `--intent file not found: ${ctx.intentFile} (write the brief first, or pass --name/--what/--who)` };
    }
    intentFile = ctx.intentFile; mode = "brief";
    log(`accepting product brief at ${ctx.intentFile}`);
  } else if (ctx.name || ctx.what || ctx.who || (isExisting && !findExistingBrief(effectiveRoot, ctx.product || path.basename(effectiveRoot)) && !findExistingBrief(effectiveRoot, existing.detectProject(effectiveRoot).name))) {
    if (isExisting) detected = existing.detectProject(effectiveRoot);
    const slug = deriveSlug(effectiveRoot, ctx.name || ctx.product || (detected && detected.name) || path.basename(effectiveRoot)) || "app";
    const briefCtx = Object.assign({}, ctx, { repoRoot: effectiveRoot });
    intentFile = writeStructuredBrief(briefCtx, slug, detected); mode = isExisting && !(ctx.name || ctx.what || ctx.who) ? "drafted-from-project" : "structured";
    log(`captured intake → ${intentFile} (raw → intent; canon synthesizes the substance)`);
  } else {
    const reused = findExistingBrief(effectiveRoot, ctx.product) || (isExisting ? findExistingBrief(effectiveRoot, existing.detectProject(effectiveRoot).name) : null);
    if (reused) {
      intentFile = reused; mode = "brief-reuse";
      log(`reusing existing product brief at ${reused}`);
    } else {
      return {
        ok: false,
        status: "failed",
        message:
          "setup needs an intent source — pass --name/--what/--who (structured intake), or --clone <competitor>, or --intent <brief.md>. " +
          "setup is deterministic and never runs an interactive discussion.",
      };
    }
  }

  const runCheck = (ctx.args && ctx.args._runCheck) || defaultRunCheck;
  log("running /scan:install (incl. sprint probe)...");
  const pf = runCheck(effectiveRoot);
  if (pf.code !== 0) {
    return {
      ok: false,
      status: "failed",
      message: `install incomplete or not a MC repo (/scan:install exit ${pf.code}) — refusing to proceed. Run /mc:setup (or fix the gaps) first.`,
      data: { exit: pf.code, intentFile, platform },
    };
  }

  if (isExisting && !detected) detected = existing.detectProject(effectiveRoot);
  const given = stackFromCtx(ctx);
  const stack = Object.assign({}, given);
  if (detected) for (const k of Object.keys(stack)) stack[k] = given[k] || detected.stack.fields[k] || "";
  const data = { product: ctx.name || ctx.product || (detected && detected.name) || null, intentFile, platform, mode, repoRoot: effectiveRoot, slug: deriveSlug(effectiveRoot, ctx.product || ctx.name || (detected && detected.name)), stack, existingProject: isExisting };
  if (githubLine) data.githubLine = githubLine;
  if (detected) {
    data.detected = {
      name: detected.name,
      nameSource: detected.nameSource,
      description: detected.description,
      descriptionSource: detected.descriptionSource,
      stack: detected.stack.lines,
      commands: detected.commands,
      appCommands: detected.appCommands,
    };
  }
  return {
    ok: true,
    status: "done",
    message: `setup complete (intake mode=${mode}, platform=${platform}) → ${intentFile}${scaffoldNote}`,
    data,
  };
}

module.exports = { name: "setup", run, wouldCreate, defaultRunCheck, planClone, findExistingBrief, writeStructuredBrief, resolvePlatform, stackFromCtx, PLATFORMS, DEFAULT_PLATFORM, NATIVE_PLATFORMS };
