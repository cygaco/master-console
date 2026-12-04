#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const t = require("./memory-apply.test-support.js");

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "memapply-holds-home-"));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.on("exit", () => fs.rmSync(HOME, { recursive: true, force: true }));

const { test, done } = t.runner();
const said = (res) => [...res.problems, ...res.violations.map((v) => v.reason), ...res.notes].join(" | ");
const apply = (s, changes, extra = {}) =>
  t.api("applyPlan")({ store: s.store, changes }, { apply: true, holdingRoot: s.holdingRoot, ...extra });
const opts = (s, extra = {}) => ({ holdingRoot: s.holdingRoot, ...extra });
const fail = (message) => {
  throw Object.assign(new Error(message), { code: message });
};
const withStore = (fn) => () => {
  const s = t.standardStore();
  try {
    fn(s);
  } finally {
    s.cleanup();
  }
};
const body = (text) => t.memoryFile("fix", text);

test("names: a delete naming a file with a leading or trailing space is refused, store untouched", withStore((s) => {
  const before = t.manifest(s.store);
  for (const name of [" drop.md", "drop.md "]) {
    const res = apply(s, [t.remove(name)]);
    assert.ok(!res.ok && /whitespace|unsafe/.test(said(res)), said(res));
    assert.deepStrictEqual(t.manifest(s.store), before, `'${name}' must not delete drop.md`);
  }
}));

test("no change: an identical new body takes no lease", withStore((s) => {
  let asked = 0;
  const same = fs.readFileSync(path.join(s.store, "fix.md"), "utf8");
  const res = apply(s, [t.correct("fix.md", same)], { processStartTime: () => (asked++, fail("asked")) });
  assert.strictEqual(res.outcome, "unchanged", said(res));
  assert.ok(/changes no byte/.test(said(res)), said(res));
  assert.strictEqual(asked, 0, "no lease owner was ever identified");
  assert.ok(!fs.existsSync(s.holdingRoot));
}));

test("no change: recover settles a crashed run whose store and kept original are identical", withStore((s) => {
  t.crashedApply(s, "after-rename-2");
  const journal = t.only(t.findUnder(s.holdingRoot, t.IN_FLIGHT), "journal");
  const j = JSON.parse(fs.readFileSync(journal, "utf8"));
  const old = t.only(t.findUnder(s.holdingRoot, t.OLD_DIR), "old directory");
  fs.rmSync(s.store, { recursive: true });
  fs.cpSync(old, s.store, { recursive: true });
  fs.writeFileSync(journal, JSON.stringify({ ...j, expected: j.pre }));
  const res = t.api("recover")(s.store, opts(s));
  assert.ok(res.ok, said(res));
  assert.ok(!fs.existsSync(journal), "the dead lease is gone");
}));

test("modes: holding and staged directories are made 0700", withStore((s) => {
  const made = [];
  const mkdir = (dir, o) => (made.push(o.mode), fs.mkdirSync(dir, o));
  const res = apply(s, t.standardChanges(), { mkdir });
  assert.ok(res.ok, said(res));
  assert.deepStrictEqual(made, [0o700, 0o700]);
}));

test("modes: a holding directory open to group or others is refused with the chmod to run", withStore((s) => {
  assert.ok(apply(s, [t.remove("drop.md")]).ok);
  const perStore = path.join(s.holdingRoot, fs.readdirSync(s.holdingRoot)[0]);
  const before = t.manifest(s.store);
  for (const open of [s.holdingRoot, perStore]) {
    const seams = { platform: "linux", modeOf: (d) => (path.resolve(d) === path.resolve(open) ? 0o40755 : 0o40700) };
    const res = apply(s, [t.remove("keep.md")], seams);
    assert.ok(!res.ok && said(res).includes(`chmod 700 '${path.resolve(open)}'`), said(res));
    assert.deepStrictEqual(t.manifest(s.store), before);
  }
}));

test("names: an entry whose name is not valid UTF-8 refuses the run before any change", withStore((s) => {
  const before = t.manifest(s.store);
  const readdir = (dir, o) => {
    const real = fs.readdirSync(dir, o);
    if (path.basename(dir) !== "store") return real;
    const odd = Buffer.from([0x61, 0xff]);
    return [...real, o && o.encoding === "buffer" ? odd : odd.toString("utf8")];
  };
  for (const run of [false, true]) {
    const res = apply(s, t.standardChanges(), { apply: run, readdir });
    assert.ok(!res.ok && /not valid UTF-8/.test(said(res)) && /61ff/.test(said(res)), said(res));
    assert.deepStrictEqual(t.manifest(s.store), before);
  }
}));

function twoRuns(s) {
  const first = apply(s, [t.correct("fix.md", body("one"))]);
  const real = Date.now;
  Date.now = () => 1000;
  let second;
  try {
    second = apply(s, [t.correct("fix.md", body("two"))]);
  } finally {
    Date.now = real;
  }
  assert.ok(first.ok && second.ok, said(first) + said(second));
  return [first, second];
}

test("prune: a clock set back does not cost the newest undo", withStore((s) => {
  const [, second] = twoRuns(s);
  const res = t.api("prune")(s.store, opts(s));
  assert.ok(res.ok, said(res));
  const undone = t.api("undo")(s.store, second.runId, opts(s));
  assert.ok(undone.ok, said(undone));
  assert.strictEqual(fs.readFileSync(path.join(s.store, "fix.md"), "utf8"), body("one"));
}));

test("prune: a kept original that differs from its record is kept and named", withStore((s) => {
  const [first] = twoRuns(s);
  const old = t.findUnder(s.holdingRoot, t.OLD_DIR).find((d) => d.includes(first.runId));
  fs.writeFileSync(path.join(old, "stranded.md"), "written by something else");
  for (const keep of [1, 0]) {
    const res = t.api("prune")(s.store, opts(s, { keep }));
    assert.ok(fs.existsSync(path.join(old, "stranded.md")), `--keep ${keep}: ${said(res)}`);
    assert.ok(res.ok && said(res).includes(old), said(res));
  }
}));

test("prune: a kept original that cannot be read is kept, and no write is claimed", withStore((s) => {
  const [first] = twoRuns(s);
  const old = t.findUnder(s.holdingRoot, t.OLD_DIR).find((d) => d.includes(first.runId));
  const real = fs.readFileSync;
  fs.readFileSync = (file, ...rest) =>
    String(file).startsWith(old + path.sep) ? fail("EACCES") : real(file, ...rest);
  let res;
  try {
    res = t.api("prune")(s.store, opts(s, { keep: 0 }));
  } finally {
    fs.readFileSync = real;
  }
  assert.ok(fs.existsSync(path.join(old, "fix.md")), said(res));
  assert.ok(res.ok && said(res).includes(old), said(res));
  assert.ok(/differ from their record or could not be read/.test(said(res)), said(res));
  assert.ok(!/wrote/.test(said(res)), said(res));
}));

test("owner: recover with the owner-gone word archives the run, and undo restores it", withStore((s) => {
  const before = t.manifest(s.store);
  t.crashedApply(s, "after-rename-2");
  const { runId } = JSON.parse(fs.readFileSync(t.only(t.findUnder(s.holdingRoot, t.IN_FLIGHT), "journal"), "utf8"));
  const unreadable = () => fail("denied");
  const refused = t.api("recover")(s.store, opts(s, { processStartTime: unreadable }));
  assert.ok(!refused.ok && /--recover --store '.*' --owner-gone/.test(said(refused)), said(refused));
  assert.ok(!/safe to remove the journal/.test(said(refused)), said(refused));
  const res = t.api("recover")(s.store, opts(s, { processStartTime: unreadable, ownerGone: true }));
  assert.deepStrictEqual([res.ok, res.outcome], [true, "applied"], said(res));
  const undone = t.api("undo")(s.store, runId, opts(s));
  assert.ok(undone.ok, said(undone));
  assert.deepStrictEqual(t.manifest(s.store), before);
}));

test("owner: the owner-gone word does not override an owner seen running", withStore((s) => {
  t.crashedApply(s, "after-rename-2");
  const journal = t.only(t.findUnder(s.holdingRoot, t.IN_FLIGHT), "journal");
  const { processStart } = JSON.parse(fs.readFileSync(journal, "utf8"));
  const res = t.api("recover")(s.store, opts(s, { processStartTime: () => processStart, ownerGone: true }));
  assert.ok(!res.ok && /running process/.test(said(res)), said(res));
  assert.ok(fs.existsSync(journal));
}));

const reported = (res, why) => {
  assert.strictEqual(res.ok, false, said(res));
  assert.ok(res.problems.some((p) => why.test(p)), `${why}: ${said(res)}`);
};
const failAt = (step) => (what) => {
  if (what === step) fail("EINJECTED");
};
const invalid = [t.correct("fix.md", "no frontmatter\n")];

test("cleanup: a failure releasing a refused apply is reported", withStore((s) => {
  reported(apply(s, invalid, { cleanup: failAt("apply") }), /cleaning up the run failed: EINJECTED/);
}));
test("cleanup: a failure removing a holding directory is reported", withStore((s) => {
  reported(apply(s, invalid, { cleanup: failAt("holding-directory") }), /could not remove the empty directory .*EINJECTED/);
}));
test("cleanup: a failure removing the staged copy is reported", withStore((s) => {
  reported(apply(s, t.standardChanges(), { apply: false, cleanup: failAt("staged-copy") }), /could not remove '.*EINJECTED/);
}));
test("cleanup: a failure putting a dead journal back is reported", withStore((s) => {
  t.crashedApply(s, "after-rename-1");
  const old = t.only(t.findUnder(s.holdingRoot, t.OLD_DIR), "old directory");
  fs.writeFileSync(path.join(old, "extra.md"), "x");
  reported(t.api("recover")(s.store, opts(s, { cleanup: failAt("recover") })), /putting the journal .* back failed: EINJECTED/);
}));
test("cleanup: a failure releasing a refused undo is reported", withStore((s) => {
  const run = apply(s, t.standardChanges());
  const res = t.api("undo")(s.store, run.runId, opts(s, { beforeFirstRename: () => fail("stop"), cleanup: failAt("undo") }));
  reported(res, /cleaning up the run failed: EINJECTED/);
}));
test("cleanup: a failure removing a prune's journal is reported", withStore((s) => {
  assert.ok(apply(s, t.standardChanges()).ok);
  reported(t.api("prune")(s.store, opts(s, { cleanup: failAt("prune") })), /removing the journal .* failed: EINJECTED/);
}));

test("flags: an unknown flag next to --apply does nothing", withStore((s) => {
  const before = t.manifest(s.store);
  const plan = path.join(s.base, "plan.json");
  fs.writeFileSync(plan, JSON.stringify({ store: s.store, changes: t.standardChanges() }));
  const r = spawnSync(process.execPath, [t.MODULE_PATH, "--plan", plan, "--apply", "--dry-run", "--json"], {
    encoding: "utf8",
  });
  assert.strictEqual(r.status, 2, r.stdout);
  assert.ok(/unknown argument\(s\): --dry-run/.test(r.stdout), r.stdout);
  assert.deepStrictEqual(t.manifest(s.store), before);
}));

function cliStore(s) {
  s.holdingRoot = path.join(HOME, ".claude", "memory-apply");
  const [first] = twoRuns(s);
  const plan = path.join(s.base, "plan.json");
  fs.writeFileSync(plan, JSON.stringify({ store: s.store, changes: [t.correct("fix.md", body("three"))] }));
  return { plan, runId: first.runId };
}

function refusedUntouched(s, args, why) {
  const seen = () => [
    t.manifest(s.store),
    t.findUnder(s.holdingRoot, /./).filter((p) => fs.lstatSync(p).isFile()).sort()
      .map((p) => [p, fs.readFileSync(p, "utf8")]),
  ];
  const before = seen();
  const r = spawnSync(process.execPath, [t.MODULE_PATH, ...args, "--json"], { encoding: "utf8" });
  assert.deepStrictEqual(seen(), before, `${args.join(" ")} changed something: ${r.stdout}`);
  assert.strictEqual(r.status, 2, `${args.join(" ")}: ${r.stdout}`);
  const { problems } = JSON.parse(r.stdout);
  assert.ok(why.test(problems.join(" | ")), `${args.join(" ")}: ${problems.join(" | ")}`);
}

test("flags: a flag left without its value does not turn the next flag into one", withStore((s) => {
  cliStore(s);
  refusedUntouched(s, ["--prune", "--store", s.store, "--plan", "--keep=5"], /unknown argument\(s\): --keep=5/);
}));

const VALUE_FLAGS = [
  ["--plan", /--plan takes a plan file, and none was given/, () => [["--plan"], ["--plan", "--apply"]]],
  ["--store", /--store takes a directory, and none was given/, () => [["--prune", "--store"], ["--store", "--prune"]]],
  ["--undo", /--undo takes a run id, and none was given/, (s) => [["--store", s.store, "--undo"], ["--undo", "--store", s.store]]],
  ["--keep", /--keep takes a whole number, 0 or more, and none was given/, (s) => [
    ["--prune", "--store", s.store, "--keep"],
    ["--prune", "--keep", "--store", s.store],
  ]],
];
for (const [flag, why, lines] of VALUE_FLAGS) {
  test(`flags: ${flag} with no value, or with a flag after it, is refused`, withStore((s) => {
    cliStore(s);
    for (const args of lines(s)) refusedUntouched(s, args, why);
  }));
}

const FOREIGN = [
  ["a dry run", (s, c) => [
    [["--plan", c.plan, "--store", s.store], /a dry run does not take --store/],
    [["--plan", c.plan, "--keep", "0"], /a dry run does not take --keep/],
  ]],
  ["an apply", (s, c) => [
    [["--plan", c.plan, "--apply", "--keep", "0"], /--apply does not take --keep/],
    [["--plan", c.plan, "--apply", "--store", s.store], /--apply does not take --store/],
  ]],
  ["a recover", (s, c) => [
    [["--recover", "--store", s.store, "--plan", c.plan], /--recover does not take --plan/],
    [["--recover", "--store", s.store, "--keep", "0"], /--recover does not take --keep/],
  ]],
  ["an undo", (s, c) => [
    [["--undo", c.runId, "--store", s.store, "--plan", c.plan], /--undo does not take --plan/],
    [["--undo", c.runId, "--store", s.store, "--keep", "0"], /--undo does not take --keep/],
  ]],
  ["a prune", (s, c) => [
    [["--prune", "--store", s.store, "--plan", c.plan], /--prune does not take --plan/],
    [["--prune", "--store", s.store, "--undo", c.runId], /one at a time/],
  ]],
];
for (const [mode, lines] of FOREIGN) {
  test(`flags: ${mode} refuses an argument it does not use`, withStore((s) => {
    const c = cliStore(s);
    for (const [args, why] of lines(s, c)) refusedUntouched(s, args, why);
  }));
}

function posixModes() {
  const real = {};
  const modes = new Map();
  const born = new Map();
  const open = new Map();
  const key = (p) => path.join(fs.realpathSync.native(path.dirname(String(p))), path.basename(String(p)));
  const patch = (name, fn) => {
    real[name] = fs[name];
    fs[name] = fn;
  };
  for (const name of ["lstatSync", "statSync"]) {
    patch(name, (p, o) => {
      const st = real[name](p, o);
      if (!(o && o.bigint) && st.isFile() && modes.has(key(p))) st.mode = (st.mode & ~0o7777) | modes.get(key(p));
      return st;
    });
  }
  patch("openSync", (p, flags, mode) => {
    const fd = real.openSync(p, flags);
    open.set(fd, key(p));
    if (flags === "wx") {
      const bits = (mode === undefined ? 0o666 : mode) & ~0o022;
      born.set(key(p), bits);
      modes.set(key(p), bits);
    }
    return fd;
  });
  patch("fchmodSync", (fd, mode) => void modes.set(open.get(fd), mode & 0o7777));
  patch("fsyncSync", () => {});
  patch("copyFileSync", (from, to, flags) => {
    real.copyFileSync(from, to, flags);
    if (modes.has(key(from))) modes.set(key(to), modes.get(key(from)));
  });
  patch("renameSync", (from, to) => {
    const [a, b] = [key(from), key(to)];
    real.renameSync(from, to);
    for (const [p, bits] of [...modes]) {
      if (p !== a && !p.startsWith(a + path.sep)) continue;
      modes.delete(p);
      modes.set(b + p.slice(a.length), bits);
    }
  });
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  return {
    set: (p, bits) => modes.set(key(p), bits),
    get: (p) => modes.get(key(p)),
    born,
    restore() {
      Object.assign(fs, real);
      Object.defineProperty(process, "platform", platform);
    },
  };
}

test("modes: an owner-only memory file is never created or left readable by others", withStore((s) => {
  const names = ["MEMORY.md", "drop.md", "fix.md", "keep.md"];
  const posix = posixModes();
  try {
    for (const name of names) posix.set(path.join(s.store, name), 0o600);
    const seams = { processStartTime: () => "1", modeOf: () => 0o40700 };
    const res = apply(s, t.standardChanges(), seams);
    assert.ok(res.ok, said(res));
    const created = [...posix.born].filter(([p]) => p.endsWith(".md"));
    assert.deepStrictEqual(
      created.map(([p, bits]) => [path.basename(p), bits.toString(8)]).sort(),
      [["MEMORY.md", "600"], ["fix.md", "600"]],
      "rewritten files are born with the source's mode",
    );
    const modeNow = (name) => [name, posix.get(path.join(s.store, name))];
    const kept = ["MEMORY.md", "fix.md", "keep.md"];
    assert.deepStrictEqual(kept.map(modeNow), kept.map((name) => [name, 0o600]));
    const undone = t.api("undo")(s.store, res.runId, opts(s, seams));
    assert.ok(undone.ok, said(undone));
    assert.deepStrictEqual(names.map(modeNow), names.map((name) => [name, 0o600]));
  } finally {
    posix.restore();
  }
}));

done();
