// FALSIFIER: an undo refusal says truly how the store differs, and where the earlier bytes are.
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const t = require("./memory-apply.test-support.js");

const { test, done } = t.runner();

function appliedStore() {
  const s = t.standardStore();
  const before = t.manifest(s.store);
  const res = t.api("applyPlan")({ store: s.store, changes: t.standardChanges() }, { apply: true, holdingRoot: s.holdingRoot });
  assert.strictEqual(res.ok, true, (res.problems || []).join(" | "));
  return { s, before, runId: res.runId };
}

const undo = (s, runId) => t.api("undo")(s.store, runId, { holdingRoot: s.holdingRoot });
const said = (res) => (res.problems || []).join(" | ");

test("after a later edit, the refusal names that edit and every entry unlike before the run", () => {
  const { s, runId } = appliedStore();
  try {
    fs.writeFileSync(path.join(s.store, "keep.md"), t.memoryFile("keep", "edited later"));
    const edited = t.manifest(s.store);
    const res = undo(s, runId);
    const text = said(res);
    assert.deepStrictEqual([res.ok, res.outcome], [false, "unchanged"], text);
    assert.ok(text.includes(`unlike what run ${runId} left in keep.md;`), text);
    assert.ok(text.includes("unlike before the run in MEMORY.md, drop.md, fix.md, keep.md"), text);
    assert.ok(!/unlike before the run in keep\.md(?!,)/.test(text), `only the edit is called unlike before the run: ${text}`);
    t.only(t.findUnder(s.holdingRoot, t.OLD_DIR), "kept original");
    assert.ok(text.includes(`${runId}.old' holds the store as it was before the run`), text);
    assert.ok(/copy from it by hand/.test(text), text);
    assert.ok(!/already undone/.test(text), text);
    assert.deepStrictEqual(t.manifest(s.store), edited, "the refusal changed nothing");
  } finally {
    s.cleanup();
  }
});

test("a second undo says the run was already undone and that the store is as before the run", () => {
  const { s, before, runId } = appliedStore();
  try {
    const first = undo(s, runId);
    assert.strictEqual(first.ok, true, said(first));
    assert.deepStrictEqual(t.manifest(s.store), before);
    const res = undo(s, runId);
    const text = said(res);
    assert.deepStrictEqual([res.ok, res.outcome], [false, "unchanged"], text);
    assert.ok(text.includes(`run ${runId} was already undone`), text);
    assert.ok(text.includes(`${runId}.undo.json'`), text);
    assert.ok(text.includes(`unlike what run ${runId} left in MEMORY.md, drop.md, fix.md; as before the run`), text);
    assert.ok(!/unlike before the run/.test(text), `a store identical to before the run is called unlike it: ${text}`);
    assert.deepStrictEqual(t.manifest(s.store), before, "the refusal changed nothing");
  } finally {
    s.cleanup();
  }
});

done();
