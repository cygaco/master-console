'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let MoveRefusal;
try { ({ MoveRefusal } = require('./paths')); } catch (e) { MoveRefusal = null; }
if (typeof MoveRefusal !== 'function') {
  MoveRefusal = class MoveRefusal extends Error {
    constructor(text, code = 1) { super(text); this.name = 'MoveRefusal'; this.exitCode = code; this.code = code; }
  };
}

const STAMP_RE = /^[0-9]{8}-[0-9]{6}-[0-9]{3}-[0-9a-f]{4}$/;
const NAME_RE = /^journal-([0-9]{8}-[0-9]{6}-[0-9]{3}-[0-9a-f]{4}).json$/;
const LOCK_STALE_MS = 2 * 60 * 60 * 1000;
const TERMINAL = ['done', 'done-with-notes', 'undone', 'undone-with-notes', 'rolledback'];
const STATES = ['planned', 'renaming', 'renamed', 'links-unverified', 'copied', 'rewritten', 'stopped', 'done',
  'done-with-notes', 'undoing', 'undo-incomplete', 'undone', 'undone-with-notes', 'rolledback'];
const retry = { max: 5, delayMs: 1000 };

function sleep(ms) { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function pad(n, l = 2) { return String(n).padStart(l, '0'); }
function newStamp() {
  const d = new Date();
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${pad(d.getMilliseconds(), 3)}-${crypto.randomBytes(2).toString('hex')}`;
}
function pathKey(p) {
  let k = path.resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '');
  if (process.platform === 'win32') k = k.toLowerCase();
  return k;
}
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

function writeAtomic(file, data) {
  const t = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const fd = fs.openSync(t, 'wx');
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); }
  catch (e) { try { fs.closeSync(fd); } catch (e2) { } try { fs.unlinkSync(t); } catch (e3) { } throw e; }
  fs.closeSync(fd);
  try { fs.renameSync(t, file); } catch (e) { try { fs.unlinkSync(t); } catch (e2) { } throw e; }
}

function acquireLock(recordsDir) {
  fs.mkdirSync(recordsDir, { recursive: true });
  const lf = path.join(recordsDir, 'move.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lf, 'wx');
      try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      return lf;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let info = null; try { info = JSON.parse(fs.readFileSync(lf, 'utf8')); } catch (e2) { }
      let age = 0; try { age = Date.now() - fs.statSync(lf).mtimeMs; } catch (e3) { continue; }
      if (info && info.pid && pidAlive(info.pid)) throw new MoveRefusal(`Another move is in progress (process ${info.pid}). Wait for it to finish. Nothing has changed.`);
      if (!info && age < LOCK_STALE_MS) throw new MoveRefusal('The move lock file exists and cannot be read, and it is newer than 2 hours. If no move is running, delete that file and run again. Nothing has changed.');
      try { fs.unlinkSync(lf); } catch (e4) { }
    }
  }
  throw new MoveRefusal('Could not take the move lock. Nothing has changed.');
}
function releaseLock(recordsDir) {
  const lf = path.join(recordsDir, 'move.lock');
  try {
    const info = JSON.parse(fs.readFileSync(lf, 'utf8'));
    if (info && info.pid && info.pid !== process.pid) return false;
  } catch (e) { if (e.code === 'ENOENT') return false; }
  try { fs.unlinkSync(lf); return true; } catch (e) { return false; }
}

function serialise(J) {
  const o = {};
  for (const k of Object.keys(J)) if (k !== 'file') o[k] = J[k];
  return JSON.stringify(o, null, 1);
}
function openJournal(recordsDir, { from, to, tool }) {
  fs.mkdirSync(recordsDir, { recursive: true });
  const stamp = newStamp();
  const file = path.join(recordsDir, `journal-${stamp}.json`);
  const J = { version: 1, stamp, state: 'planned', startedAt: new Date().toISOString(), tool: tool || null, from, to, snapSeq: 0, saveAsIs: null, data: [], file };
  const fd = fs.openSync(file, 'wx');
  try { fs.writeFileSync(fd, serialise(J)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  return J;
}
function saveJ(J) {
  if (!J || !J.file) throw new Error('journal has no file');
  const text = serialise(J);
  for (let i = 1; i <= retry.max; i++) {
    try { writeAtomic(J.file, text); return; }
    catch (e) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || i === retry.max) throw e;
      sleep(retry.delayMs);
    }
  }
}

function readJournalFile(file) {
  let J;
  try { if (!fs.lstatSync(file).isFile()) return null; } catch (e) { return null; }
  try { J = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
  if (!J || typeof J !== 'object') return null;
  J.file = file;
  return J;
}
function journalNames(recordsDir) {
  try { return fs.readdirSync(recordsDir).filter((f) => NAME_RE.test(f)).sort(); } catch (e) { return []; }
}
function unfinished(recordsDir) {
  const out = [];
  for (const n of journalNames(recordsDir)) {
    const file = path.join(recordsDir, n);
    const J = readJournalFile(file);
    if (!J) { out.push({ file, state: 'unreadable', from: null, to: null, stamp: null }); continue; }
    if (!TERMINAL.includes(J.state)) out.push({ file, state: J.state, from: J.from || null, to: J.to || null, stamp: J.stamp || null });
  }
  return out;
}
function findJournal(recordsDir, { from, to }) {
  const names = journalNames(recordsDir);
  for (let i = names.length - 1; i >= 0; i--) {
    const file = path.join(recordsDir, names[i]);
    const J = readJournalFile(file);
    if (!J) throw new MoveRefusal(`A journal (${names[i]}) cannot be read, so no older one is used. Nothing has changed.`);
    if (typeof J.from === 'string' && typeof J.to === 'string' && pathKey(J.from) === pathKey(from) && pathKey(J.to) === pathKey(to)) return J;
  }
  return null;
}

const hasUp = (s) => String(s).split(/[\\/]+/).includes('..');
const isAbs = (s) => typeof s === 'string' && s !== '' && path.isAbsolute(s) && !/^[\\/]{2}[?.]/.test(s) && !s.includes('\0');
function realish(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      const r = fs.realpathSync.native(cur);
      return rest.length ? path.join(r, ...rest.reverse()) : r;
    } catch (e) {
      let ls = null; try { ls = fs.lstatSync(cur); } catch (e2) { }
      if (ls) return null;
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.push(path.basename(cur)); cur = up;
    }
  }
}

function validateJournal(J, places) {
  const P = require('./paths');
  const name = J && J.file ? path.basename(J.file) : 'a record';
  const bad = (what) => { throw new MoveRefusal(`The record ${name} does not look like one this tool wrote (${what}), so nothing was undone and nothing was changed.`); };
  if (!J || typeof J !== 'object' || J.version !== 1) bad('format');
  if (typeof J.stamp !== 'string' || !STAMP_RE.test(J.stamp) || name !== `journal-${J.stamp}.json`) bad('its name and its stamp differ');
  for (const k of ['from', 'to']) if (!isAbs(J[k]) || hasUp(J[k])) bad('a moved folder is not a plain full path');
  const real = (p, what) => { const r = realish(p); if (r === null) bad(`${what} goes through a broken link`); return r; };
  const inside = (c, root) => P.isInside(c, root);
  const fromR = real(J.from, 'the old place');
  const toR = real(J.to, 'the new place');
  const snapsR = real(path.join(places.recordsDir, 'snaps', J.stamp), 'the saved copies folder');
  const projectsR = real(path.join(places.claudeDir, 'projects'), 'the Claude projects folder');
  const registryR = real(places.registryPath, 'the project list');
  const productKeys = new Set((places.products || []).map((f) => P.key(real(f, 'a product record'))));
  const plainPath = (p, what) => { if (!isAbs(p) || hasUp(p)) bad(`${what} is not a plain full path`); return real(p, what); };

  const storeOk = (store) => {
    if (store === null || store === undefined) return;
    const r = plainPath(store, 'a saved copy');
    if (!inside(r, snapsR) || P.key(r) === P.key(snapsR)) bad('a saved copy lies outside this record\'s own folder');
  };
  const pre = J.worktreePre && typeof J.worktreePre === 'object' ? J.worktreePre : {};
  const linkKeys = new Set();
  const addLink = (p) => { if (isAbs(p) && !hasUp(p)) { const r = realish(p); if (r !== null) linkKeys.add(P.key(r)); } };
  const addRecord = (r) => {
    if (!r || typeof r !== 'object') return;
    if (isAbs(r.adminDir)) addLink(path.join(r.adminDir, 'gitdir'));
    if (!r.missing && isAbs(r.recPath)) addLink(path.join(r.recPath, '.git'));
  };
  for (const r of Array.isArray(pre.records) ? pre.records : []) addRecord(r);
  for (const n of Array.isArray(pre.nested) ? pre.nested : []) if (n && typeof n === 'object') for (const r of Array.isArray(n.records) ? n.records : []) addRecord(r);
  for (const f of Array.isArray(pre.foreign) ? pre.foreign : []) if (f) { if (isAbs(f.adminDir)) addLink(path.join(f.adminDir, 'gitdir')); if (isAbs(f.folder)) addLink(path.join(f.folder, '.git')); }
  const linkShape = (f) => {
    const b = path.basename(f);
    if (b === '.git') { try { return /^gitdir:/m.test(fs.readFileSync(f, 'utf8')); } catch (e) { return e.code === 'ENOENT'; } }
    if (b === 'gitdir') { const d = path.dirname(path.dirname(f)); return path.basename(d) === 'worktrees' && path.basename(path.dirname(d)) === '.git'; }
    return false;
  };
  const fileOk = (file, what) => {
    const r = plainPath(file, what);
    if (inside(r, fromR) || inside(r, toR) || inside(r, projectsR) || P.key(r) === P.key(registryR) || productKeys.has(P.key(r))) return;
    if (linkKeys.has(P.key(r)) && linkShape(r)) return;
    bad(`${what} lies outside the places this move touched`);
  };

  if (J.files !== undefined && !Array.isArray(J.files)) bad('the file list');
  for (const e of J.files || []) {
    if (!e || typeof e !== 'object' || !e.snap || typeof e.snap !== 'object') bad('a file entry');
    fileOk(e.snap.file, 'a file to put back');
    storeOk(e.snap.store);
    if (e.rel !== null && e.rel !== undefined) {
      if (typeof e.rel !== 'string' || e.rel === '' || hasUp(e.rel) || path.isAbsolute(e.rel) || /^[A-Za-z]:/.test(e.rel)) bad('a file\'s place inside the project');
      if (!P.isInside(e.snap.file, J.from) || P.fwd(e.snap.file).slice(P.fwd(J.from).length + 1) !== e.rel) bad('a file\'s place inside the project differs from its path');
      for (const [root, rootR] of [[J.from, fromR], [J.to, toR]]) if (!inside(real(path.join(root, e.rel), 'a file to put back'), rootR)) bad('a file to put back leaves the project through a link');
    }
  }
  if (J.registry !== undefined && J.registry !== null) {
    const g = J.registry;
    if (typeof g !== 'object' || !isAbs(g.path) || hasUp(g.path) || P.key(real(g.path, 'the project list')) !== P.key(registryR)) bad('the project list path is not this computer\'s');
    storeOk(g.store);
  }
  const wantFrom = P.key(path.join(places.claudeDir, 'projects', P.dataName(J.from)));
  const wantTo = P.key(path.join(places.claudeDir, 'projects', P.dataName(J.to)));
  for (const d of J.data || []) {
    if (!d || typeof d !== 'object' || typeof d.from !== 'string' || typeof d.to !== 'string' || hasUp(d.from) || hasUp(d.to)) bad('a Claude history folder');
    if (P.key(d.from) !== wantFrom || P.key(d.to) !== wantTo) bad('a Claude history folder is not the one this pair names');
    if (!inside(real(d.from, 'a Claude history folder'), projectsR) || !inside(real(d.to, 'a Claude history folder'), projectsR)) bad('a Claude history folder leaves the Claude projects folder');
  }
  const sa = J.saveAsIs;
  if (sa !== undefined && sa !== null) {
    if (typeof sa !== 'object' || (sa.commit !== null && sa.commit !== undefined && !/^[0-9a-f]{7,64}$/.test(String(sa.commit)))) bad('the save-as-is record');
    if (sa.snaps !== undefined && !Array.isArray(sa.snaps)) bad('the save-as-is record');
    if (sa.covered !== undefined && !Array.isArray(sa.covered)) bad('the save-as-is record');
    for (const c of sa.covered || []) {
      if (!c || typeof c !== 'object') bad('the save-as-is record');
      const r = plainPath(c.file, 'a tracked file to check');
      if (!inside(r, fromR) && !inside(r, toR)) bad('a tracked file to check lies outside the project');
    }
    for (const s of sa.snaps || []) {
      if (!s || typeof s !== 'object') bad('the save-as-is record');
      const r = plainPath(s.file, 'a git file to put back');
      if (!inside(r, fromR) && !inside(r, toR)) bad('a git file to put back lies outside the project');
      storeOk(s.store);
    }
  }
}

module.exports = { validateJournal, MoveRefusal, STATES, TERMINAL, retry, acquireLock, releaseLock, openJournal, saveJ, unfinished, findJournal, writeAtomic, newStamp, pathKey };
