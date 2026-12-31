#!/usr/bin/env node
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { namesIn, collect, report } = require('./public-env-names');

const SCRIPT = path.join(__dirname, 'public-env-names.js');
const MARK = 'madeupvalue';

function project(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'public-env-names-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  return dir;
}

function run(...args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.error, undefined);
  return { code: r.status, all: r.stdout + r.stderr };
}

const names = (text) => namesIn(text).map((n) => n.name);

test('the names come out with file and line, and no value does', (t) => {
  const dir = project(t, {
    '.env': `# a comment\nDATABASE_URL=postgres://u:${MARK}@h/db\nNEXT_PUBLIC_STRIPE_SECRET=${MARK}1\n`,
    '.env.production.local': `export NEXT_PUBLIC_API_TOKEN="${MARK}2" # ${MARK}3\r\nNEXT_PUBLIC_APP_NAME=${MARK}4\r\n`,
    'apps/web/.env.local': `\uFEFFNEXT_PUBLIC_MAP_KEY = '${MARK}5'\n`,
    'src/config.ts': `NEXT_PUBLIC_IN_SOURCE_KEY=${MARK}6\n`,
    'node_modules/x/.env': `NEXT_PUBLIC_SKIPPED_KEY=${MARK}7\n`,
  });
  const r = run('--root', dir);
  assert.equal(r.code, 0, r.all);
  assert.equal(
    r.all,
    "NEXT_PUBLIC_ names with SECRET, KEY or TOKEN in this project's env files (names only, no values): 3\n" +
      '  .env:3 NEXT_PUBLIC_STRIPE_SECRET\n' +
      '  .env.production.local:1 NEXT_PUBLIC_API_TOKEN\n' +
      '  apps/web/.env.local:1 NEXT_PUBLIC_MAP_KEY\n' +
      'env files read: 3\n',
  );
  assert.ok(!r.all.includes(MARK));
});

test('a value that looks like a name is not printed', () => {
  for (const q of ['"', "'", '`'])
    assert.deepEqual(names(`BLOCK=${q}first\nNEXT_PUBLIC_${MARK}_KEY=x\nNEXT_PUBLIC_VALUE_KEY=x\nlast${q}\nNEXT_PUBLIC_REAL_KEY=1`), ['NEXT_PUBLIC_REAL_KEY'], q);
  assert.deepEqual(names(`A="{\\"k\\":\\"v\\"}" # it's fine\nB=1 # don't\nNEXT_PUBLIC_REAL_KEY=1`), ['NEXT_PUBLIC_REAL_KEY']);
  assert.deepEqual(names('A=${B}/x\nC="${B:-one}/y"\nD= # it\'s empty\nNEXT_PUBLIC_REAL_KEY=1'), ['NEXT_PUBLIC_REAL_KEY']);
  const odd = names(`NEXT_PUBLIC_KEY_${MARK}=1\nNEXT_PUBLIC_KEY${'A'.repeat(90)}=1`);
  assert.equal(odd.length, 2);
  for (const n of odd) assert.equal(n, '(a NEXT_PUBLIC_ name with unusual characters, not shown)');
  assert.deepEqual(names(`X=NEXT_PUBLIC_API_KEY=${MARK}\n# NEXT_PUBLIC_OLD_KEY=${MARK}`), []);
});

test('after a place that can be read in two ways, names are reported by line and not shown', () => {
  const unclear = {
    'a quote that never closes': 'A="open',
    'a value that ends in one backslash, double quotes': 'DIR="C:\\app\\"',
    'a value that ends in two backslashes, double quotes': 'DIR="C:\\\\app\\\\"',
    'a value that ends in a backslash, single quotes': "DIR='C:\\app\\'",
    'a value that ends in a backslash, backticks': 'DIR=`C:\\app\\`',
    'a value with an escaped quote that stays open': 'A="one \\" two',
    'text after the closing quote': 'A="one"\'two',
    'a quote inside a bare value': 'A=one"two',
    'a backslash at the end of a bare value': 'A=one\\',
    'a line separator in the opening line': 'A="one\u2028',
    'a paragraph separator in the opening line': 'A="one\u2029',
    'a control character': 'A="one\u000b',
    'a quoted value that starts on the next line': 'A=\n"first',
    'a line that is no assignment': '-----BEGIN',
    'a shell heredoc': 'A=$(cat <<EOF',
    'a shell heredoc without brackets': 'read -r A <<EOF',
    'a shell heredoc in quotes': 'A="$(cat <<EOF',
    'a shell heredoc on a later line of a quoted value': "A=\"start\n$(cat <<'EOF'\n\"",
    'a shell heredoc whose signs stand on two lines': "A=\"start $\\\n(cat <\\\n<'EOF'\n\"",
    'a shell default that opens a quote of its own': 'A="${B:-"',
    'a shell default that goes on below': 'A=${B:-first',
    'a shell default that goes on below, in quotes': 'A="${B:-first',
    'a shell default with a value in quotes': 'A="${B:-\'x\'}"',
    'a value that starts with #': 'A=#x <<EOF',
    'a no-break space before #': 'A=abc\u00a0#"x',
    'a wide space after a closing quote': 'A="abc"\u3000#"x',
    'a byte order mark inside': 'A=abc\ufeff#"x',
    "a list's place in a second assignment": 'A=1 B[\nC=x #]="first',
    'an opening sign inside a default': 'A=${B:-<(}',
    "a shell's old sum": 'A=$[1+',
    "a shell's old sum in quotes": 'A="$[1+"',
    'a shell array': 'A=(',
    'a carriage return in a comment': 'A="1" # note\rtwo',
    'a YAML block': 'A: |',
    'a YAML value': 'A: one',
    'a bare value with a backslash before a quote': 'A=foo\\"bar"',
    'a bare value with two kinds of quotes': 'A=foo"bar\'baz"qux\'',
    'a # right behind the closing quote': 'A="foo"#bar"',
    'a lone carriage return': 'A=one\rtwo',
    'a name without its equals sign': 'A',
  };
  for (const [what, first] of Object.entries(unclear)) {
    for (const last of ['', '\n# "', "\n# '", '\n# `']) {
      const got = namesIn(`NEXT_PUBLIC_BEFORE_KEY=1\n${first}\nNEXT_PUBLIC_MADEUPVALUE_KEY=x${last}`);
      if (what === 'a quote that never closes' && last === '\n# "') continue;
      assert.equal(got.length, 2, what);
      assert.equal(got[0].name, 'NEXT_PUBLIC_BEFORE_KEY', what);
      assert.equal(got[1].line, 2 + first.split('\n').length, what);
      assert.equal(got[1].name, '(a possible NEXT_PUBLIC_ name at or after an unclear line, not shown)', what);
    }
  }
});

test('a comment right behind a byte order mark is no comment for a shell', () => {
  assert.deepEqual(names('\ufeff# x; A="first\nNEXT_PUBLIC_A_KEY=second"'), ['(a possible NEXT_PUBLIC_ name at or after an unclear line, not shown)']);
});

test('a name that only a loose reading finds is reported by its line', () => {
  for (const text of ['NEXT_PUBLIC_A_KEY\n=1', '# old\u2028NEXT_PUBLIC_A_KEY=1', '` \u2028NEXT_PUBLIC_A_KEY=1', 'export\nNEXT_PUBLIC_A_KEY=1'])
    assert.deepEqual(names(text), ['(a possible NEXT_PUBLIC_ name at or after an unclear line, not shown)'], JSON.stringify(text));
});

test('one long line of quotes and backslashes is read quickly', () => {
  const started = Date.now();
  namesIn(`A="${'\\"x'.repeat(300000)}`);
  namesIn(`A="${'\\'.repeat(1000000)}`);
  namesIn('a'.repeat(1000000));
  namesIn('NEXT_PUBLIC_'.repeat(80000));
  namesIn(`NEXT_PUBLIC_A_KEY==${' '.repeat(150000)}x`);
  namesIn(`A="${'${'.repeat(300000)}`);
  assert.ok(Date.now() - started < 5000);
});

test('no link is followed: it is named as not read', (t) => {
  const outside = project(t, { 'other.env': `NEXT_PUBLIC_OUTSIDE_KEY=${MARK}`, 'far/.env': `NEXT_PUBLIC_FAR_KEY=${MARK}` });
  const dir = project(t, { '.env': 'NEXT_PUBLIC_REAL_KEY=1' });
  fs.symlinkSync(path.join(outside, 'far'), path.join(dir, 'linked'), 'junction');
  const link = { name: '.env.local', isDirectory: () => false, isSymbolicLink: () => true };
  const io = { ...fs, readdirSync: (p, o) => (p === dir ? [...fs.readdirSync(p, o), link] : fs.readdirSync(p, o)) };
  assert.deepEqual(collect(dir, io), {
    names: [{ file: '.env', line: 1, name: 'NEXT_PUBLIC_REAL_KEY' }],
    read: 1,
    failed: ['linked/: is a linked folder, not entered', '.env.local: is a link, not followed'].sort(),
  });
});

test('a folder that became a link after it was listed is not read through', (t) => {
  const outside = project(t, { '.env': `NEXT_PUBLIC_OUTSIDE_KEY=${MARK}` });
  const dir = project(t, { 'readme.md': 'x' });
  fs.symlinkSync(outside, path.join(dir, 'sub'), 'junction');
  const listed = { name: 'sub', isDirectory: () => true, isSymbolicLink: () => false };
  const io = { ...fs, readdirSync: (p, o) => (p === dir ? [listed] : fs.readdirSync(p, o)) };
  assert.deepEqual(collect(dir, io), { names: [], read: 0, failed: ['sub/.env: is reached through a link, not read'] });
});

test('every file whose name starts with .env is read, in a folder of such a name too', (t) => {
  const dir = project(t, { '.envrc': 'export NEXT_PUBLIC_A_KEY=1', '.env-prod': 'NEXT_PUBLIC_B_KEY=1', '.env/x/.env': 'NEXT_PUBLIC_C_KEY=1' });
  assert.deepEqual(collect(dir).names.map((n) => n.name).sort(), ['NEXT_PUBLIC_A_KEY', 'NEXT_PUBLIC_B_KEY', 'NEXT_PUBLIC_C_KEY']);
});

test('a value typed onto the name is not shown', (t) => {
  const typed = 'NEXT_PUBLIC_TOTP_SECRETMADEUPVALUE';
  const dir = project(t, { '.env': `${typed}======\n${typed}=\n${typed}= # note\n${typed}=""\n`, '.env.example': 'NEXT_PUBLIC_A_KEY=\n' });
  const r = run('--root', dir);
  assert.ok(!r.all.includes('MADEUPVALUE'));
  assert.equal(r.all.split('(a NEXT_PUBLIC_ name without a value, not shown)').length, 5);
  assert.match(r.all, /\.env\.example:1 NEXT_PUBLIC_A_KEY\n/);
});

test('a path cannot carry spaces into the output', (t) => {
  const dir = project(t, { 'a folder with spaces in its name/.env': 'NEXT_PUBLIC_A_KEY=1', 'app/(shop)/[id]/.env': 'NEXT_PUBLIC_B_KEY=1' });
  assert.match(run('--root', dir).all, /: 2\n {2}\(a path with unusual characters, not shown\):1 NEXT_PUBLIC_A_KEY\n {2}app\/\(shop\)\/\[id\]\/\.env:1 NEXT_PUBLIC_B_KEY\n/);
});

test('a file or folder that cannot be read gives a fixed sentence without its content', (t) => {
  const dir = project(t, { '.env': `NEXT_PUBLIC_A_KEY=${MARK}`, '.env.local': 'NEXT_PUBLIC_B_KEY=1', 'locked/.env': `NEXT_PUBLIC_C_KEY=${MARK}` });
  const refuse = () => {
    throw new Error(`EACCES: the file says NEXT_PUBLIC_A_KEY=${MARK}`);
  };
  const io = {
    ...fs,
    openSync: (p, flags) => (path.basename(p) === '.env' ? refuse() : fs.openSync(p, flags)),
    readdirSync: (p, o) => (path.basename(p) === 'locked' ? refuse() : fs.readdirSync(p, o)),
  };
  const result = collect(dir, io);
  assert.deepEqual(result.failed, ['.env: could not be read', 'locked/: this folder could not be listed']);
  const text = report(result);
  assert.match(text, /\.env\.local:1 NEXT_PUBLIC_B_KEY\nenv files read: 1\nNOT read, so a name in them is not listed: 2\n/);
  assert.ok(!text.includes(MARK) && !text.includes('EACCES'));
});

test('a file that is not plain text or too large is named as not read, and the exit code says so', (t) => {
  const dir = project(t, { '.env': Buffer.from(`NEXT_PUBLIC_A_KEY=${MARK}`, 'utf16le'), '.env.local': `X=${MARK}${'x'.repeat(1024 * 1024)}` });
  const r = run('--root', dir);
  assert.equal(r.code, 1);
  assert.match(r.all, /\.env: is not plain text, not read/);
  assert.match(r.all, /\.env\.local: too large, not read/);
  assert.ok(!r.all.includes(MARK));
});

test('no env file says so, and wrong arguments are refused without being repeated', (t) => {
  const dir = project(t, { 'readme.md': 'x', '.env/pyvenv.cfg': `NEXT_PUBLIC_A_KEY=${MARK}`, 'env.txt': `NEXT_PUBLIC_A_KEY=${MARK}` });
  assert.deepEqual(run('--root', dir), {
    code: 0,
    all: "NEXT_PUBLIC_ names with SECRET, KEY or TOKEN in this project's env files (names only, no values): 0\nenv files read: 0\n",
  });
  for (const args of [[MARK], ['--root'], ['--root', path.join(dir, MARK)]]) {
    const r = run(...args);
    assert.equal(r.code, 2);
    assert.match(r.all, /^usage: /);
    assert.ok(!r.all.includes(MARK));
  }
});
