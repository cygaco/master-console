"use strict";

const path = require("path");
const { spawnSync } = require("child_process");

function defaultRun(root) {
  const script = path.join(root, "scripts", "check", "install.js");
  const r = spawnSync(process.execPath, [script, "--json"], { cwd: root, encoding: "utf8", windowsHide: true });
  const err = r.error ? `${r.stderr || ""}${r.error.message}` : r.stderr || "";
  return { code: r.status == null ? 1 : r.status, stdout: r.stdout || "", stderr: err };
}

function describeFailures(res) {
  let parsed = null;
  try { parsed = JSON.parse(res.stdout); } catch { }
  if (Array.isArray(parsed)) {
    const bad = parsed.filter((c) => c && !c.ok);
    if (bad.length) return bad.map((c) => (c.detail ? `${c.name} (${c.detail})` : String(c.name)));
  } else if (parsed && parsed.bailed) {
    return [`install check stopped: ${parsed.reason || "no reason given"}`];
  }
  const tail = String(res.stderr || res.stdout || "").trim().split(/\r?\n/).slice(-1)[0];
  return [tail || `install check exited ${res.code} with no output`];
}

async function run(ctx) {
  const root = ctx.repoRoot;
  if (ctx.dryRun) return { ok: true, status: "done", message: "[dry-run] would run the install check" };
  const runner = (ctx.args && ctx.args._runHealth) || defaultRun;
  ctx.log("running the install check...");
  const res = runner(root);
  if (res.code === 0) return { ok: true, status: "done", message: "install check passed", data: {} };
  const failures = describeFailures(res);
  return {
    ok: false,
    status: "failed",
    message: `install check failed (exit ${res.code}): ${failures.join("; ")}. Run /mc:setup or fix these, then run this again.`,
    data: { healthFailures: failures },
  };
}

module.exports = { name: "health", run, defaultRun, describeFailures };
