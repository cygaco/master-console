// FALSIFIER: every result is one documented row, derived from what was observed.
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const t = require("./memory-apply.test-support.js");

const { test, done } = t.runner();

function assertRow(res) {
  assert.ok(["applied", "unchanged", "diverged", "unknown"].includes(res.outcome), `undocumented outcome ${res.outcome}`);
  assert.strictEqual(typeof res.ok, "boolean");
  assert.strictEqual(res.applied, res.outcome === "applied", "applied must follow outcome");
  assert.strictEqual(typeof res.dryRun, "boolean");
  assert.strictEqual(res.exit, res.ok ? 0 : 2, "exit must follow ok");
  if (res.outcome === "diverged") assert.ok(res.differs && res.differs.length, "diverged must list what differs");
}

function row(name, changes, options, check) {
  test(name, () => {
    const apply = t.api("applyPlan");
    t.api("finish");
    const s = t.standardStore();
    try {
      const pre = t.manifest(s.store);
      const opts = typeof options === "function" ? options(s) : options;
      const res = apply({ store: s.store, changes }, { holdingRoot: s.holdingRoot, ...opts });
      assertRow(res);
      check(res, s, pre);
    } finally {
      s.cleanup();
    }
  });
}

row("applied is ok only with the applied store and the undo record on disk", t.standardChanges(), { apply: true }, (res, s, pre) => {
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.outcome, "applied");
  assert.ok(!fs.existsSync(path.join(s.store, "drop.md")));
  const old = t.only(t.findUnder(s.holdingRoot, t.OLD_DIR), "old directory");
  assert.deepStrictEqual(t.manifest(old), pre);
  t.archivedJournal(s.holdingRoot);
});

const nothing = [{ file: "keep.md", classification: "verified", action: "none" }];
row("a plan with nothing to change is ok, unchanged and not applied", nothing, { apply: true }, (res, s, pre) => {
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.outcome, "unchanged");
  assert.deepStrictEqual(t.manifest(s.store), pre);
});

row("a dry run is marked dry and writes nothing", t.standardChanges(), { apply: false }, (res, s, pre) => {
  assert.strictEqual(res.dryRun, true);
  assert.strictEqual(res.outcome, "unchanged");
  assert.deepStrictEqual(t.manifest(s.store), pre);
  assert.ok(!fs.existsSync(s.holdingRoot), "a dry run must not create the holding area");
});

const unsafe = [{ file: "drop.md", classification: "unverifiable", action: "delete", evidence: "not found" }];
for (const apply of [false, true]) {
  row(`an early refusal reports dryRun ${!apply}`, unsafe, { apply }, (res) => {
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.dryRun, !apply);
    assert.strictEqual(res.outcome, "unchanged");
  });
}

let lateWrite = false;
row(
  "a write that lands before the first rename is named in differs",
  t.standardChanges(),
  (s) => ({
    apply: true,
    beforeFirstRename: () => {
      lateWrite = true;
      fs.writeFileSync(path.join(s.store, "stranded.md"), "late\n");
    },
  }),
  (res) => {
    assert.ok(lateWrite, "the beforeFirstRename seam never ran");
    assert.strictEqual(res.ok, false);
    assert.ok(JSON.stringify(res.differs || []).includes("stranded.md"), "the stranded entry must be named");
  },
);

row(
  "a store that is gone at the end is unknown and not ok",
  t.standardChanges(),
  (s) => ({ apply: true, beforeFirstRename: () => fs.rmSync(s.store, { recursive: true, force: true }) }),
  (res) => {
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.outcome, "unknown");
  },
);

done();
