'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SESSION = path.join(__dirname, 'plain-session.js');
const PROMPT = path.join(__dirname, 'plain-prompt.js');
const GUARD = path.join(__dirname, 'plain-guard.js');
const VIEW = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude', 'paths.json'), 'utf8').replace(/^\uFEFF/, ''));

const BODY = 'b'.repeat(24);
const KEY = 'sk' + '-' + BODY;
const TOKEN_BODY = 'c'.repeat(36);
const TOKEN = 'ghp' + '_' + TOKEN_BODY;

const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
const tempDir = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); TEMP.push(d); return d; };

const BASE_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^[A-Z]+_(PLAIN_(OFF|HOME)|ACTOR_KIND)$/i.test(k) && !/^(CLAUDE_PROJECT_DIR|CI|GITHUB_ACTIONS|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_SESSION_ATTENDED|CLAUDE_CODE_CHILD_SESSION)$/.test(k)));
const EMPTY_HOME = tempDir('plain-redact-home-');
const INTERACTIVE = { CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ATTENDED: '1' };

const fm = (lines) => `---\n${lines.join('\n')}\n---\n\nBody text.\n`;
const SKILLS = {
  'sprint/deploy.md': fm(['description: Deploy the release to production.']),
  'notes/read.md': fm(['description: Read the notes folder and list the newest notes.']),
};

function spawn(file, dir, event, env = {}, extra = []) {
  const r = spawnSync(process.execPath, [...extra, file], {
    input: JSON.stringify(event),
    env: { ...BASE_ENV, CLAUDE_PROJECT_DIR: dir, MC_PLAIN_HOME: EMPTY_HOME, USERPROFILE: EMPTY_HOME, HOME: EMPTY_HOME, ...env },
    encoding: 'utf8',
    timeout: 30000,
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function indexed() {
  const dir = tempDir('plain-redact-');
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, '.claude', 'paths.json'), path.join(dir, '.claude', 'paths.json'));
  for (const [rel, body] of Object.entries(SKILLS)) {
    const p = path.join(dir, VIEW.commands, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  const s = spawn(SESSION, dir, { hook_event_name: 'SessionStart', source: 'startup', session_id: 's1', cwd: dir }, INTERACTIVE);
  assert.strictEqual(s.status, 0, s.stderr);
  return dir;
}

function say(prompt, extra = []) {
  const dir = indexed();
  const r = spawn(PROMPT, dir, { hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: dir, prompt }, INTERACTIVE, extra);
  assert.strictEqual(r.status, 0, r.stderr);
  const file = require('./lib/plain/asked').recordFile(dir, 's1');
  const text = fs.readFileSync(file, 'utf8');
  return { dir, text, record: JSON.parse(text) };
}
const guard = (dir) => spawn(GUARD, dir, { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'Skill', tool_input: { skill: 'sprint:deploy' } });
const allowed = (r) => assert.strictEqual(r.status, 0, `allowed expected; ${r.stderr}`);
const refused = (r) => {
  assert.strictEqual(r.status, 2, `refused expected (exit 2), got ${r.status}`);
  assert.match(r.stderr, /Plain-language guard: blocked/);
};

test('an ordinary message naming a "~" skill is recorded and the guard allows it', () => {
  const s = say('please run /sprint:deploy now');
  assert.deepStrictEqual(s.record.names, ['sprint:deploy']);
  allowed(guard(s.dir));
});

for (const [what, prompt] of [
  ['a slash name glued to a key by "="', `run /sprint:deploy=${KEY} today`],
  ['a slash name glued to a key by a comma', `run ${KEY},/sprint:deploy today`],
  ['a plain-words name glued to a key', `run sprint:deploy=${KEY} today`],
]) {
  test(`${what}: not recorded, and the guard refuses the skill`, () => {
    const s = say(prompt);
    assert.deepStrictEqual([s.record.names, s.record.pasted], [[], []]);
    refused(guard(s.dir));
  });
}

test('a key typed right after a slash is not in the record file', () => {
  for (const [prompt, body] of [[`look at /${KEY} please`, BODY], [`look at /${TOKEN} please`, TOKEN_BODY]]) {
    const s = say(prompt);
    assert.ok(!s.text.includes(body), 'the key is in the record');
    assert.deepStrictEqual([s.record.names, s.record.pasted], [[], []]);
  }
});

test('a clean mention of the skill beside a key in another token is still recorded', () => {
  const s = say(`use ${KEY} and then /sprint:deploy`);
  assert.deepStrictEqual(s.record.names, ['sprint:deploy']);
  assert.ok(!s.text.includes(BODY));
  allowed(guard(s.dir));
});

test('a typed name glued to a key does not turn the same name in a paste into a typed one', () => {
  const paste = ['Notes for a made-up project.', 'The last step was the parser.', 'Then /sprint:deploy was mentioned.', 'Keep the notes short.'].join('\n');
  const s = say(`/sprint:deploy=${KEY}\n<pasted_content id="1">${paste}</pasted_content id="1">`);
  assert.deepStrictEqual(s.record.names, []);
  assert.ok(s.record.pasted.includes('sprint:deploy'));
  refused(guard(s.dir));
});

test('secret-patterns cannot be loaded: no names are recorded and the guard refuses', () => {
  const preload = path.join(tempDir('plain-redact-preload-'), 'no-patterns.js');
  fs.writeFileSync(preload, [
    "const Module = require('module');",
    'const real = Module.prototype.require;',
    'Module.prototype.require = function (id) {',
    "  if (/secret-patterns(\\.js)?$/.test(id)) throw new Error('cannot load');",
    '  return real.apply(this, arguments);',
    '};',
  ].join('\n'));
  const s = say('please run /sprint:deploy now', ['-r', preload]);
  assert.deepStrictEqual([s.record.names, s.record.pasted], [[], []]);
  refused(guard(s.dir));
});
