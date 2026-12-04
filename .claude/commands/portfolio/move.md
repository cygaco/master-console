---
description: Move a project's folder to a new place on the same drive, keeping its git work folders, Claude Code history and registry entry working. Shows the full list first and changes nothing until the person says yes.
---

# /portfolio:move — Move a project to a new folder

`/portfolio:move <project> <new place>` — `<project>` is a registered name or the project's folder; `<new place>` is the folder it should end up in.

## Steps

1. Run `node scripts/portfolio/move.js <project> <new place>` and show its text unchanged. This is a dry run: it writes nothing anywhere. It prints a plan id and the exact line that carries the move out.
2. If that text offers a backup to GitHub, it also prints the backup dry-run line; run it (`node scripts/portfolio/move-backup.js <project>`) and show its text unchanged. This is also a dry run. It says first whether the GitHub copy is private, public or unknown, what would go up and where, and what an ordinary push would set off.
3. Wait for the person's own answer. No answer, or an unclear one, changes nothing. In a run with no person, stop after the two dry runs and say so.
4. On the person's clear yes:
   - If they chose the backup, run `node scripts/portfolio/move-backup.js <project> --apply --plan <backup plan id>` first, with the id from step 2.
   - Then run `node scripts/portfolio/move.js <project> <new place> --apply --plan <plan id>`, with the id from step 1. Add `--save-as-is` only if the person agreed to saving their unsaved tracked changes as one commit.
   - Show the output and the one undo line it ends with.

Each run is its own command, so Claude Code's own permission prompt is the person's control for each of them. Do not combine them and do not run any of them ahead of the answer.

## What to tell the person

- A session cannot move its own project. Run this from another project's session, or from a terminal.
- Moving is proven on Windows only. Elsewhere the commands say so and change nothing.
- The backup goes to a private area on GitHub that is not a branch, so it does not start builds or workflows the way an ordinary push can. It never makes an ordinary push of a branch. A public or unknown repository gets no backup; the command then prints a line the person may type themselves after reading what it would set off. Removing a backup is a printed line for the person to run, never run for them.
- Renaming the repository on GitHub is not done by this command.
- If the plan id no longer matches, nothing changed on disk: run the dry run again and show the new list.
