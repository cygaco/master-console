---
description: Turn the project's session journal off or on, or show whether it is on (off, on, status). The safety checks keep working either way.
---

# /mc:journal — the session journal switch

Master Console keeps a journal of your sessions in this project's folder. This command turns it off or on. It changes one setting, `mc.journal` in `.claude/manifest.json`, and nothing else.

## Input

`/mc:journal off|on|status` (no argument means `status`)

## Steps

1. Run `node scripts/mc/journal.js <off|on|status>` with the person's word. The script resolves the project from `CLAUDE_PROJECT_DIR`.
2. Show the person what it printed. When turning the journal off, the script lists what stops; show that list as it is.
3. Exit `1` means the manifest could not be read or changed: say so in plain words and stop. Exit `2` is a usage error: show the usage line.

The safety checks are not part of the journal and are not changed by this command.
