"use strict";
const cp = require("child_process");
const fs = require("fs");
const path = require("path");

function defaultRun(cmd, args, { cwd, timeoutMs = 30000 } = {}) {
  const env = { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  for (const k of Object.keys(env)) if (/^(GH_HOST|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)$/i.test(k)) delete env[k];
  const opts = { encoding: "utf8", maxBuffer: 1 << 26, windowsHide: true, timeout: timeoutMs, env };
  if (cwd) opts.cwd = cwd;
  const r = cp.spawnSync(cmd, args, opts);
  return { status: r.status === null ? -1 : r.status, stdout: r.stdout || "", stderr: r.stderr || "", error: r.error || null };
}

function parseGithub(url) {
  if (typeof url !== "string") return null;
  const u = url.trim();
  const m =
    /^https:\/\/(?:[^@/]+@)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(u) ||
    /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(u) ||
    /^(?:ssh|git):\/\/(?:git@)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(u);
  return m ? { owner: m[1], repo: m[2] } : null;
}

function sameRepo(a, b) {
  const x = parseGithub(a);
  const y = parseGithub(b);
  return !!x && !!y && x.owner.toLowerCase() === y.owner.toLowerCase() && x.repo.toLowerCase() === y.repo.toLowerCase();
}

function canonicalUrl(url) {
  const g = parseGithub(url);
  return g ? `https://github.com/${g.owner}/${g.repo}.git` : null;
}

function ghFailure(r) {
  if (r.error && r.error.code === "ENOENT") return "the GitHub command line tool (gh) is not installed";
  if (r.error) return "the GitHub command line tool (gh) could not be run";
  const text = `${r.stderr || ""}`;
  if (/auth login|not logged in|authentication|GH_TOKEN|HTTP 401/i.test(text)) return "the GitHub command line tool (gh) is not signed in";
  if (/HTTP 404|Could not resolve to a Repository/i.test(text)) return "GitHub does not show this repository to this account";
  return "GitHub did not answer";
}

function visibilityDetail(remoteUrl, { run = defaultRun } = {}) {
  const gh = parseGithub(remoteUrl);
  if (!gh) return { visibility: "unknown", reason: "the remote is not on GitHub" };
  let r;
  try {
    r = run("gh", ["repo", "view", `github.com/${gh.owner}/${gh.repo}`, "--json", "nameWithOwner,url,visibility"], {});
  } catch (e) {
    return { visibility: "unknown", reason: "the GitHub command line tool (gh) could not be run" };
  }
  if (!r || r.error || r.status !== 0) return { visibility: "unknown", reason: ghFailure(r || {}) };
  let info = null;
  try {
    info = JSON.parse(String(r.stdout || ""));
  } catch (e) {
    info = null;
  }
  const named = info && typeof info.nameWithOwner === "string" ? info.nameWithOwner.toLowerCase() : "";
  let urlHost = "";
  try {
    urlHost = new URL(String(info && info.url)).hostname.toLowerCase();
  } catch (e) {
    urlHost = "";
  }
  if (named !== `${gh.owner}/${gh.repo}`.toLowerCase() || urlHost !== "github.com") {
    return { visibility: "unknown", reason: "GitHub's answer did not name this repository on github.com" };
  }
  const word = String(info.visibility || "").trim().toUpperCase();
  if (word === "PRIVATE") return { visibility: "private", reason: null };
  if (word === "PUBLIC") return { visibility: "public", reason: null };
  return { visibility: "unknown", reason: word === "INTERNAL" ? "the repository is internal to an organisation, not private" : "GitHub gave an answer that was not understood" };
}

function visibility(remoteUrl, opts) {
  return visibilityDetail(remoteUrl, opts).visibility;
}

function runsOnPush(text) {
  const lines = String(text).split(/\r?\n/);
  const strip = (s) => s.replace(/\s+#.*$/, "").replace(/^#.*$/, "");
  for (let i = 0; i < lines.length; i++) {
    const m = /^(["']?)on\1\s*:\s*(.*)$/.exec(strip(lines[i]));
    if (!m) continue;
    const rest = m[2].trim();
    if (rest) return /(^|[\s,[{])["']?push["']?(?=$|[\s,\]}:])/.test(rest);
    let childIndent = null;
    for (let j = i + 1; j < lines.length; j++) {
      const raw = strip(lines[j]);
      if (!raw.trim()) continue;
      const indent = /^\s*/.exec(raw)[0].length;
      if (indent === 0) break;
      if (childIndent === null) childIndent = indent;
      if (indent !== childIndent) continue;
      if (/^\s*(?:-\s*)?["']?push["']?\s*(?::|$)/.test(raw)) return true;
    }
    return false;
  }
  return false;
}

function pushWorkflowNames(projectDir) {
  const dir = path.join(projectDir, ".github", "workflows");
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/i.test(f)).sort();
  } catch (e) {
    return e.code === "ENOENT" || e.code === "ENOTDIR" ? [] : null;
  }
  const names = [];
  for (const f of files) {
    let text;
    try {
      text = fs.readFileSync(path.join(dir, f), "utf8");
    } catch (e) {
      return null;
    }
    if (!runsOnPush(text)) continue;
    const n = /^name\s*:\s*["']?(.+?)["']?\s*$/m.exec(text);
    names.push(n ? n[1] : f);
  }
  return names;
}

function triggers(remoteUrl, projectDir, { run = defaultRun } = {}) {
  const out = { deployments: null, pushWorkflows: null, reasons: [] };
  const gh = parseGithub(remoteUrl);
  if (!gh) {
    out.reasons.push("the remote is not on GitHub");
    return out;
  }
  try {
    const r = run("gh", ["api", "--hostname", "github.com", "--paginate", `repos/${gh.owner}/${gh.repo}/deployments?per_page=100`, "--jq", ".[].id"], {});
    if (!r || r.error || r.status !== 0) out.reasons.push(ghFailure(r || {}));
    else out.deployments = String(r.stdout || "").split(/\r?\n/).filter((l) => /^\d+$/.test(l.trim())).length;
  } catch (e) {
    out.reasons.push("the GitHub command line tool (gh) could not be run");
  }
  if (projectDir) {
    out.pushWorkflows = pushWorkflowNames(projectDir);
    if (out.pushWorkflows === null) out.reasons.push("the project's workflow files could not be read");
  }
  return out;
}

module.exports = { defaultRun, parseGithub, sameRepo, canonicalUrl, visibility, visibilityDetail, triggers, runsOnPush, pushWorkflowNames };
