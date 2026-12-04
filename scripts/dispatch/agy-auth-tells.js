"use strict";

const fs = require("fs");
const path = require("path");

const NON_AUTH_SIGNAL = /(resolved-via-default|resolved-via-fallback|local-chrome-mode|eval-mode|authentication-failed|unauthorized|expired=true)/;

const STARTUP_TRANSIENT = /(resolved-via-default|resolved-via-fallback|local-chrome-mode|eval-mode|not-logged-into-antigravity|not-authenticated)/;
const REVOKING = /(authentication-failed|unauthorized)/;
const EXPIRED = /expired=true/;

const AUTH_SITES = new Map([
  ["auth.go", /^chainedauth: authenticated via keyring\b/i],
  ["server_oauth.go", /^oauth: authenticated successfully as \S/i],
  ["printmode.go", /^print mode: silent auth succeeded\b/i],
]);

function norm(s) {
  return String(s || "").toLowerCase().replace(/[\s_]+/g, "-");
}

function parseGlog(line) {
  const m = String(line).match(/^[IWEF]\d{4}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+(\d+)\s+([A-Za-z0-9_.\-]+:\d+)\]\s?(.*)$/);
  if (!m) return null;
  return { pid: Number(m[1]), emitter: m[2], message: m[3] };
}

function glogPid(line) {
  const p = parseGlog(line);
  return p ? p.pid : null;
}

function isAuthSuccessLine(parsed) {
  if (!parsed) return false;
  const file = parsed.emitter.split(":")[0];
  const rx = AUTH_SITES.get(file);
  return !!rx && rx.test((parsed.message || "").trim());
}

function filterAgyLogToRunWindow(agyLog, startedMs, marginMs = 5000, nowMs) {
  if (!agyLog) return "";
  const lo = startedMs - marginMs;
  const realNow = Date.now();
  const hi = (nowMs === undefined ? realNow : Math.min(nowMs, realNow)) + 1000;
  const baseYear = new Date(startedMs).getFullYear();
  const kept = [];
  for (const line of agyLog.split("\n")) {
    const m = line.match(/^[IWEF](\d{2})(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/);
    if (!m) continue;
    const [, mo, da, hh, mm, ss, frac] = m;
    const ms = frac ? Number(frac.slice(0, 3).padEnd(3, "0")) : 0;
    let inWindow = false;
    for (const y of [baseYear, baseYear - 1, baseYear + 1]) {
      const t = new Date(y, Number(mo) - 1, Number(da), Number(hh), Number(mm), Number(ss), ms).getTime();
      if (t >= lo && t <= hi) { inWindow = true; break; }
    }
    if (inWindow) kept.push(line);
  }
  return kept.join("\n");
}

function snapshotAgyLog(logPath) {
  try {
    const size = fs.statSync(logPath).size;
    const n = Math.min(256, size);
    const buf = Buffer.alloc(n);
    if (n > 0) {
      const fd = fs.openSync(logPath, "r");
      try { fs.readSync(fd, buf, 0, n, 0); } finally { fs.closeSync(fd); }
    }
    return { ok: true, size, prefixBuf: buf };
  } catch {
    return { ok: false };
  }
}

function readAgyLogDelta(logPath, pre) {
  let buf;
  try {
    buf = fs.readFileSync(logPath);
  } catch {
    return { ok: false };
  }
  if (!pre || !pre.ok) return { ok: true, delta: buf.toString("utf8") };
  const preBuf = pre.prefixBuf || Buffer.alloc(0);
  const cmpLen = Math.min(preBuf.length, buf.length);
  const rotated = buf.length < pre.size || !buf.subarray(0, cmpLen).equals(preBuf.subarray(0, cmpLen));
  if (rotated) return { ok: true, delta: buf.toString("utf8"), rotated: true };
  return { ok: true, delta: buf.subarray(pre.size).toString("utf8") };
}

function detectAgyAuthFallback({ agyLog = null, agyLogReadError = false, startedMs, runPid, nowMs } = {}) {
  if (typeof startedMs !== "number" || !Number.isFinite(startedMs)) {
    return { auth_fallback: "indeterminate", reason: "no startedMs — cannot bound the shared cli.log to this run", surface: "no-run-window" };
  }
  if (agyLogReadError) {
    return { auth_fallback: "indeterminate", reason: "agy cli.log expected but unreadable", surface: "log-unreadable" };
  }
  if (!Number.isInteger(runPid) || runPid <= 0) {
    return { auth_fallback: "indeterminate", reason: "no run pid — cannot attribute shared cli.log lines to this serve", surface: "no-run-pid" };
  }

  const logWindow = agyLog != null ? filterAgyLogToRunWindow(agyLog, startedMs, undefined, nowMs) : "";
  const pidLines = logWindow.split("\n").map(parseGlog).filter((p) => p && p.pid === runPid);
  if (pidLines.length === 0) {
    return { auth_fallback: "indeterminate", reason: "no run-window cli.log lines attributable to this serve's pid", surface: "no-pid-lines" };
  }

  let lastSuccessIdx = -1;
  for (let i = 0; i < pidLines.length; i++) {
    if (isAuthSuccessLine(pidLines[i])) lastSuccessIdx = i;
  }
  if (lastSuccessIdx >= 0) {
    let hardAfter = false;
    for (let i = lastSuccessIdx + 1; i < pidLines.length; i++) {
      const n = norm(pidLines[i].message);
      if (REVOKING.test(n) || EXPIRED.test(n)) { hardAfter = true; break; }
    }
    if (!hardAfter) {
      return { auth_fallback: false, reason: "authenticated — code-site auth-success with no hard-revoking signal after it", surface: "auth-success" };
    }
  }

  const joined = norm(pidLines.map((p) => p.message).join("\n"));
  if (REVOKING.test(joined) || EXPIRED.test(joined) || STARTUP_TRANSIENT.test(joined)) {
    return { auth_fallback: true, reason: "no code-site auth-success and a terminal/transient tell present in this serve's log", surface: "no-success-with-tell" };
  }

  return { auth_fallback: "indeterminate", reason: "no auth-success and no tell in this serve's run window — cannot verify", surface: "no-signal" };
}

const RUN_FILE_RX = /^cli-\d{8}_\d{6}\.log$/;
const MAX_RUN_FILE_CANDIDATES = 64;
const MAX_RUN_FILE_BYTES = 8 * 1024 * 1024;
const RUN_FILE_HEAD_BYTES = 64 * 1024;
const RUN_FILE_MTIME_SLACK_MS = 2000;
const RUN_FIRST_LINE_SLACK_MS = 5000;
const LANGSERVER_RX = /^Starting language server process with pid (\d+)$/;
const PRINT_START_RX = /^Print mode: starting \(promptLength=(\d+),/;
const SENDING_RX = /^Print mode: conversation=[^,]+, sending message$/;
const EMBEDDED_HEADER_RX = /[IWEF]\d{4} \d{2}:\d{2}:\d{2}\.\d+\s+\d+ [A-Za-z0-9_.\-]+:\d+\]/;
const GLOG_TIME_RX = /^([IWEF])(\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?\s/;

const MAX_SKIPPED_NON_LOG_LINES = 20;
const MAX_WARNING_BLOCK_LINES = 20;
const WARNING_BLOCK_SHAPES = [
  /^ {2}~\/\.gemini\/antigravity-cli\/settings\.json:$/,
  /^ {2}~\\\.gemini\\antigravity-cli\\settings\.json:$/,
  /^ {4}• [a-z_]+\([^()\s]*\)$/,
  /^$/,
  /^Fix: replace "[a-z_]+" with "command" \(e\.g\. command\(git status\)\), or remove the rule\. Edit the file directly or use \/permissions\.$/,
];
const MAX_BACKWARD_STEP_US = 2000;
const LEAP_YEAR_US = 366 * 86400 * 1e6;
const PERMISSIONS_WARNING_MSG_RX = /^Invalid .*:$/;
const indeterminate = (reason, surface) => ({ auth_fallback: "indeterminate", reason, surface });

function anchoredMatch(parsed, file, rx) {
  if (!parsed) return null;
  if (parsed.emitter.split(":")[0] !== file) return null;
  return rx.exec(parsed.message);
}

function splitRunLines(text) {
  return String(text).split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

function glogTimeKey(line) {
  const m = GLOG_TIME_RX.exec(line);
  if (!m) return null;
  const frac = (m[7] || "").slice(0, 6).padEnd(6, "0");
  const secs = Date.UTC(2000, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) / 1000;
  return secs * 1e6 + Number(frac);
}

function glogLineMs(line, nearMs) {
  const m = GLOG_TIME_RX.exec(line);
  if (!m) return null;
  const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, "0")) : 0;
  const baseYear = new Date(nearMs).getFullYear();
  let best = null;
  for (const y of [baseYear - 1, baseYear, baseYear + 1]) {
    const t = new Date(y, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), ms).getTime();
    if (best === null || Math.abs(t - nearMs) < Math.abs(best - nearMs)) best = t;
  }
  return best;
}

function readHead(full, n) {
  const fd = fs.openSync(full, "r");
  try {
    const buf = Buffer.alloc(n);
    let off = 0;
    while (off < n) {
      const got = fs.readSync(fd, buf, off, n - off, off);
      if (got <= 0) break;
      off += got;
    }
    return buf.subarray(0, off);
  } finally {
    fs.closeSync(fd);
  }
}

function headNamesPid(head, cut, runPid) {
  const ls = splitRunLines(head.toString("utf8"));
  if (cut) ls.pop();
  for (const l of ls) {
    const mm = anchoredMatch(parseGlog(l), "server.go", LANGSERVER_RX);
    if (mm && Number(mm[1]) === runPid) return true;
  }
  return false;
}

function readMatchedFile(c) {
  const changed = { reason: "the run's agy log file changed while it was read", surface: "log-changed-while-read" };
  const fd = fs.openSync(c.full, "r");
  try {
    const st1 = fs.fstatSync(fd, { bigint: true });
    if (st1.size > BigInt(MAX_RUN_FILE_BYTES)) return { reason: "the run's agy log file is too large to read in full", surface: "log-unreadable" };
    if (st1.size !== c.sizeB || st1.mtimeNs !== c.mtimeNs) return changed;
    const n = Number(st1.size);
    const buf = Buffer.alloc(n);
    let off = 0;
    while (off < n) {
      const got = fs.readSync(fd, buf, off, n - off, off);
      if (got <= 0) return changed;
      off += got;
    }
    const extra = Buffer.alloc(1);
    if (fs.readSync(fd, extra, 0, 1, n) > 0) return changed;
    const st2 = fs.fstatSync(fd, { bigint: true });
    if (st2.size !== st1.size || st2.mtimeNs !== st1.mtimeNs) return changed;
    return { text: buf.toString("utf8") };
  } finally {
    fs.closeSync(fd);
  }
}

function findAgyRunLog({ logDir, startedMs, runPid } = {}) {
  const none = (reason, surface) => ({ runLog: null, file: null, reason, surface });
  if (typeof startedMs !== "number" || !Number.isFinite(startedMs)) return none("no startedMs — cannot bound the run's log file", "no-run-window");
  if (!Number.isInteger(runPid) || runPid <= 0) return none("no run pid — cannot find the run's own log file", "no-run-pid");
  let names;
  try {
    names = fs.readdirSync(logDir).filter((n) => RUN_FILE_RX.test(n)).sort();
  } catch {
    return none("agy log folder unreadable", "log-unreadable");
  }
  const seen = new Set();
  const candidates = [];
  for (const n of names) {
    const full = path.join(logDir, n);
    let st;
    try {
      st = fs.lstatSync(full, { bigint: true });
    } catch {
      return none("an agy log file could not be examined", "log-unreadable");
    }
    if (!st.isFile()) continue;
    if (Number(st.mtimeMs) < startedMs - RUN_FILE_MTIME_SLACK_MS) continue;
    const id = `${st.dev}:${st.ino}`;
    if (seen.has(id)) continue;
    seen.add(id);
    candidates.push({ name: n, full, sizeB: st.size, mtimeNs: st.mtimeNs });
  }
  if (candidates.length > MAX_RUN_FILE_CANDIDATES) {
    return none(`more than ${MAX_RUN_FILE_CANDIDATES} agy log files changed since this run started`, "too-many-candidates");
  }
  const hits = [];
  for (const c of candidates) {
    let named;
    try {
      const cut = c.sizeB > BigInt(RUN_FILE_HEAD_BYTES);
      named = headNamesPid(readHead(c.full, Math.min(Number(c.sizeB), RUN_FILE_HEAD_BYTES)), cut, runPid);
    } catch {
      return none("an agy log file could not be read", "log-unreadable");
    }
    if (named) hits.push(c);
  }
  if (hits.length === 0) return none("no agy log file names this run's pid", "no-run-file");
  if (hits.length > 1) return none("several agy log files name this run's pid", "several-run-files");
  let got;
  try {
    got = readMatchedFile(hits[0]);
  } catch {
    return none("an agy log file could not be read", "log-unreadable");
  }
  if (got.text === undefined) return none(got.reason, got.surface);
  return { runLog: got.text, file: hits[0].name, reason: "the run's own log file found", surface: "run-file" };
}

function detectAgyRunAuth({ runLog = null, startedMs, runPid, promptBytes, endedMs, nowMs } = {}) {
  if (typeof startedMs !== "number" || !Number.isFinite(startedMs)) return indeterminate("no startedMs — cannot bound the run's log file", "no-run-window");
  if (!Number.isInteger(runPid) || runPid <= 0) return indeterminate("no run pid — cannot attribute the log file to this run", "no-run-pid");
  if (!Number.isInteger(promptBytes) || promptBytes <= 0) return indeterminate("no prompt byte count — cannot check the log file's second anchor", "no-prompt-bytes");
  if (typeof runLog !== "string" || runLog.length === 0) return indeterminate("no log file of this run", "no-run-file");

  const glog = [];
  let langServers = 0;
  let langPid = null;
  let printStarts = 0;
  let printBytes = null;
  let prevKey = null;
  let skippedLines = 0;
  let sendLines = 0;
  const timeLimitMs = Date.now() + 1000;
  const endLimitMs = typeof endedMs === "number" && Number.isFinite(endedMs) ? endedMs + 1000 : null;
  let olderThanRun = false;
  let prevMonth = null;
  let yearsRolled = 0;
  const answer = (r) => ({ ...r, skipped_lines: skippedLines });
  let inWarningBlock = false;
  let blockLines = 0;
  const runLines = splitRunLines(runLog);
  if (runLines.length > 0 && runLines[runLines.length - 1] === "") runLines.pop();
  for (const l of runLines) {
    const parsed = parseGlog(l);
    if (!parsed) {
      if (
        inWarningBlock &&
        ++blockLines <= MAX_WARNING_BLOCK_LINES &&
        WARNING_BLOCK_SHAPES.some((rx) => rx.test(l)) &&
        !/\d{2}:\d{2}:\d{2}\.\d+/.test(l) &&
        !/[A-Za-z0-9_.\-]+\.go:\d+\]/.test(l) &&
        !/^[IWEF]\d{1,4}(\s|$)/.test(l)
      ) {
        if (skippedLines + 1 > MAX_SKIPPED_NON_LOG_LINES) {
          return answer(indeterminate("the run's log file holds too many lines that are not log lines", "too-many-non-log-lines"));
        }
        skippedLines++;
        continue;
      }
      return answer(indeterminate("the run's log file holds a line that is not a log line", "non-glog-line"));
    }
    blockLines = 0;
    inWarningBlock = parsed.emitter.split(":")[0] === "permissions.go" && PERMISSIONS_WARNING_MSG_RX.test(parsed.message.trimEnd());
    if (EMBEDDED_HEADER_RX.test(parsed.message)) {
      return answer(indeterminate("two log lines run together — another process wrote to the same file", "embedded-header"));
    }
    if (!/^[IWEF]\d{4} \d{2}:\d{2}:\d{2}/.test(l)) {
      return answer(indeterminate("a log line's date and time are not separated by exactly one space", "non-glog-line"));
    }
    const rawKey = glogTimeKey(l);
    if (rawKey === null) return answer(indeterminate("a log line has no readable time", "non-glog-line"));
    const month = Number(GLOG_TIME_RX.exec(l)[2]);
    if (prevMonth === 12 && month === 1) yearsRolled++;
    prevMonth = month;
    const key = rawKey + yearsRolled * LEAP_YEAR_US;
    if (prevKey !== null && prevKey - key > MAX_BACKWARD_STEP_US) {
      return answer(indeterminate("log times go backwards — another process wrote to the same file", "time-decreases"));
    }
    prevKey = key;
    const lineMs = glogLineMs(l, startedMs);
    if (lineMs !== null && lineMs > timeLimitMs) {
      return answer(indeterminate("a log line is later than the present time", "time-after-run"));
    }
    if (lineMs !== null && endLimitMs !== null && lineMs > endLimitMs) {
      return answer(indeterminate("a log line is later than one second after the agy process returned", "time-after-run"));
    }
    if (lineMs !== null && lineMs < startedMs - RUN_FIRST_LINE_SLACK_MS) olderThanRun = true;
    if (sendLines > 0 && isAuthSuccessLine(parsed)) {
      return answer(indeterminate("a sign-in success line comes after the line that sends the prompt", "success-after-prompt"));
    }
    if (anchoredMatch(parsed, "session.go", SENDING_RX)) sendLines++;
    const ls = anchoredMatch(parsed, "server.go", LANGSERVER_RX);
    if (ls) { langServers++; langPid = Number(ls[1]); }
    const ps = anchoredMatch(parsed, "printmode.go", PRINT_START_RX);
    if (ps) { printStarts++; printBytes = Number(ps[1]); }
    glog.push(l);
  }
  if (glog.length === 0) return answer(indeterminate("no log lines in the run's file", "no-run-file"));
  if (langServers !== 1 || langPid !== runPid) {
    return answer(indeterminate("the run's log file does not have exactly one language-server line naming this run's pid", "anchor-pid"));
  }
  if (printStarts !== 1 || printBytes !== promptBytes) {
    return answer(indeterminate("the run's log file does not have exactly one print-mode start line with this run's prompt size", "anchor-prompt"));
  }
  if (sendLines !== 1) {
    return answer(indeterminate("the run's log file does not have exactly one line that sends the prompt", "no-send-line"));
  }
  if (olderThanRun || glogLineMs(glog[0], startedMs) === null) {
    return answer(indeterminate("the run's log file has a line from before this run started", "file-older-than-run"));
  }
  const rebuilt = glog.map((l) => {
    const m = /^([IWEF]\d{4}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+)(\d+)(\s+.*)$/.exec(l);
    return m ? m[1] + runPid + m[3] : l;
  });
  return answer({ ...detectAgyAuthFallback({ agyLog: rebuilt.join("\n"), startedMs, runPid, nowMs }), checks_passed: true });
}

module.exports = {
  NON_AUTH_SIGNAL,
  STARTUP_TRANSIENT,
  REVOKING,
  EXPIRED,
  AUTH_SITES,
  norm,
  parseGlog,
  glogPid,
  isAuthSuccessLine,
  filterAgyLogToRunWindow,
  snapshotAgyLog,
  readAgyLogDelta,
  detectAgyAuthFallback,
  findAgyRunLog,
  detectAgyRunAuth,
};
