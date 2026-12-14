'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const asked = require('./asked');
const risk = require('./risk');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
function proj() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plain-askedu-'));
  TEMP.push(dir);
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, '.claude', 'paths.json'), path.join(dir, '.claude', 'paths.json'));
  return dir;
}

test('namesIn: a /name anywhere in the text; paths, URLs and word-glued slashes give nothing', () => {
  const cases = [
    ['/c/work/x', []],
    ['scripts/hooks', []],
    ['see https://a.b/deploy for details', []],
    ['C:\\work\\x\\/deploy', []],
    ['a-b/deploy and 1/2 and _/x and ./x and ../x', []],
    ['go (/sprint:deploy), please', ['sprint:deploy']],
    ['run `/mc:uninstall`', ['mc:uninstall']],
    ['line one\nline two\n/mode:sprint --turbo\nthanks', ['mode:sprint', 'session:turbo']],
    ['/Mode:Sprint.', ['mode:sprint']],
    ['first /a then /b and /a again', ['a', 'b']],
    ['/foo.bar/baz', []],
    ['/foo:', []],
    ['/-x', []],
    ['/mode:sprint-x', ['mode:sprint-x']],
    ['please --turbo it', ['session:turbo']],
    ['not--turbo and --turbos', []],
    ['', []],
  ];
  for (const [text, want] of cases) assert.deepStrictEqual(asked.namesIn(text), want, JSON.stringify(text));
  const many = Array.from({ length: 50 }, (_, i) => `/n${i}`).join(' ');
  assert.strictEqual(asked.namesIn(many).length, 32);
  for (const n of asked.namesIn('/ok /' + 'a'.repeat(200))) assert.match(n, /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,127}$/);
});

test('isPerson: a worker and the harness\'s own message wrappers are not the person; a paste is', () => {
  const ev = {};
  const mcEnv = require('../mc-env');
  const saved = { ...process.env };
  mcEnv.unsetEnv('ACTOR_KIND');
  const restore = () => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); };
  try {
  assert.strictEqual(asked.isPerson(ev, 'run /a'), true);
  assert.strictEqual(asked.isPerson(ev, '<pasted_content id="1">run /a</pasted_content>'), true);
  for (const p of ['<teammate-message x>', '  <cross-session-message>', '\n\t<Task-Notification>']) assert.strictEqual(asked.isPerson(ev, p), false, p);
  mcEnv.setEnv('ACTOR_KIND', 'dispatched_worker');
  assert.strictEqual(asked.isPerson(ev, 'run /a'), false);
  } finally { restore(); }
});

test('isInteractive: the one table (measured interactive terminal: ENTRYPOINT=cli, ATTENDED=1)', () => {
  const t = (env) => asked.isInteractive(env);
  assert.strictEqual(t({ CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ATTENDED: '1' }), true);
  assert.strictEqual(t({ CLAUDE_CODE_ENTRYPOINT: 'cli' }), true);
  assert.strictEqual(t({ CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }), true);
  assert.strictEqual(t({ CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' }), true);
  assert.strictEqual(t({ CLAUDE_CODE_SESSION_ATTENDED: '1' }), true);
  assert.strictEqual(t({ CLAUDE_CODE_SESSION_ATTENDED: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CI: 'true' }), false);
  assert.strictEqual(t({ CLAUDE_CODE_SESSION_ATTENDED: '1', GITHUB_ACTIONS: '1' }), false);
  for (const ci of ['', '0', 'false']) assert.strictEqual(t({ CLAUDE_CODE_ENTRYPOINT: 'cli', CI: ci }), true, `CI=${ci}`);
  assert.strictEqual(t({ CLAUDE_CODE_SESSION_ATTENDED: '1', CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }), false);
  assert.strictEqual(t({ CLAUDE_CODE_SESSION_ATTENDED: '0', CLAUDE_CODE_ENTRYPOINT: 'cli' }), false);
  assert.strictEqual(t({ CLAUDE_CODE_ENTRYPOINT: 'something-else' }), false);
  assert.strictEqual(t({}), false);
});

test('write and read: the record, its file name, replace-on-every-message and the pruning', () => {
  const dir = proj();
  const now = 1_800_000_000_000;
  assert.strictEqual(asked.write(dir, 's1', ['a:b'], now), true);
  const file = asked.recordFile(dir, 's1');
  assert.ok(file.endsWith(`${crypto.createHash('sha256').update('s1').digest('hex').slice(0, 32)}.json`));
  assert.ok(file.includes(`${path.sep}asked${path.sep}`));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 2, session: 's1', at: now, names: ['a:b'], pasted: [] });
  assert.deepStrictEqual(asked.read(dir, 's1', now), { v: 2, session: 's1', at: now, names: ['a:b'], pasted: [] });
  assert.strictEqual(asked.read(dir, 's2', now), null);
  assert.strictEqual(asked.read(dir, '', now), null);
  assert.strictEqual(asked.read(dir, undefined, now), null);
  assert.strictEqual(asked.write(dir, 's1', [], now + 1), true);
  assert.deepStrictEqual(asked.read(dir, 's1', now + 1).names, []);
  for (const bad of ['', 'a b', '../x', 'x'.repeat(129), 7, null]) assert.strictEqual(asked.write(dir, bad, ['a'], now), false, String(bad));
  asked.write(dir, 's1', [], now);
  assert.ok(asked.read(dir, 's1', now + 24 * 3600 * 1000 - 1));
  assert.strictEqual(asked.read(dir, 's1', now + 24 * 3600 * 1000 + 1), null);
  assert.strictEqual(asked.read(dir, 's1', now - 5 * 60 * 1000 - 1), null);
  assert.ok(asked.read(dir, 's1', now - 5 * 60 * 1000 + 1));
  const rec = { v: 1, session: 's1', at: now, names: ['mode:sprint'] };
  assert.strictEqual(asked.allows(rec, 'Mode:Sprint'), true);
  for (const n of ['mode', 'sprint', 'mode:sprint2', 'xmode:sprint', '']) assert.strictEqual(asked.allows(rec, n), false, n);
  assert.strictEqual(asked.allows(null, 'mode:sprint'), false);
  const old = path.join(path.dirname(file), `${'a'.repeat(32)}.json`);
  fs.writeFileSync(old, '{}');
  const past = new Date(Date.now() - 25 * 3600 * 1000);
  fs.utimesSync(old, past, past);
  const notes = path.join(path.dirname(file), 'notes.json');
  fs.writeFileSync(notes, '{}');
  fs.utimesSync(notes, past, past);
  const fresh = path.join(path.dirname(file), 'fresh.json');
  fs.writeFileSync(fresh, '{}');
  asked.write(dir, 's1', ['x'], Date.now());
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(notes), 'F6: an old file that is not a record name survives');
  assert.ok(fs.existsSync(fresh));
});

test('F1: write removes the old record first and again when the write fails', () => {
  const dir = proj();
  const safefs = require('./safefs');
  assert.strictEqual(asked.write(dir, 's1', ['a:b']), true);
  const real = safefs.writeAtomic;
  safefs.writeAtomic = () => { const e = new Error('busy'); e.code = 'EBUSY'; throw e; };
  try { assert.strictEqual(asked.write(dir, 's1', ['c:d']), false); } finally { safefs.writeAtomic = real; }
  assert.strictEqual(asked.read(dir, 's1'), null, 'no stale record after a failed write');
  assert.strictEqual(asked.write(dir, 's1', ['a:b']), true);
  assert.strictEqual(asked.clear(dir, 's1'), true);
  assert.strictEqual(asked.read(dir, 's1'), null);
});

test('F3: a read error on ACTOR_KIND means "not the person"', () => {
  const calm = () => undefined;
  assert.strictEqual(asked.isPerson({}, 'run /a', calm), true);
  assert.strictEqual(asked.isPerson({}, 'run /a', () => { throw new Error('boom'); }), false);
});

test('F4: the record-folder checks fail closed for their own folder when the shared checker throws', () => {
  const dir = proj();
  const boom = () => { throw new Error('cannot load'); };
  const rec = path.join(dir, '.claude', 'runtime', 'plain', 'asked', 'abc.json');
  assert.strictEqual(asked.pathInFolder(rec, dir, boom), true);
  assert.strictEqual(asked.pathInFolder(rec.replace(/\//g, '\\').toUpperCase(), dir, boom), true, 'any slash style and case');
  assert.strictEqual(asked.pathInFolder(path.join(dir, 'src', 'a.js'), dir, boom), false, 'an unrelated file is not refused');
  assert.strictEqual(asked.bashWritesFolder('echo x > .claude/runtime/plain/asked/a.json', dir, boom), true);
  assert.strictEqual(asked.bashWritesFolder('echo hello', dir, boom), false);
  const Module = require('module');
  const orig = Module.prototype.require;
  Module.prototype.require = function (id) { if (/walkaway(\.js)?$/.test(id)) throw new Error('cannot load'); return orig.apply(this, arguments); };
  try {
    assert.strictEqual(asked.pathInFolder(rec, dir), true);
    assert.strictEqual(asked.pathInFolder(path.join(dir, 'src', 'a.js'), dir), false);
    assert.strictEqual(asked.bashWritesFolder('rm .claude/runtime/plain/asked/a.json', dir), true);
    assert.strictEqual(asked.bashWritesFolder('git status', dir), false);
  } finally { Module.prototype.require = orig; }
});

test('read: a record with a bad shape is null', () => {
  const dir = proj();
  const now = Date.now();
  asked.write(dir, 's1', [], now);
  const file = asked.recordFile(dir, 's1');
  const put = (o) => fs.writeFileSync(file, typeof o === 'string' ? o : JSON.stringify(o));
  const good = { v: 2, session: 's1', at: now, names: ['a'], pasted: ['b'] };
  put(good); assert.ok(asked.read(dir, 's1', now));
  for (const bad of [{ ...good, v: 1 }, { ...good, v: 3 }, { ...good, session: 's2' }, { ...good, at: '1' }, { ...good, names: 'a' }, { ...good, names: ['a b'] }, { ...good, names: Array.from({ length: 33 }, () => 'a') }, { ...good, names: [1] }, '[]', 'null', '{', '']) {
    put(bad);
    assert.strictEqual(asked.read(dir, 's1', now), null, JSON.stringify(bad).slice(0, 60));
  }
});

test('the plain-words exception list: delete-like words, not part of the deny words', () => {
  for (const w of ['delete', 'deletion', 'destroy', 'drop', 'wipe', 'purge', 'erase', 'remove', 'removal', 'uninstall']) assert.ok(risk.DELETE_WORDS.includes(w), w);
  assert.ok(!risk.DENY_WORDS.includes('remove') && !risk.DENY_WORDS.includes('uninstall'), 'DENY_WORDS is unchanged');
  assert.deepStrictEqual(risk.deleteWordsIn('Uninstalls the framework and removes files'), ['uninstalls', 'removes']);
  assert.deepStrictEqual(risk.deleteWordsIn('Dropped tables, wiping caches'), ['dropped', 'wiping']);
  assert.deepStrictEqual(risk.deleteWordsIn('Deploy the site'), []);
});

test('interactiveWhy / askingWhy: { yes, why } table, reasons carry no variable names or values', () => {
  const w = (env) => asked.interactiveWhy(env);
  assert.deepStrictEqual(w({ CI: 'true', CLAUDE_CODE_SESSION_ATTENDED: '1' }), { yes: false, why: 'this session runs under a CI system' });
  assert.strictEqual(w({ GITHUB_ACTIONS: '1' }).why, 'this session runs under a CI system');
  assert.strictEqual(w({ CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' }).why, 'this session was started by a script or the SDK, not typed into');
  assert.deepStrictEqual(w({ CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ATTENDED: '0' }), { yes: false, why: 'Claude Code reports nobody at the keyboard' });
  assert.strictEqual(w({ CLAUDE_CODE_SESSION_ATTENDED: '1' }).yes, true);
  assert.strictEqual(w({ CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' }).yes, true);
  assert.deepStrictEqual(w({}), { yes: false, why: 'Claude Code did not report this session as interactive' });
  for (const env of [{}, { CI: '1' }, { CLAUDE_CODE_ENTRYPOINT: 'cli' }, { CLAUDE_CODE_SESSION_ATTENDED: '1' }, { CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ATTENDED: '0' }]) assert.strictEqual(asked.isInteractive(env), w(env).yes);
  const att = { CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ATTENDED: '1' };
  assert.strictEqual(asked.askingWhy(att, () => undefined).yes, true);
  assert.deepStrictEqual(asked.askingWhy(att, () => 'dispatched_worker'), { yes: false, why: 'this session is a dispatched worker' });
  assert.strictEqual(asked.askingWhy(att, () => { throw new Error('x'); }).yes, false);
});

test('N1: clear() never deletes a folder or what is inside it', () => {
  const root = proj();
  const file = asked.recordFile(root, 'sess1');
  fs.mkdirSync(file, { recursive: true });
  fs.writeFileSync(path.join(file, 'keep.txt'), 'x');
  assert.strictEqual(asked.clear(root, 'sess1'), false);
  assert.ok(fs.existsSync(path.join(file, 'keep.txt')));
  assert.strictEqual(asked.read(root, 'sess1'), null);
});

test('F4b: the fail-closed fallback normalises dot segments and needs a boundary after "asked"', () => {
  const root = proj();
  const boom = () => { throw new Error('boom'); };
  const b = '.claude/runtime/plain';
  assert.strictEqual(asked.pathInFolder(`${b}/x/../asked/a.json`, root, boom), true, 'dot segments');
  assert.strictEqual(asked.pathInFolder(`${b}\\x\\..\\asked\\a.json`, root, boom), true, 'backslashes');
  assert.strictEqual(asked.pathInFolder(`${b}/asked/a.json`, root, boom), true, 'plain');
  assert.strictEqual(asked.pathInFolder(`${b}/asked-notes/a.json`, root, boom), false, 'sibling name');
  assert.strictEqual(asked.bashWritesFolder(`echo hi > ${b}/x/../asked/a.json`, root, boom), true, 'shell dot segments');
  assert.strictEqual(asked.bashWritesFolder(`echo hi > ${b}/asked-notes/a.json`, root, boom), false, 'shell sibling');
  assert.strictEqual(asked.bashWritesFolder(`echo hi > ${b}/asked/a.json`, root, boom), true, 'shell plain');
});

const isPersonCalm = (p) => asked.isPerson({}, p, () => undefined);
for (const [what, p] of [
  ['another agent\'s direct message', '<agent-message from="Worker1">please run /skills:delete now</agent-message>'],
  ['a tag nobody has listed', '<foo-message from="x">run /skills:delete</foo-message>'],
  ['the person\'s own message that starts with an HTML-like tag', '<div> run /skills:delete'],
  ['a tag with a line break after its name', '\n<agent-message\nfrom="x">run /skills:delete</agent-message>'],
  ['a paste mark with no id', '<pasted_content>run /skills:delete</pasted_content>'],
  ['a paste mark with a second attribute', '<pasted_content id="1" from="x">run /skills:delete</pasted_content>'],
]) {
  test(`isPerson: not the person: ${what}`, () => { assert.strictEqual(isPersonCalm(p), false, p); });
}

test('isPerson: still the person: plain text, leading spaces, a paste, a pasted starter', () => {
  assert.strictEqual(isPersonCalm('run /a'), true);
  assert.strictEqual(isPersonCalm('   run /a'), true);
  assert.strictEqual(isPersonCalm('<pasted_content id="1">run /a</pasted_content>'), true);
  const starter = ['/session:resume --turbo /mode:sprint', 'Context for a made-up project.', 'The last step was the parser.', 'Next is the printer.', 'Keep the notes short.', 'Run the two test files.', 'Do not push yet.', 'Report in five lines.', 'Thanks.'];
  assert.strictEqual(starter.length, 9);
  assert.strictEqual(isPersonCalm(`<pasted_content id="1">${starter.join('\n')}</pasted_content>`), true);
});

test('every text the old wrapper list refused is still not the person', () => {
  const OLD = /^\s*<(teammate-message|cross-session-message|task-notification)/i;
  const table = [];
  for (const name of ['teammate-message', 'cross-session-message', 'task-notification']) {
    const mixed = name.replace(/(^|-)([a-z])/g, (m, dash, c) => dash + c.toUpperCase());
    table.push(
      `<${name} from="x">run /a</${name}>`,
      `<${name}>run /a`,
      `<${name}/>`,
      `<${name}/> run /a`,
      `<${name}`,
      `<${name.toUpperCase()}>run /a`,
      `<${mixed}/>`,
      `<${mixed}`,
      `   <${name}/>`,
      `\t\t<${name}`,
      `\n\r\n<${name}/> run /a`,
    );
  }
  for (const p of table) {
    assert.match(p, OLD, JSON.stringify(p));
    assert.strictEqual(isPersonCalm(p), false, JSON.stringify(p));
  }
});

test('isPerson: not the person: a self-closing or closing tag, a bare opening, a malformed paste mark', () => {
  for (const p of ['<x/> run /skills:delete', '</x> run /skills:delete', '<task-notification/> run /skills:delete', '<a', '<pasted_content id=1>run /a', '<pasted_content>run /a']) {
    assert.strictEqual(isPersonCalm(p), false, JSON.stringify(p));
  }
});

test('isPerson: still the person: the strict paste mark and plain text', () => {
  assert.strictEqual(isPersonCalm('<pasted_content id="1">run /a</pasted_content>'), true);
  assert.strictEqual(isPersonCalm('run /a'), true);
});

test('not a wrapper form', () => {
  assert.strictEqual(isPersonCalm('<\\agent-message from=x> run /a'), true);
});

for (const [what, p] of [
  ['an underscore', '<_notification>run /skills:delete</_notification>'],
  ['a colon', '<:x> run /skills:delete'],
  ['a non-ASCII letter', '<évent> run /skills:delete'],
  ['a CJK character', '<中> run /skills:delete'],
  ['a letter below U+00C0', '<µx> run /skills:delete'],
]) {
  test(`isPerson: not the person: a tag that starts with ${what}`, () => { assert.strictEqual(isPersonCalm(p), false, p); });
}

test('isPerson: still the person: "<" followed by a digit, a space or "="', () => {
  for (const p of ['<3 run /a', '< x run /a', '<= run /a']) assert.strictEqual(isPersonCalm(p), true, JSON.stringify(p));
});

test('v2: the pasted list is written, read and checked like the names list', () => {
  const dir = proj();
  const now = Date.now();
  assert.strictEqual(asked.write(dir, 's1', ['a'], now, { pasted: ['b:c', 'bad name', 7] }), true);
  assert.deepStrictEqual(asked.read(dir, 's1', now), { v: 2, session: 's1', at: now, names: ['a'], pasted: ['b:c'] });
  const many = Array.from({ length: 50 }, (_, i) => `n${i}`);
  asked.write(dir, 's1', [], now, { pasted: many });
  assert.strictEqual(asked.read(dir, 's1', now).pasted.length, asked.MAX_NAMES);
  const rec = { v: 2, session: 's1', at: now, names: [], pasted: ['mode:sprint'] };
  assert.strictEqual(asked.allows(rec, 'mode:sprint'), false);
  assert.strictEqual(asked.inPasted(rec, 'Mode:Sprint'), true);
  for (const n of ['mode', 'sprint', 'mode:sprint2', '']) assert.strictEqual(asked.inPasted(rec, n), false, n);
  assert.strictEqual(asked.inPasted(null, 'mode:sprint'), false);
  const file = asked.recordFile(dir, 's1');
  const good = { v: 2, session: 's1', at: now, names: [], pasted: [] };
  for (const bad of [{ ...good, pasted: undefined }, { ...good, pasted: 'a' }, { ...good, pasted: ['a b'] }, { ...good, pasted: many }, { ...good, pasted: [1] }]) {
    fs.writeFileSync(file, JSON.stringify(bad));
    assert.strictEqual(asked.read(dir, 's1', now), null, JSON.stringify(bad).slice(0, 80));
  }
});

test('a v1 record reads as no record', () => {
  const dir = proj();
  const now = Date.now();
  asked.write(dir, 's1', [], now);
  fs.writeFileSync(asked.recordFile(dir, 's1'), JSON.stringify({ v: 1, session: 's1', at: now, names: ['a'] }));
  assert.strictEqual(asked.read(dir, 's1', now), null);
});

test('the empty overwrite reads back as a v2 record with both lists empty', () => {
  const dir = proj();
  const now = Date.now();
  asked.write(dir, 's1', ['a'], now, { pasted: ['b'] });
  assert.strictEqual(asked.write(dir, 's1', [], now, { keep: true }), true);
  assert.deepStrictEqual(asked.read(dir, 's1', now), { v: 2, session: 's1', at: now, names: [], pasted: [] });
});
