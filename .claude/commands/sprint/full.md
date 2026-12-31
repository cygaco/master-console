---
description: Run a whole sprint from start to finish in one go — the full pipeline (plan→design→execute→release-prep→retro) under a bounded autonomy preset; it commits locally and never pushes. Cannot bypass CLAUDE.md hard ceilings.
user-invocable: true
---

# /sprint:full — Autonomous Sprint Orchestrator

Single entry point for the whole sprint pipeline. Chains
`plan → design → execute → release-prep → retro` without per-command
operator input. Approval gates are auto-satisfied **only within the
preset's pre-authorization**; everything else halts cleanly with a
single resume command.

`/sprint:full` is composition over duplication — it shells out to the
existing `/sprint:plan`, `/sprint:design`, `/sprint:execute`,
`/sprint:release`, `/sprint:retrospective` helpers rather than
reimplementing their logic. Crash-safe checkpoints, routing traces,
and Beta consultation cadence are inherited.

## When to use

- Small/medium sprints where you want the leverage of the full
  pipeline without the per-phase keyboard cadence.
- After you've decided which preset matches your risk appetite for
  this sprint (default `moderate`).
- When the current branch is **not** `main` (orchestrator refuses on
  main unless `--allow-main` + `--autonomy aggressive`).

Do NOT use `/sprint:full` for:
- Production deploys (hard ceiling — never auto).
- Sprints that need a human in the design-phase hand-edit. Use
  `/sprint:plan` + `/sprint:design` manually instead.
- Skeleton rebuilds (use `/mode:oneshot` directly).

## Inputs

```text
/sprint:full "<request>" \
  [--autonomy conservative|moderate|aggressive] \
  [--scope minimal_safe|recommended|expanded] \
  [--documentation-scale auto|xs|s|m|l|xl] \
  [--profile light|full] \
  [--mode solo|vibe] \        (adhoc still accepted)
  [--sprint <SP-id>] \
  [--resume] \
  [--security-handoff <file>] \
  [--allow-main] \
  [--cost-acknowledged]
```

Defaults: `--autonomy moderate --scope recommended --documentation-scale auto --mode vibe`.

**ε-conduct default (sprint-mode only):** When the session mode is `sprint` (`.claude/runtime/mode.json`
`mode === "sprint"`), `--epsilon` and `--epsilon-dispatch` are ON by default — the orchestrator
detects this via `scripts/hooks/lib/mode.js#isSprint()`. Explicit CLI flags (`--epsilon`,
`--no-epsilon`, `--epsilon-dispatch`) and `MC_EPSILON_RUNTIME` env var always win. Non-sprint
sessions have byte-identical behavior to the default (ε OFF unless explicitly passed).

See `paths.sprintFullAutonomy` for preset definitions and
`/sprint:full --help` for the preset list and hard ceilings (a plain-English autonomy guide is not included in this release). The 11 input
contracts (validation + failure modes) live in
`paths.sprintRequirements/<SP-id>/inputs.md`.

## Hard ceilings (NEVER bypassable by any preset)

- `push_to_remote` — the orchestrator script commits locally but never pushes; the lead pushes green work to the operator's own repos (`CLAUDE.md` § Autonomy).
- `paid_service_signup` — operator handles out-of-band.
- `production_deploy` — operator runs `release.js deploy` manually.
- `destructive_migration` — operator runs migrations manually.
- `secret_to_remote` — `secret: true` env-var values never appear in
  any tracked file or report.

Hard ceilings are enumerated in `scripts/sprint/full.js#HARD_CEILINGS`
and re-stated (informational) in the autonomy config's `hard_ceilings[]`
field. The orchestrator refuses to start if the config tries to drift.

## The light profile

The budget of a sprint is `light` or `full`. Light is chosen by itself for a first sprint (no sprint of the
project has ended yet) and said in the run's first line; `--profile full` chooses the full one, and
`--profile light` chooses light on a later sprint. Light starts one builder, makes one code read, asks the judge
once (at plan; an ESCALATE stops the run), and leaves the release step out of a first sprint. It keeps one
security read by a lab other than the builder's, every stop condition, the test stages and the rendered check.

The light path needs none of Master Console's own scripts read. Each step is one command or one file. The sprint is opened
with the person's own words of this command: `node scripts/sprint/add-sprint.js --id <id> --title "<title>" --request
"<the request this command was given, word for word>"` (Step 1, item 2 below).

1. The direction, first: `node scripts/first-build/design.js --sprint <id>` (it sends the sprint's title and the request
   written when the sprint was opened; a sprint opened without one gets a direction from its title alone, and the line
   it prints says so)
2. Requirements, written from the brief, the direction (`_requirements/01-design-system/DIRECTION.md`) and the first-version list (`_mc/templates/first-version/FIRST_VERSION.md`): `.claude/project/sprint/requirements/<id>/prd.md`
3. One builder, on a prompt file that names those requirements and the direction, in the background form: `node scripts/dispatch-claude.js frontend-builder <prompt-file> --model sonnet -w --background`, started as a background command (the Bash tool's background option) and waited for until it ends. A build can take longer than the foreground form's bound (at most 540 s), which stops the builder there and records it as failed while its work exists; in the background form it keeps its full bound (20 minutes by default) and its record in `.claude/runtime/dispatch-completions.jsonl` says what happened. The same form for the fix round's builder in step 8.
4. Install, build and test, with its commits on the sprint branch: `npm install && npm run build && npm test`
5. The walkthrough, written as the product's own test `tests/walkthrough.test.js`, run with the server up: `node scripts/first-build/serve.js -- node --test tests/walkthrough.test.js`
6. The rendered check: `node scripts/first-build/check.js --sprint <id>`. If it says Playwright is not installed, run the command it names once, then run the check again.
7. The one security read, on a prompt file that holds the change. Make the change's text with `node scripts/dispatch/review-diff.js --base <base> --head <head> --out <file>` and in no other way: the reader may be another lab, and that script leaves secrets files out and says so at its top. Then: `node scripts/dispatch-agent.js security-reviewer <prompt-file>` (name the model that answered; when no other lab is signed in, Claude reads it and the report says "reviewed by Claude only — no second lab")
8. One round of fixes for what the checks and the read found, then steps 4 to 6 again.

A change whose code writes local storage adds that folder to the ignore file in the same change.

## Procedure

### Step 1 — Skill body responsibilities (Alpha's reasoning)

Before invoking `scripts/sprint/full.js`, the skill body (this file)
sets up state that the orchestrator can't infer:

1. **Construct the Plan Contract payload** from the verbatim
   `$ARGUMENTS` request. Write to `.mc/plan-payload-<slug>.json`
   matching `schemas/sprint/plan-contract.schema.json` (per
   `/sprint:plan` Step 9). The orchestrator's Phase 1 picks up the
   most recent matching file in `.mc/`.
2. **Ensure a sprint id exists.** If the operator didn't pass
   `--sprint <SP-id>`, run `node scripts/sprint/add-sprint.js --id
   <new-id> --title "<derived>" --request "<the request this command was given, word for word>"`
   to mint a new sprint in the registry. The orchestrator will use it.
   `--request` carries the person's own words of this command, as one
   quoted argument (at most 3,000 characters are kept; blank space at
   either end is not), with a new id: a folder that already holds that
   sprint's record is refused, and nothing is opened. It is written into
   the sprint's record, and the design step sends it with the title (the
   two together within 3,000 characters). Pass
   nothing else there: not a saved brief, a state file or the roadmap.
   Without it the design step writes the direction from the title alone,
   and its printed line says so.
3. **Pre-flight check.** Run
   `node scripts/sprint/validate-autonomy-config.js` to confirm the
   preset bundle at `paths.sprintFullAutonomy` is healthy. Refuse to
   continue if validation fails.

### Step 2 — Invoke the orchestrator

```bash
node scripts/sprint/full.js "$ARGUMENTS" \
  --autonomy "$autonomy" \
  --scope "$scope" \
  --documentation-scale "$doc_scale" \
  --mode "$mode" \
  --sprint "$sprint_id"
```

The orchestrator drives all 5 phases. Each phase writes a checkpoint
via `scripts/sprint/checkpoint.js` and emits `sprint_full_phase_*`
events to `paths.eventsFile`.

### Step 2b — ε-conducted design phase (Phase 2)

**When ε-conduct is active** (`epsilonDispatch: true` — the default in sprint sessions, see above),
Phase 2 routes through ε's hook-point roster rather than a bare scaffold call:

- ε dispatches the design roster by each role's REGISTRY-DERIVED route, not a single shape. Per the
  hook-point registry the design step is `product-lead`, `director-of-engineering`, `design-lead`,
  `quality-lead`, `copy-lead`: the GPT roles (product-lead, design-lead — `provider: openai`) go via
  **subprocess** (`dispatch-agent.js`, the `cross_provider_consult_lead` class), while the Claude roles
  (director-of-engineering, quality-lead) go **in-process via the Agent tool**. (`design-quality` is
  gauntlet-only, not design; requirements traceability is `qa-reviewer`'s traceability scope at the
  gauntlet.) The per-step set is `epsilon.md`'s hook-point registry.
- **Agent-tool capability (ADR-0014):** ε — top-level OR teammate-spawned — CAN call the Agent tool
  and summon the in-process roster directly, each spawn supplying a `scopeContract`. The Agent tool
  is a per-spec capability (ε's spec lists it); no shape is α-only
  (`mode_profiles.sprint.alpha_only_shapes` is `[]`). The only node-script limit is that the
  runtime returns `spawned:false, reason:requires-orchestrator` — handing the spawn to the ε-agent,
  which runs the roster agents as in-process Agent-tool dispatches and writes their completion records.
  No-cascade invariant: a summoned roster consult must not dispatch the build chain (ε is the sole
  builder-dispatcher).
- Every roster completion is recorded to `paths.dispatchCompletionsFile`
  (`.claude/runtime/dispatch-completions.jsonl`) with `{sprint, step:"design", ok:true}`.
- After design.js succeeds, the orchestrator checks for those records and emits a
  `design_without_roster` warning event if none are found (report-only).

After Phase 2 scaffolds the requirements templates, the orchestrator
**always halts** with `halt_reason: tickets_pending`. This is by
design — the orchestrator cannot auto-fill placeholders or infer
ticket scope from rendered templates.

**Required operator action before resuming:**

1. Review and fill `.claude/project/sprint/requirements/<SP-id>/`
   (prd.md, acceptance-criteria.md, granular-stories.md, etc.).
   - The PRD's Requirements list is generated from `plan_contract.requirement_areas`
     (R-1..R-N, single-source). Do NOT add R-ids that don't exist in that list.
2. Mint tickets via:
   ```bash
   node scripts/sprint/ticket.js create \
     --sprint <SP-id> \
     --title "<title>" \
     --type <type> \
     --risk <level>
   ```
   Each ticket that should execute must reach status `ready_for_execution`.
3. Resume: `/sprint:full --sprint <SP-id> --resume`

The orchestrator's Phase 3 will refuse to advance (halt: `no_tickets_ready`)
if it finds zero `ready_for_execution` tickets AND zero `done`/`deferred`
tickets — this is the second guard against hollow runs. A ticket left `in_progress` has its own halt, `tickets_in_progress` (see the halt list).

### Step 3 — ε-conducted execute phase + Ralph-loop handoff (Phase 3)

When the orchestrator reaches Phase 3, it iterates
`ready_for_execution` tickets and marks each `in_progress`.

**When ε-conduct is active,** ε dispatches the build-chain agents (builders, reviewers, fixers)
via the CLI routes (`dispatch-claude.js` / `dispatch-agent.js`) — the ADR-0009 registry-driven
runtime. Each builder/reviewer dispatch lands a completion record in
`paths.dispatchCompletionsFile` (`.claude/runtime/dispatch-completions.jsonl`) with
`{sprint, step:"execute", role, ok}` so the gauntlet-verify can check liveness (not just the
presence of the file). Worktree-cwd dispatches write to the WORKTREE's runtime path — see
the dispatch-completions ledger path caveat; check the worktree
record before concluding silent death.

The Ralph loop (`plan → act → test → review → record → checkpoint`) is
the skill body's responsibility per `/sprint:execute`'s contract.
Alpha drives each ticket through its loop, then marks
the ticket `done` and continues to the next.

Mapping `execute.js` stop_reasons to the preset's
`stop_condition_policy`:

| stop_reason | conservative | moderate (default) | aggressive |
|---|---|---|---|
| `completed` | continue | continue | continue |
| `approval_required` | halt | halt | auto_continue (within preset) |
| `human_setup_required` | halt | halt | halt |
| `repeated_failure` | defer | **defer** (two rounds) | defer |
| `scope_expansion` | halt | halt | halt |
| `destructive_action_needed` | halt | halt | halt |
| `production_deploy_needed` | halt | halt | halt |
| `beta_warning` | auto_continue | auto_continue | auto_continue |
| `unclear_intent` | defer | defer | defer |

### Step 3b — The security review's Claude hunter (gauntlet hand-off)

The security review runner (`scripts/dispatch-review.js`) judges its Claude lane from a signed record of
the in-process Claude hunter (`security_claude_hunter`), and only the conductor can summon it. When the
gauntlet's security review needs the hunter — the passes its runner fires include the hunter's pass, or,
on either tier, the review declares more than one pass while the project's Claude-only opt-in
(`mc.securityClaudeOnlyFallback`) is on and both other labs are known signed out — the gauntlet step
runs in two calls:

1. The run halts at the gauntlet with `security_hunter_required` before any stage or consult runs and
   before anything is dispatched. The step wrote a hand-off folder under
   `.claude/runtime/epsilon-handoffs/`: a read-only copy of the security packet, its sha256, the panel
   run id and the exact record command. The halt prints the resume command.
2. The conductor summons `security_claude_hunter` on that read-only copy (Agent tool, read-only scope,
   no model parameter), saves its returned JSON unedited, and runs the printed record command with the id
   the Agent tool returned after `--agent-id`, in place of `HELPER_ID`.
3. Resume with `/sprint:full --sprint <SP-id> --resume --security-handoff <file>`. The security review
   starts only when the copy is unchanged, the checkout is clean and at the hand-off's commit, and a
   recent signed hunter record of that run is bound to the copy; otherwise the step halts with
   `security_handoff_refused` and the plain reason. Once the runner has started under a hand-off, that
   hand-off cannot be reused: run the gauntlet again from step 1.

**A security packet too large for one lab.** The sprint's security packet carries the step directive,
the requirement artifacts and the review scope's file paths, not the diff: every lab reads requirements
and paths, not the diff. When the packet fits one lab, the hand-off above is unchanged. When it does
not, step 1 splits it into packets (each repeats the directive and the file list; the requirements are
cut at blank lines) and writes one hand-off folder holding the packet set (`packets.json`,
`packet-01.txt`, `packet-02.txt` and so on, read-only) and one `handoff.json`, which says what the labs
read and holds one record command per packet. The halt names the number of packets: the conductor
summons `security_claude_hunter` once for each packet, in parallel, each on its own packet file, and
runs that packet's record command. On resume the step checks every file and digest, splits the fresh
packet again (it must give the same packets), and needs a recent signed hunter record bound to each
packet on the hand-off's commit; a refusal names the packet. The runner then reviews the whole packet
set at once (`--packets`) under the hand-off's panel run id; it passes only when every packet passes,
and its result says "reviewed in N parts". The one test of two packets used stub labs; a real full panel
run over several packets has NOT YET RUN, and neither has this hand-off over several packets in a real
sprint. A security step that needs no Claude hunter is not split: it still sends one prompt, and one too
large for a lab fails closed.

A runner that does not pass halts the step and `/sprint:full` with `security_review_held`, and the
halt report and the checkpoint carry the runner's reason. A
Claude-only result counts only as the runner's labelled outcome (opt-in on, both other labs signed
out); its label "reviewed by Claude only — no second lab" appears in the gauntlet check, the release
check and the sprint record, and it is never shown as a multi-lab review. Enforcers:
`scripts/sprint/full.security-handoff.test.js`, `scripts/sprint/epsilon-runtime.security-handoff.test.js`.

### Step 3c — Readers that run inside the conductor's session (the gauntlet waits)

When a reader's model chain lands on Claude (for example Codex and Gemini are not signed in), that reader
can only be started by the conductor with the Agent tool. The gauntlet step then waits for it, up to 30
minutes (`MC_INPROCESS_READERS_WAIT_MINUTES` changes the bound):

1. Run the gauntlet step in the background. It prints one line, "Waiting up to N minutes for <roles> ...",
   naming a request file under `.claude/runtime/epsilon-handoffs/` and the run id.
2. Read that file. For each reader in it: summon the role with the Agent tool on its `prompt_file`
   (read-only scope, no model parameter), save its reply unedited to its `evidence_file` (the reply
   begins with the `REVIEWED <sprint> <base>..<head>` line the prompt asks for), then run its
   `record_command`.
3. The step goes on by itself once every reader is recorded. If the bound passes first it halts with
   `inprocess_readers_not_recorded`, naming the readers; run the gauntlet step again, it makes a new
   request. The request file and the run id belong to that one run and die with it: never reuse them.

Enforcer: `scripts/sprint/epsilon-runtime.inprocess-readers.test.js`.

### Step 4 — Skill body Phase 4 release-prep handoff

The orchestrator's Phase 4 calls `release.js prepare` for the non-production
target (staging) when the preset pre-authorizes it. `moderate` and
`aggressive` pre-authorize a staging release record, so Phase 4 creates it
without asking; `conservative` lists no target, so Phase 4 halts with
`approval_beyond_preset` and the operator either records the approval and
resumes, or re-runs with `--autonomy moderate` or `aggressive` (still bounded
by hard ceilings — production deploy is never auto).

Right after `prepare`, Phase 4 runs `release.js check --id <release>` itself and
keeps its real result (passed or refused, with the refusal's own reason) in the
step record (`conducted-steps.json`), the release record (`last_check_at`,
`last_check_result`, `last_check_reason`) and the final report. It never passes
`--allow-routing-gap`. A refused check is not a halt: the sprint goes on to the
retro and closes **with gaps** (Step 8). On a resume the check runs again against
the release already prepared, so a gap you fixed clears.

The check needs a routing trace for every required phase. The engine writes the
ones it can vouch for from real outcomes: the `execution` trace when the tickets
are done after the build, and the `qa` and `redteam` traces only after the
gauntlet step was verified as passed (they name the gauntlet run id and the roles
that ran). A gauntlet that halted or was refused writes none.

`release.js deploy` is never called from `/sprint:full`. Always.

### Step 5 — Beta consultation cadence (adhoc mode)

In `adhoc` mode, the orchestrator does **not** consult Beta inline.
Instead, at each of the 4 phase boundaries it **halts** with
`halt_reason: beta_consult_pending` and exits 1:

- before Phase 2 (post-plan)
- before Phase 3 (post-design)
- before Phase 4 (post-execute)
- before Phase 5 (post-release-prep)

The skill body (Alpha in the foreground) then performs the real Beta
(Alex β) consult via SendMessage. Each consult MUST include
`data.topic_tags` containing `sprint_full_phase_boundary` so the
beta-gate hook recognizes it. Beta returns `DECIDE | DIRECTIVE |
ESCALATE`. After obtaining the verdict, Alpha resumes with:

```bash
node scripts/sprint/full.js --sprint <SP-id> --resume \
  --pending-phase <boundary> \
  --beta-verdict <DECIDE|DIRECTIVE|ESCALATE> \
  --beta-message "<Beta's response>"
```

ESCALATE is recorded for the operator (listed under Beta consultations
in the final report) and the run continues. Solo mode skips Beta entirely.

### Step 6 — Halt handling

On any halt:

1. Orchestrator writes a halt report at
   `paths.sprintFullReports/<SP-id>/halt-<ISO>.md`.
2. Orchestrator emits `sprint_full_halt` event with the halt_reason.
3. Orchestrator writes a checkpoint with `status: halted` and
   `resume_command: /sprint:full --sprint <SP-id> --resume`.
4. Orchestrator exits non-zero (1).
5. Skill body surfaces the halt-report path + resume command to the
   operator.

### Step 7 — Resume

```bash
node scripts/sprint/full.js --sprint <SP-id> --resume \
  [--cost-acknowledged] [--autonomy <new-preset>] \
  [--pending-phase <boundary> --beta-verdict <DECIDE|DIRECTIVE|ESCALATE> --beta-message "<...>"]
```

Reads `paths.sprintProgress`, identifies the last completed phase,
continues from the next phase boundary. Does NOT restart the failed
phase mid-state — per-phase helpers own intra-phase resume.

`--cost-acknowledged` is only meaningful when resuming after a
`cost_threshold` halt: it raises the threshold to 2× for the
remainder of this run only (NOT persisted to preset config).

`--pending-phase` / `--beta-verdict` / `--beta-message` resume a
`beta_consult_pending` halt with the real Beta verdict. These three
args are **resume-only** — supplying them on a fresh run is rejected
(exit 2).

### Step 8 — Completion

When all 5 phases complete:

- Orchestrator writes the final report at
  `paths.sprintFullReports/<SP-id>/sprint-full-report.md`.
- The outcome comes from what really happened, not from reaching the end.
  `Outcome: done` only when at least one ticket is done, no ticket is set
  aside or held, the release check ran in this sprint and passed (or the work
  was already on origin/main, so there was no release to check), and the run
  ended without a halt. Otherwise `Outcome: closed with gaps`, followed by one
  plain line per gap (for example "nothing shipped: 0 tickets done, 1 set
  aside", "the release check refused: <its reason>").
- The report's "Halts" section lists the halts of every leg of the sprint, read
  from the saved halt files (the full-reports folder and the off-tree hunter
  halts folder), each with its time and reason; it says "clean run" only when no
  halt file exists. Its started, duration and cost lines cover this leg only.
- A "Retro:" line says whether `retro.md` was written or is still a skeleton,
  and the gauntlet's known-issue findings are listed from its step record.
- Emits `sprint_full_done` with totals (tickets, durations, cost
  estimate, auto-approvals), the outcome and the gaps.
- Final checkpoint with `status: completed`.
- Exit code: **0** done; **3** closed with gaps (all phases ran and the report
  was written; there is nothing to resume — read the gaps, fix them, and run
  the release check or a new sprint). Exit 1 stays a halt (resume it); exit 2
  stays bad usage. Never retry exit 3 as a crash.

### Step 8b — Roadmap trace (ALWAYS)

`/sprint:full` ALWAYS records the sprint to `ROADMAP.md`, so work that wasn't a
pre-planned roadmap item is still tracked:

1. **Sprints-table row** — `scripts/sprint/ledger.js` appends the row at sprint
   mint (`add-sprint.js`); the completion step **verifies/repairs** it so the
   row is guaranteed present at completion (not merely assumed at mint). This
   half is **enforced** by the ledger (idempotent, anchor-gated
   `<!-- ledger:sprints -->`).
2. **Shipped narrative** — the completion step appends a one-line Shipped entry
   under the matching epic, or under an **"Ad-hoc / unplanned"** subsection
   for off-roadmap work. This half is **skill-body discipline** (no hook verifies
   it) → enforcement-debt, closed by `/scan:roadmap-trace` (asserts every
   `done`/`retrospected` sprint has both a Shipped entry AND a ledger row; wired
   into `/scan:full`).
3. **No `ROADMAP.md`?** — warn and proceed. Best-effort; never blocks the sprint.

### Step 9 — Surface to operator

Report:

1. Outcome (`done`, `closed with gaps` with each gap line, or `halted:<reason>`).
2. Report path (final or halt).
3. Per-phase durations from the timeline.
4. Total cost estimate vs threshold.
5. Auto-approvals recorded (if any).
6. Next command (`/sprint:deploy`, typed by the person, only when the outcome
   is `done`; the resume command if halted; for `closed with gaps`, the fix
   for the first gap).

## Outputs

| Artifact | Path |
|---|---|
| Halt report | `paths.sprintFullReports/<SP-id>/halt-<ISO>.md` |
| Final report | `paths.sprintFullReports/<SP-id>/sprint-full-report.md` |
| Plan payload | `.mc/plan-payload-<slug>.json` (constructed by skill body) |
| Plan Contract | `paths.sprintPlanContracts/<PC-id>.yaml` |
| Requirements bundle | `paths.sprintRequirements/<SP-id>/*.md` |
| Tickets | `paths.sprintTickets/T-*.yaml` |
| Approvals (auto-recorded) | `paths.sprintApprovals/AP-*.yaml` |
| Release record | `paths.sprintReleases/<RL-id>.yaml` |
| Retrospective | `paths.sprintHistory/<SP-id>/retro.{yaml,md}` |
| Events | `paths.eventsFile` filter `kind=sprint_full_*` |
| Checkpoints | `paths.sprintProgress` + `paths.sprintCheckpoints/<SP-id>-N.yaml` |

## Recovery

A sprint whose work is already on origin/main closes with `--close-on-main <sha>`:
`node scripts/sprint/full.js --close-on-main <sha> --sprint <SP-id> --branch <lane-ref>`
(or `--evidence <path>` to the lane's done or landing record when there is no lane
branch). Run `git fetch origin` first, from a branch other than main. It refuses a
commit that is not on origin/main, a lane branch with a commit missing there, and a
call with neither proof. It runs only the retrospective step and its store update:
no release record, no approval, no ticket edit, no push. The proof is kept under
`closed_on_main` in the sprint's progress.yaml. Do not edit the registry by hand.

Any halt is recoverable. Read the halt report; it names the resume
command and the human action needed. Most common:

- `tickets_pending` — Phase 2 design scaffold complete. Fill requirement
  templates, mint `ready_for_execution` tickets via `ticket.js create`,
  then resume.
- `no_tickets_ready` — Phase 3 found 0 tickets in `ready_for_execution`,
  none in progress and 0 in `done`/`deferred`. Ticket minting was skipped. See
  `tickets_pending` above.
- `tickets_in_progress` — Phase 3 found no ticket ready but one or more
  left `in_progress` (the build hand-off marks them so). The halt names each
  ticket: when its commits are on the sprint branch, run
  `node scripts/sprint/ticket.js update --sprint <SP-id> --id <ticket> --status done --add-commit <sha>`,
  then resume. The build hand-off's own next step (`build_handed_to_conductor`)
  says the same before the resume.
- `no_tickets_done` — Phase 4 refuses to mint a release record when 0
  tickets are in `done` or `deferred`. Complete at least one ticket
  before releasing.
- `approval_beyond_preset` — record the approval (or re-run aggressive),
  then resume.
- `beta_consult_pending` — adhoc mode reached a Beta phase boundary;
  consult Beta (Alex β), then resume with --beta-verdict / --beta-message /
  --pending-phase.
- `cost_threshold` — resume with `--cost-acknowledged` (2× for this
  run only) or raise the threshold permanently in the autonomy preset.
- `esd_signup` — complete the external setup, mark the ESD
  `ready_for_terminal_work` via `external-service.js update`, then
  resume.
- `branch_protection` — `git switch -c sprint/<SP-id>` then re-run
  (no `--resume` needed; the sprint hasn't started yet).

## Approval gates

`/sprint:full` itself is reversible (writes local files; never
pushes; never deploys). But within a run it MAY auto-record approvals
within the preset's `pre_authorized_approval_levels[]`. The
authoritative enum that cannot be lifted by any preset:

- `production_release_approval` — NEVER auto.
- `paid_service_approval` — NEVER auto.

Operator MUST review the autonomy preset config
(`paths.sprintFullAutonomy`) before first use.

## Routing

`/sprint:full` does not introduce a new routing class. Each phase
records its trace via the existing helpers (per-phase routing in
`paths.sprintRouting`). The orchestrator itself records phase-start
and phase-completion events but no separate `full_orchestration`
trace in v0.1.

## Relationship to existing modes

- **Solo:** Alpha runs all 5 phases directly. No Beta cadence. ε-conduct default still applies
  when mode is `sprint`; toggle with `--no-epsilon` if you need bare-scaffold behavior.
- **Vibe (default):** Alpha runs phases; Beta consulted at the 4 phase boundaries. ESCALATE
  is recorded for the operator; the run continues. ε-conduct is the default in sprint sessions (see above).
- **Sprint (session-level):** When `/mode:agile` is active, the orchestrator auto-enables
  `epsilon + epsilonDispatch` — ε conducts the full lifecycle via the ADR-0009 registry-driven
  runtime. The ε conductor — top-level OR teammate-spawned — calls the in-process roster directly
  with a `scopeContract` (ADR-0014: no shape is α-only; `alpha_only_shapes` is
  `[]`). The only node-script limit is the runtime's `requires-orchestrator` hand-off to the
  ε-agent.
- **Oneshot:** not a `/sprint:full` mode; pass `solo` or `vibe`. Oneshot is
  for skeleton rebuilds, not sprint pipelines.

## Non-goals

- Auto-deploying to production — hard ceiling.
- Auto-pushing to remote from the script — the lead pushes.
- Auto-signing up for paid services — hard ceiling.
- Replacing `/sprint:plan` as the front door — per-phase commands
  remain available.
- Cross-sprint orchestration in v0.1 — single sprint only.
- Auto-promoting retro `action_items` into a new sprint — operator
  decides.
- Building a UI for autonomy preset editing — config file is
  operator-editable.

## Reference

- Skill source of truth: this file
- Orchestrator: `scripts/sprint/full.js`
- Preset schema: `schemas/sprint/sprint-full-autonomy.schema.json`
- Default presets: `paths.sprintFullAutonomy`
- Preset validator: `scripts/sprint/validate-autonomy-config.js`
- Integration tests: `scripts/sprint/test-sprint-full.js`
- Autonomy plain-English guide: not included in this release (`/sprint:full --help` shows the preset list and hard ceilings)
- Sprint workflow overview: `paths.sprintReference`
- Crash recovery: `paths.sprintReference` § "Crash recovery rule"
