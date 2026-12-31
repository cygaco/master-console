'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const TEXT = /\.(md|tmpl|sql|json|jsonl|txt|js|mjs|cjs|html|ya?ml)$/;
const PAST = /^framework\/releases\/|^(CHANGELOG|RELEASES)\.md$|(^|\/)MANIFEST\.json$|framework-(manifest|installed)\.json$/;
const CODE = /\.[cm]?[jt]sx?(\.tmpl)?$/;
const SELF = 'scripts/checks/confirm-email-stays-on.test.js';
const LIST = 'ci/public-allowlist.txt';

const SETTING = /confirm(ing|ed|s)?[\s"'“”*_`-]*((your|the|their|an|every|each) )?e-?mails?\b|e-?mails?( address(es)?)?[\s"-]+(confirm|verif)|address confirm|auto[-_ ]?confirm|enable_confirmations|verify at sign-?up|(sign-?(in|up)|supabase|clerk|e-?mail|address)[^.]{0,60}\bconfirmation\b|\bconfirmation\b[^.]{0,60}(sign-?(in|up)|supabase|clerk|e-?mail|address)/i;
const OFF = /\b(off|disabl\w*|untick\w*|uncheck\w*|deselect\w*|without|skip\w*|unneeded|unnecessary|not (needed|required)|no longer|get rid)\b|auto[-_ ]?confirm\w*["'`]?\s*(:|=+|is|to)?\s*["'`]*true|\bauto[- ]confirm|enable_confirmations["'`]?\s*(:|=+)\s*["'`]*false/i;
const SWITCH = /\b(off|disabl\w*|untick\w*|uncheck\w*|deselect\w*)\b/i;

const ITEM = /^([-*]|\d+[.)]|\|)\s/;
function passages(name, text) {
  const lines = text.replace(/\r/g, '').split('\n');
  if (/\.jsonl?$/.test(name)) return lines.map((l) => l.trim());
  if (CODE.test(name)) lines.forEach((l, i) => { if (!/^\s*(\/\/|\/?\*)/.test(l)) lines[i] = ''; });
  const out = [];
  out.follows = new Set();
  let near = false;
  let heading = '';
  let block = [];
  const close = (gap) => {
    if (block.length) { if (near) out.follows.add(out.length); out.push(`${heading} ${block.join(' ')}`); near = true; }
    if (gap) near = false;
    block = [];
  };
  for (const line of lines) {
    const bare = line.replace(CODE.test(name) ? /^\s*(--|\/\/|#(?!#* )|\*(?= |$)|>)\s?/ : /^\s*(--|\/\/|#(?!#* )|>)\s?/, '').trim();
    if (/^#{1,6} /.test(line)) { close(true); heading = line.trim(); out.push(heading); } else if (!bare) { if (block.length) { const item = ITEM.test(block[0]); close(!item); } }
    else { if (ITEM.test(bare)) close(); else if (!block.length) near = false; block.push(bare); }
  }
  close();
  return out;
}
const plain = (passage) => passage.replace(/\s+/g, ' ').trim().replace(/,$/, '');
const digest = (passage) => crypto.createHash('sha256').update(plain(passage)).digest('hex').slice(0, 16);
const speaks = (passage) => SETTING.test(plain(passage)) && OFF.test(plain(passage));
function speaking(name, text) {
  const all = passages(name, text);
  return all.flatMap((p, i) => {
    if (speaks(p)) return [p];
    const next = all.follows && all.follows.has(i + 1) ? all[i + 1] : '';
    return next && !speaks(next) && SETTING.test(plain(p)) && SWITCH.test(plain(next)) ? [`${p} / ${next}`] : [];
  });
}

function sources(root) {
  const at = (rel) => path.join(root, ...rel.split('/'));
  if (fs.existsSync(at('scripts/public-repo/allowlist.txt'))) {
    const { emitSources } = require(path.join(ROOT, 'scripts/public-repo/generate.js'));
    return emitSources(fs.readFileSync(at('scripts/public-repo/allowlist.txt')), fs.readFileSync(at('scripts/public-repo/policy.json')));
  }
  if (fs.existsSync(at('ci/public-allowlist.txt'))) {
    return new Map(fs.readFileSync(at('ci/public-allowlist.txt'), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((f) => [f, f]));
  }
  return null;
}
function isInstalledProject() {
  const { role, source } = require('../mc/repo-role').resolveRepoRole({ root: ROOT });
  return role === 'consumer' && !/^env/.test(String(source));
}
const shipped = (map = sources(ROOT), root = ROOT) => [...map.keys()]
  .filter((f) => TEXT.test(f) && !PAST.test(f) && f !== SELF && f !== LIST && (map.get(f) !== f || fs.existsSync(path.join(root, f))));

function published(root, file, map) {
  const from = map && map.has(file) ? map.get(file) : file;
  const abs = path.join(root, ...from.split('/'));
  if (from !== file && !fs.existsSync(abs)) throw new Error(`${file} goes out as ${from}, which is not here`);
  return fs.readFileSync(abs, 'utf8');
}

function unread(root, files, seen = new Set(), map = sources(root)) {
  return files.flatMap((file) => speaking(file, published(root, file, map)).flatMap((passage) => {
    const id = digest(passage);
    seen.add(id);
    return Object.hasOwn(READ, id) ? [] : [{ file, passage: plain(passage), id }];
  }));
}

const READ = {
  '6532c95e01476cfc': "README.md: ## New in 2.9.3 A patch release with three  ... aders said: [CHANGELOG.md](CHANGELOG.md).",
  'f35fdc8a74de9092': ".claude/agents/president/_system/oneshot/ENV-SETUP.md: ### `SUPABASE_DB_URL` **If missing:** The ver ... LOOKED-AT`, and live mode then ends non-zero.",
  '774dd8127ccc0e72': "_guides/AUTH_GUIDE.md: ## 3. Email signup (email + password, and mag ... roject, or if any app on it offers passwords.",
  'd6e51090ef60ff8f': "_guides/AUTH_RUNBOOK.md: ## 4. ★ The sign-up-first + code pattern (no  ... n OFF: §6 says what a stranger could then do.",
  '2f0c642a7c826a5c': "_guides/AUTH_RUNBOOK.md: ## 6. \"Confirm email\" stays ON — the crux **W ...  Nothing of this was tried on a live project.",
  '7b3c066de23adba8': "_guides/AUTH_RUNBOOK.md: ## 6. \"Confirm email\" stays ON — the crux Wha ... fails on OFF, and §11.5 Step 4 reads it back.",
  'cda6c8bcff513f19': "_guides/AUTH_RUNBOOK.md: ### 6.1 Set up with an earlier version of thi ... an account that carries a customer's address.",
  'f4d693a18105621a': "_guides/AUTH_RUNBOOK.md: ## 9. Security: the password hard-block (the  ... ys that a person has looked in the dashboard.",
  '6625525ab9e739ea': "_guides/AUTH_RUNBOOK.md: ## 9. Security: the password hard-block (the  ... loy. Wire it as a required predeploy CI step.",
  '72f9ba4e68fbc8e3': "_guides/AUTH_RUNBOOK.md: ### 11.5 ★ Executable Management-API config ( ... /callback,https://www.{{APEX}}/account\" } ```",
  '2b506f9023fec7b6': "_guides/EMAIL_GUIDE.md: ### Three rules you cannot skip (these are le ... r list clean (typos and bots can't sneak on).",
  'b9a9c622ebb43d01': "_knowledge/security/AUTHENTICATION_AND_SESSION.md: ## 6. ✅ Agent-applicable RULES (the payoff) - ... ran with OFF: `_guides/AUTH_RUNBOOK.md` §6.1.",
  'e032bf7a0304feac': "_knowledge/security/AUTHENTICATION_AND_SESSION.md: ## 7. Sources - Supabase — *JavaScript refere ...  \"Confirm email\" on and off; read 2026-12-30)",
  '13813472a566465f': "_mc/templates/app-scaffold/scripts/verify-auth-hardblock.mjs.tmpl: - anything else (not installed / negative tes ... cret is used and the answer is never printed.",
  'f7b932d5edd809c8': "_mc/templates/app-scaffold/scripts/verify-auth-hardblock.mjs.tmpl: - read, and ON -> CONFIRM-EMAIL=ON / - read,  ...  -> exit 1, in every mode and with every flag",
  '782693df9924dc94': "_mc/templates/app-scaffold/scripts/verify-auth-hardblock.mjs.tmpl: /** Reads the setting. { state: \"on\" | \"off\"  ...  the key nor the answer is put into `why`. */",
  '7ca35fca9bb506cd': "_mc/templates/app-scaffold/supabase/migrations/0001_password_hardblock.sql.tmpl: WHAT IT DOES NOT DO: it does not stop the ses ...  the reference; not tried on a live project.)",
};

test('no shipped text teaches the setting OFF', (t) => {
  const map = sources(ROOT);
  if (!map && isInstalledProject()) return t.skip('an installed project: it carries no publish list');
  assert.ok(map, 'neither scripts/public-repo/allowlist.txt nor ci/public-allowlist.txt is here');
  const seen = new Set();
  const found = unread(ROOT, shipped(map), seen, map);
  assert.deepEqual(found.map((f) => `${f.file} [${f.id}] ${f.passage.slice(0, 300)}`), [], 'read each: does it teach OFF?');
  assert.deepEqual(Object.keys(READ).filter((id) => !seen.has(id)), [], 'a passage read here is gone or changed: take its line out');
});

test('the sweep reaches the texts that taught it, and the ones that could', (t) => {
  const map = sources(ROOT);
  if (!map && isInstalledProject()) return t.skip('an installed project: it carries no publish list');
  assert.ok(map, 'neither scripts/public-repo/allowlist.txt nor ci/public-allowlist.txt is here');
  const files = shipped(map);
  for (const f of ['_guides/AUTH_RUNBOOK.md', '_guides/AUTH_GUIDE.md', '_guides/EMAIL_GUIDE.md', '_guides/SECURITY_GUIDE.md', '_knowledge/topics.json',
    '_knowledge/security/AUTHENTICATION_AND_SESSION.md', '_knowledge/design/FRICTION_TRUST_FORMS.md', '.claude/commands/bootstrap/lastmile.md',
    '_mc/templates/app-scaffold/supabase/migrations/0001_password_hardblock.sql.tmpl', '_mc/templates/app-scaffold/scripts/verify-auth-hardblock.mjs.tmpl',
    '_mc/templates/app-scaffold/src/app/admin/guides/_content/SECURITY_GUIDE.md.tmpl', '_mc/templates/app-scaffold/src/app/admin/guides/_content/DEPLOYMENT_INFRA_GUIDE.md.tmpl']) assert.ok(files.includes(f), f);
});

const TAUGHT = {
  'guide.md': [
    '**Safety:** sign-up-first + Confirm-email-OFF is safe **only** paired with the §9 password hard-block.',
    'Auth → Providers → Email → **Confirm email = OFF.** **Safe ONLY together with the §9 password\nhard-block** and nothing else.',
    '2. **"Confirm email" OFF** (§6), else NEW signups get a link.',
    '## Confirm email\n\nSwitch it off, or new people get a link.',
    'Disable email confirmation in Supabase so that new people get the code.',
    'Turn off "Confirm email" first.',
    'New people get a code without email confirmation.',
    '- `mailer_autoconfirm == true` is what you want.',
    'Leave "Confirm email" unticked so that new people get the code.',
    'Set `enable_confirmations = false` in config.toml.',
    '1. Open Confirm email.\n2. Switch it off.',
    '1. Open Confirm email.\n\n2. Switch it off.',
    '1) Open Confirm email.\n\n2) Switch it off.',
    '* Open Confirm email.\n\n* Switch it off.',
  ],
  'migration.sql.tmpl': ['-- PAIRS WITH: Supabase project setting "Confirm email = OFF" (auto-confirm). This\n-- migration is what makes that setting SAFE.'],
  'call.md': ['```\n{\n  "mailer_autoconfirm": true,               // new and returning people both get the code\n}\n```'],
  'topic.json': ['{\n  "advice": "Switch email confirmation off and put the code into one text."\n}'],
  'cases.json': ['{\n  "words": "turn off confirm email so the code comes"\n}'],
};

test('planted: a text that teaches OFF is found, wherever it stands', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-confirm-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, texts] of Object.entries(TAUGHT)) {
    for (const text of texts) {
      fs.writeFileSync(path.join(root, file), `${text}\n`);
      assert.equal(unread(root, [file]).length > 0, true, `${file}: ${text}`);
    }
  }
  fs.writeFileSync(path.join(root, 'guide.md'), 'Confirm email stays on.\n\nTurn off the light.\n');
  assert.deepEqual(unread(root, ['guide.md']), [], 'two passages that have nothing to do with each other');
});

test('planted: what goes out as a seed is read as its seed, by the public builder\'s own mapping', (t) => {
  if (!fs.existsSync(path.join(ROOT, 'scripts/public-repo/generate.js'))) return t.skip('a tree without the public builder has no seeds: every listed file is itself');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-confirm-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  const policy = (seeds) => put('scripts/public-repo/policy.json', JSON.stringify({ schema: 'mc/public-repo-policy/v1', exclude: [], seeds }));
  const taught = `${TAUGHT['guide.md'][0]}\n`;
  const clean = 'Nothing about sign-in here.\n';
  put('scripts/public-repo/allowlist.txt', 'ROADMAP.md\nguide.md\n');
  policy({ 'ROADMAP.md': 'ROADMAP.md' });
  const sweep = () => { const map = sources(root); return unread(root, shipped(map, root), new Set(), map).map((f) => f.file); };

  put('ROADMAP.md', taught); put('scripts/public-repo/seeds/ROADMAP.md', clean); put('guide.md', clean);
  assert.deepEqual(sweep(), [], 'the workshop\'s own roadmap is not what ships, so it is not read');
  put('ROADMAP.md', clean); put('scripts/public-repo/seeds/ROADMAP.md', taught);
  assert.deepEqual(sweep(), ['ROADMAP.md'], 'the seed is what ships, so a forbidden sentence in it is caught');
  put('scripts/public-repo/seeds/ROADMAP.md', clean); put('guide.md', taught);
  assert.deepEqual(sweep(), ['guide.md'], 'a listed file with no seed is read as itself');
  put('guide.md', clean);
  fs.rmSync(path.join(root, 'scripts/public-repo/seeds/ROADMAP.md'));
  assert.throws(sweep, /ROADMAP\.md goes out as scripts\/public-repo\/seeds\/ROADMAP\.md, which is not here/, 'a name the builder maps and that cannot be read fails, it is never skipped');
  put('scripts/public-repo/policy.json', '{ not json');
  assert.throws(sweep, 'a map that cannot be read fails, it is never taken as empty');
});

test('planted: a published copy reads every listed file as itself, but not its own list of names', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-confirm-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'ci'));
  fs.writeFileSync(path.join(root, LIST), `# list\n${LIST}\nguide.md\nscripts/confirm-email-stays-on.js\nscripts/works-without-it.js\n`);
  fs.writeFileSync(path.join(root, 'guide.md'), `${TAUGHT['guide.md'][0]}\n`);
  const map = sources(root);
  assert.equal(unread(root, [LIST], new Set(), map).length, 1, 'read as text, the list of names would look like a passage');
  assert.deepEqual(unread(root, shipped(map, root), new Set(), map).map((f) => f.file), ['guide.md']);
});

test('planted: a passage that was read counts only word for word', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-confirm-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = '_guides/AUTH_RUNBOOK.md';
  fs.mkdirSync(path.join(root, '_guides'));
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  assert.ok(text.includes('Do not switch\nconfirmation OFF'), 'the sentence this test turns round');
  fs.writeFileSync(path.join(root, file), text.replace('Do not switch\nconfirmation OFF', 'Do switch\nconfirmation OFF'));
  assert.equal(unread(root, [file]).length, 1);
});

test('the runbook sets confirmation ON, asserts it, and puts the code into both email texts', () => {
  const text = fs.readFileSync(path.join(ROOT, '_guides/AUTH_RUNBOOK.md'), 'utf8').replace(/\r/g, '');
  const calls = text.match(/"mailer_autoconfirm":\s*(true|false)/g);
  assert.ok(calls.length >= 1 && calls.every((c) => /false$/.test(c)), calls.join(', '));
  assert.match(text, /Assert in the response: `mailer_autoconfirm == false`/);
  assert.match(text, /`mailer_autoconfirm` is `false`, and `mailer_templates_magic_link_content` and\s+`mailer_templates_confirmation_content` both hold `\{\{ \.Token \}\}`/);
  const old = text.slice(text.indexOf('### 6.1 '), text.indexOf('## 7. '));
  const order = ['asks 🔴 once', 'Enough emails', 'The email text', 'Confirmation on', 'tries it', 'The lock, before', 'Still to do after it: empty the passwords', 'Still to do: everybody out, once', 'does not undo'].map((s) => old.indexOf(s));
  assert.ok(order.every((at, i) => at > (i ? order[i - 1] : 0)), `the steps for an app set up before stand in another order: ${order}`);
});

const UNPROVEN = /\b(delete\s+from|truncate(\s+table)?)\s+"?auth"?\s*\.\s*"?(sessions|refresh_tokens|users)\b|\bupdate\s+"?auth"?\s*\.\s*"?users"?\s+set\b(?![^;`]{0,120}\bwhere\s+id\s*=)/i;

test('no shipped text hands out an unproven command for every account', (t) => {
  assert.match('run `delete from auth.sessions;`', UNPROVEN);
  assert.match('UPDATE auth.users\n  SET encrypted_password = null', UNPROVEN);
  assert.match('update auth.users set encrypted_password = null where encrypted_password is not null', UNPROVEN);
  assert.doesNotMatch('UPDATE auth.users SET encrypted_password = $1 WHERE id = $2', UNPROVEN, 'one row, as the check of the lock does it');
  assert.doesNotMatch('CREATE TRIGGER t BEFORE INSERT OR UPDATE ON auth.users', UNPROVEN);
  const map = sources(ROOT);
  if (!map && isInstalledProject()) return t.skip('an installed project: it carries no publish list');
  assert.ok(map, 'neither scripts/public-repo/allowlist.txt nor ci/public-allowlist.txt is here');
  const found = [...shipped(map), 'CHANGELOG.md'].filter((f) => fs.existsSync(path.join(ROOT, f)) || map.get(f) !== f).filter((f) => UNPROVEN.test(published(ROOT, f, map)));
  assert.deepEqual(found, [], 'the steps say in plain words what is still to do; the command comes after its proof');
});

test("the template's own check passes its tests as a new app gets it", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-confirm-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const from = path.join(ROOT, '_mc', 'templates', 'app-scaffold');
  fs.cpSync(path.join(from, 'scripts', '__fixtures__', 'auth-hardblock'), path.join(root, 'scripts', '__fixtures__', 'auth-hardblock'), { recursive: true });
  for (const f of ['scripts/verify-auth-hardblock.mjs', 'scripts/verify-auth-hardblock.test.mjs', 'supabase/migrations/0001_password_hardblock.sql']) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.copyFileSync(path.join(from, `${f}.tmpl`), path.join(root, f));
  }
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', path.join(root, 'scripts', 'verify-auth-hardblock.test.mjs')], { cwd: root, env, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /ok \d+ - the command itself: OFF fails/);
});
