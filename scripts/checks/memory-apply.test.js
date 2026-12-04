#!/usr/bin/env node
"use strict";
const mcEnv = require("../hooks/lib/mc-env");

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const CHECK = path.join(__dirname, "memory-apply.js");
const mod = require("./memory-apply.js");

const TEST_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-home-"));
process.env.HOME = TEST_HOME;
process.env.USERPROFILE = TEST_HOME;
process.on("exit", () => fs.rmSync(TEST_HOME, { recursive: true, force: true }));
assert.strictEqual(os.homedir(), TEST_HOME, "the tests must not reach the real home");

let pass = 0;
let fail = 0;
function ok(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    fail++;
    console.log(`FAIL  ${name}\n      ${e.message}`);
  }
}

ok("PLANTED: delete on contradicted WITH evidence is ALLOWED", () => {
  const v = mod.validatePlan({
    store: "s",
    changes: [{ file: "a.md", classification: "contradicted", action: "delete", evidence: "grep shows the claim is false" }],
  });
  assert.strictEqual(v.ok, true, `expected ok, got ${JSON.stringify(v.violations)}`);
  assert.strictEqual(v.violations.length, 0);
  assert.deepStrictEqual(v.planned, [{ file: "a.md", action: "delete" }]);
});

ok("INVARIANT: delete on UNVERIFIABLE is ALWAYS rejected ('couldn't verify' is not 'delete')", () => {
  const v = mod.validatePlan({
    store: "s",
    changes: [{ file: "a.md", classification: "unverifiable", action: "delete", evidence: "could not find ground truth" }],
  });
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.violations.length, 1);
  assert.strictEqual(v.violations[0].reason, "only a contradicted memory may be mutated");
});

ok("INVARIANT: delete on VERIFIED is rejected (a true memory is never deleted)", () => {
  const v = mod.validatePlan({
    store: "s",
    changes: [{ file: "a.md", classification: "verified", action: "delete", evidence: "confirmed true" }],
  });
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.violations[0].reason, "only a contradicted memory may be mutated");
});

ok("PLANTED: correct with NO newBody is rejected", () => {
  const v = mod.validatePlan({
    store: "s",
    changes: [{ file: "a.md", classification: "contradicted", action: "correct", evidence: "the value drifted" }],
  });
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.violations[0].reason, "correct requires newBody");
});

ok("PLANTED: correct on contradicted WITH evidence + newBody is ALLOWED", () => {
  const v = mod.validatePlan({
    store: "s",
    changes: [{ file: "a.md", classification: "contradicted", action: "correct", evidence: "drifted", newBody: "---\nname: a\n---\nfixed\n" }],
  });
  assert.strictEqual(v.ok, true, JSON.stringify(v.violations));
  assert.deepStrictEqual(v.planned, [{ file: "a.md", action: "correct", newBody: "---\nname: a\n---\nfixed\n" }]);
});

ok("PLANTED: correct/delete with EMPTY (whitespace) evidence is rejected", () => {
  const del = mod.validatePlan({
    store: "s",
    changes: [{ file: "a.md", classification: "contradicted", action: "delete", evidence: "   " }],
  });
  assert.strictEqual(del.violations[0].reason, "mutation requires ground-truth evidence");
  const corr = mod.validatePlan({
    store: "s",
    changes: [{ file: "b.md", classification: "contradicted", action: "correct", evidence: "", newBody: "x" }],
  });
  assert.strictEqual(corr.violations[0].reason, "mutation requires ground-truth evidence");
});

ok("PLANTED: action 'none' is always allowed (even unverifiable, no evidence)", () => {
  const v = mod.validatePlan({
    store: "s",
    changes: [
      { file: "a.md", classification: "unverifiable", action: "none" },
      { file: "b.md", classification: "verified", action: "none" },
    ],
  });
  assert.strictEqual(v.ok, true, JSON.stringify(v.violations));
  assert.strictEqual(v.planned.length, 2);
});

ok("PLANTED: unknown action or classification is rejected", () => {
  const badAction = mod.validatePlan({ store: "s", changes: [{ file: "a.md", classification: "contradicted", action: "purge", evidence: "x" }] });
  assert.strictEqual(badAction.violations[0].reason, "invalid action/classification");
  const badClass = mod.validatePlan({ store: "s", changes: [{ file: "b.md", classification: "maybe", action: "delete", evidence: "x" }] });
  assert.strictEqual(badClass.violations[0].reason, "invalid action/classification");
});

ok("PLANTED: all-or-nothing — one bad change fails the whole plan", () => {
  const v = mod.validatePlan({
    store: "s",
    changes: [
      { file: "a.md", classification: "contradicted", action: "delete", evidence: "false" },
      { file: "b.md", classification: "unverifiable", action: "delete", evidence: "dunno" },
    ],
  });
  assert.strictEqual(v.ok, false, "a single unsafe change fails the plan");
  assert.strictEqual(v.violations.length, 1);
  assert.strictEqual(v.violations[0].file, "b.md");
});

ok("removeIndexLines drops only the matching target line", () => {
  const index = "- [Alpha](a.md) — h\n- [Bravo](b.md) — h\n- [Gamma](c.md) — h\n";
  const next = mod.removeIndexLines(Buffer.from(index), new Set(["b.md"])).toString("utf8");
  assert.ok(/a\.md/.test(next) && /c\.md/.test(next), "kept the others");
  assert.ok(!/b\.md/.test(next), "dropped the deleted target's line");
});

function seedStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const mk = (slug) => `---\nname: ${slug}\ndescription: a memory\nmetadata:\n  type: feedback\n---\n\nBody.\n`;
  fs.writeFileSync(path.join(dir, "keep_one.md"), mk("keep-one"));
  fs.writeFileSync(path.join(dir, "drop_one.md"), mk("drop-one"));
  fs.writeFileSync(
    path.join(dir, "MEMORY.md"),
    "- [Keep One](keep_one.md) — a memory\n- [Drop One](drop_one.md) — a memory\n",
  );
}
function writePlan(dir, plan) {
  const p = path.join(dir, "plan.json");
  fs.writeFileSync(p, JSON.stringify(plan, null, 2));
  return p;
}

ok("LIVE: a valid contradicted-delete plan DRY-RUN (default) mutates NOTHING and exits 0", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "delete", evidence: "TRACKER shows this fact was reversed" }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--json"], { encoding: "utf8" });
  const out = JSON.parse(r.stdout);
  assert.strictEqual(r.status, 0, "clean dry-run exits 0");
  assert.strictEqual(out.dryRun, true);
  assert.strictEqual(out.applied, false);
  assert.ok(fs.existsSync(path.join(store, "drop_one.md")), "dry-run did NOT delete the file");
  assert.ok(/drop_one\.md/.test(fs.readFileSync(path.join(store, "MEMORY.md"), "utf8")), "index untouched");
});

ok("LIVE: --apply removes the file + its MEMORY.md index line and leaves the store clean (exit 0)", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "delete", evidence: "TRACKER shows this fact was reversed" }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--apply", "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.deepStrictEqual([out.ok, out.applied, out.outcome], [true, true, "applied"]);
  assert.ok(!fs.existsSync(path.join(store, "drop_one.md")), "the file was deleted");
  const idx = fs.readFileSync(path.join(store, "MEMORY.md"), "utf8");
  assert.ok(!/drop_one\.md/.test(idx), "the index line was removed");
  assert.ok(/keep_one\.md/.test(idx), "the surviving entry is intact");
  assert.deepStrictEqual(require("./memory-integrity.js").run({ dir: store }).findings, []);
  assert.ok(out.holding.startsWith(path.join(TEST_HOME, ".claude", "memory-apply")), out.holding);
});

ok("LIVE: an unverifiable-delete plan exits 2 with the file STILL PRESENT (nothing mutated)", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "unverifiable", action: "delete", evidence: "could not confirm either way" }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--apply", "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "an unverifiable delete is fail-closed exit 2 even under --apply");
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.ok, false);
  assert.ok(fs.existsSync(path.join(store, "drop_one.md")), "nothing mutated — the file is still present");
  assert.ok(/drop_one\.md/.test(fs.readFileSync(path.join(store, "MEMORY.md"), "utf8")), "index still present");
});

ok("LIVE: a bad store (no MEMORY.md) is fail-closed exit 2", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-"));
  const store = path.join(base, "notastore");
  fs.mkdirSync(store, { recursive: true });
  const plan = writePlan(base, { store, changes: [] });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "a store without MEMORY.md is not a valid store");
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.ok, false);
});

ok("PURE: isSafeStoreFilename accepts a plain *.md name, rejects traversal/absolute/separator/non-md", () => {
  assert.strictEqual(mod.isSafeStoreFilename("feedback_x.md"), true);
  assert.strictEqual(mod.isSafeStoreFilename("../SECRET.md"), false, "parent traversal");
  assert.strictEqual(mod.isSafeStoreFilename("a/b.md"), false, "separator");
  assert.strictEqual(mod.isSafeStoreFilename("a\\b.md"), false, "backslash");
  assert.strictEqual(mod.isSafeStoreFilename(path.resolve("/tmp/x.md")), false, "absolute");
  assert.strictEqual(mod.isSafeStoreFilename(".."), false);
  assert.strictEqual(mod.isSafeStoreFilename("notmd.txt"), false, "non-.md");
  assert.strictEqual(mod.isSafeStoreFilename(""), false);
});

ok("PLANTED: validatePlan REJECTS a delete whose file is a traversal path", () => {
  const v = mod.validatePlan({
    store: "s",
    changes: [{ file: "../../CLAUDE.md", classification: "contradicted", action: "delete", evidence: "x" }],
  });
  assert.strictEqual(v.ok, false);
  assert.ok(/unsafe file path/.test(v.violations[0].reason), v.violations[0] && v.violations[0].reason);
});

ok("PLANTED: validatePlan REJECTS duplicate file entries", () => {
  const v = mod.validatePlan({
    store: "s",
    changes: [
      { file: "a.md", classification: "verified", action: "none" },
      { file: "a.md", classification: "contradicted", action: "delete", evidence: "x" },
    ],
  });
  assert.strictEqual(v.ok, false);
  assert.ok(v.violations.some((x) => /duplicate file entry/.test(x.reason)));
});

ok("LIVE-SECURITY: a path-traversal delete is fail-closed and CANNOT delete a file OUTSIDE the store", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-trav-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const sentinel = path.join(base, "SECRET.md");
  fs.writeFileSync(sentinel, "do not delete me\n");
  const plan = writePlan(base, {
    store,
    changes: [{ file: "../SECRET.md", classification: "contradicted", action: "delete", evidence: "attacker-supplied" }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--apply", "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "a traversal path is rejected fail-closed exit 2");
  assert.ok(fs.existsSync(sentinel), "the out-of-store file MUST survive (no traversal delete)");
  const plan2 = writePlan(base, {
    store,
    changes: [{ file: sentinel, classification: "contradicted", action: "delete", evidence: "x" }],
  });
  const r2 = spawnSync("node", [CHECK, "--plan", plan2, "--apply", "--json"], { encoding: "utf8" });
  assert.strictEqual(r2.status, 2, "an absolute path is rejected fail-closed exit 2");
  assert.ok(fs.existsSync(sentinel), "sentinel still present after the absolute-path attempt");
});

ok("LIVE-SECURITY: a symlinked memory file is rejected under --apply (no out-of-store write) [skips if symlink unsupported]", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-sym-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const outside = path.join(base, "OUTSIDE.md");
  fs.writeFileSync(outside, "original outside content\n");
  const linkPath = path.join(store, "drop_one.md");
  fs.unlinkSync(linkPath);
  try {
    fs.symlinkSync(outside, linkPath, "file");
  } catch (e) {
    console.log("  (skip: symlink creation not permitted on this platform)");
    return;
  }
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "correct", evidence: "x", newBody: "MALICIOUS\n" }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--apply", "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "a symlink target is rejected fail-closed exit 2");
  assert.strictEqual(fs.readFileSync(outside, "utf8"), "original outside content\n", "the symlink target was NOT overwritten");
});

ok("PURE: isSafeStoreFilename REJECTS the index file MEMORY.md (case-insensitive)", () => {
  assert.strictEqual(mod.isSafeStoreFilename("MEMORY.md"), false);
  assert.strictEqual(mod.isSafeStoreFilename("memory.md"), false);
  assert.strictEqual(mod.isSafeStoreFilename("Memory.MD"), false);
  assert.strictEqual(mod.isSafeStoreFilename("a.md:MEMORY.md"), false, "NTFS alternate-data-stream name rejected");
  assert.strictEqual(mod.isSafeStoreFilename("x.md:stream"), false, "any ':' rejected (honest .md suffix)");
  assert.strictEqual(mod.isSafeStoreFilename("feedback_x.md"), true, "a real per-fact file still passes");
});

ok("PLANTED: validatePlan REJECTS a delete/correct targeting MEMORY.md", () => {
  const del = mod.validatePlan({
    store: "s",
    changes: [{ file: "MEMORY.md", classification: "contradicted", action: "delete", evidence: "x" }],
  });
  assert.strictEqual(del.ok, false);
  assert.ok(/unsafe file path/.test(del.violations[0].reason));
});

ok("LIVE-SECURITY: a plan targeting MEMORY.md for delete is fail-closed and does NOT corrupt the index", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-idx-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const plan = writePlan(base, {
    store,
    changes: [{ file: "MEMORY.md", classification: "contradicted", action: "delete", evidence: "attacker-supplied" }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--apply", "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "targeting the index is rejected fail-closed exit 2");
  assert.ok(fs.existsSync(path.join(store, "MEMORY.md")), "the index file MUST still exist (not deleted)");
  assert.ok(/keep_one\.md/.test(fs.readFileSync(path.join(store, "MEMORY.md"), "utf8")), "index content intact");
});

ok("PLANTED: validatePlan REJECTS a CASE-ONLY-distinct duplicate (a.md + A.md)", () => {
  const v = mod.validatePlan({
    store: "s",
    changes: [
      { file: "a.md", classification: "contradicted", action: "delete", evidence: "x" },
      { file: "A.md", classification: "contradicted", action: "delete", evidence: "y" },
    ],
  });
  assert.strictEqual(v.ok, false, "a.md + A.md resolve to one file on a case-insensitive FS");
  assert.ok(v.violations.some((x) => /duplicate file entry/.test(x.reason)));
});

ok("LIVE-SECURITY: a DIRECTORY named foo.md is refused (not unlinked mid-apply)", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-dir-"));
  const store = path.join(base, "agent");
  seedStore(store);
  fs.mkdirSync(path.join(store, "dir_as_file.md"));
  const plan = writePlan(base, {
    store,
    changes: [{ file: "dir_as_file.md", classification: "contradicted", action: "delete", evidence: "x" }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--apply", "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "a non-regular target is rejected fail-closed exit 2");
  assert.ok(fs.existsSync(path.join(store, "dir_as_file.md")), "the directory is untouched");
  assert.ok(fs.existsSync(path.join(store, "keep_one.md")), "no partial mutation of siblings");
});

ok("LIVE-SECURITY: an unreadable index (MEMORY.md is a dir) fails BEFORE any delete", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-idx2-"));
  const store = path.join(base, "agent");
  seedStore(store);
  fs.unlinkSync(path.join(store, "MEMORY.md"));
  fs.mkdirSync(path.join(store, "MEMORY.md"));
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "delete", evidence: "x" }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--apply", "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "an unreadable index pre-read fails-closed exit 2");
  assert.ok(fs.existsSync(path.join(store, "drop_one.md")), "the file was NOT deleted (pre-read failed before the mutation loop)");
});

ok("PURE: canonicalStoreName resolves a case-variant plan name against a listing the caller read", () => {
  const entries = ["MEMORY.md", "drop_one.md", "keep_one.md"];
  assert.strictEqual(mod.canonicalStoreName(entries, "DROP_ONE.md"), "drop_one.md", "case-variant resolves to disk name");
  assert.strictEqual(mod.canonicalStoreName(entries, "drop_one.md"), "drop_one.md", "exact match");
  assert.strictEqual(mod.canonicalStoreName(entries, "nope.md"), null, "no match gives null");
  assert.throws(() => mod.canonicalStoreName(["a.md", "A.md"], "a.md"), /ambiguous case-variant/);
});

ok("a store that cannot be listed is reported as that, never as a missing file", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-list-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "delete", evidence: "reversed" }],
  });
  const orig = fs.readdirSync;
  fs.readdirSync = (p, o) => {
    if (path.resolve(String(p)) === store) throw Object.assign(new Error("EACCES: denied"), { code: "EACCES" });
    return orig(p, o);
  };
  let res;
  try {
    res = mod.run({ plan });
  } finally {
    fs.readdirSync = orig;
  }
  const said = JSON.stringify([res.problems, res.violations]);
  assert.strictEqual(res.ok, false);
  assert.ok(/EACCES/.test(said), `the read error is named: ${said}`);
  assert.ok(!/no such file/.test(said), `no claim about a file that was never looked up: ${said}`);
});

ok("LIVE-SECURITY: deleting a CASE-VARIANT name (DROP_ONE.md) removes the file AND its index line (no broken pointer)", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-case-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const plan = writePlan(base, {
    store,
    changes: [{ file: "DROP_ONE.md", classification: "contradicted", action: "delete", evidence: "TRACKER reversed it" }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--apply", "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.strictEqual(JSON.parse(r.stdout).applied, true);
  assert.ok(!fs.existsSync(path.join(store, "drop_one.md")), "the real (lowercase) file was deleted");
  const idx = fs.readFileSync(path.join(store, "MEMORY.md"), "utf8");
  assert.ok(!/drop_one\.md/i.test(idx), "the index line was removed");
});

ok("LIVE-SECURITY: a CORRECT-only apply with an unreadable index (MEMORY.md dir) fails BEFORE the correct (no partial)", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-corr-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const before = fs.readFileSync(path.join(store, "drop_one.md"), "utf8");
  fs.unlinkSync(path.join(store, "MEMORY.md"));
  fs.mkdirSync(path.join(store, "MEMORY.md"));
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "correct", evidence: "drifted", newBody: "---\nname: drop-one\ndescription: x\nmetadata:\n  type: feedback\n---\nCORRECTED\n" }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--apply", "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "the index check fails closed BEFORE any correct (exit 2)");
  assert.strictEqual(fs.readFileSync(path.join(store, "drop_one.md"), "utf8"), before, "the fact file was NOT rewritten (no partial mutation)");
});

ok("LIVE: a non-array plan.changes is a MALFORMED plan (exit 2), not a silent empty one", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-badplan-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const p = path.join(base, "plan.json");
  fs.writeFileSync(p, JSON.stringify({ store, changes: "not-an-array" }));
  const r = spawnSync("node", [CHECK, "--plan", p, "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "non-array changes → fatal exit 2, not a silent exit 0");
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.ok, false);
});

function snapshot(dir) {
  const snap = new Map();
  for (const name of fs.readdirSync(dir).sort()) {
    snap.set(name, fs.readFileSync(path.join(dir, name)).toString("base64"));
  }
  return snap;
}
function assertUnchanged(dir, before, why) {
  const after = snapshot(dir);
  assert.deepStrictEqual([...after.keys()], [...before.keys()], `${why}: the file SET changed`);
  for (const [name, bytes] of before) {
    assert.strictEqual(after.get(name), bytes, `${why}: '${name}' is not byte-identical`);
  }
}

function correctReasons(newBody) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-body-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "correct", evidence: "drifted", newBody }],
  });
  return (mod.run({ plan }).violations || []).map((x) => x.reason);
}

ok("a valid newBody is accepted and every structural defect in a bad one is named", () => {
  assert.deepStrictEqual(
    correctReasons("---\nname: drop-one\ndescription: d\nmetadata:\n  type: feedback\n---\nbody\n"),
    [],
    "a canonical memory file is accepted",
  );
  assert.ok(correctReasons("just prose, no block\n").some((r) => /no YAML frontmatter/.test(r)), "no block is caught");
  const partial = correctReasons("---\nname: drop-one\n---\nbody\n");
  assert.ok(partial.some((r) => /newBody is not a valid memory file.*'description'/.test(r)), `description named: ${partial}`);
  assert.ok(partial.some((r) => /metadata\.type/.test(r)), `metadata.type named: ${partial}`);
  const badType = correctReasons("---\nname: drop-one\ndescription: d\nmetadata:\n  type: nonsense\n---\nb\n");
  assert.strictEqual(badType.length, 1);
  assert.ok(/metadata\.type/.test(badType[0]));
});

ok("PLANTED (half a): a correct plan with a STRUCTURALLY INVALID newBody is refused BEFORE any mutation", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-prevalid-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const before = snapshot(store);
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "correct", evidence: "TRACKER reversed it", newBody: "CORRUPTED — no frontmatter at all\n" }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, `a structurally invalid newBody is fail-closed exit 2, got ${r.status} :: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.applied, false, "nothing was applied");
  assert.ok(
    (out.violations || []).some((x) => /newBody is not a valid memory file/.test(x.reason)),
    `the refusal names the body defect: ${JSON.stringify(out.violations)}`,
  );
  assertUnchanged(store, before, "invalid newBody refused pre-mutation");
});

ok("PLANTED (half a): the SAME invalid newBody is refused in DRY-RUN too (no gate/apply divergence)", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-dry-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const before = snapshot(store);
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "correct", evidence: "x", newBody: "---\nname: only-a-name\n---\nb\n" }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "a dry-run must not promise a correct that --apply would refuse");
  assertUnchanged(store, before, "dry-run never mutates");
});

ok("a correct that passes per-file validation but DIRTIES the store (duplicate name-slug) is refused BEFORE any mutation", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-prospect-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const before = snapshot(store);
  const collide = "---\nname: keep-one\ndescription: a memory\nmetadata:\n  type: feedback\n---\n\nCOLLIDES WITH keep_one.md\n";
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "correct", evidence: "TRACKER shows the slug was merged", newBody: collide }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, `a store-dirtying plan must fail closed (exit 2), got ${r.status} :: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.applied, false, "nothing was applied");
  assert.strictEqual(out.outcome, "unchanged", "refused before anything moved");
  assert.ok(
    (out.prospectiveFindings || []).some((f) => f.kind === "duplicate-name-slug"),
    `the store-wide finding is reported from the STAGED store: ${JSON.stringify(out.prospectiveFindings)}`,
  );
  assert.ok(
    (out.violations || []).some((x) => /duplicate-name-slug/.test(x.reason)),
    `the refusal names the collision: ${JSON.stringify(out.violations)}`,
  );
  assertUnchanged(store, before, "store-dirtying plan refused pre-mutation");
  const detector = require("./memory-integrity.js");
  assert.deepStrictEqual(detector.frontmatterProblems(detector.parseFrontmatter(collide)), []);
});

ok("NO-REGRESSION: a correct with a VALID body applies cleanly and leaves the store clean", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-good-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const newBody = "---\nname: drop-one\ndescription: a corrected memory\nmetadata:\n  type: project\n---\n\nCORRECTED BODY.\n";
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "correct", evidence: "git log shows the value changed", newBody }],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--apply", "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.strictEqual(JSON.parse(r.stdout).applied, true);
  assert.strictEqual(fs.readFileSync(path.join(store, "drop_one.md"), "utf8"), newBody, "the file holds the new body");
  assert.deepStrictEqual(require("./memory-integrity.js").run({ dir: store }).findings, []);
});

ok("a MIXED plan is all-or-nothing — one dirty-making correct blocks the sibling DELETE too", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-mixed-"));
  const store = path.join(base, "agent");
  seedStore(store);
  fs.writeFileSync(path.join(store, "third.md"), "---\nname: third-one\ndescription: a memory\nmetadata:\n  type: feedback\n---\n\nBody.\n");
  fs.appendFileSync(path.join(store, "MEMORY.md"), "- [Third](third.md) — a memory\n");
  const before = snapshot(store);
  const plan = writePlan(base, {
    store,
    changes: [
      { file: "third.md", classification: "contradicted", action: "delete", evidence: "reversed" },
      { file: "drop_one.md", classification: "contradicted", action: "correct", evidence: "merged", newBody: "---\nname: keep-one\ndescription: a memory\nmetadata:\n  type: feedback\n---\n\nCOLLIDES.\n" },
    ],
  });
  const r = spawnSync("node", [CHECK, "--plan", plan, "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "the whole plan fails closed");
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.applied, false, "nothing net-applied");
  assert.strictEqual(out.outcome, "unchanged", "refused before anything moved");
  assert.ok(
    (out.prospectiveFindings || []).some((f) => f.kind === "duplicate-name-slug"),
    `the staged check names the collision: ${JSON.stringify(out.prospectiveFindings)}`,
  );
  assert.ok(fs.existsSync(path.join(store, "third.md")), "the sibling delete never happened");
  assertUnchanged(store, before, "mixed plan refused whole (index re-sync included)");
});

ok("END-TO-END: a valid `correct` plan on a HARDLINKED file is refused and the OUTSIDE file is BYTE-UNCHANGED", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-hl2-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const outside = path.join(base, "outside.md");
  const outsideBytes = Buffer.from("OUTSIDE SECRET — must never be rewritten\n", "utf8");
  fs.writeFileSync(outside, outsideBytes);
  const target = path.join(store, "drop_one.md");
  fs.unlinkSync(target);
  try {
    fs.linkSync(outside, target);
  } catch (e) {
    console.log(`      (skipped: hardlinks unsupported here — ${e.code})`);
    return;
  }
  const plan = writePlan(base, {
    store,
    changes: [
      {
        file: "drop_one.md",
        classification: "contradicted",
        action: "correct",
        evidence: "grep shows the claim is false",
        newBody: "---\nname: drop-one\ndescription: corrected\nmetadata:\n  type: feedback\n---\n\nNew body.\n",
      },
    ],
  });
  const r = spawnSync(process.execPath, [CHECK, "--plan", plan, "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "fail-closed on a hardlinked target");
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.applied, false, "nothing was applied");
  assert.ok(
    (out.violations || []).some((v) => /hard link/i.test(v.reason)),
    `the check must name the hardlink, got ${JSON.stringify(out.violations)}`,
  );
  assert.ok(
    fs.readFileSync(outside).equals(outsideBytes),
    "the OUT-OF-STORE file must be byte-unchanged",
  );
});

ok("evidence made ONLY of invisible characters is REJECTED", () => {
  const invisibleOnly = [
    "\u200B",
    "\u200B\u200B\u200B",
    "\u2060",
    "\u180E",
    "\u034F",
    "\uFEFF\u200B",
    "\u200B \t\n",
    "\u00A0\u200B ",
    "\u200E\u200F",
  ];
  for (const evidence of invisibleOnly) {
    const v = mod.validatePlan({
      store: "s",
      changes: [{ file: "a.md", classification: "contradicted", action: "delete", evidence }],
    });
    assert.strictEqual(v.ok, false, `invisible-only evidence ${JSON.stringify(evidence)} must be rejected`);
    assert.strictEqual(v.violations[0].reason, "mutation requires ground-truth evidence");
  }
});

ok("evidence with ONE visible character still passes (the gate is not over-tight)", () => {
  for (const evidence of ["x", "\u200Bgrep shows the claim is false\u200B", " \u00A0 g \u200B "]) {
    const v = mod.validatePlan({
      store: "s",
      changes: [{ file: "a.md", classification: "contradicted", action: "delete", evidence }],
    });
    assert.strictEqual(v.ok, true, `visible evidence ${JSON.stringify(evidence)} must be accepted`);
  }
});

ok("hasVisibleText routes through the module's ONE INVIS/SPACE_MAP enumeration", () => {
  assert.strictEqual(typeof mod.hasVisibleText, "function");
  assert.ok(mod.INVIS instanceof RegExp && mod.SPACE_MAP instanceof RegExp, "both classes are exported, not inlined twice");
  assert.strictEqual(mod.hasVisibleText("\u200B"), false);
  assert.strictEqual(mod.hasVisibleText(""), false);
  assert.strictEqual(mod.hasVisibleText(null), false);
  assert.strictEqual(mod.hasVisibleText("a"), true);
  assert.strictEqual(mod.hasVisibleText("\u200B"), false, "a second call agrees with the first");
  assert.strictEqual(mod.hasVisibleText("ab"), true);
  assert.strictEqual(mod.hasVisibleText("ab"), true, "no lastIndex leakage between calls");
});

ok("a newBody with a parser shape that could yield a trusted type is refused", () => {
  const dupMetadata =
    "---\nname: drop-one\ndescription: d\nmetadata:\n  type: feedback\nmetadata:\n  type: feedback\n---\nbody\n";
  const nonScalarChild =
    "---\nname: drop-one\ndescription: d\nmetadata:\n  type: feedback\n  tags: []\n---\nbody\n";
  for (const [label, body] of [["duplicate top-level metadata:", dupMetadata], ["metadata.tags: []", nonScalarChild]]) {
    const reasons = correctReasons(body);
    assert.ok(
      reasons.some((rr) => /metadata\.type/.test(rr)),
      `${label}: expected a metadata.type reason, got ${JSON.stringify(reasons)}`,
    );
  }
});

ok("LIVE: a plan whose newBody carries a duplicated metadata block is fail-closed", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-dupmeta-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const before = snapshot(store);
  const plan = writePlan(base, {
    store,
    changes: [
      {
        file: "drop_one.md",
        classification: "contradicted",
        action: "correct",
        evidence: "grep shows the claim is false",
        newBody:
          "---\nname: drop-one\ndescription: d\nmetadata:\n  type: feedback\nmetadata:\n  type: feedback\n---\nbody\n",
      },
    ],
  });
  const r = spawnSync(process.execPath, [CHECK, "--plan", plan, "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "a structurally invalid newBody must be refused BEFORE any write");
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.applied, false);
  assert.ok(
    (out.violations || []).some((v) => /newBody is not a valid memory file/.test(v.reason)),
    `expected a newBody violation, got ${JSON.stringify(out.violations)}`,
  );
  assertUnchanged(store, before, "a refused newBody leaves the store untouched");
});

ok("an existing problem on an untouched file is carried, not a reason to refuse", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-dirty-"));
  const store = path.join(base, "agent");
  seedStore(store);
  fs.writeFileSync(path.join(store, "orphan.md"), "---\nname: orphan-one\ndescription: a memory\nmetadata:\n  type: feedback\n---\n\nBody.\n");
  const before = snapshot(store);
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "delete", evidence: "TRACKER reversed it" }],
  });
  const r = spawnSync(process.execPath, [CHECK, "--plan", plan, "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, r.stdout);
  const out = JSON.parse(r.stdout);
  assert.deepStrictEqual(out.carriedFindings.map((f) => [f.kind, f.file]), [["orphan-memory-file", "orphan.md"]]);
  assertUnchanged(store, before, "a dry run never mutates");
});

ok("the DRY-RUN clears the same gates as --apply (no gate/apply divergence)", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-dry-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const before = snapshot(store);
  const collide = "---\nname: keep-one\ndescription: a memory\nmetadata:\n  type: feedback\n---\n\nCOLLIDES.\n";
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "correct", evidence: "merged", newBody: collide }],
  });
  const r = spawnSync(process.execPath, [CHECK, "--plan", plan, "--json"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, "a dry-run must not promise a correct that --apply would refuse");
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.dryRun, true, "it is still reported as a dry-run");
  assert.ok(
    (out.prospectiveFindings || []).some((f) => f.kind === "duplicate-name-slug"),
    `the dry-run sees the store-wide consequence too: ${JSON.stringify(out.prospectiveFindings)}`,
  );
  assertUnchanged(store, before, "dry-run never mutates");
});

ok("surface: the steerable forms are reachable only through the test-only handle", () => {
  for (const name of ["applyPlan", "recover", "undo", "prune", "finish"]) {
    assert.strictEqual(mod[name], undefined, `${name} is not on the public surface`);
    assert.strictEqual(typeof mod.__testonly__[name], "function", `${name} is on the test handle`);
  }
  for (const inert of ["isSafeStoreFilename", "validatePlan", "run"]) {
    assert.strictEqual(typeof mod[inert], "function", `${inert} stays exported`);
  }
});

function deletionPlan(label) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `memapply-${label}-`));
  const store = path.join(base, "agent");
  seedStore(store);
  const plan = writePlan(base, {
    store,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "delete", evidence: "TRACKER shows this fact was reversed" }],
  });
  return { base, store, plan };
}
const cliJson = (args, env) => {
  const r = spawnSync(process.execPath, [CHECK, ...args, "--json"], { encoding: "utf8", env: env || process.env });
  return { status: r.status, out: JSON.parse(r.stdout) };
};

ok("RUN: --apply reports no hold, from the CLI or from run()", () => {
  const a = deletionPlan("nohold-run");
  const res = mod.run({ plan: a.plan, apply: true });
  const b = deletionPlan("nohold-cli");
  const cli = cliJson(["--plan", b.plan, "--apply"]);
  for (const out of [res, cli.out]) {
    assert.deepStrictEqual([out.ok, out.applied], [true, true], JSON.stringify(out.problems));
    assert.ok(!/is HELD|governance hold|no override for this hold/i.test(JSON.stringify([out.problems, out.notes])), JSON.stringify(out.notes));
  }
  assert.strictEqual(cli.status, 0);
});

ok("RUN ORDER: --apply reports a missing store and an unreadable plan as what they are", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-order-"));
  const missingStore = path.join(base, "no-such-store");
  const plan = writePlan(base, {
    store: missingStore,
    changes: [{ file: "drop_one.md", classification: "contradicted", action: "delete", evidence: "reversed" }],
  });
  const res = mod.run({ plan, apply: true });
  assert.deepStrictEqual([res.ok, res.applied, res.dryRun], [false, false, false]);
  assert.ok(/no MEMORY\.md/.test(res.problems.join(" | ")), res.problems.join(" | "));
  const res2 = mod.run({ plan: path.join(base, "not-written.json"), apply: true });
  assert.ok(/unreadable/.test(res2.problems.join(" | ")), res2.problems.join(" | "));
  const cli = cliJson(["--plan", plan, "--apply"]);
  assert.strictEqual(cli.status, 2);
  assert.ok(/no MEMORY\.md/.test(cli.out.problems.join(" | ")));
  assert.ok(!fs.existsSync(missingStore), "nothing was created");
});

ok("RUN IN-PROCESS: require(...).run({plan, apply:true}) applies and changes the store's bytes", () => {
  const s = deletionPlan("inproc");
  const before = snapshot(s.store);
  const res = require("./memory-apply.js").run({ plan: s.plan, apply: true });
  assert.deepStrictEqual([res.ok, res.applied, res.dryRun, res.outcome], [true, true, false, "applied"]);
  assert.notDeepStrictEqual(snapshot(s.store), before);
  assert.ok(!fs.existsSync(path.join(s.store, "drop_one.md")));
});

ok("DRY RUN BY DEFAULT: no env var and no other flag makes a run write without --apply", () => {
  const s = deletionPlan("noenv");
  const before = snapshot(s.store);
  const env = {
    ...process.env,
    ...mcEnv.envPair("MEMORY_APPLY_FORCE", "1"),
    ...mcEnv.envPair("APPLY_FORCE", "1"),
    MEMORY_APPLY_FORCE: "1",
    FORCE: "1",
  };
  assert.strictEqual(cliJson(["--plan", s.plan], env).out.dryRun, true);
  for (const flag of ["--force", "--override"]) {
    assert.strictEqual(cliJson(["--plan", s.plan, flag], env).out.dryRun, true, flag);
  }
  assertUnchanged(s.store, before, "only --apply writes a plan");

  const src = fs.readFileSync(CHECK, "utf8");
  const envNames = [...new Set([...src.matchAll(/process\.env\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))].sort();
  assert.deepStrictEqual(envNames, ["CLAUDE_PROJECT_DIR"], `the module's only env read is the project root: ${envNames}`);
  assert.ok(!/process\.env\s*\[/.test(src), "no dynamic env lookup either");
});

ok("MODES: an incomplete or doubled request is refused, never turned into another mode", () => {
  const { base, store, plan } = deletionPlan("badmode");
  const before = snapshot(store);
  const entries = fs.readdirSync(base).sort();
  const runId = "a".repeat(32);
  const asked = [
    [["--recover", "--store", store], { recover: true, store }, "recover", /nothing to recover/],
    [["--recover", "--plan", plan], { recover: true, plan }, "recover", /--recover does not take --plan/],
    [["--recover"], { recover: true }, "recover", /store directory is required/],
    [["--undo", runId, "--store", store], { undo: runId, store }, "undo", /nothing to undo/],
    [["--undo", "--plan", plan], { undo: "", plan }, "undo", /--undo does not take --plan/],
    [["--plan", plan, "--undo"], { undo: "", plan }, "undo", /--undo does not take --plan/],
    [["--undo", "x"], { undo: "x" }, "undo", /not a run id/],
    [["--prune", "--plan", plan], { prune: true, plan }, "prune", /--prune does not take --plan/],
    [["--prune"], { prune: true }, "prune", /store directory is required/],
    [["--prune", "--store", store, "--keep"], { prune: true, keep: "", store }, "prune", /--keep takes a whole number/],
    [["--prune", "--store", store, "--keep", "all"], { prune: true, keep: "all", store }, "prune", /--keep takes a whole number/],
    [["--prune", "--store", store, "--keep", "-1"], { prune: true, keep: "-1", store }, "prune", /--keep takes a whole number/],
    [["--apply", "--prune", "--store", store, "--plan", plan], { apply: true, prune: true, store, plan }, "prune", /one at a time/],
    [["--apply", "--recover", "--store", store], { apply: true, recover: true, store }, "recover", /one at a time/],
    [["--prune", "--undo", runId, "--store", store], { prune: true, undo: runId, store }, "prune", /one at a time/],
  ];
  for (const [args, opts, mode, why] of asked) {
    const cli = cliJson(args);
    assert.strictEqual(cli.status, 2, args.join(" "));
    assert.deepStrictEqual([cli.out.ok, cli.out.mode, cli.out.dryRun, cli.out.outcome], [false, mode, false, "unchanged"], args.join(" "));
    assert.ok(why.test(cli.out.problems.join(" | ")), `${args.join(" ")}: ${cli.out.problems.join(" | ")}`);
    const direct = mod.run(opts);
    assert.strictEqual(direct.exit, 2, args.join(" "));
    assert.ok(why.test(direct.problems.join(" | ")), direct.problems.join(" | "));
  }
  assertUnchanged(store, before, "nothing changed");
  assert.deepStrictEqual(fs.readdirSync(base).sort(), entries);
});

ok("CLI --undo: puts back the bytes an apply replaced", () => {
  const s = deletionPlan("cliundo");
  const before = snapshot(s.store);
  const applied = cliJson(["--plan", s.plan, "--apply"]);
  assert.strictEqual(applied.status, 0, JSON.stringify(applied.out.problems));
  assert.notDeepStrictEqual(snapshot(s.store), before);
  const undone = cliJson(["--undo", applied.out.runId, "--store", s.store]);
  assert.strictEqual(undone.status, 0, JSON.stringify(undone.out.problems));
  assert.strictEqual(undone.out.mode, "undo");
  assert.deepStrictEqual(snapshot(s.store), before);
});

ok("CLI --recover: settles a crashed apply so that the next one works", () => {
  const t = require("./memory-apply.test-support.js");
  const s = t.standardStore();
  try {
    const before = t.manifest(s.store);
    t.crashedApply({ store: s.store, holdingRoot: path.join(TEST_HOME, ".claude", "memory-apply") }, "after-rename-1");
    assert.strictEqual(t.manifest(s.store), null, "the crash left the store moved aside");
    const recovered = cliJson(["--recover", "--store", s.store]);
    assert.strictEqual(recovered.status, 0, JSON.stringify(recovered.out.problems));
    assert.strictEqual(recovered.out.mode, "recover");
    assert.deepStrictEqual(t.manifest(s.store), before);
    const plan = writePlan(s.base, { store: s.store, changes: t.standardChanges() });
    assert.strictEqual(cliJson(["--plan", plan, "--apply"]).status, 0);
  } finally {
    s.cleanup();
  }
});

ok("CLI --prune: removes the kept copies the --keep number says to", () => {
  const s = deletionPlan("cliprune");
  const applied = cliJson(["--plan", s.plan, "--apply"]);
  assert.strictEqual(applied.status, 0, JSON.stringify(applied.out.problems));
  const kept = cliJson(["--prune", "--store", s.store, "--keep", "1"]);
  assert.deepStrictEqual([kept.status, kept.out.oldCopies, kept.out.removed.length], [0, 1, 0], JSON.stringify(kept.out.problems));
  const all = cliJson(["--prune", "--store", s.store, "--keep", "0"]);
  assert.deepStrictEqual([all.status, all.out.oldCopies], [0, 0], JSON.stringify(all.out.problems));
  assert.ok(all.out.removed.length > 0);
  assert.strictEqual(cliJson(["--undo", applied.out.runId, "--store", s.store]).status, 2, "no undo after the copy is gone");
});

ok("DRY-RUN REGRESSION: a clean dry-run exits 0 and prints its planned ops", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-drytext-"));
  const store = path.join(base, "agent");
  seedStore(store);
  const before = snapshot(store);
  const plan = writePlan(base, {
    store,
    changes: [
      { file: "drop_one.md", classification: "contradicted", action: "delete", evidence: "TRACKER shows this fact was reversed" },
      { file: "keep_one.md", classification: "verified", action: "none", evidence: "still true" },
    ],
  });

  const r = spawnSync(process.execPath, [CHECK, "--plan", plan], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.ok(/^DRY-RUN /m.test(r.stdout), `it still reports as a dry-run: ${r.stdout}`);
  assert.ok(/would delete drop_one\.md/.test(r.stdout), `it still prints the planned ops: ${r.stdout}`);
  assert.ok(/no-op keep_one\.md/.test(r.stdout), `including the no-ops: ${r.stdout}`);
  assertUnchanged(store, before, "the dry-run mutates nothing");
});

const stage = require("./memory-apply-stage.js");
const integrity = require("./memory-integrity.js");

const memoryFile = (slug, extra = "") =>
  `---\nname: ${slug}\ndescription: a memory\nmetadata:\n  type: feedback\n---\n\nBody.\n${extra}`;

function scratch(label) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `memapply-${label}-`));
  const store = path.join(base, "agent");
  seedStore(store);
  return { base, store, holdingRoot: path.join(base, "holding") };
}

const deletion = (file) => ({ file, classification: "contradicted", action: "delete", evidence: "reversed" });
const correction = (file, newBody) => ({ file, classification: "contradicted", action: "correct", evidence: "drifted", newBody });

function check(s, changes, extra = {}) {
  return mod.__testonly__.applyPlan(
    { store: s.store, changes },
    { apply: true, holdingRoot: s.holdingRoot, ...extra },
  );
}
const saidBy = (rec) => JSON.stringify([rec.problems, rec.violations]);

const ODD_INDEX = Buffer.concat([
  Buffer.from("# Index\r\n- [Keep One](keep_one.md) — hook "),
  Buffer.from([0xff]),
  Buffer.from("\r\n- [Drop One](drop_one.md) — a memory\r\nlast line, unterminated "),
  Buffer.from([0xfe]),
]);
const ODD_INDEX_AFTER = Buffer.concat([
  Buffer.from("# Index\r\n- [Keep One](keep_one.md) — hook "),
  Buffer.from([0xff]),
  Buffer.from("\r\nlast line, unterminated "),
  Buffer.from([0xfe]),
]);

ok("removing an index line keeps every other line's own bytes and terminator", () => {
  const out = mod.removeIndexLines(ODD_INDEX, new Set(["DROP_ONE.md"]));
  assert.ok(out.equals(ODD_INDEX_AFTER), `got ${out.toString("hex")}`);
  assert.ok(mod.removeIndexLines(ODD_INDEX, new Set(["absent.md"])).equals(ODD_INDEX), "nothing to remove changes nothing");
});

ok("removing an unterminated last line leaves the line above with its terminator", () => {
  const index = Buffer.from("- [A](a.md) — h\r\n- [B](b.md) — h");
  assert.strictEqual(mod.removeIndexLines(index, new Set(["b.md"])).toString("utf8"), "- [A](a.md) — h\r\n");
});

const only = (dir, suffix) => {
  const hits = fs.readdirSync(dir).filter((n) => n.endsWith(suffix));
  assert.strictEqual(hits.length, 1, `one *${suffix} in ${dir}: ${hits}`);
  return path.join(dir, hits[0]);
};
const keyDir = (s) => path.join(s.holdingRoot, fs.readdirSync(s.holdingRoot)[0]);

ok("apply: the checked copy replaces the store byte for byte and the original is kept", () => {
  const s = scratch("stage");
  fs.writeFileSync(path.join(s.store, "MEMORY.md"), ODD_INDEX);
  fs.writeFileSync(path.join(s.store, "notes.bin"), Buffer.from([0, 0xff, 13, 10, 0]));
  const before = snapshot(s.store);
  const notes = fs.readFileSync(path.join(s.store, "notes.bin"));
  const parentBefore = fs.readdirSync(s.base).sort();
  const body = memoryFile("keep-one", "Corrected \u00e9.\r\n");
  let staged = null;
  const res = check(s, [correction("KEEP_ONE.md", body), deletion("drop_one.md")], {
    afterStagedCheck: ({ stagedDir }) => {
      staged = stagedDir;
      assertUnchanged(s.store, before, "nothing in the store changes before the swap");
    },
  });
  assert.strictEqual(res.ok, true, saidBy(res));
  assert.strictEqual(res.outcome, "applied");
  assert.strictEqual(path.basename(staged), `agent.${res.runId}.new`);
  assert.strictEqual(path.dirname(path.dirname(staged)), path.resolve(s.holdingRoot));
  assert.deepStrictEqual(fs.readdirSync(s.store).sort(), ["MEMORY.md", "keep_one.md", "notes.bin"]);
  const now = (n) => fs.readFileSync(path.join(s.store, n));
  assert.ok(now("keep_one.md").equals(Buffer.from(body, "utf8")), "the corrected file holds exactly the new bytes");
  assert.ok(now("MEMORY.md").equals(ODD_INDEX_AFTER), "the index lost only the deleted file's line");
  assert.ok(now("notes.bin").equals(notes), "other entries are carried byte-exact");
  assertUnchanged(only(keyDir(s), ".old"), before, "the original directory is the undo");
  assert.deepStrictEqual(
    fs.readdirSync(keyDir(s)).sort(),
    [`agent.${res.runId}.json`, `agent.${res.runId}.old`],
    "only the undo record is left",
  );
  const record = JSON.parse(fs.readFileSync(path.join(keyDir(s), `agent.${res.runId}.json`), "utf8"));
  assert.strictEqual(record.phase, "applied");
  assert.ok(/^[0-9a-f]{64}$/.test(record.planSha256));
  assert.deepStrictEqual(Object.keys(record.pre).sort(), [...before.keys()]);
  assert.deepStrictEqual(
    res.differs.map((d) => [d.name, d.change]),
    [["MEMORY.md", "changed"], ["drop_one.md", "removed"], ["keep_one.md", "changed"]],
  );
  assert.strictEqual(res.oldCopies, 1);
  assert.deepStrictEqual(fs.readdirSync(s.base).sort(), [...parentBefore, "holding"].sort());
});

ok("check: a store that changes while the copy is built is refused and the copy removed", () => {
  for (const [when, file] of [["a source changes before it is copied", "keep_one.md"], ["a copied source changes afterwards", "drop_one.md"]]) {
    const s = scratch("moved");
    const orig = fs.copyFileSync;
    fs.copyFileSync = (from, to, flags) => {
      if (path.basename(from) !== "keep_one.md") return orig(from, to, flags);
      if (file === "keep_one.md") fs.appendFileSync(from, "late\n");
      orig(from, to, flags);
      if (file === "drop_one.md") fs.appendFileSync(path.join(s.store, file), "late\n");
    };
    let res;
    try {
      res = check(s, [correction("drop_one.md", memoryFile("drop-one", "new" + String.fromCharCode(10)))]);
    } finally {
      fs.copyFileSync = orig;
    }
    assert.strictEqual(res.ok, false, when);
    assert.strictEqual(res.outcome, "diverged", when);
    assert.deepStrictEqual(res.differs.map((d) => [d.name, d.at]), [[file, fs.realpathSync.native(s.store)]], when);
    assert.ok(saidBy(res).includes(file), `${when}: the changed entry is named: ${saidBy(res)}`);
    assert.ok(!fs.existsSync(s.holdingRoot), `${when}: nothing is left in the holding area`);
  }
});

ok("check: a copy that is wrong on disk is refused even though the store never changed", () => {
  const s = scratch("badcopy");
  const before = snapshot(s.store);
  const orig = fs.copyFileSync;
  fs.copyFileSync = (from, to, flags) => {
    orig(from, to, flags);
    if (path.basename(to) === "keep_one.md") fs.appendFileSync(to, "extra\n");
  };
  let res;
  try {
    res = check(s, [correction("drop_one.md", memoryFile("drop-one", "new\n"))]);
  } finally {
    fs.copyFileSync = orig;
  }
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.outcome, "unchanged");
  assert.ok(/staged copy is not what the plan should produce.*keep_one\.md/.test(saidBy(res)), saidBy(res));
  assert.ok(!fs.existsSync(s.holdingRoot), "nothing is left in the holding area");
  assertUnchanged(s.store, before, "the store was never touched");
});

ok("check: a read error is fatal and named, and no copy is left", () => {
  const s = scratch("readerr");
  const orig = fs.readFileSync;
  fs.readFileSync = (p, o) => {
    if (path.resolve(String(p)) === path.join(s.store, "keep_one.md")) {
      throw Object.assign(new Error("EACCES: denied"), { code: "EACCES" });
    }
    return orig(p, o);
  };
  let res;
  try {
    res = check(s, [deletion("drop_one.md")]);
  } finally {
    fs.readFileSync = orig;
  }
  assert.strictEqual(res.ok, false);
  assert.ok(/reading store entry 'keep_one\.md' failed: EACCES/.test(saidBy(res)), saidBy(res));
  assert.ok(!fs.existsSync(s.holdingRoot), "nothing is left in the holding area");
});

const BAD_ENTRIES = [
  ["a file symlink", /symlink or junction/, (s, twin) => fs.symlinkSync(path.join(twin, "twin.md"), path.join(s.store, "bad.md"), "file")],
  ["a directory junction", /symlink or junction/, (s, twin) => fs.symlinkSync(twin, path.join(s.store, "bad.md"), "junction")],
  ["a hardlink", /2 hard links/, (s, twin) => fs.linkSync(path.join(twin, "twin.md"), path.join(s.store, "bad.md"))],
  ["a subdirectory", /subdirectory/, (s) => fs.mkdirSync(path.join(s.store, "bad.md"))],
];
for (const [label, reason, make] of BAD_ENTRIES) {
  let skipped = null;
  const s = scratch("entry");
  const twin = path.join(s.base, "outside");
  fs.mkdirSync(twin);
  const twinBytes = Buffer.from(memoryFile("twin"));
  fs.writeFileSync(path.join(twin, "twin.md"), twinBytes);
  try {
    make(s, twin);
  } catch (e) {
    if (e.code !== "EPERM") throw e;
    skipped = e.code;
  }
  if (skipped) {
    console.log(`  --  not run: ${label} cannot be created here without extra rights (${skipped})`);
    continue;
  }
  ok(`check: a store holding ${label} is refused naming it, and the outside twin is byte-identical`, () => {
    const applied = check(s, [deletion("drop_one.md")]);
    assert.strictEqual(applied.ok, false);
    assert.ok(!fs.existsSync(s.holdingRoot), "nothing is left in the holding area");
    const dry = mod.__testonly__.stageAndCheck(s.store, [{ file: "drop_one.md", action: "delete" }], { dryRun: true });
    assert.strictEqual(dry.refused, true);
    for (const rec of [applied, dry]) {
      assert.ok(rec.violations.some((v) => v.file === "bad.md" && reason.test(v.reason)), saidBy(rec));
    }
    assert.ok(fs.readFileSync(path.join(twin, "twin.md")).equals(twinBytes));
    assert.deepStrictEqual(fs.readdirSync(twin), ["twin.md"]);
    assert.ok(fs.existsSync(path.join(s.store, "drop_one.md")));
  });
}

ok("check: a store path that is itself a junction or link is refused", () => {
  const s = scratch("linkstore");
  const linked = path.join(s.base, "linked");
  fs.symlinkSync(s.store, linked, "junction");
  const rec = check({ ...s, store: linked }, [deletion("drop_one.md")]);
  assert.strictEqual(rec.ok, false);
  assert.ok(/symlink or junction/.test(saidBy(rec)), saidBy(rec));
});

ok("check: the apply form works on a store and holding root outside the temp directory", () => {
  const s = scratch("outside");
  const fakeTmp = path.join(s.base, "tmp");
  fs.mkdirSync(fakeTmp);
  const orig = os.tmpdir;
  os.tmpdir = () => fakeTmp;
  let rec;
  try {
    rec = check(s, [deletion("drop_one.md")]);
  } finally {
    os.tmpdir = orig;
  }
  assert.deepStrictEqual([rec.ok, rec.outcome], [true, "applied"], saidBy(rec));
  assert.ok(!fs.existsSync(path.join(s.store, "drop_one.md")));
});

ok("check: the default holding root is a fixed per-user path, not the store's parent", () => {
  assert.strictEqual(stage.defaultHoldingRoot(), path.join(os.homedir(), ".claude", "memory-apply"));
  const a = stage.deriveStoreKey(path.join(os.tmpdir(), "one", "memory"));
  const b = stage.deriveStoreKey(path.join(os.tmpdir(), "two", "one", "memory"));
  assert.notStrictEqual(a, b, "stores with the same trailing names get different keys");
  assert.ok(/^one-memory-[0-9a-f]{16}$/.test(a), a);
});

ok("check: a holding root inside the store, or inside a git repository, is refused before anything is created", () => {
  const s = scratch("where");
  const inStore = check({ ...s, holdingRoot: path.join(s.store, "h") }, [deletion("drop_one.md")]);
  assert.ok(/must not contain one another/.test(saidBy(inStore)), saidBy(inStore));
  assert.ok(!fs.existsSync(path.join(s.store, "h")));
  const repo = path.join(s.base, "repo");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const inRepo = check({ ...s, holdingRoot: path.join(repo, "h") }, [deletion("drop_one.md")]);
  assert.ok(/inside a git repository/.test(saidBy(inRepo)), saidBy(inRepo));
  assert.ok(!fs.existsSync(path.join(repo, "h")));
});

ok("check: a holding root on another volume is refused before anything is created", () => {
  const s = scratch("volume");
  const rec = check(s, [deletion("drop_one.md")], { deviceOf: (p) => (path.basename(p) === "agent" ? 1n : 2n) });
  assert.strictEqual(rec.ok, false);
  assert.ok(/different volumes/.test(saidBy(rec)), saidBy(rec));
  assert.ok(!fs.existsSync(s.holdingRoot), "nothing was created");
});

ok("check: an EXDEV on the first rename is a clean failure, and nothing is ever put beside the store", () => {
  const s = scratch("exdev");
  const before = snapshot(s.store);
  const parentBefore = fs.readdirSync(s.base).sort();
  const targets = [];
  const res = check(s, [deletion("drop_one.md")], {
    rename: (from, to) => {
      targets.push(to);
      throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
    },
  });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.outcome, "unchanged", saidBy(res));
  assert.ok(/different volumes.*EXDEV/.test(saidBy(res)), saidBy(res));
  assert.strictEqual(targets.length, 1, "EXDEV is not retried");
  assert.ok(targets[0].endsWith(".old"), "the only rename tried moves the store into the holding area");
  assertUnchanged(s.store, before, "nothing changed");
  assert.deepStrictEqual(fs.readdirSync(s.base).sort(), parentBefore, "nothing is left beside the store");
});

ok("dry run: every write lands in its own temp directory, which is removed", () => {
  const s = scratch("drywrites");
  const before = snapshot(s.store);
  const parentBefore = fs.readdirSync(s.base).sort();
  const plan = writePlan(s.base, {
    store: s.store,
    changes: [correction("keep_one.md", memoryFile("keep-one", "new\n")), deletion("drop_one.md")],
  });
  const writes = [];
  const roots = [];
  const originals = {};
  const spy = (name, targetsOf) => {
    originals[name] = fs[name];
    fs[name] = (...args) => {
      writes.push(...targetsOf(args).filter((t) => typeof t === "string").map((t) => [name, path.resolve(t)]));
      const out = originals[name](...args);
      if (name === "mkdtempSync") roots.push(out);
      return out;
    };
  };
  for (const name of ["writeFileSync", "appendFileSync", "mkdirSync", "rmSync", "rmdirSync", "unlinkSync", "truncateSync", "chmodSync"]) {
    spy(name, (a) => [a[0]]);
  }
  spy("mkdtempSync", () => []);
  spy("copyFileSync", (a) => [a[1]]);
  spy("renameSync", (a) => [a[0], a[1]]);
  spy("openSync", (a) => (a[1] === undefined || a[1] === "r" ? [] : [a[0]]));
  let res;
  try {
    res = mod.run({ plan });
  } finally {
    Object.assign(fs, originals);
  }
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(roots.length, 1, "one temp directory");
  assert.strictEqual(path.dirname(roots[0]), path.resolve(os.tmpdir()));
  assert.ok(writes.length > 0, "the spies saw the staging writes");
  const stray = writes.filter(([, p]) => p !== roots[0] && !p.startsWith(roots[0] + path.sep));
  assert.deepStrictEqual(stray, [], "no write outside the dry run's own directory");
  assert.ok(!fs.existsSync(roots[0]), "and that directory is gone");
  assertUnchanged(s.store, before, "dry run");
  assert.deepStrictEqual(fs.readdirSync(s.base).sort(), [...parentBefore, path.basename(plan)].sort());
});

function dirtyScratch(label) {
  const s = scratch(label);
  fs.appendFileSync(path.join(s.store, "MEMORY.md"), "- [Keep again](keep_one.md) — twice\n");
  return s;
}
function addFile(s, name, body, indexed = true) {
  fs.writeFileSync(path.join(s.store, name), body);
  if (indexed) fs.appendFileSync(path.join(s.store, "MEMORY.md"), `- [${name}](${name}) — h\n`);
}
const kinds = (list) => list.map((f) => f.kind).sort();

ok("dirty store: an unrelated valid correct is accepted and the existing duplicate is carried", () => {
  const s = dirtyScratch("dirty");
  const rec = check(s, [correction("drop_one.md", memoryFile("drop-one", "new\n"))]);
  assert.strictEqual(rec.ok, true, saidBy(rec));
  assert.deepStrictEqual(kinds(rec.carriedFindings), ["duplicate-index-entry"]);
});

ok("dirty store: a correct that copies a sibling's slug is refused", () => {
  const s = dirtyScratch("dirty");
  const rec = check(s, [correction("drop_one.md", memoryFile("keep-one"))]);
  assert.strictEqual(rec.ok, false);
  assert.deepStrictEqual(kinds(rec.prospectiveFindings), ["duplicate-name-slug"]);
});

ok("dirty store: removing one problem does not pay for adding another", () => {
  const s = scratch("dirty");
  addFile(s, "orphan.md", memoryFile("orphan-one"), false);
  const rec = check(s, [deletion("orphan.md"), correction("drop_one.md", memoryFile("keep-one"))]);
  assert.strictEqual(rec.ok, false);
  assert.deepStrictEqual(kinds(rec.prospectiveFindings), ["duplicate-name-slug"]);
});

ok("dirty store (the rule alone): equal counts with a different problem blocks it", () => {
  const f = (kind, file) => ({ kind, file, message: `${file} ${kind}` });
  const judged = stage.judgeFindings({ current: [f("a", "x.md")], staged: [f("b", "y.md")], stagedRecord: {}, touched: [] });
  assert.deepStrictEqual(judged.blocking.map((b) => [b.finding.kind, b.why]), [["b", "new"]]);
  const more = stage.judgeFindings({ current: [f("a", "x.md")], staged: [f("a", "x.md"), f("a", "x.md")], stagedRecord: {}, touched: [] });
  assert.strictEqual(more.blocking.length, 1, "one more of the same problem blocks too");
});

ok("dirty store: a delete above a malformed index line shifts it and is still accepted", () => {
  const s = scratch("dirty");
  addFile(s, "third.md", memoryFile("third-one"));
  fs.writeFileSync(
    path.join(s.store, "MEMORY.md"),
    "- [Drop One](drop_one.md) — a memory\n- [Keep One](keep_one.md) — a memory\n- [Third](third.md) — h\n- [broken](nowhere.md\n",
  );
  const rec = check(s, [deletion("drop_one.md")]);
  assert.strictEqual(rec.ok, true, saidBy(rec));
  assert.deepStrictEqual(rec.carriedFindings.map((f) => [f.kind, f.line]), [["malformed-index-line", 3]]);
});

ok("dirty store: a correct that leaves its own file invalid is refused even though the problem is old", () => {
  const s = scratch("dirty");
  fs.writeFileSync(path.join(s.store, "drop_one.md"), "---\nname: drop-one\n---\n\nBody.\n");
  const rec = check(s, [correction("drop_one.md", "---\nname: drop-one\ndescription: fixed\n---\n\nBody.\n")]);
  assert.strictEqual(rec.ok, false);
  assert.deepStrictEqual(kinds(rec.prospectiveFindings), ["invalid-frontmatter"]);
  assert.ok(/newBody is not a valid memory file: .*metadata\.type/.test(saidBy(rec)), saidBy(rec));
});

ok("dirty store: an old problem that names a target only through the index or a shared slug also blocks", () => {
  const listedTwice = dirtyScratch("target-index");
  const a = check(listedTwice, [correction("keep_one.md", memoryFile("keep-one", "new\n"))]);
  assert.deepStrictEqual(kinds(a.prospectiveFindings), ["duplicate-index-entry"], saidBy(a));
  const sharedSlug = () => {
    const made = scratch("target-slug");
    addFile(made, "twin.md", memoryFile("drop-one"));
    return made;
  };
  const shared = sharedSlug();
  const b = check(shared, [correction("drop_one.md", memoryFile("drop-one", "new\n"))]);
  assert.deepStrictEqual(kinds(b.prospectiveFindings), ["duplicate-name-slug"], saidBy(b));
  const unrelated = check(sharedSlug(), [correction("keep_one.md", memoryFile("keep-one", "new\n"))]);
  assert.strictEqual(unrelated.ok, true, saidBy(unrelated));
});

ok("apply: a plan the gate refuses never reaches the disk", () => {
  const s = scratch("gate");
  const res = check(s, [{ ...deletion("drop_one.md"), classification: "unverifiable" }]);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.outcome, "unchanged");
  assert.ok(!fs.existsSync(s.holdingRoot));
});

const swap = require("./memory-apply-swap.js");

ok("lease: this process and a running child have a start time; an exited one has none", () => {
  const own = swap.processStartTime(process.pid);
  assert.ok(typeof own === "string" && own, "own start time");
  const gone = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" });
  assert.strictEqual(gone.status, 0);
  assert.strictEqual(swap.processStartTime(gone.pid), null, "an exited process has no start time");
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    const theirs = swap.processStartTime(child.pid);
    assert.ok(typeof theirs === "string" && theirs, "a running child's start time");
    assert.notStrictEqual(theirs, own);
  } finally {
    child.kill();
  }
});

ok("lease: live needs the same start time, and an unreadable one is not called dead", () => {
  const journal = { pid: 42, processStart: "100" };
  assert.strictEqual(swap.leaseState(journal, () => "100").state, "live");
  assert.strictEqual(swap.leaseState(journal, () => "101").state, "dead", "a reused process id");
  assert.strictEqual(swap.leaseState(journal, () => null).state, "dead", "no such process");
  const unknown = swap.leaseState(journal, () => {
    throw new Error("access denied");
  });
  assert.deepStrictEqual(unknown, { state: "unknown", why: "access denied" });
});

ok("lease: the journal is created exclusively and a second create changes nothing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-lease-"));
  const files = swap.runFiles(dir, "agent", swap.newRunId());
  const journal = { runId: files.runId, pid: process.pid, processStart: "1", store: "s", phase: "staging" };
  assert.strictEqual(swap.createLease(files, journal), true);
  assert.strictEqual(swap.createLease(files, { ...journal, pid: 1 }), false);
  assert.deepStrictEqual(swap.readJournal(files.journal), { journal });
  assert.strictEqual(path.basename(files.journal), "agent.journal.json");
  assert.strictEqual(swap.readJournal(path.join(dir, "absent.json")), null);
  fs.writeFileSync(files.journal, '{"runId":"../../x","pid":1,"processStart":"1","store":"s"}');
  assert.ok(/run id/.test(swap.readJournal(files.journal).unreadable), "a run id is never used as a path unchecked");
});

ok("lease: the refusal says in flight, crashed or cannot tell, and lists the leftovers", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-lease-"));
  const files = swap.runFiles(dir, "agent", swap.newRunId());
  fs.mkdirSync(files.aside);
  const lease = { journal: { runId: files.runId, pid: 42, processStart: "7" } };
  const place = { holdingDir: dir, name: "agent", storeReal: path.join(dir, "the-store") };
  const say = (startTimeOf) => swap.describeLease(place, lease, startTimeOf);
  assert.ok(/^in flight: /.test(say(() => "7")));
  const crashed = say(() => null);
  assert.ok(/^crashed: run recover/.test(crashed), crashed);
  assert.ok(crashed.includes(files.journal) && crashed.includes(files.aside) && !crashed.includes(files.incoming), crashed);
  assert.ok(crashed.includes(swap.recoverCommand(place.storeReal)), crashed);
  const unreadable = swap.describeLease(place, { unreadable: "half" }, () => null);
  assert.ok(/remove that file by hand/.test(unreadable) && unreadable.includes(files.journal), unreadable);
  assert.ok(/cannot tell/.test(say(() => { throw new Error("denied"); })));
});

ok("rename: the same call is retried on EPERM, EBUSY and EACCES, ten times at most", () => {
  for (const code of ["EPERM", "EBUSY", "EACCES"]) {
    const calls = [];
    swap.renameWithRetry("a", "b", (from, to) => {
      calls.push(`${from}>${to}`);
      if (calls.length < 3) throw Object.assign(new Error(code), { code });
    });
    assert.deepStrictEqual(calls, ["a>b", "a>b", "a>b"], code);
  }
  let tries = 0;
  const always = (code) => () => {
    tries++;
    throw Object.assign(new Error(code), { code });
  };
  assert.throws(() => swap.renameWithRetry("a", "b", always("EBUSY")), /EBUSY/);
  assert.strictEqual(tries, 11, "the first call and ten retries");
  for (const code of ["EXDEV", "ENOENT", "ENOTEMPTY"]) {
    tries = 0;
    assert.throws(() => swap.renameWithRetry("a", "b", always(code)), new RegExp(code));
    assert.strictEqual(tries, 1, `${code} is not retried`);
  }
});

ok("journal: it is replaced whole, then renamed to the archive of an applied run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-journal-"));
  const files = swap.runFiles(dir, "agent", swap.newRunId());
  const journal = { runId: files.runId, pid: 1, processStart: "1", store: "s", phase: "staging" };
  assert.strictEqual(swap.createLease(files, journal), true);
  swap.rewriteJournal(files, { ...journal, phase: "swapping" });
  assert.strictEqual(swap.readJournal(files.journal).journal.phase, "swapping");
  assert.deepStrictEqual(fs.readdirSync(dir), ["agent.journal.json"], "no temp is left");
  swap.archiveJournal(files, journal);
  assert.deepStrictEqual(fs.readdirSync(dir), [`agent.${files.runId}.json`]);
  assert.strictEqual(swap.readJournal(files.archive).journal.phase, "applied");
});

ok("observation: absent, odd entries and bytes are told apart, and nothing is thrown", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-observe-"));
  assert.deepStrictEqual(swap.observeDir(path.join(dir, "none")), { state: "absent" });
  fs.writeFileSync(path.join(dir, "a.md"), "a");
  fs.mkdirSync(path.join(dir, "sub"));
  const seen = swap.observeDir(dir);
  assert.strictEqual(seen.state, "present");
  assert.ok(/^[0-9a-f]{64}$/.test(seen.entries.get("a.md").sha256));
  assert.ok(/^not a plain file: .*subdirectory/.test(seen.entries.get("sub").sha256));
  assert.strictEqual(swap.observeDir(path.join(dir, "a.md")).state, "unreadable");
});

const t = require("./memory-apply.test-support.js");
const { strayResultLiterals } = require("./memory-apply.result-scan.js");

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const holdingFiles = (s) => (fs.existsSync(s.holdingRoot) ? fs.readdirSync(keyDir(s)).sort() : []);
const recoverIn = (s, extra = {}) => mod.__testonly__.recover(s.store, { holdingRoot: s.holdingRoot, ...extra });
const named = (res) => res.differs.map((d) => [d.name, d.change]);
const failWith = (code) => {
  throw Object.assign(new Error(`${code}: injected`), { code });
};
function renameSeam(act) {
  let n = 0;
  return (from, to) => {
    act(++n, from, to);
    fs.renameSync(from, to);
  };
}

ok("a plan with nothing to change writes nothing anywhere and is not reported applied", () => {
  const s = scratch("noop");
  const before = snapshot(s.store);
  const nothing = [
    { file: "keep_one.md", classification: "verified", action: "none" },
    { file: "drop_one.md", classification: "unverifiable", action: "none" },
  ];
  const writers = ["writeFileSync", "mkdirSync", "mkdtempSync", "copyFileSync", "renameSync", "rmSync", "unlinkSync"];
  const originals = {};
  const calls = [];
  for (const name of writers) {
    originals[name] = fs[name];
    fs[name] = (...args) => {
      calls.push(name);
      return originals[name](...args);
    };
  }
  const results = [];
  try {
    for (const apply of [true, false]) results.push(check(s, nothing, { apply }));
  } finally {
    Object.assign(fs, originals);
  }
  for (const res of results) {
    assert.deepStrictEqual([res.ok, res.applied, res.outcome], [true, false, "unchanged"], saidBy(res));
  }
  assert.deepStrictEqual(calls, [], "no call that writes was made");
  assert.ok(!fs.existsSync(s.holdingRoot));
  assertUnchanged(s.store, before, "no-op");
});

ok("a refusal before the store is read still says whether it was a dry run", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-early-"));
  const noStore = writePlan(base, { changes: [] });
  for (const plan of [noStore, path.join(base, "absent-plan.json")]) {
    const res = mod.run({ plan });
    assert.deepStrictEqual([res.ok, res.dryRun, res.outcome], [false, true, "unchanged"], saidBy(res));
  }
});

ok("a failed apply that leaves the store changed says so and names the entry", () => {
  const s = scratch("failed");
  const res = check(s, [deletion("drop_one.md")], {
    beforeFirstRename: () => fs.writeFileSync(path.join(s.store, "late.md"), "late"),
    rename: renameSeam((n) => n === 2 && failWith("ENOTEMPTY")),
  });
  assert.deepStrictEqual([res.ok, res.applied, res.outcome], [false, false, "diverged"], saidBy(res));
  assert.deepStrictEqual(named(res), [["late.md", "added"]]);
  assert.ok(fs.existsSync(path.join(s.store, "drop_one.md")), "the original is back");
  assert.ok(/moving the replacement into place failed: ENOTEMPTY/.test(saidBy(res)), saidBy(res));
  assert.ok(!fs.existsSync(s.holdingRoot), "the staged copy and the lease are gone");
});

ok("a late change to a file that moves away with the original is named where it now is", () => {
  const s = scratch("stranded");
  const res = check(s, [deletion("drop_one.md")], {
    beforeFirstRename: () => fs.appendFileSync(path.join(s.store, "keep_one.md"), "late"),
  });
  assert.deepStrictEqual([res.ok, res.applied, res.outcome], [false, false, "diverged"], saidBy(res));
  const old = only(keyDir(s), ".old");
  assert.ok(
    res.differs.some((d) => d.name === "keep_one.md" && d.change === "changed" && path.basename(d.at) === path.basename(old)),
    JSON.stringify(res.differs),
  );
});

ok("an edit made after the staged check stops the run before the store is moved", () => {
  const s = scratch("recheck");
  const res = check(s, [deletion("drop_one.md")], {
    afterStagedCheck: () => fs.appendFileSync(path.join(s.store, "keep_one.md"), "late"),
    rename: () => assert.fail("nothing may be renamed"),
  });
  assert.deepStrictEqual([res.ok, res.outcome], [false, "diverged"], saidBy(res));
  assert.ok(/the store changed during the run: keep_one\.md/.test(saidBy(res)), saidBy(res));
  assert.ok(!fs.existsSync(s.holdingRoot));
});

ok("apply: a rename that fails for a moment is retried and the apply completes", () => {
  const s = scratch("retry");
  const res = check(s, [deletion("drop_one.md")], { rename: renameSeam((n) => n <= 2 && failWith("EPERM")) });
  assert.strictEqual(res.ok, true, saidBy(res));
});

if (process.platform !== "win32") {
  console.log("  --  not run: an open file does not block a directory rename on this platform");
} else {
  ok("apply: a child process holding a store file open leaves the store unchanged and no staged copy", () => {
    const s = scratch("held-open");
    const before = snapshot(s.store);
    const ready = path.join(s.base, "ready");
    const code =
      "const fs = require('fs'); const [file, ready] = process.argv.slice(1);" +
      "fs.openSync(file, 'r'); fs.writeFileSync(ready, 'open'); setTimeout(() => {}, 60000);";
    const child = spawn(process.execPath, ["-e", code, path.join(s.store, "keep_one.md"), ready], { stdio: "ignore" });
    let res;
    try {
      for (let i = 0; i < 200 && !fs.existsSync(ready); i++) sleep(50);
      assert.ok(fs.existsSync(ready), "the child never opened the file");
      res = check(s, [deletion("drop_one.md")]);
    } finally {
      child.kill();
    }
    assert.deepStrictEqual([res.ok, res.applied, res.outcome], [false, false, "unchanged"], saidBy(res));
    assert.ok(/moving the store aside failed: (EPERM|EBUSY|EACCES)/.test(saidBy(res)), saidBy(res));
    assertUnchanged(s.store, before, "the store was never moved");
    assert.ok(!fs.existsSync(s.holdingRoot), "the staged copy and the lease are gone");
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(child.pid, 0);
      } catch (e) {
        assert.strictEqual(e.code, "ESRCH");
        break;
      }
      sleep(50);
    }
    assert.strictEqual(check(s, [deletion("drop_one.md")]).ok, true);
  });
}

const PHASES = [
  ["after-lease", "unchanged"],
  ["after-stage", "unchanged"],
  ["after-swapping", "unchanged"],
  ["after-rename-1", "unchanged"],
  ["after-rename-2", "applied"],
  ["after-record", "applied"],
];
for (const [point, ends] of PHASES) {
  ok(`recover: after a crash ${point} every run refuses, then recover ends ${ends}`, () => {
    const s = t.standardStore();
    try {
      const pre = t.manifest(s.store);
      t.crashedApply(s, point);
      const left = holdingFiles(s);
      const atCrash = t.manifest(s.store);
      for (const apply of [true, false]) {
        const blocked = mod.__testonly__.applyPlan(
          { store: s.store, changes: t.standardChanges() },
          { apply, holdingRoot: s.holdingRoot },
        );
        assert.strictEqual(blocked.ok, false);
        assert.ok(/crashed: run recover on this store.*journal\.json/.test(saidBy(blocked)), saidBy(blocked));
      }
      assert.deepStrictEqual(holdingFiles(s), left, "a refused run leaves the leftovers alone");
      assert.deepStrictEqual(t.manifest(s.store), atCrash);
      const res = recoverIn(s);
      assert.deepStrictEqual([res.ok, res.outcome, res.dryRun], [true, ends, false], saidBy(res));
      if (ends === "unchanged") {
        assert.deepStrictEqual(t.manifest(s.store), pre);
        assert.deepStrictEqual(holdingFiles(s), [], "no leftover");
      } else {
        assert.deepStrictEqual(Object.keys(t.manifest(s.store)), ["MEMORY.md", "fix.md", "keep.md"]);
        assert.deepStrictEqual(holdingFiles(s), [`store.${res.runId}.json`, `store.${res.runId}.old`]);
      }
    } finally {
      s.cleanup();
    }
  });
}

ok("recover: when what is on disk does not decide it, nothing changes and every path is listed", () => {
  const s = t.standardStore();
  try {
    t.crashedApply(s, "after-rename-2");
    fs.appendFileSync(path.join(s.store, "keep.md"), "edited after the crash\n");
    const store = t.manifest(s.store);
    const left = holdingFiles(s);
    const res = recoverIn(s);
    assert.deepStrictEqual([res.ok, res.outcome], [false, "diverged"], saidBy(res));
    assert.deepStrictEqual(t.manifest(s.store), store);
    assert.deepStrictEqual(holdingFiles(s), left);
    const said = res.problems.join(" ");
    for (const piece of ["cannot decide", ".old'", ".new'", ".journal.json'", "unlike before the run in"]) {
      assert.ok(said.includes(piece), `${piece}: ${said}`);
    }
  } finally {
    s.cleanup();
  }
});

ok("recover: it acts only on a dead run's own journal", () => {
  const s = t.standardStore();
  try {
    const none = recoverIn(s);
    assert.ok(!none.ok && /nothing to recover/.test(saidBy(none)), saidBy(none));
    t.crashedApply(s, "after-rename-1");
    const journal = t.only(t.findUnder(s.holdingRoot, t.IN_FLIGHT), "journal");
    const text = fs.readFileSync(journal, "utf8");
    const left = holdingFiles(s);
    const refusedFor = (why, extra) => {
      const res = recoverIn(s, extra);
      assert.ok(!res.ok && why.test(saidBy(res)), saidBy(res));
      assert.deepStrictEqual(holdingFiles(s), left);
      assert.ok(!fs.existsSync(s.store), "the store is still where the crash left it");
    };
    refusedFor(/cannot tell.*access denied/, { processStartTime: () => failWith("access denied") });
    refusedFor(/belongs to a running process/, { processStartTime: () => JSON.parse(text).processStart });
    fs.writeFileSync(journal, JSON.stringify({ ...JSON.parse(text), store: path.join(s.base, "elsewhere") }));
    refusedFor(/is about/);
    fs.writeFileSync(journal, "{ half");
    refusedFor(/cannot be read/);
    fs.writeFileSync(journal, text);
    assert.strictEqual(recoverIn(s).ok, true);
  } finally {
    s.cleanup();
  }
});

ok("apply: when the original cannot go back, the lease stays and recover restores it later", () => {
  const s = scratch("noway");
  const before = snapshot(s.store);
  const res = check(s, [deletion("drop_one.md")], {
    rename: renameSeam((n, from, to) => {
      if (n === 2) {
        fs.mkdirSync(to);
        fs.writeFileSync(path.join(to, "intruder.md"), "x");
      }
      if (n >= 2) failWith("ENOTEMPTY");
    }),
  });
  assert.deepStrictEqual([res.ok, res.outcome], [false, "diverged"], saidBy(res));
  assert.ok(/run recover/.test(saidBy(res)), saidBy(res));
  assert.deepStrictEqual(holdingFiles(s), [`agent.${res.runId}.new`, `agent.${res.runId}.old`, "agent.journal.json"]);
  fs.rmSync(s.store, { recursive: true });
  const back = recoverIn(s, { processStartTime: () => null });
  assert.deepStrictEqual([back.ok, back.outcome], [true, "unchanged"], saidBy(back));
  assertUnchanged(s.store, before, "restored");
});

ok("apply: a plan on disk without its undo record is applied but not ok", () => {
  const s = scratch("norecord");
  let blocker = null;
  const res = check(s, [deletion("drop_one.md")], {
    afterStagedCheck: ({ stagedDir }) => {
      blocker = stagedDir.replace(/\.new$/, ".json");
      fs.mkdirSync(path.join(blocker, "in-the-way"), { recursive: true });
    },
  });
  assert.deepStrictEqual([res.ok, res.applied, res.outcome], [false, true, "applied"], saidBy(res));
  assert.ok(/undo record was not observed/.test(saidBy(res)), saidBy(res));
  assert.ok(holdingFiles(s).includes("agent.journal.json"), "the lease stays");
  fs.rmSync(blocker, { recursive: true });
  const done = recoverIn(s, { processStartTime: () => null });
  assert.deepStrictEqual([done.ok, done.outcome], [true, "applied"], saidBy(done));
});

ok("apply: a failed close while the copy is written is fatal and the store is not moved", () => {
  const s = scratch("close");
  const before = snapshot(s.store);
  const orig = { openSync: fs.openSync, closeSync: fs.closeSync };
  const staged = new Set();
  let injected = 0;
  fs.openSync = (p, flags, mode) => {
    const fd = orig.openSync(p, flags, mode);
    if (path.dirname(String(p)).endsWith(".new")) staged.add(fd);
    return fd;
  };
  fs.closeSync = (fd) => {
    orig.closeSync(fd);
    if (staged.delete(fd)) {
      injected++;
      failWith("ENOSPC");
    }
  };
  let res;
  try {
    res = check(s, [correction("drop_one.md", memoryFile("drop-one", "new\n"))]);
  } finally {
    Object.assign(fs, orig);
  }
  assert.strictEqual(injected, 1);
  assert.deepStrictEqual([res.ok, res.outcome], [false, "unchanged"], saidBy(res));
  assert.ok(/staging 'drop_one\.md' failed: ENOSPC/.test(saidBy(res)), saidBy(res));
  assertUnchanged(s.store, before, "a short write never reaches the store");
  assert.ok(!fs.existsSync(s.holdingRoot));
});

ok("apply: a refused run removes only the holding directories it made", () => {
  const s = scratch("tidy");
  fs.mkdirSync(s.holdingRoot, { mode: 0o700 });
  const res = check(s, [correction("drop_one.md", "no frontmatter\n")]);
  assert.strictEqual(res.ok, false);
  assert.deepStrictEqual(fs.readdirSync(s.holdingRoot), [], "the root was there before; the store's directory was not");
});

ok("dry run: it refuses what an apply would refuse about the holding area, writing nothing", () => {
  const s = scratch("drygrounds");
  const repo = path.join(s.base, "repo");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const cases = [
    [/inside a git repository/, { holdingRoot: path.join(repo, "h") }],
    [/must not contain one another/, { holdingRoot: path.join(s.store, "h") }],
    [/different volumes/, { deviceOf: (p) => (path.basename(p) === "agent" ? 1n : 2n) }],
  ];
  for (const [why, extra] of cases) {
    for (const apply of [false, true]) {
      const res = check(s, [deletion("drop_one.md")], { apply, ...extra });
      assert.ok(!res.ok && why.test(saidBy(res)), `${apply}: ${saidBy(res)}`);
    }
  }
  assert.deepStrictEqual(fs.readdirSync(repo), [".git"]);
  assert.ok(!fs.existsSync(s.holdingRoot) && !fs.existsSync(path.join(s.store, "h")));
});

ok("a plan whose new body equals the file is refused before anything moves", () => {
  const s = scratch("same");
  const same = fs.readFileSync(path.join(s.store, "drop_one.md"), "utf8");
  for (const apply of [false, true]) {
    const res = check(s, [correction("drop_one.md", same)], { apply });
    assert.ok(!res.ok && /changes no byte/.test(saidBy(res)), saidBy(res));
  }
  assert.ok(!fs.existsSync(s.holdingRoot));
});

function slugStore(slugs) {
  const s = scratch("copies");
  fs.rmSync(s.store, { recursive: true });
  fs.mkdirSync(s.store);
  for (const [name, slug] of Object.entries(slugs)) fs.writeFileSync(path.join(s.store, name), memoryFile(slug));
  fs.writeFileSync(
    path.join(s.store, "MEMORY.md"),
    Object.keys(slugs).map((n) => `- [${n}](${n}) — hook\n`).join(""),
  );
  return s;
}

ok("duplicate names: going from three copies to two is accepted, by a delete or by a rename", () => {
  const three = { "a.md": "same", "b.md": "same", "c.md": "same", "d.md": "other" };
  for (const change of [deletion("c.md"), correction("a.md", memoryFile("renamed"))]) {
    for (const apply of [false, true]) {
      const res = check(slugStore(three), [change], { apply });
      assert.strictEqual(res.ok, true, saidBy(res));
      assert.deepStrictEqual(res.carriedFindings.map((f) => f.kind), ["duplicate-name-slug"]);
    }
  }
});

ok("duplicate names: going from two copies to three is refused", () => {
  const s = slugStore({ "a.md": "same", "b.md": "same", "c.md": "other" });
  const res = check(s, [correction("c.md", memoryFile("same", "new\n"))], { apply: false });
  assert.ok(!res.ok && /would leave the store dirty.*duplicate-name-slug/.test(saidBy(res)), saidBy(res));
});

ok("duplicates: one copy fewer is carried and one more blocks, for index lines and names alike", () => {
  const dir = "store";
  const record = (copies) => ({
    dir,
    maxIndexLines: 200,
    indexMalformed: [],
    indexLineCount: copies,
    indexEntries: Array.from({ length: copies }, (_, i) => ({ line: i + 1, title: "A", target: "a.md", hook: "h" })),
    files: ["a.md", ...Array.from({ length: copies - 1 }, (_, i) => `n${i}.md`)].map((file) => ({
      file,
      hasFrontmatter: true,
      name: "same",
      description: "d",
      type: "feedback",
      wikilinks: [],
    })),
  });
  const duplicates = (copies) =>
    integrity.evaluate({ stores: [record(copies)] }).findings.filter((f) => f.kind.startsWith("duplicate-"));
  const judge = (from, to) =>
    stage.judgeFindings({ current: duplicates(from), staged: duplicates(to), stagedRecord: record(to), touched: [] });
  assert.deepStrictEqual(duplicates(3).map((f) => f.kind).sort(), ["duplicate-index-entry", "duplicate-name-slug"]);
  assert.deepStrictEqual([judge(3, 2).blocking.length, judge(3, 2).carried.length], [0, 2]);
  assert.deepStrictEqual([judge(3, 3).blocking.length, judge(3, 3).carried.length], [0, 2]);
  assert.deepStrictEqual(judge(2, 3).blocking.map((b) => b.why), ["new", "new"]);
});

const undoIn = (s, runId, extra = {}) =>
  mod.__testonly__.undo(s.store, runId, { holdingRoot: s.holdingRoot, ...extra });

function applied(label) {
  const s = scratch(label);
  fs.writeFileSync(path.join(s.store, "MEMORY.md"), ODD_INDEX);
  fs.writeFileSync(path.join(s.store, "notes.bin"), Buffer.from([0, 0xff, 13, 10, 0]));
  const before = snapshot(s.store);
  const res = check(s, [correction("keep_one.md", memoryFile("keep-one", "new\n")), deletion("drop_one.md")]);
  assert.strictEqual(res.ok, true, saidBy(res));
  return { s, before, after: snapshot(s.store), runId: res.runId };
}

ok("undo: the exact earlier bytes and entry set come back, and the applied directory is kept", () => {
  const { s, before, after, runId } = applied("undo");
  const res = undoIn(s, runId);
  assert.deepStrictEqual([res.ok, res.outcome, res.dryRun, res.exit, res.runId], [true, "applied", false, 0, runId], saidBy(res));
  assert.deepStrictEqual(fs.readdirSync(s.store).sort(), [...before.keys()].sort());
  assertUnchanged(s.store, before, "byte for byte");
  assertUnchanged(only(keyDir(s), ".undone"), after, "what the apply made is kept");
  assert.deepStrictEqual(holdingFiles(s), [`agent.${runId}.json`, `agent.${runId}.undo.json`, `agent.${runId}.undone`]);
  assert.deepStrictEqual(
    res.differs.map((d) => [d.name, d.change]),
    [["MEMORY.md", "changed"], ["drop_one.md", "added"], ["keep_one.md", "changed"]],
  );
  const again = undoIn(s, runId);
  assert.deepStrictEqual([again.ok, again.outcome], [false, "unchanged"], saidBy(again));
  assertUnchanged(s.store, before, "a second undo changes nothing");
  assert.ok(!holdingFiles(s).includes("agent.journal.json"), "no lease is left behind");
});

ok("undo: a bad run id, an unknown run and a live lease are refused, and nothing is moved", () => {
  const { s, after, runId } = applied("undo-no");
  const left = holdingFiles(s);
  const refused = (id, why) => {
    const res = undoIn(s, id);
    assert.ok(!res.ok && why.test(saidBy(res)), saidBy(res));
    assertUnchanged(s.store, after, "the store is as the apply left it");
  };
  for (const id of ["", "../" + runId, undefined]) refused(id, /is not a run id/);
  refused("0".repeat(32), /nothing to undo/);
  assert.deepStrictEqual(holdingFiles(s), left);
  const lease = path.join(keyDir(s), "agent.journal.json");
  const mine = { runId: "1".repeat(32), pid: process.pid, processStart: swap.processStartTime(process.pid), store: s.store };
  fs.writeFileSync(lease, JSON.stringify(mine));
  refused(runId, /in flight/);
  assert.deepStrictEqual(holdingFiles(s), [...left, "agent.journal.json"].sort());
});

ok("undo: a store edited between the first check and the rename is not moved", () => {
  const { s, runId } = applied("undo-late");
  const res = undoIn(s, runId, {
    beforeFirstRename: () => fs.appendFileSync(path.join(s.store, "keep_one.md"), "late"),
    rename: () => assert.fail("nothing may be renamed"),
  });
  assert.deepStrictEqual([res.ok, res.outcome], [false, "diverged"], saidBy(res));
  assert.ok(!holdingFiles(s).includes("agent.journal.json"), "no lease is left behind");
  only(keyDir(s), ".old");
});

ok("undo: when the original cannot be moved in, the applied store is put back and the original is kept", () => {
  const { s, after, runId } = applied("undo-back");
  const res = undoIn(s, runId, { rename: renameSeam((n) => n === 2 && failWith("ENOTEMPTY")) });
  assert.deepStrictEqual([res.ok, res.outcome], [false, "unchanged"], saidBy(res));
  assertUnchanged(s.store, after, "put back");
  assert.deepStrictEqual(holdingFiles(s), [`agent.${runId}.json`, `agent.${runId}.old`]);
  assert.strictEqual(undoIn(s, runId).ok, true);
});

function crashedUndo(s, runId, crashAt) {
  const code =
    "const [m, s, r, o] = process.argv.slice(1);" +
    "require(m).__testonly__.undo(s, r, JSON.parse(o)); process.stdout.write('RETURNED');";
  const opts = JSON.stringify({ holdingRoot: s.holdingRoot, crashAt });
  const r = spawnSync(process.execPath, ["-e", code, CHECK, s.store, runId, opts], { encoding: "utf8", timeout: 30000 });
  assert.ok(!r.error && !r.stdout.includes("RETURNED") && r.status === 70, `the undo did not die at ${crashAt}: ${r.status} ${r.stderr}`);
}

for (const [point, ends] of [
  ["after-lease", "unchanged"],
  ["after-swapping", "unchanged"],
  ["after-rename-1", "unchanged"],
  ["after-rename-2", "applied"],
  ["after-record", "applied"],
]) {
  ok(`undo: after a crash ${point}, recover ends ${ends} and never removes a kept original`, () => {
    const { s, before, after, runId } = applied("undo-crash");
    crashedUndo(s, runId, point);
    const blocked = undoIn(s, runId);
    assert.ok(!blocked.ok && /run recover on this store/.test(saidBy(blocked)), saidBy(blocked));
    const res = recoverIn(s);
    assert.deepStrictEqual([res.ok, res.outcome], [true, ends], saidBy(res));
    assert.ok(!holdingFiles(s).includes("agent.journal.json"), "the lease is gone");
    if (ends === "applied") {
      assertUnchanged(s.store, before, "the undo completed");
      assertUnchanged(only(keyDir(s), ".undone"), after, "the applied directory is kept");
    } else {
      assertUnchanged(s.store, after, "the undo did not happen");
      assertUnchanged(only(keyDir(s), ".old"), before, "the original is still kept");
      assert.strictEqual(undoIn(s, runId).ok, true, "and the undo can be run again");
      assertUnchanged(s.store, before, "restored");
    }
  });
}

for (const [when, seam] of [
  ["both have judged the owner dead", "beforeTakeover"],
  ["the first holds the lease", "afterTakeover"],
]) {
  ok(`recover: two recovers race on one dead lease, the second arriving when ${when}: exactly one acts`, () => {
    const s = t.standardStore();
    try {
      const pre = t.manifest(s.store);
      t.crashedApply(s, "after-rename-1");
      const renames = [];
      const rename = (from, to) => {
        renames.push(path.basename(from));
        fs.renameSync(from, to);
      };
      let second = null;
      const first = recoverIn(s, { rename, [seam]: () => (second = recoverIn(s, { rename })) });
      assert.ok(second, "the seam never ran");
      assert.deepStrictEqual([first, second].map((r) => r.ok).sort(), [false, true], saidBy(first) + saidBy(second));
      assert.strictEqual(renames.length, 1, `the original went back once: ${renames}`);
      assert.deepStrictEqual(t.manifest(s.store), pre);
      assert.deepStrictEqual(holdingFiles(s), [], "no lease and no claim is left");
    } finally {
      s.cleanup();
    }
  });
}

ok("recover: a late second recover cannot take the first one's live lease", () => {
  const s = t.standardStore();
  try {
    t.crashedApply(s, "after-rename-1");
    const journal = t.only(t.findUnder(s.holdingRoot, t.IN_FLIGHT), "journal");
    let late = null;
    let held = null;
    const first = recoverIn(s, {
      beforeTakeover: () => {
        const dead = swap.readJournal(journal).journal;
        const files = swap.runFiles(path.dirname(journal), "store", dead.runId);
        const live = { ...dead, pid: process.pid, processStart: swap.processStartTime(process.pid) };
        swap.takeOverLease(files, "store", dead, live);
        try {
          swap.takeOverLease(files, "store", dead, live);
        } catch (e) {
          late = e.message;
        }
        held = swap.readJournal(journal).journal.pid;
      },
    });
    assert.ok(/changed after it was read/.test(late), String(late));
    assert.strictEqual(held, process.pid, "the winner's lease is still in place");
    assert.ok(!first.ok && /changed after it was read/.test(saidBy(first)), saidBy(first));
  } finally {
    s.cleanup();
  }
});

ok("recover: a claim left behind refuses and is named; a recover that cannot decide puts the journal back", () => {
  const s = t.standardStore();
  try {
    t.crashedApply(s, "after-rename-2");
    const journal = t.only(t.findUnder(s.holdingRoot, t.IN_FLIGHT), "journal");
    const text = fs.readFileSync(journal);
    fs.appendFileSync(path.join(s.store, "keep.md"), "edited after the crash\n");
    const left = holdingFiles(s);
    const undecided = recoverIn(s);
    assert.ok(!undecided.ok && /cannot decide/.test(saidBy(undecided)), saidBy(undecided));
    assert.ok(fs.readFileSync(journal).equals(text), "the dead run's journal is back, so the next recover can act");
    assert.deepStrictEqual(holdingFiles(s), left);
    const hash = stage.sha256(swap.encode(JSON.parse(text.toString("utf8")))).slice(0, 32);
    const claim = path.join(path.dirname(journal), `store.${hash}.claim`);
    fs.writeFileSync(claim, "left");
    const claimed = recoverIn(s);
    assert.ok(!claimed.ok && /another recover is taking over/.test(saidBy(claimed)), saidBy(claimed));
    assert.ok(claimed.problems.join(" ").includes(claim), "the file to remove is named");
    assert.ok(fs.readFileSync(journal).equals(text) && fs.existsSync(claim));
  } finally {
    s.cleanup();
  }
});

for (const point of ["after-stage", "after-swapping"]) {
  ok(`recover: a crash ${point}, then a new file in the store: the run is cleared and later runs work`, () => {
    const s = t.standardStore();
    try {
      t.crashedApply(s, point);
      fs.writeFileSync(path.join(s.store, "saved.md"), memoryFile("saved", "written after the crash\n"));
      fs.appendFileSync(path.join(s.store, "MEMORY.md"), "- [saved.md](saved.md) — hook\n");
      const store = t.manifest(s.store);
      const res = recoverIn(s);
      assert.deepStrictEqual([res.ok, res.applied, res.outcome], [false, false, "diverged"], saidBy(res));
      assert.deepStrictEqual(named(res), [["MEMORY.md", "changed"], ["saved.md", "added"]]);
      assert.deepStrictEqual(t.manifest(s.store), store, "recover leaves the store alone");
      assert.deepStrictEqual(holdingFiles(s), [], "the lease and the staged copy are gone");
      assert.ok(/never moved the store/.test(res.notes.join(" ")), res.notes.join(" "));
      for (const apply of [false, true]) {
        const next = mod.__testonly__.applyPlan(
          { store: s.store, changes: t.standardChanges() },
          { apply, holdingRoot: s.holdingRoot },
        );
        assert.strictEqual(next.ok, true, `apply=${apply}: ${saidBy(next)}`);
      }
    } finally {
      s.cleanup();
    }
  });
}

function mustNotDecide(s) {
  const left = holdingFiles(s);
  const res = recoverIn(s, { rename: () => assert.fail("nothing may be renamed") });
  assert.ok(!res.ok && /cannot decide/.test(saidBy(res)), saidBy(res));
  assert.deepStrictEqual(holdingFiles(s), left);
}

ok("recover: an edited directory that moved aside is not put back as the store", () => {
  const s = t.standardStore();
  try {
    t.crashedApply(s, "after-rename-1");
    const old = t.only(t.findUnder(s.holdingRoot, t.OLD_DIR), "old directory");
    fs.appendFileSync(path.join(old, "keep.md"), "edited\n");
    mustNotDecide(s);
    assert.ok(!fs.existsSync(s.store));
  } finally {
    s.cleanup();
  }
});

ok("recover: with an old directory there, a changed store does not count as never moved", () => {
  const s = t.standardStore();
  try {
    t.crashedApply(s, "after-rename-2");
    fs.appendFileSync(path.join(s.store, "keep.md"), "edited\n");
    mustNotDecide(s);
  } finally {
    s.cleanup();
  }
});

ok("recover: with no store and no old directory, the staged copy is not removed", () => {
  const s = t.standardStore();
  try {
    t.crashedApply(s, "after-stage");
    fs.renameSync(s.store, path.join(s.base, "taken-away"));
    mustNotDecide(s);
    t.only(t.findUnder(s.holdingRoot, /\.new$/), "staged copy");
  } finally {
    s.cleanup();
  }
});

ok("result: a record that disagrees with the run about either manifest is not an undo record", () => {
  const s = t.standardStore();
  try {
    const res = mod.__testonly__.applyPlan(
      { store: s.store, changes: t.standardChanges() },
      { apply: true, holdingRoot: s.holdingRoot },
    );
    assert.strictEqual(res.ok, true, saidBy(res));
    const archive = t.archivedJournal(s.holdingRoot);
    const record = JSON.parse(fs.readFileSync(archive, "utf8"));
    const files = swap.runFiles(path.dirname(archive), "store", res.runId);
    const judge = (key) => {
      const target = {
        store: s.store,
        pre: swap.manifestFrom(record.pre),
        expected: swap.manifestFrom(record.expected),
        files,
      };
      const forged = key ? { ...record, [key]: { ...record[key], "keep.md": "0".repeat(64) } } : record;
      fs.writeFileSync(archive, JSON.stringify(forged));
      return mod.__testonly__.finish({ mode: "apply", target });
    };
    assert.strictEqual(judge(null).ok, true, "the untouched record is accepted");
    for (const key of ["expected", "pre"]) {
      const out = judge(key);
      assert.deepStrictEqual([out.ok, out.outcome], [false, "applied"], `${key}: ${saidBy(out)}`);
      assert.ok(/undo record was not observed/.test(saidBy(out)), saidBy(out));
    }
  } finally {
    s.cleanup();
  }
});

ok("start time on Windows: asked of Win32_Process, and an answer without a time is an error", () => {
  const asked = [];
  const answer = (status, out) => (command, args) => {
    asked.push(`${command} ${args.join(" ")}`);
    return { status, out };
  };
  assert.strictEqual(swap.windowsStartTime(77, answer(0, "134397711149895390")), "134397711149895390");
  assert.ok(/Win32_Process.*ProcessId = 77.*CreationDate/.test(asked[0]), asked[0]);
  assert.strictEqual(swap.windowsStartTime(77, answer(0, "none")), null);
  for (const [status, out] of [[0, "unreadable"], [1, ""], [1, "none"], [0, ""]]) {
    assert.throws(() => swap.windowsStartTime(77, answer(status, out)), /start time of process 77 cannot be read/);
  }
});

if (process.platform === "win32") {
  ok("start time on Windows: a process an ordinary user cannot open still has one", () => {
    assert.ok(/^\d+$/.test(swap.processStartTime(4)));
  });
}

ok("lease: when the owner cannot be judged, the refusal names the journal and the command to run, and when", () => {
  const s = t.standardStore();
  try {
    t.crashedApply(s, "after-rename-1");
    const journal = t.only(t.findUnder(s.holdingRoot, t.IN_FLIGHT), "journal");
    const left = holdingFiles(s);
    const processStartTime = () => failWith("access denied");
    const runs = [
      recoverIn(s, { processStartTime }),
      mod.__testonly__.applyPlan(
        { store: s.store, changes: t.standardChanges() },
        { apply: false, holdingRoot: s.holdingRoot, processStartTime },
      ),
    ];
    for (const res of runs) {
      const said = res.problems.join(" ");
      assert.ok(!res.ok && /cannot tell.*access denied/.test(said), said);
      assert.ok(said.includes(`journal '${journal}'`) && /Do not remove that file/.test(said), said);
      assert.ok(/no run of this tool is active/.test(said), said);
      assert.ok(/--recover --store '[^']+' --owner-gone/.test(said), said);
    }
    assert.deepStrictEqual(holdingFiles(s), left);
    const back = recoverIn(s, { processStartTime: () => null });
    assert.deepStrictEqual([back.ok, back.outcome], [true, "unchanged"], saidBy(back));
  } finally {
    s.cleanup();
  }
});

ok("apply: every staged file and the journal are flushed to disk before the store is moved", () => {
  const s = t.standardStore();
  const orig = { openSync: fs.openSync, fsyncSync: fs.fsyncSync };
  const opened = new Map();
  const flushed = [];
  let beforeMove = null;
  fs.openSync = (file, ...rest) => {
    const fd = orig.openSync(file, ...rest);
    opened.set(fd, String(file));
    return fd;
  };
  fs.fsyncSync = (fd) => {
    flushed.push(opened.get(fd));
    return orig.fsyncSync(fd);
  };
  try {
    fs.chmodSync(path.join(s.store, "keep.md"), 0o444);
    const written = fs.statSync(path.join(s.store, "keep.md")).mtimeMs;
    const res = mod.__testonly__.applyPlan(
      { store: s.store, changes: t.standardChanges() },
      { apply: true, holdingRoot: s.holdingRoot, beforeFirstRename: () => (beforeMove = [...flushed]) },
    );
    assert.deepStrictEqual([res.ok, res.outcome], [true, "applied"], saidBy(res));
    const staged = beforeMove.filter((f) => /\.new[\\/]/.test(f)).map((f) => path.basename(f));
    assert.deepStrictEqual(staged.sort(), ["MEMORY.md", "fix.md", "keep.md"]);
    assert.ok(beforeMove.some((f) => /journal/.test(f)), beforeMove.join(", "));
    const kept = fs.statSync(path.join(s.store, "keep.md"));
    assert.ok(!(kept.mode & 0o200) && Math.abs(kept.mtimeMs - written) < 1, "mode or write time changed");
  } finally {
    Object.assign(fs, orig);
    for (const dir of [s.store, ...t.findUnder(s.holdingRoot, t.OLD_DIR)]) {
      const file = path.join(dir, "keep.md");
      if (fs.existsSync(file)) fs.chmodSync(file, 0o666);
    }
    s.cleanup();
  }
});

ok("lease: a run that dies between writing the journal and putting it in place leaves no lease", () => {
  const s = t.standardStore();
  try {
    const code =
      "const [m, p, o] = process.argv.slice(1);" +
      "const fs = require('fs'); fs.linkSync = () => process.exit(70);" +
      "require(m).__testonly__.applyPlan(JSON.parse(p), JSON.parse(o));";
    const plan = JSON.stringify({ store: s.store, changes: t.standardChanges() });
    const how = JSON.stringify({ apply: true, holdingRoot: s.holdingRoot });
    const child = spawnSync(process.execPath, ["-e", code, t.MODULE_PATH, plan, how], { timeout: 30000 });
    assert.strictEqual(child.status, 70, "the run did not die while placing the journal");
    assert.deepStrictEqual(t.findUnder(s.holdingRoot, t.IN_FLIGHT), []);
    const res = mod.__testonly__.applyPlan(JSON.parse(plan), JSON.parse(how));
    assert.deepStrictEqual([res.ok, res.outcome], [true, "applied"], saidBy(res));
  } finally {
    s.cleanup();
  }
});

ok("prune: only older runs are removed, the newest undo stays, and a lease stops it", () => {
  const s = t.standardStore();
  const prune = (keep) => mod.__testonly__.prune(s.store, { holdingRoot: s.holdingRoot, keep });
  try {
    const apply = (body) =>
      mod.__testonly__.applyPlan(
        { store: s.store, changes: [t.correct("fix.md", t.memoryFile("fix", body))] },
        { apply: true, holdingRoot: s.holdingRoot },
      );
    const first = apply("one");
    sleep(20);
    const second = apply("two");
    assert.deepStrictEqual([second.ok, second.oldCopies], [true, 2], saidBy(second));
    const note = second.notes.join(" ");
    assert.ok(note.includes(`'${second.holding}' keeps 2 original`) && /deleted .*--prune/.test(note), note);

    const res = prune();
    assert.deepStrictEqual([res.ok, res.oldCopies, res.removed.length], [true, 1, 2], saidBy(res));
    assert.ok(res.removed.every((p) => p.includes(first.runId)), res.removed.join(", "));
    assert.strictEqual(prune(-1).ok, false);
    assert.strictEqual(undoIn(s, second.runId).ok, true, "the newest undo still works");

    const all = prune(0);
    assert.deepStrictEqual([all.ok, all.oldCopies], [true, 0], saidBy(all));
    assert.deepStrictEqual(holdingFiles(s), []);

    t.crashedApply(s, "after-stage");
    const left = holdingFiles(s);
    const held = prune(0);
    assert.ok(!held.ok && /crashed: run recover/.test(held.problems.join(" ")), saidBy(held));
    assert.deepStrictEqual(holdingFiles(s), left);
  } finally {
    s.cleanup();
  }
});

ok("gate: a new body holding half a surrogate pair is refused", () => {
  const verdict = mod.validatePlan({ changes: [t.correct("fix.md", `text ${String.fromCharCode(0xd800)} more`)] });
  assert.ok(!verdict.ok && /well-formed/.test(verdict.violations[0].reason), JSON.stringify(verdict));
  assert.strictEqual(mod.validatePlan({ changes: [t.correct("fix.md", "a pair \u{1F600} is fine")] }).ok, true);
});

ok("lease: the advice for a dead owner allows that the run may have just finished", () => {
  const s = t.standardStore();
  try {
    t.crashedApply(s, "after-stage");
    const journal = t.only(t.findUnder(s.holdingRoot, t.IN_FLIGHT), "journal");
    const processStartTime = () => {
      fs.rmSync(journal, { force: true });
      return null;
    };
    const res = mod.__testonly__.applyPlan(
      { store: s.store, changes: t.standardChanges() },
      { apply: false, holdingRoot: s.holdingRoot, processStartTime },
    );
    const said = res.problems.join(" ");
    assert.ok(!res.ok && /may have just finished/.test(said), said);
  } finally {
    s.cleanup();
  }
});

ok("result: a store that is not there is reported as absent, not as unreadable", () => {
  const s = t.standardStore();
  try {
    let renames = 0;
    const rename = (from, to) => {
      if (renames++) failWith("EIO");
      fs.renameSync(from, to);
    };
    const res = mod.__testonly__.applyPlan(
      { store: s.store, changes: t.standardChanges() },
      { apply: true, holdingRoot: s.holdingRoot, rename },
    );
    const said = res.problems.join(" ");
    assert.deepStrictEqual([res.ok, res.outcome], [false, "unknown"], said);
    assert.ok(/the store '.*' is absent/.test(said) && !/cannot be read/.test(said), said);
  } finally {
    s.cleanup();
  }
});

ok("the helper modules build no result of their own", () => {
  for (const file of ["memory-apply-stage.js", "memory-apply-swap.js"]) {
    assert.deepStrictEqual(strayResultLiterals(fs.readFileSync(path.join(__dirname, file), "utf8")), [], file);
  }
});

console.log(`\nmemory-apply: ${pass}/${pass + fail} pass`);
process.exit(fail ? 1 : 0);
