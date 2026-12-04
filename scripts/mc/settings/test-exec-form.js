"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { mergeHooks, flatten, findOwn, applyOwn } = require("./compile.js");
const { execHookEntry, toExecEntry, isLegacyFrameworkEntry } = require("../../hooks/lib/hook-entry.js");

const SEP = "\u0000";
const ex = (name) => execHookEntry(`scripts/hooks/${name}.js`);
const legacy = (name) => ({ type: "command", command: `node "$CLAUDE_PROJECT_DIR/scripts/hooks/${name}.js"` });
const block = (matcher, ...hooks) => ({ matcher, hooks });

test("handlers without args keep the ids they always had", () => {
  const s = {
    hooks: {
      Stop: [{ matcher: "", hooks: [{ type: "command", command: "node a.js" }, { type: "command", command: "node a.js", timeout: 5 }] }],
      PreToolUse: [{ matcher: "Bash", hooks: [{ command: "node b.js" }, { type: "prompt", prompt: "check" }, { type: "http", url: "http://x" }] }],
    },
  };
  const ids = [...flatten(s).keys()];
  const first = `hook${SEP}Stop${SEP}*${SEP}["command","node a.js"]`;
  assert.deepStrictEqual(ids, [
    first,
    `${first}${SEP}${JSON.stringify({ command: "node a.js", timeout: 5, type: "command" })}`,
    `hook${SEP}PreToolUse${SEP}Bash${SEP}["command","node b.js"]`,
    `hook${SEP}PreToolUse${SEP}Bash${SEP}["prompt","check"]`,
    `hook${SEP}PreToolUse${SEP}Bash${SEP}["http","http://x"]`,
  ]);
});

test("two exec handlers with the same command and different args are two hooks", () => {
  const ids = [...flatten({ hooks: { PreToolUse: [block("Bash", ex("a"), ex("b"))] } }).keys()];
  assert.strictEqual(ids.length, 2);
  assert.notStrictEqual(ids[0], ids[1]);
  assert.ok(!ids.some((i) => i.includes(SEP + '{')), "no order-dependent suffix ids: " + JSON.stringify(ids));
});

test("an exec handler's id does not depend on its place in the list", () => {
  const a = flatten({ hooks: { PreToolUse: [block("Bash", ex("a"), ex("b"), ex("c"))] } });
  const b = flatten({ hooks: { PreToolUse: [block("Bash", ex("c"), ex("a"), ex("b"))] } });
  assert.deepStrictEqual([...a.keys()].sort(), [...b.keys()].sort());
});

test("a user's own exec hook in the local layer does not remove a framework hook on the same matcher", () => {
  const defaults = { PreToolUse: [block("Bash", ex("merge-guard"), ex("path-guard"), ex("three"))] };
  const mine = { type: "command", command: "node", args: ["my-guard.js"] };
  const { merged, overrides } = mergeHooks(defaults, { PreToolUse: [block("Bash", mine)] });
  const hooks = merged.PreToolUse[0].hooks;
  assert.deepStrictEqual(hooks.map((h) => h.args[0]), [ex("merge-guard").args[0], ex("path-guard").args[0], ex("three").args[0], "my-guard.js"]);
  assert.deepStrictEqual(overrides, []);
});

test("a local exec hook with the same args as a default replaces it and is reported by script", () => {
  const defaults = { PreToolUse: [block("Bash", ex("merge-guard"), ex("path-guard"))] };
  const mine = { ...ex("merge-guard"), timeout: 99 };
  const { merged, overrides } = mergeHooks(defaults, { PreToolUse: [block("Bash", mine)] });
  assert.deepStrictEqual(merged.PreToolUse[0].hooks.map((h) => h.timeout), [99, undefined]);
  assert.strictEqual(overrides.length, 1);
  assert.match(overrides[0].command, /scripts\/hooks\/merge-guard\.js/);
  assert.notStrictEqual(overrides[0].command, "node");
});

test("moving a framework hook to the front of settings.json carries nothing", () => {
  const defaults = { hooks: { PreToolUse: [block("Bash", ex("merge-guard"), ex("path-guard"), ex("three")), block("Edit|Write", ex("merge-guard"), ex("path-guard"))] } };
  const own = { hooks: { PreToolUse: [block("Bash", ex("three"), ex("merge-guard"), ex("path-guard")), block("Edit|Write", ex("path-guard"), ex("merge-guard"))] } };
  const found = findOwn({ own, now: defaults, prior: defaults, local: {}, known: true });
  assert.deepStrictEqual(found.carried, []);
  assert.deepStrictEqual(found.lines, []);
});

test("a carried exec hook of the user is named by its script, not by 'node'", () => {
  const defaults = { hooks: { PreToolUse: [block("Bash", ex("merge-guard"))] } };
  const mine = { type: "command", command: "node", args: ["${CLAUDE_PROJECT_DIR}/tools/mine.js"] };
  const own = { hooks: { PreToolUse: [block("Bash", ex("merge-guard"), mine)] } };
  const found = findOwn({ own, now: defaults, prior: defaults, local: {}, known: true });
  assert.strictEqual(found.carried.length, 1);
  assert.match(found.lines[0], /tools\/mine\.js/);
  assert.ok(!/: node$/.test(found.lines[0]), found.lines[0]);
});

const NEW_DEFAULTS = { hooks: { PreToolUse: [block("Bash", ex("merge-guard"), ex("path-guard"))], Stop: [block("", ex("session-stop"))] } };
const USER = { type: "command", command: "node my-own.js" };
const PRIOR_OLD = { hooks: { PreToolUse: [block("Bash", legacy("merge-guard"), legacy("path-guard"))], Stop: [block("", legacy("session-stop"))] } };

for (const known of [false, true]) {
  test(`earlier framework entries the defaults hold are replaced, and one they do not hold is kept converted (provenance ${known ? "known" : "unknown"})`, () => {
    const own = {
      hooks: {
        PreToolUse: [block("Bash", legacy("merge-guard"), legacy("path-guard"), legacy("beta-gate"), USER)],
        Stop: [block("", legacy("session-stop"))],
      },
    };
    const found = findOwn({ own, now: NEW_DEFAULTS, prior: known ? PRIOR_OLD : null, local: {}, known });
    assert.deepStrictEqual(found.carried.map((c) => c.value), [ex("beta-gate"), USER]);
    if (!known) {
      const text = found.lines.join("\n");
      for (const n of ["merge-guard", "path-guard", "session-stop"]) assert.match(text, new RegExp(`replaced an earlier framework hook: scripts/hooks/${n}\\.js`, "i"));
    }
    const local = {};
    applyOwn(local, found);
    assert.deepStrictEqual(local, { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [ex("beta-gate"), USER] }] } });
  });
}

test("an earlier framework entry the local layer holds with other fields is still not the user's", () => {
  const own = { hooks: { PreToolUse: [block("Bash", legacy("merge-guard"))] } };
  const local = { hooks: { PreToolUse: [block("Bash", { ...legacy("merge-guard"), timeout: 3 })] } };
  const found = findOwn({ own, now: NEW_DEFAULTS, prior: null, local, known: false });
  assert.deepStrictEqual(found.carried, []);
  assert.deepStrictEqual(found.notApplied, []);
});

test("only an exact earlier command is the framework's", () => {
  assert.strictEqual(isLegacyFrameworkEntry(legacy("merge-guard")), true);
  const near = { type: "command", command: legacy("merge-guard").command + " --extra" };
  assert.strictEqual(isLegacyFrameworkEntry(near), false);
  const own = { hooks: { PreToolUse: [block("Bash", near)] } };
  const found = findOwn({ own, now: NEW_DEFAULTS, prior: null, local: {}, known: false });
  assert.deepStrictEqual(found.carried.map((c) => c.value), [near]);
  assert.deepStrictEqual(toExecEntry(legacy("merge-guard")), ex("merge-guard"));
});

const earlyIn = (event, matcher, h) => ({ hooks: { [event]: [block(matcher, h)] } });
const mergeGuardDefaults = { hooks: { PreToolUse: [block("Bash", ex("merge-guard"))] } };
const carryEarly = (own, now = mergeGuardDefaults) => {
  const found = findOwn({ own, now, prior: null, local: {}, known: false });
  const local = {};
  applyOwn(local, found);
  return { found, local };
};

test("an earlier framework entry at its default place, unchanged, is replaced and nothing is carried", () => {
  const { found, local } = carryEarly(earlyIn("PreToolUse", "Bash", legacy("merge-guard")));
  assert.deepStrictEqual(found.carried, []);
  assert.strictEqual(found.replaced.length, 1);
  assert.match(found.lines.join("\n"), /Replaced an earlier framework hook: scripts\/hooks\/merge-guard\.js/);
  assert.deepStrictEqual(local, {});
});

test("an earlier framework entry with a timeout added is kept, converted, with the timeout", () => {
  const { found, local } = carryEarly(earlyIn("PreToolUse", "Bash", { ...legacy("merge-guard"), timeout: 5 }));
  assert.strictEqual(found.replaced.length, 0);
  assert.deepStrictEqual(local, { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ ...ex("merge-guard"), timeout: 5 }] }] } });
  assert.match(found.lines.join("\n"), /merge-guard\.js[^\n]*converted[^\n]*kept|kept[^\n]*converted/i);
});

test("an earlier framework entry under another matcher is kept, converted, under that matcher", () => {
  const { found, local } = carryEarly(earlyIn("PreToolUse", "Edit", legacy("merge-guard")));
  assert.strictEqual(found.replaced.length, 0);
  assert.deepStrictEqual(local, { hooks: { PreToolUse: [{ matcher: "Edit", hooks: [ex("merge-guard")] }] } });
});

test("an earlier framework entry with onFailure added is kept", () => {
  const { local } = carryEarly(earlyIn("PreToolUse", "Bash", { ...legacy("merge-guard"), onFailure: "block" }));
  assert.deepStrictEqual(local, { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ ...ex("merge-guard"), onFailure: "block" }] }] } });
});

const MOVED_NOW = { hooks: { PreToolUse: [block("Bash", ex("merge-guard"))] } };

test("a user's earlier-form registration at another matcher is kept, converted, when the prior defaults hold the exec form there", () => {
  const prior = { hooks: { PreToolUse: [block("Bash", ex("merge-guard")), block("Edit", ex("merge-guard"))] } };
  const own = { hooks: { PreToolUse: [block("Bash", ex("merge-guard")), block("Edit", legacy("merge-guard"))] } };
  const found = findOwn({ own, now: MOVED_NOW, prior, local: {}, known: true });
  assert.deepStrictEqual(found.carried.map((c) => [c.event, c.matcher, c.value]), [["PreToolUse", "Edit", ex("merge-guard")]]);
  const local = {};
  applyOwn(local, found);
  assert.deepStrictEqual(local, { hooks: { PreToolUse: [{ matcher: "Edit", hooks: [ex("merge-guard")] }] } });
});

test("an earlier framework hook left unchanged that the new defaults no longer register there is dropped and named", () => {
  const prior = { hooks: { PreToolUse: [block("Bash", legacy("merge-guard")), block("Edit", legacy("merge-guard"))] } };
  const own = { hooks: { PreToolUse: [block("Bash", legacy("merge-guard")), block("Edit", legacy("merge-guard"))] } };
  const found = findOwn({ own, now: MOVED_NOW, prior, local: {}, known: true });
  assert.deepStrictEqual(found.carried, []);
  assert.match(found.lines.join("\n"),/Removed an earlier framework hook the new defaults no longer register there: scripts\/hooks\/merge-guard\.js/);
});

test("with unknown provenance an earlier framework hook the defaults do not hold at that matcher is still kept converted", () => {
  const own = { hooks: { PreToolUse: [block("Bash", legacy("merge-guard")), block("Edit", legacy("merge-guard"))] } };
  const found = findOwn({ own, now: MOVED_NOW, prior: null, local: {}, known: false });
  assert.deepStrictEqual(found.carried.map((c) => [c.matcher, c.value]), [["Edit", ex("merge-guard")]]);
});
