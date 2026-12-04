---
description: Save a checkpoint of this session now — captures conversation context and tool activity that git alone cannot recover, so the session can be resumed after a crash or restart.
user-invocable: true
tags: [session, checkpoint, crash-recovery]
---

# /session:checkpoint — Force Checkpoint

Save an immediate checkpoint of current session state. Captures what git can't recover: conversation context and tool activity.

## What Gets Saved

Writes `.claude/runtime/.session-checkpoint.json` (the file session start and `/session:resume` read) with:
- Timestamp + reason: "manual"
- The last 30 prompt rows and the last 10 tool rows from `paths.eventsFile` (categories `prompt` and `tool`), read through the shared logger — the same source the periodic checkpoint in the session-tracker hook uses.

## Procedure

Run once from the project root:

```bash
node scripts/session/checkpoint.js
```

It also resets `.claude/.last-checkpoint`, the timer the periodic checkpoint reads.

One line output, done.
