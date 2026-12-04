"use strict";

const path = require("path");
const { spawnSync } = require("child_process");

function spawnTracker(root, script, extra) {
  const r = spawnSync(process.execPath, [path.join(root, "scripts", "trackers", script), ...extra], {
    cwd: root,
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    encoding: "utf8",
    windowsHide: true,
  });
  const err = r.error ? `${r.stderr || ""}${r.error.message}` : r.stderr || "";
  return { code: r.status == null ? 1 : r.status, stdout: r.stdout || "", stderr: err };
}

const defaultInit = (root) => spawnTracker(root, "init.js", ["--root", root]);
const defaultValidate = (root) => spawnTracker(root, "validate.js", ["--json"]);

function lastLine(res) {
  return String(res.stderr || res.stdout || "").trim().split(/\r?\n/).slice(-1)[0] || `exited ${res.code} with no output`;
}

function describeFailures(res) {
  let parsed = null;
  try { parsed = JSON.parse(res.stdout); } catch { }
  if (parsed && parsed.fatal) return [`tracker check could not run: ${parsed.error || "unknown error"}`];
  if (parsed && Array.isArray(parsed.checks)) {
    const bad = parsed.checks.filter((c) => c && c.status === "FAIL");
    if (bad.length) {
      return bad.map((c) => {
        const d = Array.isArray(c.details) && c.details.length ? ` (${c.details.slice(0, 2).join(" | ")})` : "";
        return `${c.check}${d}`;
      });
    }
  }
  return [lastLine(res)];
}

async function run(ctx) {
  const root = ctx.repoRoot;
  if (ctx.dryRun) return { ok: true, status: "done", message: "[dry-run] would set up and check the trackers" };
  const a = ctx.args || {};
  const init = a._runTrackersInit || defaultInit;
  const validate = a._runTrackersValidate || defaultValidate;

  ctx.log("setting up the tracker files that are missing...");
  const i = init(root);
  if (i.code !== 0) {
    return { ok: false, status: "failed", message: `tracker setup failed (exit ${i.code}): ${lastLine(i)}` };
  }
  ctx.log("checking the trackers...");
  const v = validate(root);
  if (v.code === 0) return { ok: true, status: "done", message: "tracker checks passed", data: {} };
  const failures = describeFailures(v);
  return {
    ok: false,
    status: "failed",
    message: `tracker checks failed (exit ${v.code}): ${failures.join("; ")}`,
    data: { trackerFailures: failures },
  };
}

module.exports = { name: "trackers", run, defaultInit, defaultValidate, describeFailures };
