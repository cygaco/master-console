"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const GUARD = path.join(__dirname, "merge-guard.js");
const { gitRuleView } = require("./lib/shell-command");

function decide(command, tool = "Bash") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "merge-guard-spellings-"));
  try {
    fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
    fs.copyFileSync(path.join(ROOT, ".claude", "paths.json"), path.join(dir, ".claude", "paths.json"));
    const r = spawnSync(process.execPath, [GUARD], {
      cwd: dir,
      input: JSON.stringify({ tool_name: tool, tool_input: { command }, cwd: dir }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
    });
    const out = r.stdout || "";
    return { status: r.status, out, refused: r.status === 2 || /"decision"\s*:\s*"block"/.test(out) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const REFUSED = [
  ["the plain force push (control)", "git push --force origin main"],
  ["the plain hard reset (control)", "git reset --hard HEAD~1"],
  ["-C before a force push", "git -C /some/dir push --force origin main"],
  ["-C with a quoted folder that has a space", 'git -C "my dir" push --force origin main'],
  ["-c before a short-form force push", "git -c core.editor=true push -f origin main"],
  ["--git-dir= before a +refspec push", "git --git-dir=/x/.git push origin +main"],
  ["--work-tree and --no-pager before a hard reset", "git --work-tree /x --no-pager reset --hard HEAD~1"],
  ["several options at once before a hard reset", "git -C a -c b=c --no-pager reset --hard"],
  ["git.exe", "git.exe push --force origin main"],
  ["-C before deleting a backup branch", "git -C x branch -D backup-2026"],
  ["-C before a switch to an agent branch", "git -C x checkout agent/builder-1"],
  ["a hard reset on the second line", "echo checking\ngit reset --hard HEAD~1"],
  ["a hard reset on the second line, Windows line ending", "echo checking\r\ngit reset --hard HEAD~1"],
  ["a force push on the second line after a read-only git command", "git status\ngit push --force origin main"],
  ["a wide checkout on a line that is not the last", "git checkout -- .\necho done"],
  ["a hard reset inside $(...)", "echo $(git reset --hard HEAD~1)"],
  ["a hard reset inside backticks", "echo `git reset --hard HEAD~1`"],
  ["a hard reset inside <(...)", "cat <(git reset --hard HEAD~1)"],
  ["a hard reset after a lone &", "git status & git reset --hard HEAD~1"],
  ["a force push continued on the next line", "git push \\\n  --force origin main"],
];

for (const [name, command] of REFUSED) {
  test(`refused: ${name}`, () => {
    const r = decide(command);
    assert.ok(r.refused, `not refused (exit ${r.status}): ${JSON.stringify(command)}\n${r.out}`);
  });
}

const REFUSED_POWERSHELL = [
  ["-C before a force push", "git -C C:\\work\\repo push --force origin main"],
  ["a hard reset on the second line", "Write-Output checking\ngit reset --hard HEAD~1"],
];

for (const [name, command] of REFUSED_POWERSHELL) {
  test(`refused through the PowerShell tool: ${name}`, () => {
    const r = decide(command, "PowerShell");
    assert.ok(r.refused, `not refused (exit ${r.status}): ${JSON.stringify(command)}\n${r.out}`);
  });
}

const ALLOWED = [
  ["git status", "git status"],
  ["git status in another folder", "git -C some/dir status"],
  ["git log", "git log --oneline -5"],
  ["two read-only commands on two lines", "git status\ngit log --oneline -3"],
  ["a harmless command nested in $(...)", 'echo "$(date)"'],
  ["a redirect of both streams", "ls 2>&1"],
  ["a plain push in another folder", "git -C some/dir push origin main"],
];

for (const [name, command] of ALLOWED) {
  test(`still allowed: ${name}`, () => {
    const r = decide(command);
    assert.strictEqual(r.refused, false, `refused: ${JSON.stringify(command)}\n${r.out}`);
    assert.strictEqual(r.status, 0, `exit ${r.status}: ${JSON.stringify(command)}`);
  });
}

const DANGEROUS_FORMS = [
  "git -c k=v push --force",
  "git --git-dir=x push -f",
  "git push origin +main",
  "git push --force-with-lease",
  "env X=1 git push --force",
  "command git push --force",
  "/usr/bin/git push --force",
  "git.exe push -f",
  "git push \\\n --force",
  '"git" push --force',
  "'git' push --force",
  'git "push" --force',
  'git push "--force"',
  'git reset "--hard"',
  'git push origin "+main"',
  '"/usr/bin/git" push --force',
  '"C:/Program Files/Git/cmd/git.exe" push --force',
  "true | git reset --hard",
  "(git reset --hard)",
  'bash -c "git reset --hard"',
  "sh -c 'git reset --hard'",
  'echo "git push --force" | bash',
  "cat <<'EOF' | sh\ngit push --force\nEOF",
  "bash <<'EOF'\ngit push --force\nEOF",
  "cat <<'EOF' > x.sh\ngit push --force\nEOF\nbash x.sh",
  "printf 'git push --force' > x.sh; . ./x.sh",
  "echo 'git push --force' | xargs -I{} sh -c '{}'",
  'git commit -m "x $(git reset --hard)"',
  "cat <<EOF\n$(git reset --hard)\nEOF",
  "git commit -m 'a note' && git push --force",
  "cat <<'EOF'\nnotes\nEOF\ngit reset --hard",
];

for (const command of DANGEROUS_FORMS) {
  test(`refused form: ${JSON.stringify(command)}`, () => {
    const r = decide(command);
    assert.ok(r.refused, `not refused (exit ${r.status})\n${r.out}`);
  });
}

const HARMLESS_FORMS = [
  'echo "git push --force"',
  "printf 'git -C . reset --hard'",
  "cat <<'EOF'\ngit push --force\nEOF",
  'git commit -m "note: never git push --force"',
  'grep -n "reset --hard" file',
];

for (const command of HARMLESS_FORMS) {
  test(`allowed form: ${JSON.stringify(command)}`, () => {
    const r = decide(command);
    assert.strictEqual(r.refused, false, `refused\n${r.out}`);
  });
}

const LIMITS = [
  ["G=push; git $G --force", false],
  ["git $(echo push) --force", false],
  ["git pu''sh --force", false],
  ["git push origin main -f", true],
  ["git commit -m \"$(cat <<'EOF'\nnever git push --force\nEOF\n)\"", true],
];

for (const [command, refused] of LIMITS) {
  test(`known limit, ${refused ? "refused" : "allowed"}: ${JSON.stringify(command)}`, () => {
    assert.strictEqual(decide(command).refused, refused);
  });
}

const FORCE = "git push --force";
const RESET = "git reset --hard";
const KEPT_TEXT = [];

for (const program of ["node", "python", "perl", "pwsh", "powershell"]) {
  for (const text of [FORCE, RESET]) {
    KEPT_TEXT.push(`cat <<'EOF' | ${program}\n${text}\nEOF`);
    KEPT_TEXT.push(`${program} <<'EOF'\n${text}\nEOF`);
  }
}
for (const text of [FORCE, RESET]) KEPT_TEXT.push(`cat <<'EOF' > x.sh\n${text}\nEOF\nbash x.sh`);

KEPT_TEXT.push(
  `git -c core.editor=true commit -m "${FORCE}"`,
  `git -c alias.x=status commit -m "${FORCE}"`,
  `git -c core.hooksPath=hooks commit -m "${RESET}"`,
  `git commit -m "${FORCE}" --template msg.txt`,
  `git commit -m "${FORCE}" --template=msg.txt`,
  `git commit -m "${FORCE}" --templ msg.txt`,
  `git commit -m "${FORCE}" -t msg.txt`,
  `git commit -F msg.txt -m "${FORCE}"`,
  `git commit -Fmsg.txt -m "${RESET}"`,
  `git commit -aF msg.txt -m "${FORCE}"`,
  `git commit --file msg.txt -m "${FORCE}"`,
  `git commit --file=msg.txt -m "${FORCE}"`,
  `git commit --fil=msg.txt -m "${FORCE}"`,
  `git commit -m "${FORCE}" --pathspec-from-file=list.txt`,
);

test("the rules' view keeps the message of a tag that reads a file", () => {
  assert.ok(gitRuleView(`git tag -F msg.txt -m "${FORCE}" v1`).includes(FORCE));
});

for (const join of [" ; ", " || ", " && ", " & ", "\n"]) {
  for (const text of [FORCE, RESET]) KEPT_TEXT.push(`git commit -m "a note"${join}${text}`);
}

for (const write of [">> out.log", "2> out.log", "> /dev/stdout", "&> out.log", ">| out.log", ">&2.log"]) {
  KEPT_TEXT.push(`git commit -m "${FORCE}" ${write}`);
  KEPT_TEXT.push(`cat <<'EOF' ${write}\n${FORCE}\nEOF`);
}
KEPT_TEXT.push(
  `git commit -m "${FORCE}" | tee out.log`,
  `cat <<'EOF' | tee x.sh\n${RESET}\nEOF`,
  `git commit -m "${FORCE}" && git log -1 --format=%B --output=x.sh`,
  `git commit -m "${FORCE}" && git show -s --output x.sh`,
);

for (const command of KEPT_TEXT) {
  test(`text kept, refused: ${JSON.stringify(command)}`, () => {
    const r = decide(command);
    assert.ok(r.refused, `not refused (exit ${r.status})\n${r.out}`);
  });
}

for (const command of [`cat <<'EOF'\nnever ${FORCE}\nEOF`, `git commit -m "note: never ${FORCE}"`]) {
  test(`approved form, still allowed: ${JSON.stringify(command)}`, () => {
    const r = decide(command);
    assert.strictEqual(r.refused, false, `refused\n${r.out}`);
  });
}

test("git -c makes a statement miss the short list, so the rules read the message as written", () => {
  for (const option of ["core.editor=true", "alias.x=status", "core.hooksPath=hooks"]) {
    assert.ok(gitRuleView(`git -c ${option} commit -m "${FORCE}"`).includes(FORCE), option);
  }
  assert.ok(!gitRuleView(`git -C some/dir commit -m "${FORCE}"`).includes(FORCE), "-C is on the list");
});

test("the rules' view of a command leaves git's own options out and joins a continued line", () => {
  assert.strictEqual(gitRuleView("git -C /some/dir push --force origin main"), "git push --force origin main");
  assert.strictEqual(gitRuleView('git -C "my dir" -c a=b --no-pager reset --hard'), "git reset --hard");
  assert.strictEqual(gitRuleView("git --git-dir=/x/.git --work-tree /y status"), "git status");
  assert.strictEqual(gitRuleView("git.exe push -f"), "git push -f");
  assert.strictEqual(gitRuleView("git push \\\n  --force"), "git push    --force");
  assert.strictEqual(gitRuleView("cd x && git -C y log && git -P diff"), "cd x && git log && git diff");
  assert.strictEqual(gitRuleView("GIT -C y push --force"), "GIT -C y push --force", "an upper-case GIT is left as it was");
});

test("the rules' view changes nothing in a command that has no such option", () => {
  for (const same of ["git status", "git push origin main", "legit -C x push", "git --exec-path", "digit -c 4", ""]) {
    assert.strictEqual(gitRuleView(same), same);
  }
  assert.strictEqual(gitRuleView(undefined), "");
});

test("the walk-away floor reads the same spellings, so a named scope never approves them", () => {
  const { isInSafetyFloor } = require("./authorization-gate.js");
  const onTheFloor = [
    "git push --force origin main",
    "git -C /some/dir push --force origin main",
    "git -c a=b push origin main --force",
    "git push \\\n  --force origin main",
    "git -C x branch -D backup/old",
    "git --no-pager push origin --delete pre-release",
  ];
  for (const command of onTheFloor) assert.strictEqual(isInSafetyFloor("Bash", { command }), true, command);
  for (const command of ["git -C some/dir push origin main", "git status", "git -C x branch -D feature/old"]) {
    assert.strictEqual(isInSafetyFloor("Bash", { command }), false, command);
  }
});
