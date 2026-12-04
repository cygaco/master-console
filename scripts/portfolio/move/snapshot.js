'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');
const { writeAtomic } = require('./journal');
const { gitBin } = require('./git');

const shaOf = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
function shaFile(file) {
  try { return shaOf(fs.readFileSync(file)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

function addSnap(J, file) {
  let bytes = null;
  try { bytes = fs.readFileSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (bytes === null) return { file, sha: null, store: null };
  const dir = path.join(path.dirname(J.file), 'snaps', J.stamp);
  fs.mkdirSync(dir, { recursive: true });
  J.snapSeq = (J.snapSeq || 0) + 1;
  const store = path.join(dir, `${J.snapSeq}.bin`);
  const fd = fs.openSync(store, 'wx');
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  return { file, sha: shaOf(bytes), store };
}

function restoreSnap(snap, { expectSha } = {}) {
  let current;
  try { current = shaFile(snap.file); } catch (e) { return `left: ${path.basename(snap.file)} cannot be read (${e.code || 'error'})`; }
  if (current === snap.sha) return 'restored';
  if (expectSha !== null && typeof expectSha !== 'string') return `left: ${path.basename(snap.file)} has no record of what the move left, so it was not put back`;
  if (current !== expectSha) return `left: ${path.basename(snap.file)} no longer holds what the move left; someone changed it since`;
  try {
    if (snap.sha === null) { fs.unlinkSync(snap.file); return 'restored'; }
    let bytes;
    try { bytes = fs.readFileSync(snap.store); } catch (e) { return `left: the saved copy of ${path.basename(snap.file)} cannot be read`; }
    if (shaOf(bytes) !== snap.sha) return `left: the saved copy of ${path.basename(snap.file)} no longer matches its record`;
    fs.mkdirSync(path.dirname(snap.file), { recursive: true });
    writeAtomic(snap.file, bytes);
    return 'restored';
  } catch (e) {
    return `left: ${path.basename(snap.file)} could not be written (${e.code || 'error'})`;
  }
}

function gitRead(args, cwd) {
  const bin = gitBin(cwd);
  if (!bin) return { code: -1, stdout: '' };
  const r = cp.spawnSync(bin, ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 30000,
    env: Object.assign({}, process.env, { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }),
  });
  return { code: r.status === null ? -1 : r.status, stdout: (r.stdout || '').trim() };
}

function refStorage(repo) {
  const r = gitRead(['config', '--get', 'extensions.refstorage'], repo);
  if (r.code === 0) return r.stdout.toLowerCase() || 'files';
  return r.code === 1 ? 'files' : null;
}

function gitStateFiles(repo) {
  const gd = gitRead(['rev-parse', '--absolute-git-dir'], repo);
  if (gd.code !== 0 || !gd.stdout) return [];
  const gitDir = path.resolve(gd.stdout);
  const cd = gitRead(['rev-parse', '--git-common-dir'], repo);
  const commonDir = cd.code === 0 && cd.stdout ? path.resolve(repo, cd.stdout) : gitDir;
  const out = [];
  const add = (f) => { if (!out.includes(f)) out.push(f); };
  add(path.join(gitDir, 'HEAD'));
  let branch = null;
  try {
    const m = /^ref:\s*(refs\/heads\/.+?)\s*$/m.exec(fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8'));
    if (m) branch = m[1];
  } catch (e) { }
  if (branch) add(path.join(commonDir, ...branch.split('/')));
  add(path.join(commonDir, 'packed-refs'));
  add(path.join(gitDir, 'logs', 'HEAD'));
  if (branch) add(path.join(commonDir, 'logs', ...branch.split('/')));
  add(path.join(gitDir, 'index'));
  add(path.join(gitDir, 'ORIG_HEAD'));
  add(path.join(gitDir, 'COMMIT_EDITMSG'));
  add(path.join(commonDir, 'config'));
  add(path.join(gitDir, 'config.worktree'));
  if (commonDir !== gitDir) add(path.join(commonDir, 'config.worktree'));
  try {
    for (const id of fs.readdirSync(path.join(commonDir, 'worktrees'))) add(path.join(commonDir, 'worktrees', id, 'gitdir'));
  } catch (e) { }
  return out;
}

module.exports = { addSnap, restoreSnap, gitStateFiles, refStorage, shaFile, shaOf };
