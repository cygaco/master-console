'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const mcEnv = require('./lib/mc-env');

const HOOK = path.join(__dirname, 'first-build-guard.js');

function project() {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fb-guardfix-')), 'proj');
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(root, '.mc'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'framework-installed.json'), '{}');
  fs.writeFileSync(path.join(root, '.mc', 'first-build.json'), JSON.stringify({ v: 1, startedAt: new Date().toISOString(), web: true, steps: [], off: false }));
  return root;
}
function env(root) {
  const e = { ...process.env, CLAUDE_PROJECT_DIR: root };
  mcEnv.unsetEnv('ACTOR_KIND', e);
  mcEnv.unsetEnv('FIRST_BUILD', e);
  return e;
}
const ev = (root, rel) => JSON.stringify({ hook_event_name: 'PreToolUse', cwd: root, tool_name: 'Write', tool_input: { file_path: path.join(root, rel), content: 'x' } });
function runOne(root, rel) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [HOOK], { env: env(root), cwd: root });
    c.on('close', (code) => resolve(code));
    c.stdin.end(ev(root, rel));
  });
}

test('a nested test or vendor folder is never a screen', () => {
  const root = project();
  for (const rel of ['src/__tests__/Helper.tsx', 'packages/web/node_modules/x/index.html', 'src/tests/Page.tsx', 'apps/a/e2e/home.html']) {
    const r = spawnSync(process.execPath, [HOOK], { input: ev(root, rel), encoding: 'utf8', env: env(root), cwd: root });
    assert.strictEqual(r.status, 0, rel);
    assert.strictEqual(r.stderr, '', rel);
  }
  const r = spawnSync(process.execPath, [HOOK], { input: ev(root, 'src/app/page.tsx'), encoding: 'utf8', env: env(root), cwd: root });
  assert.strictEqual(r.status, 2, 'a real screen is still refused');
});

test('two guards started together on two screens, no DIRECTION.md: exactly one refuses', async () => {
  for (let i = 0; i < 3; i++) {
    const root = project();
    const codes = await Promise.all([runOne(root, 'src/a/one.tsx'), runOne(root, 'src/b/two.tsx')]);
    assert.strictEqual(codes.filter((c) => c === 2).length, 1, `round ${i}: ${codes}`);
    assert.ok(fs.existsSync(path.join(root, '.mc', 'first-build', 'write-guard.fired')));
  }
});
