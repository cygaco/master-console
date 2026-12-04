#!/usr/bin/env node
"use strict";
const crypto = require("crypto");
const path = require("path");
const { platformGate, MoveRefusal } = require("./move/paths");
const { isNetworkPath } = require("../hooks/lib/network-path");
const { resolveProject, resolvePlaces } = require("./move/places");
const { git } = require("./move/git");
const host = require("./move/host");
const push = require("./move/push");

const USAGE = "Usage: move-backup.js <project name or folder> [--apply --plan <id>]";
const SELF = path.resolve(__filename);

const PRINT_UNSAFE = /[$`"]/;
const UNSAFE_LINE = "A folder name with a dollar sign, a backtick or a double quote cannot be used here. Nothing was done.";

function parseArgs(argv) {
  const o = { target: null, apply: false, plan: null };
  const rest = argv.slice();
  while (rest.length) {
    const a = rest.shift();
    if (a === "--apply") o.apply = true;
    else if (a === "--plan") o.plan = rest.shift() || null;
    else if (a.startsWith("-")) throw new MoveRefusal(USAGE, 2);
    else if (!o.target) o.target = a;
    else throw new MoveRefusal(USAGE, 2);
  }
  if (!o.target) throw new MoveRefusal(USAGE, 2);
  if (PRINT_UNSAFE.test(o.target)) throw new MoveRefusal(UNSAFE_LINE);
  if (o.apply && !o.plan) throw new MoveRefusal("--apply needs --plan <id> from the dry run. Run it without --apply first.", 2);
  if (o.plan && !o.apply) throw new MoveRefusal(USAGE, 2);
  return o;
}

const pickRemote = push.pickRemote;
const destinationProblem = push.destinationProblem;

function planId(plan, vis, url) {
  const body = JSON.stringify({ url, vis, items: plan.items.map((i) => [i.kind, i.name, i.sha]) });
  return crypto.createHash("sha256").update(body).digest("hex").slice(0, 16);
}

const q = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
const SAFE_PATH = /^[A-Za-z0-9._/\\: -]+$/;
const pasteable = (...parts) => parts.every((p) => typeof p === "string" && p && (SAFE_PATH.test(p) || push.isSafeName(p)));

function currentBranch(repo) {
  return git(["symbolic-ref", "--quiet", "--short", "HEAD"], repo).stdout.trim() || null;
}

function run(argv, deps = {}) {
  const out = [];
  const say = (s) => out.push(s);
  const gate = platformGate(deps.platform);
  if (gate) return { code: 1, out: [gate] };
  const netAt = argv.findIndex((t) => isNetworkPath(t));
  if (netAt >= 0) return { code: 1, out: [`A network path is refused: argument ${netAt + 1}. Nothing was done.`] };
  try {
    const o = parseArgs(argv);
    let registry = null;
    try {
      registry = deps.registry || require("./registry");
    } catch (e) {
      registry = null;
    }
    const { from, slug } = resolveProject(o.target, { registry });
    if (git(["rev-parse", "--git-dir"], from).code !== 0) throw new MoveRefusal("That folder is not a git project.");
    const hostApi = deps.host || host;
    const target = push.backupTarget(from, { host: hostApi, run: deps.ghRun });
    if (!target.ok) {
      say(target.line);
      return { code: 1, out };
    }
    const remote = target.remote;
    const pushUrl = target.pushUrl;
    const canon = (hostApi.canonicalUrl || host.canonicalUrl)(pushUrl);
    const display = push.isSafeName(remote.name) ? remote.name : canon;
    const detail = { visibility: target.visibility, reason: target.reason };
    const vis = detail.visibility;
    const trig = hostApi.triggers(pushUrl, from, { run: deps.ghRun });

    say(`The GitHub copy is ${vis}${vis === "unknown" && detail.reason ? ` (${detail.reason})` : ""}.`);
    if (vis !== "private") {
      const branch = currentBranch(from);
      say(
        vis === "public"
          ? "Nothing was pushed. Backup copies on a public repository can be fetched by anyone, so none is made."
          : "Nothing was pushed. Without a clear answer that the repository is private, no backup is made."
      );
      const ordinary = !display || !pasteable(from) ? null : branch === null ? `git -C ${q(from)} push ${display} <branch>` : push.isSafeName(branch) ? `git -C ${q(from)} push ${display} ${branch}` : null;
      say(`An ordinary push is yours to make. It can start deployments and workflows on GitHub (deployments recorded: ${trig.deployments === null ? "not known" : trig.deployments}; workflows that run on a push: ${trig.pushWorkflows === null ? "not known" : trig.pushWorkflows.length ? trig.pushWorkflows.join(", ") : "none"}). ${ordinary ? `If you read that and still want it, type it yourself: ${ordinary}` : "No line is printed for it here because a name in it has unusual characters; write it yourself if you still want it."}`);
      return { code: 1, out };
    }

    const plan = push.planBackup(from, { remote: remote.name, now: deps.now, display });
    if (plan.url !== pushUrl) throw new MoveRefusal("The address of the GitHub copy changed while it was being read. Nothing was pushed.");
    const id = planId(plan, vis, pushUrl);
    const branches = plan.items.filter((i) => i.kind === "branch").length;

    if (!o.apply) {
      say(`Would copy ${branches} branch${branches === 1 ? "" : "es"} and ${plan.stashes} stash${plan.stashes === 1 ? "" : "es"} to ${plan.area} on the GitHub copy. Nothing ordinary is pushed and no branch on GitHub changes.`);
      if (plan.skipped.length) say(`${plan.skipped.length} branch${plan.skipped.length === 1 ? "" : "es"} cannot be copied: ${plan.skipped.map((s) => (push.isSafeName(s.name) ? `${s.name} (${s.reason})` : `one with unusual characters in its name (${s.reason})`)).join("; ")}.`);
      if (plan.encoded.length) say(`${plan.encoded.length} branch${plan.encoded.length === 1 ? " has" : "es have"} unusual characters in the name, so ${plan.encoded.length === 1 ? "its copy is" : "their copies are"} stored under an encoded name; the list of names is written to the records folder when you apply.`);
      say(`What an ordinary push would set off: deployments recorded for this repository: ${trig.deployments === null ? "not known" : trig.deployments}; workflows that run on a push: ${trig.pushWorkflows === null ? "not known" : trig.pushWorkflows.length ? trig.pushWorkflows.join(", ") : "none"}.`);
      say("The backup area is not a branch. Measured once, on one host: its deployment host and its workflows ignored it. Webhooks were not checked.");
      say("A stash can hold work that was left uncommitted on purpose; it goes up too, into the same private repository.");
      say(`Plan id: ${id}`);
      const what = slug || from;
      say(pasteable(SELF, what) ? `To do it, run: node ${q(SELF)} ${q(what)} --apply --plan ${id}` : `To do it, run this command again with --apply --plan ${id} added. (Its line is not printed because a name in it has unusual characters.)`);
      return { code: 0, out };
    }

    if (o.plan !== id) {
      say("Something changed since the list was shown (the branches, the stashes or the repository's privacy), so nothing was pushed. Run it again without --apply to see the new list.");
      return { code: 1, out };
    }
    let mapFile = null;
    if (plan.encoded.length) {
      const places = resolvePlaces({ flags: { records: deps.records }, env: deps.env || process.env, homedir: deps.homedir });
      mapFile = push.writeMap(plan, places.recordsDir);
    }
    const res = push.runBackup(plan, { visibility: vis });
    for (const n of res.notes) say(n);
    for (const d of res.differences) say(d);
    if (res.pushed && !res.differences.length && !res.notes.length) say(`Done: ${branches} branches and ${plan.stashes} stashes are on GitHub under ${plan.area}, and the list there matches this computer.`);
    else say(`NOT AS EXPECTED: ${res.landed} of ${plan.items.length} items are on GitHub; the copy does not match this computer (see above).`);
    const encodedLanded = res.landedItems.filter((i) => i.encoded).length;
    if (res.landed === 0) say("Nothing was copied to GitHub.");
    else if (mapFile && encodedLanded > 0) say(`${encodedLanded} branch${encodedLanded === 1 ? "" : "es"} with unusual names ${encodedLanded === 1 ? "was" : "were"} copied under encoded names; the names are listed in: ${mapFile}`);
    if (res.landed > 0) {
      say("To get something back:");
      for (const l of push.restoreLines(plan)) say(`  ${l}`);
    }
    say("To remove the backup (yours to run; one line per reference):");
    const rm = push.removeLines(plan);
    for (const l of rm.slice(0, 5)) say(`  ${l}`);
    if (rm.length > 5) say(`  ... and ${rm.length - 5} more of the same form, one for each reference under ${plan.area}.`);
    return { code: res.pushed && !res.differences.length && !res.notes.length ? 0 : 3, out };
  } catch (e) {
    if (e instanceof MoveRefusal) return { code: e.code || 1, out: [...out, e.message] };
    throw e;
  }
}

module.exports = { run, parseArgs, planId, pickRemote, destinationProblem };

if (require.main === module) {
  const r = run(process.argv.slice(2));
  process.stdout.write(`${r.out.join("\n")}\n`);
  process.exit(r.code);
}
