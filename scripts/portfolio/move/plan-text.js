"use strict";
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function ago(iso, now = Date.now()) {
  const days = Math.floor((now - Date.parse(iso)) / 86400000);
  if (!Number.isFinite(days) || days < 0) return null;
  if (days < 2) return "within the last day or two";
  if (days < 60) return `${days} days ago`;
  const months = Math.floor(days / 30);
  return months < 24 ? `${months} months ago` : `${Math.floor(days / 365)} years ago`;
}

function planText(plan, { now = Date.now() } = {}) {
  const out = [];
  const g = plan.git;
  out.push(`Move the project from ${plan.from} to ${plan.to}.`);
  for (const b of plan.blockers) out.push(`Stop: ${b.text}`);
  if (!g) return out;

  const dirty = g.dirty.length;
  if (dirty) out.push(`${plural(dirty, "tracked file has", "tracked files have")} unsaved changes; they can be saved as one commit first.`);
  if (g.untrackedCount) out.push(`${plural(g.untrackedCount, "new file is", "new files are")} not tracked by git; they move with the folder.`);

  for (const r of g.remotes) {
    const where = r.kind === "github" ? "GitHub" : "the remote";
    const vis = r.kind === "github" && r.visibility && r.visibility !== "unknown" ? `${r.visibility} ` : "";
    if (!r.answered) out.push(`${vis}${where} did not answer, so unsaved work could not be checked against it.`);
  }
  const answered = g.remotes.filter((r) => r.answered);
  const copyName = g.remotes.some((r) => r.kind === "github") ? "GitHub" : "the remote";
  if (answered.length) {
    const vis = answered.filter((r) => r.kind === "github").map((r) => r.visibility);
    if (vis.length) out.push(`The GitHub copy is ${vis.every((v) => v === "private") ? "private" : vis.every((v) => v === "public") ? "public" : "of unknown visibility"}.`);
    const asked = g.remotes.filter((r) => r.kind === "github" && r.triggers && (r.triggers.deployments !== null || r.triggers.pushWorkflows !== null));
    if (asked.length) {
      const dep = Math.max(...asked.map((r) => r.triggers.deployments || 0));
      const knownWf = asked.filter((r) => Array.isArray(r.triggers.pushWorkflows));
      const names = [...new Set(knownWf.flatMap((r) => r.triggers.pushWorkflows))];
      const wf = !knownWf.length ? "could not tell" : names.length ? names.join(", ") + (knownWf.length < asked.length ? "; could not tell for another remote" : "") : knownWf.length < asked.length ? "none found; could not tell for another remote" : "none";
      out.push(`An ordinary push to GitHub could set off deployments (recorded so far: ${asked.some((r) => r.triggers.deployments !== null) ? dep : "not known"}) and workflows that run on a push (${wf}).`);
    }
    const ahead = g.branches.filter((b) => (b.aheadOfRemote || 0) > 0);
    for (const b of ahead.slice(0, 3)) out.push(`${plural(b.aheadOfRemote, "commit", "commits")} on ${b.name} exist only on this computer.`);
    if (ahead.length > 3) out.push(`${ahead.length - 3} more branches also have commits only on this computer.`);
    const noCopy = g.branches.filter((b) => b.onlyHere && b.aheadOfRemote === null);
    if (noCopy.length) out.push(`${plural(noCopy.length, "branch has", "branches have")} no copy on ${copyName}.`);
    const noUp = g.branches.filter((b) => !b.upstream).length;
    if (noUp && !noCopy.length) out.push(`${plural(noUp, "branch has", "branches have")} no upstream set.`);
    const uncounted = g.branches.filter((b) => b.aheadOfRemote === null && !b.onlyHere && b.upstream).length;
    if (uncounted) out.push(`For ${plural(uncounted, "branch", "branches")} it could not count what exists only here.`);
  }
  if (g.stashes) out.push(`${plural(g.stashes, "stash stays", "stashes stay")} with the project.`);
  if (g.submodules.length) out.push(`${plural(g.submodules.length, "submodule", "submodules")} move with it and are checked.`);
  if (g.lfs) out.push("The project uses large-file storage; its files move with the folder.");
  if (g.hooksPath) out.push("Git hooks come from a folder set in the project's settings; they run as they do today.");
  if (g.lastFetchAt) {
    const when = ago(g.lastFetchAt, now);
    if (when) out.push(`${copyName} was last checked ${when}.`);
  } else if (answered.length) out.push(`${copyName} was never fetched from here.`);

  const w = plan.worktrees;
  if (w.inside.length || w.outside.length || plan.foreign.length) {
    out.push(`Work folders: ${w.inside.length} inside, ${w.outside.length} outside, ${plan.foreign.length} from other projects inside; their links are repaired.`);
  }
  if (w.missing.length) out.push(`${plural(w.missing.length, "work-folder record names", "work-folder records name")} a folder that is gone; they are never removed.`);
  if (plan.configHits.length) out.push(`${plural(plan.configHits.length, "git setting names", "git settings name")} the old place and will be updated.`);
  if (plan.installRecord || plan.manifestSource) out.push("The project's own install record is updated to the new place.");
  if (plan.products.length) out.push(`${plural(plan.products.length, "registered product points", "registered products point")} into this project and will be updated.`);
  if (plan.registry) out.push("The project list entry is updated.");
  if (plan.claude.exists) out.push(`Claude history (${plural(plan.claude.files, "file", "files")}) is copied to the new place's folder; the old copy is kept.`);
  out.push("Claude Code and Codex remember settings per folder: they will ask again at the new place. They are reported, never edited.");
  for (const o of plan.offers) out.push(`Offer: ${o.text}`);
  if (!g.remotes.length) out.push("It could not check against a remote: this project has none.");
  else if (!g.remotes.some((r) => r.kind === "github")) out.push("It could not check GitHub: the remote is not GitHub.");
  for (const n of plan.notes) out.push(n);
  return out;
}

module.exports = { planText };
