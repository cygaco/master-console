"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { compile } = require("./compile.js");

const REPO = path.resolve(__dirname, "..", "..", "..");
const FORMER = [
  "Edit(.claude/manifest.json)",
  "Write(.claude/manifest.json)",
  "Write(.claude/project/events/**.jsonl)",
  "Write(.claude/project/memory/**.jsonl)",
  "Write(.claude/project/decisions/**.jsonl)",
  "Write(.claude/runtime/**.jsonl)",
  "Bash(node -e *fs.writeFileSync*)",
  "Bash(node -e *fs.appendFileSync*)",
  "Bash(node -e *fs.mkdirSync*)",
  "Bash(git worktree add *)",
  "Bash(git worktree remove *)",
  "Bash(git worktree prune *)",
  "Bash(git worktree move *)",
  "Bash(git rm --cached *)",
  "Bash(git reset --hard *)",
  "Bash(git restore *)",
];
const MINE = ["Bash(make *)", "Bash(git restore --staged *)"];
const RULE = "Bash(git restore *)";
const HOW = "to keep it, add it to .claude/settings.local.json, which a compile keeps";

const rj = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const allowOf = (s) => (s.permissions && s.permissions.allow) || [];

function tmp(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mc-removal-naming-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}
const wj = (f, o) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(o, null, 2) + "\n");
};

function update(t, { before, prior = null, local = null, speedRecord = null }) {
  const root = tmp(t);
  const f = {
    defaultsPath: path.join(REPO, "_mc", "settings", "defaults.json"),
    localPath: path.join(root, ".claude", "settings.local.json"),
    outPath: path.join(root, ".claude", "settings.json"),
  };
  let doc = before;
  const extra = {};
  if (prior) {
    const p = path.join(root, "prior-defaults.json");
    wj(p, prior);
    const made = path.join(root, "made.json");
    const r = compile({ root, defaultsPath: p, localPath: f.localPath, outPath: made, noCarry: true });
    assert.ok(r.ok, r.error);
    doc = rj(made);
    doc.permissions.allow = [...new Set([...allowOf(doc), ...allowOf(before)])];
    extra.priorDefaults = p;
  }
  wj(f.outPath, doc);
  if (local) wj(f.localPath, local);
  if (speedRecord) wj(path.join(root, ".claude", "runtime", "authorization.json"), speedRecord);
  const r = compile({ root, ...f, ...extra });
  assert.ok(r.ok, r.error);
  return { r, out: allowOf(rj(f.outPath)), local: fs.existsSync(f.localPath) ? allowOf(rj(f.localPath)) : [] };
}
const compiled = (allow) => ({ permissions: { allow }, _compiledBy: "mc/settings-compiler/v1", _defaultsSha: "0".repeat(64) });
const record = (ms) => ({ schema: "mc/auth/v1", scopes: ["destructive-git"], expires_at: new Date(Date.now() + ms).toISOString() });

function removedAndMineKept(got, removed, mine = MINE) {
  assert.deepEqual(got.out.filter((r) => removed.includes(r)), [], "still in settings.json");
  assert.deepEqual(got.local.filter((r) => removed.includes(r)), [], "carried into settings.local.json");
  for (const m of mine) {
    assert.ok(!got.out.includes(m), `${m} is not written into settings.json`);
    assert.ok(got.local.includes(m), `${m} is kept in settings.local.json`);
  }
}

test("update, the earlier defaults at hand: the removed rules go, are named, the user's own stay", (t) => {
  const got = update(t, { prior: { permissions: { allow: FORMER } }, before: { permissions: { allow: MINE } } });
  removedAndMineKept(got, FORMER);
  for (const rule of FORMER) {
    assert.ok(got.r.report.lines.some((l) => l.includes(`"${rule}"`) && l.includes(HOW)), `${rule} is named`);
  }
});

test("update, the earlier defaults not at hand: the removed rules go, are named, the user's own stay", (t) => {
  const got = update(t, { before: compiled([...FORMER, ...MINE]) });
  removedAndMineKept(got, FORMER);
  for (const rule of FORMER) {
    assert.ok(got.r.report.lines.some((l) => l.startsWith("Removed an allow rule") && l.includes(`"${rule}"`)), `${rule} is named`);
  }
});

test("earlier defaults known and without the rule: it is the user's, and is carried like any other", (t) => {
  const got = update(t, { prior: { permissions: { allow: [] } }, before: { permissions: { allow: [...FORMER, ...MINE] } } });
  removedAndMineKept(got, [], [...FORMER, ...MINE]);
});

test("earlier defaults known and holding only some of the rules: those go, the others are the user's", (t) => {
  const held = FORMER.slice(0, 3);
  const own = FORMER.slice(3, 5);
  const got = update(t, { prior: { permissions: { allow: held } }, before: { permissions: { allow: own } } });
  removedAndMineKept(got, held, own);
});

test("the same strings the user wrote themselves are kept: in settings.local.json", (t) => {
  const own = [RULE, "Bash(git *)"];
  const got = update(t, { before: compiled(own), local: { permissions: { allow: own } } });
  for (const r of own) assert.ok(!got.out.includes(r) && got.local.includes(r), r);
});

test("the same strings the user wrote themselves are kept: in a settings.json the framework did not write", (t) => {
  const own = [RULE, "Bash(git *)", "Bash(node *)", "Edit", "Write", ...MINE];
  const got = update(t, { before: { permissions: { allow: own } } });
  removedAndMineKept(got, [], own);
});

function plain(t, { before, speedRecord = null, ...opts }) {
  const root = tmp(t);
  const out = path.join(root, ".claude", "settings.json");
  wj(out, before);
  const text = fs.readFileSync(out, "utf8");
  if (speedRecord) wj(path.join(root, ".claude", "runtime", "authorization.json"), speedRecord);
  const r = compile({ root, defaultsPath: path.join(REPO, "_mc", "settings", "defaults.json"), ...opts });
  assert.ok(r.ok, r.error);
  const backups = path.join(root, ".mc-backup");
  const copies = fs.existsSync(backups)
    ? fs.readdirSync(backups).map((d) => `.mc-backup/${d}/.claude/settings.json`).filter((p) => fs.existsSync(path.join(root, p)))
    : [];
  return { r, root, text, copies, out: allowOf(rj(out)), now: fs.readFileSync(out, "utf8") };
}

function namedCopy(got) {
  assert.equal(got.copies.length, 1, "one copy");
  assert.equal(fs.readFileSync(path.join(got.root, got.copies[0]), "utf8"), got.text, "the copy is the file from before");
  assert.ok(got.r.report.lines.some((l) => l.includes(got.copies[0])), "the report names the copy");
}

test("a removal names the exact rule and how to put it back, and leaves a named copy", (t) => {
  const got = plain(t, { before: compiled([RULE, ...MINE]) });
  assert.ok(!got.out.includes(RULE));
  assert.ok(got.r.report.lines.includes(`Removed an allow rule Master Console no longer grants: "${RULE}" — ${HOW}`), got.r.report.lines.join("\n"));
  namedCopy(got);
});

test("a removal while the speed profile's record is live says it was the time-limited grant, and leaves a named copy", (t) => {
  const got = plain(t, { before: compiled([RULE, ...MINE]), speedRecord: record(3600000) });
  assert.ok(!got.out.includes(RULE));
  assert.ok(got.r.report.lines.includes(`Removed an allow rule that matches one the speed profile's time-limited grant writes: "${RULE}" — ${HOW}`), got.r.report.lines.join("\n"));
  assert.ok(!got.r.report.lines.some((l) => l.includes("no longer grants")));
  namedCopy(got);
});

test("a compile without the carry that drops one of the rules names it and leaves a copy", (t) => {
  const got = plain(t, { before: compiled([RULE]), noCarry: true });
  assert.ok(!got.out.includes(RULE));
  assert.ok(got.r.report.lines.some((l) => l.includes(`"${RULE}"`) && l.includes(HOW)));
  namedCopy(got);
});

test("no removal writes no copy; a dry run writes none either", (t) => {
  assert.deepEqual(plain(t, { before: compiled(MINE) }).copies, []);
  const dry = plain(t, { before: compiled([RULE]), dryRun: true });
  assert.deepEqual(dry.copies, []);
  assert.equal(dry.now, dry.text);
  assert.ok(dry.r.report.lines.some((l) => l.startsWith("Would remove an allow rule") && l.includes(`"${RULE}"`)));
});

test("a copy that cannot be saved leaves the settings as they are", (t) => {
  const root = tmp(t);
  const out = path.join(root, ".claude", "settings.json");
  wj(out, compiled([RULE, ...MINE]));
  fs.writeFileSync(path.join(root, ".mc-backup"), "a file where the folder would go\n");
  const text = fs.readFileSync(out, "utf8");
  const r = compile({ root, defaultsPath: path.join(REPO, "_mc", "settings", "defaults.json") });
  assert.equal(r.ok, false);
  assert.equal(r.code, 3);
  assert.equal(fs.readFileSync(out, "utf8"), text);
  assert.ok(!fs.existsSync(path.join(root, ".claude", "settings.local.json")));
});

for (const [name, ms, live] of [["a live record removes", 3600000, true], ["an expired record does not", -1000, false]]) {
  test(`speed-profile record: ${name}`, (t) => {
    const got = update(t, { prior: { permissions: { allow: [] } }, before: { permissions: { allow: [...FORMER, ...MINE] } }, speedRecord: record(ms) });
    if (live) removedAndMineKept(got, FORMER);
    else removedAndMineKept(got, [], [...FORMER, ...MINE]);
  });
}

const STAYS = "stays in .claude/settings.local.json, which Claude Code also reads, and is no longer written into the shared .claude/settings.json";

test("a rule now kept only in settings.local.json is named when it leaves settings.json", (t) => {
  const before = compiled(["Bash(make *)"]);
  before.permissions.deny = ["Read(./secrets/**)"];
  before.permissions.ask = ["Bash(docker *)"];
  const lines = [`allow "Bash(make *)"`, `deny "Read(./secrets/**)"`, `ask "Bash(docker *)"`];
  for (const noCarry of [false, true]) {
    const root = tmp(t);
    const out = path.join(root, ".claude", "settings.json");
    wj(out, before);
    wj(path.join(root, ".claude", "settings.local.json"), { permissions: before.permissions });
    const defaultsPath = path.join(REPO, "_mc", "settings", "defaults.json");
    const text = fs.readFileSync(out, "utf8");

    const dry = compile({ root, defaultsPath, noCarry, dryRun: true });
    const would = STAYS.replace("stays", "would stay").replace("is no longer", "would no longer be");
    for (const l of lines) assert.ok(dry.report.lines.includes(`${l} ${would}`), dry.report.lines.join("\n"));
    assert.equal(fs.readFileSync(out, "utf8"), text);

    const r = compile({ root, defaultsPath, noCarry });
    for (const l of lines) assert.ok(r.report.lines.includes(`${l} ${STAYS}`), r.report.lines.join("\n"));
    assert.deepEqual(compile({ root, defaultsPath, noCarry }).report.localOnly, [], "named once");
  }
});

test("a change of local permissions alone leaves settings.json byte for byte and --check passes", (t) => {
  const root = tmp(t);
  const defaultsPath = path.join(REPO, "_mc", "settings", "defaults.json");
  const out = path.join(root, ".claude", "settings.json");
  assert.ok(compile({ root, defaultsPath }).ok);
  const text = fs.readFileSync(out, "utf8");
  wj(path.join(root, ".claude", "settings.local.json"), { permissions: { allow: MINE } });
  assert.equal(compile({ root, defaultsPath, check: true }).stale, false);
  assert.ok(compile({ root, defaultsPath }).ok);
  assert.equal(fs.readFileSync(out, "utf8"), text);
});
