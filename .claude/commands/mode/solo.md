---
ask-first: true
description: Enter solo mode — just Alpha and the user, no agent team
---

# /mode:solo — Solo Mode

Solo mode is for quick one-off tasks and plain back-and-forth: it suits anyone who wants to work with Alex alone, with no agent team. Enter solo mode. No agent team — just Alpha working directly with the user. Simple back-and-forth iteration.

## When to use

- Quick one-off tasks
- Debugging, exploration, research
- Tasks that don't need a builder/gauntlet cycle
- When you explicitly want to work without agents

## Inputs

`/mode:solo [--turbo [--scope <csv>|all] [--ttl <duration>] [--reason "<text>"]]`

Without `--turbo`, the skill behaves as before. With `--turbo` and no further args, the per-mode default scope is applied (see Default turbo scope below). The standalone `/turbo` skill remains the canonical interface for ad-hoc adjustments after mode entry.

### Default turbo scope

`manifest-edit,write-jsonl` — config edits + jsonl audit writes. No `destructive-git`, no `node-e-fs`; turbo has no push scope. TTL = 60m. Sibling skill: [`/turbo`](../turbo.md).

## ⛔ Mode-init ≠ authorization — STOP after setup

Entering solo mode is **plumbing only**: write the marker, give the Step 3 "Solo mode
active — what do you need?" confirmation, then **STOP and await an explicit in-session
task.** Do **NOT** chain into work or "continue" a prior plan — even when a handoff /
`DUMP.md` / `TRACKER.md` says to continue or names a forward plan. An inherited
"continue" is **context, not a command**: the first state-changing action after a bare
`/mode:solo` needs an explicit operator instruction given **this** session. (Enforced
mechanically by the `scripts/mode-set.js` fresh-entry posture banner, behaviorally by
this section + α/CLAUDE.md doctrine.)

## Procedure

### Step 1: Write mode marker

Run the canonical mode-set CLI (validates the transition and writes the v2 marker schema with `enteredAt`, `enteredBy`, `allowedTransitions`, `activeBuild`, `lockOwner`):

```bash
node scripts/mode-set.js solo --by alpha
```

If the prior mode has an `activeBuild` or different `lockOwner`, the CLI will refuse and print why. Halt the active build first or pass `--force` (logs the override).

### Step 1.5: Start-of-work — consult TRACKER.md

Before substantial long-running work, read `TRACKER.md` and determine whether the work belongs to an **active** epic/sprint, a **planned** one, **untracked** work, or a **new** epic/sprint that must be created. Solo work that meaningfully changes roadmap/epic/sprint/definition/path/wiring state must not start from memory — if it falls outside a tracked epic/sprint, record it in `UNTRACKED_WORK.md`. Quick one-off tasks with no state effect skip this.

### Step 2: Set mode context

Acknowledge the mode switch:

```
MODE: solo
Team: none — just Alpha + user
Orchestrator: none
Build capability: Alpha builds directly (no gauntlet)
```

### Step 2: Update heartbeat (if store exists)

If `.claude/agents/store.json` exists and has a heartbeat, update:
```json
{ "agent": "alpha", "workstream": "solo" }
```

If no store exists, skip this step.

### Step 3: Confirm

Report: "Solo mode active. Working directly — no agents, no gauntlet. What do you need?"

### Step 4 (only when `--turbo` is passed): Apply turbo authorization

After `scripts/mode-set.js solo` exits 0, if the operator passed `--turbo`, the person's `--turbo` asks for the speed profile: start `/session:turbo` with this line (the walk-away switch-on screen and the person's typed OK stay as `/session:turbo` defines them), with the per-mode default scope merged with their `--scope` / `--ttl` / `--reason` (theirs win on every overlapping field):

```
/session:turbo --scope manifest-edit,write-jsonl --ttl 60m --reason "entered via /mode:solo --turbo"
```

If the operator passed their own `--scope`/`--ttl`/`--reason`, use those values instead of the defaults above.

## Recovery

- If the person's `/session:turbo` line failed: the mode is active without turbo; they type that line again (same or different arguments).
- If turbo was already active when `/mode:solo --turbo` was given: the person's new `/session:turbo` line replaces the earlier scope and time; they type it again to change them.
