#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");

const MARKER_REL = ".mc/first-build.json";
const RECORD_REL = ".mc/first-build/render-check.json";
const DIRECTION_REL = "_requirements/01-design-system/DIRECTION.md";
const SCREEN_EXT = /\.(tsx|jsx|vue|svelte|html|css)$/i;
const SKIP_SEG = new Set(["node_modules", ".claude", ".mc", "_mc", "scripts", "tests", "__tests__", "e2e"]);

const MSG_WRITE =
  "First build: before the first screen, run `node scripts/first-build/design.js` (one design direction from the design role on another lab, a few minutes). Off: `node scripts/hooks/first-build-guard.js --off`.";
const MSG_STOP =
  "First build: the screens changed and no rendered check is on record. Run `node scripts/first-build/check.js` (phone, tablet and desktop, plus one read of the code by another lab, about 2 minutes), then one round of fixes from its record. Off: `node scripts/hooks/first-build-guard.js --off`.";

function readStdin() {
  try {
    const raw = fs.readFileSync(0, "utf8");
    return raw && raw.trim() ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function readJson(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function recordMarker(root, marker, fields) {
  const { writeAtomic } = require("./lib/plain/safefs");
  writeAtomic(root, MARKER_REL, JSON.stringify({ ...marker, ...fields }, null, 2) + "\n");
}

function claimFiring(root, name) {
  const { ensureDir, assertInside } = require("./lib/plain/safefs");
  ensureDir(root, ".mc/first-build");
  const rel = ".mc/first-build/" + name;
  const abs = assertInside(root, rel);
  let fd;
  try {
    fd = fs.openSync(abs, "wx");
  } catch (e) {
    if (e && e.code === "EEXIST") return false;
    throw e;
  }
  try { fs.writeSync(fd, new Date().toISOString() + "\n"); } finally { fs.closeSync(fd); }
  return true;
}

function isScreen(rel) {
  const norm = rel.replace(/\\/g, "/");
  const parts = norm.split("/").filter(Boolean);
  if (!parts.length) return false;
  if (parts.slice(0, -1).some((x) => SKIP_SEG.has(x.toLowerCase()))) return false;
  const base = parts[parts.length - 1].toLowerCase();
  if (/\.(test|spec)\./.test(base)) return false;
  return SCREEN_EXT.test(base);
}

function doOff(root) {
  const { ensureDir } = require("./lib/plain/safefs");
  ensureDir(root, ".mc");
  const marker = readJson(path.join(root, MARKER_REL)) || { v: 1 };
  recordMarker(root, marker, { off: true });
  process.stdout.write("First build: both first-build guards are off for this project.\n");
}

function active(root, mcEnv) {
  const marker = readJson(path.join(root, MARKER_REL));
  if (!marker) return null;
  if (marker.off === true || marker.web === false || marker.checkRanAt) return null;
  if (mcEnv.readEnv("FIRST_BUILD") === "0") return null;
  if (mcEnv.readEnv("ACTOR_KIND") === "dispatched_worker") return null;
  const manifest = readJson(path.join(root, ".claude", "manifest.json"));
  if (manifest && manifest.mc && manifest.mc.firstBuild === false) return null;
  if (fs.existsSync(path.join(root, RECORD_REL))) return null;
  return marker;
}

function main() {
  const wantOff = process.argv.includes("--off");
  const stdinEvent = wantOff ? null : readStdin();
  const root = path.resolve(process.env.CLAUDE_PROJECT_DIR || (stdinEvent && stdinEvent.cwd) || process.cwd());
  if (wantOff) return doOff(root);
  if (!stdinEvent || typeof stdinEvent !== "object") return 0;

  if (!fs.existsSync(path.join(root, MARKER_REL))) return 0;
  const mcEnv = require("./lib/mc-env");
  const marker = active(root, mcEnv);
  if (!marker) return 0;

  const event = stdinEvent.hook_event_name;
  if (event === "Stop") {
    if (stdinEvent.stop_hook_active === true) return 0;
    if (marker.lastScreenWriteAt && !marker.stopGuardFiredAt) {
      if (!claimFiring(root, "stop-guard.fired")) return 0;
      recordMarker(root, marker, { stopGuardFiredAt: new Date().toISOString() });
      process.stderr.write(MSG_STOP + "\n");
      return 2;
    }
    return 0;
  }

  const tool = stdinEvent.tool_name;
  if (tool !== "Edit" && tool !== "Write") return 0;
  const fp = stdinEvent.tool_input && stdinEvent.tool_input.file_path;
  if (typeof fp !== "string" || !fp) return 0;
  const abs = path.resolve(path.isAbsolute(fp) ? fp : path.join(root, fp));
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return 0;
  if (!isScreen(rel)) return 0;

  if (!fs.existsSync(path.join(root, DIRECTION_REL)) && !marker.writeGuardFiredAt) {
    if (!claimFiring(root, "write-guard.fired")) return 0;
    recordMarker(root, marker, { writeGuardFiredAt: new Date().toISOString() });
    process.stderr.write(MSG_WRITE + "\n");
    return 2;
  }
  recordMarker(root, marker, { lastScreenWriteAt: new Date().toISOString() });
  return 0;
}

let code = 0;
try {
  code = main() || 0;
} catch {
  code = 0;
}
process.exit(code === 2 ? 2 : 0);
