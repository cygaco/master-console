#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const CHECKOUT = path.resolve(__dirname, '..', '..');
const MARKER = '.mc/first-build.json';
const BRIEF = '_docs/briefs/first-build.md';
const FIRST_VERSION_DEST = '_requirements/00-canonical/FIRST_VERSION.md';
const BUDGET_MS = 10000;

const VERB = /\b(build|create|make|develop|code|write|ship|scaffold|prototype)\b/i;
const NOUN = /\b(app|application|website|site|web app|page|landing page|dashboard|saas|platform|tool|service|api|product|game|extension|bot|cli|script|mvp|store|shop|marketplace|portal|tracker)\b/i;

function isBuildRequest(text) {
  const t = typeof text === 'string' ? text : '';
  const head = t.slice(0, 500);
  if (/^\s*\//.test(head) && !/[\r\n]/.test(t.trim())) return false;
  const v = VERB.exec(head);
  if (!v) return false;
  return NOUN.test(head.slice(v.index + v[0].length));
}

const WEB = /\b(web ?app|website|site|web page|landing page|dashboard|saas|next\.?js|react|vue|svelte|browser|html)\b/i;
const NON_WEB = /\b(command[- ]line|cli|script|terminal|mobile app|ios|android|iphone|desktop app|electron|windows app|mac app|python|rust|golang|swift|kotlin|java)\b|\bgo\s+(?:language|program|tool|cli)\b|\bin go\b|\bwritten in go\b|\bgo\b(?=\s*[.,;]|\s*$)/i;

function platformOf(text) {
  const t = typeof text === 'string' ? text : '';
  if (WEB.test(t)) return 'web';
  if (NON_WEB.test(t)) return 'non-web';
  return 'unnamed';
}

function rd(file) { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } }
function has(root, rel) { return fs.existsSync(path.join(root, ...rel.split('/'))); }
function markerPresent(root) { try { fs.lstatSync(path.join(root, ...MARKER.split('/'))); return true; } catch { return false; } }
const REQUEST_CAP = 20 * 1024;
function readRequest(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, REQUEST_CAP));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const text = buf.toString('utf8', 0, n);
    return size > REQUEST_CAP ? `${text.slice(0, -64)}\n\n[The request was longer than 20 KB; it was cut here.]` : text;
  } catch { return ''; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { } }
}
function putFile(root, rel, data) {
  const { ensureDir, writeAtomic } = require('../hooks/lib/plain/safefs');
  const dir = path.posix.dirname(rel);
  if (dir && dir !== '.') ensureDir(root, dir);
  writeAtomic(root, rel, data);
}

function switchedOff(root) {
  try { if (String(require('../hooks/lib/mc-env').readEnv('FIRST_BUILD')) === '0') return true; } catch { }
  try {
    const m = JSON.parse(rd(path.join(root, '.claude', 'manifest.json')));
    if (m && m.mc && m.mc.firstBuild === false) return true;
  } catch { }
  return false;
}

function emptyOfProduct(root) {
  return !['package.json', 'src', 'app', 'pages', 'index.html'].some((r) => has(root, r));
}

function topLevelLink(root) {
  const code = (e) => { const c = String((e && e.code) || 'unreadable'); return /^[A-Z_]{1,20}$/.test(c) ? c : 'unreadable'; };
  let names;
  try { names = fs.readdirSync(root); } catch (e) { return { error: code(e) }; }
  for (const n of names) {
    let st;
    try { st = fs.lstatSync(path.join(root, n)); } catch (e) { if (e && e.code === 'ENOENT') continue; return { error: code(e) }; }
    if (st.isSymbolicLink()) return { name: /^[A-Za-z0-9._-]{1,40}$/.test(n) ? n : 'a link' };
  }
  return null;
}
function topLevelLinkWhy(root) {
  const t = topLevelLink(root);
  if (!t) return '';
  const what = t.error ? `could not be read (${t.error}), so it may hold a link` : `holds a link (${t.name})`;
  return `First build not started: the project's top level ${what}, so this folder may hold what someone else planted, and this path runs no build, install or test where a link can lead outside the project. Remove the link and ask again, or build without this path.`;
}

const FRESH_OUTPUTS = new Map([
  ['.mc', 'dir'], ['.mc-backup', 'dir'], ['PROJECT.md', 'file'], ['ROADMAP.md', 'file'], ['_docs', 'dir'], ['_reports', 'dir'],
  ['_requirements', 'dir'], ['runtime', 'dir'], ['tests', 'dir'],
  ['TRACKER.md', 'file'], ['UNTRACKED_WORK.md', 'file'],
]);
const FRESH_OUTPUT_FILES = new Set(['_requirements/03-architecture/PATH_KEYS.md', '.mc/mirror-record.json', '.mc/spinup-state.json']);
const OUTPUT_INNER_NAMES = new Set(['.gitkeep', '.provenance.json']);
const INERT_NAMES = new Map([['.git', 'dir'], ['.gitignore', 'file'], ['.gitattributes', 'file'], ['.DS_Store', 'file'], ['Thumbs.db', 'file'], ['desktop.ini', 'file']]);
const INERT_DOC = /^(README|LICENSE)(\.(md|markdown|txt|rst))?$/i;
const MERGED_DOCS = new Set(['AGENT-STRUCTURE.md', 'AGENTS.md', 'ANTIGRAVITY.md', 'CLAUDE.md', 'CODEX.md']);
const SCAN_CAP = 5000;
const RECORD = '.claude/framework-installed.json';
function readRecord(root) {
  try {
    require('../hooks/lib/plain/safefs').assertInside(root, RECORD);
    return require('../mc/lib/install-record').readTrustedRecord(root);
  } catch { return null; }
}
function installNames(root) {
  const names = new Set();
  const j = readRecord(root);
  if (!j) return names;
  const add = (p) => { const top = typeof p === 'string' ? p.split(/[\\/]/)[0] : ''; if (top && top !== '.' && top !== '..') names.add(top); };
  for (const f of Array.isArray(j.installed_files) ? j.installed_files : []) add(f);
  for (const g of Array.isArray(j.generated) ? j.generated : []) add(g && g.dest);
  return names;
}
function keptAssets(root) {
  const j = readRecord(root);
  if (!j || !Array.isArray(j.assets)) return null;
  const kept = [];
  const exempt = [];
  const unshown = [];
  const h12 = (v) => (typeof v === 'string' && /^[0-9a-f]{12,64}$/i.test(v) ? v.slice(0, 12).toLowerCase() : '');
  const rows = new Set();
  for (const a of j.assets) {
    const dest = a && typeof a.dest === 'string' && a.dest ? a.dest : '(an asset with no path)';
    rows.add(dest);
    const shipped = h12(a && a.installedHash);
    if (shipped && shipped === h12(a && a.currentHashAtInstall)) continue;
    (MERGED_DOCS.has(dest) ? exempt : kept).push(dest);
  }
  for (const f of Array.isArray(j.installed_files) ? j.installed_files : []) if (typeof f !== 'string' || !rows.has(f)) unshown.push(typeof f === 'string' && f ? f : '(an installed file with no path)');
  return { kept, exempt, unshown };
}
function keptWhy(root) {
  const tail = ', so this folder may hold what someone else planted, and this path runs no build, install or test over it. Install Master Console into a folder without it, or build without this path.';
  const k = keptAssets(root);
  if (!k) return `First build not started: the install record does not show which files the install wrote${tail}`;
  if (k.kept.length) {
    const p = /^[A-Za-z0-9._\/-]{1,120}$/.test(k.kept[0]) ? k.kept[0] : 'a file';
    return `First build not started: ${p}${k.kept.length > 1 ? ` and ${k.kept.length - 1} more file(s)` : ''} was already here when Master Console was installed, and the install kept it as it was${tail}`;
  }
  if (k.unshown.length) {
    const p = /^[A-Za-z0-9._\/-]{1,120}$/.test(k.unshown[0]) ? k.unshown[0] : 'a file';
    return `First build not started: the install record does not show that the install wrote ${p}${k.unshown.length > 1 ? ` and ${k.unshown.length - 1} more file(s)` : ''}${tail}`;
  }
  let tdir = '';
  try { tdir = path.resolve(require('../scaffold/app.js').templatesDir()); } catch { tdir = ''; }
  if (tdir !== path.join(CHECKOUT, '_mc', 'templates', 'app-scaffold')) return `First build not started: the base web app's templates would not be read from Master Console's own template folder${tail}`;
  return '';
}
function outputTree(root, top) {
  let count = 0;
  const walk = (d, rel, depth) => {
    if (depth > 8) return false;
    let ents;
    try { ents = fs.readdirSync(d); } catch { return false; }
    for (const n of ents) {
      if (++count > SCAN_CAP) return false;
      let st;
      try { st = fs.lstatSync(path.join(d, n)); } catch { return false; }
      const r = `${rel}/${n}`;
      if (st.isSymbolicLink()) return false;
      if (st.isDirectory()) { if (!walk(path.join(d, n), r, depth + 1)) return false; } else if (!(st.isFile() && (OUTPUT_INNER_NAMES.has(n) || FRESH_OUTPUT_FILES.has(r)))) return false;
    }
    return true;
  };
  return walk(path.join(root, top), top, 0);
}
function coveredBy(root, n, st, mine) {
  if (st.isSymbolicLink()) return null;
  const kind = st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other';
  if (mine.has(n)) return 'record';
  if (INERT_NAMES.get(n) === kind || (kind === 'file' && INERT_DOC.test(n))) return 'inert';
  if (FRESH_OUTPUTS.get(n) === kind && (kind === 'file' || outputTree(root, n))) return 'output';
  return null;
}
const shownName = (n) => (/^[A-Za-z0-9._-]{1,40}$/.test(n) ? n : 'an entry');
function topLevelEntries(root) {
  const code = (e) => { const c = String((e && e.code) || 'unreadable'); return /^[A-Z_]{1,20}$/.test(c) ? c : 'unreadable'; };
  let names;
  try { names = fs.readdirSync(root).sort(); } catch (e) { return { error: code(e) }; }
  const mine = installNames(root);
  const entries = [];
  for (const n of names) {
    let st;
    try { st = fs.lstatSync(path.join(root, n)); } catch (e) { if (e && e.code === 'ENOENT') continue; return { error: code(e) }; }
    entries.push({ name: shownName(n), kind: st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other', by: coveredBy(root, n, st, mine) });
  }
  return { entries };
}
function foreignTopLevel(root) {
  const t = topLevelEntries(root);
  if (t.error) return { error: t.error };
  const e = t.entries.find((x) => !x.by);
  return e ? { name: e.name } : null;
}
function foreignTopLevelWhy(root) {
  const t = foreignTopLevel(root);
  if (!t) return '';
  const what = t.error ? `could not be read (${t.error})` : `holds ${t.name}, which Master Console did not write`;
  return `First build not started: the project's top level ${what}, so this folder may hold what someone else planted, and this path runs no build, install or test where a planted file could run. Move it out and ask again, or build without this path.`;
}

function gateWhy(root, event) {
  if (switchedOff(root)) return 'the first-build start is switched off here';
  if (!require('../hooks/first-run.js').freshInstall(root, event || {})) return 'this is not a fresh Master Console install';
  if (!emptyOfProduct(root)) return 'this project already holds product code';
  return topLevelLinkWhy(root) || foreignTopLevelWhy(root) || keptWhy(root);
}

function runNode(script, args, root, extraEnv) {
  const r = spawnSync(process.execPath, [path.join(CHECKOUT, script), ...args], {
    cwd: root, encoding: 'utf8', timeout: 8000, windowsHide: true,
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...(extraEnv || {}) },
  });
  if (r.error || r.status !== 0) {
    const why = r.error ? String(r.error.code || r.error.message) : `exit ${r.status}: ${String(r.stderr || r.stdout).trim().split(/\r?\n/).pop().slice(0, 160)}`;
    throw new Error(why);
  }
}

function run(root, request, opts) {
  const o = opts || {};
  const t0 = Date.now();
  const steps = [];
  const web = platformOf(request) !== 'non-web';
  const plantedAt = (rel) => `First build not started: ${/^[A-Za-z0-9._\/-]{1,80}$/.test(rel) ? rel : 'a file'} is already here and the base web app would write it, so this folder may hold what someone else planted, and this path runs no build, install or test over it. Move it out and ask again, or build without this path.`;
  if (web) {
    for (const rel of require('../scaffold/app.js').BASE_FILES) {
      let there = false;
      try { fs.lstatSync(path.join(root, ...rel.split('/'))); there = true; } catch { }
      if (there) return { marker: null, context: plantedAt(rel) };
    }
  }
  let scaffoldKept = null;
  const step = (name, fn) => {
    if (Date.now() - t0 > BUDGET_MS) { steps.push({ step: name, ok: false, why: 'out of time' }); return; }
    try { fn(); steps.push({ step: name, ok: true }); } catch (e) { steps.push({ step: name, ok: false, why: String((e && e.message) || e).slice(0, 200) }); }
  };
  step('trackers', () => runNode('scripts/trackers/init.js', ['--root', root], root));
  step('mode', () => runNode('scripts/mode-set.js', ['solo', '--by', 'first-build', '--active-build', 'first-build'], root));
  step('brief', () => {
    putFile(root, BRIEF, `# The first build: the request\n\n${request}\n`);
  });
  if (web) {
    step('scaffold', () => {
      const { scaffoldApp } = require('../scaffold/app.js');
      const r = scaffoldApp({ repoRoot: root, install: false, profile: 'base' });
      const refusedRels = r && Array.isArray(r.refused) ? r.refused.map((x) => (x && typeof x === 'object' ? x.rel : x)) : [];
      const kept = [...(r && Array.isArray(r.skipped) ? r.skipped : []), ...refusedRels];
      if (kept.length) { scaffoldKept = String(kept[0]).split(path.sep).join('/'); throw new Error(`${kept.length} file(s) already there`); }
      if (!r || r.ok === false) throw new Error((r && r.error) || 'the scaffold failed');
    });
    step('first-version', () => {
      const src = path.join(path.dirname(require('../scaffold/app.js').templatesDir()), 'first-version', 'FIRST_VERSION.md');
      if (!fs.existsSync(src)) throw new Error('the first-version template is not in this checkout');
      putFile(root, FIRST_VERSION_DEST, fs.readFileSync(src));
    });
  }
  if (scaffoldKept) return { marker: null, context: plantedAt(scaffoldKept) };
  const marker = { v: 1, startedAt: new Date().toISOString(), by: o.by || 'prompt-hook', web, platform: platformOf(request), request: BRIEF, steps, off: false };
  try {
    putFile(root, MARKER, JSON.stringify(marker, null, 2) + '\n');
  } catch (e) { steps.push({ step: 'marker', ok: false, why: String((e && e.message) || e).slice(0, 200) }); }
  return { marker, context: contextFor(marker) };
}

function contextFor(m) {
  const failed = m.steps.filter((s) => !s.ok).map((s) => `${s.step} (${s.why || 'failed'})`);
  const lines = [];
  if (m.web) {
    lines.push('First build, set up for you: trackers (TRACKER.md), solo mode, your request saved to _docs/briefs/first-build.md, the base web app (package.json, src/, DESIGN_SYSTEM.md) and _requirements/00-canonical/FIRST_VERSION.md.');
    lines.push('The short path:');
    lines.push('(a) Run `node scripts/first-build/design.js` before the first screen (one design direction: from the OpenAI tool when it is signed in and can take the call, otherwise the shipped baseline; a few minutes).');
    lines.push('(b) Build on the scaffold, reading DESIGN_SYSTEM.md, _requirements/01-design-system/DIRECTION.md and _requirements/00-canonical/FIRST_VERSION.md.');
    lines.push('(c) Run `npm install`, `npm run build` and `npm test`.');
    lines.push('(d) Run `node scripts/first-build/check.js` (phone, tablet, desktop, plus one read of the code by the Google tool when it is signed in and can take it, or by the OpenAI tool only when that call hits a usage limit; otherwise it prints that the read did not run). If it says Playwright is not installed, run the command it names once, then run the check again.');
    lines.push('(e) Do one round of fixes from its record.');
  } else {
    lines.push('First build, set up for you: trackers (TRACKER.md), solo mode and your request saved to _docs/briefs/first-build.md.');
    lines.push('No web scaffold was applied because the request names a non-web platform; build from the saved brief.');
  }
  if (failed.length) lines.push(`Not set up: ${failed.join('; ')}.`);
  lines.push('Shell commands: one per call, as written here (no `&&`, `;`, pipes, loops or extra flags); any other command may wait for the person\'s approval and is refused when nobody answers. Read files with the Read, Grep and Glob tools, not ls, cat, wc or git log, and skip version and audit checks (node -v, npm -v, npm audit, npm view).');
  lines.push('To turn this path off: `node scripts/hooks/first-build-guard.js --off`.');
  return lines.join('\n');
}

function onPrompt(event, root) {
  try {
    if (!event || typeof event !== 'object') return '';
    const prompt = typeof event.prompt === 'string' ? event.prompt : '';
    if (switchedOff(root)) return '';
    if (!require('../hooks/lib/plain/asked.js').isPerson(event, prompt)) return '';
    if (!require('../hooks/first-run.js').freshInstall(root, event)) return '';
    if (markerPresent(root)) return '';
    if (!emptyOfProduct(root)) return '';
    if (!isBuildRequest(prompt)) return '';
    const linkWhy = topLevelLinkWhy(root) || foreignTopLevelWhy(root) || keptWhy(root);
    if (linkWhy) return linkWhy;
    return run(root, prompt, { by: 'prompt-hook' }).context;
  } catch { return ''; }
}

function gateAnswer(root) {
  let why = '';
  try { why = markerPresent(root) ? 'a first build already started here' : gateWhy(root, {}); } catch (e) { why = `the gate could not run (${String((e && e.message) || e).slice(0, 120)})`; }
  const t = topLevelEntries(root);
  const k = keptAssets(root);
  return { would_start: why === '', why, entries: t.entries || [], error: t.error || null, kept: k ? [...k.kept, ...k.unshown].slice(0, 50) : null, kept_count: k ? k.kept.length + k.unshown.length : null, kept_exempt: k ? k.exempt : null };
}

function cli(argv) {
  const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  if (argv.includes('--gate')) return JSON.stringify(gateAnswer(root));
  const i = argv.indexOf('--request');
  let request = '';
  if (i >= 0 && argv[i + 1]) request = readRequest(path.resolve(argv[i + 1]));
  try {
    if (markerPresent(root)) {
      let at = '';
      try { at = JSON.parse(rd(path.join(root, ...MARKER.split('/')))).startedAt || ''; } catch { }
      return `first build already started (${at || 'time unknown'})`;
    }
    if (require('../hooks/lib/plain/asked.js').isPerson === undefined) return 'cannot tell who is asking';
    if (!require('../hooks/lib/plain/asked.js').isPerson({}, '')) return 'a dispatched worker does not start a first build';
    const why = gateWhy(root, {});
    if (why) return why;
    return run(root, request || 'The request was not given to the start; ask the person what to build and save it here.', { by: 'command' }).context;
  } catch (e) { return `the first-build start could not run (${String((e && e.message) || e).slice(0, 120)})`; }
}

if (require.main === module) {
  process.stdout.write(cli(process.argv.slice(2)) + '\n');
  process.exit(0);
}
module.exports = { isBuildRequest, platformOf, onPrompt, run, topLevelLink, topLevelLinkWhy, foreignTopLevel, foreignTopLevelWhy, keptAssets, keptWhy, gateAnswer, FRESH_OUTPUTS, FRESH_OUTPUT_FILES, MERGED_DOCS };
