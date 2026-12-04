"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { writeNewFile, sha256, entryProblem, listNames, manifestDiff } = require("./memory-apply-stage.js");

const RUN_ID = /^[0-9a-f]{32}$/;

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code === "ESRCH") return false;
    if (e.code === "EPERM") return true;
    throw e;
  }
}

function listing(command, args, env) {
  const r = spawnSync(command, args, { encoding: "utf8", timeout: 20000, windowsHide: true, env });
  if (r.error) throw new Error(`'${command}' did not run: ${r.error.code || r.error.message}`);
  return { status: r.status, out: String(r.stdout || "").trim() };
}

function windowsStartTime(pid, run = listing) {
  const script =
    "$ErrorActionPreference = 'Stop'; " +
    `$p = Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${pid}' -Property CreationDate; ` +
    "if ($null -eq $p) { 'none' } elseif ($null -eq $p.CreationDate) { 'unreadable' } " +
    "else { $p.CreationDate.ToFileTimeUtc() }";
  const { status, out } = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  if (status === 0 && out === "none") return null;
  if (status === 0 && /^\d+$/.test(out)) return out;
  throw new Error(`the start time of process ${pid} cannot be read`);
}

function linuxStartTime(pid) {
  let stat;
  try {
    stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  if (!/^\d+$/.test(String(start))) throw new Error(`the start time of process ${pid} cannot be read`);
  return start;
}

function psStartTime(pid) {
  const env = { ...process.env, LC_ALL: "C", TZ: "UTC" };
  const { status, out } = listing("ps", ["-o", "lstart=", "-p", String(pid)], env);
  if (status === 0 && out) return out;
  if (status === 1 && !out) return null;
  throw new Error(`the start time of process ${pid} cannot be read`);
}

let ownStartTime = null;

function processStartTime(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`'${pid}' is not a process id`);
  if (pid === process.pid && ownStartTime !== null) return ownStartTime;
  if (!processExists(pid)) return null;
  const read =
    process.platform === "win32" ? windowsStartTime : process.platform === "linux" ? linuxStartTime : psStartTime;
  const start = read(pid);
  if (pid === process.pid) ownStartTime = start;
  return start;
}

function leaseState(journal, startTimeOf) {
  let start;
  try {
    start = startTimeOf(journal.pid);
  } catch (e) {
    return { state: "unknown", why: String(e.message || e) };
  }
  return { state: start !== null && start === journal.processStart ? "live" : "dead", why: "" };
}

const leasePath = (holdingDir, name) => path.join(holdingDir, `${name}.journal.json`);

function runFiles(holdingDir, name, runId, op) {
  const stem = path.join(holdingDir, `${name}.${runId}`);
  const common = { runId, holdingDir, journal: leasePath(holdingDir, name) };
  if (op === "undo") {
    return { ...common, incoming: `${stem}.old`, aside: `${stem}.undone`, discard: null, archive: `${stem}.undo.json` };
  }
  return { ...common, incoming: `${stem}.new`, aside: `${stem}.old`, discard: `${stem}.new`, archive: `${stem}.json` };
}

const isRunId = (value) => typeof value === "string" && RUN_ID.test(value);

const newRunId = () => crypto.randomBytes(16).toString("hex");

const encode = (journal) => Buffer.from(`${JSON.stringify(journal, null, 2)}\n`, "utf8");

function journalProblem(j) {
  if (!j || typeof j !== "object" || Array.isArray(j)) return "it is not an object";
  if (!isRunId(j.runId)) return "it has no run id";
  if (j.op !== undefined && j.op !== "undo" && j.op !== "prune") return "it names an unknown operation";
  if (!Number.isSafeInteger(j.pid) || j.pid <= 0) return "it has no process id";
  if (typeof j.processStart !== "string" || !j.processStart) return "it has no process start time";
  if (typeof j.store !== "string" || !j.store) return "it names no store";
  for (const key of ["pre", "expected"]) {
    const m = j[key];
    if (m === undefined) continue;
    if (!m || typeof m !== "object" || Array.isArray(m) || Object.values(m).some((h) => typeof h !== "string")) {
      return `its '${key}' manifest is not a name-to-hash object`;
    }
  }
  return null;
}

function readJournal(file) {
  let journal;
  try {
    journal = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    return { unreadable: e.code || e.message };
  }
  const why = journalProblem(journal);
  return why ? { unreadable: why } : { journal };
}

const journalTemp = (files) =>
  path.join(files.holdingDir, `${files.runId}.${crypto.randomBytes(8).toString("hex")}.journal-temp`);

function createLease(files, journal) {
  const temp = journalTemp(files);
  let linked = false;
  try {
    writeNewFile(temp, encode(journal));
    try {
      fs.linkSync(temp, files.journal);
      linked = true;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    fs.unlinkSync(temp);
  } catch (e) {
    if (linked) fs.unlinkSync(files.journal);
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
    throw e;
  }
  return linked;
}

function takeOverLease(files, name, dead, mine) {
  const claim = path.join(files.holdingDir, `${name}.${sha256(encode(dead)).slice(0, 32)}.claim`);
  try {
    writeNewFile(claim, encode(mine));
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    throw new Error(
      `another recover is taking over this journal, so nothing was changed. If none is running, remove '${claim}' by hand`,
    );
  }
  try {
    const now = readJournal(files.journal);
    if (!now || !now.journal || !encode(now.journal).equals(encode(dead))) {
      throw new Error(
        `the journal '${files.journal}' changed after it was read (another run acted on it); nothing was changed`,
      );
    }
    rewriteJournal(files, mine);
  } finally {
    fs.unlinkSync(claim);
  }
}

const CLI = "node scripts/checks/memory-apply.js";
const recoverCommand = (store) => `${CLI} --recover --store '${store}'`;
const undoCommand = (store, runId) => `${CLI} --undo ${runId} --store '${store}'`;
const pruneCommand = (store) => `${CLI} --prune --store '${store}'`;

function cannotTell({ holdingDir, name, storeReal }, journal, why) {
  const journalFile = leasePath(holdingDir, name);
  return (
    `cannot tell whether the run that holds the journal '${journalFile}' is alive (${why}), so recover refuses. ` +
    `Do not remove that file: undo may depend on it. Only once you have made sure that no run of this tool ` +
    `is active (process id ${journal.pid} is not running it), run: \`${recoverCommand(storeReal)} --owner-gone\``
  );
}

function describeLease({ holdingDir, name, storeReal }, lease, startTimeOf) {
  const journalFile = leasePath(holdingDir, name);
  const leftovers = [journalFile];
  if (lease.journal) {
    const files = runFiles(holdingDir, name, lease.journal.runId, lease.journal.op);
    for (const dir of [files.incoming, files.aside]) if (fs.existsSync(dir)) leftovers.push(dir);
  }
  const listed = `leftovers: ${leftovers.join(", ")}`;
  if (!lease.journal) {
    return (
      `the journal '${journalFile}' cannot be read (${lease.unreadable}), so recover cannot act on it. ` +
      `Once no run is working on this store, check the leftovers and remove that file by hand; ${listed}`
    );
  }
  const { state, why } = leaseState(lease.journal, startTimeOf);
  if (state === "live") {
    return (
      `in flight: the journal '${journalFile}' belongs to a running process (id ${lease.journal.pid}); ` +
      `recover refuses while it runs; ${listed}`
    );
  }
  if (state === "unknown") return `${cannotTell({ holdingDir, name, storeReal }, lease.journal, why)} ${listed}`;
  return (
    `crashed: run recover on this store (${recoverCommand(storeReal)}). ` +
    `The journal '${journalFile}' was left by a run that is no longer alive (or it may have just finished: ` +
    `then run this again); ${listed}`
  );
}

const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES"]);
const RETRIES = 10;
const RETRY_PAUSE_MS = 100;

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function renameWithRetry(from, to, rename = fs.renameSync) {
  for (let retry = 0; ; retry++) {
    try {
      rename(from, to);
      return;
    } catch (e) {
      if (!RETRYABLE.has(e.code) || retry === RETRIES) throw e;
      pause(RETRY_PAUSE_MS);
    }
  }
}

function rewriteJournal(files, journal) {
  const temp = journalTemp(files);
  writeNewFile(temp, encode(journal));
  try {
    renameWithRetry(temp, files.journal);
  } catch (e) {
    fs.unlinkSync(temp);
    throw e;
  }
}

function nextSequence({ holdingDir, journal }) {
  const name = path.basename(journal).slice(0, -".journal.json".length);
  let highest = 0;
  for (const entry of fs.readdirSync(holdingDir)) {
    if (!entry.startsWith(`${name}.`) || !/^[0-9a-f]{32}\.json$/.test(entry.slice(name.length + 1))) continue;
    const read = readJournal(path.join(holdingDir, entry));
    const seq = read && read.journal && read.journal.seq;
    if (Number.isSafeInteger(seq) && seq > highest) highest = seq;
  }
  return highest + 1;
}

function archiveJournal(files, journal, beforeArchive) {
  rewriteJournal(files, { ...journal, phase: "applied", seq: nextSequence(files), appliedAt: Date.now() });
  if (beforeArchive) beforeArchive();
  renameWithRetry(files.journal, files.archive);
}

const RUN_PARTS = ["old", "undone", "new", "json", "undo.json"];

function pruneRuns(holdingDir, name, keep, removed, store) {
  const live = observeDir(store);
  const unread =
    live.state !== "present"
      ? `the store '${store}' (${live.why || live.state})`
      : [...live.entries]
          .filter(([, e]) => !/^[0-9a-f]{64}$/.test(e.sha256))
          .map(([entry, e]) => `'${path.join(store, entry)}' (${e.sha256})`)
          .join(", ");
  if (unread) {
    throw new Error(
      `nothing was removed: ${unread} cannot be read, so the undo of what the store holds now cannot be told apart`,
    );
  }
  const runs = new Map();
  for (const entry of fs.readdirSync(holdingDir)) {
    if (!entry.startsWith(`${name}.`)) continue;
    const [runId, ...rest] = entry.slice(name.length + 1).split(".");
    const part = rest.join(".");
    if (!isRunId(runId) || !RUN_PARTS.includes(part)) continue;
    runs.set(runId, { ...runs.get(runId), [part]: path.join(holdingDir, entry) });
  }
  const undoable = [];
  const unrecorded = [];
  for (const [runId, parts] of runs) {
    if (!parts.old) continue;
    const read = parts.json ? readJournal(parts.json) : null;
    if (read && read.journal && read.journal.runId === runId && read.journal.phase === "applied") {
      const { seq, appliedAt, pre, expected } = read.journal;
      undoable.push({ runId, seq: seq || 0, at: appliedAt || fs.statSync(parts.json).mtimeMs, pre, expected });
    } else unrecorded.push(runId);
  }
  undoable.sort((a, b) => b.seq - a.seq || b.at - a.at);
  const same = (seen, record) =>
    Boolean(record) && seen.state === "present" && !manifestDiff(seen.entries, manifestFrom(record)).length;
  const kept = new Set(keep ? undoable.filter((r) => same(live, r.expected)).map((r) => r.runId) : []);
  for (const r of undoable) if (kept.size < keep) kept.add(r.runId);
  const unexplained = undoable.filter((r) => !same(observeDir(runs.get(r.runId).old), r.pre)).map((r) => r.runId);
  const undoneUnexplained = [];
  for (const [runId, parts] of runs) {
    if (!parts.undone) continue;
    const read = parts["undo.json"] ? readJournal(parts["undo.json"]) : null;
    const record = read && read.journal && read.journal.runId === runId ? read.journal.pre : null;
    if (!same(observeDir(parts.undone), record)) undoneUnexplained.push(runId);
  }
  const left = keep ? unrecorded : [];
  for (const runId of [...left, ...unexplained, ...undoneUnexplained]) kept.add(runId);
  for (const [runId, parts] of runs) {
    if (kept.has(runId)) continue;
    for (const part of RUN_PARTS) {
      if (!parts[part]) continue;
      fs.rmSync(parts[part], { recursive: true, force: true });
      removed.push(parts[part]);
    }
  }
  const olds = (ids) => ids.map((runId) => runs.get(runId).old);
  const undones = undoneUnexplained.map((runId) => runs.get(runId).undone);
  return { left: olds(left), unexplained: [...olds(unexplained), ...undones] };
}

const manifestRecord = (manifest) => Object.fromEntries([...manifest].map(([name, e]) => [name, e.sha256]));
const manifestFrom = (record) => new Map(Object.entries(record).map(([name, hash]) => [name, { sha256: hash }]));

function entryToken(abs) {
  try {
    const why = entryProblem(fs.lstatSync(abs));
    return why ? `not a plain file: ${why}` : sha256(fs.readFileSync(abs));
  } catch (e) {
    return `unreadable: ${e.code || e.message}`;
  }
}

function observeDir(dirAbs) {
  let names;
  try {
    if (!fs.lstatSync(dirAbs).isDirectory()) return { state: "unreadable", why: "it is not a real directory" };
    names = listNames(dirAbs);
  } catch (e) {
    if (e.code === "ENOENT") return { state: "absent" };
    return { state: "unreadable", why: e.code || e.message };
  }
  return {
    state: "present",
    entries: new Map(names.map((name) => [name, { sha256: entryToken(path.join(dirAbs, name)) }])),
  };
}

module.exports = {
  renameWithRetry,
  rewriteJournal,
  archiveJournal,
  manifestRecord,
  manifestFrom,
  observeDir,
  processStartTime,
  windowsStartTime,
  cannotTell,
  leaseState,
  leasePath,
  runFiles,
  newRunId,
  encode,
  readJournal,
  createLease,
  describeLease,
  isRunId,
  takeOverLease,
  recoverCommand,
  undoCommand,
  pruneCommand,
  pruneRuns,
};
