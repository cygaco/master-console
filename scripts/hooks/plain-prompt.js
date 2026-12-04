#!/usr/bin/env node
'use strict';
const MAX_STDIN = 4 << 20;

function readStdin() {
  return new Promise((resolve) => {
    let s = '';
    let done = false;
    let over = false;
    const finish = () => { if (!done) { done = true; resolve({ s, over }); } };
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { if (over) return; s += d; if (s.length > MAX_STDIN) { over = true; s = ''; } });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    setTimeout(finish, 3000);
  });
}

const SLUG_STRICT = /^[a-z0-9-]+(:[a-z0-9-]+)?$/;
const FLAG_STRICT = /^--[a-z0-9][a-z0-9-]*$/;
const MAX_COMMANDS = 3;
const MAX_FLAGS = 4;
const MAX_FILE = 262144;
const allowed = (slug) => slug === 'session:resume' || /^mode:[a-z0-9-]+$/.test(slug);

function unwrapPaste(p) {
  const m = p.match(/^\s*<pasted_content\b[^>]*>([\s\S]*?)<\/pasted_content>\s*$/i);
  return m ? m[1] : p;
}

const LINE_END = new RegExp('[' + [13, 10, 0x2028, 0x2029, 0x85].map((c) => String.fromCharCode(c)).join('') + ']');
const TOKEN_SEP = new RegExp('[' + String.fromCharCode(32, 9) + ']+');
const MAX_RAW_COMMANDS = 12;
const MAX_RAW_FLAGS = 40;

function parseFirstLine(line) {
  const commands = [];
  for (const tok of line.split(TOKEN_SEP)) {
    if (!tok) continue;
    if (tok.startsWith('/')) {
      const slug = tok.slice(1);
      if (!SLUG_STRICT.test(slug)) return null;
      if (commands.length >= MAX_RAW_COMMANDS) return null;
      commands.push({ slug, flags: [] });
    } else if (FLAG_STRICT.test(tok) && commands.length) {
      const fl = commands[commands.length - 1].flags;
      if (fl.includes(tok)) continue;
      if (fl.length >= MAX_RAW_FLAGS) return null;
      fl.push(tok);
    } else return null;
  }
  return commands.length ? { commands, other: false } : null;
}

function readAllowed(root, slug, where) {
  const fs = require('fs');
  const path = require('path');
  const rel = where.relFor(root, 'commands');
  if (!rel) return null;
  const realRoot = fs.realpathSync.native(root);
  const parts = [...rel.split('/').flatMap((x) => x.split(path.sep)).filter(Boolean), ...slug.split(':')];
  if (!parts.length || parts.some((p) => p === '.' || p === '..')) return null;
  parts[parts.length - 1] += '.md';
  let cur = realRoot;
  let st = null;
  for (const p of parts) {
    cur = path.join(cur, p);
    st = fs.lstatSync(cur);
    if (st.isSymbolicLink()) return null;
  }
  if (!st.isFile() || st.size > MAX_FILE) return null;
  const same = (x, y) => (process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y);
  if (!same(fs.realpathSync.native(cur), cur)) return null;
  const buf = Buffer.alloc(st.size);
  const fd = fs.openSync(cur, 'r');
  let n = 0;
  try { while (n < buf.length) { const k = fs.readSync(fd, buf, n, buf.length - n, n); if (!k) break; n += k; } } finally { fs.closeSync(fd); }
  if (n !== st.size) return null;
  return { raw: buf.toString('utf8'), rel: parts.join('/') };
}

const reEsc = (x) => x.replace(/[^a-z0-9]/g, (c) => '\\' + c);
const hasFlag = (text, flag) => new RegExp('(^|[^\\w-])' + reEsc(flag) + '(?![\\w-])').test(text);
function documents(raw, fm, slug, flag) {
  if (fm && typeof fm['argument-hint'] === 'string' && fm['argument-hint']) return hasFlag(fm['argument-hint'], flag);
  const start = new RegExp('^\\s*`?/' + reEsc(slug) + '(\\s|`|$)');
  return raw.split(/\r?\n/).some((l) => start.test(l) && hasFlag(l, flag));
}

function starterLine(root, prompt, cfg, core) {
  const text = unwrapPaste(String(prompt)).replace(/^\s+/, '');
  const nl = text.search(LINE_END);
  if (nl < 0 || !text.slice(nl).trim()) return '';
  const parsed = parseFirstLine(text.slice(0, nl));
  if (!parsed) return '';
  const where = require('./lib/plain/where.js');
  const catalog = require('./lib/plain/catalog.js');
  const { estimateTokens } = require('./lib/plain/text.js');
  const fits = (t) => estimateTokens(t) <= core.MAX_TOKENS;
  const carried = [];
  let other = parsed.other;
  let refuse = null;
  for (const [idx, c] of parsed.commands.entries()) {
    let f = null;
    let fm = null;
    let clean = false;
    if (allowed(c.slug)) {
      try { f = readAllowed(root, c.slug, where); } catch { f = null; }
      if (!f) return '';
      const r = catalog.readFrontmatter(f.raw);
      fm = r.fm;
      const noFlag = { ...r.fm };
      delete noFlag['disable-model-invocation'];
      const flagged = (r.flagged || []).filter((k) => k !== 'disable-model-invocation');
      clean = !catalog.denyClassOf([c.slug], noFlag, r.body, flagged, r.values) && !core.denyClassNow({ slug: c.slug }, cfg);
    }
    if (clean && idx >= MAX_COMMANDS) { other = true; continue; }
    if (clean) {
      const documented = c.flags.filter((x) => documents(f.raw, fm, c.slug, x));
      const flags = documented.slice(0, MAX_FLAGS);
      if (flags.length !== c.flags.length) other = true;
      carried.push({ slug: c.slug, rel: f.rel, flags });
      continue;
    }
    let deny = allowed(c.slug) || core.denyClassNow({ slug: c.slug }, cfg);
    if (!deny) {
      const found = catalog.readCatalog(root, { only: c.slug }).skills.find((s) => s.slug.toLowerCase() === c.slug);
      deny = Boolean(found && core.denyClassNow(found, cfg));
    }
    if (deny) {
      if (!refuse) {
        const flags = f ? c.flags.filter((x) => documents(f.raw, fm, c.slug, x)).slice(0, MAX_FLAGS) : [];
        refuse = { slug: c.slug, flags, dropped: flags.length !== c.flags.length };
      }
    } else other = true;
  }
  if (refuse) {
    const note = other || refuse.dropped || carried.length ? ' (other arguments not carried; ask them)' : '';
    const mk = (flags) => `Plain: the first line names "/${refuse.slug}", which deletes, deploys or spends; it is not started from a message. Tell the person to type exactly: /${refuse.slug}${flags.length ? ` ${flags.join(' ')}` : ''}${note}`;
    const t = mk(refuse.flags);
    return fits(t) ? t : mk([]);
  }
  if (!carried.length) return '';
  const mk = (withFlags) => {
    const named = carried.map((c) => `/${c.slug}${withFlags && c.flags.length ? ` ${c.flags.join(' ')}` : ''}`).join(' and ');
    const files = carried.map((c) => c.rel).join(' and ');
    return `Plain: their own line ${named}. Carry out ${files} yourself, no Skill tool; turbo is their /session:turbo.${other || !withFlags ? ' Other arguments dropped.' : ''}`;
  };
  const t = mk(true);
  if (fits(t)) return t;
  const t2 = mk(false);
  return fits(t2) ? t2 : '';
}

let waMsg = '';
function emit(obj) {
  const out = waMsg ? { ...obj, systemMessage: waMsg } : obj;
  waMsg = '';
  process.stdout.write(JSON.stringify(out));
}

async function main() {
  const where = require('./lib/plain/where.js');
  const { s, over } = await readStdin();
  let event = null;
  if (!over) { try { event = JSON.parse(s); } catch { event = null; } }
  if (!event || typeof event !== 'object' || Array.isArray(event) || event.hook_event_name !== 'UserPromptSubmit') return;
  const root = process.env.CLAUDE_PROJECT_DIR || (typeof event.cwd === 'string' && event.cwd) || process.cwd();
  try { const wa = require('../turbo/walkaway.js'); waMsg = wa.hookMessage(wa.onPrompt(event, root), event, root) || ''; } catch { }
  if (where.envOff()) return;
  const cfg = where.readConfig(root);
  if (where.isOff(cfg)) return;
  const prompt = typeof event.prompt === 'string' ? event.prompt : '';
  const core = require('./lib/plain/core.js');
  const misslog = require('./lib/plain/misslog.js');
  const stored = core.load(root);
  const r = stored ? core.route(stored, prompt, cfg) : { layer: null, slugs: [], text: '' };
  misslog.settleAndRecord(root, event.transcript_path, prompt, r);
  let starter = '';
  try { starter = starterLine(root, prompt, cfg, core); } catch { starter = ''; }
  if (starter) {
    emit({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: starter } });
  } else if (r.text && r.tokens <= core.MAX_TOKENS) {
    emit({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: r.text } });
  }
}

main().catch(() => {}).then(() => {
  if (waMsg) { try { emit({}); } catch { } }
  process.exit(0);
});
