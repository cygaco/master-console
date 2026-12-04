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
const S = require('./snapshot');

function mk() { const rec = tmp('rec'); const dir = tmp('files'); return { J: J.openJournal(rec, { from: 'a', to: 'b' }), dir, rec }; }

test('snapshot: a CRLF file comes back byte for byte', () => {
  const { J: j, dir } = mk(); const f = path.join(dir, 'crlf.txt');
  const orig = Buffer.from('line1\r\nline2\r\n\r\nlast no newline');
  fs.writeFileSync(f, orig);
  const s = S.addSnap(j, f);
  fs.writeFileSync(f, 'changed\n');
  const after = S.shaFile(f);
  assert.strictEqual(S.restoreSnap(s, { expectSha: after }), 'restored');
  assert.ok(fs.readFileSync(f).equals(orig));
});

test('snapshot: a file with a BOM keeps its BOM', () => {
  const { J: j, dir } = mk(); const f = path.join(dir, 'bom.json');
  const orig = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"a":1}\r\n')]);
  fs.writeFileSync(f, orig);
  const s = S.addSnap(j, f);
  fs.writeFileSync(f, '{"a":2}');
  assert.strictEqual(S.restoreSnap(s, { expectSha: S.shaFile(f) }), 'restored');
  assert.ok(fs.readFileSync(f).equals(orig));
});

test('snapshot: an absent file is recorded absent and removed again on restore', () => {
  const { J: j, dir } = mk(); const f = path.join(dir, 'nope.txt');
  const s = S.addSnap(j, f);
  assert.strictEqual(s.sha, null); assert.strictEqual(s.store, null);
  fs.writeFileSync(f, 'created later');
  assert.strictEqual(S.restoreSnap(s, { expectSha: S.shaFile(f) }), 'restored');
  assert.ok(!fs.existsSync(f));
});

test('snapshot: bytes are stored under <records>/snaps/<stamp>/<n>.bin', () => {
  const { J: j, dir, rec } = mk(); const f = path.join(dir, 'a.bin');
  fs.writeFileSync(f, Buffer.from([0, 1, 2, 255]));
  const s = S.addSnap(j, f);
  assert.ok(s.store.startsWith(path.join(rec, 'snaps', j.stamp)) && s.store.endsWith('.bin'));
  assert.ok(fs.readFileSync(s.store).equals(Buffer.from([0, 1, 2, 255])));
});

test('snapshot: "left" when someone changed the file after the move; their bytes stay (naive restore would clobber)', () => {
  const { J: j, dir } = mk(); const f = path.join(dir, 'x.txt');
  fs.writeFileSync(f, 'original');
  const s = S.addSnap(j, f);
  fs.writeFileSync(f, 'what the move left'); const left = S.shaFile(f);
  fs.writeFileSync(f, 'someone else edited this');
  const r = S.restoreSnap(s, { expectSha: left });
  assert.ok(r.startsWith('left: '), r);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'someone else edited this');
  const g = path.join(dir, 'new.txt'); const s2 = S.addSnap(j, g);
  fs.writeFileSync(g, 'theirs');
  assert.ok(S.restoreSnap(s2, { expectSha: crypto.createHash('sha256').update('mine').digest('hex') }).startsWith('left: '));
  assert.ok(fs.existsSync(g));
});

test('snapshot: already original counts as restored; no expectation given is refused', () => {
  const { J: j, dir } = mk(); const f = path.join(dir, 'x.txt');
  fs.writeFileSync(f, 'same');
  const s = S.addSnap(j, f);
  assert.strictEqual(S.restoreSnap(s, { expectSha: 'whatever' }), 'restored');
  fs.writeFileSync(f, 'different');
  assert.ok(S.restoreSnap(s, {}).startsWith('left: '));
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'different');
});

test('snapshot: a tampered saved copy is not written back', () => {
  const { J: j, dir } = mk(); const f = path.join(dir, 'x.txt');
  fs.writeFileSync(f, 'orig'); const s = S.addSnap(j, f);
  fs.writeFileSync(f, 'moved'); const left = S.shaFile(f);
  fs.writeFileSync(s.store, 'tampered');
  assert.ok(S.restoreSnap(s, { expectSha: left }).startsWith('left: '));
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'moved');
});

test('snapshot: gitStateFiles names the git files of a repo, loose branch ref included', () => {
  const cp = require('child_process');
  const repo = tmp('repo');
  const g = (...a) => cp.execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@e.x'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'a.txt'), '1'); g('add', 'a.txt'); g('commit', '-q', '-m', 'one');
  const files = S.gitStateFiles(repo).map((f) => f.replace(/\\/g, '/'));
  for (const tail of ['/.git/HEAD', '/.git/refs/heads/main', '/.git/logs/HEAD', '/.git/logs/refs/heads/main', '/.git/index', '/.git/config', '/.git/ORIG_HEAD', '/.git/packed-refs'])
    assert.ok(files.some((f) => f.endsWith(tail)), tail);
  assert.deepStrictEqual(S.gitStateFiles(tmp('notrepo')), []);
});

test('snapshot: with no record of what the move left, a changed file is never put back and is named', () => {
  const { J: j, dir } = mk(); const f = path.join(dir, 'x.txt');
  fs.writeFileSync(f, 'original');
  const s = S.addSnap(j, f);
  fs.writeFileSync(f, 'edited since');
  for (const missing of [undefined, 42, {}]) {
    const r = S.restoreSnap(s, { expectSha: missing });
    assert.ok(r.startsWith('left: ') && r.includes('x.txt') && /no record of what the move left/.test(r), String(r));
    assert.strictEqual(fs.readFileSync(f, 'utf8'), 'edited since');
  }
  fs.writeFileSync(f, 'original');
  assert.strictEqual(S.restoreSnap(s, { expectSha: undefined }), 'restored', 'a file that still holds its old bytes needs no restore');
});

test('snapshot: refStorage says files for an ordinary repository', () => {
  const cp = require('child_process');
  const repo = tmp('repo');
  cp.execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, stdio: 'pipe' });
  assert.strictEqual(S.refStorage(repo), 'files');
});
