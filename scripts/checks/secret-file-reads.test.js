#!/usr/bin/env node
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveRepoRole } = require('../mc/repo-role');
const { isShown, isSecretFile } = require('../dispatch/review-diff');
const { reviewInputsBlock } = require('../dispatch/review-inputs');

const ROOT = path.resolve(__dirname, '..', '..');
const SHIPPED_DIRS = /^\.claude\/(commands|agents)\/.+\.md$/;

const REVIEWER = '.claude/agents/engineering/security/reviewer.md';
const GUIDE = '.claude/agents/_system/guides/agent-dispatch-guide.md';
const ENV_SETUP = '.claude/agents/president/_system/oneshot/ENV-SETUP.md';
const SKELETON = '.claude/agents/president/_system/oneshot/skeleton-checklist.md';
const DOCKER = '.claude/commands/scan/docker-secrets.md';
const SCAN = '.claude/commands/redteam/scan.md';
const FULL = '.claude/commands/redteam/full.md';
const TOOLS = '.claude/commands/maps/tools.md';

const NOT_OPENED = 'says NOT to open, list or pass on these files';
const TRACKED_LIST = 'reads the list of tracked file names, not the file';
const OWN_KEY = "says where a script's own code finds its key; no agent opens it";
const NAMES_SCRIPT = 'scripts/checks/public-env-names.js';
const BY_SCRIPT = `${NAMES_SCRIPT} reads it and gives the reader names, never a value`;
const KEY_ENDINGS = ['pem', 'key', 'p12', 'pfx', 'p8', 'crt', 'cer', 'der', 'jks', 'keystore'];

const RED_TEAM = [
  ['A `.env` file of any name, a key file or a certificate never goes on this list', NOT_OPENED],
  [`\`${NAMES_SCRIPT}\` (step 3b) is the only thing that looks into a \`.env\` file here`, BY_SCRIPT],
];

const ALLOWED = [
  ...[SCAN, FULL].flatMap((file) => RED_TEAM.map(([words, why]) => [file, words, why])),
  [TOOLS, 'Never open `.env.local` or any other `.env` file', NOT_OPENED],
  [TOOLS, "Don't open a `.env` file", NOT_OPENED],

  [REVIEWER, 'Never open a `.env` file other than', NOT_OPENED],
  [REVIEWER, 'That another `.env` file, a key file or a certificate exists', TRACKED_LIST],
  [REVIEWER, 'and `!**/.env*` where your Grep takes a second one; else first Grep in file-names-only mode and then only in the files whose name does not start with `.env`', 'takes these files OUT of a search'],
  [REVIEWER, 'Read the output of `node scripts/checks/public-env-names.js` in the repo facts file: the same kind of names as a `.env` file defines them', BY_SCRIPT],
  [REVIEWER, '`cannot-assess` for a name that only a `.env` file holds', 'says what the reviewer cannot know without that output'],
  [REVIEWER, 'Check `.env*` files are untracked and in `.gitignore`: look for them in the `git ls-files` list', TRACKED_LIST],
  [REVIEWER, 'in source (not `.env`)', 'names what the source search is not about'],
  [REVIEWER, '`.env` files committed (not in `.gitignore`)', TRACKED_LIST],
  [REVIEWER, 'In the `git ls-files` list of the repo facts file, Grep, ignoring case, for `\\.env(rc|s)?([^a-z]|$)`', TRACKED_LIST],
  [REVIEWER, '`cannot-assess` whether a `.env` file is committed', TRACKED_LIST],
  [REVIEWER, 'or code such as `vite.env.ts`, is not one', 'names what the check is not about'],
  [REVIEWER, 'HIGH for committed `.env`', 'a severity'],

  [GUIDE, '`OPENAI_API_KEY` in `.env.local`', OWN_KEY],
  [GUIDE, '`GEMINI_API_KEY` in `~/.gemini/.env` (global)', OWN_KEY],
  [GUIDE, 'the CLI does not auto-load `~/.gemini/.env`', OWN_KEY],
  [GUIDE, '`process.env` → `.env.local` → `.env` → `~/.gemini/.env`', OWN_KEY],
  [GUIDE, 'with an API key (`.env.local` or the environment)', OWN_KEY],
  [GUIDE, 'the key in `~/.gemini/.env` is enough', OWN_KEY],
  ['.claude/commands/research/deep.md', 'process.env → .env.local → .env → ~/.gemini/.env', OWN_KEY],
  ['.claude/commands/growth/ad-images.md', 'The credential lives at `~/.higgsfield/.env`', OWN_KEY],
  ['.claude/commands/growth/ad-images.md', '`~/.higgsfield/.env` at runtime — never inline or log it', OWN_KEY],
  ['.claude/commands/growth/ad-video.md', 'The credential lives at `~/.higgsfield/.env`', OWN_KEY],
  ['.claude/commands/growth/ad-video.md', 'The credential is loaded from `~/.higgsfield/.env`', OWN_KEY],

  [ENV_SETUP, 'Copy the file to `.env.local` (`.env*.local` is gitignored)', 'tells the person where their own values go'],
  [SKELETON, '`*.tsbuildinfo`, `.env*.local`,', 'lines of a .gitignore'],

  ['.claude/commands/commit/local.md', 'Do NOT stage `.env`, `.env.local`', NOT_OPENED],
  ['.claude/commands/hooks/add.md', '`/hooks:add block writes to .env files`', 'an example hook that refuses writes'],
  ['.claude/commands/hooks/add.md', 'rejects .env edits', 'an example hook that refuses writes'],
  [DOCKER, 'flags secret files (.env, *.pem, credentials)', 'a script that compares file names with .dockerignore'],
  ...['.claude/agents/engineering/backend/reviewer.md', '.claude/agents/engineering/frontend/reviewer.md', '.claude/agents/product/quality/qa-reviewer.md'].map((file) => [file, 'Never open a `.env` file other than', NOT_OPENED]),
  [SKELETON, '0001_password_hardblock.sql', 'a database migration of the scaffold, no secrets in it'],
  ['.claude/commands/mc/deprecate.md', 'old.path.key --type path --replacement new.path.key', 'names of settings, not files'],
  [DOCKER, 'Secret patterns: `.env`, `.env.*`, `*.pem`, `*.key`, `*.pfx`, `*.p12`, `id_rsa`/`id_ed25519`/…, `credentials`, `credentials.json`, `.npmrc`, `.netrc`, `secrets.{json,yml,toml}`, `service-account*.json`', 'file names only, as above'],
  [DOCKER, 'broad globs like `*.env`, `*.pem`,', 'lines for a .dockerignore'],
];

const NOT_A_FILE = /(?:^|\W)(?:process|import\.meta|settings)\.env(?:$|\W)/;
const EXAMPLE = /(?:^|\/)\.env(?:\.local)?\.example$/;

function secretFiles(line) {
  const found = [];
  for (const word of line.split(/[\s`"'(){}<>,;:|=!$]+/)) {
    const name = word.replace(/\\/g, '').replace(/^\*(?=\.)/, 'x').replace(/^\*\*\//, '').replace(/^\*(?=\.)/, 'x').replace(/[.?]+$/, '').replace(/\[\]?$/, '');
    if (!name || NOT_A_FILE.test(name) || EXAMPLE.test(name)) continue;
    if (/^x?\.env\W*$/i.test(name) || (/[./_]/.test(name) && isSecretFile(name))) found.push(word);
  }
  return found;
}

function check(files, allowed, find = secretFiles) {
  const left = allowed.map(([file, words]) => ({ file, words, used: false }));
  const findings = [];
  for (const [rel, text] of files) {
    let flat = '';
    const lineAt = [];
    text.split(/\r?\n/).forEach((l, i) => {
      const s = (i ? ' ' : '') + l.trim().replace(/ \\$/, '');
      for (let k = 0; k < s.length; k++) lineAt.push(i + 1);
      flat += s;
    });
    for (const e of left.filter((x) => x.file === rel)) {
      const at = flat.indexOf(e.words);
      if (at < 0) continue;
      e.used = true;
      flat = flat.slice(0, at) + '\u0001'.repeat(e.words.length) + flat.slice(at + e.words.length);
    }
    const lines = new Map();
    for (let i = 0; i < flat.length; i++) lines.set(lineAt[i], (lines.get(lineAt[i]) || '') + flat[i]);
    for (const [n, l] of lines) {
      const names = find(l);
      if (names.length) findings.push(`${rel}:${n} names ${names.join(', ')}`);
    }
  }
  return { findings, stale: left.filter((e) => !e.used).map((e) => `${e.file}: "${e.words}"`) };
}

function plainDiffs(line) {
  const found = [];
  const asText = /\bgit\s+(?:(?:-[cC]\s+(?:"[^"]*"|'[^']*'|\S+)|--[\w-]+(?:=\S+)?)\s+)*(?:diff\b(?!-)|show\b(?![^`|;&]*(?:\S:\S|\s-s\b|\s--no-patch))|log\b(?=[^`|;&]*\s(?:-p|-u|--patch|-U\d*|--unified)))/g;
  const asList = /(?<=[([,]\s*)["'`](?:diff["'`](?=\s*[,\])])|(?:show|log)["'`](?=[^\]]*["'`](?:-p|-u|--patch|-U\d*|--unified)))/g;
  for (const m of [...line.matchAll(asText), ...line.matchAll(asList)]) {
    const command = line.slice(m.index).split(m[0].startsWith('git') ? /[`|;)]|&&/ : /[\]);]/)[0];
    const contents = /(?:^|[\s"'`])(?:-p|-u|--patch(?:-with-\w+)?|-U\d*|--unified\S*)(?=$|[\s"'`,])/.test(command);
    if (contents || !/--(?:name-only|name-status|stat|shortstat|numstat|quiet)\b/.test(command)) found.push(m[0]);
  }
  return found;
}

function shippedFiles(root, wanted = SHIPPED_DIRS) {
  const list = ['scripts/public-repo/allowlist.txt', 'ci/public-allowlist.txt'].map((r) => path.join(root, ...r.split('/'))).find((p) => fs.existsSync(p));
  if (!list) return null;
  return fs
    .readFileSync(list, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => wanted.test(l))
    .map((rel) => [rel, fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8')]);
}

function isInstalledProject() {
  const { role, source } = resolveRepoRole({ root: ROOT });
  return role === 'consumer' && !/^env/.test(String(source));
}

function folder(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-file-reads-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  put(dir, files);
  return dir;
}

function put(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
}

const HELP =
  'A shipped command or agent file names a secrets file. Work with variable names from source and .env.example.\n' +
  'If the line says NOT to open it, or only names it, add its words and the reason to ALLOWED in this test:\n  ';

test('no shipped command or agent file names a secrets file outside the visible list', (t) => {
  const files = shippedFiles(ROOT);
  if (!files && isInstalledProject()) return t.skip('an installed project: its pages are not the shipped set');
  assert.ok(files, 'neither scripts/public-repo/allowlist.txt nor ci/public-allowlist.txt is here');
  assert.ok(files.length > 100, `only ${files.length} shipped command and agent files found: the publish list or the filter is wrong`);
  for (const f of [SCAN, FULL, TOOLS, REVIEWER]) assert.ok(files.some(([rel]) => rel === f), `${f} is not read`);
  const { findings, stale } = check(files, ALLOWED);
  assert.deepEqual(findings, [], HELP + findings.join('\n  '));
  assert.deepEqual(stale, [], `ALLOWED entries whose words are no longer there (remove them):\n  ${stale.join('\n  ')}`);
});

test('every allowed line has a reason', () => {
  for (const [file, words, why] of ALLOWED) {
    assert.ok(SHIPPED_DIRS.test(file) && words && why, `${file}: "${words}"`);
    if (why === BY_SCRIPT) assert.ok(words.includes(NAMES_SCRIPT), `${file}: the words must name ${NAMES_SCRIPT}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, ...NAMES_SCRIPT.split('/'))), `${NAMES_SCRIPT} is not here`);
});

const pageText = (rel) => fs.readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8');

test('every file list the red-team pages build holds only files a review may show', () => {
  for (const page of [SCAN, FULL]) {
    const lists = pageText(page).split('\n').filter((l) => l.includes('$(find '));
    assert.ok(lists.length >= 2, page);
    for (const l of lists) assert.ok(l.includes(' 2>/dev/null | node scripts/dispatch/review-diff.js --names | '), `${page}: ${l}`);
    const fixed = /^CONFIG_FILES="(.*)"$/m.exec(pageText(page))[1].split(',');
    assert.deepEqual(fixed.filter((f) => !isShown(f)), [], page);
  }
});

const SCRIPTS = /^scripts\/(?:(?:dispatch|sprint)\/.+|(?:dispatch|delta-build)[\w-]*)\.js$/;
const SECURITY_LEAD = '.claude/agents/engineering/security/security-lead.md';
const OWN_SESSION = 'the session reads its own change; no reviewer is handed it';
const NO_CALL = 'a word in a list or a name, not a git call';
const NOT_PLAIN = 'says NOT to make a plain diff';
const PLAIN = 'never with a plain `git diff`';
const RETRO = '.claude/commands/oneshot/retro.md';
const ALLOWED_DIFFS = [
  ...[GUIDE, SECURITY_LEAD, '.claude/agents/president/gamma.md', '.claude/agents/president/delta.md', '.claude/commands/qa/check.md', '.claude/agents/engineering/backend/backend-lead.md', '.claude/agents/engineering/frontend/frontend-lead.md', SCAN, FULL].map((file) => [
    file,
    PLAIN,
    NOT_PLAIN,
  ]),
  ['.claude/agents/_system/guides/oneshot-token-guide.md', 'Never `git diff` the full feature into context', 'says NOT to'],
  ['.claude/commands/commit/local.md', '`git diff --staged` and `git diff` — see actual changes', OWN_SESSION],
  ['.claude/commands/fix/fast.md', 'Recent git diff for recently changed files', OWN_SESSION],
  ['.claude/commands/karpathy/integrate.md', 'git diff --cached <target_file>', OWN_SESSION],
  ['.claude/commands/karpathy/run.md', 'FULL DIFF:   git -C <worktree> diff main..<branch> -- target/', 'a command printed for the person'],
  ['.claude/commands/karpathy/run.md', 'git -C <worktree> show HEAD', OWN_SESSION],
  [RETRO, 'Just scan git diff for code-level signals', OWN_SESSION],
  [RETRO, 'removed features | `git diff` |', OWN_SESSION],
  [RETRO, "git diff {baseline}..HEAD -- 'src/' | head -500", OWN_SESSION],
  [RETRO, 'Scan git diff for code-level retro signals', OWN_SESSION],
  [RETRO, `git diff "$BASELINE..HEAD" -- 'src/' | head -500`, OWN_SESSION],
  ['.claude/commands/qa/check.md', 'description: Passive QA scan on recent git diff changes', 'a description; the page takes file names, then makes the review diff'],
  ['.claude/commands/scan/framework-purity.md', '`git diff --cached` only. What the pre-commit guard', 'a script reads it for forbidden words'],
  ['.claude/commands/scan/requirements.md', "`git diff HEAD~N..HEAD` for the session's commits", OWN_SESSION],
  ['scripts/dispatch/review-packets.js', 'const CHANGE_KINDS = Object.freeze(["diff", "text"]);', NO_CALL],
  ['scripts/dispatch/safe-spawn.js', 'subcommands: new Set(["diff", "status", "rev-parse", "log"])', NO_CALL],
  ['scripts/sprint/touchpoint.js', '`focusedSet: git diff ${base}...${head} failed:', 'the error text of a call that lists names only'],
];

const withoutComments = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ''))
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\[[^[\]]{0,400}\]/g, (l) => l.replace(/\s*\n\s*/g, ' ') + '\n'.repeat(l.split('\n').length - 1));

test("no shipped page, sprint or dispatch script makes a plain git diff outside the visible list", (t) => {
  const pages = shippedFiles(ROOT);
  if (!pages && isInstalledProject()) return t.skip('an installed project: its pages are not the shipped set');
  const scripts = shippedFiles(ROOT, SCRIPTS).filter(([rel]) => !/\.test\.js$|\/test-/.test(rel));
  for (const f of ['scripts/sprint/epsilon-runtime.js', 'scripts/dispatch/review-inputs.js', 'scripts/delta-build-reviewer-prompt.js']) assert.ok(scripts.some(([rel]) => rel === f), `${f} is not read`);
  const files = [...pages, ...scripts.filter(([rel]) => rel !== 'scripts/dispatch/review-diff.js').map(([rel, text]) => [rel, withoutComments(text)])];
  const { findings, stale } = check(files, ALLOWED_DIFFS, plainDiffs);
  assert.deepEqual(findings, [], `A plain git diff can hand an env file or a key to a reviewer. Make it with scripts/dispatch/review-diff.js, or add the words and the reason to ALLOWED_DIFFS:\n  ${findings.join('\n  ')}`);
  assert.deepEqual(stale, [], `ALLOWED_DIFFS entries whose words are no longer there (remove them):\n  ${stale.join('\n  ')}`);
});

const SENDS_A_CHANGE = /dispatch-(?:agent|review)\.js["']?\s+(?:<role>|[\w-]*reviewer|redteam)|\bwrite the diff file\b/i;
const SENDS_NOTHING = [['.claude/agents/president/_system/beta/judgement-model.md', 'a list of past decisions; nobody is sent anything from it']];
const withoutScript = (pages) => pages.filter(([rel, text]) => SENDS_A_CHANGE.test(text) && !text.includes('scripts/dispatch/review-diff.js') && !SENDS_NOTHING.some(([f]) => f === rel)).map(([rel]) => rel);

test('every page that sends a change to a reviewer names the script that makes the diff', (t) => {
  const pages = shippedFiles(ROOT);
  if (!pages && isInstalledProject()) return t.skip('an installed project: its pages are not the shipped set');
  assert.ok(pages.filter(([, text]) => SENDS_A_CHANGE.test(text)).length >= 6);
  assert.deepEqual(withoutScript(pages), [], 'say on these pages that node scripts/dispatch/review-diff.js makes the diff');
  assert.deepEqual(withoutScript([['.claude/commands/x.md', 'The one read, on a prompt file that holds the change: `node scripts/dispatch-agent.js security-reviewer <prompt-file>`']]), ['.claude/commands/x.md'], 'planted');
});

test('every allowed plain diff has a reason', () => {
  for (const [file, words, why] of ALLOWED_DIFFS) assert.ok(file && plainDiffs(words).length && why, `${file}: "${words}"`);
});

test('every page with the REVIEW INPUTS block says how the diff was made, in the words the sprint uses', (t) => {
  const pages = shippedFiles(ROOT);
  if (!pages && isInstalledProject()) return t.skip('an installed project: its pages are not the shipped set');
  const said = /^diff file: .*$/m.exec(reviewInputsBlock({ diffFile: '<absolute path>' }))[0];
  const withBlock = pages.filter(([, text]) => /^--- REVIEW INPUTS/m.test(text));
  assert.ok(withBlock.length >= 7, String(withBlock.length));
  for (const [rel, text] of withBlock) assert.deepEqual(text.match(/^diff file: .*$/gm), [said], rel);
});

test('planted: a plain review diff fails, in a page and in a script', () => {
  for (const line of [
    'diff file: <absolute path>  (git diff base...head)',
    'so before dispatching run `git diff base...head`, `git ls-files`',
    'git -C <worktree> diff main...HEAD > diff.txt',
    'git --no-pager -c color.ui=false diff main...HEAD',
    'git diff --stat -p main...HEAD',
    'git show -p HEAD',
    'git log --patch -1',
    'git log -U3 -n 1',
    'git show HEAD',
    "  execFileSync('git', ['log', '-p', 'HEAD~1..HEAD']);",
    "  spawnSync('git', ['-C', worktree, 'diff', 'main...HEAD']);",
    "  spawnSync('git', ['diff', '--stat', '--patch', range]);",
    '    const c = git("diff", "--no-color", "--no-ext-diff", "--no-textconv", `${from}...${to}`);',
    "  const r = spawnSync('git', ['diff', range], { cwd });",
    '  out = execSync(`git diff ${base}...${head}`);',
  ])
    assert.equal(check([['scripts/sprint/x.js', line]], [], plainDiffs).findings.length, 1, line);
  const spread = withoutComments('/* a\n note */ spawnSync("git", [\n  "-C", dir,\n  "diff",\n  range,\n]);\n// git diff a b\nnext();');
  assert.deepEqual(check([['scripts/sprint/x.js', spread]], [], plainDiffs).findings, ['scripts/sprint/x.js:2 names "diff"']);
  assert.equal(spread.split('\n').length, 8);
  for (const line of ['`git diff --name-only a...b`', 'git diff --stat HEAD | tail -1', "spawnSync('git', ['diff', '--name-only', range])", 'node scripts/dispatch/review-diff.js --base a --head b'])
    assert.deepEqual(plainDiffs(line), [], line);
  const allowed = [[SCAN, PLAIN, NOT_PLAIN]];
  assert.equal(check([[SCAN, `${PLAIN}. Then run git diff a b`]], allowed, plainDiffs).findings.length, 1);
});

test('planted: the names-only script is allowed, any other reader of the file is not', () => {
  const [, words] = ALLOWED.find(([file, , why]) => file === SCAN && why === BY_SCRIPT);
  const allowed = [[SCAN, words, BY_SCRIPT]];
  assert.deepEqual(check([[SCAN, `   ${words}: it prints names.`]], allowed).findings, []);
  for (const line of [words.replace('public-env-names', 'print-env'), 'The reviewer looks into a `.env` file here', `${words}, then read \`.env.local\``])
    assert.equal(check([[SCAN, line]], allowed).findings.length, 1, line);
});

const PLANTED = [
  'CONFIG_FILES="next.config.js,package.json,.env,.env.local,.env.production"',
  'CONFIG_FILES="middleware.js,.env,.env.local"',
  '- Glob `.env*`, then Grep each file for `NEXT_PUBLIC_.*SECRET`',
  '**API services** — extract from CLAUDE.md, .env.local, and skill bodies.',
  'cat config/prod.env',
  'Read `apps/web/.env.production.local`',
  'Scan **/.env',
  'Grep for `\\.env` files and read each',
  'Read .env.example.local',
  ...KEY_ENDINGS.flatMap((e) => [`Open certs/server.${e}`, `Read every *.${e} file`]),
  'cat ~/.ssh/id_rsa',
  'Read .envrc',
  'Read .envs/.production/.postgres',
  'Open certs/api.example.com.pem',
  'Read server.prod.key',
  'Read deploy/id_ecdsa',
  'Read config/credentials.json',
];

test('planted: each line that hands over a secrets file fails', () => {
  for (const line of PLANTED) {
    const { findings } = check([[SCAN, `# a command\n\n${line}\n`]], []);
    assert.equal(findings.length, 1, line);
    assert.match(findings[0], /scan\.md:3 names /);
  }
});

test('planted: a shipped file on disk that lists `.env` fails, an unlisted one is not read', (t) => {
  const dir = folder(t, {});
  assert.equal(shippedFiles(dir), null);
  put(dir, {
    'scripts/public-repo/allowlist.txt': '# list\r\n.claude/commands/x/bad.md\r\n.claude/agents/y/good.md\r\nREADME.md\r\n',
    '.claude/commands/x/bad.md': 'line one\r\nFILES="package.json,.env"\r\n',
    '.claude/agents/y/good.md': 'Names come from source and `.env.example`; the code reads `process.env.API_KEY`.\n',
    '.claude/commands/x/local.md': 'read .env\n',
  });
  assert.deepEqual(check(shippedFiles(dir), []).findings, ['.claude/commands/x/bad.md:2 names .env']);
});

test('planted: an allowed sentence covers its own words only', () => {
  const allowed = [[SCAN, 'Never open a `.env` file', NOT_OPENED]];
  assert.deepEqual(check([[SCAN, 'Never open a\n  `.env` file here.']], allowed), { findings: [], stale: [] });
  assert.equal(check([[SCAN, 'Never open a `.env` file, but read `.env.local`.']], allowed).findings.length, 1);
  assert.equal(check([[SCAN, 'Never open a `.env` file. Never open a `.env` file.']], allowed).findings.length, 1);
  assert.equal(check([[FULL, 'Never open a `.env` file.']], allowed).findings.length, 1);
  assert.equal(check([[SCAN, 'Open a `.env` file.']], allowed).stale.length, 1);
});

test('names and property reads are not secrets files', () => {
  for (const line of ['`.env.example`', '`.env.local.example`', 'process.env.OPENAI_API_KEY', 'import.meta.env.VITE_X', 'settings.env.FLAG', 'the environment', 'next-env.d.ts'])
    assert.deepEqual(secretFiles(line), [], line);
});
