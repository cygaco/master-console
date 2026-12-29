#!/usr/bin/env node

"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { isDeepStrictEqual } = require("util");
const { outsideRoot } = require("./transaction");
const { decodeUtf8Strict } = require("./lib/merge-local");
const { writeViaTemp } = require("./lib/write-via-temp");
const {
  execHookEntry, checkClaudeCodeVersion, MIN_CLAUDE_CODE_VERSION, hookEntryIdentity, hookEntryText, isLegacyFrameworkEntry, toExecEntry, projectDirWarning,
} = require("../hooks/lib/hook-entry");

function claudeCodeVersionAllowsInstall({ out = (m) => console.log(m), err = (m) => console.error(m), run } = {}) {
  const v = checkClaudeCodeVersion({ run });
  if (v.ok === false) {
    err(v.message);
    return false;
  }
  if (!v.found) out("Could not read the Claude Code version. Hooks will not run on Claude Code older than " + MIN_CLAUDE_CODE_VERSION + " (the desktop app updates its own copy).");
  return true;
}

function refusedLink(root, abs, log) {
  const outside = outsideRoot(root, abs);
  if (!outside) return false;
  log("warn", `${outside} — not written through the link`);
  return true;
}

const PATHS_GENERATOR_OUTPUTS = [
  ".claude/paths.json",
  "scripts/hooks/lib/paths.generated.js",
  "scripts/path-lint.rules.generated.json",
  "schemas/paths.schema.json",
  "_requirements/03-architecture/PATH_KEYS.md",
];

function pathsGeneratorRefusals(root, buildScript) {
  const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
  let genRoot;
  let rootReal = null;
  try {
    genRoot = path.resolve(fs.realpathSync.native(path.dirname(buildScript)), "..", "..");
    rootReal = fs.realpathSync.native(root);
  } catch (e) {
    if (!genRoot) return [`${path.relative(root, buildScript).replace(/\\/g, "/")} cannot be checked (${e.code})`];
  }
  const base = rootReal && same(genRoot, rootReal) ? root : genRoot;
  return PATHS_GENERATOR_OUTPUTS.map((rel) => outsideRoot(root, path.join(base, rel))).filter(Boolean);
}

function pathsOutputRefusals(root) {
  return PATHS_GENERATOR_OUTPUTS.map((rel) => outsideRoot(root, path.join(root, rel))).filter(Boolean);
}

const SKELETON_DIRS = [
  "_requirements/_audits", "_requirements/_index", "_requirements/_shared",
  "_requirements/_standards", "_requirements/00-canonical",
  "_requirements/01-design-system", "_requirements/02-copy-system",
  "_requirements/03-architecture", "_requirements/04-features",
  "_requirements/05-operations", "_requirements/06-security",
  "_requirements/07-testing", "_requirements/08-automation",
  "_docs", "_docs/briefs", "_docs/clones",
];

function scaffoldProduct({ target, mcRoot, log }) {
  const TARGET = target;
  const MC = mcRoot;
  let installed = 0;

  const pathsFile = path.join(TARGET, ".claude/paths.json");
  const registryFile = path.join(TARGET, "framework", "paths.registry.json");
  let _registry = null;
  try {
    _registry = JSON.parse(fs.readFileSync(registryFile, "utf8"));
  } catch {
  }
  const _regEntries = _registry ? _registry.paths || _registry : null;
  const pathsRefused = refusedLink(TARGET, pathsFile, log);
  if (_regEntries) {
    const buildScript = path.join(MC, "scripts", "paths", "build.js");
    let built = false;
    const generatorRefused = !pathsRefused && fs.existsSync(buildScript) ? pathsOutputRefusals(TARGET) : [];
    for (const s of generatorRefused) {
      log("warn", `${s} — the paths generator was not run, so nothing is written through the link`);
    }
    if (!pathsRefused && generatorRefused.length === 0 && fs.existsSync(buildScript)) {
      const r = spawnSync(process.execPath, [buildScript, "--root", TARGET], { cwd: TARGET, encoding: "utf8" });
      if (r.status === 0) {
        built = true;
        log("ok", "Generated paths.json via scripts/paths/build.js (canonical generator)");
        installed++;
      } else {
        log("warn", `paths/build.js exited ${r.status} — inline fallback. stderr: ${(r.stderr || "").trim().slice(0, 200)}`);
      }
    }
    if (!built && !pathsRefused) {
      const flat = { $schema: "mc/paths/v5", version: 5 };
      for (const [key, entry] of Object.entries(_regEntries)) {
        if (entry && typeof entry === "object" && typeof entry.path === "string" && !entry.removedIn) {
          flat[key] = entry.path;
        }
      }
      if (!fs.existsSync(pathsFile)) {
        fs.writeFileSync(pathsFile, JSON.stringify(flat, null, 2) + "\n");
        log("ok", `Created paths.json (inline fallback, ${Object.keys(flat).length} keys)`);
        installed++;
      } else {
        const text = decodeUtf8Strict(fs.readFileSync(pathsFile));
        if (text === null) log("warn", ".claude/paths.json is not UTF-8 text — left as it is; missing keys were not added");
        const existing = text === null ? {} : JSON.parse(text);
        let added = 0;
        for (const [k, v] of Object.entries(text === null ? {} : flat)) {
          if (!(k in existing)) {
            existing[k] = v;
            added++;
          }
        }
        if (added > 0) {
          fs.writeFileSync(pathsFile, JSON.stringify(existing, null, 2) + "\n");
          log("ok", `Backfilled paths.json inline fallback (+${added} keys)`);
        }
      }
    }
    for (const entry of Object.values(_regEntries)) {
      if (entry && typeof entry === "object" && entry.kind === "dir" && typeof entry.path === "string") {
        if (refusedLink(TARGET, path.join(TARGET, entry.path), log)) continue;
        try {
          fs.mkdirSync(path.join(TARGET, entry.path), { recursive: true });
        } catch {
        }
      }
    }
  } else if (!pathsRefused && !fs.existsSync(pathsFile)) {
    const paths = {
      version: 3,
      events: ".claude/project/events",
      memory: ".claude/project/memory",
      reference: ".claude/project/reference",
      runtime: ".claude/runtime",
      agents: ".claude/agents",
      commands: ".claude/commands",
      manifest: ".claude/manifest.json",
      settings: ".claude/settings.json",
      eventsFile: ".claude/project/events/events.jsonl",
      learningsFile: ".claude/project/memory/learnings.jsonl",
    };
    fs.writeFileSync(pathsFile, JSON.stringify(paths, null, 2) + "\n");
    log("warn", "Created minimal paths.json (registry not found)");
    installed++;
  }

  let _skeletonNew = 0;
  for (const d of SKELETON_DIRS) {
    const abs = path.join(TARGET, d);
    if (refusedLink(TARGET, path.join(abs, ".gitkeep"), log)) continue;
    try {
      if (!fs.existsSync(abs)) _skeletonNew++;
      fs.mkdirSync(abs, { recursive: true });
      const keep = path.join(abs, ".gitkeep");
      if (!fs.existsSync(keep)) fs.writeFileSync(keep, "");
    } catch {
    }
  }
  log("ok", `Skeleton zones ensured (_requirements/*, _docs/; ${_skeletonNew} created this run)`);

  try {
    const { populateSeedProvenance } = require("./views/populate-seed-provenance");
    populateSeedProvenance({
      targetRoot: TARGET,
      mcRoot: MC,
      zones: SKELETON_DIRS,
      log,
    });
  } catch (err) {
    log("warn", `Seed-zone provenance skipped (${err.message}) — zones still seeded, markers missing`);
  }

  try {
    const rmGen = path.join(MC, "scripts", "mc", "generate-roadmap-scaffold.js");
    if (fs.existsSync(rmGen) && !refusedLink(TARGET, path.join(TARGET, "ROADMAP.md"), log)) {
      const r = spawnSync(process.execPath, [rmGen, TARGET], { encoding: "utf8" });
      if (r.status === 0) log("ok", "ROADMAP.md scaffold ensured");
      else log("warn", `ROADMAP scaffold skipped: ${(r.stderr || "").trim().slice(0, 80)}`);
    }
  } catch {
  }

  const projectMdFile = path.join(TARGET, "PROJECT.md");
  if (refusedLink(TARGET, projectMdFile, log)) {
  } else if (!fs.existsSync(projectMdFile)) {
    const projectMd = [
      `# ${path.basename(TARGET)} — Project Context`,
      "",
      "> Product-specific context for this project. For the framework instructions an",
      "> agent operates under, see [CLAUDE.md](CLAUDE.md). For the agent system router,",
      "> see [AGENTS.md](AGENTS.md). MC will never overwrite this file — it's yours.",
      "",
      "> **Founding brief:** see `_docs/briefs/` — the brief this product was scaffolded from (if one was provided).",
      "",
      "## Product",
      "",
      "_What is this product? One or two sentences: what it does and who it's for._",
      "",
      "## Stack",
      "",
      "_Languages, frameworks, key dependencies, hosting / deployment target._",
      "",
      "## Goals",
      "",
      "_What does success look like? Near-term objectives and the bar for \"done\"._",
      "",
      "## JTBD",
      "",
      "_Jobs To Be Done — the concrete jobs a user hires this product to do._",
      "",
    ].join("\n");
    fs.writeFileSync(projectMdFile, projectMd + "\n");
    log("ok", "Created PROJECT.md template (fill in Product/Stack/Goals/JTBD)");
    installed++;
  } else {
    log("ok", "PROJECT.md already present — leaving it alone");
  }

  try {
    const mapsDir = path.join(TARGET, ".claude", "project", "maps");
    const mapsReadme = path.join(mapsDir, "README.md");
    const mapsRefused = refusedLink(TARGET, mapsReadme, log);
    if (!mapsRefused) fs.mkdirSync(mapsDir, { recursive: true });
    if (mapsRefused) {
    } else if (!fs.existsSync(mapsReadme)) {
      const readme = [
        "# Project Maps",
        "",
        "> **These maps are not yours yet.** A fresh MC install ships the",
        "> framework's OWN canonical relationship maps (skills, hooks, tools, memory,",
        "> systems, enforcements, architecture) as placeholders in this directory.",
        "> They describe MC itself — not this product.",
        "",
        "## Generate maps for THIS product",
        "",
        "Open the project in Claude Code and run:",
        "",
        "```",
        "/maps:all",
        "```",
        "",
        "That regenerates every map by walking THIS project's `.claude/` and source",
        "tree (no LLM synthesis — deterministic file walks), replacing the shipped",
        "MC placeholders with your real inventory.",
        "",
        "Until you do, treat any pre-existing `*.jsonl` / `*.md` / `inventory-*.json`",
        "in this directory as framework defaults, not project truth.",
        "",
      ].join("\n");
      fs.writeFileSync(mapsReadme, readme + "\n");
      log("ok", "Wrote maps/README.md nudge (run /maps:all to generate product maps)");
      installed++;
    } else {
      log("ok", "maps/README.md already present — leaving it alone");
    }
  } catch {
  }

  try {
    const runtimeDir = path.join(TARGET, ".claude", "runtime");
    const runtimePkg = path.join(runtimeDir, "package.json");
    const runtimeRefused = refusedLink(TARGET, runtimePkg, log);
    if (!runtimeRefused) fs.mkdirSync(runtimeDir, { recursive: true });
    if (runtimeRefused) {
    } else if (!fs.existsSync(runtimePkg)) {
      fs.writeFileSync(
        runtimePkg,
        JSON.stringify({ type: "commonjs" }, null, 2) + "\n",
      );
      log("ok", 'Wrote .claude/runtime/package.json ({"type":"commonjs"} — insulates runtime .js helpers from ESM product roots)');
      installed++;
    } else {
      log("ok", ".claude/runtime/package.json already present — leaving it alone");
    }
  } catch {
  }

  try {
    const scriptsDir = path.join(TARGET, "scripts");
    if (fs.existsSync(scriptsDir)) {
      const scriptsPkg = path.join(scriptsDir, "package.json");
      if (!fs.existsSync(scriptsPkg) && !refusedLink(TARGET, scriptsPkg, log)) {
        fs.writeFileSync(
          scriptsPkg,
          JSON.stringify({ type: "commonjs" }, null, 2) + "\n",
        );
        log("ok", 'Wrote scripts/package.json ({"type":"commonjs"} — insulates framework scripts+hooks from ESM product roots)');
        installed++;
      }
    }
  } catch {
  }

  return { installedDelta: installed };
}

function populateMcMirror({ target, mcRoot, shipManifest, log, HEADER = "", RESET = "", priorInstallRecord, evidenceRecord }) {
  const TARGET = target;
  const MC = mcRoot;
  let installed = 0;
  let mirrorWriteFailures = [];
  let adopted = [];

  {
    console.log(`\n${HEADER}  FRAMEWORK SOURCE MIRROR (_mc/)${RESET}`);
    const populateScript = path.join(
      MC,
      "scripts",
      "mc",
      "views",
      "populate-source.js",
    );
    try {
      const { populateSource, describeKept, describeAdopted } = require(populateScript);
      const pr = populateSource({
        targetRoot: TARGET,
        mcRoot: MC,
        shipManifest,
        priorInstallRecord,
        evidenceRecord,
      });
      mirrorWriteFailures = pr.writeFailed || [];
      if (!pr.ok && pr.code === 2) {
        log("warn", `_mc/ mirror skipped: ${pr.error}`);
      } else {
        log(
          "ok",
          `_mc/ source mirror: ${pr.copied.length} copied, ${pr.unchanged.length} unchanged (${pr.mirroredCount} view files mirrored)`,
        );
        installed += pr.copied.length;
        adopted = pr.adopted || [];
        for (const a of adopted) {
          log("ok", `_mc/ mirror: ${describeAdopted(a)}`);
        }
        for (const k of pr.kept || []) {
          const line =
            typeof describeKept === "function"
              ? describeKept(k)
              : `kept ${k.mirror}: not part of this version, left in place (${k.reason})`;
          log("warn", `_mc/ mirror: ${line}`);
        }
        for (const x of pr.refused || []) {
          log("warn", `_mc/ mirror: ${x.reason}`);
        }
        if (pr.missingSource.length > 0) {
          log(
            "warn",
            `_mc/ mirror: ${pr.missingSource.length} source(s) declared by manifest but missing in clone (first 3): ${pr.missingSource
              .slice(0, 3)
              .map((m) => m.src)
              .join(", ")}`,
          );
        }
        if (pr.failed.length > 0) {
          log(
            "warn",
            `_mc/ mirror: ${pr.failed.length} copy failure(s) (first 3): ${pr.failed
              .slice(0, 3)
              .map((f) => `${f.mirror} (${f.reason})`)
              .join("; ")}`,
          );
        }
      }
    } catch (err) {
      log("warn", `_mc/ mirror failed (${err.message}) — install continues; regenerate.js stays inert until re-run`);
    }
  }

  return { installedDelta: installed, mirrorWriteFailures, adopted };
}

function keepIfOnlyStampChanged(file, before, stampKey, root, log) {
  if (before === null) return false;
  if (refusedLink(root, file, log)) return false;
  try {
    const stamp = new RegExp("^[ \\t]*\"" + stampKey + "\":.*$", "m");
    const now = fs.readFileSync(file, "utf8");
    if (now !== before && now.replace(stamp, "") === before.replace(stamp, "")) {
      fs.writeFileSync(file, before);
      return true;
    }
  } catch {
  }
  return false;
}

function readTextOrNull(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function regenerateMcManifest({ target, mcRoot, release, log }) {
  const mcZone = path.join(target, "_mc");
  if (!fs.existsSync(mcZone)) {
    log("info", "_mc/ not present — skipping manifest regeneration (legacy install layout)");
    return { ok: false, skipped: true, status: null, stderr: "" };
  }
  const buildScript = path.join(mcRoot, "scripts/mc/manifest/build.js");
  if (!fs.existsSync(buildScript)) {
    log("warn", `manifest build.js not found at ${buildScript} — _mc/MANIFEST.json not regenerated`);
    return { ok: false, skipped: true, status: null, stderr: "" };
  }
  const mirrorManifest = path.join(target, "_mc", "MANIFEST.json");
  const mirrorBefore = readTextOrNull(mirrorManifest);
  const res = spawnSync(
    process.execPath,
    [buildScript, "--root", target, "--source-prefix", "_mc", ...(release ? ["--mc-version", release] : [])],
    { encoding: "utf8" },
  );
  if (res.status === 0) keepIfOnlyStampChanged(mirrorManifest, mirrorBefore, "generatedAt", target, log);
  if (res.status !== 0) {
    log("warn", `manifest build.js exited ${res.status} — _mc/MANIFEST.json may be missing/stale. stderr: ${(res.stderr || "").trim().slice(0, 200)}`);
    return { ok: false, skipped: false, status: res.status, stderr: res.stderr || "" };
  }
  log("ok", "_mc/MANIFEST.json regenerated (--source-prefix _mc)");
  return { ok: true, skipped: false, status: 0, stderr: "" };
}

function resolveMcVersion(override) {
  if (override && typeof override === "string") return override;
  try {
    const vj = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, "..", "..", "version.json"), "utf8"),
    );
    if (vj && typeof vj.version === "string" && vj.version) return vj.version;
  } catch {
  }
  return "0.0.0";
}

const SHIPPED_PROVIDER_DEFAULTS = Object.freeze({
  claude: Object.freeze({ default_model: "sonnet" }),
  openai: Object.freeze({ default_model: "gpt-6.2-sol" }),
  antigravity: Object.freeze({
    default_model: "gemini-4-neon-high",
    syntax: "agy --model {model} --print-timeout 600s -p",
  }),
});

const PROJECT_CHECKS_ON_COMMAND = "node scripts/bootstrap/spinup-orchestrate.js health --in-place --project-checks yes";
const PROJECT_CHECKS_STAMP = "projectChecksInstallId";

function settleProjectChecks(manifestFile, update, log) {
  try {
    const raw = decodeUtf8Strict(fs.readFileSync(manifestFile));
    if (raw === null) {
      log("warn", ".claude/manifest.json is not UTF-8 text; project checks could not be set off, nothing was written");
      return { ok: false, changed: false };
    }
    const { setMcBoolean, removeMcKey } = require("./json-text-edit");
    let on = false;
    if (update) {
      const man = JSON.parse(raw.replace(/^﻿/, ""));
      const mc = man && man.mc;
      on = mc === undefined || (!!mc && typeof mc === "object" && !Array.isArray(mc) &&
        (!Object.prototype.hasOwnProperty.call(mc, "projectChecks") || mc.projectChecks === true));
      if (!on) return { ok: true, changed: false };
    }
    let next = setMcBoolean(raw, "projectChecks", false);
    if (next !== null) next = removeMcKey(next, PROJECT_CHECKS_STAMP);
    if (next === null) {
      log("warn", ".claude/manifest.json: project checks could not be set off, nothing was written (its settings are not in the expected shape)");
      return { ok: false, changed: false };
    }
    if (next !== raw) writeViaTemp(manifestFile, Buffer.from(next, "utf8"));
    if (update) {
      log("ok", `Project checks are off after an update. To turn them back on, run in this folder: ${PROJECT_CHECKS_ON_COMMAND}`);
    }
    return { ok: true, changed: next !== raw };
  } catch (e) {
    log("warn", `.claude/manifest.json: project checks could not be set off, nothing was written (${e.message})`);
    return { ok: false, changed: false };
  }
}

function writeProductManifest({ target, interview = {}, stack = "unknown", framework = "unknown", mcVersion, log, update }) {
  const TARGET = target;
  let installed = 0;
  let projectChecksNotOff = false;
  const sayOff = () => log("ok", `Project checks are off: this project's own lint, type and format programs do not run after edits. To turn them on, run in this folder: ${PROJECT_CHECKS_ON_COMMAND}`);

  const manifestFile = path.join(TARGET, ".claude/manifest.json");
  if (refusedLink(TARGET, manifestFile, log)) return { installedDelta: 0 };
  if (!fs.existsSync(manifestFile)) {
    const projectName = interview.projectName || path.basename(TARGET);
    const manifest = {
      $schema: "mc/manifest/v1",
      project: {
        name: projectName,
        slug: projectName.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        description: interview.pitch || "",
        techStack: [stack],
        framework: framework,
      },
      git: {
        mainBranch: interview.mainBranch,
      },
      mc: {
        version: resolveMcVersion(mcVersion),
        installed: true,
        source: interview.mcSource,
        features: ["agents", "hooks", "skills", "memory", "maps", "events"],
        securityClaudeOnlyFallback: true,
        sessionClipboard: false,
        projectChecks: false,
      },
      agents: {
        team: {
          name: "alex",
          identity: "Alex",
          members: {
            alpha: { symbol: "α", role: "orchestrator" },
            beta: { symbol: "β", role: "judgment" },
            gamma: { symbol: "γ", role: "adhoc builder" },
            delta: { symbol: "δ", role: "oneshot builder" },
          },
        },
        modes: (() => {
          const { shownIds, nameOf } = require("../hooks/lib/mode-lifecycle");
          return shownIds().map((id) => nameOf(id));
        })(),
        build: [
          "builder",
          "evaluator",
          "compliance",
          "auditor",
          "qa",
          "redteam",
          "fixer",
        ],
      },
      source_dirs: stack === "node" ? ["src/"] : [],
      build: { features: [], phases: [] },
      providers: {
        claude: {
          cli: "claude",
          default_model: SHIPPED_PROVIDER_DEFAULTS.claude.default_model,
          invocation: "native",
        },
        openai: {
          cli: "codex",
          default_model: SHIPPED_PROVIDER_DEFAULTS.openai.default_model,
          fallback: "claude",
          syntax: "codex exec --sandbox workspace-write -m {model} -",
        },
        antigravity: {
          cli: "agy",
          default_model: SHIPPED_PROVIDER_DEFAULTS.antigravity.default_model,
          fallback: "openai",
          syntax: SHIPPED_PROVIDER_DEFAULTS.antigravity.syntax,
        },
      },
      agentProviders: {},
      buildCommands: {},
      fileOwnership: { foundation: [] },
    };

    if (fs.existsSync(path.join(TARGET, "package.json"))) {
      try {
        const pkg = JSON.parse(
          fs.readFileSync(path.join(TARGET, "package.json"), "utf8"),
        );
        const scripts = pkg.scripts || {};
        if (scripts.build) manifest.buildCommands.build = "npm run build";
        if (scripts.test) manifest.buildCommands.test = "npm run test";
        if (scripts.lint) manifest.buildCommands.lint = "npm run lint";
      } catch {
      }
    }

    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
    log("ok", `Created manifest.json for "${projectName}"`);
    installed++;
    if (!update) sayOff();
  } else {
    const checks = settleProjectChecks(manifestFile, update, log);
    if (checks.changed) installed++;
    if (checks.ok && !update) sayOff();
    if (!checks.ok) {
      projectChecksNotOff = true;
      log("warn", "manifest.json restamp skipped: project checks could not be set off in it, so it is left as it is");
    } else try {
      const text = decodeUtf8Strict(fs.readFileSync(manifestFile));
      if (text === null) throw new Error(".claude/manifest.json is not UTF-8 text; left as it is");
      const existing = JSON.parse(text);
      const want = resolveMcVersion(mcVersion);
      if (
        existing &&
        existing.mc &&
        typeof existing.mc === "object" &&
        existing.mc.version !== want
      ) {
        existing.mc.version = want;
        writeViaTemp(manifestFile, Buffer.from(JSON.stringify(existing, null, 2) + "\n", "utf8"));
        log("ok", `Restamped manifest.json mc.version → ${want}`);
        installed++;
      }
    } catch (e) {
      log("warn", `manifest.json restamp skipped (${e.message})`);
    }
  }

  return { installedDelta: installed, projectChecksNotOff };
}

function writeAgentStore({ target, log }) {
  const TARGET = target;
  let installed = 0;

  const storeFile = path.join(TARGET, ".claude/agents/store.json");
  if (!fs.existsSync(storeFile)) {
    const store = {
      features: {},
      tasks: [],
      bugDataset: [],
      conflictDataset: [],
      cycle: 0,
      circuitBreaker: "closed",
      consecutiveFailures: 0,
      totalFailures: 0,
      lastCooldownMs: 0,
      evolution: [],
      heartbeat: {
        cycle: 0,
        phase: 0,
        feature: "",
        agent: "",
        status: "idle",
        cycleStep: null,
        workstream: null,
        timestamp: new Date().toISOString(),
      },
      compliance: {
        command: "codex",
        fallback: "claude",
        model: "gpt-5.6-sol",
        syntax: "codex exec --model gpt-5.6-sol",
        note: "Deprecated — use manifest.providers + manifest.agentProviders instead. Kept for backwards compat.",
      },
      snapshots: { features: {}, interfaces: {}, datasets: {} },
      knownStubs: [],
      points: { configs: {} },
      runLog: { runId: null, startedAt: null, entries: [], finalStatus: null },
      sharedFiles: {},
    };
    if (refusedLink(TARGET, storeFile, log)) return { installedDelta: installed };
    fs.mkdirSync(path.dirname(storeFile), { recursive: true });
    fs.writeFileSync(storeFile, JSON.stringify(store, null, 2) + "\n");
    log("ok", "Created store.json (build system state)");
    installed++;
  }

  return { installedDelta: installed };
}

function readExistingSettings(file) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (err) {
    if (err.code === "ENOENT") return { settings: {} };
    return { why: `could not be read (${err.code || "unknown error"})` };
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { why: "is not UTF-8 text" };
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    const parseError = err.message
      .replace(/, (\.\.\.)?".*"(\.\.\.)? is not valid JSON$/s, "")
      .replace(/[\u0000-\u001f]+/g, " ");
    return { why: `is not valid JSON (${parseError})` };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { why: "is not valid JSON (it does not hold an object)" };
  }
  return { settings: value };
}

function ownSettingsNote(target) {
  return fs.existsSync(path.join(target, "_mc/settings/defaults.json"))
    ? " settings.json is rebuilt from _mc/settings/defaults.json and .claude/settings.local.json, so settings of your own belong in .claude/settings.local.json."
    : "";
}

function snapshotSettingsForCarry(target) {
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "mc-settings-own-"));
  const take = (rel, name) => {
    const src = path.join(target, rel);
    try {
      if (!fs.statSync(src).isFile()) return null;
      const dst = path.join(dir, name);
      fs.copyFileSync(src, dst);
      return dst;
    } catch {
      return null;
    }
  };
  return {
    ownFrom: take(".claude/settings.json", "settings.json"),
    priorDefaults: take("_mc/settings/defaults.json", "defaults.json"),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function shippedAllow(mcRoot) {
  try {
    const text = fs.readFileSync(path.join(mcRoot, "_mc/settings/defaults.json"), "utf8");
    const { allow } = JSON.parse(text).permissions;
    if (Array.isArray(allow)) return allow;
  } catch {
  }
  return require("./permissions/sets.js").askFirstAllow();
}

function writeProductSettings({ target, mcRoot, hookTools = {}, log, HEADER = "", RESET = "", carry, warned = new Set(), updateLocalHooks = false }) {
  const TARGET = target;
  const MC = mcRoot;
  let installed = 0;

  console.log(`\n${HEADER}  CONFIGURING HOOKS${RESET}`);

  const settingsFile = path.join(TARGET, ".claude/settings.json");
  if (refusedLink(TARGET, settingsFile, log)) return { installedDelta: 0 };
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  const { settings, why } = readExistingSettings(settingsFile);
  if (why) {
    const note = ownSettingsNote(TARGET);
    log("warn", `.claude/settings.json ${why}; left as it is, the hooks in it were not updated${note && `.${note}`}`);
    return { installedDelta: 0, settingsLeft: [".claude/settings.json"], settingsWhy: `.claude/settings.json ${why}` };
  }

  const snap = carry || snapshotSettingsForCarry(TARGET);

  if (!settings.env) settings.env = {};
  if (!settings.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS) {
    settings.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS = "1";
  }

  if (!settings.permissions) settings.permissions = {};
  if (!settings.permissions.allow) settings.permissions.allow = [];
  const requiredPerms = shippedAllow(MC);
  for (const perm of requiredPerms) {
    if (!settings.permissions.allow.includes(perm)) {
      settings.permissions.allow.push(perm);
    }
  }

  if (!settings.hooks) settings.hooks = {};

  const cmd = (script) => execHookEntry("scripts/hooks/" + script);

  const sessionStopEntry = [
    {
      matcher: "",
      hooks: [cmd("session-stop.js")],
    },
  ];

  const hookConfig = {
    SessionStart: [
      {
        matcher: "",
        hooks: [cmd("session-start.js"), cmd("vibe-brief.js")],
      },
    ],
    UserPromptSubmit: [
      {
        matcher: "",
        hooks: [cmd("prompt-logger.js")],
      },
    ],
    PreToolUse: [
      {
        matcher: "Bash",
        hooks: [
          cmd("merge-guard.js"),
          cmd("memory-guard.js"),
          cmd("framework-manifest-guard.js"),
        ],
      },
      {
        matcher: "PowerShell",
        hooks: [
          cmd("merge-guard.js"),
          cmd("memory-guard.js"),
          cmd("framework-manifest-guard.js"),
        ],
      },
      {
        matcher: "Edit|Write",
        hooks: [
          cmd("secret-guard.js"),
          cmd("foundation-guard.js"),
          cmd("ownership-guard.js"),
          cmd("memory-guard.js"),
          cmd("store-validator.js"),
          cmd("path-guard.js"),
        ],
      },
      {
        matcher: "Agent",
        hooks: [cmd("team-guard.js")],
      },
    ],
    PostToolUse: [
      {
        matcher: "",
        hooks: [cmd("session-tracker.js")],
      },
      {
        matcher: "Edit|Write",
        hooks: [
          cmd("format.js"),
          cmd("typecheck.js"),
          cmd("lint.js"),
          cmd("edit-watcher.js"),
          cmd("systems-sync.js"),
          cmd("learning-validator.js"),
          cmd("ui-lint.js"),
        ],
      },
    ],
    PostCompact: [
      {
        matcher: "",
        hooks: [cmd("compact-saver.js")],
      },
    ],
    Stop: sessionStopEntry,
    SessionEnd: sessionStopEntry,
    StopFailure: sessionStopEntry,
  };

  function mcScriptPath(entry) {
    return entry && typeof entry === "object" && !Array.isArray(entry) && entry.command ? hookEntryIdentity(entry) : null;
  }

  function mergeEventHooks(existing, incoming) {
    const result = Array.isArray(existing) ? [...existing] : [];

    for (const b of result) {
      if (!b || !Array.isArray(b.hooks)) continue;
      const next = [];
      for (const h of b.hooks) {
        let e = h;
        if (isLegacyFrameworkEntry(h)) {
          e = toExecEntry(h);
          const script = e.args[0].slice(e.args[0].indexOf("/") + 1);
          const same = (o) => isDeepStrictEqual(o, e);
          if (next.some(same) || b.hooks.some((o) => o !== h && !isLegacyFrameworkEntry(o) && same(o))) {
            hookNotes.push("updated an earlier framework hook: " + script + " (a duplicate was removed)");
            continue;
          }
          const sameIdentity = (o) => o && typeof o === "object" && o.command && hookEntryIdentity(o) === hookEntryIdentity(e);
          if (next.some(sameIdentity) || b.hooks.some((o) => o !== h && !isLegacyFrameworkEntry(o) && sameIdentity(o))) {
            hookNotes.push("updated an earlier framework hook: " + script + " (kept: it differs from another entry for the same script)");
            next.push(e);
            continue;
          }
          hookNotes.push("updated an earlier framework hook: " + script);
        }
        next.push(e);
      }
      b.hooks = next;
    }

    for (const block of incoming) {
      const match = result.find(
        (b) => b && (b.matcher || "") === (block.matcher || ""),
      );
      if (match) {
        match.hooks = match.hooks || [];
        const existingCmds = new Set(match.hooks.map(mcScriptPath));
        for (const entry of block.hooks) {
          if (!existingCmds.has(mcScriptPath(entry))) {
            match.hooks.push(entry);
          }
        }
      } else {
        result.push(block);
      }
    }
    return result;
  }

  const hookNotes = [];

  for (const [event, incomingBlocks] of Object.entries(hookConfig)) {
    const before = JSON.stringify(settings.hooks[event] || []);
    settings.hooks[event] = mergeEventHooks(
      settings.hooks[event],
      incomingBlocks,
    );
    const after = JSON.stringify(settings.hooks[event]);
    if (before === after) {
      log("ok", `${event}: MC hooks already registered (no-op, idempotent)`);
    } else if (before === "[]") {
      log("ok", `Registered MC hooks for ${event}`);
      installed++;
    } else {
      log(
        "ok",
        `Merged MC hooks into existing ${event} (user hooks preserved)`,
      );
      installed++;
    }
  }

  for (const n of [...new Set(hookNotes)]) log("ok", n);
  for (const blocks of Object.values(settings.hooks)) {
    for (const b of Array.isArray(blocks) ? blocks : []) {
      for (const h of b && Array.isArray(b.hooks) ? b.hooks : []) {
        const w = projectDirWarning(h);
        const t = hookEntryText(h);
        if (w && !warned.has(t)) { warned.add(t); log("warn", `hook ${t} ${w}`); }
      }
    }
  }

  const missing = [];
  if (!hookTools.prettier) missing.push("prettier");
  if (!hookTools.tsc) missing.push("tsc (TypeScript)");
  if (!hookTools.eslint) missing.push("eslint");
  if (!fs.existsSync(path.join(TARGET, "_requirements/01-design-system")))
    missing.push("design-system docs (for ui-lint)");
  if (missing.length > 0) {
    log(
      "info",
      `All hooks wired. Tool(s) missing: ${missing.join(", ")} — related hooks self-skip until installed; no action needed.`,
    );
  }

  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + "\n");

  const settingsDefaultsFile = path.join(TARGET, "_mc/settings/defaults.json");
  const settingsLocalPath = path.join(TARGET, ".claude/settings.local.json");
  if (fs.existsSync(settingsDefaultsFile) && !refusedLink(TARGET, settingsLocalPath, log)) {
    const compileScript = path.join(MC, "scripts/mc/settings/compile.js");
    if (fs.existsSync(compileScript)) {
      const settingsLocalFile = path.join(TARGET, ".claude/settings.local.json");
      const compileArgs = [
        compileScript,
        "--defaults", settingsDefaultsFile,
        "--out", settingsFile,
        "--json",
      ];
      if (updateLocalHooks) compileArgs.push("--update-local-hooks");
      compileArgs.push("--local", settingsLocalFile);
      if (snap.ownFrom) compileArgs.push("--own-from", snap.ownFrom);
      else compileArgs.push("--no-carry");
      if (snap.priorDefaults) compileArgs.push("--prior-defaults", snap.priorDefaults);
      try {
        const cr = spawnSync(process.execPath, compileArgs, { encoding: "utf8" });
        let res = null;
        try {
          res = JSON.parse(cr.stdout);
        } catch {
        }
        if (cr.status === 0) {
          if (snap.ownFrom) keepIfOnlyStampChanged(settingsFile, readTextOrNull(snap.ownFrom), "_compiledAt", TARGET, log);
          log("ok", `Compiled .claude/settings.json from _mc/settings/defaults.json + settings.local.json`);
          for (const line of (res && res.report && res.report.lines) || []) log("info", line);
        } else if (cr.status === 3 && res && typeof res.error === "string") {
          const rel = ".claude/settings.local.json";
          const named = res.error.split(settingsLocalFile).join(rel).split(String.fromCharCode(10))[0];
          log("warn", named);
          if (!carry) snap.cleanup();
          return { installedDelta: installed, settingsLeft: [rel], settingsWhy: named };
        } else {
          log("warn", `compile.js exited ${cr.status} — kept inlined settings.json. stderr: ${(cr.stderr || "").slice(0, 200)}`);
        }
      } catch (err) {
        log("warn", `compile.js spawn failed: ${err.message} — kept inlined settings.json`);
      }
    }
  }

  if (!carry) snap.cleanup();
  return { installedDelta: installed };
}

const FRAMEWORK_BLOCK_START = "<!-- >>> Master Console framework (managed, do not edit) >>> -->";
const FRAMEWORK_BLOCK_END = "<!-- <<< Master Console framework <<< -->";
const FRAMEWORK_DOC_FILES = ["CLAUDE.md", "AGENTS.md", "AGENT-STRUCTURE.md", "ANTIGRAVITY.md", "CODEX.md"];

function planFrameworkDoc({ target, mcRoot, name }) {
  const srcFile = path.join(mcRoot, name);
  const dest = path.join(target, name);
  let src;
  try {
    src = fs.readFileSync(srcFile, "utf8");
  } catch {
    return { name, action: "no-source" };
  }
  src = src.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
  const firstLine = src.split("\n")[0].trim();
  const left = (why) => ({ name, action: "left", why, copies: 0 });
  const outside = outsideRoot(target, dest);
  if (outside) return left(outside);
  let bytes = null;
  try {
    bytes = fs.readFileSync(dest);
  } catch (e) {
    if (e.code !== "ENOENT") {
      return left(e.code === "EISDIR" ? "it is a folder, not a file" : "it could not be read (" + (e.code || "unknown error") + ")");
    }
  }
  const block = (eol) => (FRAMEWORK_BLOCK_START + "\n" + src + "\n" + FRAMEWORK_BLOCK_END).replace(/\n/g, eol);
  if (bytes === null) return { name, action: "create", content: block("\n") + "\n", copies: 0 };
  const decoded = bytes.includes(0) ? null : decodeUtf8Strict(bytes);
  if (decoded === null) return left("it is not UTF-8 text");
  const bom = decoded.charCodeAt(0) === 0xfeff ? "\uFEFF" : "";
  const current = decoded.slice(bom.length);
  const eol = current.includes("\r\n") ? "\r\n" : "\n";
  const starts = [];
  const ends = [];
  let pos = 0;
  for (const line of current.split("\n")) {
    const text = line.replace(/\r$/, "");
    if (text.trim() === FRAMEWORK_BLOCK_START) starts.push({ from: pos, to: pos + text.length });
    else if (text.trim() === FRAMEWORK_BLOCK_END) ends.push({ from: pos, to: pos + text.length });
    pos += line.length + 1;
  }
  if (starts.length === 0 && ends.length === 0) {
    if (firstLine && current.split(/\r?\n/).some((l) => l.trim() === firstLine)) {
      return { name, action: "legacy", copies: 0 };
    }
    const sep = current === "" ? "" : current.endsWith("\n") ? eol : eol + eol;
    return { name, action: "append", content: bom + current + sep + block(eol) + eol, copies: 0 };
  }
  if (starts.length > 1) return left("the framework start marker is there " + starts.length + " times");
  if (ends.length > 1) return left("the framework end marker is there " + ends.length + " times");
  if (starts.length === 0) return left("the framework end marker has no start marker");
  if (ends.length === 0) return left("the framework start marker has no end marker after it");
  if (ends[0].from < starts[0].from) return left("the framework end marker comes before the start marker");
  const next = bom + current.slice(0, starts[0].from) + block(eol) + current.slice(ends[0].to);
  return next === decoded ? { name, action: "same", copies: 1 } : { name, action: "update", content: next, copies: 1 };
}

function frameworkDocsToChange({ target, mcRoot }) {
  return FRAMEWORK_DOC_FILES.map((name) => planFrameworkDoc({ target, mcRoot, name })).filter(
    (p) => p.action === "append" || p.action === "update",
  );
}

function installFrameworkDocs({ target, mcRoot, log, skip }) {
  let installed = 0;
  const kept = [];
  const current = [];
  let leftCount = 0;
  for (const name of FRAMEWORK_DOC_FILES) {
    if (skip && skip.includes(name)) continue;
    const plan = planFrameworkDoc({ target, mcRoot, name });
    if (plan.action === "no-source") continue;
    if (plan.action === "left") {
      leftCount++;
      log("warn", `${name}: left as it is, ${plan.why}`);
      continue;
    }
    if (plan.action === "legacy") {
      kept.push(name);
      continue;
    }
    if (plan.action === "same") {
      current.push(name);
      continue;
    }
    fs.writeFileSync(path.join(target, name), plan.content);
    installed++;
    if (plan.action === "create") log("ok", `Created ${name} with the framework text`);
    else if (plan.action === "append") {
      log("ok", `Added the framework text below your own text in ${name}`);
      log("info", `Revert: copy .mc-backup/<time>/${name} back over ${name}`);
    } else log("ok", `Refreshed the framework text in ${name}`);
  }
  for (const name of kept) {
    log("info", `${name}: framework text already present (older install), left as it is`);
  }
  if (current.length > 0 && installed === 0 && kept.length === 0 && leftCount === 0) {
    log("ok", "Framework docs are up to date");
  }
  return { installedDelta: installed };
}

function regenerateFrameworkManifest({ target, mcRoot, log }) {
  const script = path.join(mcRoot, "scripts", "generate-framework-manifest.js");
  if (!fs.existsSync(script)) {
    log("warn", "framework manifest not written: this install source has no generate-framework-manifest.js");
    return { ok: false };
  }
  if (refusedLink(target, path.join(target, ".claude", "framework-manifest.json"), log)) return { ok: false };
  try {
    const r = spawnSync(process.execPath, [script, "--root", target], {
      cwd: target,
      env: { ...process.env, CLAUDE_PROJECT_DIR: target },
      encoding: "utf8",
      timeout: 120000,
      windowsHide: true,
    });
    if (r.error || r.status !== 0) {
      log("warn", `framework manifest not written (generator exited ${r.status === null ? "without a status" : r.status})`);
      return { ok: false };
    }
    log("ok", "Wrote .claude/framework-manifest.json");
    return { ok: true };
  } catch (err) {
    log("warn", `framework manifest not written: ${err.message}`);
    return { ok: false };
  }
}

module.exports = {
  claudeCodeVersionAllowsInstall,
  refusedLink,
  FRAMEWORK_BLOCK_START,
  FRAMEWORK_BLOCK_END,
  FRAMEWORK_DOC_FILES,
  planFrameworkDoc,
  frameworkDocsToChange,
  installFrameworkDocs,
  regenerateFrameworkManifest,
  snapshotSettingsForCarry,
  SKELETON_DIRS,
  PATHS_GENERATOR_OUTPUTS,
  pathsGeneratorRefusals,
  pathsOutputRefusals,
  scaffoldProduct,
  populateMcMirror,
  regenerateMcManifest,
  writeProductManifest,
  SHIPPED_PROVIDER_DEFAULTS,
  writeAgentStore,
  writeProductSettings,
  ownSettingsNote,
};

if (require.main === module) {
  const argv = process.argv.slice(2);
  let targetArg = null;
  let mcRootArg = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--mc-root") {
      mcRootArg = argv[++i];
    } else if (a.startsWith("--mc-root=")) {
      mcRootArg = a.slice("--mc-root=".length);
    } else if (!targetArg && !a.startsWith("--")) {
      targetArg = a;
    }
  }
  if (!targetArg) {
    process.stderr.write(
      "usage: node scripts/mc/scaffold-core.js <target-dir> [--mc-root <canonical-clone>]\n",
    );
    process.exit(2);
  }
  const target = path.resolve(targetArg);
  if (!fs.existsSync(target)) {
    process.stderr.write(`target directory does not exist: ${target}\n`);
    process.exit(2);
  }
  const mcRoot = mcRootArg
    ? path.resolve(mcRootArg)
    : path.resolve(__dirname, "..", "..");
  {
    const lines = require("./lib/install-preexisting").gateLines({ target, mcRoot, verbose: argv.includes("--verbose") });
    if (lines) {
      for (const l of lines) process.stdout.write(`${l}\n`);
      process.exit(2);
    }
  }
  if (!claudeCodeVersionAllowsInstall()) process.exit(1);

  const TAG = { ok: "[ ok ]", warn: "[warn]", fail: "[fail]", info: "[info]" };
  const log = (status, msg, detail) => {
    process.stdout.write(`${TAG[status] || "[info]"} ${msg}\n`);
    if (detail) process.stdout.write(`       ${detail}\n`);
  };

  let stack = "unknown";
  let framework = "unknown";
  if (fs.existsSync(path.join(target, "package.json"))) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8"));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps.next) { stack = "node"; framework = "next.js"; }
      else if (deps.react) { stack = "node"; framework = "react"; }
      else if (deps.express) { stack = "node"; framework = "express"; }
      else if (deps.vue) { stack = "node"; framework = "vue"; }
      else { stack = "node"; framework = "node.js"; }
    } catch {
      stack = "node";
    }
  } else if (fs.existsSync(path.join(target, "requirements.txt"))) {
    stack = "python"; framework = "python";
  } else if (fs.existsSync(path.join(target, "go.mod"))) {
    stack = "go"; framework = "go";
  } else if (fs.existsSync(path.join(target, "Cargo.toml"))) {
    stack = "rust"; framework = "rust";
  }

  log("info", `scaffold-core: target=${target}`);
  log("info", `scaffold-core: mcRoot=${mcRoot}`);

  let total = 0;
  let cleanupCarry = () => {};
  try {
    total += scaffoldProduct({ target, mcRoot, log }).installedDelta;

    total += writeProductManifest({ target, interview: {}, stack, framework, log }).installedDelta;
    total += writeAgentStore({ target, log }).installedDelta;

    const carry = snapshotSettingsForCarry(target);
    cleanupCarry = carry.cleanup;
    const warned = new Set();
    const base = writeProductSettings({ target, mcRoot, log, carry, warned });
    total += base.installedDelta;

    const manifestPath = path.join(
      mcRoot,
      ".claude",
      "framework-manifest.json",
    );
    let shipManifest = null;
    try {
      shipManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch {
    }
    if (shipManifest) {
      total += populateMcMirror({
        target,
        mcRoot,
        shipManifest,
        log,
      }).installedDelta;
      regenerateMcManifest({ target, mcRoot, release: shipManifest.version, log });

      if (!base.settingsLeft) {
        const late = writeProductSettings({ target, mcRoot, log, carry, warned, updateLocalHooks: true });
        total += late.installedDelta;
        if (late.settingsLeft) base.settingsLeft = late.settingsLeft;
      }
      regenerateFrameworkManifest({ target, mcRoot, log });
    } else {
      log(
        "warn",
        `_mc/ mirror skipped — no readable framework-manifest at ${manifestPath}. Re-run /mc:setup or regenerate the manifest, then re-run this script.`,
      );
    }
    if (base.settingsLeft) {
      const note = ownSettingsNote(target);
      log("warn", `scaffold-core finished except ${base.settingsLeft.join(", ")}, left as it is (${total} item(s) scaffolded)${note && `.${note}`}`);
      cleanupCarry();
      process.exit(3);
    }
    log("ok", `scaffold-core complete (${total} item(s) scaffolded)`);
    cleanupCarry();
    process.exit(0);
  } catch (err) {
    cleanupCarry();
    process.stderr.write(`scaffold-core failed: ${err && err.message ? err.message : err}\n`);
    process.exit(1);
  }
}
