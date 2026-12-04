// FALSIFIER: undo trusts only what it observes, never the journal's word.
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const t = require("./memory-apply.test-support.js");

const { test, done } = t.runner();

function afterApply(fn) {
  const apply = t.api("applyPlan");
  const undo = t.api("undo");
  const s = t.standardStore();
  try {
    const pre = t.manifest(s.store);
    const res = apply({ store: s.store, changes: t.standardChanges() }, { apply: true, holdingRoot: s.holdingRoot });
    assert.strictEqual(res.ok, true, "setup: the apply must succeed");
    fn({ s, pre, undo: () => undo(s.store, res.runId, { holdingRoot: s.holdingRoot }) });
  } finally {
    s.cleanup();
  }
}

function mustRefuseUndo(tamper) {
  afterApply(({ s, undo }) => {
    tamper(s);
    const before = t.manifest(s.store);
    assert.strictEqual(undo().ok, false, "undo must refuse");
    assert.deepStrictEqual(t.manifest(s.store), before, "a refused undo must leave the store byte-identical");
  });
}

test("an untouched undo record restores the original bytes", () => {
  afterApply(({ s, pre, undo }) => {
    assert.strictEqual(undo().ok, true);
    assert.deepStrictEqual(t.manifest(s.store), pre);
  });
});

test("a journal whose expected manifest does not match the store is refused", () => {
  mustRefuseUndo((s) => {
    const file = t.archivedJournal(s.holdingRoot);
    const journal = JSON.parse(fs.readFileSync(file, "utf8"));
    const text = JSON.stringify(journal.expected || null);
    const forged = text.replace(/[0-9a-f]{64}/, "0".repeat(64));
    assert.notStrictEqual(forged, text, "the journal has no expected manifest to forge");
    journal.expected = JSON.parse(forged);
    fs.writeFileSync(file, JSON.stringify(journal));
  });
});

test("a store edited after the apply is refused", () => {
  mustRefuseUndo((s) => fs.appendFileSync(path.join(s.store, "keep.md"), "later edit\n"));
});

test("an edited old directory is refused", () => {
  mustRefuseUndo((s) => {
    const old = t.only(t.findUnder(s.holdingRoot, t.OLD_DIR), "old directory");
    fs.appendFileSync(path.join(old, "drop.md"), "edited\n");
  });
});

done();
