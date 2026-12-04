'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const mcEnv = require('../../hooks/lib/mc-env');
const path = require('path');
const crypto = require('crypto');

const REAL_HOME = os.homedir();
function realFingerprint() {
  const sha = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch (e) { return null; } };
  const names = (d) => { try { return fs.readdirSync(d).sort().join('|'); } catch (e) { return null; } };
  const out = {};
  for (const dir of ['.mc', '.warpos']) {
    out[dir + '/portfolio.json'] = sha(path.join(REAL_HOME, dir, 'portfolio.json'));
    out[dir + '/move-records'] = names(path.join(REAL_HOME, dir, 'move-records'));
  }
  out['.claude/projects'] = names(path.join(REAL_HOME, '.claude', 'projects'));
  return JSON.stringify(out);
}
const FP_BEFORE = realFingerprint();
const TMP_ROOTS = [];
function tmp(label) { const d = fs.mkdtempSync(path.join(os.tmpdir(), `mvt-${label}-`)); TMP_ROOTS.push(d); return d; }
const SAVED_ENV = {};
for (const k of ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'MC_PORTFOLIO_REGISTRY', 'CODEX_HOME']) SAVED_ENV[k] = process.env[k];
process.env.HOME = tmp('home'); process.env.USERPROFILE = process.env.HOME;
process.env.CLAUDE_CONFIG_DIR = tmp('claude'); process.env.CODEX_HOME = tmp('codex');
mcEnv.setEnv('PORTFOLIO_REGISTRY', path.join(tmp('reg'), 'portfolio.json'));
test.after(() => {
  for (const d of TMP_ROOTS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { } }
});
test('the real registry, records folders and Claude project list are unchanged', () => {
  assert.strictEqual(realFingerprint(), FP_BEFORE);
});
const J = require('./journal');

test('journal: open creates the file exclusively in the given folder, state planned', () => {
  const rec = path.join(tmp('rec'), 'records');
  const j = J.openJournal(rec, { from: 'C:\\a', to: 'C:\\b', tool: 't' });
  assert.strictEqual(j.state, 'planned');
  assert.ok(fs.existsSync(j.file) && path.dirname(j.file) === rec);
  assert.strictEqual(JSON.parse(fs.readFileSync(j.file, 'utf8')).from, 'C:\\a');
  assert.strictEqual(JSON.parse(fs.readFileSync(j.file, 'utf8')).file, undefined);
  assert.throws(() => fs.openSync(j.file, 'wx'), (e) => e.code === 'EEXIST');
});

test('journal: save is atomic (no temp file is left, content replaced whole)', () => {
  const rec = tmp('rec');
  const j = J.openJournal(rec, { from: 'x', to: 'y' });
  j.state = 'renamed'; j.extra = 'z'.repeat(5000); J.saveJ(j);
  assert.strictEqual(JSON.parse(fs.readFileSync(j.file, 'utf8')).state, 'renamed');
  assert.deepStrictEqual(fs.readdirSync(rec).filter((f) => f.includes('.tmp-')), []);
});

test('journal: a failed rename leaves the old content and no temp file', () => {
  const rec = tmp('rec');
  const j = J.openJournal(rec, { from: 'x', to: 'y' });
  const orig = fs.renameSync; const oldRetry = J.retry.delayMs; J.retry.delayMs = 1;
  fs.renameSync = () => { const e = new Error('nope'); e.code = 'EIO'; throw e; };
  try { j.state = 'done'; assert.throws(() => J.saveJ(j), /nope/); } finally { fs.renameSync = orig; J.retry.delayMs = oldRetry; }
  assert.strictEqual(JSON.parse(fs.readFileSync(j.file, 'utf8')).state, 'planned');
  assert.deepStrictEqual(fs.readdirSync(rec).filter((f) => f.includes('.tmp-')), []);
});

test('journal: save retries on EPERM and then succeeds; gives up after the limit', () => {
  const rec = tmp('rec');
  const j = J.openJournal(rec, { from: 'x', to: 'y' });
  const orig = fs.renameSync; const oldRetry = J.retry.delayMs; J.retry.delayMs = 1;
  let n = 0;
  fs.renameSync = (a, b) => { if (n++ < 2) { const e = new Error('busy'); e.code = 'EPERM'; throw e; } return orig(a, b); };
  try { j.state = 'renamed'; J.saveJ(j); } finally { fs.renameSync = orig; }
  assert.strictEqual(n, 3);
  assert.strictEqual(JSON.parse(fs.readFileSync(j.file, 'utf8')).state, 'renamed');
  fs.renameSync = () => { const e = new Error('busy'); e.code = 'EBUSY'; throw e; };
  try { assert.throws(() => J.saveJ(j), /busy/); } finally { fs.renameSync = orig; J.retry.delayMs = oldRetry; }
});

test('journal: the lock refuses a live holder, replaces a dead holder, releases only its own', () => {
  const rec = tmp('rec');
  J.acquireLock(rec);
  assert.throws(() => J.acquireLock(rec), (e) => e.name === 'MoveRefusal' && /in progress/.test(e.message));
  assert.strictEqual(J.releaseLock(rec), true);
  assert.ok(!fs.existsSync(path.join(rec, 'move.lock')));
  fs.writeFileSync(path.join(rec, 'move.lock'), JSON.stringify({ pid: 2147483000, startedAt: 'x' }));
  J.acquireLock(rec);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(rec, 'move.lock'), 'utf8')).pid, process.pid);
  fs.writeFileSync(path.join(rec, 'move.lock'), JSON.stringify({ pid: process.ppid || 1 }));
  assert.strictEqual(J.releaseLock(rec), false);
  assert.ok(fs.existsSync(path.join(rec, 'move.lock')));
});

test('journal: a fresh unreadable lock is not replaced', () => {
  const rec = tmp('rec');
  fs.writeFileSync(path.join(rec, 'move.lock'), '{not json');
  assert.throws(() => J.acquireLock(rec), (e) => e.name === 'MoveRefusal');
});

test('journal: unfinished lists only journals that did not finish; unreadable counts', () => {
  const rec = tmp('rec');
  assert.deepStrictEqual(J.unfinished(rec), []);
  const a = J.openJournal(rec, { from: 'a', to: 'b' });
  const b = J.openJournal(rec, { from: 'c', to: 'd' }); b.state = 'done'; J.saveJ(b);
  assert.deepStrictEqual(J.unfinished(rec).map((u) => u.from), ['a']);
  a.state = 'undone'; J.saveJ(a);
  assert.deepStrictEqual(J.unfinished(rec), []);
  fs.writeFileSync(path.join(rec, 'journal-99991231-235959-999-ffff.json'), '{broken');
  assert.strictEqual(J.unfinished(rec)[0].state, 'unreadable');
});

test('journal: findJournal matches the pair and returns the newest', () => {
  const rec = tmp('rec');
  const j1 = J.openJournal(rec, { from: path.join(os.tmpdir(), 'p', 'a'), to: path.join(os.tmpdir(), 'p', 'b') });
  const j2 = J.openJournal(rec, { from: path.join(os.tmpdir(), 'p', 'a'), to: path.join(os.tmpdir(), 'p', 'b') });
  J.openJournal(rec, { from: path.join(os.tmpdir(), 'p', 'x'), to: path.join(os.tmpdir(), 'p', 'y') });
  const found = J.findJournal(rec, { from: path.join(os.tmpdir(), 'p', 'a'), to: path.join(os.tmpdir(), 'p', 'b') });
  assert.ok([j1.file, j2.file].includes(found.file));
  assert.strictEqual(found.file, [j1.file, j2.file].sort()[1]);
  assert.strictEqual(J.findJournal(rec, { from: 'q', to: 'r' }), null);
  assert.strictEqual(J.findJournal(path.join(rec, 'nothing'), { from: 'q', to: 'r' }), null);
});

test('journal: findJournal is case-insensitive on win32 only', () => {
  const rec = tmp('rec');
  const from = path.join(os.tmpdir(), 'Case', 'A'); const to = path.join(os.tmpdir(), 'Case', 'B');
  J.openJournal(rec, { from, to });
  const r = J.findJournal(rec, { from: from.toUpperCase(), to: to.toLowerCase() });
  if (process.platform === 'win32') assert.ok(r); else assert.strictEqual(r, null);
});

test('journal: an unreadable journal stops the search (no older one is used)', () => {
  const rec = tmp('rec');
  J.openJournal(rec, { from: 'a', to: 'b' });
  fs.writeFileSync(path.join(rec, 'journal-99991231-235959-999-ffff.json'), 'garbage');
  assert.throws(() => J.findJournal(rec, { from: 'a', to: 'b' }), (e) => e.name === 'MoveRefusal');
});

const { dataName } = require('./paths');
function craftWorld() {
  const root = fs.realpathSync.native(tmp('craft'));
  const rec = path.join(root, 'records');
  const claude = path.join(root, 'claude');
  const from = path.join(root, 'work', 'proj'); const to = path.join(root, 'work', 'moved');
  const outside = path.join(root, 'outside');
  const registry = path.join(root, 'reg', 'portfolio.json');
  for (const d of [from, outside, path.join(claude, 'projects'), path.dirname(registry)]) fs.mkdirSync(d, { recursive: true });
  const stamp = J.newStamp();
  const snaps = path.join(rec, 'snaps', stamp);
  fs.mkdirSync(snaps, { recursive: true });
  fs.writeFileSync(path.join(snaps, '1.bin'), 'x');
  fs.writeFileSync(path.join(from, 'a.txt'), 'a');
  const file = path.join(rec, `journal-${stamp}.json`);
  const rec1 = () => ({
    version: 1, stamp, file, state: 'done', from, to,
    files: [{ k: 'k', rel: 'a.txt', snap: { file: path.join(from, 'a.txt'), sha: 'aa', store: path.join(snaps, '1.bin') }, afterSha: 'bb' }],
    registry: { slug: 'p', path: registry, store: path.join(snaps, '1.bin'), sha: 'aa', afterSha: 'bb' },
    data: [{ from: path.join(claude, 'projects', dataName(from)), to: path.join(claude, 'projects', dataName(to)), state: 'published' }],
    saveAsIs: { commit: 'abcdef1', branch: 'main', snaps: [{ file: path.join(from, '.git', 'HEAD'), sha: 'aa', store: path.join(snaps, '1.bin'), afterSha: 'bb' }] },
  });
  const places = { recordsDir: rec, claudeDir: claude, registryPath: registry, products: [] };
  return { root, rec, claude, from, to, outside, registry, stamp, snaps, file, rec1, places };
}
const refusedText = (w, j, places) => {
  try { J.validateJournal(j, places || w.places); } catch (e) { return e.name === 'MoveRefusal' ? e.message : `wrong error ${e.message}`; }
  return null;
};

test('journal: a record this tool wrote passes the check', () => {
  const w = craftWorld();
  assert.strictEqual(refusedText(w, w.rec1()), null);
});

const CRAFTED = {
  'a saved copy outside the snaps folder': (w, j) => { j.files[0].snap.store = path.join(w.outside, 'evil.bin'); },
  'a saved copy of another record': (w, j) => { j.files[0].snap.store = path.join(w.rec, 'snaps', '20200101-000000-000-abcd', '1.bin'); },
  'a saved copy reached with dot dot': (w, j) => { j.files[0].snap.store = `${w.snaps}${path.sep}..${path.sep}..${path.sep}..${path.sep}outside${path.sep}x.bin`; },
  'a file to put back outside every allowed place': (w, j) => { j.files[0].snap.file = path.join(w.outside, 'sentinel.txt'); j.files[0].rel = null; },
  'a relative place that escapes the project': (w, j) => { j.files[0].rel = '../../outside/sentinel.txt'; },
  'a relative place that is a full path': (w, j) => { j.files[0].rel = path.join(w.outside, 'sentinel.txt'); },
  'a relative place that differs from the path': (w, j) => { j.files[0].rel = 'b.txt'; },
  'a project list path that is not this computer\'s': (w, j) => { j.registry.path = path.join(w.outside, 'portfolio.json'); },
  'a project list saved copy outside the snaps folder': (w, j) => { j.registry.store = path.join(w.outside, 'evil.bin'); },
  'a history folder to remove that the pair does not name': (w, j) => { j.data[0].to = path.join(w.outside, 'victim'); },
  'a history folder source that the pair does not name': (w, j) => { j.data[0].from = path.join(w.outside, 'victim'); },
  'a history folder with dot dot': (w, j) => { j.data[0].to = `${path.join(w.claude, 'projects')}${path.sep}..${path.sep}..${path.sep}outside`; },
  'a git file outside the project': (w, j) => { j.saveAsIs.snaps[0].file = path.join(w.outside, 'HEAD'); },
  'a git file saved copy outside the snaps folder': (w, j) => { j.saveAsIs.snaps[0].store = path.join(w.outside, 'evil.bin'); },
  'a commit that is not a commit name': (w, j) => { j.saveAsIs.commit = 'x; rm -rf'; },
  'a stamp that differs from the record name': (w, j) => { j.stamp = '20200101-000000-000-abcd'; },
  'a moved folder with dot dot': (w, j) => { j.from = `${w.from}${path.sep}..${path.sep}outside`; },
  'a link file that no work-folder entry names': (w, j) => { fs.writeFileSync(path.join(w.outside, '.git'), 'gitdir: x'); j.files[0].snap.file = path.join(w.outside, '.git'); j.files[0].rel = null; },
  'a product record that is not registered': (w, j) => { j.files[0].snap.file = path.join(w.outside, '.claude', 'framework-installed.json'); j.files[0].rel = null; },
};
for (const [label, mutate] of Object.entries(CRAFTED)) {
  test(`journal: refused before any undo step: ${label}`, () => {
    const w = craftWorld();
    const j = w.rec1();
    mutate(w, j);
    const text = refusedText(w, j);
    assert.ok(text && /does not look like one this tool wrote/.test(text), String(text));
    assert.ok(text.includes(path.basename(w.file)), 'the line names the record');
    assert.ok(/nothing was changed/.test(text) && text.split('\n').length === 1);
  });
}

test('journal: a registered product record and a work-folder link the record names are accepted', () => {
  const w = craftWorld();
  const j = w.rec1();
  const prodDir = path.join(w.root, 'prod');
  const prodFile = path.join(prodDir, '.claude', 'framework-installed.json');
  fs.mkdirSync(path.dirname(prodFile), { recursive: true });
  fs.writeFileSync(prodFile, '{}');
  j.files[0].snap.file = prodFile; j.files[0].rel = null;
  assert.strictEqual(refusedText(w, j, { ...w.places, products: [prodFile] }), null);
  const wt = path.join(w.root, 'wt-out');
  fs.mkdirSync(wt, { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(w.from, '.git', 'worktrees', 'wt-out')}\n`);
  j.files[0].snap.file = path.join(wt, '.git');
  assert.ok(/does not look/.test(refusedText(w, j)), 'not named by the record: refused');
  j.worktreePre = { records: [{ id: 'wt-out', adminDir: path.join(w.from, '.git', 'worktrees', 'wt-out'), recPath: wt, missing: false }], list: [], foreign: [] };
  assert.strictEqual(refusedText(w, j), null);
});

test('journal: a file inside the project that leaves it through a link is refused', () => {
  const w = craftWorld();
  const j = w.rec1();
  try { fs.symlinkSync(w.outside, path.join(w.from, 'sub'), 'junction'); } catch (e) { return; }
  fs.writeFileSync(path.join(w.outside, 'sentinel.txt'), 's');
  j.files[0].snap.file = path.join(w.from, 'sub', 'sentinel.txt'); j.files[0].rel = 'sub/sentinel.txt';
  assert.ok(/does not look/.test(refusedText(w, j)));
});

test('journal: only names of the form journal-<stamp>.json are journals', () => {
  const rec = tmp('rec');
  const from = path.join(os.tmpdir(), 'n', 'a'); const to = path.join(os.tmpdir(), 'n', 'b');
  const j = J.openJournal(rec, { from, to });
  fs.writeFileSync(path.join(rec, 'journal-old.json'), JSON.stringify({ version: 1, from, to, state: 'done', stamp: 'old' }));
  fs.writeFileSync(path.join(rec, 'journal-zzzz.json'), 'garbage');
  fs.writeFileSync(path.join(rec, 'journal-20200101-000000-000-abcd.json.bak'), 'garbage');
  assert.strictEqual(J.findJournal(rec, { from, to }).file, j.file);
  assert.deepStrictEqual(J.unfinished(rec).map((u) => u.file), [j.file]);
});

test('journal: the newest journal of the pair wins, and newer journals of other moves are not used', () => {
  const rec = tmp('rec');
  const a = path.join(os.tmpdir(), 'n2', 'a'); const b = path.join(os.tmpdir(), 'n2', 'b'); const c = path.join(os.tmpdir(), 'n2', 'c');
  const ab = J.openJournal(rec, { from: a, to: b });
  const bc = J.openJournal(rec, { from: b, to: c });
  assert.strictEqual(J.findJournal(rec, { from: a, to: b }).file, ab.file);
  assert.strictEqual(J.findJournal(rec, { from: b, to: c }).file, bc.file);
  const ab2 = J.openJournal(rec, { from: a, to: b });
  assert.strictEqual(J.findJournal(rec, { from: a, to: b }).file, ab2.file);
});

test('journal: a journal that is a link is not read', () => {
  const rec = tmp('rec');
  const from = path.join(os.tmpdir(), 'n3', 'a'); const to = path.join(os.tmpdir(), 'n3', 'b');
  const real = J.openJournal(rec, { from, to });
  const other = path.join(tmp('else'), 'rec.json');
  fs.writeFileSync(other, fs.readFileSync(real.file));
  const linkName = path.join(rec, 'journal-99991231-235959-999-ffff.json');
  let made = true;
  try { fs.symlinkSync(other, linkName, 'file'); } catch (e) { made = false; }
  if (made) {
    assert.throws(() => J.findJournal(rec, { from, to }), (e) => e.name === 'MoveRefusal' && /cannot be read/.test(e.message));
  } else {
    const orig = fs.lstatSync;
    fs.lstatSync = (f, ...r) => { const st = orig(f, ...r); return String(f) === linkName ? Object.assign(Object.create(st), { isFile: () => false, isSymbolicLink: () => true }) : st; };
    fs.writeFileSync(linkName, fs.readFileSync(real.file));
    try { assert.throws(() => J.findJournal(rec, { from, to }), (e) => e.name === 'MoveRefusal'); } finally { fs.lstatSync = orig; }
  }
});

test('journal: link files of repos inside the project and of records found elsewhere are accepted when they look like links', () => {
  const w = craftWorld();
  const j = w.rec1();
  const nestAdmin = path.join(w.from, 'sub', 'nested', '.git', 'worktrees', 'nw-out');
  const nestOut = path.join(w.root, 'wt-nested-out');
  const foundAdmin = path.join(w.from, '.git', 'worktrees', 'wt-stale');
  const foundAt = path.join(w.root, 'wt-stale-found');
  for (const d of [nestAdmin, nestOut, foundAdmin, foundAt]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(nestOut, '.git'), 'gitdir: ' + nestAdmin + '\n');
  fs.writeFileSync(path.join(foundAt, '.git'), 'gitdir: ' + foundAdmin + '\n');
  j.worktreePre = {
    records: [{ id: 'wt-stale', adminDir: foundAdmin, recPath: foundAt, missing: false }], list: [], foreign: [],
    nested: [{ repo: path.join(w.from, 'sub', 'nested'), records: [{ id: 'nw-out', adminDir: nestAdmin, recPath: nestOut, missing: false }] }],
  };
  for (const f of [path.join(nestOut, '.git'), path.join(foundAt, '.git')]) {
    j.files[0].snap.file = f; j.files[0].rel = null;
    assert.strictEqual(refusedText(w, j), null, f);
  }
});

test('journal: a link-file allowance does not cover a file that is not a link file', () => {
  const w = craftWorld();
  const nestAdmin = path.join(w.from, 'sub', 'nested', '.git', 'worktrees', 'nw-out');
  const nestOut = path.join(w.root, 'wt-nested-out');
  fs.mkdirSync(nestAdmin, { recursive: true }); fs.mkdirSync(nestOut, { recursive: true });
  const pre = (admin) => ({ records: [], list: [], foreign: [], nested: [{ repo: path.join(w.from, 'sub', 'nested'), records: [{ id: 'nw-out', adminDir: admin, recPath: nestOut, missing: false }] }] });
  fs.writeFileSync(path.join(nestOut, '.git'), 'precious notes');
  let j = w.rec1(); j.worktreePre = pre(nestAdmin);
  j.files[0].snap.file = path.join(nestOut, '.git'); j.files[0].rel = null;
  assert.ok(/does not look/.test(refusedText(w, j)), 'a .git that does not hold gitdir');
  const badAdmin = path.join(w.outside, 'admin');
  fs.mkdirSync(badAdmin, { recursive: true }); fs.writeFileSync(path.join(badAdmin, 'gitdir'), 'x');
  j = w.rec1(); j.worktreePre = pre(badAdmin);
  j.files[0].snap.file = path.join(badAdmin, 'gitdir'); j.files[0].rel = null;
  assert.ok(/does not look/.test(refusedText(w, j)), 'a gitdir file outside .git/worktrees');
  j = w.rec1(); j.worktreePre = pre(nestAdmin);
  fs.writeFileSync(path.join(nestOut, 'secret.txt'), 's');
  j.files[0].snap.file = path.join(nestOut, 'secret.txt'); j.files[0].rel = null;
  assert.ok(/does not look/.test(refusedText(w, j)), 'a file beside the link file');
});

test('journal: the covered tracked files of a rolled-back save must lie inside the project', () => {
  const w = craftWorld();
  const j = w.rec1();
  j.saveAsIs = { commit: null, branch: 'main', state: 'rollback-incomplete', snaps: [], covered: [{ file: path.join(w.from, 'a.txt'), sha: 'aa' }] };
  assert.strictEqual(refusedText(w, j), null);
  j.saveAsIs.covered = [{ file: path.join(w.outside, 'sentinel.txt'), sha: 'aa' }];
  assert.ok(/does not look/.test(refusedText(w, j)));
});
