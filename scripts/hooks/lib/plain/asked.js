'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const safefs = require('./safefs');
const where = require('./where');

const MAX_NAMES = 32;
const MAX_AGE_MS = 24 * 3600 * 1000;
const MAX_FUTURE_MS = 5 * 60 * 1000;
const MAX_BYTES = 16 * 1024;
const PRUNE_LOOK = 200;
const SESSION_OK = /^[A-Za-z0-9_-]{1,128}$/;
const FOLDER = 'asked';

const nameOk = (n) => typeof n === 'string' && require('./guard').NAME_OK.test(n);

const NAME_AT = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?::[A-Za-z0-9][A-Za-z0-9_.-]*)?/;
const BEFORE_BAD = /[A-Za-z0-9_./:\\-]/;
const AFTER_BAD = /[A-Za-z0-9_/:-]/;
const TURBO = /(?<![\w-])--turbo(?![\w-])/;

function namesIn(prompt) {
  const text = typeof prompt === 'string' ? prompt : '';
  const out = [];
  const add = (n) => { if (out.length < MAX_NAMES && !out.includes(n) && nameOk(n)) out.push(n); };
  for (let i = text.indexOf('/'); i >= 0; i = text.indexOf('/', i + 1)) {
    if (i > 0 && BEFORE_BAD.test(text[i - 1])) continue;
    const m = NAME_AT.exec(text.slice(i + 1, i + 1 + 400));
    if (!m) continue;
    const next = text[i + 1 + m[0].length];
    if (next !== undefined && AFTER_BAD.test(next)) continue;
    add(m[0].replace(/\.+$/, '').toLowerCase());
  }
  if (TURBO.test(text)) add('session:turbo');
  return out;
}

const OPENING_TAG = /^\s*<[A-Za-z\p{L}_:\/\u{C0}-\u{EFFFF}]/u;
const PASTE_MARK = /^\s*<pasted_content id="[A-Za-z0-9_-]{1,64}">/;
function startsWithTag(prompt) {
  const text = typeof prompt === 'string' ? prompt : '';
  return OPENING_TAG.test(text) && !PASTE_MARK.test(text);
}

function isPerson(event, prompt, readEnv = (k) => require('../mc-env').readEnv(k)) {
  try {
    if (readEnv('ACTOR_KIND') === 'dispatched_worker') return false;
  } catch { return false; }
  return !startsWithTag(prompt);
}

function interactiveWhy(env = process.env) {
  const e = env || {};
  const ci = (v) => v !== undefined && v !== null && !['', '0', 'false'].includes(String(v));
  if (ci(e.CI) || ci(e.GITHUB_ACTIONS)) return { yes: false, why: 'this session runs under a CI system' };
  const entry = String(e.CLAUDE_CODE_ENTRYPOINT || '');
  if (entry.startsWith('sdk')) return { yes: false, why: 'this session was started by a script or the SDK, not typed into' };
  const attended = e.CLAUDE_CODE_SESSION_ATTENDED;
  if (attended === '1') return { yes: true, why: 'Claude Code reports someone at the keyboard' };
  if (attended === '0') return { yes: false, why: 'Claude Code reports nobody at the keyboard' };
  if (['cli', 'claude-desktop', 'claude-vscode'].includes(entry)) return { yes: true, why: 'an interactive Claude Code session' };
  return { yes: false, why: 'Claude Code did not report this session as interactive' };
}
const isInteractive = (env = process.env) => interactiveWhy(env).yes;

function askingWhy(env = process.env, readEnv = (k) => require('../mc-env').readEnv(k)) {
  try {
    if (readEnv('ACTOR_KIND') === 'dispatched_worker') return { yes: false, why: 'this session is a dispatched worker' };
  } catch { return { yes: false, why: 'this session is a dispatched worker' }; }
  return interactiveWhy(env);
}

const hashOf = (sessionId) => crypto.createHash('sha256').update(String(sessionId)).digest('hex').slice(0, 32);
const folderRel = (root) => `${where.stateRel(root)}/${FOLDER}`;
const RECORD_NAME = /^[0-9a-f]{32}\.json$/;

function recordFile(root, sessionId) {
  if (typeof sessionId !== 'string' || !SESSION_OK.test(sessionId)) return null;
  return path.join(root, folderRel(root), `${hashOf(sessionId)}.json`);
}

function prune(root, now, keep) {
  try {
    const dir = path.join(root, folderRel(root));
    let looked = 0;
    for (const name of fs.readdirSync(dir)) {
      if (!RECORD_NAME.test(name) || name === keep) continue;
      if (++looked > PRUNE_LOOK) break;
      try {
        const st = fs.lstatSync(path.join(dir, name));
        if (st.isFile() && now - st.mtimeMs > MAX_AGE_MS) safefs.removeSafe(root, `${folderRel(root)}/${name}`);
      } catch { }
    }
  } catch { }
}

function clear(root, sessionId) {
  try {
    const file = recordFile(root, sessionId);
    if (!file) return false;
    try { safefs.removeSafe(root, `${folderRel(root)}/${path.basename(file)}`); } catch { }
    try { fs.lstatSync(file); return false; } catch { return true; }
  } catch {
    return false;
  }
}

function write(root, sessionId, names, now = Date.now(), opts = {}) {
  try {
    if (typeof sessionId !== 'string' || !SESSION_OK.test(sessionId)) return false;
    const keep = !!(opts && opts.keep);
    if (!keep) clear(root, sessionId);
    try {
      const listOf = (v) => (Array.isArray(v) ? v : []).filter(nameOk).slice(0, MAX_NAMES);
      const list = listOf(names);
      const pasted = listOf(opts && opts.pasted);
      where.ensureStateDir(root);
      safefs.ensureDir(root, folderRel(root));
      const base = `${hashOf(sessionId)}.json`;
      safefs.writeAtomic(root, `${folderRel(root)}/${base}`, JSON.stringify({ v: 2, session: sessionId, at: now, names: list, pasted }));
      prune(root, now, base);
      return true;
    } catch {
      if (!keep) clear(root, sessionId);
      return false;
    }
  } catch {
    return false;
  }
}

function read(root, sessionId, now = Date.now()) {
  try {
    const file = recordFile(root, sessionId);
    if (!file) return null;
    const raw = safefs.readCapped(file, MAX_BYTES);
    if (raw == null) return null;
    const rec = JSON.parse(raw);
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
    if (rec.v !== 2 || rec.session !== sessionId) return null;
    if (typeof rec.at !== 'number' || !Number.isFinite(rec.at)) return null;
    if (now - rec.at > MAX_AGE_MS || rec.at - now > MAX_FUTURE_MS) return null;
    const listOk = (v) => Array.isArray(v) && v.length <= MAX_NAMES && v.every(nameOk);
    if (!listOk(rec.names) || !listOk(rec.pasted)) return null;
    return rec;
  } catch {
    return null;
  }
}

function allows(record, calledName) {
  if (!record || !Array.isArray(record.names) || typeof calledName !== 'string' || !calledName) return false;
  return record.names.includes(calledName.toLowerCase());
}

function inPasted(record, calledName) {
  if (!record || !Array.isArray(record.pasted) || typeof calledName !== 'string' || !calledName) return false;
  return record.pasted.includes(calledName.toLowerCase());
}

function bases(root) {
  const out = ['.claude/runtime/plain'];
  try { const r = where.stateRel(root); if (!out.includes(r)) out.push(r); } catch { }
  return out;
}
const defaultRoot = (root) => (typeof root === 'string' && root ? root : process.env.CLAUDE_PROJECT_DIR || process.cwd());
const loadChecker = () => require('../../../turbo/walkaway.js');
const AFTER_FOLDER = new RegExp(`^${FOLDER}(?:$|[/\\\\"'\\s])`);
function mentionsFolder(text, root) {
  const bs = bases(root).map((b) => `${b.toLowerCase()}/`);
  const hit = (s) => {
    const norm = path.posix.normalize(String(s).replace(/\\/g, '/').replace(/\/{2,}/g, '/')).toLowerCase();
    return bs.some((b) => {
      for (let i = norm.indexOf(b); i >= 0; i = norm.indexOf(b, i + 1)) {
        if (AFTER_FOLDER.test(norm.slice(i + b.length))) return true;
      }
      return false;
    });
  };
  const raw = String(text == null ? '' : text);
  return hit(raw) || raw.split(/[\s"'`;|&<>()=]+/).some((tok) => tok && hit(tok));
}
function pathInFolder(p, root, load = loadChecker) {
  let r = null;
  try { r = defaultRoot(root); return load().isWalkawayPath(p, r, FOLDER, bases(r)) === true; } catch { }
  try { return mentionsFolder(p, r || process.cwd()); } catch { return mentionsFolder(p, null); }
}
function bashWritesFolder(command, root, load = loadChecker) {
  let r = null;
  try { r = defaultRoot(root); return load().bashWritesFolder(command, r, FOLDER, bases(r)) === true; } catch { }
  try { return mentionsFolder(command, r || process.cwd()); } catch { return mentionsFolder(command, null); }
}

module.exports = { namesIn, startsWithTag, isPerson, isInteractive, interactiveWhy, askingWhy, write, clear, read, allows, inPasted, recordFile, pathInFolder, bashWritesFolder, FOLDER, MAX_NAMES };
