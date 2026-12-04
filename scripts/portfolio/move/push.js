"use strict";
const fs = require("fs");
const path = require("path");
const { git } = require("./git");
const { MoveRefusal } = require("./paths");

const AREA_ROOT = "refs/backup";
const BATCH = 40;

function pad(n, w = 2) {
  return String(n).padStart(w, "0");
}
function stamp(date) {
  if (typeof date === "string" && /^\d{8}$/.test(date)) return { day: date, time: "000000" };
  const d = date instanceof Date ? date : new Date();
  return {
    day: `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`,
    time: `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`,
  };
}

const SAFE_NAME = /^[A-Za-z0-9._/-]+$/;
const isSafeName = (s) => typeof s === "string" && SAFE_NAME.test(s) && !s.startsWith("-");
const hexOf = (s) => Buffer.from(String(s), "utf8").toString("hex");
const MAX_HEX = 240;

function resolveTargets(repo, remote) {
  if (typeof remote !== "string" || !remote || remote.startsWith("-")) throw new MoveRefusal("That remote name cannot be used.");
  const f = git(["remote", "get-url", remote], repo);
  const p = git(["remote", "get-url", "--push", "--all", remote], repo);
  if (f.code !== 0 || p.code !== 0) throw new MoveRefusal("The address of the GitHub copy could not be read. Nothing was pushed.");
  const lines = (t) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return { fetchUrl: lines(f.stdout)[0] || "", pushUrls: lines(p.stdout) };
}

function rewriteMatches(repo, url) {
  const r = git(["config", "--get-regexp", "^url\\..*\\.(insteadof|pushinsteadof)$"], repo);
  if (r.code !== 0) return false;
  return r.stdout.split(/\r?\n/).some((l) => {
    const i = l.indexOf(" ");
    const prefix = i < 0 ? "" : l.slice(i + 1);
    return prefix !== "" && url.startsWith(prefix);
  });
}

function pickRemote(repo, parse, configuredUrl) {
  const names = git(["remote"], repo).stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const ordered = [...names.filter((n) => n === "origin"), ...names.filter((n) => n !== "origin")];
  for (const name of ordered) {
    if (name.startsWith("-")) continue;
    const configured = git(["config", "--get", `remote.${name}.url`], repo).stdout.trim();
    if (configuredUrl !== undefined && configured !== configuredUrl) continue;
    let t;
    try {
      t = resolveTargets(repo, name);
    } catch (e) {
      if (e instanceof MoveRefusal) continue;
      throw e;
    }
    if (parse(t.fetchUrl)) return { name, url: t.fetchUrl, pushUrls: t.pushUrls, configured };
  }
  return null;
}

function destinationProblem(remote, parse) {
  if (remote.pushUrls.length !== 1) return "A push to this remote would go to more than one address, so no backup is made. Nothing was pushed.";
  const fetchRepo = parse(remote.url);
  const pushRepo = parse(remote.pushUrls[0]);
  if (!pushRepo) return "A push to this remote would not go to a GitHub repository, so no backup is made. Nothing was pushed.";
  if (!fetchRepo || fetchRepo.owner.toLowerCase() !== pushRepo.owner.toLowerCase() || fetchRepo.repo.toLowerCase() !== pushRepo.repo.toLowerCase()) {
    return "A push to this remote would go to a different repository than the one it is read from, so no backup is made. Nothing was pushed.";
  }
  return null;
}

const REWRITE_LINE = "A rewrite setting in this project's git configuration would change where the push goes, so no backup is made. Nothing was pushed.";

function backupTarget(repo, { host: hostApi, run, configuredUrl } = {}) {
  const hostMod = hostApi || require("./host");
  const parse = hostMod.parseGithub || require("./host").parseGithub;
  const none = (line) => ({ ok: false, line, remote: null, pushUrl: null, visibility: "unknown", reason: null });
  const remote = pickRemote(repo, parse, configuredUrl);
  if (!remote) return none("No GitHub copy is set up for this project, so nothing can be backed up there. Nothing was pushed.");
  const bad = destinationProblem(remote, parse);
  if (bad) return { ...none(bad), remote };
  const pushUrl = remote.pushUrls[0];
  if (pushUrl.startsWith("-")) return { ...none("The address of the GitHub copy cannot be used. Nothing was pushed."), remote };
  if (rewriteMatches(repo, pushUrl) || (remote.configured && rewriteMatches(repo, remote.configured))) return { ...none(REWRITE_LINE), remote };
  const detail = hostMod.visibilityDetail ? hostMod.visibilityDetail(pushUrl, { run }) : { visibility: hostMod.visibility(pushUrl, { run }), reason: null };
  return { ok: true, line: null, remote, pushUrl, visibility: detail.visibility, reason: detail.reason || null };
}

function checkRefFormat(name) {
  return git(["check-ref-format", name], null).code === 0;
}

function remoteArea(repo, url, area) {
  const r = git(["ls-remote", url, `${area}/*`], repo);
  if (r.code !== 0) return null;
  const map = {};
  for (const line of r.stdout.split(/\r?\n/)) {
    const m = /^([0-9a-f]{40,64})\s+(\S+)$/.exec(line);
    if (m) map[m[2]] = m[1];
  }
  return map;
}

function planBackup(repo, { remote = "origin", date, now, display } = {}) {
  const { pushUrls } = resolveTargets(repo, remote);
  if (pushUrls.length !== 1) throw new MoveRefusal("A push to this remote would go to more than one address, so no backup is made. Nothing was pushed.");
  const url = pushUrls[0];
  if (url.startsWith("-")) throw new MoveRefusal("The address of the GitHub copy cannot be used. Nothing was pushed.");
  if (rewriteMatches(repo, url)) throw new MoveRefusal("A rewrite setting in this project's git configuration would change where the push goes, so no backup is made. Nothing was pushed.");
  const shown = display || (isSafeName(remote) ? remote : null);
  const { day, time } = stamp(date || now);
  let area = `${AREA_ROOT}/${day}`;
  const first = remoteArea(repo, url, area);
  if (first === null) throw new MoveRefusal("GitHub did not answer, so the backup area could not be checked. Nothing was changed.");
  if (Object.keys(first).length) {
    area = `${AREA_ROOT}/${day}-${time}`;
    for (let n = 2; ; n++) {
      const again = remoteArea(repo, url, area);
      if (again === null) throw new MoveRefusal("GitHub did not answer, so the backup area could not be checked. Nothing was changed.");
      if (!Object.keys(again).length) break;
      if (n > 20) throw new MoveRefusal("The backup area names for today are all taken. Nothing was changed.");
      area = `${AREA_ROOT}/${day}-${time}-${n}`;
    }
  }

  const items = [];
  const skipped = [];
  const heads = git(["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads"], repo);
  if (heads.code !== 0) throw new MoveRefusal("The branches of this project could not be listed. Nothing was changed.");
  for (const line of heads.stdout.split(/\r?\n/)) {
    const m = /^([0-9a-f]{40,64}) (refs\/heads\/.+)$/.exec(line);
    if (!m) continue;
    const name = m[2].slice("refs/heads/".length);
    if (name.startsWith("-")) skipped.push({ name, reason: "its name starts with a dash" });
    else if (!isSafeName(name)) {
      const hex = hexOf(name);
      if (hex.length > MAX_HEX) skipped.push({ name, reason: "its name is too long to carry" });
      else items.push({ kind: "branch", name, sha: m[1], dest: `${area}/encoded/${hex}`, encoded: true });
    } else if (!checkRefFormat(`${area}/heads/${name}`)) skipped.push({ name, reason: "its name cannot be used in a git reference" });
    else items.push({ kind: "branch", name, sha: m[1], dest: `${area}/heads/${name}` });
  }
  const st = git(["stash", "list", "--format=%H"], repo);
  if (st.code !== 0) throw new MoveRefusal("The stashes of this project could not be listed, so the backup cannot say what it holds. Nothing was pushed.");
  const stashIds = st.stdout.split(/\r?\n/).filter((l) => /^[0-9a-f]{40,64}$/.test(l));
  stashIds.forEach((sha, n) => items.push({ kind: "stash", name: String(n), sha, dest: `${area}/stash/${n}` }));

  const refspecs = items.map((i) => `${i.sha}:${i.dest}`);
  return { repo, remote, url, display: shown, area, refspecs, items, stashes: stashIds.length, skipped, encoded: items.filter((i) => i.encoded) };
}

function runBackup(plan, { visibility } = {}) {
  if (visibility !== "private") {
    return { pushed: false, landed: 0, differences: [], notes: [`Nothing was pushed: the GitHub copy is ${visibility === "public" ? "public" : "not known to be private"}.`] };
  }
  for (const spec of plan.refspecs) {
    const dest = spec.slice(spec.indexOf(":") + 1);
    if (spec.startsWith("+") || !dest.startsWith(`${AREA_ROOT}/`)) throw new Error("refusing a refspec that is not a plain push into the backup area");
  }
  const notes = [];
  let accepted = 0;
  const acceptedItems = [];
  for (let i = 0; i < plan.refspecs.length; i += BATCH) {
    const chunk = plan.refspecs.slice(i, i + BATCH);
    const r = git(
      ["-c", "push.followTags=false", "-c", "push.recurseSubmodules=no", "-c", "submodule.recurse=false", "push", "--no-verify", "--no-follow-tags", "--recurse-submodules=no", plan.url, ...chunk],
      plan.repo,
      { write: true }
    );
    if (r.code !== 0) notes.push(`${chunk.length} item${chunk.length === 1 ? " was" : "s were"} not copied: GitHub did not accept that push.`);
    else { accepted += chunk.length; acceptedItems.push(...plan.items.filter((it) => chunk.some((spec) => spec.endsWith(`:${it.dest}`)))); }
  }
  const listed = remoteArea(plan.repo, plan.url, plan.area);
  const differences = [];
  let landed = accepted;
  let landedItems = acceptedItems;
  if (listed === null) differences.push("GitHub did not list the backup area afterwards, so it could not be compared.");
  else {
    landed = 0;
    landedItems = [];
    for (const it of plan.items) {
      if (!listed[it.dest]) differences.push(`Missing on GitHub: ${it.dest}`);
      else if (listed[it.dest] !== it.sha) differences.push(`Different on GitHub: ${it.dest}`);
      else { landed++; landedItems.push(it); }
    }
  }
  return { pushed: landed > 0, landed, landedItems, differences, notes };
}

const q = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
const SAFE_DEST = /^refs\/backup\/[0-9]{8}(-[0-9]{6}(-[0-9]+)?)?\/(heads\/[A-Za-z0-9._/-]+|encoded\/[0-9a-f]+|stash\/[0-9]+)$/;

function where(plan) {
  return plan.display || "<remote>";
}

function restoreLines(plan) {
  const a = plan.area;
  const r = where(plan);
  const lines = [
    `See what is there:         git ls-remote ${r} ${q(`${a}/*`)}`,
    `Bring one branch back:     git fetch ${r} ${q(`${a}/heads/<name>:refs/heads/restored/<name>`)}`,
    `Bring all branches back:   git fetch ${r} ${q(`${a}/heads/*:refs/heads/restored/*`)}`,
    `Bring a stash back:        git fetch ${r} ${a}/stash/0   then   git stash apply FETCH_HEAD`,
  ];
  if (plan.encoded && plan.encoded.length) {
    lines.push(`Bring an unusually named branch back:  git fetch ${r} ${q(`${a}/encoded/<hex from the list>:refs/heads/restored/<a name you choose>`)}`);
  }
  return lines;
}

function removeLines(plan) {
  return plan.items.filter((i) => SAFE_DEST.test(i.dest)).map((i) => `git push ${where(plan)} --delete ${i.dest}`);
}

function writeMap(plan, dir) {
  if (!plan.encoded || !plan.encoded.length) return null;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `backup-names-${plan.area.slice(AREA_ROOT.length + 1)}.txt`);
  const body = plan.encoded.map((i) => `${i.dest}\t${JSON.stringify(i.name)}`).join("\n");
  fs.writeFileSync(file, `Branch names whose copies are stored under an encoded reference (reference, then the name):\n${body}\n`);
  return file;
}

module.exports = { backupTarget, pickRemote, destinationProblem, planBackup, runBackup, restoreLines, removeLines, remoteArea, resolveTargets, writeMap, isSafeName, AREA_ROOT };
