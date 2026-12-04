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
const cp = require('child_process');
const J = require('./journal');
const { saveAsIs, undoSaveAsIs } = require('./save-as-is');

function git(repo, ...a) { return cp.execFileSync('git', a, { cwd: repo, stdio: 'pipe', encoding: 'utf8' }); }
function mkRepo({ pack = false } = {}) {
  const repo = tmp('repo');
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 't@e.x'); git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'tracked.txt'), 'one\r\ntwo\r\n');
  git(repo, 'add', 'tracked.txt'); git(repo, 'commit', '-q', '-m', 'first');
  fs.writeFileSync(path.join(repo, 'tracked.txt'), 'one\r\ntwo\r\nthree\r\n');
  fs.writeFileSync(path.join(repo, 'untracked.txt'), 'stay');
  if (pack) git(repo, 'pack-refs', '--all');
  return repo;
}
function gitBytes(repo) {
  const out = {}; const root = path.join(repo, '.git');
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name); const rel = path.relative(root, full).replace(/\\/g, '/');
      if (rel === 'objects') continue;
      if (e.isDirectory()) { if (rel === 'hooks') continue; walk(full); }
      else out[rel] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  };
  walk(root); return out;
}
const tree = (repo) => ({
  tracked: fs.readFileSync(path.join(repo, 'tracked.txt')).toString('hex'),
  untracked: fs.readFileSync(path.join(repo, 'untracked.txt'), 'utf8'),
  status: git(repo, 'status', '--porcelain'),
});

for (const pack of [false, true]) {
  test(`save-as-is: undo puts every git state file back byte for byte (${pack ? 'packed' : 'loose'} refs)`, () => {
    const repo = mkRepo({ pack });
    const rec = tmp('rec'); const j = J.openJournal(rec, { from: repo, to: repo + '-x' });
    const beforeGit = gitBytes(repo); const beforeTree = tree(repo);
    const headBefore = git(repo, 'rev-parse', 'HEAD').trim();
    const r = saveAsIs(repo, j, { message: 'save as is' });
    assert.strictEqual(r.branch, 'main');
    assert.notStrictEqual(git(repo, 'rev-parse', 'HEAD').trim(), headBefore);
    assert.strictEqual(r.commit, git(repo, 'rev-parse', 'HEAD').trim());
    assert.ok(git(repo, 'show', '--name-only', '--format=', 'HEAD').includes('tracked.txt'));
    assert.ok(!git(repo, 'show', '--name-only', '--format=', 'HEAD').includes('untracked.txt'));
    assert.notDeepStrictEqual(gitBytes(repo), beforeGit);
    const saved = JSON.parse(fs.readFileSync(j.file, 'utf8')).saveAsIs;
    assert.strictEqual(saved.commit, r.commit); assert.strictEqual(saved.branch, 'main'); assert.ok(saved.snaps.length > 5);
    const res = undoSaveAsIs(j);
    assert.ok(res.every((x) => x.result === 'restored'), JSON.stringify(res));
    assert.deepStrictEqual(gitBytes(repo), beforeGit);
    assert.strictEqual(git(repo, 'rev-parse', 'HEAD').trim(), headBefore);
    assert.strictEqual(fs.existsSync(path.join(repo, '.git', 'ORIG_HEAD')), 'ORIG_HEAD' in beforeGit);
    assert.deepStrictEqual(tree(repo), beforeTree);
  });
}

test('save-as-is: ORIG_HEAD that existed before is never overwritten, and a change to it stops the whole undo', () => {
  const repo = mkRepo();
  fs.writeFileSync(path.join(repo, '.git', 'ORIG_HEAD'), git(repo, 'rev-parse', 'HEAD'));
  const j = J.openJournal(tmp('rec'), { from: repo, to: repo + '-x' });
  const beforeGit = gitBytes(repo);
  saveAsIs(repo, j, { message: 'm' });
  fs.writeFileSync(path.join(repo, '.git', 'ORIG_HEAD'), 'ffffffffffffffffffffffffffffffffffffffff\n');
  const afterGit = gitBytes(repo);
  const res = undoSaveAsIs(j);
  assert.strictEqual(res.length, 1, 'one note, nothing restored');
  assert.ok(res[0].result.startsWith('left: ') && res[0].result.includes(j.saveAsIs.commit));
  assert.deepStrictEqual(gitBytes(repo), afterGit, 'not one git file was touched');
  assert.ok(beforeGit['ORIG_HEAD']);
});

test('save-as-is: after a branch switch nothing is restored, the note names the commit, and the commit is still reachable', () => {
  const repo = mkRepo();
  const j = J.openJournal(tmp('rec'), { from: repo, to: repo + '-x' });
  const r = saveAsIs(repo, j, { message: 'save as is' });
  git(repo, 'checkout', '-q', '-b', 'other');
  const afterGit = gitBytes(repo);
  const res = undoSaveAsIs(j);
  assert.deepStrictEqual(res.map((x) => x.result.startsWith('left: ')), [true]);
  assert.ok(res[0].result.includes(r.commit) && /git reset --soft/.test(res[0].result) && res[0].result.includes('main'), res[0].result);
  assert.deepStrictEqual(gitBytes(repo), afterGit, 'the branch ref, its log, HEAD and the index are all as they were');
  assert.strictEqual(git(repo, 'rev-parse', 'main').trim(), r.commit, 'the saved commit is still on its branch');
  assert.strictEqual(git(repo, 'branch', '--contains', r.commit).includes('main'), true);
  assert.notStrictEqual(j.saveAsIs.state, 'undone');
});

test('save-as-is: a failing pre-commit hook leaves everything as before and refuses plainly', () => {
  const repo = mkRepo();
  fs.writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho no >&2\nexit 1\n', { mode: 0o755 });
  const j = J.openJournal(tmp('rec'), { from: repo, to: repo + '-x' });
  const beforeGit = gitBytes(repo); const beforeTree = tree(repo);
  assert.throws(() => saveAsIs(repo, j, { message: 'm' }), (e) => e.name === 'MoveRefusal' && /refused/.test(e.message) && !/\\|\//.test(e.message));
  assert.deepStrictEqual(gitBytes(repo), beforeGit);
  assert.deepStrictEqual(tree(repo), beforeTree);
  assert.strictEqual(JSON.parse(fs.readFileSync(j.file, 'utf8')).saveAsIs, null);
});

test('save-as-is: nothing tracked changed means no commit and nothing recorded to undo', () => {
  const repo = mkRepo(); git(repo, 'checkout', '--', 'tracked.txt');
  const j = J.openJournal(tmp('rec'), { from: repo, to: repo + '-x' });
  const head = git(repo, 'rev-parse', 'HEAD');
  const r = saveAsIs(repo, j, { message: 'm' });
  assert.strictEqual(r.commit, null); assert.strictEqual(git(repo, 'rev-parse', 'HEAD'), head);
  assert.deepStrictEqual(undoSaveAsIs(j), []);
});

test('save-as-is: needs a message; never pushes (no remote is touched)', () => {
  const repo = mkRepo(); const j = J.openJournal(tmp('rec'), { from: repo, to: repo + '-x' });
  assert.throws(() => saveAsIs(repo, j, {}), (e) => e.name === 'MoveRefusal');
  assert.strictEqual(git(repo, 'remote').trim(), '');
});

const hookFile = (repo, name, body) => fs.writeFileSync(path.join(repo, '.git', 'hooks', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

test('save-as-is: the commit runs with git\'s automatic housekeeping off', () => {
  const repo = mkRepo();
  const seen = path.join(tmp('seen'), 'seen.txt');
  hookFile(repo, 'post-commit', `{ git config --get gc.auto; git config --get maintenance.auto; } > "${seen.replace(/\\/g, '/')}"`);
  const j = J.openJournal(tmp('rec'), { from: repo, to: repo + '-x' });
  saveAsIs(repo, j, { message: 'm' });
  assert.deepStrictEqual(fs.readFileSync(seen, 'utf8').split(/\r?\n/).filter(Boolean), ['0', 'false']);
  const after = cp.spawnSync('git', ['config', '--get', 'gc.auto'], { cwd: repo, encoding: 'utf8' });
  assert.notStrictEqual(after.status, 0, 'the setting is for that one command only');
});

test('save-as-is: housekeeping that would pack references does not run after the commit', () => {
  const repo = mkRepo();
  git(repo, 'branch', 'keep-loose');
  git(repo, 'config', 'gc.auto', '1'); git(repo, 'config', 'gc.autoDetach', 'false');
  fs.mkdirSync(path.join(repo, '.git', 'objects', '17'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'objects', '17', '0'.repeat(38)), 'x');
  const j = J.openJournal(tmp('rec'), { from: repo, to: repo + '-x' });
  saveAsIs(repo, j, { message: 'm' });
  assert.strictEqual(fs.existsSync(path.join(repo, '.git', 'packed-refs')), false, 'references were packed by housekeeping');
});

test('save-as-is: references packed after the save stop the undo, name packed-refs, and every branch still resolves', () => {
  const repo = mkRepo();
  git(repo, 'branch', 'other-a'); git(repo, 'branch', 'other-b');
  const j = J.openJournal(tmp('rec'), { from: repo, to: repo + '-x' });
  const r = saveAsIs(repo, j, { message: 'm' });
  git(repo, 'pack-refs', '--all');
  const before = gitBytes(repo);
  const res = undoSaveAsIs(j);
  assert.strictEqual(res.length, 1);
  assert.ok(res[0].result.startsWith('left: ') && res[0].result.includes('packed-refs') && res[0].result.includes(r.commit), res[0].result);
  assert.deepStrictEqual(gitBytes(repo), before, 'not one git file was touched');
  for (const b of ['main', 'other-a', 'other-b']) assert.ok(git(repo, 'rev-parse', '--verify', b).trim(), b);
});

test('save-as-is: a project whose references are not plain files is refused with one plain line, nothing changed', (t) => {
  const repo = tmp('repo-rt');
  try { git(repo, 'init', '-q', '--ref-format=reftable', '-b', 'main'); } catch (e) { t.skip('this git cannot make a reftable repository'); return; }
  git(repo, 'config', 'user.email', 't@e.x'); git(repo, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'a.txt'), '1'); git(repo, 'add', 'a.txt'); git(repo, 'commit', '-q', '-m', 'one');
  fs.writeFileSync(path.join(repo, 'a.txt'), '2');
  const head = git(repo, 'rev-parse', 'HEAD');
  const j = J.openJournal(tmp('rec'), { from: repo, to: repo + '-x' });
  assert.throws(() => saveAsIs(repo, j, { message: 'm' }), (e) => e.name === 'MoveRefusal' && /other than plain files/.test(e.message) && /Nothing has changed/.test(e.message) && !/\n/.test(e.message));
  assert.strictEqual(git(repo, 'rev-parse', 'HEAD'), head);
  assert.strictEqual(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), '2');
});

test('save-as-is: a hook that edits a tracked file and rejects: the file is named and nothing claims it is as it was', () => {
  const repo = mkRepo();
  hookFile(repo, 'pre-commit', 'echo hook-edit >> tracked.txt\nexit 1');
  const j = J.openJournal(tmp('rec'), { from: repo, to: repo + '-x' });
  let err = null;
  try { saveAsIs(repo, j, { message: 'm' }); } catch (e) { err = e; }
  assert.ok(err && err.name === 'MoveRefusal', 'refused');
  assert.ok(/tracked\.txt/.test(err.message), err.message);
  assert.ok(!/as it was\./.test(err.message.replace(/NOT put back as they were/, '')), err.message);
  assert.ok(/NOT put back/.test(err.message));
  const kept = JSON.parse(fs.readFileSync(j.file, 'utf8')).saveAsIs;
  assert.ok(kept && kept.state === 'rollback-incomplete', 'the journal entry is kept');
  assert.ok(fs.readFileSync(path.join(repo, 'tracked.txt'), 'utf8').endsWith('hook-edit\n'), 'the hook\'s edit is left as it is, not guessed at');
  const res = undoSaveAsIs(j);
  assert.ok(res.some((x) => x.result.startsWith('left: ') && /tracked\.txt/.test(x.file)), JSON.stringify(res));
  assert.notStrictEqual(j.saveAsIs.state, 'undone');
});

test('save-as-is: a restore that fails keeps the journal entry and names the file', () => {
  const repo = mkRepo(); const rec = tmp('rec');
  const snaps = path.join(rec, 'snaps').replace(/\\/g, '/');
  hookFile(repo, 'pre-commit', `echo x >> .git/config\nrm -rf "${snaps}"\nexit 1`);
  const j = J.openJournal(rec, { from: repo, to: repo + '-x' });
  let err = null;
  try { saveAsIs(repo, j, { message: 'm' }); } catch (e) { err = e; }
  assert.ok(err && /config/.test(err.message) && /NOT put back/.test(err.message), err && err.message);
  const kept = JSON.parse(fs.readFileSync(j.file, 'utf8')).saveAsIs;
  assert.strictEqual(kept.state, 'rollback-incomplete');
  assert.ok(kept.snaps.length > 5);
});

test('save-as-is: a hook that edits a tracked file that was clean before and rejects: that file is named, the entry is kept, nothing says as it was', () => {
  const repo = mkRepo();
  fs.writeFileSync(path.join(repo, 'clean.txt'), 'steady\n');
  git(repo, 'add', 'clean.txt'); git(repo, 'commit', '-q', '-m', 'second');
  hookFile(repo, 'pre-commit', 'echo hook-edit >> clean.txt\necho new > made-by-hook.txt\nexit 1');
  const j = J.openJournal(tmp('rec'), { from: repo, to: repo + '-x' });
  let err = null;
  try { saveAsIs(repo, j, { message: 'm' }); } catch (e) { err = e; }
  assert.ok(err && err.name === 'MoveRefusal', 'refused');
  assert.ok(/clean\.txt/.test(err.message), err.message);
  assert.ok(/made-by-hook\.txt/.test(err.message), err.message);
  assert.ok(!/as it was/.test(err.message.replace(/NOT put back as they were/, '')), err.message);
  assert.ok(/ignores/.test(err.message), 'says that ignored files were not compared');
  const kept = JSON.parse(fs.readFileSync(j.file, 'utf8')).saveAsIs;
  assert.ok(kept && kept.state === 'rollback-incomplete', 'the journal entry is kept');
  const res = undoSaveAsIs(j);
  assert.ok(res.some((x) => x.result.startsWith('left: ') && /clean\.txt/.test(x.file)), JSON.stringify(res));
  assert.notStrictEqual(j.saveAsIs.state, 'undone');
});
