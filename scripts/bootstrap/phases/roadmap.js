#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const CANON_REQUIRED = ["CORE_BRIEF.md", "GOLDEN_PATHS.md"];

function canonDir(ctx) {
  const out = ctx.outDir || "_requirements/00-canonical";
  return path.isAbsolute(out) ? out : path.join(ctx.repoRoot, out);
}

function isGroundedRoadmap(roadmapAbs) {
  let body;
  try { body = fs.readFileSync(roadmapAbs, "utf8"); }
  catch { return false; }
  const hasLedgerAnchor = body.includes("<!-- ledger:sprints -->");
  const hasEpics = /^#+\s.*Epics/im.test(body);
  const hasMilestones = /^#+\s.*Milestones/im.test(body);
  return hasLedgerAnchor && (hasEpics || hasMilestones);
}

function isUntouchedScaffold(roadmapAbs) {
  try {
    const { renderScaffold } = require("../../mc/generate-roadmap-scaffold");
    const onDisk = fs.readFileSync(roadmapAbs);
    return onDisk.equals(Buffer.from(renderScaffold(), "utf8"));
  } catch {
    return false;
  }
}

function lostLines(before, after) {
  const have = new Map();
  for (const line of String(after).split("\n")) have.set(line, (have.get(line) || 0) + 1);
  const lost = [];
  for (const line of String(before).split("\n")) {
    const n = have.get(line) || 0;
    if (n > 0) have.set(line, n - 1);
    else lost.push(line);
  }
  return lost;
}

function mcPath(root, rel) {
  try { return require("../../hooks/lib/mc-dirs").resolveProjectPath(root, rel); }
  catch { return path.join(root, rel); }
}

const COPY_NAME = /^roadmap-before-([0-9a-f]{12})\.md$/;
const sha12 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 12);

function keepPointerPath(repoRoot) { return mcPath(repoRoot, ".mc/roadmap-keep.json"); }

function saveKeepCopy(repoRoot, roadmapAbs) {
  const bytes = fs.readFileSync(roadmapAbs);
  const hash = sha12(bytes);
  const copy = mcPath(repoRoot, `.mc/roadmap-before-${hash}.md`);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  let have = null;
  try { have = fs.readFileSync(copy); } catch { }
  if (!have || sha12(have) !== hash) fs.writeFileSync(copy, bytes);
  if (sha12(fs.readFileSync(copy)) !== hash) throw new Error("the saved copy does not match the file");
  fs.writeFileSync(keepPointerPath(repoRoot), JSON.stringify({ copy, at: new Date().toISOString() }, null, 2) + "\n");
  return copy;
}

function savedKeepCopy(repoRoot) {
  const pointer = keepPointerPath(repoRoot);
  if (!fs.existsSync(pointer)) return { state: "none" };
  try {
    const { copy } = JSON.parse(fs.readFileSync(pointer, "utf8"));
    if (typeof copy !== "string" || !copy) return { state: "bad" };
    const mcDir = path.resolve(path.dirname(pointer));
    const abs = path.resolve(copy);
    const rel = path.relative(mcDir, abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || rel !== path.basename(abs)) return { state: "bad" };
    const m = COPY_NAME.exec(path.basename(abs));
    if (!m) return { state: "bad" };
    if (sha12(fs.readFileSync(abs)) !== m[1]) return { state: "bad" };
    return { state: "ok", copy: abs };
  } catch { return { state: "bad" }; }
}

function clearKeepPointer(repoRoot) {
  try { fs.rmSync(keepPointerPath(repoRoot), { force: true }); } catch { }
}

function lostFromCopy(copyAbs, roadmapAbs) {
  const norm = (t) => String(t).replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.replace(/\s+$/, "")).join("\n");
  const before = norm(fs.readFileSync(copyAbs, "utf8"));
  let after = "";
  try { after = norm(fs.readFileSync(roadmapAbs, "utf8")); } catch { }
  return lostLines(before, after).filter((l) => l.trim() !== "");
}

function roadmapKind(roadmapAbs) {
  if (!fs.existsSync(roadmapAbs)) return "absent";
  return isUntouchedScaffold(roadmapAbs) ? "scaffold" : "kept";
}

async function run(ctx) {
  const { repoRoot, product, dryRun, log } = ctx;
  const dir = canonDir(ctx);

  const missing = CANON_REQUIRED.filter((f) => !fs.existsSync(path.join(dir, f)));
  if (missing.length && !dryRun) {
    return { ok: false, status: "failed", message: `roadmap step requires canon output (missing ${missing.join(", ")} under ${ctx.outDir})` };
  }

  const roadmapAbs = path.join(repoRoot, "ROADMAP.md");
  const roadmapRel = "ROADMAP.md";

  const saved = dryRun ? { state: "none" } : savedKeepCopy(repoRoot);
  if (saved.state === "bad") {
    return {
      ok: false,
      status: "failed",
      message: `${roadmapRel} cannot be checked: the saved copy of the original file is missing or has been changed. Nothing was overwritten; restore .mc/roadmap-keep.json and its copy, or ask for help before continuing. If ${roadmapRel} is intact, delete .mc/roadmap-keep.json and run the setup again.`,
    };
  }
  const savedCopy = saved.state === "ok" ? saved.copy : null;
  if (savedCopy) {
    const lost = lostFromCopy(savedCopy, roadmapAbs);
    if (lost.length) {
      const first = lost.slice(0, 3).map((l) => JSON.stringify(l)).join(", ");
      return {
        ok: false,
        status: "failed",
        message: `${roadmapRel} lost ${lost.length} line${lost.length === 1 ? "" : "s"} from the copy taken before the edit. First ${Math.min(3, lost.length)}: ${first}. Restore from ${savedCopy}`,
        data: { lostLines: lost.length, restoreFrom: savedCopy },
      };
    }
    log(`${roadmapRel} still holds every line of the saved copy (${savedCopy})`);
  }

  if (isGroundedRoadmap(roadmapAbs)) {
    log(`grounded ROADMAP.md present (epics + ledger anchor) → ${roadmapRel}`);
    if (!dryRun) clearKeepPointer(repoRoot);
    return {
      ok: true,
      status: "done",
      message: `grounded roadmap accepted → ${roadmapRel}`,
      data: { roadmapPath: roadmapRel, grounded: true, firstAction: "Epic-1 S1: bring the core loop on screen." },
    };
  }

  const scaffoldScript = path.join(repoRoot, "scripts", "mc", "generate-roadmap-scaffold.js");
  const scaffoldExisted = fs.existsSync(roadmapAbs);
  if (dryRun) {
    log(`[dry-run] would seed roadmap scaffold via generate-roadmap-scaffold.js (target ${repoRoot})`);
    log(`[dry-run] scaffold is an EMPTY template — grounded synthesis still needs roadmap:create`);
  } else if (!fs.existsSync(scaffoldScript)) {
    log(`scaffold engine not found at scripts/mc/generate-roadmap-scaffold.js — skipping seed`);
  } else {
    log(`seeding roadmap scaffold (reusing generate-roadmap-scaffold.js)...`);
    const r = spawnSync(process.execPath, [scaffoldScript, repoRoot], { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", windowsHide: true });
    for (const line of `${r.stdout || ""}\n${r.stderr || ""}`.split(/\r?\n/)) if (line.trim()) log(line);
    if (r.error) return { ok: false, status: "failed", message: `generate-roadmap-scaffold.js failed to spawn: ${r.error.message}` };
    if (r.status !== 0) return { ok: false, status: "failed", message: `generate-roadmap-scaffold.js exited ${r.status} (target ${repoRoot})` };
    if (scaffoldExisted) log(`ROADMAP.md already present — scaffold left it alone (idempotent)`);
    else log(`empty roadmap scaffold written → ${roadmapRel}`);
  }

  const productArg = product ? ` for product "${product}"` : "";
  const kind = roadmapKind(roadmapAbs);
  const base =
    `Run roadmap:create --source canonical grounded in ${ctx.outDir}/* ` +
    `(MVP-core-loop first: Epic-1 sprint-1 = the core loop on screen plus the first-version items that fit this product (_mc/templates/first-version/FIRST_VERSION.md, read in place))${productArg}, `;
  let prompt;
  if (kind === "scaffold") {
    prompt = base +
      `rendering EPICS + sprints + the <!-- ledger:sprints --> anchor into ${roadmapRel}. ` +
      `This step's own byte check found that the existing ${roadmapRel} is the untouched installer scaffold, so it is safe to replace: add --force. ` +
      `Then re-invoke roadmap --resume.`;
  } else if (kind === "kept") {
    let copyNote = "";
    if (!dryRun) {
      try { copyNote = ` A byte copy of the current file is saved at ${saveKeepCopy(repoRoot, roadmapAbs)}; the next run checks that none of its lines are gone.`; }
      catch (e) {
        log(`could not save a copy of ${roadmapRel}: ${e.message}`);
        return { ok: false, status: "failed", message: `${roadmapRel} already holds your own content and a safety copy of it could not be saved, so nothing was changed. Free up space or fix the folder permissions for .mc, then run this step again.` };
      }
    }
    prompt =
      `${roadmapRel} already holds content that is not the untouched installer scaffold. ` +
      `Ground it in ${ctx.outDir}/* (MVP-core-loop first: Epic-1 sprint-1 = the core loop on screen plus the first-version items that fit this product (_mc/templates/first-version/FIRST_VERSION.md, read in place))${productArg}: ` +
      `add the epics, the sprints and the <!-- ledger:sprints --> anchor to the existing file. ` +
      `Keep every existing line; remove or rewrite nothing. Never use --force.${copyNote} ` +
      `Then re-invoke roadmap --resume.`;
  } else {
    prompt = base +
      `rendering EPICS + sprints + the <!-- ledger:sprints --> anchor into ${roadmapRel}, then re-invoke roadmap --resume.`;
  }
  return {
    ok: false,
    status: "needs_orchestration",
    message: `roadmap synthesis from canon (scaffold seeded; grounded epics+sprints need roadmap:create)`,
    data: { roadmapPath: roadmapRel, scaffolded: !dryRun, grounded: false, canonDir: ctx.outDir },
    orchestration_prompt: prompt,
  };
}

module.exports = { name: "roadmap", run, canonDir, isGroundedRoadmap, isUntouchedScaffold, roadmapKind, lostLines, saveKeepCopy, savedKeepCopy, clearKeepPointer, CANON_REQUIRED };
