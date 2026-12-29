#!/usr/bin/env node
'use strict';
const MAX_STDIN = 4 << 20;
const PREFIX = 64 * 1024;
const SESSION_IN_PREFIX = /"session_id"\s*:\s*"([A-Za-z0-9_-]{1,128})"/;

function readStdin() {
  return new Promise((resolve) => {
    let s = '';
    let done = false;
    let over = false;
    let head = '';
    const finish = () => { if (!done) { done = true; resolve({ s, over, head: head || s.slice(0, PREFIX) }); } };
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { if (over) return; s += d; if (s.length > MAX_STDIN) { over = true; head = s.slice(0, PREFIX); s = ''; } });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    setTimeout(finish, 3000);
  });
}

const MAX_SHOWN = 3;
const MULTILINE = new RegExp('[' + [13, 10, 0x2028, 0x2029, 0x85].map((c) => String.fromCharCode(c)).join('') + ']');

const heldInPaste = (stored, name, cfg, core) => Boolean(stored) && stored.skills.some((s) => s.slug.toLowerCase() === name && core.typedOnlyNow(s, cfg));

function withoutKeys(text) {
  try {
    const { redactSecrets } = require('./lib/secret-patterns');
    const r = redactSecrets(text);
    if (!r.count) return r.text;
    return r.text.split(/(\s+)/).map((t) => (t.includes('[redacted]') ? ' ' : t)).join('');
  } catch { return ''; }
}

function namesWithoutKeys(asked, text) {
  let patterns = null;
  try { patterns = require('./lib/secret-patterns').SECRET_PATTERNS; } catch { patterns = null; }
  const names = asked.namesIn(patterns ? withoutKeys(text) : '');
  if (!patterns) return [];
  try {
    return names.filter((n) => !patterns.some(({ pattern }) => new RegExp(pattern.source, 'i').test(n)));
  } catch { return []; }
}

function notePaste(root, now) {
  const where = require('./lib/plain/where.js');
  const safefs = require('./lib/plain/safefs.js');
  const rel = `${where.stateRel(root)}/pastes-seen.json`;
  let first = now;
  try {
    const old = JSON.parse(safefs.readCapped(require('path').join(root, rel), 1024));
    if (old && old.v === 1 && Number.isFinite(old.first)) first = old.first;
  } catch { }
  where.ensureStateDir(root);
  safefs.writeAtomic(root, rel, JSON.stringify({ v: 1, first, last: now }));
}

function namesLine(stored, prompt, names, core) {
  if (!stored || !Array.isArray(stored.skills)) return null;
  const t = String(prompt).trim();
  if (t.startsWith('/') && !MULTILINE.test(t)) return null;
  const bySlug = new Map(stored.skills.map((s) => [s.slug.toLowerCase(), s.slug]));
  const hit = [];
  for (const n of names) { const slug = bySlug.get(n); if (slug && !hit.includes(slug)) hit.push(slug); }
  const { estimateTokens } = require('./lib/plain/text.js');
  for (let k = Math.min(hit.length, MAX_SHOWN); k >= 1; k--) {
    const list = hit.slice(0, k).map((x) => `/${x}`);
    const named = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0];
    const text = `Plain: the person's own message names ${named}. If they ask for it, start it with the Skill tool.`;
    if (estimateTokens(text) <= core.MAX_TOKENS) return text;
  }
  return null;
}

let waMsg = '';
let fbCtx = '';
function emit(obj) {
  let o = obj;
  if (fbCtx) {
    const h = (obj && obj.hookSpecificOutput) || { hookEventName: 'UserPromptSubmit' };
    const prior = typeof h.additionalContext === 'string' && h.additionalContext ? `\n\n${h.additionalContext}` : '';
    o = { ...obj, hookSpecificOutput: { ...h, additionalContext: fbCtx + prior } };
  }
  const out = waMsg ? { ...o, systemMessage: waMsg } : o;
  waMsg = '';
  fbCtx = '';
  process.stdout.write(JSON.stringify(out));
}

async function main() {
  const where = require('./lib/plain/where.js');
  const { s, over, head } = await readStdin();
  let event = null;
  if (!over) { try { event = JSON.parse(s); } catch { event = null; } }
  if (!event || typeof event !== 'object' || Array.isArray(event) || event.hook_event_name !== 'UserPromptSubmit') {
    if (!event) {
      try {
        const m = SESSION_IN_PREFIX.exec(head || '');
        if (m) {
          const root0 = process.env.CLAUDE_PROJECT_DIR || process.cwd();
          const a = require('./lib/plain/asked.js');
          if (!a.clear(root0, m[1])) a.write(root0, m[1], [], Date.now(), { keep: true });
        }
      } catch { }
    }
    return;
  }
  const root = process.env.CLAUDE_PROJECT_DIR || (typeof event.cwd === 'string' && event.cwd) || process.cwd();
  let asked = null;
  try { asked = require('./lib/plain/asked.js'); if (!asked.clear(root, event.session_id)) asked.write(root, event.session_id, [], Date.now(), { keep: true }); } catch { }
  try { const wa = require('../turbo/walkaway.js'); waMsg = wa.hookMessage(wa.onPrompt(event, root), event, root) || ''; } catch { }
  const prompt = typeof event.prompt === 'string' ? event.prompt : '';

  let names = [];
  let parts = null;
  let typed = new Set();
  let person = false;
  let tagged = false;
  try {
    asked = asked || require('./lib/plain/asked.js');
    tagged = asked.startsWithTag(prompt);
    person = asked.isInteractive(process.env) && asked.isPerson(event, prompt);
    if (person) {
      names = namesWithoutKeys(asked, prompt);
      const paste = require('./lib/plain/paste.js');
      parts = paste.split(prompt);
      typed = new Set(namesWithoutKeys(asked, paste.typedText(parts)));
    }
  } catch { person = false; }
  if (person && parts.clean && parts.pairs) { try { notePaste(root, Date.now()); } catch { } }
  const record = (extra, keep) => {
    if (!person) return false;
    try {
      const all = extra && !names.includes(extra) ? [...names, extra].slice(0, asked.MAX_NAMES) : names;
      return asked.write(root, event.session_id, all.filter((n) => typed.has(n)), Date.now(), { keep: !!keep, pasted: all.filter((n) => !typed.has(n)) });
    } catch { return false; }
  };
  const first = record();
  try { fbCtx = require('../first-build/start.js').onPrompt(event, root) || ''; } catch { fbCtx = ''; }

  if (where.envOff()) return;
  const cfg = where.readConfig(root);
  if (where.isOff(cfg)) return;
  const core = require('./lib/plain/core.js');
  const misslog = require('./lib/plain/misslog.js');
  const stored = core.load(root);
  const r = stored ? core.route(stored, prompt, cfg) : { layer: null, slugs: [], text: '' };
  let extra = r.layer === 'name' || r.layer === 'hint' ? String(r.slugs[0] || '').toLowerCase() : '';
  if (extra && person) {
    const yields = (text, layers) => {
      try { const o = core.route(stored, withoutKeys(text).trim(), cfg); return layers.includes(o.layer) && String(o.slugs[0] || '').toLowerCase() === extra; } catch { return false; }
    };
    if (withoutKeys(prompt) !== prompt && !yields(prompt, ['name', 'hint'])) extra = '';
    else if (yields(parts.outside, ['name', 'hint']) || parts.short.some((t) => yields(t, ['name']))) typed.add(extra);
  }
  const recorded = (extra ? record(extra, true) : false) || first;
  misslog.settleAndRecord(root, event.transcript_path, prompt, r);
  if (tagged) return;
  let line = null;
  if (recorded) { try { line = namesLine(stored, prompt, names.filter((n) => typed.has(n) || !heldInPaste(stored, n, cfg, core)), core); } catch { line = null; } }
  if (line) {
    emit({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: line } });
  } else if (r.text && r.tokens <= core.MAX_TOKENS) {
    emit({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: r.text } });
  }
}

main().catch(() => {}).then(() => {
  if (waMsg || fbCtx) { try { emit({}); } catch { } }
  process.exit(0);
});
