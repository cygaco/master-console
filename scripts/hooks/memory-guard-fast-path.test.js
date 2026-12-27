"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const GUARD = path.join(__dirname, "memory-guard.js");
const STORE = ".claude/project/memory/learnings.jsonl";

function decide(command) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-guard-fast-path-"));
  try {
    fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
    fs.copyFileSync(path.join(ROOT, ".claude", "paths.json"), path.join(dir, ".claude", "paths.json"));
    const r = spawnSync(process.execPath, [GUARD], {
      cwd: dir,
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: dir }),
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
  ["a plain overwrite (control)", `echo x > ${STORE}`],
  ["cat redirected onto the store", `cat notes.txt > ${STORE}`],
  ["git output redirected onto the store", `git log --oneline > ${STORE}`],
  ["grep output redirected onto the store", `grep -r todo src > ${STORE}`],
  ["an overwrite after a read-only command and a semicolon", `ls -la ; echo x > ${STORE}`],
  ["an overwrite on the line after a read-only command", `ls -la\necho x > ${STORE}`],
  ["an overwrite on the line after a read-only command, Windows line ending", `ls -la\r\necho x > ${STORE}`],
  ["an overwrite after a read-only command and a lone &", `ls -la & echo x > ${STORE}`],
  ["an overwrite inside a longer && chain that starts read-only", `cd . && cat notes.txt > ${STORE} && ls`],
  ["find -delete", `find ${STORE} -delete`],
  ["find -exec rm with +", `find ${STORE} -exec rm {} +`],
  ["find -execdir with +", `find .claude -name learnings.jsonl -execdir shred -u {} +`],
  ["find -okdir", `find .claude -name learnings.jsonl -okdir rm {} +`],
  ["find with a quoted -delete", `find ${STORE} "-delete"`],
  ["find -fprint onto the store", `find . -name x -fprint ${STORE}`],
  ["find -fprintf onto the store", `find . -fprintf ${STORE} x`],
  ["find -fls onto the store", `find . -fls ${STORE}`],
  ["git checkout of the store", `git checkout -- ${STORE}`],
  ["git restore", `git restore ${STORE}`],
  ["git rm", `git rm -f ${STORE}`],
  ["git mv", `git mv ${STORE} old.jsonl`],
  ["git clean", `git clean -fdx ${STORE}`],
  ["git stash", `git stash push -- ${STORE}`],
  ["git reset", `git reset --hard HEAD -- ${STORE}`],
  ["git apply", `git apply --include=${STORE} change.patch`],
  ["git with -C before a writing subcommand", `git -C . checkout HEAD -- ${STORE}`],
  ["git diff writing its output onto the store", `git diff --output=${STORE}`],
  ["a writing git part after a read-only part", `cat ${STORE} && git restore ${STORE}`],
  ["a writing find part after a read-only part", `ls && find ${STORE} -delete`],
  ["a writing program after a read-only part", `cd . && sed -i d ${STORE}`],
  ["node -e", `node -e "require('fs').unlinkSync('${STORE}')" query`],
  ["node --print", `node --print "require('fs').rmSync('${STORE}')//query"`],
  ["node --eval renaming the store to a name with query in it", `node --eval="require('fs').renameSync('${STORE}','query.bak')"`],
  ["a move after a read-only command", `ls && mv ${STORE} old.jsonl`],
  ["a copy over the store", `cd . && cp empty.txt ${STORE}`],
  ["tee over the store", `ls && tee ${STORE}`],
  ["a delete beside an unrelated append", `ls >> list.txt && rm ${STORE}`],
];

for (const [name, command] of REFUSED) {
  test(`refused: ${name}`, () => {
    const r = decide(command);
    assert.ok(r.refused, `not refused (exit ${r.status}): ${JSON.stringify(command)}\n${r.out}`);
  });
}

const ALLOWED = [
  ["reading the store", `cat ${STORE}`],
  ["counting its lines, errors discarded", `wc -l ${STORE} 2>/dev/null`],
  ["a read-only chain", `cd . && tail -n 5 ${STORE} && ls`],
  ["searching it through a pipe", `grep foo ${STORE} | head -3`],
  ["copying its content into another file", `cat ${STORE} > copy.txt`],
  ["both streams joined while reading", `cat ${STORE} 2>&1`],
  ["finding it", `find .claude -name learnings.jsonl`],
  ["git log of it", `git log --oneline -- ${STORE}`],
  ["git status, diff and show of it", `git status && git diff ${STORE} && git show HEAD:${STORE}`],
  ["git -C reading it", `git -C . diff --stat -- ${STORE}`],
  ["git add and commit that mention it", `git add ${STORE} && git commit -m "restored learnings.jsonl"`],
  ["git rm --cached only unstages", `git rm --cached ${STORE} && echo done`],
  ["a backup copy of it", `cp ${STORE} backup.jsonl`],
  ["unstaging it", `git restore --staged ${STORE} && git reset HEAD ${STORE}`],
  ["an append beside an unrelated delete", `rm old.txt && echo x >> ${STORE}`],
  ["switching branch, then reading it", `git checkout main && cat ${STORE}`],
  ["a commit message that names a delete", `git add a.txt && git commit -am "rm learnings.jsonl no more"`],
  ["the events query helper", `node scripts/events/cli.js query --source ${STORE}`],
];

for (const [name, command] of ALLOWED) {
  test(`still allowed: ${name}`, () => {
    const r = decide(command);
    assert.strictEqual(r.refused, false, `refused: ${JSON.stringify(command)}\n${r.out}`);
    assert.strictEqual(r.status, 0, `exit ${r.status}: ${JSON.stringify(command)}`);
  });
}
