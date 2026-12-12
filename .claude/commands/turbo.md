---
description: "[alias → /session:turbo] Pre-authorize a session batch of high-impact actions via permissions.allow entries. Removes the keyboard cadence for repeat approvals."
user-invocable: true
ask-first: true
---

# /turbo

> **Canonical name is `/session:turbo`**.
> This root
> `/turbo` stays as a working alias so `/mode:<solo|adhoc|oneshot> --turbo` and
> muscle memory keep working — same engine (`scripts/turbo/apply.js`), same scopes
> + safety floor. For the speed-cadence levers, see `/session:turbo`.

Pre-authorize a batch of high-impact actions for a bounded time window. Designed
to remove the "yes manifest", "yes destructive-git" keyboard cadence
in batch work sessions, while preserving a hard safety floor that nothing can
bypass.

Also invoked by `/mode:<solo|adhoc|oneshot>` when `--turbo` is passed; see those skill bodies for per-mode default scopes.

The skill is a thin wrapper around `scripts/turbo/apply.js`. The apply script
snapshots `.claude/settings.json`, additively merges curated `permissions.allow`
entries by scope, writes a runtime state file with a TTL, and prints status.
It grants no push, publish or deploy permission. The walk-away mode asks one question at
switch-on (`node scripts/turbo/walkaway.js propose` prints the screen); you answer `OK <N>`, `OK <N> without <i>` or `none`. A named step is an exact command: it is taken only exactly as written, alone, from the folder shown, and only while what it reaches is unchanged. A step you did not name is not allowed. The guard refuses the forms it
recognises and reports them at the end, each with its exact line, a very long one cut after 4,000 characters (`node scripts/turbo/walkaway.js report`); the rest rests on the run's instructions. A branch push the screen does not name is not allowed while the mode is on; the guard refuses the forms it recognises, and a refused push never stalls the run. Forced pushes,
deletes on a remote, spend, sign-ups and anything new and public are never taken, named or not; the guard refuses the forms it recognises. It reads the PowerShell tool as it reads Bash (a named step sent through PowerShell is refused). It does not see other agent sessions the run starts, preview deploys, npm run scripts or commands it does not know (the full list is in `/session:turbo`);
the walk-away list ends at `--off`, a new session or 24 hours, and a switch-off is recorded for the report, on a best-effort basis. It checks (read-only) whether the operator's user settings
trust this repository and, if not, prints `node scripts/operator/trust-my-repos.js`
for the operator to run — a dry run by default; `--write` applies it (see `/session:turbo`).
Pair with the registered `scripts/hooks/authorization-gate.js` PreToolUse hook
so project guards (merge-guard, sprint-tracker-guard, etc.) also honor the
authorization while it is active.

## Inputs

```text
/turbo [--scope <csv>|all] [--ttl <duration>] [--reason "<text>"] [--off|--status]
```

- `--scope <csv>` — comma-separated scope vocab (see below). Default: `manifest-edit,write-jsonl,worktree-ops`. There is no push scope.
- `--scope all` — every scope except those in the safety floor.
- `--ttl <duration>` — e.g. `30m`, `60m`, `2h`. Default: `60m`.
- `--reason "<text>"` — operator-readable reason logged with the authorization.
- `--off` — restores `.claude/settings.json` from the pre-`/turbo` snapshot, deletes the runtime authorization file and removes the walk-away list; the switch-off is recorded for the closing report.
- `--status` — prints active scopes, TTL remaining, snapshot path, bypass counter.

## Scope vocabulary

| Scope | Pattern category |
|---|---|
| `manifest-edit` | Edits / writes to `.claude/manifest.json` |
| `destructive-git` | `git rm`, `git reset --hard` (still safety-floored) |
| `node-e-fs` | `node -e` invocations that write files (temporarily reopens the file-write anti-pattern) |
| `write-jsonl` | `.jsonl` file writes |
| `worktree-ops` | `git worktree` operations |

## Safety floor (NEVER bypassed, even with `--scope all`)

- Forced push to the default branch
- Delete branches matching `backup/*` or `pre-*`
- Service signups / purchases
- API spend ≥ 5 USD per session
- Beta consultation `ESCALATE` returns
- Delete tracked uncommitted user work
- A step that starts or raises a charge, or whose cost cannot be told, and any destructive migration (an ordinary deploy of a host project already linked in this folder, with no change of plan and no new resource, is allowed only when named at switch-on, and nothing asks the host whether that project or its plan still exists; a fly or wrangler deploy cannot be named)

The permission layer's floor is enforced in `scripts/turbo/apply.js` and `scripts/hooks/authorization-gate.js`. The walk-away refusals are in `scripts/turbo/walkaway.js`, called by the Bash guard `scripts/hooks/merge-guard.js`. The named list is written by the prompt hook `scripts/hooks/plain-prompt.js` from the person's typed answer; a shell command that calls the hook's code is not stopped.

## Procedure

### 1. Apply

```bash
node scripts/turbo/apply.js --scope manifest-edit,write-jsonl --ttl 60m --reason "<text>"
```

Snapshots settings.json on first apply per session, additively merges
`permissions.allow` entries by scope, writes the runtime state.

### 2. Work

Drive your batch. Matched tool calls auto-allow via the harness `permissions.allow`
path. With the `authorization-gate.js` hook registered, project guards also
short-circuit and emit `type=auth-bypass` audit events to `paths.eventsFile`.

### 3. Status

```bash
node scripts/turbo/apply.js --status
```

Prints active scopes, TTL remaining, granted_at, expires_at, snapshot path,
and bypass counter.

### 4. Off

```bash
node scripts/turbo/apply.js --off
```

Restores `.claude/settings.json` from snapshot and deletes the runtime
authorization file. Idempotent.

## Outputs

| Artifact | Path |
|---|---|
| Pre-turbo settings snapshot | `.claude/runtime/settings-pre-turbo.json` |
| Active authorization state | `.claude/runtime/authorization.json` |
| Modified harness settings | `.claude/settings.json` (additive `permissions.allow`) |
| Audit events | `paths.eventsFile` (`type=auth-bypass`) |

## Recovery

If a session crashes mid-apply:

1. Read `.claude/runtime/authorization.json` to see the active state.
2. `node scripts/turbo/apply.js --status` for a human-readable view.
3. `node scripts/turbo/apply.js --off` to revert from snapshot.
4. If the snapshot is missing or `settings.json` is malformed, `git restore .claude/settings.json` and re-apply.

## Limitations honestly documented

1. **The harness classifier may still prompt for some actions even with the right `permissions.allow` entry.** Some classifier heuristics are richer than allow rules; `/turbo` removes ~70% of session friction, not 100%.
2. **TTL is advisory.** No cron auto-runs `--off`. Operator runs `--off` manually, or the next `/turbo` invocation restores from snapshot first.
3. **`permissions.allow` entries persist across sessions until removed.** `--off` cleans up; manual cleanup is `git restore .claude/settings.json`.

## Reference

`scripts/turbo/apply.js`, `scripts/turbo/install-hook.js`, `scripts/hooks/authorization-gate.js`, `scripts/operator/trust-my-repos.js` (operator-run).

Sibling skill: `/fewer-permission-prompts` (transcript-mined long-term harness tuning).
This skill is the short-term batch authorization counterpart.
