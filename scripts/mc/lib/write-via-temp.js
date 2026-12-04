"use strict";
const fs = require("fs");
const path = require("path");
const { sha256File } = require("../transaction");

const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_WAITS_MS = [100, 200, 400, 800, 1600];

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const isHeldError = (e) => RENAME_RETRY_CODES.has(e.code);

function retryWhileHeld(action, beforeTry) {
  for (let attempt = 0; ; attempt++) {
    if (beforeTry) beforeTry();
    try {
      action();
      return;
    } catch (e) {
      if (!isHeldError(e) || attempt >= RENAME_WAITS_MS.length) throw e;
      sleepSync(RENAME_WAITS_MS[attempt]);
    }
  }
}

function renameOver(tmp, abs, beforeRename) {
  retryWhileHeld(() => fs.renameSync(tmp, abs), beforeRename);
}

function assertUnchanged(abs, rel, expectSha256) {
  if (sha256File(abs) === expectSha256) return;
  const e = new Error(`${rel} changed during the update`);
  e.code = "ECHANGED";
  throw e;
}

function writeViaTemp(abs, src, beforeRename, opts = {}) {
  const tmp = path.join(
    path.dirname(abs),
    `.${path.basename(abs)}.mc-tmp-${process.pid}-${Date.now()}`,
  );
  let created = false;
  try {
    if (Buffer.isBuffer(src)) {
      let mode = 0o666;
      try {
        mode = fs.statSync(abs).mode & 0o777;
      } catch (err) {
        if (opts.replaces) {
          if (err.code !== "ENOENT") throw err;
          const e = new Error(`${abs} was removed during the update`);
          e.code = "ECHANGED";
          throw e;
        }
      }
      const fd = fs.openSync(tmp, "wx", mode);
      created = true;
      try {
        fs.writeFileSync(fd, src);
      } finally {
        fs.closeSync(fd);
      }
      try {
        fs.chmodSync(tmp, fs.statSync(abs).mode & 0o7777);
      } catch {
      }
    } else {
      fs.copyFileSync(src, tmp, fs.constants.COPYFILE_EXCL);
      created = true;
    }
    renameOver(tmp, abs, beforeRename);
  } catch (e) {
    if (created) {
      try {
        fs.unlinkSync(tmp);
      } catch {
      }
    }
    throw e;
  }
}

module.exports = { writeViaTemp, assertUnchanged, renameOver, retryWhileHeld, isHeldError };
