// FALSIFIER: a plan is accepted on an already-dirty store only when it cannot make it worse.
"use strict";

const assert = require("assert");
const t = require("./memory-apply.test-support.js");

const { test, done } = t.runner();

function judge(s, changes) {
  try {
    const apply = t.api("applyPlan");
    const pre = t.manifest(s.store);
    const res = apply({ store: s.store, changes }, { apply: false, holdingRoot: s.holdingRoot });
    assert.deepStrictEqual(t.manifest(s.store), pre, "a dry run must change nothing");
    const reasons = [...(res.violations || []), ...(res.problems || [])];
    return { res, reasons, said: JSON.stringify(reasons) };
  } finally {
    s.cleanup();
  }
}

function accepted(s, changes, carriedKind) {
  const { res, reasons, said } = judge(s, changes);
  assert.strictEqual(reasons.length, 0, `expected the plan to be accepted: ${said}`);
  assert.strictEqual(res.dryRun, true);
  assert.ok(JSON.stringify(res.carriedFindings || []).includes(carriedKind), `the old ${carriedKind} finding must be carried`);
}

function refused(s, changes, why) {
  const { reasons, said } = judge(s, changes);
  assert.ok(reasons.length > 0, "expected the plan to be refused");
  assert.ok(why.test(said), `refused for another reason: ${said}`);
}

const duplicateIndex = () =>
  t.scratch(
    { "a.md": t.memoryFile("a", "one"), "b.md": t.memoryFile("b", "two") },
    [t.indexLine("a.md"), t.indexLine("a.md"), t.indexLine("b.md")],
  );
const copiesName = () => t.correct("b.md", t.memoryFile("a", "new"));
const DUPLICATE_NAME = /duplicate[- ]name|name[- ]slug/i;

test("an unrelated valid correction is accepted and the old finding carried", () => {
  accepted(duplicateIndex(), [t.correct("b.md", t.memoryFile("b", "new"))], "duplicate-index-entry");
});

test("a correction that copies a sibling's name is refused", () => {
  refused(duplicateIndex(), [copiesName()], DUPLICATE_NAME);
});

test("removing one finding while adding another is refused although the count is equal", () => {
  const s = t.scratch(
    { "a.md": t.memoryFile("a", "one"), "b.md": t.memoryFile("b", "two"), "orphan.md": t.memoryFile("orphan", "unlisted") },
    [t.indexLine("a.md"), t.indexLine("b.md")],
  );
  refused(s, [t.remove("orphan.md"), copiesName()], DUPLICATE_NAME);
});

test("a delete above a malformed index line is accepted although the line number moves", () => {
  const s = t.scratch(
    { "a.md": t.memoryFile("a", "one"), "b.md": t.memoryFile("b", "two") },
    [t.indexLine("a.md"), t.indexLine("b.md"), "- [broken](b.md"],
  );
  accepted(s, [t.remove("a.md")], "malformed-index-line");
});

test("a correction that leaves its own file invalid is refused", () => {
  const s = t.scratch({
    "a.md": t.memoryFile("a", "one", { description: null, type: null }),
    "b.md": t.memoryFile("b", "two"),
  });
  refused(s, [t.correct("a.md", t.memoryFile("a", "new", { type: null }))], /metadata\.type/);
});

done();
