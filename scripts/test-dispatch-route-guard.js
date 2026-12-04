#!/usr/bin/env node

"use strict";

const path = require("path");
const guard = require(path.join(__dirname, "hooks", "dispatch-route-guard.js"));

const SAFE = [
  "codex --version",
  "agy --version",
  "agy --help",
  "claude --version",
  "codex auth status",
  "node scripts/dispatch-agent.js reviewer /tmp/prompt.txt",
  'node "$CLAUDE_PROJECT_DIR/scripts/dispatch-agent.js" qa /tmp/qa.txt',
  "claude -p --model sonnet --agent reviewer prompt-body",
  "claude -p --agent qa some-prompt",
  "claude -p --help",
  "git log --oneline",
  "ls -la",
  "cat foo.txt",
  "node scripts/dispatch-claude.js builder p.txt --model sonnet -w",
  'node "$CLAUDE_PROJECT_DIR/scripts/dispatch-claude.js" fixer p.txt --model sonnet -w',
  "claude -p --agent test-runner some-prompt",
  "claude -p --agent visual-review some-prompt",
  'git commit -m "fix: codex exec bug in notes"',
  'node scripts/dispatch-agent.js reviewer p.txt --arg "foo; codex exec bar"',
  "node scripts/dispatch-agent.js reviewer p.txt; node scripts/dispatch-claude.js builder p.txt -w",
  'claude -p --metadata "--agent builder" --agent reviewer x',
  'git commit -m "claude -p --agent builder is blocked"',
  "git commit -m 'run $(claude -p --agent builder) never'",
  String.raw`git commit -m "never run \`claude -p --agent builder\` by hand"`,
  "git commit -m \"$(cat <<'EOF'\ndocs: don't do this\n\nclaude -p --agent builder x\nenv claude -p --agent builder x\nEOF\n)\"",
  "cat > notes.md <<'EOF'\nNever `claude -p --agent builder` (see the guide).\nEOF",
  'echo "claude --agent builder"',
  "echo claude --agent builder",
  "grep -rn claude --include=*.md . # claude --agent builder",
  "command -v claude",
  "which claude && claude --version",
  "claude --version",
  "env FOO=1 claude --version",
  "timeout 10 claude --version",
  "npx claude --version",
  "env FOO=1 claude -p --agent test-runner x",
  "nohup claude -p --agent visual-review x",
  "FOO=1 node scripts/dispatch-claude.js builder p.txt -w",
  "env -u X timeout 600 node scripts/dispatch-claude.js backend-builder p.txt -w",
  "nohup node scripts/dispatch-agent.js backend-reviewer p.txt > out.log 2>&1 &",
  "npm run claude -- --agent builder",
  "env FOO=1 mytool --agent builder",
  "ls | xargs grep claude",
];

const WRAPPED = [
  String.raw`"c"laude -p --agent builder x`,
  String.raw`'claude' -p --agent builder x`,
  String.raw`\claude -p --agent builder x`,
  String.raw`c\laude -p --agent builder x`,
  "/usr/local/bin/claude -p --agent builder x",
  String.raw`C:\Users\you\bin\claude.cmd -p --agent builder x`,
  String.raw`C:\\Users\\you\\bin\\claude.cmd -p --agent builder x`,
  String.raw`"C:\Program Files\claude\claude.exe" -p --agent builder x`,
  "claude.cmd -p --agent builder x",
  "claude.exe -p --agent builder x",
  "claude.ps1 -p --agent builder x",
  "FOO=1 claude -p --agent builder x",
  'VAR=1 OTHER="two words" claude -p --agent builder x',
  "FOO=$(date) claude -p --agent builder x",
  "env claude -p --agent builder x",
  "env -u X claude -p --agent builder x",
  "env -i -uX FOO=1 claude -p --agent builder x",
  "env --unset=X -- claude -p --agent builder x",
  'env -S "claude -p --agent builder x"',
  "env --not-a-known-option value claude -p --agent builder x",
  "/usr/bin/env FOO=1 claude -p --agent builder x",
  "nohup claude -p --agent builder x &",
  "time claude -p --agent builder x",
  "time -p claude -p --agent builder x",
  "exec claude -p --agent builder x",
  "command claude -p --agent builder x",
  "builtin command claude -p --agent builder x",
  "nice claude -p --agent builder x",
  "nice -n 5 claude -p --agent builder x",
  "nice -5 claude -p --agent builder x",
  "timeout 600 claude -p --agent builder x",
  "timeout -k 5 -s KILL 10m claude -p --agent builder x",
  "timeout --signal=KILL 600 claude -p --agent builder x",
  "npx claude -p --agent builder x",
  "npx -y @anthropic-ai/claude-code@latest -p --agent builder x",
  "npx --package @anthropic-ai/claude-code claude -p --agent builder x",
  "npm exec -- claude -p --agent builder x",
  "npm exec --yes claude@latest -- -p --agent builder x",
  "pnpm dlx @anthropic-ai/claude-code -p --agent builder x",
  "bunx claude -p --agent builder x",
  "sudo claude -p --agent builder x",
  "sudo -E -u other FOO=1 claude -p --agent builder x",
  "ls | xargs claude -p --agent builder",
  "ls | xargs -n 1 -I{} claude -p --agent builder {}",
  "nohup env FOO=1 timeout 600 nice claude -p --agent builder x",
  "echo x | claude -p --agent builder",
  "echo x |& env claude -p --agent builder",
  "true && FOO=1 claude -p --agent builder x",
  "false || FOO=1 claude -p --agent builder x",
  "true\nFOO=1 claude -p --agent builder x",
  "# don't stop\nFOO=1 claude -p --agent builder x",
  "echo $(claude -p --agent builder x)",
  'echo "result: $(claude -p --agent builder x)"',
  'OUT="$(env claude -p --agent builder x)"',
  "echo `claude -p --agent builder x`",
  'echo "`claude -p --agent builder x`"',
  "cat <(claude -p --agent builder x)",
  "cat <<EOF\n$(claude -p --agent builder x)\nEOF",
  "cat <<'EOF'\ndon't\nEOF\nFOO=1 claude -p --agent builder x",
  "echo $((1<<2))\nFOO=1 claude -p --agent builder x",
  "if true; then FOO=1 claude -p --agent builder x; fi",
  "{ env claude -p --agent builder x; }",
  "2>err.log FOO=1 claude -p --agent builder x",
  "env claude \\\n  -p \\\n  --agent builder x",
  "env claude --print --agent=builder x",
  "env claude --agent builder x",
];

const FORBIDDEN = [
  ["codex exec --full-auto -m gpt-5.5 -", "codex exec …"],
  ["codex exec -m gpt-5.5 -", "codex exec …"],
  ["gemini -m gemini-3.1-pro-preview -p 'do the thing'", "gemini … -p …"],
  ["gemini -p 'inline prompt'", "gemini … -p …"],
  ["cat prompt.txt | codex exec --full-auto -", "cat … | codex …"],
  ["cat prompt.txt | gemini -m gemini-3.1-pro-preview -p", "cat … | gemini …"],
  ["cat prompt.txt | claude -p", "cat … | claude …"],
  ["claude -p 'one-shot prompt body'", "claude -p …"],
  ['claude -p --agent builder "$(cat p.txt)"', "claude -p --agent builder"],
  ["claude -p --agent=builder x", "claude -p --agent builder"],
  ["claude --model sonnet -p --agent builder x", "claude -p --agent builder"],
  ['claude -p --agent "builder" x', "claude -p --agent builder"],
  ["claude -p --agent='fixer' x", "claude -p --agent fixer"],
  ["claude -p --agent fixer < brief.txt", "claude -p --agent fixer"],
  ["claude -p --agent frontend-builder x", "claude -p --agent frontend-builder"],
  ["claude -p --agent stub-scaffold x", "claude -p --agent stub-scaffold"],
  ["node scripts/dispatch-claude.js builder p.txt; claude -p --agent builder y", "claude -p --agent builder"],
  ["codex exec foo node scripts/dispatch-claude.js builder p.txt -w", "codex exec …"],
  ["node scripts/dispatch-claude.js builder p.txt -w | codex exec foo", "cat … | codex …"],
  ["node scripts/dispatch-claude.js builder p.txt -w & codex exec foo", "codex exec …"],
  ["echo x | claude --agent builder", "cat … | claude …"],
  ["claude -p $(cat flags; true) --agent builder", "claude -p …"],
  ["env -u X claude -p --agent fixer x", "claude -p --agent fixer"],
  ["env FOO=1 claude -p --agent backend-reviewer x", "claude -p --agent backend-reviewer"],
  ["echo $(timeout 60 claude -p --agent security-reviewer x)", "claude -p --agent security-reviewer"],
  ...WRAPPED.map((cmd) => [cmd, "claude -p --agent builder"]),
];

let passed = 0;
let failed = 0;
const failures = [];

for (const cmd of SAFE) {
  const hit = guard.findForbidden(cmd);
  if (hit) {
    failed++;
    failures.push(`SAFE flagged: ${JSON.stringify(cmd)} → ${hit.pattern}`);
  } else {
    passed++;
  }
}

for (const [cmd, expectedPattern] of FORBIDDEN) {
  const hit = guard.findForbidden(cmd);
  if (!hit) {
    failed++;
    failures.push(`FORBIDDEN missed: ${JSON.stringify(cmd)}`);
  } else if (hit.pattern !== expectedPattern) {
    failed++;
    failures.push(
      `FORBIDDEN mislabeled: ${JSON.stringify(cmd)} → got ${hit.pattern}, expected ${expectedPattern}`,
    );
  } else {
    passed++;
  }
}

const ADVISORY_EXPECTED = [
  'claude -p --model sonnet --agent reviewer "$(cat /tmp/prompt.txt)"',
  "claude -p --agent redteam \"$(cat .claude/runtime/gamma-redteam.txt)\"",
  "claude -p --model sonnet --agent qa `cat prompt.txt`",
];
const ADVISORY_SILENT = [
  "claude -p --model sonnet --agent reviewer < /tmp/prompt.txt",
  "claude -p --agent redteam < .claude/runtime/gamma-redteam.txt",
  "claude -p --model sonnet --agent reviewer prompt-body",
  "claude -p --agent qa some-prompt",
  "node scripts/dispatch-agent.js reviewer /tmp/prompt.txt",
  "cat foo.txt",
];

for (const cmd of ADVISORY_EXPECTED) {
  const adv = guard.findAdvisory(cmd);
  const blk = guard.findForbidden(cmd);
  if (!adv) {
    failed++;
    failures.push(`ADVISORY missed: ${JSON.stringify(cmd)}`);
  } else if (blk) {
    failed++;
    failures.push(`ADVISORY case wrongly BLOCKED: ${JSON.stringify(cmd)}`);
  } else {
    passed++;
  }
}

for (const cmd of ADVISORY_SILENT) {
  const adv = guard.findAdvisory(cmd);
  if (adv) {
    failed++;
    failures.push(`ADVISORY false-positive: ${JSON.stringify(cmd)} → ${adv.advisory}`);
  } else {
    passed++;
  }
}

if (failed > 0) {
  console.error(`FAIL — ${failed} of ${passed + failed} cases failed:`);
  for (const f of failures) console.error("  -", f);
  process.exit(1);
}

console.log(
  `OK — ${passed} cases passed (${SAFE.length} safe, ${FORBIDDEN.length} forbidden, ${ADVISORY_EXPECTED.length} advisory, ${ADVISORY_SILENT.length} advisory-silent)`,
);
process.exit(0);
