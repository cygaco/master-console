// FALSIFIER: success is observed on disk, never asserted by an earlier step.
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const t = require("./memory-apply.test-support.js");
const { strayResultLiterals } = require("./memory-apply.result-scan.js");

const { test, done } = t.runner();

function mustNotApply(alter) {
  const apply = t.api("applyPlan");
  const s = t.standardStore();
  let fired = false;
  try {
    const res = apply(
      { store: s.store, changes: t.standardChanges() },
      {
        apply: true,
        holdingRoot: s.holdingRoot,
        afterStagedCheck: ({ stagedDir }) => {
          fired = true;
          alter(stagedDir);
        },
      },
    );
    assert.ok(fired, "the afterStagedCheck seam never ran");
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.applied, false);
    assert.notStrictEqual(res.outcome, "applied");
  } finally {
    s.cleanup();
  }
}

test("a staged file altered after the check is not reported applied", () => {
  mustNotApply((dir) => fs.appendFileSync(path.join(dir, "keep.md"), "altered\n"));
});

test("a staged entry added after the check is not reported applied", () => {
  mustNotApply((dir) => fs.writeFileSync(path.join(dir, "extra.md"), "extra\n"));
});

test("the writer scan flags a result built outside finish()", () => {
  const mutant =
    "function finish(o) { return { ok: true, outcome: o }; }\n" +
    "function shortcut() { return { ok: true, applied: true }; }\n";
  assert.strictEqual(strayResultLiterals(mutant).length, 2);
});

test("memory-apply.js has finish() and builds no result outside it", () => {
  t.api("finish");
  assert.deepStrictEqual(strayResultLiterals(fs.readFileSync(t.MODULE_PATH, "utf8")), []);
});

done();
