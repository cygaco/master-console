'use strict';
const test = require('node:test');
const assert = require('node:assert');
const WIN = { skip: process.platform !== 'win32' && 'the move is proven on Windows only' };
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
const C = require('./claude-copy');

function mkSrc() {
  const src = path.join(tmp('src'), 'history');
  fs.mkdirSync(path.join(src, 'a', 'b', 'c'), { recursive: true });
  fs.mkdirSync(path.join(src, 'empty'));
  fs.writeFileSync(path.join(src, 'top.jsonl'), '{"x":1}\r\n');
  fs.writeFileSync(path.join(src, 'a', 'b', 'c', 'deep.md'), '\ufeffnote');
  fs.writeFileSync(path.join(src, 'a', 'bin.dat'), Buffer.from([0, 255, 1, 2]));
  const t = new Date('2020-01-02T03:04:05Z'); fs.utimesSync(path.join(src, 'top.jsonl'), t, t);
  return src;
}
const j0 = () => J.openJournal(tmp('rec'), { from: 'a', to: 'b' });

test('claude copy: nested folders, an empty folder, bytes and timestamps are copied; the source stays', WIN, () => {
  const src = mkSrc(); const dst = path.join(tmp('dst'), 'new-history'); const j = j0();
  const r = C.copyClaudeData({ srcDir: src, dstDir: dst, J: j });
  assert.strictEqual(r.state, 'published'); assert.strictEqual(r.files, 3); assert.strictEqual(r.dirs, 4); assert.strictEqual(r.links, 0);
  assert.ok(fs.statSync(path.join(dst, 'empty')).isDirectory());
  assert.ok(fs.readFileSync(path.join(dst, 'a', 'bin.dat')).equals(Buffer.from([0, 255, 1, 2])));
  assert.strictEqual(fs.statSync(path.join(dst, 'top.jsonl')).mtimeMs, fs.statSync(path.join(src, 'top.jsonl')).mtimeMs);
  assert.ok(fs.existsSync(path.join(src, 'top.jsonl')));
  assert.deepStrictEqual(fs.readdirSync(path.dirname(dst)), ['new-history']);
  assert.strictEqual(JSON.parse(fs.readFileSync(j.file, 'utf8')).data[0].state, 'published');
});

test('claude copy: refuses when the target exists and touches nothing', () => {
  const src = mkSrc(); const dst = tmp('dst'); fs.writeFileSync(path.join(dst, 'mine.txt'), 'keep');
  assert.throws(() => C.copyClaudeData({ srcDir: src, dstDir: dst, J: j0() }), (e) => e.name === 'MoveRefusal' && /already exists/.test(e.message));
  assert.deepStrictEqual(fs.readdirSync(dst), ['mine.txt']);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(dst)).filter((n) => n.includes('.moving-')), []);
});

test('claude copy: a manifest mismatch stops, leaves no staging folder and no new folder', WIN, () => {
  const src = mkSrc(); const parent = tmp('dst'); const dst = path.join(parent, 'new-history'); const j = j0();
  assert.throws(() => C.copyClaudeData({ srcDir: src, dstDir: dst, J: j, hooks: { afterCopy: (st) => fs.writeFileSync(path.join(st, 'top.jsonl'), 'damaged') } }),
    (e) => e.name === 'MoveRefusal' && /does not match/.test(e.message));
  assert.deepStrictEqual(fs.readdirSync(parent), []);
  assert.ok(fs.existsSync(path.join(src, 'top.jsonl')));
  assert.strictEqual(fs.readFileSync(path.join(src, 'top.jsonl'), 'utf8'), '{"x":1}\r\n');
  assert.strictEqual(JSON.parse(fs.readFileSync(j.file, 'utf8')).data[0].state, 'failed');
});

test('claude copy: an extra file appearing in the staging folder is also a mismatch', () => {
  const src = mkSrc(); const parent = tmp('dst');
  assert.throws(() => C.copyClaudeData({ srcDir: src, dstDir: path.join(parent, 'n'), J: j0(), hooks: { afterCopy: (st) => fs.mkdirSync(path.join(st, 'extra')) } }), (e) => e.name === 'MoveRefusal');
  assert.deepStrictEqual(fs.readdirSync(parent), []);
});

test('claude copy: a missing source is refused', () => {
  assert.throws(() => C.copyClaudeData({ srcDir: path.join(tmp('x'), 'none'), dstDir: path.join(tmp('y'), 'n'), J: j0() }), (e) => e.name === 'MoveRefusal');
});

test('claude copy: remove deletes exactly the copy when manifest matches and the source is intact', WIN, () => {
  const src = mkSrc(); const parent = tmp('dst'); const dst = path.join(parent, 'n'); const j = j0();
  C.copyClaudeData({ srcDir: src, dstDir: dst, J: j });
  assert.strictEqual(C.removeClaudeCopy(j.data[0]), 'removed');
  assert.deepStrictEqual(fs.readdirSync(parent), []);
  assert.ok(fs.existsSync(path.join(src, 'top.jsonl')));
});

test('claude copy: remove leaves the copy when it gained or changed a file', WIN, () => {
  const src = mkSrc(); const dst = path.join(tmp('dst'), 'n'); const j = j0();
  C.copyClaudeData({ srcDir: src, dstDir: dst, J: j });
  fs.writeFileSync(path.join(dst, 'newer-session.jsonl'), 'new work');
  assert.ok(C.removeClaudeCopy(j.data[0]).startsWith('left: '));
  assert.ok(fs.existsSync(path.join(dst, 'newer-session.jsonl')));
  fs.unlinkSync(path.join(dst, 'newer-session.jsonl'));
  fs.writeFileSync(path.join(dst, 'top.jsonl'), 'edited');
  assert.ok(C.removeClaudeCopy(j.data[0]).startsWith('left: '));
});

test('claude copy: remove leaves the copy when the source lost a file', WIN, () => {
  const src = mkSrc(); const dst = path.join(tmp('dst'), 'n'); const j = j0();
  C.copyClaudeData({ srcDir: src, dstDir: dst, J: j });
  fs.unlinkSync(path.join(src, 'top.jsonl'));
  assert.ok(C.removeClaudeCopy(j.data[0]).startsWith('left: '));
  assert.ok(fs.existsSync(path.join(dst, 'top.jsonl')));
  assert.ok(C.removeClaudeCopy({ state: 'failed' }).startsWith('left: '));
});

test('claude copy: links are kept as links (needs permission to create them)', WIN, (t) => {
  const src = mkSrc();
  try { fs.symlinkSync('top.jsonl', path.join(src, 'lnk')); } catch (e) { t.skip('cannot create links here'); return; }
  const dst = path.join(tmp('dst'), 'n');
  const r = C.copyClaudeData({ srcDir: src, dstDir: dst, J: j0() });
  assert.strictEqual(r.links, 1);
  assert.strictEqual(fs.readlinkSync(path.join(dst, 'lnk')), 'top.jsonl');
});
