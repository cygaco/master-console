#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const t = require("./memory-apply.test-support.js");

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-prune-undone-home-"));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.on("exit", () => fs.rmSync(HOME, { recursive: true, force: true }));

const { test, done } = t.runner();
const said = (res) => [...res.problems, ...res.violations.map((v) => v.reason), ...res.notes].join(" | ");
const opts = (s, extra = {}) => ({ holdingRoot: s.holdingRoot, ...extra });
const withStore = (fn) => () => {
  const s = t.standardStore();
  try {
    fn(s);
  } finally {
    s.cleanup();
  }
};
const fail = (message) => {
  throw Object.assign(new Error(message), { code: message });
};

const UNDONE = /\.undone$/;
const LATE = "\nwritten while the undo ran\n";
const NAMED_AS_DIFFERING = /kept because they differ from their record or could not be read/;

function applyThenUndo(s, lateWrite) {
  const applied = t.api("applyPlan")({ store: s.store, changes: t.standardChanges() }, opts(s, { apply: true }));
  assert.ok(applied.ok, said(applied));
  let first = true;
  const rename = (from, to) => {
    if (first && lateWrite) fs.appendFileSync(path.join(from, "keep.md"), LATE);
    first = false;
    fs.renameSync(from, to);
  };
  const undone = t.api("undo")(s.store, applied.runId, opts(s, { rename }));
  const dir = t.only(t.findUnder(s.holdingRoot, UNDONE), ".undone directory");
  return { undone, dir };
}

test("prune: an undo directory holding the only copy of a later write is kept and named", withStore((s) => {
  const { undone, dir } = applyThenUndo(s, true);
  assert.deepStrictEqual([undone.ok, undone.outcome], [false, "diverged"], said(undone));
  assert.ok(said(undone).includes(dir), `the undo names its directory: ${said(undone)}`);
  for (const keep of [undefined, 0]) {
    const res = t.api("prune")(s.store, opts(s, keep === undefined ? {} : { keep }));
    const label = `--keep ${keep === undefined ? "(default)" : keep}`;
    assert.ok(fs.existsSync(dir), `${label}: the .undone directory was removed: ${said(res)}`);
    assert.ok(fs.readFileSync(path.join(dir, "keep.md"), "utf8").endsWith(LATE), `${label}: the late write is gone`);
    assert.ok(res.ok && said(res).includes(dir), `${label}: ${said(res)}`);
    assert.ok(NAMED_AS_DIFFERING.test(said(res)), `${label}: ${said(res)}`);
    assert.ok(!res.removed.some((p) => p.startsWith(dir)), `${label}: removed ${res.removed.join(", ")}`);
  }
}));

test("prune: an undo directory that cannot be read is kept and named", withStore((s) => {
  const { undone, dir } = applyThenUndo(s, false);
  assert.ok(undone.ok, said(undone));
  const real = fs.readFileSync;
  fs.readFileSync = (file, ...rest) => (String(file).startsWith(dir + path.sep) ? fail("EACCES") : real(file, ...rest));
  let res;
  try {
    res = t.api("prune")(s.store, opts(s, { keep: 0 }));
  } finally {
    fs.readFileSync = real;
  }
  assert.ok(fs.existsSync(path.join(dir, "keep.md")), said(res));
  assert.ok(res.ok && said(res).includes(dir), said(res));
  assert.ok(NAMED_AS_DIFFERING.test(said(res)), said(res));
}));

test("prune: an undo directory that matches its record is pruned as before", withStore((s) => {
  const { undone, dir } = applyThenUndo(s, false);
  assert.ok(undone.ok, said(undone));
  const res = t.api("prune")(s.store, opts(s));
  assert.ok(res.ok, said(res));
  assert.ok(!fs.existsSync(dir), `the .undone directory is still there: ${said(res)}`);
  assert.ok(res.removed.includes(dir), `removed ${res.removed.join(", ")}`);
  assert.ok(!NAMED_AS_DIFFERING.test(said(res)), said(res));
  assert.deepStrictEqual(fs.readdirSync(path.join(s.holdingRoot, fs.readdirSync(s.holdingRoot)[0])), []);
}));

done();
