#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { takeAgyStartSlot, sleepSync, defaultDir, userTag } = require("./agy-start-slot.js");

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    fn();
    pass++;
    console.log("  PASS  " + name);
  } catch (e) {
    fail++;
    console.error("  FAIL  " + name + " — " + (e && e.message ? e.message : e));
  }
}

function fresh() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "agy-slot-"));
}
function clock(start) {
  const c = { t: start, now: () => c.t, sleep: (ms) => { c.t += ms; } };
  return c;
}
const skip = (what, why) => { pass++; console.log("  SKIP  " + what + " — " + why); };
const myUid = () => (typeof process.getuid === "function" ? process.getuid() : 0);
const buckets = (dir) => fs.readdirSync(dir).filter((n) => /^bucket-\d+$/.test(n)).map((n) => Number(n.slice(7))).sort((a, b) => a - b);
const start = (dir, c, extra = {}) => { const r = takeAgyStartSlot({ dir, now: c.now, sleep: c.sleep, ...extra }); return { r, at: c.t }; };
const bucketOf = (ms) => Math.floor(ms / 2000) + 1;

t("a lone caller reserves the next 2-second bucket and starts when it begins", () => {
  const dir = fresh();
  const c = clock(1_000_300);
  const { r, at } = start(dir, c);
  assert.deepStrictEqual(buckets(dir), [bucketOf(1_000_300)]);
  assert.strictEqual(at, bucketOf(1_000_300) * 2000);
  assert.strictEqual(r.waitedMs, at - 1_000_300);
  assert.strictEqual(r.timedOut, false);
  assert.strictEqual(r.error, null);
});

t("two callers in the same second get distinct buckets and start at least 2000 ms apart", () => {
  const dir = fresh();
  const s1 = start(dir, clock(5_000_100));
  const s2 = start(dir, clock(5_000_400));
  assert.strictEqual(buckets(dir).length, 2);
  assert.ok(Math.abs(s2.at - s1.at) >= 2000, `starts ${s2.at - s1.at} ms apart`);
  assert.strictEqual(s1.r.timedOut || s2.r.timedOut, false);
});

t("three callers in the same second get distinct buckets and each starts at least 2000 ms after the one before", () => {
  const dir = fresh();
  const times = [];
  for (const arrive of [7_000_050, 7_000_400, 7_000_900]) times.push(start(dir, clock(arrive)).at);
  assert.strictEqual(new Set(buckets(dir)).size, 3);
  times.sort((x, y) => x - y);
  assert.ok(times[1] - times[0] >= 2000 && times[2] - times[1] >= 2000, JSON.stringify(times));
});

t("a caller that arrives later takes a later free bucket, not one already past", () => {
  const dir = fresh();
  start(dir, clock(2_000_100));
  const s = start(dir, clock(2_030_100));
  assert.deepStrictEqual(buckets(dir), [bucketOf(2_000_100), bucketOf(2_030_100)]);
  assert.strictEqual(s.at, bucketOf(2_030_100) * 2000);
});

t("a link planted at a bucket path is not followed and that bucket is skipped", () => {
  const dir = fresh();
  const victim = path.join(fresh(), "victim");
  fs.writeFileSync(victim, "keep me");
  const targetDir = fresh();
  const b = bucketOf(3_000_100);
  const at0 = path.join(dir, "bucket-" + b);
  let kind = "file";
  try {
    fs.symlinkSync(victim, at0, "file");
  } catch {
    try { fs.symlinkSync(targetDir, at0, "junction"); kind = "junction"; } catch (e) {
      return skip("link at a bucket path", "this machine cannot make a link (" + (e && e.code) + ")");
    }
  }
  const s = start(dir, clock(3_000_100));
  assert.strictEqual(fs.readFileSync(victim, "utf8"), "keep me");
  assert.deepStrictEqual(fs.readdirSync(targetDir), [], "nothing was written through the " + kind);
  assert.ok(fs.lstatSync(at0).isSymbolicLink(), "the link is still there");
  assert.ok(fs.lstatSync(path.join(dir, "bucket-" + (b + 1))).isFile(), "the next bucket was taken");
  assert.strictEqual(s.at, (b + 1) * 2000);
});

t("a dangling link at a bucket path is not followed either", () => {
  const dir = fresh();
  const gone = path.join(fresh(), "not-there");
  try {
    fs.symlinkSync(gone, path.join(dir, "bucket-" + bucketOf(3_000_100)), "file");
  } catch (e) {
    return skip("dangling link at a bucket path", "this machine cannot make a file link (" + (e && e.code) + ")");
  }
  start(dir, clock(3_000_100));
  assert.ok(!fs.existsSync(gone), "nothing was created through the link");
});

t("a folder planted at a bucket path is skipped", () => {
  const dir = fresh();
  const b = bucketOf(3_000_100);
  fs.mkdirSync(path.join(dir, "bucket-" + b));
  start(dir, clock(3_000_100));
  assert.ok(fs.lstatSync(path.join(dir, "bucket-" + b)).isDirectory());
  assert.ok(fs.lstatSync(path.join(dir, "bucket-" + (b + 1))).isFile());
});

t("all 30 buckets taken: the run goes ahead now, flagged as timed out", () => {
  const dir = fresh();
  const b = bucketOf(3_000_100);
  for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(dir, "bucket-" + (b + i)), "");
  const { r, at } = start(dir, clock(3_000_100));
  assert.strictEqual(r.timedOut, true);
  assert.strictEqual(at, 3_000_100, "no waiting");
  assert.strictEqual(buckets(dir).length, 30, "nothing was added");
});

t("the 30th bucket ahead is still used, a 31st is never reserved", () => {
  const dir = fresh();
  const b = bucketOf(3_000_100);
  for (let i = 0; i < 29; i++) fs.writeFileSync(path.join(dir, "bucket-" + (b + i)), "");
  const { r, at } = start(dir, clock(3_000_100));
  assert.strictEqual(r.timedOut, false);
  assert.strictEqual(at, (b + 29) * 2000);
  assert.strictEqual(Math.max(...buckets(dir)), b + 29);
});

t("old bucket files are removed: a plain file older than 10 minutes goes, a recent one stays", () => {
  const dir = fresh();
  fs.writeFileSync(path.join(dir, "bucket-5"), "");
  fs.writeFileSync(path.join(dir, "bucket-6"), "");
  const real = fs.statSync(path.join(dir, "bucket-5")).mtimeMs;
  const old = new Date(real - 11 * 60_000);
  fs.utimesSync(path.join(dir, "bucket-5"), old, old);
  start(dir, clock(real + 1000));
  assert.ok(!fs.existsSync(path.join(dir, "bucket-5")), "the old one is gone");
  assert.ok(fs.existsSync(path.join(dir, "bucket-6")), "the recent one stays");
});

t("cleanup never removes a link or a folder named like a bucket, nor other files", () => {
  const dir = fresh();
  const outside = fresh();
  fs.writeFileSync(path.join(outside, "inner"), "x");
  fs.mkdirSync(path.join(dir, "bucket-7"));
  fs.writeFileSync(path.join(dir, "bucket-7", "inner"), "x");
  fs.writeFileSync(path.join(dir, "notes.txt"), "x");
  fs.writeFileSync(path.join(dir, "bucket-8x"), "x");
  let linked = false;
  try { fs.symlinkSync(outside, path.join(dir, "bucket-9"), "junction"); linked = true; } catch { }
  const real = fs.statSync(path.join(dir, "notes.txt")).mtimeMs;
  const old = new Date(real - 3_600_000);
  for (const n of ["bucket-7", "notes.txt", "bucket-8x"]) fs.utimesSync(path.join(dir, n), old, old);
  start(dir, clock(real + 1000));
  assert.ok(fs.existsSync(path.join(dir, "bucket-7", "inner")), "folder kept with its content");
  assert.ok(fs.existsSync(path.join(dir, "notes.txt")) && fs.existsSync(path.join(dir, "bucket-8x")));
  if (linked) {
    assert.ok(fs.lstatSync(path.join(dir, "bucket-9")).isSymbolicLink(), "link kept");
    assert.ok(fs.existsSync(path.join(outside, "inner")), "the link's target is untouched");
  }
});

t("only bucket files are made: no lock folder and no last-start file", () => {
  const dir = fresh();
  start(dir, clock(9_500_100));
  const names = fs.readdirSync(dir);
  assert.strictEqual(names.length, 1);
  assert.ok(/^bucket-\d+$/.test(names[0]), names.join(","));
});

t("an error while reserving (not 'already exists') lets the run go ahead at once", () => {
  const dir = fresh();
  const orig = fs.openSync;
  fs.openSync = function () { const e = new Error("denied"); e.code = "EACCES"; throw e; };
  let out;
  try { out = start(dir, clock(4_000_100)); } finally { fs.openSync = orig; }
  assert.ok(out.r.error, "says why");
  assert.strictEqual(out.at, 4_000_100);
});

t("the default folder name carries the user", () => {
  assert.ok(/^[A-Za-z0-9_.-]+$/.test(userTag()), userTag());
  assert.ok(defaultDir().endsWith("mc-agy-start-slot-" + userTag()), defaultDir());
  assert.strictEqual(path.dirname(defaultDir()), path.resolve(os.tmpdir()));
});

t("the slot folder is made with no access for others", () => {
  if (process.platform === "win32") return skip("folder mode 0700", "Windows has no POSIX mode bits");
  const dir = path.join(fresh(), "slot");
  start(dir, clock(1_000_100));
  assert.strictEqual(fs.statSync(dir).mode & 0o077, 0);
});

t("a link at the folder path is refused: the run goes ahead and the link's target is left alone", () => {
  const base = fresh();
  const target = path.join(base, "target");
  fs.mkdirSync(target);
  const link = path.join(base, "slot");
  try {
    fs.symlinkSync(target, link, "junction");
  } catch (e) {
    return skip("link at the folder path", "this machine cannot make a folder link (" + (e && e.code) + ")");
  }
  const { r, at } = start(link, clock(1_000_100));
  assert.strictEqual(r.timedOut, true);
  assert.ok(r.error, "says why");
  assert.strictEqual(at, 1_000_100);
  assert.deepStrictEqual(fs.readdirSync(target), [], "nothing was written through the link");
});

t("a folder of another owner is refused: the run goes ahead and nothing is written there", () => {
  if (process.platform === "win32") return skip("owner check", "the owner check is POSIX only");
  const dir = fresh();
  const { r, at } = start(dir, clock(1_100_100), { getuid: () => myUid() + 1 });
  assert.strictEqual(r.timedOut, true);
  assert.ok(/another user/.test(r.error), r.error);
  assert.strictEqual(at, 1_100_100);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  const own = start(dir, clock(1_100_100), { getuid: myUid });
  assert.strictEqual(own.r.timedOut, false);
});

t("a folder that cannot be made never throws and lets the run go ahead", () => {
  const dir = fresh();
  const blocker = path.join(dir, "file");
  fs.writeFileSync(blocker, "x");
  const { r, at } = start(path.join(blocker, "inside"), clock(1_000_100));
  assert.ok(r.error);
  assert.strictEqual(at, 1_000_100);
});

t("a wall clock that steps back an hour after the bucket is chosen does not stretch the wait", () => {
  const dir = fresh();
  let wall = 1_000_300;
  let mono = 0;
  const slept = [];
  const now = () => (buckets(dir).length ? wall - 3_600_000 : wall);
  const sleep = (ms) => { slept.push(ms); mono += ms; };
  const r = takeAgyStartSlot({ dir, now, sleep, mono: () => mono });
  assert.strictEqual(slept.length, 1);
  assert.ok(slept[0] <= 30 * 2000, "slept " + slept[0] + " ms");
  assert.ok(r.waitedMs <= 30 * 2000, "waited " + r.waitedMs + " ms");
});

t("an old file named like a bucket that has content survives cleanup; an old empty one is removed", () => {
  const dir = fresh();
  fs.writeFileSync(path.join(dir, "bucket-11"), "not a reservation");
  fs.writeFileSync(path.join(dir, "bucket-12"), "");
  const real = fs.statSync(path.join(dir, "bucket-11")).mtimeMs;
  const old = new Date(real - 3_600_000);
  for (const n of ["bucket-11", "bucket-12"]) fs.utimesSync(path.join(dir, n), old, old);
  start(dir, clock(real + 1000));
  assert.ok(fs.existsSync(path.join(dir, "bucket-11")), "the non-empty file stays");
  assert.ok(!fs.existsSync(path.join(dir, "bucket-12")), "the empty one is gone");
});

t("an existing folder open to group or others is refused (POSIX only; skipped on Windows)", () => {
  if (process.platform === "win32") return skip("folder mode check", "Windows has no POSIX mode bits");
  const dir = fresh();
  fs.chmodSync(dir, 0o755);
  const { r, at } = start(dir, clock(1_200_100));
  assert.strictEqual(r.timedOut, true);
  assert.ok(/open to other/.test(r.error), r.error);
  assert.strictEqual(at, 1_200_100);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  fs.chmodSync(dir, 0o700);
  assert.strictEqual(start(dir, clock(1_200_100)).r.timedOut, false);
});

t("the real synchronous sleep waits about as long as asked", () => {
  const a = Date.now();
  sleepSync(120);
  const d = Date.now() - a;
  assert.ok(d >= 100 && d < 1500, `slept ${d}`);
});

console.log("\n" + pass + "/" + (pass + fail) + " passed");
process.exit(fail ? 1 : 0);
