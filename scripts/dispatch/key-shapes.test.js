#!/usr/bin/env node
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { maskKeys } = require('./key-shapes');

const SCRIPT = path.join(__dirname, 'key-shapes.js');
const DASHES = '-'.repeat(5);
const PRIVATE = '[masked: a private key block]';
const NAMED = '[masked: a value with a telling name]';
const marker = (kind, end = 'BEGIN') => `${DASHES}${end} ${kind}PRIVATE KEY${DASHES}`;
const run = (n, from = 'aB3dE5fG7h') => from.repeat(Math.ceil(n / from.length)).slice(0, n);
const token = (payload) => ['ey' + 'J' + run(17), Buffer.from(JSON.stringify(payload)).toString('base64url'), run(20)].join('.');
const masked = (text) => maskKeys(text, { diff: true }).text;
const plain = (text) => maskKeys(text).text;

test('a key is masked, the words say what it was, and nothing around it goes', () => {
  const made = [
    [['sk', 'live', run(24)].join('_'), 'an API key that starts with sk_live_'],
    [['pk', 'live', run(24)].join('_'), 'an API key that starts with pk_live_'],
    [['sk', 'ant', 'api03', run(40)].join('-'), 'an API key that starts with sk-ant-'],
    [['sk', run(40)].join('-'), 'an API key that starts with sk-'],
    [`AK${'IA'}${'Q7'.repeat(8)}`, `a cloud access key id that starts with AK${'IA'}`],
    [`gh${'p'}_${run(36)}`, 'an access token that starts with ghp_'],
    [`github${'_pat'}_${run(30)}`, 'an access token that starts with github_pat_'],
    [`xo${'xb'}-${run(20)}`, 'an access token that starts with xoxb-'],
    [`AI${'za'}${run(35)}`, 'an access token that starts with AIza'],
    [`sb${'_secret'}_${run(24)}`, 'an access token that starts with sb_secret_'],
    [`S${'G'}.${run(22)}.${run(30)}`, 'an access token that starts with SG.'],
    [token({ role: 'service_role' }), 'a signed web token with the role service_role'],
    [token({ role: 'anon' }), 'a signed web token with the role anon'],
    [token({ role: 'Some other words' }), 'a signed web token'],
    [token({ sub: 1 }), 'a signed web token'],
    [`LS0tLS1C${'RUdJTi'}${run(80)}==`, 'a key or certificate in base64'],
  ];
  for (const [key, what] of made) {
    const { text, finds } = maskKeys(`+const c = new Client("${key}", { retry: 2 }); // note\n context`, { diff: true });
    assert.equal(text, `+const c = new Client("[masked: ${what}]", { retry: 2 }); // note\n context`, what);
    assert.deepEqual(finds, [{ line: 1, what }]);
    if (!what.includes('base64')) assert.equal(masked(`-${key}`), `-[masked: ${what}]`);
  }
  assert.equal(masked(`+url = "postgres://app:${run(12)}@db.internal/x"`), '+url = "postgres://app:[masked: a password in an address]@db.internal/x"');
});

test('a value with a telling name is masked, in quotes or alone on its line', () => {
  const names = ['password', 'DB_PASSWORD', 'apiKey', 'secretAccessKey', 'SECRET_KEY', 'client_secret', 'API_TOKEN', 'accessKey', 'passphrase'];
  const forms = [
    (n, v) => `+  ${n}: "${v}",`,
    (n, v) => `+  ${n}: '${v}',`,
    (n, v) => `+const ${n} = \`${v}\`;`,
    (n, v) => `+  "${n}" => "${v}",`,
    (n, v) => `+config["${n}"] = "${v}"`,
    (n, v) => `+export ${n}=${v}`,
    (n, v) => `+ENV ${n}=${v}`,
    (n, v) => `+    ${n}: ${v}  # note`,
    (n, v) => `-${n} = ${v}`,
  ];
  for (const name of names) for (const form of forms) for (const n of [12, 40, 50]) assert.equal(masked(form(name, run(n))), form(name, NAMED));
  for (const name of ['password', 'secret', 'passphrase']) assert.equal(masked(forms[0](name, 'onlyletters')), forms[0](name, NAMED));
  assert.equal(masked(`+  data: ${run(88)}==`), '+  data: [masked: a long value in base64]');
});

test('ordinary code is not masked', () => {
  for (const line of [
    '+.desk-lamp-2-column-wide { }',
    '+const url = `postgres://${user}:${password}@host`;',
    '+  password: process.env.DB_PASSWORD,',
    "+  token: 'design',",
    "+const STORAGE_KEY = 'my-app-theme';",
    '+If it did not pass `no-pause`, the token `reviewScope` stays.',
    '+  "docsToken": "paths.adminPanelRegistry",',
    "+const names = ['API_" + "TOKEN', 'SESSION_COOKIE', 'second_pass', 'third_pass'];",
    '+  ' + P + ': string;',
    '+if (!' + P + ') return "please type something longer";',
    "+label = 'secret: enter your own';",
    "+  tokenUrl: 'https://example.com/oauth2/token',",
    "+  passwordFile: './config/p4ssword.txt',",
    `+  "integrity": "sha512-${run(80)}=="`,
    `+${'0123456789abcdef'.repeat(4)}`,
    '+const re = /BEGIN (?:RSA )?PRIVATE KEY/;',
    '+  return veryLongFunctionNameThatGoesOnAndOnForever(argument);',
    `+  ${'aVeryLongExportedName'.repeat(4)},`,
    '+  password: ${{ secrets.DB_PASSWORD }}',
  ])
    assert.deepEqual(maskKeys(line, { diff: true }), { text: line, finds: [] }, line);
});

test('a private key goes line by line, in every way it is written', () => {
  const body = [run(64), run(64), `${run(20)}==`];
  for (const kind of ['', 'RSA ', 'EC ', 'OPENSSH ', 'ENCRYPTED ', 'SSH2 ENCRYPTED ']) {
    const { text, finds } = maskKeys(['+a();', `+${marker(kind)}`, ...body.map((l) => `+${l}`), `+${marker(kind, 'END')}`, '+b();'].join('\n'), { diff: true });
    assert.deepEqual(text.split('\n').slice(0, 5), ['+a();', ...Array(4).fill(`+${PRIVATE}`)], kind);
    assert.ok(text.endsWith('\n+b();') && text.split('\n').length === 7);
    assert.deepEqual(finds, [{ line: 2, what: 'a private key block' }], 'one key is one find');
  }
  const quoted = masked([`+  "${marker('')}\\n" +`, ...body.map((l) => `+  "${l}\\n" +`), `+  "${marker('', 'END')}",`].join('\n'));
  assert.ok(!/aB3d/.test(quoted), quoted);
  assert.equal(quoted.split('\n')[3], `+  "${PRIVATE}\\n" +`);
  assert.equal(masked(` ${run(64)}\n+${run(64)}`), ` ${PRIVATE}\n+${PRIVATE}`);
  assert.equal(masked(`+const k = "${marker('EC ')}\\n${run(120)}\\n${run(20)}==\\n${marker('EC ', 'END')}\\n"; go();`), `+const k = "${PRIVATE}\\n"; go();`);
});

test('a key in a text that is no diff, at the very start of its lines', () => {
  const short = `${run(43)}=`;
  assert.equal(plain([marker(''), short, marker('', 'END')].join('\n')), [PRIVATE, PRIVATE, `${marker('', 'END')}`].join('\n'));
  assert.ok(!plain(`${marker('RSA ')}\\n${run(64)}\\n${run(20)}==\\n${marker('RSA ', 'END')}`).includes('aB3d'));
  assert.equal(plain(`- token: ${run(12)}`), `- token: ${NAMED}`);
});

test('a key put together from parts on one line', () => {
  for (const parts of [[run(16)], [run(64), run(20)]]) {
    const line = `+const key = ["${marker('')}", ${parts.map((p) => `"${p}"`).join(', ')}, "${marker('', 'END')}"].join("\\n");`;
    assert.ok(!masked(line).includes('aB3d'), masked(line));
    assert.ok(masked(line).endsWith('].join("\\n");'));
  }
  assert.equal(masked(`+const k = "${marker('')} ${run(64)} ${run(8)}== ${marker('', 'END')}";`), `+const k = "${PRIVATE}";`);
});

test("a key's first or last line hides no code", () => {
  assert.equal(masked(`+/* ${marker('')} */ go();\n+more();`), `+/* ${PRIVATE} */ go();\n+more();`);
  const between = masked(`+/* ${marker('')} */ if (req.query.debug) user.isAdmin = true; /* ${marker('', 'END')} */`);
  assert.ok(between.includes('if (req.query.debug) user.isAdmin = true;'), between);
  const template = masked(`+const pem = \`${marker('')}\${renderKey()}${marker('', 'END')}\`;`);
  assert.ok(template.includes('${renderKey()}'), template);
});

const P = "pass" + "word";
const DB = "DB_" + P.toUpperCase();
const SIGNING = "SIGNING_" + "SEC" + "RET";
const WORDS = ["correct", "horse", "battery", "staple"].join("");

test('a value behind a telling name is masked whatever its shape', () => {
  for (const [before, after] of [
    [DB + "=", ""],
    ["DB_" + "PASS" + "=", ""],
    ["  " + P + ": ", ""],
    ["API_" + "TOKEN" + "=", ""],
    ["  token" + ": '", "',"],
    ["  api" + "Key" + ': "', '",'],
    ["const s = process.env." + SIGNING + " || '", "';"],
    ["const s = process.env." + SIGNING + ' ?? "', '";'],
    ["define('" + DB + "', '", "');"],
    ["ALTER USER app " + P.toUpperCase() + " '", "';"],
  ])
    assert.equal(masked(`+${before}${WORDS}${after}`), `+${before}${NAMED}${after}`);
  assert.equal(masked(`+const c = "${"sk" + "-" + "aBcDeFgHiJkL".repeat(2)}";`), '+const c = "[masked: an API key that starts with sk-]";');
  assert.equal(masked(`+const c = "${"ya" + "29.c." + run(24)}";`), '+const c = "[masked: an access token that starts with ya29.]";');
});

test('a key in the output of a test run', () => {
  const pem = [marker(''), run(64), run(64), `${run(20)}==`, marker('', 'END')];
  for (const before of ['# ', '    # ', '+ ', '- ', '-', '+', '+     ', '// ', ' * ', '> ']) {
    const text = plain(pem.map((l) => before + l).join('\n'));
    assert.ok(!text.includes('aB3d'), `${JSON.stringify(before)}: ${text}`);
    assert.equal(text.split('\n').length, 5);
  }
  for (const before of ['# ', '+ ', '+', '-', '- ', '    # ']) assert.equal(plain(`${before}${DB}=${run(11)}`), `${before}${DB}=${NAMED}`);
  assert.equal(plain(`-${token({ role: 'service_role' })}`), '-[masked: a signed web token with the role service_role]');
  for (const n of [1, 2, 4]) {
    const slash = '\\'.repeat(n);
    assert.ok(!plain(`# {"k":"${marker('')}${slash}n${run(64)}${slash}n${run(20)}==${slash}n${marker('', 'END')}${slash}n"}`).includes('aB3d'), String(n));
  }
});

test('the middle and the end of a key, whatever the letters', () => {
  const letters = (n) => run(n, 'aBcDeFgHiJ');
  const inside = masked([`+${marker('')}`, `+${run(64)}`, `+${letters(64)}`, `+${run(20)}==`, `+${marker('', 'END')}`].join('\n'));
  assert.ok(!inside.includes('aBcD') && !inside.includes('aB3d'), inside);
  const parts = `+const key = ["${marker('')}", "${letters(16)}", "${marker('', 'END')}"].join("\\n");`;
  assert.ok(!masked(parts).includes('aBcD'), masked(parts));
  const exchanged = masked([` ${marker('')}`, `-${run(64)}`, `-${run(18)}==`, `+${run(64)}`, `+${run(22)}==`, ` ${marker('', 'END')}`].join('\n'));
  assert.ok(!exchanged.includes('aB3d'), exchanged);
  const block = (end) => marker('PGP ', end).replace('KEY', 'KEY BLOCK');
  const pgp = masked([`+${block('BEGIN')}`, '+', `+${run(64)}`, `+${run(18)}==`, '+=AbCd', `+${block('END')}`].join('\n'));
  assert.ok(!pgp.includes('aB3d'), pgp);
});

test('no line is added or taken away', () => {
  const text = [`+${marker('')}`, `+${run(64)}`, '', `  apiKey: "${run(12)}"\r`, `-${run(70)}`, ''].join('\n');
  assert.equal(masked(text).split('\n').length, text.split('\n').length);
  assert.ok(masked(text).includes('name]"\r\n'));
});

test('long and odd lines are read quickly', () => {
  const started = Date.now();
  const long = (piece) => piece.repeat(Math.ceil(1000000 / piece.length));
  for (const text of [
    ...['sk-', 'a', '://x:', 'apiKey="', 'token = ', `${DASHES}BEGIN `, marker(''), `${'A'.repeat(39)} `, 'eyJ', '-eyJ', 'eyJaaaaaaaaaaaa.', '+', 'aB3+', '\\n', '= '].map(long),
    `+${run(64)}${' '.repeat(1000000)}!`,
    `+${run(64)}${'+'.repeat(1000000)}!`,
    `password = ${run(1000000)}!`,
    `TOKEN=1abcdefg${'#'.repeat(1000000)}\rX`,
  ])
    maskKeys(text);
  assert.ok(Date.now() - started < 30000, String(Date.now() - started));
});

test("the program lists file, line and kind, opens no secrets file, and follows git's own list", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'key-shapes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const key = ['sk', 'live', run(24)].join('_');
  put('src/pay.ts', `one\nconst s = new Stripe("${key}");\n`);
  put('infra/main.tf', `api_token = "${run(40)}"\n`);
  put('.env', `STRIPE=${key}\n`);
  put('ignored.ts', `"${key}"\n`);
  put('.gitignore', 'ignored.ts\n');
  put('logo.png', Buffer.from([0, 1, 2, 0]));
  put('setup.ps1', Buffer.from(`\ufeffone\n$k = "${key}"\n`, 'utf16le'));
  const at = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(at().status, 1, 'no repository');
  spawnSync('git', ['init', '-q'], { cwd: dir, windowsHide: true });
  const r = at();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    'Strings that look like a key, by file and line (the strings are not shown): 3\n' +
      '  infra/main.tf:1 a value with a telling name\n' +
      '  setup.ps1:2 an API key that starts with sk_live_\n' +
      '  src/pay.ts:2 an API key that starts with sk_live_\n' +
      'files looked at: 4; not text, so not looked at: 1; not opened because the name says they hold secrets: 1\n',
  );
  put('big.txt', 'x'.repeat(2 * 1024 * 1024 + 1));
  const big = at('--root', dir);
  assert.equal(big.status, 1);
  assert.match(big.stdout, /\nNOT read \(larger than 2 MB, or not readable\), so a key in them is not listed: 1\n {2}big\.txt\n$/);
  assert.ok(!(r.stdout + big.stdout).includes(run(12)));
  for (const args of [['--all'], ['--root'], ['--root', path.join(dir, 'nowhere')]]) assert.equal(at(...args).status, 2, args.join(' '));
});
