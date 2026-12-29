---
ask-first: true
shown: false
description: Initiate a oneshot build — launch Delta as standalone orchestrator for full skeleton runs
---

# /mode:oneshot — Oneshot Mode

Oneshot is set aside for now and no longer listed; it still runs exactly as before when typed.

Oneshot mode is for rebuilding a product that already has written specs; it is not for a new project (try agile mode for that). Initiate a oneshot build. Delta (δ) takes over as the standalone orchestrator. This is NOT a team mode — Delta IS the session and manages the entire build autonomously.

## When to use

- Full skeleton builds from stubs
- Building an entire app or major subsystem from scratch
- Multi-phase runs that need state machine, cycles, and learner (cross-cycle pattern) analysis

## Inputs

`/mode:oneshot [--turbo [--scope <csv>|all] [--ttl <duration>] [--reason "<text>"]]`

Without `--turbo`, the skill behaves as before. With `--turbo` and no further args, the per-mode default scope is applied (see Default turbo scope below). The standalone `/turbo` skill remains the canonical interface for ad-hoc adjustments after mode entry.

### Default turbo scope

`manifest-edit,write-jsonl,node-e-fs,worktree-ops` — same scope set as `/mode:adhoc --turbo`, but with TTL = 4h to match a typical Delta run. No `destructive-git`; turbo has no push scope. Sibling skill: [`/turbo`](../turbo.md).

## ⛔ Mode-init ≠ authorization — STOP after setup

`/mode:oneshot` is special: it is an **explicit launch request**, not a passive mode
switch — the operator invoking it IS the instruction to run the build (with the brief
they provide). What it must NOT do is launch off an **inherited** "continue": a prior
session's handoff / `DUMP.md` / `TRACKER.md` saying "continue" or naming a forward plan
is **context, not a command**. If `/mode:oneshot` is entered without an explicit
in-session brief, do the pre-flight + marker, then **STOP and ask what to build** —
never auto-start a skeleton run from memory or a handoff alone. (The
`scripts/mode-set.js` fresh-entry posture banner fires on entry.)

## Procedure

Say this one line first: "Oneshot is set aside for now and no longer listed; it still runs exactly as before when typed." Say it on every path, a stop at Step 0 included. `mode-set` prints the same line on entry (Step 2): do not repeat it then.

### Step 0: Is there something to rebuild?

Before anything else, and before taking the build lock, run:

```bash
node scripts/hooks/lib/oneshot-store.js --check
```

If it exits 2 it prints "Oneshot rebuilds a product from its written specs, and this project has no oneshot build set up yet. To start a new project, use /mode:agile." Say that line to the person and stop: do not run `mode-set`, do not enter the mode (nothing is locked, so there is nothing to leave).

### Step 1: Pre-flight checks

Before launching, verify:

1. **Store exists:** `.claude/agents/president/_system/oneshot/store.json` — Step 0 already checked it; the build store (`store.json`) is created by `/oneshot:preflight --setup-only`
2. **Protocol exists:** `.claude/agents/president/_system/oneshot/protocol.md`
3. **Phase graph exists:** `.claude/manifest.json` has `build.phases` and `build.features` populated (this is the canonical phase graph; there is no separate task-manifest file)
4. **Skeleton stubs exist:** for each feature in `store.features`, confirm the files listed in `features[<name>].files` exist and are skeleton stubs (check against `store.knownStubs`)
5. **Foundation passes:** Run the build command from project-config to verify the skeleton compiles

If any check fails, report what's missing and stop. Do NOT launch Delta into a broken environment.

### Step 2: Write mode marker

Run the canonical mode-set CLI. Oneshot takes a lock — `lockOwner` is `delta` and `activeBuild` is the current store branch:

```bash
node scripts/mode-set.js oneshot --by alpha --lock-owner delta --active-build "$(git rev-parse --abbrev-ref HEAD)"
```

The lock blocks transitions until Delta halts and clears it (Delta writes `--lock-owner ""` on halt). If a stale lock blocks you, halt the build first or pass `--force`.

### Step 2.5: Start-of-work — consult TRACKER.md

Before handing off to Delta, read `TRACKER.md` and determine whether this skeleton build belongs to an **active** epic/sprint, a **planned** one, **untracked** work, or a **new** epic/sprint that must be created. A oneshot build is meaningful long-running work — it must not start from memory alone; if it falls outside a tracked epic/sprint, record it in `UNTRACKED_WORK.md`. This runs while still Alpha, before the Delta handoff.

### Step 3: Set mode context

Acknowledge the mode switch:

```
MODE: oneshot
Team: none — Delta runs standalone
Orchestrator: Delta (δ) — full skeleton builds
Build cycle: state machine with phases, cycles, heartbeat, learner
Alpha/Beta: NOT ACTIVE during oneshot
```

### Step 3: Transition to Delta

Alpha is now handing off to Delta. Read and execute the Delta protocol:

1. Read `.claude/agents/president/delta.md` — Delta's full identity and instructions
2. Follow Delta's startup procedure (read all oneshot/ files)
3. Begin the state machine from wherever store.json indicates

From this point forward, you ARE Delta. Alpha's doctrine (reasoning engine, session rhythms, Beta consultation) does NOT apply. Follow Delta's mechanical protocol only.

### Step 4: Execute

Run the oneshot build following `.claude/agents/president/_system/oneshot/protocol.md`.

When complete or halted, output the DELTA_RESULT as defined in delta.md.

### Step 5 (only when `--turbo` is passed, before handing off to Delta): Apply turbo authorization

If the operator passed `--turbo` on `/mode:oneshot`, the person's `--turbo` asks for the speed profile: before handing off to Delta, start `/session:turbo` with this line (the walk-away switch-on screen and the person's typed OK stay as `/session:turbo` defines them). The longer TTL (4h) is intentional — it matches a typical Delta run. Operator-supplied `--scope` / `--ttl` / `--reason` override the defaults below on every overlapping field.

```
/session:turbo --scope manifest-edit,write-jsonl,node-e-fs,worktree-ops --ttl 4h --reason "entered via /mode:oneshot --turbo (Delta run authorization)"
```

If the operator passed their own `--scope`/`--ttl`/`--reason`, use those values instead. The authorization is independent of Delta's lifecycle — Delta does NOT auto-extend or auto-clear it.

## Recovery

- If the person's `/session:turbo` line failed: the mode is active without turbo; they type that line again (same or different arguments) before Delta hands off, or accept the keyboard cadence for Delta's run.
- If turbo was already active when `/mode:oneshot --turbo` was given: the person's new `/session:turbo` line replaces the earlier scope and time; they type it again to change them.
