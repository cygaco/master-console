---
description: Passive QA scan on recent git diff changes — checks for 7 failure-mode signatures
---

# /qa:check — Passive QA Scan

Scan recently changed files for failure-mode signatures. Fast, targeted, run after every code change.

## Input

`$ARGUMENTS` — Optional: git ref range (default: HEAD~1..HEAD). Example: `main..HEAD`

## Procedure

### Step 1: Get Changed Files

Run `git diff --name-only ${ARGUMENTS || "HEAD~1..HEAD"}`. Filter to `.ts`, `.tsx`, `.js`, `.md` files.

If no changed files, report:
```json
{"scan_type": "passive", "files_checked": 0, "findings": [], "clean_personas": ["stale-reader", "phantom-render", "cascade-amplifier", "gate-dodger", "zombie-agent", "spec-ghost", "silent-misconfig"], "summary": "No files changed."}
```

### Step 1b: Write the review inputs

The reviewer specs list no shell (it takes effect in a session whose role files carry this change), so you
are the conductor: before spawning, run the tests that cover the changed files and write three files under
`.claude/runtime/`: the diff of the range from Step 1, the test result file (each command, its exit code, the
tail of its output) and the repo facts file (`git worktree list`; `git ls-files`; `npm audit --json` when a
lockfile exists). Make the diff file with `node scripts/dispatch/review-diff.js --base <base> --head <head> --out
<file>`, never with a plain `git diff`: the reviewer may run at another lab. It shows only source and text files of
known kinds, names every other changed file, and masks strings that look like a key. Masking is best effort: common key
formats, private key blocks in their usual forms, and most values right behind a name such as password, secret, token
or api key; any other secret is shown.
`scripts/checks/secret-file-reads.test.js` checks the shipped pages and scripts for this; nothing watches a run. Name
the files at the end of the prompt:

```
--- REVIEW INPUTS (written by the conductor; you have no shell) ---
root: <absolute path of the checkout under review>
branch: <branch name, or "detached">
head: <full commit id under review>
base: <full commit id the change is compared against>
diff file: <absolute path>  (made by scripts/dispatch/review-diff.js: changed source and text files of known kinds; every other changed file is named at its top, not shown)
test result file: <absolute path>  (the conductor's own test runs: each command, its exit code, the tail of its output)
repo facts file: <absolute path, or "none">  (git worktree list; git ls-files; npm audit --json when a lockfile exists)
--- END REVIEW INPUTS ---
```

### Step 2: Spawn QA Agent

Spawn the QA agent (`.claude/agents/product/quality/qa-reviewer.md`) with:

**Agent type:** qa

**Prompt:**
Run a PASSIVE scan on these changed files:
[list the files from Step 1]
[the REVIEW INPUTS block from Step 1b]

Check each file against all 7 personas. Return the structured JSON result.
scan_type must be "passive".

### Step 3: Log Findings

For each finding in the result, log to the event system. Use a cross-platform approach (Windows-safe):
```bash
node scripts/events/record.js add qa --json "${finding_json}"
```

If shell quoting is problematic, write the findings list to `.claude/runtime/qa-findings.json` (with the Write tool) and log it from there:
```bash
node scripts/events/record.js add qa --each --file .claude/runtime/qa-findings.json
```

### Step 4: Report

Display the JSON result. If any finding has severity "high", prominently warn:
"HIGH severity findings — fix before commit."
