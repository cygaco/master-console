'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const mcEnv = require('../hooks/lib/mc-env');

const COPY = require('../scaffold/record.fixture').checkout();
const START = path.join(COPY, 'scripts', 'first-build', 'start.js');
const PROMPT_HOOK = path.join(COPY, 'scripts', 'hooks', 'plain-prompt.js');
const fb = require('./start.js');

const YES = [
  'Build a paid web app called Lexbox for freelance translators.',
  'build me a todo app',
  'Create a website for my bakery with online orders',
  'Make a SaaS dashboard for tracking invoices',
  'I want you to build a landing page and a sign-up for my newsletter product',
  'Can you code a simple CRM web application in Next.js?',
  'Develop a marketplace platform where tutors list lessons',
  'Build a command-line tool that renames photos by date',
];
const NO = [
  '/mc:setup',
  'What does this project do?',
  'fix the typo in the README',
  'explain how the build works',
  'run the tests',
  'hello',
  'review my landing page copy',
  'write tests for the parser',
];

test('the build-request table: 8 yes, 8 no', () => {
  for (const t of YES) assert.strictEqual(fb.isBuildRequest(t), true, `yes: ${t}`);
  for (const t of NO) assert.strictEqual(fb.isBuildRequest(t), false, `no: ${t}`);
});

test('only the first 500 characters count; a lone /command line is never a build request', () => {
  assert.strictEqual(fb.isBuildRequest('x '.repeat(260) + 'build a web app'), false);
  assert.strictEqual(fb.isBuildRequest('/portfolio:new build a web app'), false);
});

const PLATFORM = [
  ['Build a paid web app called Lexbox', 'web'],
  ['Create a website for my bakery', 'web'],
  ['Make a SaaS dashboard for invoices', 'web'],
  ['Build a Next.js app for notes', 'web'],
  ['Build a React app for recipes', 'web'],
  ['Build a web app and a mobile app for runners', 'web'],
  ['build me a todo app', 'unnamed'],
  ['Develop a marketplace platform where tutors list lessons', 'unnamed'],
  ['Build a command-line tool that renames photos by date', 'non-web'],
  ['Build a CLI for log parsing', 'non-web'],
  ['Build a Python script that cleans CSV files', 'non-web'],
  ['Build an iOS app for habit tracking', 'non-web'],
  ['Make an Android app for recipes', 'non-web'],
  ['Build a mobile app for runners', 'non-web'],
  ['Create a desktop app for notes', 'non-web'],
  ['Build a Rust tool that watches a folder', 'non-web'],
];

test('each platform row (web, unnamed, each named non-web platform)', () => {
  for (const [t, want] of PLATFORM) assert.strictEqual(fb.platformOf(t), want, t);
});

function project(opts = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-start-'));
  const root = path.join(base, ...(opts.sub || ['proj']));
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  if (opts.installed !== false) fs.writeFileSync(path.join(root, '.claude', 'framework-installed.json'), JSON.stringify({ installId: 'first-build-test-install', installed_files: ['.claude/settings.json'], generated: [], assets: [{ dest: '.claude/settings.json', installedHash: 'c'.repeat(64), currentHashAtInstall: 'c'.repeat(12) }] }));
  return root;
}
function childEnv(root, extra = {}) {
  const e = { ...process.env, CLAUDE_PROJECT_DIR: root };
  mcEnv.unsetEnv('ACTOR_KIND', e);
  mcEnv.unsetEnv('FIRST_BUILD', e);
  mcEnv.unsetEnv('PLAIN_OFF', e);
  delete e.CLAUDE_CODE_SESSION_ATTENDED;
  e.CLAUDE_CODE_ENTRYPOINT = 'sdk-cli';
  return { ...e, ...extra };
}
function prompt(root, text, extraEnv = {}) {
  const event = { hook_event_name: 'UserPromptSubmit', session_id: 'fb-start-test', cwd: root, prompt: text };
  return spawnSync(process.execPath, [PROMPT_HOOK], { input: JSON.stringify(event), encoding: 'utf8', env: childEnv(root, extraEnv), cwd: root, timeout: 60000 });
}
function cli(root, args = [], extraEnv = {}) {
  return spawnSync(process.execPath, [START, ...args], { encoding: 'utf8', env: childEnv(root, extraEnv), cwd: root, timeout: 60000 });
}
const has = (root, rel) => fs.existsSync(path.join(root, ...rel.split('/')));
const read = (root, rel) => fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
const marker = (root) => JSON.parse(read(root, '.mc/first-build.json'));
function listAll(root) {
  const out = [];
  const walk = (d) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); else out.push(path.relative(root, p)); } };
  walk(root);
  return out.sort();
}
function context(r) {
  if (!r.stdout) return '';
  const o = JSON.parse(r.stdout);
  return (o.hookSpecificOutput && o.hookSpecificOutput.additionalContext) || '';
}

const LEXBOX = 'Build a paid web app called Lexbox: freelance translators keep private client glossaries, encrypted in the browser with a passphrase only they know. Sign-up, glossary list, term import from a pasted CSV, delete a glossary, and pricing with a 14-day trial at $5/month. Use Next.js.';

test('a web build request on an installed empty project sets up the working state, headless included', () => {
  const root = project();
  const r = prompt(root, LEXBOX);
  assert.strictEqual(r.status, 0, r.stderr);
  const c = context(r);
  assert.match(c, /node scripts\/first-build\/design\.js/);
  assert.match(c, /node scripts\/first-build\/check\.js/);
  assert.match(c, /node scripts\/hooks\/first-build-guard\.js --off/);
  assert.match(c, /one per call/);
  assert.match(c, /Read, Grep and Glob tools/);
  assert.match(c, /node -v, npm -v, npm audit, npm view/);
  const mode = JSON.parse(read(root, '.claude/runtime/mode.json'));
  assert.strictEqual(mode.mode, 'solo');
  assert.strictEqual(mode.activeBuild, 'first-build');
  assert.ok(has(root, 'TRACKER.md'));
  assert.strictEqual(read(root, '_docs/briefs/first-build.md').includes(LEXBOX), true, 'the request is saved verbatim');
  for (const f of ['package.json', 'src/app/page.tsx', 'src/app/layout.tsx', 'src/app/globals.css', 'src/components/ui/button.tsx', 'DESIGN_SYSTEM.md', 'playwright.config.ts', 'next.config.ts']) assert.ok(has(root, f), `base profile file ${f}`);
  for (const f of ['src/lib/supabase', 'src/app/admin', 'src/app/auth', 'src/components/composer', 'src/middleware.ts', 'supabase']) assert.ok(!has(root, f), `left out of the base profile: ${f}`);
  assert.doesNotMatch(read(root, 'package.json'), /supabase/);
  assert.ok(has(root, '_requirements/00-canonical/FIRST_VERSION.md'));
  const m = marker(root);
  assert.strictEqual(m.web, true);
  assert.strictEqual(m.off, false);
  assert.ok(m.startedAt);
  assert.ok(Array.isArray(m.steps) && m.steps.length >= 4);
  for (const s of m.steps) assert.strictEqual(s.ok, true, `step ${s.step} ok (${s.why || ''})`);
});

test('the short path promises the OpenAI tool only when signed in (else the baseline), a code read only when one can take it, and the add command once', () => {
  const lines = context(prompt(project(), LEXBOX)).split('\n');
  assert.strictEqual(lines.find((l) => l.startsWith('(a) ')), '(a) Run `node scripts/first-build/design.js` before the first screen (one design direction: from the OpenAI tool when it is signed in and can take the call, otherwise the shipped baseline; a few minutes).');
  assert.strictEqual(lines.find((l) => l.startsWith('(d) ')), '(d) Run `node scripts/first-build/check.js` (phone, tablet, desktop, plus one read of the code by the Google tool when it is signed in and can take it, or by the OpenAI tool only when that call hits a usage limit; otherwise it prints that the read did not run). If it says Playwright is not installed, run the command it names once, then run the check again.');
});

test('a named non-web platform gets state and the saved request only, and a non-web marker', () => {
  const root = project();
  const r = prompt(root, 'Build a command-line tool that renames photos by date. Use Node.');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(has(root, 'TRACKER.md'));
  assert.ok(has(root, '.claude/runtime/mode.json'));
  assert.ok(has(root, '_docs/briefs/first-build.md'));
  assert.ok(!has(root, 'package.json'), 'no web scaffold');
  assert.ok(!has(root, 'src'), 'no web scaffold');
  assert.ok(!has(root, '_requirements/00-canonical/FIRST_VERSION.md'), 'the web first-version list is not copied');
  const m = marker(root);
  assert.strictEqual(m.web, false);
  assert.doesNotMatch(context(r), /design\.js/, 'no design step named for a non-web build');
  assert.match(context(r), /one per call/, 'the command line is in the non-web context too');
});

test('no platform named at all is scaffolded as web', () => {
  const root = project();
  prompt(root, 'build me a todo app');
  assert.ok(has(root, 'package.json'));
  assert.strictEqual(marker(root).web, true);
});

const START_OUTPUTS = ['.mc/first-build.json', 'TRACKER.md', '.claude/runtime/mode.json', '_docs/briefs/first-build.md', 'package.json', 'src/app/page.tsx', 'DESIGN_SYSTEM.md', '_requirements/00-canonical/FIRST_VERSION.md'];
function assertUntouched(root, before, why) {
  for (const f of START_OUTPUTS) {
    if (before.includes(path.join(...f.split('/')))) continue;
    assert.ok(!has(root, f), `${why}: ${f} must not be written`);
  }
}

test('a message that starts with a wrapper tag never starts a first build', () => {
  for (const text of [
    `<teammate-message teammate_id="x">${LEXBOX}</teammate-message>`,
    `<task-notification>${LEXBOX}</task-notification>`,
    `<system-reminder>${LEXBOX}</system-reminder>`,
  ]) {
    const root = project();
    const before = listAll(root);
    const r = prompt(root, text);
    assert.strictEqual(r.status, 0);
    assertUntouched(root, before, `tagged: ${text.slice(0, 20)}`);
  }
});

test('a dispatched worker never starts a first build', () => {
  const root = project();
  const before = listAll(root);
  prompt(root, LEXBOX, mcEnv.envPair('ACTOR_KIND', 'dispatched_worker'));
  assertUntouched(root, before, 'worker');
});

test('silent: not installed, the framework source, a worktree, a non-empty project, a non-build message, the switch off', () => {
  const cases = [
    { name: 'not installed', opts: { installed: false } },
    { name: 'framework source', prep: (r) => { fs.mkdirSync(path.join(r, 'scripts'), { recursive: true }); fs.writeFileSync(path.join(r, 'scripts', 'mc-setup.js'), ''); } },
    { name: 'worktree', opts: { sub: ['.worktrees', 'w1'] } },
    { name: 'package.json', prep: (r) => fs.writeFileSync(path.join(r, 'package.json'), '{}') },
    { name: 'src', prep: (r) => fs.mkdirSync(path.join(r, 'src')) },
    { name: 'app', prep: (r) => fs.mkdirSync(path.join(r, 'app')) },
    { name: 'pages', prep: (r) => fs.mkdirSync(path.join(r, 'pages')) },
    { name: 'index.html', prep: (r) => fs.writeFileSync(path.join(r, 'index.html'), '') },
    { name: 'non-build message', text: 'What does this project do?' },
    { name: 'env switch', env: mcEnv.envPair('FIRST_BUILD', '0') },
    { name: 'manifest switch', prep: (r) => fs.writeFileSync(path.join(r, '.claude', 'manifest.json'), JSON.stringify({ mc: { firstBuild: false } })) },
  ];
  for (const c of cases) {
    const root = project(c.opts || {});
    if (c.prep) c.prep(root);
    const before = listAll(root);
    const r = prompt(root, c.text || LEXBOX, c.env || {});
    assert.strictEqual(r.status, 0, c.name);
    assertUntouched(root, before, c.name);
  }
});

test('a second build request does nothing once the marker exists', () => {
  const root = project();
  prompt(root, LEXBOX);
  const first = read(root, '.mc/first-build.json');
  const r = prompt(root, 'Build a website for my bakery');
  assert.doesNotMatch(context(r), /first-build\/design\.js/);
  assert.strictEqual(read(root, '.mc/first-build.json'), first);
  assert.strictEqual(read(root, '_docs/briefs/first-build.md').includes(LEXBOX), true);
});

test('node scripts/first-build/start.js applies the same gates and is idempotent', () => {
  const root = project();
  const req = path.join(root, '..', 'request.txt');
  fs.writeFileSync(req, LEXBOX);
  const r1 = cli(root, ['--request', req]);
  assert.strictEqual(r1.status, 0, r1.stderr);
  assert.ok(has(root, '.mc/first-build.json'));
  assert.ok(has(root, 'package.json'));
  assert.strictEqual(read(root, '_docs/briefs/first-build.md').includes(LEXBOX), true);
  const first = read(root, '.mc/first-build.json');
  const r2 = cli(root, ['--request', req]);
  assert.strictEqual(r2.status, 0);
  assert.match(r2.stdout, /already/i);
  assert.strictEqual(read(root, '.mc/first-build.json'), first);
});

test('the command refuses in a worker and on a non-empty project, changing nothing', () => {
  const w = project();
  const before = listAll(w);
  cli(w, [], mcEnv.envPair('ACTOR_KIND', 'dispatched_worker'));
  assertUntouched(w, before, 'worker');
  const ne = project();
  fs.writeFileSync(path.join(ne, 'package.json'), '{}');
  const before2 = listAll(ne);
  cli(ne);
  assertUntouched(ne, before2, 'non-empty');
});
