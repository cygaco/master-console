#!/usr/bin/env node
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "mc-backup-"));
process.chdir(ROOT);
const backup = require(path.join(__dirname, "backup.js"));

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

const spec = path.join(ROOT, ".claude", "agents", "engineering", "builder.md");
fs.mkdirSync(path.dirname(spec), { recursive: true });
fs.writeFileSync(spec, "---\nmodel: original\n---\n", "utf8");

ok("the ring lives under .claude/runtime/dispatch-backups", () => {
  assert.strictEqual(path.resolve(backup.BACKUP_DIR), path.resolve(ROOT, ".claude", "runtime", "dispatch-backups"));
});

ok("the ring is not inside .claude/agents", () => {
  const rel = path.relative(path.join(ROOT, ".claude", "agents"), backup.BACKUP_DIR);
  assert.ok(rel.startsWith(".."), `backup dir is outside .claude/agents: ${backup.BACKUP_DIR}`);
});

let entry;
ok("createBackup copies the file into the ring and indexes it", () => {
  entry = backup.createBackup([spec], { summary: "fixture" });
  const held = path.join(backup.BACKUP_DIR, entry.id, ".claude", "agents", "engineering", "builder.md");
  assert.ok(fs.existsSync(held), `held copy exists: ${held}`);
  assert.ok(!fs.existsSync(path.join(ROOT, ".claude", "agents", ".system")), "nothing written under .claude/agents/.system");
  assert.strictEqual(backup.listBackups()[0].id, entry.id);
});

ok("restoreBackup reads the new location and undoes the change", () => {
  fs.writeFileSync(spec, "---\nmodel: changed\n---\n", "utf8");
  const r = backup.restoreBackup(entry.id);
  assert.deepStrictEqual(r.restored, [".claude/agents/engineering/builder.md"]);
  assert.strictEqual(fs.readFileSync(spec, "utf8"), "---\nmodel: original\n---\n");
});

const OLD_PARENT = path.join(ROOT, ".claude", "agents", ".system");
const OLD = path.join(OLD_PARENT, "dispatch-backups");
const REL = ".claude/agents/engineering/builder.md";
const OLD_SPEC = "---\r\nname: builder\r\nmodel: from-old-ring\r\n---\r\nbytes é\n";

function plant(id, text, indexed = true) {
  const f = path.join(OLD, id, ...REL.split("/"));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text, "utf8");
  if (indexed) {
    const row = { id, ts: "2000-01-01T00:00:00.000Z", summary: `old ${id}`, changedFiles: [REL], diffSummary: null };
    fs.appendFileSync(path.join(OLD, "index.jsonl"), JSON.stringify(row) + "\n", "utf8");
  }
}
const wipeOld = () => fs.rmSync(OLD_PARENT, { recursive: true, force: true });
const held = (id) => path.join(backup.BACKUP_DIR, id, ...REL.split("/"));
const oldCopy = (id) => path.join(OLD, id, ...REL.split("/"));
const read = (f) => fs.readFileSync(f, "utf8");
const indexLines = () => read(path.join(backup.BACKUP_DIR, "index.jsonl")).split("\n").filter(Boolean);

function run(fn = () => backup.moveOldBackups()) {
  const lines = [];
  const real = console.error;
  console.error = (...a) => lines.push(a.join(" "));
  try {
    return { r: fn(), lines };
  } finally {
    console.error = real;
  }
}

ok("with no old folder the move does nothing and prints nothing", () => {
  const { r, lines } = run();
  assert.deepStrictEqual(r, { moved: [], failed: [] });
  assert.deepStrictEqual(lines, []);
});

ok("old backups move byte-identical, with one index line each; the old index is kept", () => {
  wipeOld();
  plant("old-a", OLD_SPEC);
  plant("old-b", "second\n", false);
  const before = indexLines().length;
  const { r, lines } = run();
  assert.deepStrictEqual(r.moved.map((m) => m.to).sort(), ["old-a", "old-b"]);
  assert.deepStrictEqual(r.failed, []);
  assert.ok(fs.readFileSync(held("old-a")).equals(Buffer.from(OLD_SPEC, "utf8")));
  assert.strictEqual(read(held("old-b")), "second\n");
  assert.strictEqual(indexLines().length, before + 2);
  assert.deepStrictEqual(lines, ["moved 2 old backups out of .claude/agents into .claude/runtime/dispatch-backups"]);
  assert.ok(!fs.existsSync(path.join(OLD, "old-a")));
  assert.ok(fs.existsSync(path.join(OLD, "index.jsonl")), "a folder that is not empty stays");
});

ok("a second run moves nothing", () => {
  const before = indexLines();
  const { r, lines } = run();
  assert.deepStrictEqual(r, { moved: [], failed: [] });
  assert.deepStrictEqual(indexLines(), before);
  assert.deepStrictEqual(lines, []);
});

ok("a moved backup is listed with its old summary and can be restored", () => {
  const e = backup.listBackups().find((b) => b.id === "old-a");
  assert.strictEqual(e.summary, "old old-a");
  assert.deepStrictEqual(e.changedFiles, [REL]);
  assert.deepStrictEqual(backup.listBackups().find((b) => b.id === "old-b").changedFiles, [REL]);
  assert.deepStrictEqual(backup.restoreBackup("old-a").restored, [REL]);
  assert.strictEqual(read(spec), OLD_SPEC);
});

ok("a moved backup is listed after the ring's own, never as the newest", () => {
  const ids = backup.listBackups().map((b) => b.id);
  assert.ok(ids.indexOf(entry.id) < ids.indexOf("old-a"), ids.join(","));
});

ok("a taken name gets -moved, then -moved-2, and no copy is overwritten", () => {
  plant("old-a", "again\n");
  run();
  plant("old-a", "third\n");
  run();
  assert.strictEqual(read(held("old-a")), OLD_SPEC);
  assert.strictEqual(read(held("old-a-moved")), "again\n");
  assert.strictEqual(read(held("old-a-moved-2")), "third\n");
  assert.deepStrictEqual(backup.restoreBackup("old-a-moved-2").restored, [REL]);
  assert.strictEqual(read(spec), "third\n");
});

ok("empty old folders are removed", () => {
  wipeOld();
  plant("old-c", "c\n", false);
  run();
  assert.ok(!fs.existsSync(OLD_PARENT), "both empty old folders are gone");
});

ok("a .system folder holding something else is kept", () => {
  wipeOld();
  plant("old-d", "d\n", false);
  fs.writeFileSync(path.join(OLD_PARENT, "other.txt"), "keep", "utf8");
  run();
  assert.ok(!fs.existsSync(OLD));
  assert.strictEqual(read(path.join(OLD_PARENT, "other.txt")), "keep");
});

function withRenameError(code, name, fn) {
  const real = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (String(from).endsWith(name)) throw Object.assign(new Error(`${code}: planted`), { code });
    return real(from, to);
  };
  try {
    return fn();
  } finally {
    fs.renameSync = real;
  }
}

ok("a directory that cannot be moved stays in place and is reported", () => {
  wipeOld();
  plant("old-stuck", "stuck\n");
  plant("old-free", "free\n");
  const { r, lines } = withRenameError("EPERM", "old-stuck", () => run());
  assert.deepStrictEqual(r.moved.map((m) => m.to), ["old-free"]);
  assert.deepStrictEqual(r.failed.map((f) => f.id), ["old-stuck"]);
  assert.strictEqual(read(oldCopy("old-stuck")), "stuck\n");
  assert.ok(!fs.existsSync(path.join(backup.BACKUP_DIR, "old-stuck")), "no half copy in the ring");
  assert.ok(lines.some((l) => l.includes("old-stuck") && l.includes("could not move")), lines.join("|"));
});

function patched(name, make, fn) {
  const real = fs[name];
  fs[name] = make(real);
  try {
    return fn();
  } finally {
    fs[name] = real;
  }
}

function removals(fn) {
  const calls = [];
  const record = (names) => {
    if (!names.length) return fn();
    const [name, ...rest] = names;
    return patched(name, (real) => (...a) => {
      calls.push(`${name} ${a[0]}`);
      return real(...a);
    }, () => record(rest));
  };
  record(["rmSync", "unlinkSync", "cpSync", "copyFileSync"]);
  return calls;
}

function squat(dst, text) {
  fs.mkdirSync(dst, { recursive: true });
  fs.writeFileSync(path.join(dst, "theirs.txt"), text, "utf8");
}
const inRing = (id) => path.join(backup.BACKUP_DIR, id);
const theirs = (id) => read(path.join(inRing(id), "theirs.txt"));

const runBeforeRename = (name, before) =>
  patched("renameSync", (real) => (from, to) => {
    if (String(from).endsWith(name)) before(String(to));
    return real(from, to);
  }, () => run());

ok("a rename across devices leaves the backup in place, copies and deletes nothing", () => {
  wipeOld();
  plant("old-far", OLD_SPEC);
  const before = indexLines();
  let out;
  const calls = removals(() => {
    out = withRenameError("EXDEV", "old-far", () => run());
  });
  assert.deepStrictEqual(calls, []);
  assert.deepStrictEqual(out.r.moved, []);
  assert.deepStrictEqual(out.r.failed.map((f) => f.id), ["old-far"]);
  assert.ok(fs.readFileSync(oldCopy("old-far")).equals(Buffer.from(OLD_SPEC, "utf8")));
  assert.ok(!fs.existsSync(inRing("old-far")), "nothing appears in the ring");
  assert.deepStrictEqual(indexLines(), before);
  assert.deepStrictEqual(out.lines, ["could not move old-far: EXDEV: planted; it stays where it is"]);
});

ok("a failed move never deletes a copy another run completed at the same name", () => {
  wipeOld();
  plant("old-raced", "only copy\n", false);
  const out = patched("renameSync", (real) => (from, to) => {
    if (!String(from).endsWith("old-raced")) return real(from, to);
    real(from, to);
    throw Object.assign(new Error("EXDEV: planted"), { code: "EXDEV" });
  }, () => run());
  assert.strictEqual(read(held("old-raced")), "only copy\n");
  assert.deepStrictEqual(out.r, { moved: [], failed: [] });
});

ok("a name taken between choosing it and the rename is left alone; the next name is used", () => {
  wipeOld();
  plant("old-race", "mine\n");
  let planted = false;
  const { r } = runBeforeRename("old-race", (to) => {
    if (!planted) squat(to, "other run\n");
    planted = true;
  });
  assert.deepStrictEqual(r.failed, []);
  assert.deepStrictEqual(r.moved, [{ id: "old-race", to: "old-race-moved" }]);
  assert.deepStrictEqual(fs.readdirSync(inRing("old-race")), ["theirs.txt"]);
  assert.strictEqual(theirs("old-race"), "other run\n");
  assert.strictEqual(read(held("old-race-moved")), "mine\n");
});

ok("when every chosen name is taken the tries stop and the backup stays", () => {
  wipeOld();
  plant("old-busy", "mine\n");
  const taken = [];
  const { r, lines } = runBeforeRename("old-busy", (to) => {
    if (taken.length >= 50) throw new Error("the tries are not bounded");
    squat(to, "other run\n");
    taken.push(path.basename(to));
  });
  assert.strictEqual(taken.length, 5);
  assert.strictEqual(new Set(taken).size, 5, taken.join(","));
  for (const id of taken) assert.strictEqual(theirs(id), "other run\n");
  assert.deepStrictEqual(r.failed.map((f) => f.id), ["old-busy"]);
  assert.strictEqual(read(oldCopy("old-busy")), "mine\n");
  assert.ok(lines.some((l) => l.startsWith("could not move old-busy: ") && l.endsWith("; it stays where it is")), lines.join("|"));
});

for (const rel of [".claude/agents/.system/dispatch-backups", ".claude/agents/.system", ".claude/agents"]) {
  ok(`a link or junction at ${rel} moves nothing and is reported`, () => {
    wipeOld();
    const at = path.join(ROOT, ...rel.split("/"));
    const aside = path.join(ROOT, "aside");
    const outside = path.join(ROOT, "outside");
    const kept = path.join(outside, path.relative(at, path.join(OLD, "linked-one")), "file.txt");
    fs.mkdirSync(path.dirname(kept), { recursive: true });
    fs.writeFileSync(kept, "external\n", "utf8");
    const had = fs.existsSync(at);
    if (had) fs.renameSync(at, aside);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(outside, at, "junction");
    try {
      const before = indexLines();
      const { r, lines } = run();
      assert.deepStrictEqual(r.moved, []);
      assert.deepStrictEqual(r.failed.map((f) => f.id), ["."]);
      assert.deepStrictEqual(lines, [`could not move old backups: ${rel} is a link or junction; they stay where they are`]);
      assert.strictEqual(read(kept), "external\n");
      assert.ok(fs.lstatSync(at).isSymbolicLink(), "the link itself is still there");
      assert.ok(!fs.existsSync(inRing("linked-one")));
      assert.deepStrictEqual(indexLines(), before);
    } finally {
      if (fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(at);
      if (had) fs.renameSync(aside, at);
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
}

ok("listBackups and createBackup each move old backups first", () => {
  wipeOld();
  plant("old-list", "l\n");
  const { r: ids } = run(() => backup.listBackups().map((b) => b.id));
  assert.ok(ids.includes("old-list"), ids.join(","));
  plant("old-create", "c\n");
  run(() => backup.createBackup([spec], { summary: "after move" }));
  assert.ok(fs.existsSync(held("old-create")));
});

ok("a full ring never deletes a moved backup, and moving deletes none of the ring's own", () => {
  wipeOld();
  const tick = () => {
    const until = Date.now() + 2;
    while (Date.now() < until);
  };
  const fill = (n) => {
    for (let i = 0; i < n; i++) {
      tick();
      backup.createBackup([], { summary: `filler ${i}` });
    }
  };
  fill(55);
  const own = () => backup.listBackups().filter((b) => !b.movedFrom).map((b) => b.id);
  const before = own();
  assert.strictEqual(before.length, 50);
  plant("old-kept", "kept\n");
  run();
  assert.deepStrictEqual(own(), before);
  fill(55);
  assert.strictEqual(own().length, 50);
  assert.strictEqual(read(held("old-kept")), "kept\n");
  assert.ok(backup.listBackups().some((b) => b.id === "old-kept"), "still listed");
});

process.chdir(os.tmpdir());
fs.rmSync(ROOT, { recursive: true, force: true });
console.log(`\nbackup: ${pass}/${pass + fail} pass`);
process.exit(fail ? 1 : 0);
