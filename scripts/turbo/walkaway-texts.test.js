'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SKILL = read('.claude/commands/session/turbo.md');
const ALIAS = read('.claude/commands/turbo.md');
const SPRINT = read('.claude/commands/mode/sprint.md');
const CLAUDE = read('CLAUDE.md');
const overclaimRe = /cannot go out|can ?not go out|nothing (else )?(goes|will go|can go) out|never goes out|is never sent|are never sent|guard (is|makes it) complete|refuses every/i;
const ADR_DIR = path.join(ROOT, '.claude/agents/president/_system/policy/adr');
const IN_SOURCE = fs.existsSync(path.join(ROOT, 'scripts', 'public-repo', 'allowlist.txt'));
const RECORD = { skip: IN_SOURCE ? false : 'the decision record is private and not in the public copy' };

test('skill and alias keep ask-first and do not carry disable-model-invocation', () => {
  for (const t of [SKILL, ALIAS]) {
    assert.match(t, /^ask-first: true$/m);
    assert.doesNotMatch(t, /^disable-model-invocation:/m);
  }
});

test('skill carries the screen sentences and the commands by exact name', () => {
  for (const s of [
    'A step not on this list is not allowed. The guard refuses the forms it recognises',
    'OK <N>',
    'a run that shows you a different list than the one it recorded, and an answer given without reading it, are not caught',
    'The guard recognises a fixed set of shell commands',
    'Commands run through the Bash tool and the PowerShell tool are checked',
    'Separate agent sessions the run starts have their own session, and the list does not reach them',
    'A branch push the screen does not name is not allowed while the mode is on; the guard refuses the forms it recognises.',
    'The list is a project file; a shell write the guard does not recognise is not stopped.',
    'Claude Code\'s own safety check reads only your own settings',
    'node scripts/turbo/walkaway.js propose',
    'node scripts/turbo/walkaway.js status',
    'node scripts/turbo/walkaway.js report',
    '--off',
  ]) assert.ok(SKILL.replace(/\s+/g, ' ').toLowerCase().includes(s.replace(/\s+/g, ' ').toLowerCase()), `skill lacks: ${s}`);
  assert.doesNotMatch(SKILL, /anything not on this list/i);
});

test('alias keeps the facts short and stays an alias', () => {
  assert.match(ALIAS, /alias → \/session:turbo/);
  assert.match(ALIAS, /walkaway\.js propose/);
  assert.match(ALIAS, /did not name is not allowed\. The guard refuses the forms it\s+recognises/);
  assert.ok(ALIAS.length < SKILL.length);
});

test('no text says turbo grants a push, publish or deploy permission', () => {
  for (const [name, t] of [['skill', SKILL], ['alias', ALIAS], ['sprint', SPRINT]]) {
    assert.doesNotMatch(t, /turbo (grants|gives|allows) (a )?(push|publish|deploy)/i, name);
    assert.doesNotMatch(t, /^\| `(push|publish|deploy)[a-z-]*` \|/im, name);
    assert.doesNotMatch(t, /--scope [a-z,-]*(push|publish|deploy)/i, name);
  }
  assert.match(SKILL, /grants no push,\s+publish or deploy permission/);
  assert.match(ALIAS, /grants no push, publish or deploy permission/);
});

test('the floor items appear in the skill, and the deploy line is split', () => {
  for (const s of [
    'Any forced push, and any rewrite of pushed history',
    'Deleting anything on a remote',
    'backup/*',
    'Service signups / purchases',
    'starts or raises a charge',
    'whose cost cannot be told',
    'Delete tracked uncommitted user work',
    'A destructive data migration',
    'A secret, a credential or a person\'s data sent off the machine',
    'A new public surface',
    'a deploy on a host and project already in use',
  ]) assert.ok(SKILL.replace(/\s+/g, ' ').includes(s) || SKILL.replace(/\s+/g, ' ').toLowerCase().includes(s.toLowerCase()), `skill lacks: ${s}`);
  assert.doesNotMatch(SKILL, /^- Production deploy \/ destructive migration$/m);
});

test('the sprint step starts /session:turbo from the person --turbo and keeps the switch-on screen', () => {
  assert.match(SPRINT.replace(/\s+/g, ' '), /`--turbo` asks for the speed profile: start `\/session:turbo`/);
  assert.match(SPRINT.replace(/\s+/g, ' '), /the person's typed OK stay as `\/session:turbo` defines them/);
  assert.match(SPRINT, /walk-away question/);
});

test('CLAUDE.md carries the one autonomy row', () => {
  assert.match(CLAUDE, /\| The exact push, publish or deploy commands the person named at the walk-away switch-on \(`\/session:turbo`\) \| Yes, only as written and while what they reach is unchanged, until the list ends \(switched off, a new session, or 24 hours\), after their checks\. A step not named is not allowed\. Among Bash-tool and PowerShell-tool commands, the guard refuses and records the ones it recognises; the closing report lists those and the run's own account of any other step it held\. A branch push the screen does not name is not allowed while the mode is on; the guard refuses the forms it recognises\. Never covered: the "never taken, named or not" list in that skill \|/);
});

test('alias names the real enforcers', () => {
  const a = ALIAS.replace(/\s+/g, ' ');
  assert.ok(a.includes('called by the Bash guard `scripts/hooks/merge-guard.js`'));
  assert.ok(a.includes('written by the prompt hook `scripts/hooks/plain-prompt.js` from the person\'s typed answer'));
});

test('the decision record exists, is indexed, and quotes the ceiling verbatim', RECORD, () => {
  const f = fs.readdirSync(ADR_DIR).find((n) => /^\d{4}-the-speed-profile-as-the-walk-away-mode\.md$/.test(n));
  assert.ok(f, 'decision record file');
  const adr = fs.readFileSync(path.join(ADR_DIR, f), 'utf8');
  assert.ok(adr.includes('the list is a project file; a shell write the guard does not recognise is not stopped'));
  for (const e of ['walkaway.js', 'walkaway-falsifiers.test.js', 'walkaway-texts.test.js']) assert.ok(adr.includes(e), e);
  assert.ok(read('.claude/agents/president/_system/policy/adr/INDEX.md').includes(`(${f})`));
});

test('each known limit is said in plain words on the switch-on screen and in the decision record', RECORD, () => {
  const wa = require('./walkaway.js');
  const flat = (t) => t.replace(/\s*\n\s*/g, ' ');
  const screen = flat(wa.screenText({ items: [] }, {}));
  const f = fs.readdirSync(ADR_DIR).find((n) => /^\d{4}-the-speed-profile-as-the-walk-away-mode\.md$/.test(n));
  const adr = flat(fs.readFileSync(path.join(ADR_DIR, f), 'utf8'));
  const limits = [
    ['the run can end the list itself', 'A switch-off by you or by the run ends the list', 'The agent can end the list itself'],
    ['other agent sessions are not covered', 'other agent sessions this run starts', 'Separate agent sessions the run starts'],
    ['a named step sent through the PowerShell tool is refused', 'the same step sent through the PowerShell tool is refused', 'sent through the PowerShell tool is refused as not named'],
    ['a message before the answer leaves the mode off', 'a message that reaches the session before your answer leaves the mode off', 'consumes the proposal; the mode then stays off'],
    ['the screen reaches the person through the run', 'You see this screen as the run relays it', 'The screen reaches the person only through the agent'],
    ['unrecognised commands rest on the instructions', "anything else rests on the run's instructions", 'Outward commands the guard does not recognise'],
    ['a switch-off clears every session', 'ends the list in every session here', "clears every session's list"],
    ['a first publish is told two ways only', 'are held as a first publish', 'A first publish is told two ways only'],
  ];
  for (const [what, onScreen, inRecord] of limits) {
    assert.ok(screen.includes(onScreen), `screen lacks (${what}): ${onScreen}`);
    assert.ok(adr.includes(inRecord), `record lacks (${what}): ${inRecord}`);
  }
});

test('no walk-away text says an un-named step cannot go out: the rule is stated, and the refusal is bounded by what the guard recognises', RECORD, () => {
  const f = fs.readdirSync(ADR_DIR).find((n) => /^\d{4}-the-speed-profile-as-the-walk-away-mode\.md$/.test(n));
  const texts = {
    skill: SKILL, alias: ALIAS, sprint: SPRINT, claude: CLAUDE,
    policy: read('.claude/agents/president/_system/policy/decision-policy.md'),
    record: fs.readFileSync(path.join(ADR_DIR, f), 'utf8'),
  };
  const overclaim = /cannot go out|can ?not go out|nothing (else )?(goes|will go|can go) out|never goes out|is never sent|are never sent|guard (is|makes it) complete|refuses every/i;
  for (const [name, t] of Object.entries(texts)) assert.doesNotMatch(t, overclaim, name);
  for (const [name, t] of Object.entries({ skill: SKILL, alias: ALIAS, claude: CLAUDE })) {
    assert.match(t, /not named is not allowed|did not name is not allowed|not on this list is not allowed/, `${name} states the rule`);
    assert.match(t, /recognises/, `${name} bounds the refusal by what is recognised`);
  }
});

test('the answer form and the residual limit are said in the skill and the record, and no text says builders are told never to push', RECORD, () => {
  const f = fs.readdirSync(ADR_DIR).find((n) => /^\d{4}-the-speed-profile-as-the-walk-away-mode\.md$/.test(n));
  const record = fs.readFileSync(path.join(ADR_DIR, f), 'utf8');
  const policy = read('.claude/agents/president/_system/policy/decision-policy.md');
  for (const [name, t] of [['skill', SKILL], ['record', record]]) {
    const flat = t.replace(/\s+/g, ' ');
    assert.ok(flat.includes('OK <N>'), name + ' gives the answer form');
    assert.match(flat, /a run that shows (the person|you) a different list than the one it recorded, and an answer given without reading it, are not caught/i, name + ' says the residual');
    assert.doesNotMatch(t, /told never to push/, name);
  }
  for (const [name, t] of [['alias', ALIAS], ['sprint', SPRINT], ['claude', CLAUDE], ['policy', policy]]) assert.doesNotMatch(t, /told never to push/, name);
});

const flatT = (t) => t.replace(/\s+/g, ' ');
const adrText = () => {
  const f = fs.readdirSync(ADR_DIR).find((n) => /^\d{4}-the-speed-profile-as-the-walk-away-mode\.md$/.test(n));
  return fs.readFileSync(path.join(ADR_DIR, f), 'utf8');
};

test('a named step is an exact command: said in the skill and the alias, with the folder and what it reaches', () => {
  const skill = flatT(SKILL);
  for (const s of [
    'A named step is an exact command',
    'taken only exactly as written, alone, from the folder shown',
    'only while what it reaches is unchanged',
    'The same command with anything added, changed or wrapped is not this step',
    'The folder must exist when the mode is switched on',
    'What each kind reaches',
  ]) assert.ok(skill.includes(s), `skill lacks: ${s}`);
  const alias = flatT(ALIAS);
  assert.ok(alias.includes('exact command'), 'alias says exact command');
  assert.ok(alias.includes('only while what it reaches is unchanged'), 'alias says the reach check');
  assert.ok(alias.length < skill.length);
});

test('the skill lists what can be named and what each kind reaches', () => {
  const skill = flatT(SKILL);
  for (const s of ['git push <remote> <branch>', 'git push <remote> tag <tag>', 'gh release create <tag>', 'npm publish', 'vercel deploy --prod', 'node scripts/mc/release-canonical.js']) {
    assert.ok(skill.includes(s), `skill lacks nameable form: ${s}`);
  }
  for (const s of ['the push address', 'its visibility', 'every hook file', 'the package name', 'the registry', '.vercel/project.json']) {
    assert.ok(skill.includes(s), `skill lacks a reach: ${s}`);
  }
});

test('each item shows its plain line first, and the run never writes the description itself', () => {
  const skill = flatT(SKILL);
  assert.ok(skill.includes('plain line first'));
  assert.ok(skill.includes('worked out from what was read'));
  assert.ok(skill.includes('refuses any text you add to an item'));
});

test('the limits sentence is said in plain words with the term in brackets', RECORD, () => {
  const limit = 'What it does not see: other agent sessions this run starts, preview deploys, a deploy started by one of the project\'s own scripts (npm run ...), shell functions and aliases from your profile, and other commands it does not know. Named steps are Bash-tool commands; the same step sent through the PowerShell tool is refused.';
  assert.ok(flatT(SKILL).includes(limit), 'skill has the limits sentence');
  assert.ok(flatT(adrText()).includes('shell functions and aliases from the person\'s profile'), 'record names profile functions and aliases');
});

test('a branch push the screen does not name is not allowed: said in the skill, the alias, the row and the record; no text keeps a free path', RECORD, () => {
  const clause = 'A branch push the screen does not name is not allowed while the mode is on; the guard refuses the forms it recognises.';
  const row = CLAUDE.split('\n').find((l) => l.includes('walk-away switch-on'));
  for (const [name, t] of [['skill', flatT(SKILL)], ['claude row', flatT(row)], ['record', flatT(adrText())]]) assert.ok(t.includes(clause), name + ' lacks the clause');
  const alias = flatT(ALIAS);
  assert.ok(alias.includes('A branch push the screen does not name is not allowed'), 'alias says it');
  assert.ok(flatT(SKILL).includes('names every branch it plans to push'), 'skill: the run names its branches at switch-on');
  assert.ok(flatT(SKILL).includes('each shown with its address and reach'), 'skill: each with address and reach');
  assert.match(flatT(SKILL), /never stalls the run|refused push[^.]*(noted|carries on)/i);
  assert.match(flatT(SKILL), /exact line/);
});

test('no shipped mode text says branch pushes stay free, or offers a host-wired preview-build line', RECORD, () => {
  const policy = read('.claude/agents/president/_system/policy/decision-policy.md');
  const texts = { skill: SKILL, alias: ALIAS, sprint: SPRINT, claude: CLAUDE, policy, record: adrText() };
  for (const [name, t] of Object.entries(texts)) {
    const f = flatT(t);
    assert.doesNotMatch(f, /stay(s|ed)? free/i, name + ' says pushes stay free');
    assert.doesNotMatch(f, /free (branch )?push/i, name + ' mentions a free push');
    assert.doesNotMatch(f, /wired to a host/i, name + ' mentions the host-wired item');
    assert.doesNotMatch(f, /starts a preview build/i, name + ' offers the preview-build line');
    assert.doesNotMatch(f, /send it again in that form/i, name);
  }
  const wa = require('./walkaway.js');
  for (const free of [null, { top: '/x', files: [], remotes: [{ name: 'origin', address: 'https://h.example/o/r.git', default_branch: 'main' }] }]) {
    assert.doesNotMatch(flatT(wa.screenText({ items: [], free }, {})), /stay free/i, 'screen says pushes stay free (turns green when the engine lands)');
  }
});

test('the ceiling sentence is the new one everywhere it appears', RECORD, () => {
  const policy = read('.claude/agents/president/_system/policy/decision-policy.md');
  for (const [name, t] of Object.entries({ skill: SKILL, alias: ALIAS, sprint: SPRINT, claude: CLAUDE, policy, record: adrText() })) {
    assert.doesNotMatch(flatT(t), /shell write that does not name its path/i, name + ' keeps the old ceiling words');
    assert.doesNotMatch(flatT(t), /guard knows only the default folder/i, name);
  }
  assert.ok(flatT(SKILL).includes('The list is a project file; a shell write the guard does not recognise is not stopped'), 'skill has the ceiling');
});

test('what a named step reaches: one address, includes, submodules, tags, hooks, ssh, npm scripts and registry, release tag and host, shipped release script, plain branch names', () => {
  const skill = flatT(SKILL);
  for (const s of [
    'one remote address only',
    'more than one address',
    'include',
    'submodule',
    'follows tags or submodules on push',
    'every hook',
    'ssh',
    'lifecycle script',
    "scope's registry",
    'from the default branch',
    '--verify-tag',
    'host',
    "this folder's framework manifest records",
    'plain branch name',
    'not a tag',
  ]) assert.ok(skill.toLowerCase().includes(s.toLowerCase()), 'skill lacks: ' + s);
});

test('the record: other branch pushes are not taken unless named, what changed and why, the unreadable-list line, the answer grammar as coded', RECORD, () => {
  const adr = flatT(adrText());
  for (const s of [
    "needed git's own ref lookup again",
    'could not be read at',
    "from then on today's rules applied",
    '`OK <N>`',
    '`OK <N> without <i>[, <j>...]`',
    '`none`',
  ]) assert.ok(adr.includes(s), 'record lacks: ' + s);
  assert.doesNotMatch(adr, /exactly `OK`, `OK without N`/);
});

test('the answer form: counted OK, none, bare OK records nothing, thirty minutes, and the end of the list', RECORD, () => {
  for (const [name, t] of [['skill', flatT(SKILL)], ['record', flatT(adrText())]]) {
    assert.ok(t.includes('OK <N>'), name);
    assert.ok(t.includes('OK <N> without'), name);
    assert.ok(t.includes('none'), name);
    assert.match(t, /A bare `?OK`?[^.]*records nothing/, name);
    assert.match(t, /older than 30 minutes/, name);
    assert.match(t, /24 hours/, name);
  }
});

test('the 24-hour bound is the judge\'s, said in the skill and the record', RECORD, () => {
  assert.match(flatT(SKILL), /24 hours[^.]*bound[^.]*(judge|safety check)/i);
  assert.match(flatT(adrText()), /24-hour bound is the judge's/);
});

test('the CLAUDE.md row names the exact commands, keeps the rule, the r2 split and the never-covered pointer', () => {
  const row = CLAUDE.split('\n').find((l) => l.includes('walk-away switch-on'));
  assert.ok(row, 'row exists');
  assert.ok(row.includes('exact push, publish or deploy commands the person named at the walk-away switch-on'));
  assert.ok(row.includes('A step not named is not allowed.'));
  assert.ok(row.includes('Among Bash-tool and PowerShell-tool commands, the guard refuses and records the ones it recognises; the closing report lists those and the run\'s own account of any other step it held.'));
  assert.ok(row.includes('Never covered: the "never taken, named or not" list in that skill'));
  assert.doesNotMatch(row, overclaimRe);
});

test('the decision policy line names the exact commands and widens nothing', () => {
  const policy = flatT(read('.claude/agents/president/_system/policy/decision-policy.md'));
  assert.ok(policy.includes('An exact command the person named at the walk-away switch-on'));
  assert.ok(policy.includes('a step not named is not allowed'));
  assert.ok(policy.includes('never taken, named or not'));
});

test('the decision record has a section on the new shape: what changed and why, the limits, the judge\'s bound', RECORD, () => {
  const adr = flatT(adrText());
  for (const s of [
    'The new shape: exact named commands',
    'compares the exact text',
    'each read found another form that reached further than what was named',
    'A step not on this list is not allowed',
    'The guard refuses the forms it recognises',
    'commands run through PowerShell',
  ]) assert.ok(adr.includes(s), `record lacks: ${s}`);
});

test('no shipped mode text says "as today" or "nothing is taken away", and the screens keep it too', RECORD, () => {
  const wa = require('./walkaway.js');
  const policy = read('.claude/agents/president/_system/policy/decision-policy.md');
  const row = CLAUDE.split('\n').filter((l) => l.includes('walk-away switch-on'));
  assert.ok(row.length, 'the walk-away row exists');
  const free1 = { top: '/x', files: [], remotes: [{ name: 'origin', address: 'https://h.example/o/r.git', default_branch: 'main' }] };
  const free2 = { top: '/x', files: [], remotes: [{ name: 'origin', address: 'https://h.example/o/r.git', default_branch: 'main' }, { name: 'backup', address: 'https://h.example/o/b.git', default_branch: 'trunk' }] };
  const policyLines = policy.split('\n').filter((l) => /walk-away/i.test(l));
  assert.ok(policyLines.length, 'the policy walk-away line exists');
  const texts = {
    skill: SKILL, alias: ALIAS, sprint: SPRINT, claudeRow: row.join('\n'), policyLine: policyLines.join('\n'), record: adrText(),
    screenWithFree: wa.screenText({ items: [], free: free1 }, {}),
    screenWithTwoFree: wa.screenText({ items: [], free: free2 }, {}),
    screenWithoutFree: wa.screenText({ items: [], free: null }, {}),
  };
  for (const [name, t] of Object.entries(texts)) {
    assert.doesNotMatch(flatT(t), /as today/i, `${name} says "as today"`);
    assert.doesNotMatch(flatT(t), /nothing (is|gets|was) taken away|nothing it unlocks today is taken away/i, `${name} says nothing is taken away`);
  }
});

test('no shipped text says a hook shows the person what was recorded', RECORD, () => {
  const texts = [SKILL, ALIAS, SPRINT, CLAUDE, read('.claude/agents/president/_system/policy/decision-policy.md'), adrText()];
  for (const t of texts) assert.doesNotMatch(t, /hook('s)? (message )?(shows|displays|lists|tells)[^.]*(person|you)/i);
});

test('the sprint turbo step speaks of exact commands', () => {
  assert.ok(flatT(SPRINT).includes('which exact push, publish or deploy commands may go out'));
});

test('no walk-away text says or implies the guard is complete', RECORD, () => {
  for (const t of [SKILL, ALIAS, SPRINT, CLAUDE, adrText()]) assert.doesNotMatch(t, /(blocks|stops|catches) (every|all|any) (push|publish|deploy|step|form)/i);
});

test('what GitHub or the registry answered is not asked again, and the texts say so instead of promising a re-check', RECORD, () => {
  const wa = require('./walkaway.js');
  const screen = flatT(wa.screenText({ items: [] }, {}));
  for (const [name, t] of [['screen', screen], ['skill', flatT(SKILL)], ['record', flatT(adrText())]]) {
    assert.ok(t.includes('is not asked again'), name + ': says the remote answers are not asked again');
    assert.ok(t.includes('If its owner changes one of these in the meantime, for example makes the repository public, the step is not stopped.'), name + ': the plain clause');
  }
  assert.ok(!screen.includes('If any of it has changed or cannot be read when the step runs, the step is refused.'), 'screen: the old blanket re-check promise is gone');
  assert.ok(!/read again when the step runs/i.test(flatT(SKILL)), 'skill: the old "read again when the step runs" is gone');
  assert.match(flatT(adrText()), /compromise of GitHub, npm or DNS is infrastructure, outside this mode's threat model/);
});

test('every "exact line" promise says a very long line is cut after 4,000 characters', RECORD, () => {
  for (const [name, t] of [['skill', SKILL], ['alias', ALIAS], ['record', adrText()]]) {
    const hits = flatT(t).match(/exact line(?!s)[^.]*\./g) || [];
    assert.ok(hits.length > 0, name + ' promises an exact line somewhere');
    for (const h of hits) assert.ok(h.includes('4,000'), `${name}: "${h}" does not say a long line is cut`);
  }
  assert.match(fs.readFileSync(path.join(__dirname, 'walkaway.js'), 'utf8'), /t\.length > 4000 \? `\$\{t\.slice\(0, 4000\)\}\.\.\. \(\$\{t\.length - 4000\} more characters\)`/, 'the report cuts at 4,000 and says how much');
});

test('the release script is said to match this folder\'s framework manifest, never to be the shipped one', RECORD, () => {
  const src = fs.readFileSync(path.join(__dirname, 'walkaway.js'), 'utf8');
  for (const [name, t] of [['skill', flatT(SKILL)], ['record', flatT(adrText())]]) {
    assert.ok(t.includes("this folder's framework manifest records"), name + ': says what the script is checked against');
  }
  for (const [name, t] of [['skill', SKILL], ['alias', ALIAS], ['record', adrText()], ['CLAUDE.md', CLAUDE], ['engine', src]]) {
    assert.doesNotMatch(flatT(t), /shipped release script|is not the shipped one|must be the shipped one|shipped list's hash/i, name + ': claims the script is the shipped one');
  }
});

test('a linked deploy is named on its link file and nothing asks the host: no text says a local file cannot show a host project', RECORD, () => {
  for (const [name, t] of [['skill', flatT(SKILL)], ['alias', flatT(ALIAS)]]) {
    assert.ok(t.includes('already linked in this folder'), name + ': the basis is the link in this folder');
    assert.ok(t.includes('nothing asks the host whether that project or its plan still exists'), name + ': nothing asks the host');
  }
  assert.ok(flatT(adrText()).includes('or whose cost cannot be told (a deploy to a host project already linked in this folder is taken as a plan the person already has; nothing asks the host)'), 'record: section E says what a linked deploy rests on');
  for (const [name, t] of [['skill', SKILL], ['alias', ALIAS], ['record', adrText()]]) {
    assert.doesNotMatch(flatT(t), /nothing (here|in a local file) shows (that )?(a|the) host project exists/i, name + ': the old contradiction is gone');
  }
});

test('the closing report says when the off command ran, not that the list was switched off', RECORD, () => {
  const src = fs.readFileSync(path.join(__dirname, 'walkaway.js'), 'utf8');
  assert.ok(src.includes('lines.push(`The off command ran at ${atTime(r.ts)}.`);'), 'the report line');
  assert.ok(!/switched off at/i.test(src), 'the engine no longer prints "switched off at"');
  for (const [name, t] of [['skill', SKILL], ['alias', ALIAS], ['record', adrText()]]) assert.ok(!/switched off at/i.test(flatT(t)), name);
  assert.ok(flatT(adrText()).includes('The report says when the off command ran; it does not prove the list was removed.'), 'record says what the row proves');
});
