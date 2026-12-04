'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { MoveRefusal, saveJ } = require('./journal');

const exists = (p) => { try { fs.lstatSync(p); return true; } catch (e) { return false; } };
function sha256File(file) {
  const h = crypto.createHash('sha256'); const fd = fs.openSync(file, 'r'); const buf = Buffer.allocUnsafe(1 << 20);
  try { let n; while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
  return h.digest('hex');
}
function manifest(root) {
  const files = [], dirs = [], links = []; let bytes = 0; const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name; const full = path.join(root, r); const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) links.push({ rel: r, target: fs.readlinkSync(full) });
      else if (st.isDirectory()) { dirs.push(r); stack.push(r); }
      else if (st.isFile()) { files.push({ rel: r, size: st.size, sha: sha256File(full) }); bytes += st.size; }
      else throw new Error('unsupported entry type');
    }
  }
  const by = (a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);
  files.sort(by); links.sort(by); dirs.sort();
  return { files, dirs, links, bytes };
}
const mkey = (m) => JSON.stringify([m.files.map((f) => [f.rel, f.size, f.sha]), m.dirs, m.links.map((l) => [l.rel, l.target])]);
const sameManifest = (a, b) => mkey(a) === mkey(b);
function holdsEvery(sup, files) {
  const m = new Map(sup.files.map((f) => [f.rel, f.sha]));
  return files.every((f) => m.get(f.rel) === f.sha);
}

function copyClaudeData({ srcDir, dstDir, J, hooks = {} }) {
  if (!srcDir || !dstDir) throw new MoveRefusal('The Claude history copy needs a source and a target folder.');
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) throw new MoveRefusal('The Claude history folder to copy does not exist.');
  if (exists(dstDir)) throw new MoveRefusal('The new Claude history folder already exists, so nothing was copied. Nothing has changed.');
  const stamp = J && J.stamp ? J.stamp : String(Date.now());
  const staging = `${dstDir}.moving-${stamp}`;
  const dd = { from: srcDir, to: dstDir, staging, created: false, state: 'planned', files: [], dirs: [], links: [], bytes: 0 };
  if (J) { J.data = J.data || []; J.data.push(dd); saveJ(J); }
  const save = () => { if (J) saveJ(J); };
  try {
    fs.mkdirSync(staging);
    dd.created = true; dd.state = 'staging'; save();
    const m1 = manifest(srcDir);
    fs.cpSync(srcDir, staging, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    if (hooks.afterCopy) hooks.afterCopy(staging);
    const m2 = manifest(staging);
    if (!sameManifest(m1, m2)) throw new Error('the copy does not match the original');
    dd.files = m2.files; dd.dirs = m2.dirs; dd.links = m2.links; dd.bytes = m2.bytes; dd.state = 'verified'; save();
    if (exists(dstDir)) throw new Error('the new folder appeared while copying');
    fs.renameSync(staging, dstDir);
    dd.state = 'published'; dd.created = false; save();
    return { state: dd.state, files: m2.files.length, dirs: m2.dirs.length, links: m2.links.length, bytes: m2.bytes };
  } catch (e) {
    if (dd.created && dd.state !== 'published') {
      try { fs.rmSync(staging, { recursive: true, force: true }); dd.created = false; } catch (e2) { }
    }
    dd.state = dd.state === 'published' ? 'published' : 'failed';
    try { save(); } catch (e3) { }
    const left = exists(staging) ? ' The partial copy could not be removed; remove it by hand.' : '';
    if (e instanceof MoveRefusal) throw e;
    throw new MoveRefusal(`The copy of the Claude history failed (${e.message}).${left} The original is untouched.`, 2);
  }
}

function removeClaudeCopy(entry) {
  if (!entry || entry.state !== 'published') return 'left: the copy was not published by this move';
  let cur, src;
  try { cur = manifest(entry.to); } catch (e) { return 'left: the copy cannot be read'; }
  if (mkey(cur) !== mkey({ files: entry.files, dirs: entry.dirs, links: entry.links })) return 'left: the copy no longer matches what was copied (something changed in it)';
  try { src = manifest(entry.from); } catch (e) { return 'left: the original history folder cannot be read, so the copy is kept'; }
  if (!holdsEvery(src, entry.files)) return 'left: the original history folder no longer holds every file, so the copy is kept';
  const aside = `${entry.to}.undo-removing-${Date.now()}`;
  try {
    fs.renameSync(entry.to, aside);
    fs.rmSync(aside, { recursive: true, force: true });
  } catch (e) { return `left: the copy could not be removed (${e.code || 'error'})`; }
  if (exists(aside)) return 'left: the copy could not be fully removed';
  entry.state = 'removed';
  return 'removed';
}

module.exports = { copyClaudeData, removeClaudeCopy, manifest };
