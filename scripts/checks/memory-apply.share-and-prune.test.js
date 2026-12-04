#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const t = require("./memory-apply.test-support.js");

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-share-home-"));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.on("exit", () => fs.rmSync(HOME, { recursive: true, force: true }));

const { test, done } = t.runner();
const said = (res) => [...res.problems, ...res.violations.map((v) => v.reason), ...res.notes].join(" | ");
const opts = (s, extra = {}) => ({ holdingRoot: s.holdingRoot, ...extra });

function watching(fn) {
  const touched = [];
  const names = ["lstatSync", "statSync", "readFileSync", "readdirSync", "existsSync", "realpathSync", "openSync", "accessSync", "mkdirSync"];
  const saved = names.map((n) => [n, fs[n]]);
  const guard = (n, real) =>
    function (p, ...rest) {
      if (/sharehost/i.test(String(p))) {
        touched.push(`${n} ${p}`);
        throw Object.assign(new Error("not reached"), { code: "ENOENT" });
      }
      return real.call(this, p, ...rest);
    };
  for (const [n, real] of saved) fs[n] = guard(n, real);
  const native = saved.find(([n]) => n === "realpathSync")[1].native;
  fs.realpathSync.native = guard("realpathSync.native", native);
  try {
    return { res: fn(), touched };
  } finally {
    for (const [n, real] of saved) fs[n] = real;
  }
}

for (const store of ["\\\\sharehost\\share\\x","//sharehost/share/x"]) {
  for (const apply of [false, true]) {
    test(`a plan whose store is ${store} is refused with no file call (${apply ? "apply" : "dry run"})`, () => {
      const s = t.standardStore();
      try {
        const { res, touched } = watching(() =>
          t.api("applyPlan")({ store, changes: t.standardChanges() }, opts(s, { apply })),
        );
        assert.deepStrictEqual(touched, []);
        assert.strictEqual(res.ok, false);
        assert.match(said(res), /network path is refused/);
        assert.strictEqual(fs.existsSync(s.holdingRoot), false, "nothing is written");
      } finally {
        s.cleanup();
      }
    });
  }
}

function twoRuns(s) {
  for (const body of ["first", "second"]) {
    const res = t.api("applyPlan")(
      { store: s.store, changes: [t.correct("fix.md", t.memoryFile("fix", body))] },
      opts(s, { apply: true }),
    );
    assert.ok(res.ok, said(res));
  }
}
const kept = (s) => t.findUnder(s.holdingRoot, /\.(old|json)$/).sort();

function pruneWithFailingRead(s, method, matches, keep) {
  const real = fs[method];
  const realStore = fs.realpathSync.native(s.store);
  fs[method] = function (p, ...rest) {
    if (matches(String(p), realStore)) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return real.call(this, p, ...rest);
  };
  try {
    return t.api("prune")(s.store, opts(s, { keep }));
  } finally {
    fs[method] = real;
  }
}

const CASES = [
  ["one live file cannot be read", "readFileSync", (p, store) => p === path.join(store, "keep.md")],
  ["the live store cannot be listed", "readdirSync", (p, store) => p === store],
];
for (const [label, method, matches] of CASES) {
  for (const keep of [undefined, 0]) {
    test(`a prune removes nothing when ${label} (keep ${keep === undefined ? "default" : keep})`, () => {
      const s = t.standardStore();
      try {
        twoRuns(s);
        const before = kept(s);
        const res = pruneWithFailingRead(s, method, matches, keep);
        assert.deepStrictEqual(kept(s), before);
        assert.strictEqual(res.ok, false, said(res));
        assert.match(said(res), /nothing was removed/);
        assert.deepStrictEqual(res.removed, []);
        assert.deepStrictEqual(t.findUnder(s.holdingRoot, /journal/), [], "no journal is left");
      } finally {
        s.cleanup();
      }
    });
  }
}

done();
