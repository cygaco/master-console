---
description: Quick red team scan — deterministic tools only (deps, routes, CVEs, secrets, config). Fast, no LLM reasoning.
---

# /redteam:scan — Quick Security Scan

Run the Red Team Orchestrator in **quick mode** — deterministic scanning only (personas 1-6). No LLM reasoning, no business logic analysis. Fast pass for CI or pre-commit checks.

## What it does

Dispatches the `redteam` agent with `scan_type: "quick"`, which runs the RT-Scan pass only:

1. **Dependency Auditor** — the `npm audit` output you supply, known CVEs, supply chain risks
2. **Route Scanner** — OWASP Top 10 on all API routes (auth, validation, injection, CSRF)
3. **Next.js CVE Checker** — CVE-2025-29927, React2Shell, middleware bypass
4. **Extension Analyzer** — manifest permissions, content script injection, CSP
5. **Secret Scanner** — exposed API keys, tokens, credentials in source
6. **Config Auditor** — security headers, CORS, CSP, cookie flags

## Execution

1. Discover all relevant files:

```bash
# review-diff.js --names keeps only source and text files of known kinds in a list
# Build file list for scanning
API_ROUTES=$(find src/app/api -name "route.ts" -o -name "route.js" 2>/dev/null | node scripts/dispatch/review-diff.js --names | tr '\n' ', ')
EXTENSION_FILES=$(find extension/ src/extension/ -name "*.ts" -o -name "*.js" -o -name "*.json" 2>/dev/null | node scripts/dispatch/review-diff.js --names | tr '\n' ', ')
CONFIG_FILES="next.config.js,next.config.mjs,next.config.ts,package.json"
echo "API routes: $API_ROUTES"
echo "Extension files: $EXTENSION_FILES"
```

   A `.env` file of any name, a key file or a certificate never goes on this list and is never opened. That such a
   file is tracked or has changed, the reviewer learns by name only: from the tracked-file list (`git ls-files`
   in the repo facts file) and from the top of the diff file. The only env files it reads are `.env.example` and
   `.env.local.example`, which it looks for itself.
   `scripts/checks/public-env-names.js` (step 3b) is the only thing that looks into a `.env` file here: it prints
   file, line and name of the `NEXT_PUBLIC_` variables with SECRET, KEY or TOKEN in the name, never a value.
   (`scripts/checks/secret-file-reads.test.js` keeps such a file out of this page; nothing watches a run.)

2. Read `.claude/agents/engineering/security/reviewer.md` (the security-reviewer) for the RT Orchestrator Template
3. Fill in the template:
   - `{{SCAN_TYPE}}` = `quick`
   - `{{TARGET_SCOPE}}` = `full-stack`
   - `{{FILE_LIST}}` = discovered files from step 1
3b. The security reviewer's spec lists no shell, so before dispatching run `git worktree list`, `git ls-files`,
    `node scripts/dispatch/key-shapes.js` (strings that look like a key, by file and line, never the string),
    `node scripts/checks/public-env-names.js` and (with a lockfile) `npm audit --json` yourself, plus the tests that
    cover the scanned files. Make the diff file with `node scripts/dispatch/review-diff.js --base <base> --head <head>
    --out <file>`, never with a plain `git diff`: it shows only source and text files of known kinds, names every
    other changed file, and masks strings that look like a key. Masking is best effort: common key formats, private
    key blocks in their usual forms, and most values right behind a name such as password, secret, token or api key;
    any other secret is shown. Write the diff file, test result file and repo facts
    file under `.claude/runtime/`, each command's output in the facts file under its own heading
    (`===== git ls-files =====`), and add the `REVIEW INPUTS` block naming them (shape: the reviewer's spec).
    A command-line lab route gets the contents inline.
4. Dispatch the `redteam` agent (if in adhoc mode via Gamma, or directly if in solo mode)
5. Parse the `RedTeamResult` JSON
6. Report findings grouped by severity:
   - **CRITICAL/HIGH** = items requiring immediate attention
   - **MEDIUM** = warnings to address
   - **LOW/INFO** = informational

## Output

Print a summary table:

```
RED TEAM SCAN (quick)
═══════════════════════
Personas: 6 deterministic
Findings: X critical, Y high, Z medium
Gate: PASS / FAIL

CRITICAL:
  RT-001: [description] — [file:line]
  ...

HIGH:
  RT-009: [description] — [file:line]
  ...
```

If CRITICAL or HIGH findings exist, the gate FAILS.
