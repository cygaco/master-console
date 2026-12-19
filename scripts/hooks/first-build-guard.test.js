'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const mcEnv = require('./lib/mc-env');

const HOOK = path.join(__dirname, 'first-build-guard.js');
const MARKER = ['.mc', 'first-build.json'];
const DIRECTION = ['_requirements', '01-design-system', 'DIRECTION.md'];
const CHECK_RECORD = ['.mc', 'first-build', 'render-check.json'];

function project(marker) {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fb-guard-')), 'proj');
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'framework-installed.json'), '{}');
  if (marker !== undefined) writeMarker(root, marker);
  return root;
}
function writeMarker(root, obj) {
  fs.mkdirSync(path.join(root, '.mc'), { recursive: true });
  fs.writeFileSync(path.join(root, ...MARKER), JSON.stringify(obj));
}
function readMarker(root) {
  return JSON.parse(fs.readFileSync(path.join(root, ...MARKER), 'utf8'));
}
function put(root, rel, text = 'x') {
  fs.mkdirSync(path.dirname(path.join(root, ...rel)), { recursive: true });
  fs.writeFileSync(path.join(root, ...rel), text);
}
const ACTIVE = () => ({ v: 1, startedAt: new Date().toISOString(), web: true, platform: 'unnamed', request: '_docs/briefs/first-build.md', steps: [], off: false });

function childEnv(root, extra = {}) {
  const e = { ...process.env, CLAUDE_PROJECT_DIR: root };
  mcEnv.unsetEnv('ACTOR_KIND', e);
  mcEnv.unsetEnv('FIRST_BUILD', e);
  return { ...e, ...extra };
}
function run(root, input, extraEnv = {}, args = []) {
  return spawnSync(process.execPath, [HOOK, ...args], {
    input: input === undefined ? '' : typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: childEnv(root, extraEnv),
    cwd: root,
  });
}
const write = (root, rel, tool = 'Write') => ({
  hook_event_name: 'PreToolUse',
  session_id: 'fb-guard-test',
  cwd: root,
  tool_name: tool,
  tool_input: tool === 'Write' ? { file_path: path.join(root, rel), content: 'x' } : { file_path: path.join(root, rel), old_string: 'a', new_string: 'b' },
});
const stop = (root, active = false) => ({ hook_event_name: 'Stop', session_id: 'fb-guard-test', cwd: root, stop_hook_active: active });

test('no marker: a screen write and a Stop pass silently, and the cost is printed', () => {
  const root = project();
  const r = run(root, write(root, 'src/app/page.tsx'));
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stderr, '');
  assert.strictEqual(r.stdout, '');
  assert.strictEqual(run(root, stop(root)).status, 0);
  assert.ok(!fs.existsSync(path.join(root, ...MARKER)), 'the guard never creates a marker on its own');
  const times = [];
  for (let i = 0; i < 5; i++) { const t0 = process.hrtime.bigint(); run(root, write(root, 'src/app/page.tsx')); times.push(Number(process.hrtime.bigint() - t0) / 1e6); }
  times.sort((a, b) => a - b);
  console.log(`first-build-guard cost with no marker: median ${times[2].toFixed(1)} ms per call (node start included)`);
});

test('silent when the marker is off, the switch is off by env or manifest, in a worker, or for a non-web build', () => {
  const cases = [
    { name: 'marker off', marker: { ...ACTIVE(), off: true } },
    { name: 'non-web marker', marker: { ...ACTIVE(), web: false, platform: 'non-web' } },
    { name: 'env switch', marker: ACTIVE(), env: mcEnv.envPair('FIRST_BUILD', '0') },
    { name: 'worker', marker: ACTIVE(), env: mcEnv.envPair('ACTOR_KIND', 'dispatched_worker') },
    { name: 'manifest switch', marker: ACTIVE(), manifest: { mc: { firstBuild: false } } },
  ];
  for (const c of cases) {
    const root = project(c.marker);
    if (c.manifest) fs.writeFileSync(path.join(root, '.claude', 'manifest.json'), JSON.stringify(c.manifest));
    const w = run(root, write(root, 'src/app/page.tsx'), c.env || {});
    assert.strictEqual(w.status, 0, `${c.name}: write-time guard must be silent`);
    assert.strictEqual(w.stderr, '', `${c.name}: no message`);
    const m = readMarker(root);
    m.lastScreenWriteAt = new Date().toISOString();
    writeMarker(root, m);
    assert.strictEqual(run(root, stop(root), c.env || {}).status, 0, `${c.name}: Stop guard must be silent`);
  }
});

test('silent after the rendered check is on record', () => {
  const root = project({ ...ACTIVE(), lastScreenWriteAt: new Date().toISOString() });
  put(root, CHECK_RECORD, '{}');
  assert.strictEqual(run(root, write(root, 'src/app/page.tsx')).status, 0);
  assert.strictEqual(run(root, stop(root)).status, 0);
});

test('bad input never blocks: empty, not JSON, no file path, a path outside the project', () => {
  const root = project(ACTIVE());
  assert.strictEqual(run(root, '').status, 0);
  assert.strictEqual(run(root, 'not json').status, 0);
  assert.strictEqual(run(root, { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: {} }).status, 0);
  const outside = path.join(os.tmpdir(), 'fb-guard-elsewhere', 'page.tsx');
  assert.strictEqual(run(root, { ...write(root, 'x'), tool_input: { file_path: outside, content: 'x' } }).status, 0);
  assert.ok(!readMarker(root).writeGuardFiredAt, 'nothing above counts as the one refusal');
});

test('the first screen write with no design direction is refused once, naming the design step and the off line', () => {
  const root = project(ACTIVE());
  const r = run(root, write(root, 'src/app/page.tsx'));
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /node scripts\/first-build\/design\.js/);
  assert.match(r.stderr, /node scripts\/hooks\/first-build-guard\.js --off/);
  assert.ok(readMarker(root).writeGuardFiredAt, 'the refusal is recorded');
  assert.strictEqual(run(root, write(root, 'src/app/page.tsx')).status, 0);
  assert.strictEqual(run(root, write(root, 'src/components/Header.tsx', 'Edit')).status, 0);
  assert.ok(readMarker(root).lastScreenWriteAt, 'an allowed screen write is recorded');
});

test('every screen pattern is refused (fresh build each)', () => {
  for (const rel of ['src/app/page.tsx', 'app/page.jsx', 'src/App.vue', 'src/routes/+page.svelte', 'index.html', 'src/app/globals.css', 'src\\app\\pricing\\page.tsx']) {
    const root = project(ACTIVE());
    const r = run(root, write(root, rel));
    assert.strictEqual(r.status, 2, `${rel} is a screen file`);
  }
});

test('a non-screen file is never refused and never uses up the one refusal', () => {
  const root = project(ACTIVE());
  const never = [
    'src/lib/glossary.ts', 'src/app/api/terms/route.ts', 'README.md', 'package.json', 'next.config.ts',
    'tests/smoke.spec.ts', 'e2e/home.tsx', '__tests__/page.tsx', 'src/app/page.test.tsx', 'src/components/Button.spec.jsx',
    'node_modules/pkg/index.html', '.claude/notes.html', '.mc/view.html', '_mc/templates/x.tsx', 'scripts/tool.tsx',
    '_requirements/01-design-system/DIRECTION.md', '_docs/briefs/first-build.md',
  ];
  for (const rel of never) {
    const r = run(root, write(root, rel));
    assert.strictEqual(r.status, 0, `${rel} must never be refused`);
    assert.strictEqual(r.stderr, '', `${rel}: no message`);
  }
  const m = readMarker(root);
  assert.ok(!m.writeGuardFiredAt, 'no refusal was used');
  assert.ok(!m.lastScreenWriteAt, 'no screen write was recorded');
  assert.strictEqual(run(root, write(root, 'src/app/page.tsx')).status, 2, 'the first screen write is still refused');
});

test('with a design direction on file, screen writes pass and are recorded', () => {
  const root = project(ACTIVE());
  put(root, DIRECTION, 'Direction: test\n');
  const r = run(root, write(root, 'src/app/page.tsx'));
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stderr, '');
  const m = readMarker(root);
  assert.ok(m.lastScreenWriteAt);
  assert.ok(!m.writeGuardFiredAt);
});

test('Stop holds once when screens were written and no check ran, naming the check and the off line', () => {
  const root = project({ ...ACTIVE(), lastScreenWriteAt: new Date().toISOString() });
  const r = run(root, stop(root));
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /node scripts\/first-build\/check\.js/);
  assert.match(r.stderr, /node scripts\/hooks\/first-build-guard\.js --off/);
  assert.ok(readMarker(root).stopGuardFiredAt);
  assert.strictEqual(run(root, stop(root)).status, 0, 'never a second time');
});

test('Stop is silent with stop_hook_active, and that does not use up its one hold', () => {
  const root = project({ ...ACTIVE(), lastScreenWriteAt: new Date().toISOString() });
  assert.strictEqual(run(root, stop(root, true)).status, 0);
  assert.ok(!readMarker(root).stopGuardFiredAt);
});

test('Stop is silent when no screen was written', () => {
  const root = project(ACTIVE());
  assert.strictEqual(run(root, stop(root)).status, 0);
});

test('--off writes off into the marker; both guards are then silent', () => {
  const root = project(ACTIVE());
  const r = run(root, undefined, {}, ['--off']);
  assert.strictEqual(r.status, 0);
  assert.strictEqual(readMarker(root).off, true);
  assert.strictEqual(run(root, write(root, 'src/app/page.tsx')).status, 0);
  const m = readMarker(root);
  m.lastScreenWriteAt = new Date().toISOString();
  writeMarker(root, m);
  assert.strictEqual(run(root, stop(root)).status, 0);
});
