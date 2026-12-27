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

const RECORD = path.join(ROOT, ".claude", "framework-installed.json");
const INSTALL = "backup-test-install";
function record(value) {
  if (value === null) return fs.rmSync(RECORD, { force: true });
  fs.mkdirSync(path.dirname(RECORD), { recursive: true });
  fs.writeFileSync(RECORD, JSON.stringify({ assets: [], ...value }) + "\n", "utf8");
}
record({ installId: INSTALL });
const older = (lines = []) => ({ olderEntry: true, onPreview: (l) => lines.push(...l) });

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
  assert.deepStrictEqual(backup.restoreBackup("old-a").restored, [], "a moved entry was restored without the option");
  assert.deepStrictEqual(backup.restoreBackup("old-a", older()).restored, [REL]);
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
  assert.deepStrictEqual(backup.restoreBackup("old-a-moved-2", older()).restored, [REL]);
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

function plantRow(id, rels, text = "from the ring\n") {
  for (const rel of rels) {
    const f = path.join(backup.BACKUP_DIR, id, rel);
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, text, "utf8");
    } catch {
    }
  }
  const row = { id, ts: new Date().toISOString(), summary: `planted ${id}`, changedFiles: rels, diffSummary: null, install: INSTALL };
  fs.appendFileSync(path.join(backup.BACKUP_DIR, "index.jsonl"), JSON.stringify(row) + "\n", "utf8");
}
const OUTSIDE = path.join(os.tmpdir(), `${path.basename(ROOT)}-outside`);
fs.mkdirSync(OUTSIDE);
const refusedRels = (r) => (r.refused || []).map((x) => x.rel);

ok("a row with .. is refused and listed; the outside file is not created or changed", () => {
  const kept = path.join(OUTSIDE, "kept.txt");
  fs.writeFileSync(kept, "mine\n", "utf8");
  const up = `../${path.basename(OUTSIDE)}`;
  const rels = [`${up}/kept.txt`, `${up}/new.txt`, `.claude/../${up}/new.txt`];
  plantRow("planted-up", rels);
  const r = backup.restoreBackup("planted-up");
  assert.strictEqual(fs.readFileSync(kept, "utf8"), "mine\n", "the outside file changed");
  assert.ok(!fs.existsSync(path.join(OUTSIDE, "new.txt")), "an outside file was created");
  assert.deepStrictEqual(r.restored, []);
  assert.deepStrictEqual(refusedRels(r), rels);
  assert.ok(r.refused.every((x) => x.why), JSON.stringify(r.refused));
});

ok("an absolute row is refused and listed; nothing is written", () => {
  const target = path.join(OUTSIDE, "absolute.txt");
  const rels = [target, "\\\\host\\share\\f.txt", "/rooted.txt", "C:drive-relative.txt"];
  plantRow("planted-abs", rels.slice(0, 1));
  fs.appendFileSync(
    path.join(backup.BACKUP_DIR, "index.jsonl"),
    JSON.stringify({ id: "planted-abs-forms", ts: new Date().toISOString(), summary: "forms", changedFiles: rels.slice(1), diffSummary: null, install: INSTALL }) + "\n",
    "utf8",
  );
  const r = backup.restoreBackup("planted-abs");
  assert.ok(!fs.existsSync(target), "the outside file was written");
  assert.deepStrictEqual(r.restored, []);
  assert.deepStrictEqual(refusedRels(r), rels.slice(0, 1));
  assert.deepStrictEqual(refusedRels(backup.restoreBackup("planted-abs-forms")), rels.slice(1));
});

if (process.platform === "win32") {
  ok("a row under a junction is refused and listed; the junction's target is unchanged", () => {
    const target = path.join(OUTSIDE, "behind");
    fs.mkdirSync(path.join(target, "deeper"), { recursive: true });
    fs.writeFileSync(path.join(target, "held.txt"), "mine\n", "utf8");
    const link = path.join(ROOT, "linked");
    fs.symlinkSync(target, link, "junction");
    try {
      const rels = ["linked/held.txt", "linked/new.txt", "linked/deeper/new.txt"];
      plantRow("planted-link", rels);
      const r = backup.restoreBackup("planted-link");
      assert.strictEqual(fs.readFileSync(path.join(target, "held.txt"), "utf8"), "mine\n", "written through the junction");
      assert.deepStrictEqual(fs.readdirSync(target).sort(), ["deeper", "held.txt"]);
      assert.deepStrictEqual(fs.readdirSync(path.join(target, "deeper")), []);
      assert.deepStrictEqual(r.restored, []);
      assert.deepStrictEqual(refusedRels(r), rels);
    } finally {
      fs.unlinkSync(link);
    }
  });
} else {
  console.log("  skip a row under a junction (needs Windows junctions)");
}

ok("a plain backup and restore of the project's own files still restores them, with nothing refused", () => {
  const own = path.join(ROOT, "own", "nested", "file.txt");
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, "before\n", "utf8");
  const made = backup.createBackup([own, path.join(ROOT, "not-there-yet.txt")], { summary: "own" });
  fs.rmSync(path.join(ROOT, "own"), { recursive: true, force: true });
  const r = backup.restoreBackup(made.id);
  assert.deepStrictEqual(r.restored, ["own/nested/file.txt"]);
  assert.deepStrictEqual(r.refused, [], "a row with no held copy is skipped silently");
  assert.strictEqual(fs.readFileSync(own, "utf8"), "before\n");
});

const IS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;
if (IS_ROOT) {
  console.log("  skip  a write that fails is listed with its code (a permission test cannot fail for root: root writes a read-only file)");
} else ok("a write that fails is listed with its code", () => {
  const own = path.join(ROOT, "read-only.txt");
  fs.writeFileSync(own, "before\n", "utf8");
  const made = backup.createBackup([own], { summary: "read only" });
  fs.writeFileSync(own, "after\n", "utf8");
  fs.chmodSync(own, 0o444);
  try {
    const r = backup.restoreBackup(made.id);
    assert.deepStrictEqual(r.restored, []);
    assert.deepStrictEqual(refusedRels(r), ["read-only.txt"]);
    assert.match(r.refused[0].why, /E[A-Z]+/);
  } finally {
    fs.chmodSync(own, 0o644);
  }
});

ok("entryRefusals names every refused row, of the changed files and of the created list", () => {
  const abs = path.join(OUTSIDE, "absolute.txt");
  const entry = {
    changedFiles: ["own/nested/file.txt", "../up.txt", abs],
    diffSummary: JSON.stringify({ created: ["new/file.txt", "../made.txt"] }),
  };
  const r = backup.entryRefusals(entry, ROOT);
  assert.deepStrictEqual(r.map((x) => x.rel), ["../up.txt", abs, "../made.txt"]);
  assert.ok(r.every((x) => x.why), JSON.stringify(r));
});

ok("entryRefusals refuses nothing for an honest entry, with or without a created list", () => {
  const entry = { changedFiles: ["own/nested/file.txt", "not-there-yet.txt"], diffSummary: "a note, not a list" };
  assert.deepStrictEqual(backup.entryRefusals(entry, ROOT), []);
  assert.deepStrictEqual(backup.entryRefusals({ ...entry, diffSummary: null }, ROOT), []);
});

ok("every undo form checks the entry before it first backs up, restores or deletes", () => {
  const SCRIPTS = path.join(__dirname, "..");
  const forms = [
    ["models/swap.js", "function restoreFrom(", "\nfunction fail("],
    ["models/swap.js", "function undo(", "\nmodule.exports"],
    ["dispatch.js", "function cmdRevert(", "function cmdHelp("],
    ["dispatch/gui.js", '"/api/revert"', '"/api/shutdown"'],
    ["dispatch/presets.js", "function undoPreset(", "function recordOverride("],
  ];
  for (const [file, from, to] of forms) {
    const src = fs.readFileSync(path.join(SCRIPTS, file), "utf8").replace(/\r\n/g, "\n");
    const start = src.indexOf(from);
    const end = src.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `${file}: ${from} not found`);
    const body = src.slice(start, end).replace(/\/\/.*$/gm, "");
    const check = body.indexOf("entryRefusals(");
    const first = body.slice(from.length).search(/createBackup|takeBackup\(|restoreBackup|restoreFrom\(root|rmSync\(/) + from.length;
    assert.ok(check >= 0, `${file} ${from}: the entry is not checked`);
    assert.ok(first >= from.length && check < first, `${file} ${from}: the entry is checked after the first write`);
  }

  const rollbacks = [
    ["models/swap.js", "const rollback = (why) => {", "\n  try {"],
    ["models/catalog-edit.js", "writeReplacing(data.file, p.text);", "const lines = [`done:"],
  ];
  for (const [file, from, to] of rollbacks) {
    const src = fs.readFileSync(path.join(SCRIPTS, file), "utf8").replace(/\r\n/g, "\n").replace(/\/\/.*$/gm, "");
    const start = src.indexOf(from);
    const end = src.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `${file}: ${from} not found`);
    const body = src.slice(start + from.length, end);
    assert.ok(/\brestoreFrom\(root, api, entry\.id\)/.test(body), `${file}: the rollback does not restore through restoreFrom`);
    assert.doesNotMatch(body, /restoreBackup|rmSync|unlinkSync|copyFileSync|writeFileSync/, `${file}: the rollback restores or deletes on its own`);
  }
});

function freshRing(ids) {
  fs.rmSync(backup.BACKUP_DIR, { recursive: true, force: true });
  fs.mkdirSync(backup.BACKUP_DIR, { recursive: true });
  for (const id of ids) {
    if (/^filler-/.test(id)) {
      fs.mkdirSync(inRing(id));
      fs.writeFileSync(path.join(inRing(id), "held.txt"), id, "utf8");
    }
  }
  const rows = ids.map((id) => JSON.stringify({ id, ts: "2000-01-01T00:00:00.000Z", summary: id, changedFiles: [], diffSummary: null }));
  fs.writeFileSync(path.join(backup.BACKUP_DIR, "index.jsonl"), rows.join("\n") + "\n", "utf8");
}
const fillers = (n) => Array.from({ length: n }, (_, i) => `filler-${String(i).padStart(2, "0")}`);
const victim = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "kept.txt"), "mine\n", "utf8");
  return path.join(dir, "kept.txt");
};

ok("a full honest ring still prunes its oldest folder, and prints nothing", () => {
  freshRing(fillers(50));
  const { lines } = run(() => backup.createBackup([], { summary: "one more" }));
  assert.ok(!fs.existsSync(inRing("filler-00")), "the oldest folder is still there");
  assert.ok(fs.existsSync(inRing("filler-01")));
  assert.strictEqual(indexLines().length, 50);
  assert.deepStrictEqual(lines, []);
});

ok("one backup over a planted ring of 51 rows leaves the folder its oldest row leads out to", () => {
  const kept = victim(path.join(backup.BACKUP_DIR, "..", "outside"));
  freshRing(["../outside", ...fillers(50)]);
  run(() => backup.createBackup([], { summary: "one more" }));
  assert.ok(fs.existsSync(kept), "the folder outside the ring was deleted");
});

ok("a row whose id leads out of the ring removes nothing and is named in one line", () => {
  const beside = victim(path.join(backup.BACKUP_DIR, "..", "outside"));
  const away = victim(path.join(OUTSIDE, "victim"));
  const out = path.relative(backup.BACKUP_DIR, path.join(OUTSIDE, "victim")).split(path.sep).join("/");
  const bad = ["../outside", out, path.join(OUTSIDE, "victim"), ".", ".."];
  freshRing([...bad, ...fillers(51 - bad.length)]);
  const lines = [];
  for (let i = 0; i < bad.length; i++) {
    lines.push(...run(() => backup.createBackup([], { summary: `push ${i}` })).lines);
  }
  assert.ok(fs.existsSync(beside), "the folder beside the ring was deleted");
  assert.ok(fs.existsSync(away), "the folder outside the project was deleted");
  assert.ok(fs.existsSync(inRing("filler-45")), "the ring lost its newer folders");
  assert.strictEqual(lines.length, bad.length, lines.join("|"));
  bad.forEach((id, i) => assert.ok(lines[i].startsWith(`not pruned: ${id} (`), lines[i]));
});

if (process.platform === "win32") {
  ok("a row naming a junction in the ring removes nothing and is named", () => {
    const behind = victim(path.join(OUTSIDE, "behind-ring"));
    freshRing(["linked-row", ...fillers(49)]);
    fs.symlinkSync(path.dirname(behind), inRing("linked-row"), "junction");
    const { lines } = run(() => backup.createBackup([], { summary: "one more" }));
    assert.ok(fs.lstatSync(inRing("linked-row")).isSymbolicLink(), "the junction was removed");
    assert.ok(fs.existsSync(behind), "the junction's target was emptied");
    assert.strictEqual(lines.length, 1, lines.join("|"));
    assert.ok(lines[0].startsWith("not pruned: linked-row ("), lines[0]);
    fs.unlinkSync(inRing("linked-row"));
  });
} else {
  console.log("  skip a row naming a junction in the ring (needs Windows junctions)");
}

const OWN = path.join(ROOT, "bound.txt");
function freshStore() {
  wipeOld();
  fs.rmSync(backup.BACKUP_DIR, { recursive: true, force: true });
  fs.mkdirSync(backup.BACKUP_DIR, { recursive: true });
  record({ installId: INSTALL });
}
function foreign(id, rels, extra) {
  for (const rel of rels) {
    const f = path.join(backup.BACKUP_DIR, id, ...rel.split("/"));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "planted\n", "utf8");
  }
  const row = { id, ts: new Date().toISOString(), summary: `planted ${id}`, changedFiles: rels, diffSummary: null, ...extra };
  fs.appendFileSync(path.join(backup.BACKUP_DIR, "index.jsonl"), JSON.stringify(row) + "\n", "utf8");
  return row;
}
const listed = (id) => backup.listBackups().find((b) => b.id === id);

ok("createBackup stamps the record's install id, or null when there is none", () => {
  freshStore();
  assert.strictEqual(backup.createBackup([], { summary: "a" }).install, INSTALL);
  for (const value of [null, {}, { installId: 7 }]) {
    record(value);
    assert.strictEqual(backup.createBackup([], { summary: "b" }).install, null, JSON.stringify(value));
  }
});

ok("only an entry stamped with the record's own id is from this install", () => {
  freshStore();
  for (const [id, extra] of [["none", {}], ["empty", { install: "" }], ["number", { install: 7 }], ["other", { install: "x" }]]) {
    assert.strictEqual(backup.fromThisInstall(foreign(id, ["bound.txt"], extra)), false, id);
  }
  const mine = foreign("mine", ["bound.txt"], { install: INSTALL });
  assert.strictEqual(backup.fromThisInstall(mine), true);
  for (const value of [null, {}, { installId: "" }, { installId: "x2" }]) {
    record(value);
    assert.strictEqual(backup.fromThisInstall(mine), false, JSON.stringify(value));
    assert.strictEqual(backup.fromThisInstall({ ...mine, install: undefined }), false, JSON.stringify(value));
  }
  record({ installId: 7 });
  assert.strictEqual(backup.fromThisInstall({ ...mine, install: 7 }), false, "a number as the record's id");
});

ok("an entry of no install is refused whole, with one line naming it and the option", () => {
  freshStore();
  fs.writeFileSync(OWN, "mine\n", "utf8");
  foreign("planted", ["bound.txt"]);
  for (const opts of [undefined, {}, { olderEntry: true }, { onPreview: () => {} }, { olderEntry: "yes", onPreview: () => {} }]) {
    const r = backup.restoreBackup("planted", opts);
    assert.strictEqual(read(OWN), "mine\n", JSON.stringify(opts));
    assert.deepStrictEqual(r.restored, []);
    assert.ok(r.stopped && !r.stopped.includes("\n") && r.stopped.includes("planted") && r.stopped.includes("--older-entry"), r.stopped);
  }
});

ok("with the option the paths are given first, ten at most and escaped, then it writes", () => {
  freshStore();
  fs.writeFileSync(OWN, "mine\n", "utf8");
  const rels = ["bound.txt", "with space.txt", ...Array.from({ length: 11 }, (_, i) => `many/${i}.txt`)];
  foreign("long", rels);
  const lines = [];
  let atPreview = null;
  const r = backup.restoreBackup("long", { olderEntry: true, onPreview: (l) => { atPreview = read(OWN); lines.push(...l); } });
  assert.strictEqual(atPreview, "mine\n", "written before the paths were given");
  assert.strictEqual(read(OWN), "planted\n");
  assert.strictEqual(r.restored.length, rels.length);
  assert.strictEqual(lines.length, 12, lines.join("|"));
  assert.strictEqual(lines[0], "bound.txt");
  assert.strictEqual(lines[1], '"with space.txt"');
  assert.strictEqual(lines[10], "and 3 more");
  assert.strictEqual(lines[11], "These files were not written by this install of Master Console.");
});

ok("a change of this run can still be rolled back where the record has no id", () => {
  freshStore();
  record(null);
  fs.writeFileSync(OWN, "before\n", "utf8");
  const made = backup.createBackup([OWN], { summary: "own run" });
  fs.writeFileSync(OWN, "after\n", "utf8");
  assert.deepStrictEqual(backup.restoreBackup(made.id).restored, [], "restored without being asked as a rollback");
  assert.deepStrictEqual(backup.restoreBackup(made.id, { ownChange: true }).restored, ["bound.txt"]);
  assert.strictEqual(read(OWN), "before\n");
  foreign("not-made-here", ["bound.txt"]);
  assert.deepStrictEqual(backup.restoreBackup("not-made-here", { ownChange: true }).restored, [], "a planted row passed as this run's own");
});

function door(args) {
  const env = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  return require("child_process").spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: "utf8", windowsHide: true, timeout: 60000 });
}
const DISPATCH = path.join(__dirname, "..", "dispatch.js");
function plantedForDoor() {
  freshStore();
  fs.writeFileSync(OWN, "mine\n", "utf8");
  foreign("planted", ["bound.txt"]);
}

ok("the dispatch command's revert: a planted entry restores nothing; the option without an id is refused", () => {
  plantedForDoor();
  const plain = door([DISPATCH, "revert", "planted"]);
  assert.strictEqual(read(OWN), "mine\n");
  assert.notStrictEqual(plain.status, 0, plain.stdout + plain.stderr);
  assert.match(plain.stdout + plain.stderr, /--older-entry/);
  assert.strictEqual(listed("planted") && backup.listBackups().length, 1, "a snapshot was taken for a refused revert");
  const noId = door([DISPATCH, "revert", "--older-entry"]);
  assert.strictEqual(noId.status, 2, noId.stdout + noId.stderr);
  assert.match(noId.stderr, /--older-entry needs a backup id/);
  assert.strictEqual(read(OWN), "mine\n");
  const asked = door([DISPATCH, "revert", "planted", "--older-entry"]);
  assert.strictEqual(asked.status, 0, asked.stdout + asked.stderr);
  assert.match(asked.stdout, /bound\.txt[\s\S]*were not written by this install of Master Console[\s\S]*reverted 1 file/);
  assert.strictEqual(read(OWN), "planted\n");
});

ok("the console's revert: a planted entry restores nothing, lists its paths and names the command line", () => {
  plantedForDoor();
  const script =
    `const { startGui } = require(${JSON.stringify(path.join(__dirname, "gui.js"))});` +
    `const real = console.log;` +
    `console.log = async (s) => {` +
    `  const m = /(http:\\/\\/127\\.0\\.0\\.1:\\d+\\/[0-9a-f]+)\\//.exec(String(s)); if (!m) return;` +
    `  const out = [];` +
    `  const post = (body) => new Promise((done) => {` +
    `    const req = require("http").request(m[1] + "/api/revert", { method: "POST", agent: false }, (res) => {` +
    `      let text = ""; res.on("data", (d) => (text += d)); res.on("end", () => done({ status: res.statusCode, body: JSON.parse(text) }));` +
    `    });` +
    `    req.end(JSON.stringify(body));` +
    `  });` +
    `  for (const body of [{ id: "planted" }, { id: "planted", olderEntry: true }, { olderEntry: true }, { id: "x; echo hi" }]) out.push(await post(body));` +
    `  real(JSON.stringify(out)); process.exit(0);` +
    `};` +
    `startGui({ openBrowser: false });`;
  foreign("x; echo hi", ["bound.txt"]);
  const r = door(["-e", script]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const [plain, withOption, noId, shellText] = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.strictEqual(read(OWN), "mine\n");
  for (const x of [plain, withOption]) {
    assert.strictEqual(x.status, 409, JSON.stringify(x));
    assert.match(x.body.error, /bound\.txt.*were not written by this install of Master Console.*command line/);
    assert.match(x.body.error, /: node scripts\/dispatch\.js revert planted --older-entry$/);
  }
  assert.strictEqual(noId.status, 400, JSON.stringify(noId));
  assert.strictEqual(shellText.status, 409, JSON.stringify(shellText));
  assert.match(shellText.body.error, /: node scripts\/dispatch\.js revert <id> --older-entry$/);
});

ok("the preset undo: a planted entry restores nothing and says so; the option is refused", () => {
  plantedForDoor();
  const P = require("./presets");
  const dir = path.join(ROOT, "preset-door");
  fs.mkdirSync(dir, { recursive: true });
  const opts = {
    projectRoot: ROOT,
    presetsDir: dir,
    logPath: path.join(dir, "log.jsonl"),
    registryPath: path.join(dir, "registry.json"),
    manifestPath: path.join(dir, "manifest.json"),
  };
  fs.writeFileSync(opts.registryPath, '{"roles":{}}\n', "utf8");
  fs.writeFileSync(opts.manifestPath, "{}\n", "utf8");
  fs.writeFileSync(opts.logPath, JSON.stringify({ type: "apply", preset: "p", roles_changed: [], backup: "planted", ts: "t" }) + "\n", "utf8");
  const r = P.undoPreset(opts);
  assert.strictEqual(read(OWN), "mine\n");
  assert.strictEqual(r.ok, false, JSON.stringify(r));
  assert.match(r.error, /no backup made since Master Console was last installed or updated here.*planted.*--older-entry/);
  assert.strictEqual(backup.listBackups().length, 1, "a snapshot was taken for a refused undo");
  const asked = P.undoPreset({ ...opts, olderEntry: true });
  assert.strictEqual(asked.ok, false);
  assert.match(asked.error, /--older-entry/);
  assert.strictEqual(read(OWN), "mine\n");
});

process.chdir(os.tmpdir());
fs.rmSync(ROOT, { recursive: true, force: true });
fs.rmSync(OUTSIDE, { recursive: true, force: true });
console.log(`\nbackup: ${pass}/${pass + fail} pass`);
process.exit(fail ? 1 : 0);
