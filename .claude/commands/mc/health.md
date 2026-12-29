---
description: Verify MC installation — checks every system, reports green/yellow/red with plain-English fixes
---

# /mc:health — Installation Health Check

Verify that MC is properly installed and all systems are functional. Reports each system as green (working), yellow (degraded), or red (broken) with clear fix instructions.

## Procedure

Run ALL checks below. For each, report the status and any fix needed.

### 1. Directory Structure
Check these directories exist:
- `.claude/` — main config directory
- `.claude/project/events/` — event log
- `.claude/project/memory/` — learnings, traces, systems
- `.claude/project/maps/` — relationship graphs
- `.claude/project/reference/` — reasoning frameworks
- `.claude/runtime/` — session state
- `.claude/agents/` — agent definitions
- `.claude/commands/` — skills (slash commands)
- `scripts/hooks/` — hook implementations
- `scripts/hooks/lib/` — shared hook libraries

If any missing: RED — "Run the MC installer again or create the directory manually. If this project's first build was started here, first move `.mc/first-build.json` and `.mc/first-build` out of the project and put them back afterwards. If an update stopped part way, the installer will not run: from the project folder, undo that update with `node <your Master Console folder>/scripts/mc/update.js --rollback <id> --target .`, where `<id>` is the name of its folder under `.mc/transactions/`, then run the update again."

### 2. Core Files
Check these files exist:
- `.claude/paths.json` — centralized path registry
- `.claude/manifest.json` — project configuration
- `.claude/settings.json` — hook registrations
- `CLAUDE.md` — framework identity doc

If paths.json missing: RED
If manifest.json missing: YELLOW — "Run the installer again (`node ../master-console/scripts/mc-setup.js .`). If this project's first build was started here, first move `.mc/first-build.json` and `.mc/first-build` out of the project and put them back afterwards. If an update stopped part way, the installer will not run: from the project folder, undo that update with `node <your Master Console folder>/scripts/mc/update.js --rollback <id> --target .`, where `<id>` is the name of its folder under `.mc/transactions/`, then run the update again."
If settings.json missing: RED — "Hooks won't fire without this."
If CLAUDE.md missing: YELLOW — "The system works but Alex won't have identity context."

### 3. Hooks
Read `.claude/settings.json` and verify hooks are registered for (to tell which script an entry runs, read its `args`; in older entries the path is inside `command`):
- `SessionStart` — at least 1 hook
- `UserPromptSubmit` — the plain-words prompt hook (`plain-prompt.js`) should be here
- `PreToolUse` — security and guard hooks
- `PostToolUse` — session tracker, edit watcher
- `Stop|SessionEnd|StopFailure` — session stop

For each missing lifecycle event: YELLOW — "Some automation won't work."
If no hooks at all: RED — "Hooks are the backbone. Re-run the installer. If this project's first build was started here, first move `.mc/first-build.json` and `.mc/first-build` out of the project and put them back afterwards. If an update stopped part way, the installer will not run: from the project folder, undo that update with `node <your Master Console folder>/scripts/mc/update.js --rollback <id> --target .`, where `<id>` is the name of its folder under `.mc/transactions/`, then run the update again."

### 3.5 Agent-teams setting
`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "1"` in the `env` block of `.claude/settings.json` switches on agent teams, the named helpers that sprint and adhoc modes work with; it is an experimental switch of Claude Code itself, which leaves agent teams off unless it is set.

Read `.claude/settings.json` and report `settings.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`. A teammate is created by spawning a named background subagent via `Agent(run_in_background: true)`; `/mode:vibe` documents the persistent β/γ teammates and `SendMessage`.

If it is `"1"`: GREEN — "Agent teams are on."
If it is ABSENT or any other value: YELLOW — "The agent-teams setting is not \"1\" in .claude/settings.json (the environment can still set it). Re-run setup to put the framework's setting back; a value in `.claude/settings.local.json` takes precedence over it."

### 3.6 Adhoc team hygiene
Run `node scripts/checks/adhoc-team-hygiene.js`. Flags any `~/.claude/teams/*` whose members carry a `-N` de-dup suffix (`Beta (β)-2`) or reference a stale `leadSessionId` — the cross-session accretion bug.

If flagged: YELLOW — "Reconcile via `SendMessage {type:\"shutdown_request\"}` to each stale member (NEVER edit `config.json` — that orphans a live in-process agent), then re-spawn. See `/mode:vibe` Step 1.75 (reconcile-before-spawn)."

### 4. Agent System
Check `.claude/agents/` has:
- `president/alpha.md` — orchestrator
- `president/beta.md` — judgment model
- `president/gamma.md` — adhoc builder
- `president/delta.md` — oneshot runner
- `president/_system/adhoc/` — adhoc mode agents
- `president/_system/oneshot/` — oneshot mode agents

If alpha.md missing: RED — "Core agent missing."
If any sub-agents missing: YELLOW — "Some build modes won't work fully."

### 5. Memory Stores
Check these files exist (can be empty):
- `.claude/project/events/events.jsonl`
- `.claude/project/memory/learnings.jsonl`
- `.claude/project/memory/traces.jsonl`

If missing: YELLOW — "Create empty files. They'll populate as you use the system."

### 6. Skills
Count `.md` files in `.claude/commands/`. Report total.
If < 10: YELLOW — "Fewer skills than expected. Check the installer ran correctly."
If 0: RED — "No skills installed."

### 7. Reference Docs
Check `.claude/project/reference/` has:
- `reasoning-frameworks.md`
- `operational-loop.md`
- `learning-lifecycle.md`

If any missing: YELLOW — "Reasoning engine will work but without documentation."

### 8. Git
Check `.git/` exists and `git status` works.
If not a git repo: YELLOW — "Builder isolation (worktrees) won't work. Run: git init"

### 9. (reserved)
Nothing to check here. No API key is needed or asked for anywhere in this health check.

### 10. Optional Tools
Check for (report as informational, not blocking):
- `codex` CLI — for cross-model compliance reviews
- `yt-dlp` — for YouTube transcript ingestion

For each missing: INFO — "Optional. Install for enhanced features." Gemini is checked through `agy` in section 11.7; it is optional too.

### 11. Provider Health — Dispatch Readiness

Run `node scripts/mc/provider-smoke.js --per-role`.

This performs a **full dispatch-readiness sweep**: it probes each configured
provider for CLI presence + auth, AND resolves each build-chain role's
provider + model the way real dispatch does, pinging the non-Claude ones.
Report each provider as green/yellow/red, then report the per-role
reachability block that the smoke renders:

```
Per-role reachability (dispatch resolution path):
────────────────────────────────────────────────
  ok   builder     claude  (default)                claude is the harness; always reachable
  ok   reviewer    openai  gpt-5.6-sol              ping ok
  xx   redteam     antigravity  gemini-3.1-pro-preview   model_unavailable: …
  !!   compliance  openai  gpt-5.6-sol              fellback: silent downgrade detected
```

Surface the per-link status (role / provider / model / status) for every role.
A LOUD per-link verdict helps the operator pinpoint whether it is the CLI,
model subscription, auth, or permissions that is broken.

**Exit-code contract:**
- **Exit 2** — at least one role or provider is RED (model unavailable,
  unreachable, unresolved, or error). This is a real dispatch-readiness
  failure — a role pinned to a model unavailable on the account, or an
  installed tool whose sign-in is broken. A non-zero exit is a **RED health
  result**, NOT a passing one. Fix the flagged role before dispatching. A
  missing Codex or `agy` CLI is optional, never red: the smoke shows it yellow
  and its roles move down their model list (to Claude on a machine with only Claude). Do not echo the line "Update may proceed. Run
  `/mc:health` for remediation."
- **Exit 0** — all green, OR yellow-only (fallbacks exist; dispatch will work
  but may lose diff-model coverage). Yellow is non-blocking for now.

States recognised — **provider-level** (per `scripts/hooks/lib/provider-health.js`):
`ok`, `cli_missing`, `auth_missing`, `auth_source_mismatch`,
`model_not_found`, `quota_exhausted`, `free_tier_limit_zero`,
`stale_cli_registry`, `trusted_directory_required`, `provider_timeout`,
`unknown_error`.

States recognised — **per-role** (per `scripts/mc/provider-smoke.js#classifyPerRole`):
`ok` (reachable), `resolved` (--no-ping: provider+model resolved, ping skipped),
`fellback` (YELLOW — ran but silently downgraded to claude, loses diff-model coverage),
`model_unavailable` (RED — model pinned in role spec is not served on this account),
`unreachable` (RED — CLI present but ping failed),
`unresolved` (RED — could not resolve provider for role),
`error` (RED — runProvider threw).

### 11.5 Dispatch Readiness — static auth-tier table

Run `node scripts/checks/dispatch-readiness.js`.

This is the **static, no-token complement** to Section 11's live smoke. Before
spending a dispatch it walks every provider + every build-chain role offline and
reports a PASS/PARTIAL/FAIL table across four axes: **CLI installed?**, **model id
valid (not a ghost)?**, **effort/flags valid?**, and **auth tier (OAuth vs key vs
none)**. The auth-tier column surfaces the auth-tier axis: an antigravity row shows
`oauth` (a Gemini sign-in is found) or `none` (FAIL for an installed tool: sign in with `agy`); it never shows `key`. A Codex row shows `oauth` (a Codex login), `key` (a metered API key, or a sign-in file whose kind could not be told; a PARTIAL) or `none` (FAIL for an installed tool: run `codex login`).

Read-only and **fail-open** — exits 0 even on FAIL so it never blocks
`/mc:health`. Report each provider's verdict and any GHOST/EFFORT/auth lines.
- Provider OPTIONAL (Codex or Gemini CLI not installed) → INFO: "optional, not
  set up; its roles move down their model list (to Claude on a machine with only Claude)." Never red when not installed.
- Provider FAIL → RED, only for a tool that is installed but broken: "Fix before
  dispatching — see the row's reason (ghost model, or no auth)."
- Provider PARTIAL → YELLOW: "Dispatch will work but is degraded (effort
  mismatch, or a Codex metered API key instead of a Codex login)."
- All PASS → GREEN.

When this is green, Section 11's live `--per-role` ping confirms real
reachability. (Pass `--strict` to make it exit 2 on any FAIL for a CI gate.)

The provider tier report (T1/T2/T3 and how to set your tier) is not part of
`/mc:health`; run `/scan:environment` to see it.

### 11.7 Sign-in

Run `node scripts/dispatch/signin.js --refresh`.

It asks each AI tool, with that tool's own status command, whether you are
signed in: Claude (`claude auth status`), Codex for OpenAI models (`codex login
status`) and Gemini (`agy models` — agy has no status command, so the model list
is the check). It reads no password or key files and keeps only "signed in or
not", the method name, the exit code, the Codex version and the list of Gemini
model names. The Gemini tool contacts its own service to list its models;
the engine itself calls no AI service to check. The answer is saved for the model picker
(only the model picker reads the saved answer; read it back through this command,
never by opening the file) and is refreshed here, at install, and whenever you
run the command yourself. A check that could not tell (slow, refused or
unreadable) is shown as "could not check" and treated as signed in for routing, so no role
moves off its first choice on a guess; for the security review it is never taken as signed out. The saved answer is used for 7 days; after
that (or when there is none) a tool that is not installed is skipped and every
installed tool is tried, so tell the user to run /mc:health again after signing in
to or out of a tool.

### 11.8 Model resolution

Run `node scripts/checks/model-resolution.js`.

It checks that every role resolves to a model its tool offers, under every
shipped preset and every sign-in combination, that Claude Code's in-process
spawns only ever get Claude models, and that each role's spec carries the model
the picker chose. Exit 0 → GREEN. Exit 1 → RED: name each failing line; the usual
fix is `node scripts/dispatch/model-resolve.js --sync-specs`. Exit 2 → the check
could not run (RED). Its last line names any role that runs on one model family
only for a Claude-only user — say that in plain words, it is not a failure.

Pins: a model the user chose for a role (`node scripts/dispatch.js set ...`) is kept
in `.claude/manifest.json`, never in a role file. For a role that runs inside Claude
Code the pin chooses a tier (Opus, Sonnet, Haiku or Fable): it is passed as the
spawn's model alias, together with the pinned effort — Claude Code's Agent tool
takes an effort setting, so a pinned effort is applied. A pin that names a model
no tier reaches cannot be honoured: say so and give the fix
`node scripts/dispatch.js set <role> --default`. A pin that names the role's default
model is still a pin: that role is spawned with its tier and effort like any other
pinned role.

Tell the user in plain words:
- Which tools are signed in, one line each, as the command prints them.
- Each role has a list of models to try in order. A role whose first choice runs
  on a tool you are not signed in to moves down its list to the next model it
  can use; the last entry is always a Claude model, so every role still runs.
- Claude-only is a supported setup. The last line of the command shows this project's setting
  (`mc.securityClaudeOnlyFallback` in `.claude/manifest.json`): say it in plain words. With the setting
  on, a security review by Claude alone counts when Codex and Gemini are both signed out, and it is
  labelled "reviewed by Claude only — no second lab". Codex (`codex login`) is the second lab the
  full review needs; Gemini (open `agy` and sign in) is what the one-pass review uses and is optional in
  the full one. While Gemini is signed in, the Claude-only path does not apply, so a full review with
  Gemini signed in but no Codex stays held. With the setting off, a security review with both signed out
  stays held until the setting is turned on (set it to `true`) or Codex is signed in.
- A Codex or Gemini that is installed but whose sign-in could not be read blocks the Claude-only
  review: the command prints that line with its fix (sign in, or take the tool off PATH). Never
  describe an unreadable sign-in as signed out.
- For a Claude-only setup, a Codex or `agy` that is installed but not signed in is optional: report
  it as INFO with its one fix line (`codex login`, or open `agy` and sign in), even where the provider
  smoke (section 11) or the readiness table (section 11.5) prints it red. Do not edit those scripts;
  say in plain words that it is optional for a Claude-only setup and not a fault. A lab that is
  installed but broken in another way stays as those checks report it.

Status: every tool signed in → GREEN. Codex or Gemini not installed or not signed in → INFO
"optional" (work still runs, with less model variety; never red when not installed). Neither Codex
nor Gemini signed in → INFO plus the Claude-only line above (setting on: "Claude only, labelled";
setting off: "held until the setting is turned on or Codex is signed in"). An installed lab whose
sign-in could not be read → INFO naming its fix, because it blocks the Claude-only review until fixed.
The command exits 0 whatever the sign-in state; exit 1 only means the answer could not be saved.

### 12. Dispatch Hygiene

Run `node scripts/dispatch/prune-dead-locks.js`. Report `scanned`/`removed_dead`
and per-provider before/after counts. Non-blocking — eager cleanup that costs
nothing when nothing is dead.

### 12.5 Orphaned Dispatch Subprocesses

Run `node scripts/dispatch/reap-orphans.js` (DRY-RUN — reports, kills nothing).
This detects ORPHANED MC dispatch subprocesses: a provider CLI (claude /
codex / agy) whose `dispatch-*.js` wrapper was reaped by the harness (the
reap class) and is still running with no completion record —
holding a model session + slot + memory. Distinct from §12: prune-dead-locks
clears the dead lock FILE; this finds the orphaned PROCESS.

Report `scanned` + `orphanCount` + the per-orphan `pid`/`age`/`cmd` lines. It is
**conservative by construction + fail-open** — a process is flagged ONLY when its
command line matches a MC dispatch signature AND its parent is dead/reparented
AND it is older than ~20min AND it holds no fresh concurrency lock AND it is not
this session's own tree; any ambiguity ⇒ it is SKIPPED (a missed orphan is cheap;
killing a live builder loses uncommitted work).

- `orphanCount: 0` → GREEN ("no orphaned dispatch subprocesses").
- `orphanCount > 0` → YELLOW with the offending pids: "orphaned dispatch
  subprocess(es) detected — reap with `node scripts/dispatch/reap-orphans.js
  --apply` (SIGTERM-first; tree-terminate on Windows)." The apply is a deliberate
  operator action, never automatic.

### 12.6 Retired files that still load

Run `node scripts/mc/manifest/validate.js --json` and read `loadedLeftovers`. It names the files a past release retired
that are still installed, not edited, and that Claude Code or another AI tool still picks up. Its exit code is not part of this check.

- An empty list → GREEN.
- Each line in the list → YELLOW: report the line as it stands, with the fix "delete it by hand".
- The line "and N more" → say that there are N more; running the check again after deleting shows them.
- No `loadedLeftovers` field (the framework repository itself, or the command could not read the file list) → INFO
  "not checked".

## Output Format

```
MC Health Check
═══════════════════

  ✓  Directory structure         All 10 directories present
  ✓  Core files                  paths.json, manifest.json, settings.json, CLAUDE.md
  ✓  Hooks                       6 lifecycle events registered
  ✓  Agent system                4 Alex agents + adhoc + oneshot teams
  ✓  Memory stores               3 stores ready
  ✓  Skills                      64 skills installed
  ✓  Reference docs              3 frameworks available
  ✓  Git                         Repository initialized
  ─  Sign-in                     Claude signed in; Codex and Gemini optional, not set up
  ─  Security review             Claude only, labelled (setting on); sign in to Codex to add the second lab the full review needs
  ─  Optional: codex             Not installed (npm i -g @openai/codex)
  ─  Optional: agy (Gemini)      Not installed
  ─  Optional: yt-dlp            Not installed

Result: HEALTHY
```

Use simple language. No jargon. If something is broken, tell them exactly what to do to fix it.
