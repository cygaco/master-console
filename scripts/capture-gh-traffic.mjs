#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const USAGE = "usage: node scripts/capture-gh-traffic.mjs --repo <owner>/<name> [--out <folder>] [--json]";

export const HELP = [
  USAGE,
  "",
  "Keeps a repository's GitHub traffic before GitHub drops it.",
  "",
  "GitHub keeps page views and clones for 14 days only. Each run asks the GitHub CLI (gh api) for the",
  "current 14-day window and merges it, day by day, into one file per repository, so a run every week",
  "keeps an unbroken history. It needs gh signed in to an account with push access to the repository.",
  "It stores no token and contacts nothing but GitHub, through gh.",
  "",
  "Where it writes. The default is ~/.mc/gh-traffic/<owner>__<name>/, outside any repository on",
  "purpose: traffic numbers are the maintainer's own data and do not belong in a commit.",
  "  daily.json               one row per UTC day: views, unique visitors, clones, unique cloners",
  "  snapshots/<date>.json    what GitHub returned on that run: referrers, popular pages, counters",
  "",
  "Run it at least every 13 days; once a week is the habit to keep. Three ways to make it weekly:",
  "  - by hand, the same day each week;",
  "  - your system's scheduler (cron, launchd, Task Scheduler) running the usage line above;",
  "  - a scheduled GitHub Actions job. The job's built-in token cannot read traffic, so that route",
  "    needs a token of your own, with read access to the repository's administration, saved as a",
  "    secret.",
  "",
  "Exit codes: 0 saved; 2 wrong arguments; 3 gh is missing, signed out, or GitHub refused;",
  "4 the kept history file cannot be read (it is left as it is, and nothing is written).",
].join("\n");

const REPO_PART = /^[A-Za-z0-9_.-]{1,100}$/;

export function parseRepo(value) {
  const parts = String(value || "").split("/");
  if (parts.length !== 2) return null;
  const [owner, name] = parts;
  for (const part of parts) {
    if (!REPO_PART.test(part) || part === "." || part === "..") return null;
  }
  return { owner, name };
}

export function parseArgs(argv) {
  const out = { repo: null, outDir: null, json: false, help: false, error: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--json") out.json = true;
    else if (arg === "--repo" || arg === "--out") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        out.error = `${arg} needs a value`;
        return out;
      }
      if (arg === "--repo") out.repo = value;
      else out.outDir = value;
      i += 1;
    } else {
      out.error = `unknown argument: ${arg}`;
      return out;
    }
  }
  return out;
}

function dayOf(timestamp) {
  return String(timestamp).slice(0, 10);
}

function larger(a, b) {
  const x = Number.isFinite(a) ? a : 0;
  const y = Number.isFinite(b) ? b : 0;
  return x > y ? x : y;
}

export function mergeDaily(existing, views, clones) {
  const days = {};
  for (const [day, row] of Object.entries(existing || {})) days[day] = { ...row };
  const apply = (rows, countKey, uniqueKey) => {
    for (const row of rows || []) {
      if (!row || !row.timestamp) continue;
      const day = dayOf(row.timestamp);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const kept = days[day] || { views: 0, visitors: 0, clones: 0, cloners: 0 };
      kept[countKey] = larger(kept[countKey], row.count);
      kept[uniqueKey] = larger(kept[uniqueKey], row.uniques);
      days[day] = kept;
    }
  };
  apply(views && views.views, "views", "visitors");
  apply(clones && clones.clones, "clones", "cloners");
  return Object.fromEntries(Object.entries(days).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function ghJson(apiPath) {
  const text = execFileSync("gh", ["api", apiPath], {
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(text);
}

function writeAtomic(file, text) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, file);
}

function readDaily(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed.days === "object" && parsed.days ? parsed.days : {};
  } catch (error) {
    if (error && error.code === "ENOENT") return {};
    throw new Error(`cannot read the kept history at ${file}: ${error.message}. Nothing was written.`);
  }
}

export function main(argv, fetchJson = ghJson, now = new Date()) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(HELP);
    return 0;
  }
  const repo = parseRepo(args.repo);
  if (args.error || !repo) {
    console.error(args.error || "--repo <owner>/<name> is required");
    console.error(`${USAGE}\n(--help says what it does and where it writes)`);
    return 2;
  }
  const base = `repos/${repo.owner}/${repo.name}`;
  let views, clones, referrers, paths, info;
  try {
    views = fetchJson(`${base}/traffic/views`);
    clones = fetchJson(`${base}/traffic/clones`);
    referrers = fetchJson(`${base}/traffic/popular/referrers`);
    paths = fetchJson(`${base}/traffic/popular/paths`);
    info = fetchJson(base);
  } catch (error) {
    const reason = error && error.code === "ENOENT"
      ? "the GitHub CLI (gh) is not installed or not on PATH"
      : String((error && (error.stderr || error.message)) || error).trim().split(/\r?\n/)[0];
    console.error(`capture-gh-traffic: nothing saved: ${reason}`);
    console.error("Traffic needs gh signed in (gh auth status) to an account with push access to the repository.");
    return 3;
  }

  const outDir = path.resolve(args.outDir || path.join(os.homedir(), ".mc", "gh-traffic", `${repo.owner}__${repo.name}`));
  const snapshotDir = path.join(outDir, "snapshots");
  fs.mkdirSync(snapshotDir, { recursive: true });

  const dailyFile = path.join(outDir, "daily.json");
  let kept;
  try {
    kept = readDaily(dailyFile);
  } catch (error) {
    console.error(`capture-gh-traffic: ${error.message}`);
    return 4;
  }
  const days = mergeDaily(kept, views, clones);
  const takenAt = now.toISOString();
  writeAtomic(dailyFile, `${JSON.stringify({ repo: `${repo.owner}/${repo.name}`, updatedAt: takenAt, days }, null, 2)}\n`);

  const snapshot = {
    repo: `${repo.owner}/${repo.name}`,
    takenAt,
    window: {
      views: { count: views.count, uniques: views.uniques },
      clones: { count: clones.count, uniques: clones.uniques },
    },
    counters: { stars: info.stargazers_count, forks: info.forks_count, watchers: info.subscribers_count, openIssues: info.open_issues_count },
    referrers,
    paths,
  };
  const snapshotFile = path.join(snapshotDir, `${takenAt.slice(0, 10)}.json`);
  writeAtomic(snapshotFile, `${JSON.stringify(snapshot, null, 2)}\n`);

  const dayList = Object.keys(days);
  const summary = {
    repo: snapshot.repo,
    daysKept: dayList.length,
    firstDay: dayList[0] || null,
    lastDay: dayList[dayList.length - 1] || null,
    window: snapshot.window,
    counters: snapshot.counters,
    dailyFile,
    snapshotFile,
  };
  if (args.json) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(`capture-gh-traffic: saved ${snapshot.repo}`);
    console.log(`  last 14 days: ${views.count} views (${views.uniques} visitors), ${clones.count} clones (${clones.uniques} cloners)`);
    console.log(`  history kept: ${summary.daysKept} day(s), ${summary.firstDay} to ${summary.lastDay}`);
    console.log(`  ${dailyFile}`);
    console.log(`  ${snapshotFile}`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
