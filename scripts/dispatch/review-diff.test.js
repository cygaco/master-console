#!/usr/bin/env node
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { isSecretFile, isShown, isShownIn, isReviewDiff, makeReviewDiff } = require('./review-diff');
const { splitReviewPacket } = require('./review-packets');

const SCRIPT = path.join(__dirname, 'review-diff.js');
const MARK = 'madeupvalue';

const SECRET = [
  '.env', '.ENV.production', '.env.js', '.env2', '.envrc', '.env-prod', 'apps/web/.env.local', '.envs/.production/.postgres', '.env/prod.md',
  'config/prod.env', 'config/prod.env.local', 'prod.env.json', "it's/.env", 'a b/[id]/.env.local',
  'certs/server.key', 'certs/server.PEM', 'server.key.json', 'deploy/id_rsa', 'id_ecdsa', 'id_ed25519.pub',
  'aws/credentials.json', 'gcp-credentials.json', 'service-account-prod.json', 'firebase-adminsdk-x.json', 'secrets.yml', 'config/secret.toml', 'k8s/secrets/db.yaml', 'passwords.txt', 'auth.json', 'appsettings.Production.json', 'credentials.json.example',
  '.env.staging.sample', 'prod.env.template', '.env.local.example.tmpl', '.env.production.example', '.env.template', 'config/api-keys.json', 'access_keys.yaml',
  'credentials.json.tmpl.dist', 'auth.json.dist', '.envs/server.pem.example', '.envs/id_rsa.example', 'deploy/secrets.sh', 'set-password.sql', 'secrets.tf', 'prod.tfvars.json', '.env copy', '.env~',
];
const OTHER = [
  'a.p12', 'a.jks', '.npmrc', '.netrc', 'credentials', 'id_something', 'app.properties', 'my.ini', 'prod.tfvars', 'terraform.tfstate', 'dump.xml', 'users.csv',
  'server.log', 'events.jsonl', 'fix.patch', 'logo.png', 'vault.kdbx', 'noending', 'x.tmpl', 'server.key.bak', 'token.asc',
];
const SHOWN = [
  '.env.example', '.env.local.example', 'web/.env.sample',
  'src/env.ts', 'src/vite.env.ts', 'next-env.d.ts', 'src/environment.js', '.envoy/config.yaml', 'src/keys/list.ts', 'src/key.ts',
  'src/id_rsa_reader.ts', 'docs/secrets.md', 'src/credentials.ts', 'src/password-form.tsx', 'src/client.env.vue', 'package.json', 'design-tokens.json', '.github/workflows/ci.yml',
  'Dockerfile', 'Dockerfile.dev', 'LICENSE', '.gitignore', 'config.ts.tmpl', '.gitignore.tmpl', 'schema.prisma', 'a.SQL', 'scripts/deploy.sh', 'main.tf',
];

test('one list says what a review may show', () => {
  for (const f of SECRET) assert.deepEqual([isSecretFile(f), isShown(f)], [true, false], f);
  for (const f of OTHER) assert.equal(isShown(f), false, f);
  for (const f of SHOWN) assert.deepEqual([isSecretFile(f), isShown(f)], [false, true], f);
  assert.equal(isShown('apps\\web\\.env'), false, 'a Windows path');
});

function plainDiff(dir, base, head, env = process.env) {
  const settings = ['diff.external=', 'diff.noprefix=false', 'diff.relative=false', 'diff.mnemonicPrefix=false', 'core.quotePath=false'].flatMap((s) => ['-c', s]);
  const r = spawnSync('git', [...settings, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', `${base}...${head}`], { cwd: dir, env, encoding: 'latin1', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

function changesIn(diff) {
  const files = [];
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      files.push({ names: new Set(), lines: [], binary: false });
      inHunk = false;
    }
    const f = files[files.length - 1];
    if (!f) continue;
    if (line.startsWith('@@ ')) inHunk = true;
    else if (inHunk && /^[+-]/.test(line)) f.lines.push(line);
    else if (!inHunk) {
      const name = /^(?:---|\+\+\+) "?[ab]\/([^]*?)"?\t?$/.exec(line) || /^rename (?:from|to) ([^]*)$/.exec(line);
      if (name) f.names.add(name[1]);
      const both = /^diff --git a\/([^]*) b\/\1$/.exec(line);
      if (both) f.names.add(both[1]);
      const binary = /^Binary files (?:a\/([^]*?)|\/dev\/null) and (?:b\/([^]*)|\/dev\/null) differ$/.exec(line);
      if (binary) {
        f.binary = true;
        for (const n of binary.slice(1)) if (n) f.names.add(n);
      }
    }
  }
  return files;
}

function notAccountedFor(plain, review) {
  const top = review.slice(0, review.search(/^diff --git /m) >>> 0);
  const leftOut = new Set([...top.matchAll(/^ {2}[AMDT] (.*) {2}\((?:the name|not a known|it looks|git reads|its bytes|only its mode)[^()]*\)$/gm)].map((m) => m[1]));
  const shown = new Map();
  for (const f of changesIn(review)) for (const n of f.names) shown.set(n, [...(shown.get(n) || []), ...f.lines]);
  const missing = [];
  for (const f of changesIn(plain)) {
    const names = [...f.names];
    if (names.some((n) => leftOut.has(n))) continue;
    const have = names.flatMap((n) => shown.get(n) || []);
    const count = new Map();
    for (const l of have) count.set(l, (count.get(l) || 0) + 1);
    const withMask = have.filter((l) => l.includes('[masked: ')).map((l) => new RegExp(`^${l.split(/\[masked: [^\]]*\]/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^]*')}$`));
    if (f.binary) missing.push(`${names.join(' -> ')}: a binary file that is not named`);
    for (const l of f.lines) {
      if (count.get(l) > 0) count.set(l, count.get(l) - 1);
      else if (!withMask.some((re) => re.test(l))) missing.push(`${names.join(' -> ')}: ${JSON.stringify(l.slice(0, 160))}`);
    }
  }
  return missing;
}

function repository(t, base) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-diff-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(dir, 'no-such-config') };
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: dir, env, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const put = (files) => {
    for (const [rel, text] of Object.entries(files)) {
      const p = path.join(dir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
    }
  };
  const commit = () => {
    git('add', '-A', '-f');
    git('commit', '-q', '-m', 'made up');
  };
  const run = (args, more = {}) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, env: { ...env, ...more.env }, input: more.input, windowsHide: true });
    if (r.status === 0 && args.includes('--base')) {
      const at = (key) => args[args.indexOf(key) + 1];
      const bytes = args.includes('--out') ? fs.readFileSync(at('--out')) : r.stdout;
      assert.deepEqual(notAccountedFor(plainDiff(dir, at('--base'), at('--head'), env), bytes.toString('latin1')), []);
    }
    return { code: r.status, out: String(r.stdout), err: String(r.stderr) };
  };
  git('init', '-q');
  put(base);
  commit();
  return { dir, git, put, commit, run };
}

const RANGE = ['--base', 'HEAD~1', '--head', 'HEAD'];
const sections = (text) => (text.match(/^diff --git .*$/gm) || []).length;

test('only known kinds are shown; every other changed file is named', (t) => {
  const r = repository(t, { 'src/app.ts': 'one\n', 'old.pem': `${MARK}\n`, 'staging.env': `A=${MARK}0\n` });
  const hidden = [...SECRET.filter((f) => f !== '.env/prod.md'), ...OTHER];
  r.put(Object.fromEntries(hidden.map((f) => [f, `KEY=${MARK}\n`])));
  r.put(Object.fromEntries(SHOWN.map((f) => [f, 'plain\n'])));
  r.put({ 'staging.env': `A=${MARK}1\n`, 'src/app.ts': 'one\ntwo\n' });
  fs.rmSync(path.join(r.dir, 'old.pem'));
  r.commit();
  const { code, out, err } = r.run(RANGE);
  assert.equal(code, 0, err);
  assert.ok(!out.includes(MARK));
  assert.ok(isReviewDiff(out));
  assert.equal(sections(out), SHOWN.length + 1);
  assert.match(out, /^\+two$/m);
  const top = out.slice(0, out.indexOf('diff --git'));
  const names = top.match(/^ {2}[AMDT] .*$/gm);
  assert.equal(names.length, hidden.length + 2);
  assert.ok(top.includes(`, ${SHOWN.length + 1} changed file(s) shown, ${hidden.length + 2} left out, 0 key-shaped string(s) masked.\n`), top);
  assert.ok(names.includes('  M staging.env  (the name says it may hold secrets)') && names.includes('  A logo.png  (not a known kind of source or text)') && names.includes("  A it's/.env  (the name says it may hold secrets)"));
  assert.ok(names.some((n) => n.startsWith('  D old.pem')));
});

test('an env file that got an ordinary name: the old name is left out, the new file is an ordinary one', (t) => {
  const lines = 'A=1\nB=2\nC=3\nD=4\n';
  const r = repository(t, { '.env.local': lines, 'src/a.ts': 'x\n' });
  r.git('mv', '.env.local', 'settings.txt');
  r.git('mv', 'src/a.ts', '.env.moved');
  r.commit();
  const { out } = r.run(RANGE);
  assert.match(out, /\n {2}D \.env\.local {2}\(.*\)\n {2}A \.env\.moved {2}\(.*\)\n/);
  assert.equal(sections(out), 2, 'settings.txt as a new file and src/a.ts as a deleted one');
  assert.ok(!out.includes('rename from'));
});

test('a Kubernetes Secret and a file git reads as binary are named, not shown', (t) => {
  const r = repository(t, { 'a.txt': 'x\n', 'deploy/was.yaml': `kind: Secret\ndata:\n  p: ${MARK}\n` });
  r.put({
    'deploy/tls.yaml': `apiVersion: v1\nkind: Secret\ntype: kubernetes.io/tls\ndata:\n  tls.key: ${MARK}\n`,
    'deploy/all.json': `{"items":[{"${K}":"Secret","data":{"p":"${MARK}"}}]}\n`,
    'deploy/was.yaml': `kind: ConfigMap\ndata: {}\n`,
    'deploy/app.yaml': 'kind: Deployment\nenvFrom: [secretRef]\n',
    'deploy/store.yaml': 'kind: SecretStore\n',
    '.github/workflows/deploy.yml': "run: |\n  echo 'kind: Secret'\n",
    'migration.sql': Buffer.from(`-- ${MARK}\n`, 'utf16le'),
    'src/hidden.ts': 'evil();\n',
    '.gitattributes': 'src/hidden.ts -diff\n',
  });
  r.commit();
  const { out } = r.run(RANGE);
  assert.ok(!out.includes(MARK));
  for (const f of ['deploy/tls.yaml', 'deploy/all.json']) assert.ok(out.includes(`\n  A ${f}  (it looks like a Kubernetes Secret)\n`), out);
  assert.ok(out.includes('\n  M deploy/was.yaml  (it looks like a Kubernetes Secret)\n'), 'it held one before');
  for (const f of ['migration.sql', 'src/hidden.ts']) assert.ok(out.includes(`\n  A ${f}  (git reads it as binary)\n`), out);
  assert.ok(out.includes('\n  A .github/workflows/deploy.yml  (it looks like a Kubernetes Secret)\n'), out);
  assert.match(out, /, 3 changed file\(s\) shown, 6 left out,/);
});

test('a Kubernetes Secret that both branches deleted since they parted stays out', (t) => {
  const r = repository(t, { 'a.txt': 'x\n', 'deploy/tls.yaml': `kind: Secret\ndata:\n  tls.key: ${MARK}\n` });
  r.git('branch', 'other');
  fs.rmSync(path.join(r.dir, 'deploy'), { recursive: true });
  r.commit();
  r.git('checkout', '-q', 'other');
  r.put({ 'b.txt': 'y\n' });
  fs.rmSync(path.join(r.dir, 'deploy'), { recursive: true });
  r.commit();
  const { code, out, err } = r.run(['--base', 'HEAD@{1}', '--head', 'HEAD']);
  assert.equal(code, 0, err);
  const main = r.git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').find((b) => b && b !== 'other');
  const both = r.run(['--base', main, '--head', 'other']);
  assert.equal(both.code, 0, both.err);
  assert.ok(!both.out.includes(MARK) && both.out.includes('\n  D deploy/tls.yaml  (it looks like a Kubernetes Secret)\n'), both.out);
});

const HIDING = {
  'a hunk line': (end) => `/* A hunk line looks like this:${end}@@ -1 +1 @@ */ go(); /*\n * the numbers are the line and the count. */\n`,
  'a file line': (end) => `/*${end}diff --git a/x b/x */ go();\n`,
  'a line about a binary file': (end) => `/* go();${end}Binary files a/x and b/x differ${end}*/ go();\n`,
};
for (const [what, text] of Object.entries(HIDING))
  test(`a changed line with another kind of line end in it is shown whole: ${what}`, (t) => {
    const r = repository(t, { 'src/a.js': 'start();\n' });
    r.put(Object.fromEntries(['\r', '\u2028', '\u2029'].map((end, i) => [`src/${i}.js`, text(end)])));
    r.commit();
    const { code, out, err } = r.run(RANGE);
    assert.equal(code, 0, err);
    assert.equal(out.split('*/ go();').length - 1, 3);
    assert.match(out, /, 3 changed file\(s\) shown, 0 left out,/);
  });

test('planted: a review diff that loses, changes or hides a line is found', () => {
  const head = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1,2 @@\n';
  const plain = `${head}-one();\n+two();\n+const k = "abc";\n`;
  assert.deepEqual(notAccountedFor(plain, plain), []);
  assert.deepEqual(notAccountedFor(plain, plain.replace('"abc"', '"[masked: a value]"')), []);
  for (const bad of [plain.replace('+two();\n', ''), plain.replace('two();', 'three();'), plain.replace('-one();', ' one();'), '']) assert.ok(notAccountedFor(plain, bad).length > 0, bad);
  assert.deepEqual(notAccountedFor(plain, 'x\n  M a.js  (the name says it may hold secrets)\n\n'), []);
  assert.equal(notAccountedFor(plain, 'x\n  M b.js  (the name says it may hold secrets)\n\n').length, 3);
  assert.equal(notAccountedFor('diff --git a/x.bin b/x.bin\nnew file mode 100644\nBinary files /dev/null and b/x.bin differ\n', 'x\n').length, 1);
});

test('every changed line of real commits of this repository is accounted for', (t) => {
  const at = (rev) => spawnSync('git', ['rev-parse', '--verify', `${rev}^{commit}`], { cwd: __dirname, encoding: 'utf8', windowsHide: true });
  const base = ['HEAD~12', 'HEAD~4', 'HEAD~1'].find((rev) => at(rev).status === 0);
  if (!base) return t.skip('no earlier commit here');
  const root = path.join(__dirname, '..', '..');
  const r = spawnSync(process.execPath, [SCRIPT, '--base', base, '--head', 'HEAD', '--root', root], { encoding: 'latin1', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(notAccountedFor(plainDiff(root, base, 'HEAD'), r.stdout).slice(0, 5), []);
});

const K = 'ki' + 'nd';
const KIND_FORMS = [
  `${K}: Secret`, `${K}:\n  Secret`, `${K}: # which\n  Secret`, `${K}: >-\n  Secret`, `${K}: !!str Secret`, `${K}: &k Secret`, `"${K}": "Secret"`, `? ${K}\n: Secret`, `${K}: SecretList`,
  `? ${K} # object type\n: !!str Secret`, `? !!str ${K}\n\n: Secret`, `? ${K}\n: !!str Secret`, `${K}:\n  !!str Secret`, `${K}: &k\n  Secret`, `${K}: ! 'Secret'`,
];
const manifest = (kind) => `apiVersion: v1\n${kind}\nmetadata: {name: db}\nstringData:\n  p: ${MARK}\n`;
const FIRST = manifest(`${K}: Secret`).replace('apiVersion: v1\n', '');
const SECRET_FILES = {
  ...Object.fromEntries(KIND_FORMS.map((f, i) => [`deploy/${i}.yaml`, manifest(f)])),
  ...Object.fromEntries(KIND_FORMS.map((f, i) => [`deploy/crlf-${i}.yaml`, manifest(f).replace(/\n/g, '\r\n')])),
  'deploy/db.txt': manifest(`${K}: Secret`),
  'deploy/comment.txt': manifest(`? ${K} # object type\n: !!str Secret`),
  'docs/how.md': `# How\n\n${manifest(`${K}: Secret`)}`,
  'deploy/apply.sh': `kubectl apply -f - <<EOF\n${manifest(`${K}: Secret`)}EOF\n`,
  'deploy/mark.yaml': `\ufeff${FIRST}`,
  'deploy/mark.txt': `\ufeff${FIRST}`,
  'deploy/x.json': `{"${K}":\n"Secret","data":{"p":"${MARK}"}}\n`,
  'deploy/y.jsonc': `{"${K}":"Secret","data":{"p":"${MARK}"}}\n`,
  'deploy/z.yaml.example.tmpl': FIRST,
};
const NO_SECRET = { 'deploy/app.yaml': `${K}: Deployment\nspec:\n  secretName: x\n`, 'api.yaml': `${K}:\n  type: string\n`, 'notes.txt': 'A Secret is a kind of thing.\n' };

test('a Kubernetes Secret is known however its kind is written, and colours in the git settings change nothing', (t) => {
  const r = repository(t, { 'a.txt': 'x\n' });
  r.git('config', 'color.ui', 'always');
  r.git('config', 'color.grep', 'always');
  r.put({ ...SECRET_FILES, ...NO_SECRET });
  r.commit();
  const { code, out, err } = r.run(RANGE);
  assert.equal(code, 0, err);
  const named = [...out.matchAll(/^ {2}A (.*) {2}\(it looks like a Kubernetes Secret\)$/gm)].map((m) => m[1]);
  assert.deepEqual(named.sort(), Object.keys(SECRET_FILES).sort());
  assert.ok(!out.includes(MARK), out);
  assert.match(out, new RegExp(`, ${Object.keys(NO_SECRET).length} changed file\\(s\\) shown,`));
});

test('a file on disk that looks like a Kubernetes Secret is not shown either', (t) => {
  const r = repository(t, { 'a.txt': 'x\n' });
  r.put({ ...SECRET_FILES, ...NO_SECRET, '.env': 'A=1\n', 'wide.yaml': Buffer.from(`\ufeff${FIRST}`, 'utf16le') });
  assert.deepEqual([...Object.keys(SECRET_FILES), 'wide.yaml'].filter((f) => isShownIn(r.dir, f)), []);
  assert.deepEqual(['a.txt', ...Object.keys(NO_SECRET), 'gone.yaml'].filter((f) => !isShownIn(r.dir, f)), []);
  assert.deepEqual(['.env', 'x.png', 'deploy'].filter((f) => isShownIn(r.dir, f)), []);
  assert.equal(isShownIn(r.dir, path.join(r.dir, 'deploy', 'db.txt')), false, 'a whole path');
});

test('a file whose bytes are not UTF-8 is named, not shown with other letters', (t) => {
  const cafe = (byte) => Buffer.concat([Buffer.from('caf'), Buffer.from([byte]), Buffer.from('\n')]);
  const r = repository(t, { 'was.txt': cafe(0xe9), 'plain.txt': 'one\n' });
  r.put({ 'was.txt': cafe(0xe8), 'new.txt': cafe(0xe9), 'plain.txt': 'caf\u00e9 \u{1f600}\n' });
  r.commit();
  const { code, out, err } = r.run(RANGE);
  assert.equal(code, 0, err);
  for (const f of ['A new.txt', 'M was.txt']) assert.ok(out.includes(`\n  ${f}  (its bytes are not UTF-8 text)\n`), out);
  assert.ok(out.includes('\n+caf\u00e9 \u{1f600}\n') && !out.includes('\ufffd'));
});

test('a setting that makes git show less than the whole file is refused', (t) => {
  const r = repository(t, { 'db.yaml': FIRST });
  r.put({ 'db.yaml': FIRST.replace(MARK, `${MARK}2`) });
  r.commit();
  const { code, out, err } = r.run(RANGE, { env: { GIT_DIFF_OPTS: '--unified=0' } });
  assert.deepEqual([code, out], [1, '']);
  assert.match(err, /unset GIT_DIFF_OPTS/);
});

test('a file of which only the mode changed is named: its text is not in the diff', (t) => {
  const r = repository(t, { 'db.yaml': FIRST, 'run.sh': 'go\n' });
  r.git('update-index', '--chmod=+x', 'db.yaml', 'run.sh');
  r.git('commit', '-q', '-m', 'mode');
  const { code, out, err } = r.run(RANGE);
  assert.equal(code, 0, err);
  for (const f of ['db.yaml', 'run.sh']) assert.ok(out.includes(`\n  M ${f}  (only its mode changed; its text was not looked at)\n`), out);
  assert.equal(sections(out), 0);
});

test('a git that was stopped is an error, not an empty answer', () => {
  const git = (args) => (args.includes('--name-status') ? { exit: 0, stdout: 'A\0a.yaml\0', stderr: '', failed: null } : { exit: null, stdout: '', stderr: '', failed: null });
  assert.match(makeReviewDiff({ base: 'a'.repeat(40), head: 'a'.repeat(40), git }).error, /FAILED: it was stopped/);
});

test('the text git repeats behind the line numbers is dropped', (t) => {
  const lines = (last) => `const opened = 1;\n${'\n  // a line\n'.repeat(8)}  ${last}\n`;
  const r = repository(t, { 'a.ts': lines('one') });
  r.put({ 'a.ts': lines('two') });
  r.commit();
  assert.ok(r.git('diff', 'HEAD~1', 'HEAD').includes('@@ const opened'), 'git does repeat it');
  const { out } = r.run(RANGE);
  assert.match(out, /^@@ -\d+,\d+ \+\d+,\d+ @@$/m);
  assert.ok(!out.includes('const opened'));
});

test('the text is whole and unchanged, or it is not taken for a review diff', (t) => {
  const r = repository(t, { 'a.txt': 'x\n' });
  r.put({ 'a.txt': 'y\n' });
  r.commit();
  const { out } = r.run(RANGE);
  assert.equal(isReviewDiff(out), true);
  for (const bad of [out.slice(0, -5), out.replace('+y', '+z'), out.split('\n')[0], '', 'diff --git a/a b/a\n']) assert.equal(isReviewDiff(bad), false);
  assert.ok(out.includes(`${r.git('rev-parse', 'HEAD~1').trim()}...${r.git('rev-parse', 'HEAD').trim()}`));
});

test('a folder that became a file does not bring its old secrets along', (t) => {
  const r = repository(t, { 'conf.md/.env': `A=${MARK}\n`, 'conf.md/a.txt': 'plain\n' });
  fs.rmSync(path.join(r.dir, 'conf.md'), { recursive: true });
  r.put({ 'conf.md': 'x\n' });
  r.commit();
  const { code, out, err } = r.run(RANGE);
  assert.equal(code, 0, err);
  assert.ok(!out.includes(MARK));
  assert.equal(sections(out), 2);
});

test('a file that became a folder does not bring a left-out file along', (t) => {
  const r = repository(t, { 'conf.md': 'x\n' });
  fs.rmSync(path.join(r.dir, 'conf.md'));
  r.put({ 'conf.md/.env': `A=${MARK}\n`, 'conf.md/a.txt': 'plain\n' });
  r.commit();
  const { code, out, err } = r.run(RANGE);
  assert.equal(code, 0, err);
  assert.ok(!out.includes(MARK));
  assert.equal(sections(out), 2);
});

test('the whole repository is compared, also from a subfolder, and git settings cannot change what is shown', (t) => {
  const r = repository(t, { 'apps/web/a.ts': 'x\n', 'packages/b.ts': 'x\n', '.gitattributes': '*.sealed.txt diff=show\n' });
  r.git('config', 'diff.show.textconv', 'node -e "console.log(\'converted\')"');
  r.git('config', 'diff.noprefix', 'true');
  r.git('config', 'diff.renames', 'copies');
  r.git('config', 'diff.relative', 'true');
  r.git('config', 'diff.external', 'node -e "console.log(1)"');
  r.put({ 'apps/web/a.ts': 'x\ny\n', 'packages/b.ts': 'x\nz\n', 'data.sealed.txt': 'sealed\n' });
  r.commit();
  const { code, out } = r.run([...RANGE, '--root', path.join(r.dir, 'apps', 'web')]);
  assert.equal(code, 0);
  assert.equal(sections(out), 3);
  assert.match(out, /^\+z$/m);
  assert.ok(out.includes('+sealed') && !out.includes('converted'));
});

test('many long names are asked for in several calls and all are shown', (t) => {
  const r = repository(t, { 'a.txt': 'x\n' });
  const many = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`src/${'long-folder-name/'.repeat(4)}file-${i}.ts`, 'x\n']));
  r.put({ ...many, '.env': `A=${MARK}\n` });
  r.commit();
  const { code, out, err } = r.run(RANGE);
  assert.equal(code, 0, err);
  assert.equal(sections(out), 400);
  assert.ok(!out.includes(MARK));
});

test('a diff that is not complete, or cannot be made, is an error and nothing is written', (t) => {
  const r = repository(t, { 'a.txt': 'x\n' });
  r.put({ 'a.txt': 'y\n', '.env': `A=${MARK}\n` });
  r.commit();
  const out = path.join(r.dir, 'review.txt');
  const short = r.run([...RANGE, '--out', out], { env: { GIT_LITERAL_PATHSPECS: '1' } });
  assert.equal(short.code, 1);
  assert.match(short.err, /There is no diff to review/);
  assert.equal(r.run([...RANGE, '--out', out]).code, 0);
  assert.equal(r.run(['--base', 'no-such-revision', '--head', 'HEAD', '--out', out]).code, 1);
  assert.ok(!fs.existsSync(out));
  r.put({ 'mine.txt': 'my notes\n' });
  assert.equal(r.run(['--base', 'no-such-revision', '--head', 'HEAD', '--out', path.join(r.dir, 'mine.txt')]).code, 1);
  assert.equal(fs.readFileSync(path.join(r.dir, 'mine.txt'), 'utf8'), 'my notes\n');
  const bad = r.run(['--base', 'no-such-revision', '--head', 'HEAD', '--out', out]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /^git diff no-such-revision\.\.\.HEAD FAILED: exit code 128\. There is no diff to review\./);
  assert.equal(short.out + bad.out, '');
  assert.ok(!fs.existsSync(out));
  for (const args of [[], ['--base', 'HEAD'], ['--base', '--output=x', '--head', 'HEAD'], ['--head', 'HEAD', '--base'], [...RANGE, '--all', '1']]) assert.equal(r.run(args).code, 2, args.join(' '));

  assert.equal(r.run([...RANGE, '--out', out]).code, 0);
  assert.ok(isReviewDiff(fs.readFileSync(out, 'utf8')));
  const nowhere = r.run([...RANGE, '--out', path.join(r.dir, 'no-folder', 'x.txt')]);
  assert.equal(nowhere.code, 1);
  assert.match(nowhere.err, /could not be written \(ENOENT\)/);
  assert.deepEqual(fs.readdirSync(r.dir).filter((f) => f.endsWith('.tmp')), []);
});

test('a file that waits under the temporary name is not written through', (t) => {
  const r = repository(t, { 'a.txt': 'x\n' });
  r.put({ 'a.txt': 'y\n' });
  r.commit();
  const out = path.join(r.dir, 'review.txt');
  const known = path.join(r.dir, 'known.cjs');
  r.put({ 'known.cjs': "require('crypto').randomBytes = (n) => Buffer.alloc(n, 1);\n", 'notes.txt': 'my notes\n' });
  fs.linkSync(path.join(r.dir, 'notes.txt'), `${out}.${'01'.repeat(8)}.tmp`);
  const made = r.run([...RANGE, '--out', out], { env: { NODE_OPTIONS: `--require ${JSON.stringify(known.replace(/\\/g, '/'))}` } });
  assert.equal(made.code, 1, made.err);
  assert.match(made.err, /could not be written \(EEXIST\)/);
  assert.equal(fs.readFileSync(path.join(r.dir, 'notes.txt'), 'utf8'), 'my notes\n');
  assert.ok(fs.existsSync(`${out}.${'01'.repeat(8)}.tmp`), 'what was there before stays');
  assert.ok(!fs.existsSync(out));
});

const ID = 'a'.repeat(40);

test('an unreadable list of changed files is an error', () => {
  for (const stdout of ['M\0a.txt', 'R100\0a\0b\0', 'M\0\0', 'M\0a\0M\0'])
    assert.equal(makeReviewDiff({ base: ID, head: ID, git: () => ({ exit: 0, stdout, stderr: '', failed: null }) }).ok, false, JSON.stringify(stdout));
});

test('a file name cannot add a line of its own to the top', () => {
  const git = (args) => ({ exit: 0, stdout: args.includes('--name-status') ? 'A\0x\n\u2028second line/.env\0' : '', stderr: '', failed: null });
  const { text } = makeReviewDiff({ base: ID, head: ID, git });
  assert.ok(text.includes('\n  A x??second line/.env  (the name'));
  assert.ok(text.endsWith('\n\n(the diff is empty)\n'));
});

test('--names keeps only files a review may show, and says which it dropped', (t) => {
  const r = repository(t, { 'a.txt': 'x\n' });
  const { code, out, err } = r.run(['--names'], { input: [...SECRET, ...SHOWN, ...OTHER, 'src/ai/x,y.ts', ''].join('\n') });
  assert.equal(code, 0);
  assert.equal(out, SHOWN.map((f) => `${f}\n`).join(''));
  r.put({ 'src/ai/tls.yaml': FIRST, 'src/ai/app.yaml': `${K}: Deployment\n` });
  assert.equal(r.run(['--names'], { input: 'src/ai/tls.yaml\nsrc/ai/app.yaml\n' }).out, 'src/ai/app.yaml\n');
  assert.ok(err.startsWith(`review-diff: ${SECRET.length + OTHER.length + 1} name(s) left out of the list:\n  .env\n`) && err.includes('\n  src/ai/x,y.ts\n'));
});

const run = (n, from = 'aB3dE5fG7h') => from.repeat(Math.ceil(n / 10)).slice(0, n);

test('a key in a shown file is masked in the finished diff, and the top says so', (t) => {
  const r = repository(t, { 'src/a.ts': 'x\n' });
  const key = ['sk', 'live', run(24)].join('_');
  r.put({ 'src/a.ts': `x\nconst stripe = new Stripe("${key}");\n` });
  r.commit();
  const { out } = r.run(RANGE);
  assert.ok(!out.includes(key));
  assert.match(out, /1 key-shaped string\(s\) masked\.\nsha256 .*\nWhere the text says "\[masked: \.\.\.\]"/);
  assert.match(out, /^\+const stripe = new Stripe\("\[masked: an API key that starts with sk_live_\]"\);$/m);
});

test('the top lines survive a split into packets', (t) => {
  const r = repository(t, { 'a.txt': 'x\n' });
  r.put({ '.env': `A=${MARK}\n`, 'b.txt': `${'line of text\n'.repeat(4000)}` });
  r.commit();
  const split = splitReviewPacket({ header: 'Review our own code.\n', change: r.run(RANGE).out });
  assert.ok(split.ok, split.reason);
  assert.ok(split.packets.length > 1);
  assert.ok(split.packets[0].includes('\n  A .env  (the name'));
});
