'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const app = require('./app.js');
const { srcDir, recordRoot } = require('./record.fixture').templateSource();
const scaffoldApp = (opts) => app.scaffoldApp({ srcDir, recordRoot, ...opts });

test('a src that is a junction to an outside folder: nothing is written there, the refused files are listed', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'app-links-'));
  const root = path.join(base, 'proj');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(root); fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(root, 'src'), 'junction');
  const r = scaffoldApp({ repoRoot: root, install: false, profile: 'base' });
  assert.strictEqual(r.ok, false, 'a refused destination is reported as not ok');
  assert.deepStrictEqual(fs.readdirSync(outside), [], 'nothing written outside');
  assert.ok(Array.isArray(r.refused) && r.refused.length > 0);
  const rels = r.refused.map((x) => x.rel);
  assert.ok(rels.includes('src/app/page.tsx'), rels.join(','));
  assert.ok(rels.every((f) => f.startsWith('src/')), 'only files under the link are refused');
  assert.ok(fs.existsSync(path.join(root, 'package.json')), 'the rest is still written');
});

test('a dangling file link at a destination is refused, not written through', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'app-links-'));
  const root = path.join(base, 'proj');
  fs.mkdirSync(root);
  const target = path.join(base, 'nowhere.txt');
  try { fs.symlinkSync(target, path.join(root, 'DESIGN_SYSTEM.md'), 'file'); } catch { t.skip('file symlinks need a privilege this account lacks'); return; }
  const r = scaffoldApp({ repoRoot: root, install: false, profile: 'base' });
  assert.ok(r.refused.some((x) => x.rel === 'DESIGN_SYSTEM.md'));
  assert.ok(!fs.existsSync(target));
});
