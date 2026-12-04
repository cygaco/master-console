// FALSIFIER: a crashed run leaves a lease that blocks the next run until recover decides by what
"use strict";

const assert = require("assert");
const fs = require("fs");
const t = require("./memory-apply.test-support.js");

const { test, done } = t.runner();

const applyStandard = (s, extra) =>
  t.api("applyPlan")(
    { store: s.store, changes: t.standardChanges() },
    { apply: true, holdingRoot: s.holdingRoot, ...extra },
  );
const recover = (s) => t.api("recover")(s.store, { holdingRoot: s.holdingRoot });
const leases = (s) => t.findUnder(s.holdingRoot, t.IN_FLIGHT);

function withStore(fn) {
  const s = t.standardStore();
  try {
    return fn(s);
  } finally {
    s.cleanup();
  }
}

function nextRunRefuses(s) {
  const before = t.manifest(s.store);
  const res = applyStandard(s);
  assert.strictEqual(res.ok, false, "the next run must refuse");
  const said = JSON.stringify([res.problems, res.violations]);
  assert.ok(/journal/i.test(said) && /recover/i.test(said), `the refusal must name the leftover and recover: ${said}`);
  assert.deepStrictEqual(t.manifest(s.store), before, "a refused run must change nothing");
}

const appliedManifest = () =>
  withStore((s) => {
    assert.strictEqual(applyStandard(s).ok, true, "setup: the twin apply must succeed");
    return t.manifest(s.store);
  });

for (const [crashAt, ends] of [["after-stage", "pre"], ["after-rename-1", "pre"], ["after-rename-2", "applied"]]) {
  test(`crash ${crashAt}: the next run refuses and recover ends ${ends}`, () => {
    withStore((s) => {
      const pre = t.manifest(s.store);
      t.crashedApply(s, crashAt);
      t.only(leases(s), "in-flight journal");
      nextRunRefuses(s);
      recover(s);
      assert.deepStrictEqual(t.manifest(s.store), ends === "pre" ? pre : appliedManifest());
      assert.strictEqual(leases(s).length, 0, "the lease must be gone");
      if (ends === "applied") {
        t.archivedJournal(s.holdingRoot);
        t.only(t.findUnder(s.holdingRoot, t.OLD_DIR), "old directory");
      }
    });
  });
}

test("recover refuses while the lease holder is alive", () => {
  t.api("recover");
  withStore((s) => {
    let inner = null;
    let leaseKept = false;
    applyStandard(s, {
      beforeFirstRename: () => {
        inner = recover(s);
        leaseKept = leases(s).length === 1;
      },
    });
    assert.ok(inner, "the beforeFirstRename seam never ran");
    assert.strictEqual(inner.ok, false);
    assert.ok(leaseKept, "a live lease must not be removed");
  });
});

test("a lease with a live process id but a different start time is treated as dead", () => {
  t.api("recover");
  withStore((s) => {
    const pre = t.manifest(s.store);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
    t.crashedApply(s, "after-stage");
    const file = t.only(leases(s), "in-flight journal");
    const journal = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.strictEqual(typeof journal.pid, "number", "the journal must record the process id");
    journal.pid = process.pid;
    fs.writeFileSync(file, JSON.stringify(journal));
    recover(s);
    assert.strictEqual(leases(s).length, 0, "a reused process id must not wedge the store");
    assert.deepStrictEqual(t.manifest(s.store), pre);
  });
});

done();
