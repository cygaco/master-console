'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const app = require('./app.js');
const fixture = require('./record.fixture');

const { srcDir, recordRoot } = fixture.templateSource();
const scaffoldApp = (opts) => app.scaffoldApp({ srcDir, recordRoot, ...opts });

function target() {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scaffold-base-')), 'product');
  fs.mkdirSync(root, { recursive: true });
  return root;
}
function listAll(root) {
  const out = [];
  const walk = (d) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); else out.push(path.relative(root, p).split(path.sep).join('/')); } };
  walk(root);
  return out.sort();
}
const read = (root, rel) => fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');

const MUST = [
  'package.json', 'tsconfig.json', 'next.config.ts', 'postcss.config.mjs', 'components.json', 'playwright.config.ts', 'DESIGN_SYSTEM.md',
  'src/app/globals.css', 'src/app/layout.tsx', 'src/app/page.tsx', 'src/app/not-found.tsx',
  'src/components/ui/button.tsx', 'src/components/ui/card.tsx', 'src/components/ui/dialog.tsx', 'src/components/ui/input.tsx', 'src/components/ui/label.tsx', 'src/components/ui/textarea.tsx',
  'src/lib/utils.ts', 'tests/smoke.spec.ts',
];
const NEVER = [/^src\/lib\/supabase\//, /^src\/app\/admin\//, /^src\/app\/auth\//, /^src\/app\/account\//, /^src\/components\/composer\//, /^src\/hooks\//, /^src\/lib\/composer\//, /^src\/lib\/readiness\//, /^src\/lib\/admin\//, /^src\/middleware\.ts$/, /^supabase\//, /^scripts\/(?!(check|report-card)\.mjs$)/, /^tests\/composer\.spec\.ts$/, /^tests\/unit\//];

test('base profile: writes the visual floor and nothing of the sign-in, admin or voice parts', () => {
  const root = target();
  const r = scaffoldApp({ repoRoot: root, slug: 'lexbox', install: false, profile: 'base', log: () => {} });
  assert.strictEqual(r.ok, true, r.error);
  const files = listAll(root);
  for (const f of MUST) assert.ok(files.includes(f), `base profile writes ${f}`);
  for (const f of files) for (const re of NEVER) assert.ok(!re.test(f), `base profile must not write ${f}`);
  const pkg = JSON.parse(read(root, 'package.json'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const d of Object.keys(deps)) assert.ok(!/supabase|^pg$/.test(d), `no ${d} in the base profile`);
  for (const [k, v] of Object.entries(pkg.scripts)) assert.ok(!/auth|supabase|hardblock/.test(k + ' ' + v), `no script ${k} reaching a left-out part`);
  assert.strictEqual(pkg.scripts.build, 'next build');
  assert.ok(pkg.scripts.test, 'a test script');
});

test('base profile: every import of every written file stays inside the profile', () => {
  const root = target();
  scaffoldApp({ repoRoot: root, slug: 'lexbox', install: false, profile: 'base', log: () => {} });
  const files = listAll(root);
  const have = new Set(files);
  const exts = ['', '.ts', '.tsx', '.js', '.mjs', '.css', '/index.ts', '/index.tsx'];
  const bad = [];
  for (const f of files.filter((x) => /\.(tsx?|mjs|js)$/.test(x))) {
    const text = read(root, f);
    const re = /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)/g;
    let m;
    while ((m = re.exec(text))) {
      const spec = m[1] || m[2] || m[3];
      let base = null;
      if (spec.startsWith('@/')) base = 'src/' + spec.slice(2);
      else if (spec.startsWith('.')) base = path.posix.normalize(path.posix.join(path.posix.dirname(f), spec));
      else continue;
      if (!exts.some((e) => have.has(base + e))) bad.push(`${f} imports ${spec}`);
    }
  }
  assert.deepStrictEqual(bad, [], 'imports that reach a file the profile left out');
});

test('base profile: our own visual values (F-B)', () => {
  const root = target();
  scaffoldApp({ repoRoot: root, slug: 'lexbox', install: false, profile: 'base', log: () => {} });
  const css = read(root, 'src/app/globals.css');
  assert.match(css, /--brand\s*:/);
  assert.match(css, /--primary\s*:[^;]*var\(--brand\)/);
  assert.match(css, /--font-sans\s*:/);
  for (const w of ['80rem', '48rem', '28rem']) assert.ok(css.includes(w), `width token ${w}`);
  assert.doesNotMatch(read(root, 'src/app/page.tsx'), /max-w-2xl/);
  assert.match(read(root, 'DESIGN_SYSTEM.md'), /^#+\s*Layout and type/m);
  const pw = read(root, 'playwright.config.ts');
  assert.match(pw, /tablet/i);
  assert.match(pw, /msedge|chrome/);
  assert.match(read(root, 'next.config.ts'), /poweredByHeader:\s*false/);
  assert.match(read(root, 'next.config.ts'), /X-Frame-Options/);
});

test('base profile: a changed shipped template is refused and nothing is written into the product', () => {
  const source = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scaffold-changed-')), 'source');
  fs.cpSync(recordRoot, source, { recursive: true });
  const changedDir = path.join(source, path.relative(recordRoot, srcDir));
  const file = path.join(changedDir, 'package.json.tmpl');
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
  pkg.dependencies.pg = '0.0.0-changed';
  fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
  const root = target();
  const r = app.scaffoldApp({ repoRoot: root, slug: 'lexbox', install: false, profile: 'base', srcDir: changedDir, recordRoot: source, log: () => {} });
  assert.strictEqual(r.ok, false, 'the changed template was accepted');
  assert.match(String(r.error), /package\.json\.tmpl/);
  assert.deepStrictEqual(fs.readdirSync(root), [], 'something was written into the product');
});

test('the full profile is unchanged by default and keeps its parts', () => {
  const root = target();
  const r = scaffoldApp({ repoRoot: root, slug: 'lexbox', install: false, log: () => {} });
  assert.strictEqual(r.ok, true);
  const files = listAll(root);
  assert.ok(files.includes('src/lib/supabase/client.ts'));
  assert.ok(files.includes('src/app/admin/page.tsx'));
});

test('the CLI takes --profile base and refuses an unknown profile', () => {
  const APP = path.join(fixture.checkout(), 'scripts', 'scaffold', 'app.js');
  const root = target();
  const ok = spawnSync(process.execPath, [APP, root, '--profile', 'base', '--json'], { encoding: 'utf8' });
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.ok(fs.existsSync(path.join(root, 'src', 'app', 'page.tsx')));
  assert.ok(!fs.existsSync(path.join(root, 'src', 'lib', 'supabase')));
  const bad = spawnSync(process.execPath, [APP, target(), '--profile', 'nope'], { encoding: 'utf8' });
  assert.notStrictEqual(bad.status, 0);
});
