"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULT_MIN_GAP_MS = 2000;
const DEFAULT_MAX_BUCKETS = 30;
const DEFAULT_CLEANUP_AGE_MS = 10 * 60 * 1000;
const MAX_CLEANUP_ENTRIES = 2000;
const BUCKET_RX = /^bucket-(\d+)$/;

function userTag() {
  try {
    if (typeof process.getuid === "function") return String(process.getuid());
  } catch { }
  let name = "user";
  try { name = os.userInfo().username || name; } catch { }
  return name.replace(/[^A-Za-z0-9_.-]/g, "_") || "user";
}

function defaultDir() {
  return path.join(os.tmpdir(), "mc-agy-start-slot-" + userTag());
}

function monotonicMs() {
  return Number(process.hrtime.bigint() / 1000n) / 1000;
}

function sleepSync(ms) {
  if (!(ms > 0)) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function cleanOldBuckets(dir, nowMs, ageMs) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names.slice(0, MAX_CLEANUP_ENTRIES)) {
    if (!BUCKET_RX.test(n)) continue;
    const p = path.join(dir, n);
    try {
      const st = fs.lstatSync(p);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      if (st.size !== 0) continue;
      if (nowMs - st.mtimeMs > ageMs) fs.unlinkSync(p);
    } catch { }
  }
}

function takeAgyStartSlot(opts = {}) {
  const {
    dir = defaultDir(),
    now = Date.now,
    sleep = sleepSync,
    minGapMs = DEFAULT_MIN_GAP_MS,
    maxBuckets = DEFAULT_MAX_BUCKETS,
    cleanupAgeMs = DEFAULT_CLEANUP_AGE_MS,
  } = opts;
  const mono = typeof opts.mono === "function" ? opts.mono : opts.now ? opts.now : monotonicMs;
  const ownerUid = typeof opts.getuid === "function" ? opts.getuid : typeof process.getuid === "function" ? () => process.getuid() : null;
  const began = mono();
  const result = (extra) => ({ waitedMs: mono() - began, bucket: null, timedOut: false, error: null, ...extra });

  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    return result({ error: "slot folder unavailable" });
  }
  try {
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return result({ timedOut: true, error: "slot folder is not a real folder" });
    if (ownerUid !== null && st.uid !== ownerUid()) return result({ timedOut: true, error: "slot folder belongs to another user" });
    if (process.platform !== "win32" && (st.mode & 0o077) !== 0) return result({ timedOut: true, error: "slot folder is open to other users" });
  } catch {
    return result({ error: "slot folder unavailable" });
  }

  try {
    cleanOldBuckets(dir, now(), cleanupAgeMs);
    const first = Math.floor(now() / minGapMs) + 1;
    for (let b = first; b < first + maxBuckets; b++) {
      let fd;
      try {
        fd = fs.openSync(path.join(dir, "bucket-" + b), "wx", 0o600);
      } catch (e) {
        if (e && e.code === "EEXIST") continue;
        return result({ error: "slot bucket unavailable" });
      }
      try { fs.closeSync(fd); } catch { }
      const left = maxBuckets * minGapMs - (mono() - began);
      sleep(Math.min(b * minGapMs - now(), left));
      return result({ bucket: b });
    }
    return result({ timedOut: true });
  } catch {
    return result({ error: "slot reservation failed" });
  }
}

module.exports = { takeAgyStartSlot, sleepSync, defaultDir, userTag, monotonicMs, DEFAULT_MIN_GAP_MS, DEFAULT_MAX_BUCKETS, DEFAULT_CLEANUP_AGE_MS };
