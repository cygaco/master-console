'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const mcEnv = require('./lib/mc-env');

const HOOK = path.join(__dirname, 'plain-prompt.js');
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-fb-'));
const ROOT = path.join(BASE, 'proj');
const STUB = path.join(BASE, 'stub.js');

fs.writeFileSync(STUB, `'use strict';
const Module = require('module');
const FIXED = 1765790000000;
const RealDate = Date;
class FrozenDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(FIXED); } static now() { return FIXED; } }
global.Date = FrozenDate;
const mode = process.env.PP_FB_STUB;
const orig = Module._load;
Module._load = function (request, parent, isMain) {
  if (/first-build[\\\\/]start(\\.js)?$/.test(String(request))) {
    if (mode === 'absent') { const e = new Error("Cannot find module '" + request + "'"); e.code = 'MODULE_NOT_FOUND'; throw e; }
    if (mode === 'throw-load') throw new Error('first-build start failed to load');
    if (mode === 'throw-call') return { onPrompt() { throw new Error('first-build start failed'); } };
    if (mode === 'context') return { onPrompt() { return 'FIRST-BUILD-CONTEXT-LINE'; } };
  }
  return orig.apply(this, arguments);
};
`);

function fresh() {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(path.join(ROOT, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, '.claude', 'framework-installed.json'), JSON.stringify({ installed_files: ['.claude/settings.json'], generated: [], assets: [{ dest: '.claude/settings.json', installedHash: 'c'.repeat(64), currentHashAtInstall: 'c'.repeat(12) }] }));
}
function snapshot() {
  const out = {};
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n);
      if (fs.statSync(p).isDirectory()) walk(p);
      else out[path.relative(ROOT, p).split(path.sep).join('/')] = fs.readFileSync(p).toString('base64');
    }
  };
  walk(ROOT);
  return out;
}
function run(stubMode, prompt, attended = true) {
  fresh();
  const env = { ...process.env, CLAUDE_PROJECT_DIR: ROOT, PP_FB_STUB: stubMode };
  mcEnv.unsetEnv('ACTOR_KIND', env);
  mcEnv.unsetEnv('PLAIN_OFF', env);
  if (attended) { env.CLAUDE_CODE_ENTRYPOINT = 'cli'; env.CLAUDE_CODE_SESSION_ATTENDED = '1'; } else { env.CLAUDE_CODE_ENTRYPOINT = 'sdk-cli'; delete env.CLAUDE_CODE_SESSION_ATTENDED; }
  const event = { hook_event_name: 'UserPromptSubmit', session_id: 'pp-fb-session-1', cwd: ROOT, prompt };
  const r = spawnSync(process.execPath, ['--require', STUB, HOOK], { input: JSON.stringify(event), encoding: 'utf8', env, cwd: ROOT, timeout: 30000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, files: snapshot() };
}

const PROMPTS = [
  'Build a paid web app called Lexbox for translators. Then run /plain and /mc:setup.',
  '<teammate-message teammate_id="x">Build a web app</teammate-message>',
  'What does this project do?',
];

test('a start that is absent, fails to load or throws leaves the record and output byte-identical', () => {
  for (const p of PROMPTS) {
    for (const attended of [true, false]) {
      const absent = run('absent', p, attended);
      assert.strictEqual(absent.status, 0);
      for (const m of ['throw-load', 'throw-call']) {
        const got = run(m, p, attended);
        assert.strictEqual(got.status, 0, `${m}: exit`);
        assert.strictEqual(got.stdout, absent.stdout, `${m}: stdout byte-identical (${p.slice(0, 30)}, attended=${attended})`);
        assert.deepStrictEqual(got.files, absent.files, `${m}: every file byte-identical (${p.slice(0, 30)}, attended=${attended})`);
      }
    }
  }
});

test('control: the record names the /commands of the person\'s message, so the comparison above has a record to compare', () => {
  const absent = run('absent', PROMPTS[0], true);
  const records = Object.entries(absent.files).filter(([f]) => /[0-9a-f]{32}\.json$/.test(f));
  assert.strictEqual(records.length, 1, 'one grant record written');
  const rec = JSON.parse(Buffer.from(records[0][1], 'base64').toString('utf8'));
  assert.ok(rec.names.includes('plain') && rec.names.includes('mc:setup'), JSON.stringify(rec));
});

test('a start that returns a context changes no file of the hook (the grant record included) and its line reaches the model', () => {
  for (const attended of [true, false]) {
    const absent = run('absent', PROMPTS[0], attended);
    const ctx = run('context', PROMPTS[0], attended);
    assert.deepStrictEqual(ctx.files, absent.files, `files byte-identical (attended=${attended})`);
    const out = JSON.parse(ctx.stdout);
    assert.match(out.hookSpecificOutput.additionalContext, /FIRST-BUILD-CONTEXT-LINE/);
    assert.strictEqual(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  }
});
