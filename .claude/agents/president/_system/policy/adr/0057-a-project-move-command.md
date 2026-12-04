# ADR-0057 — A project-move command, and a backup that is not a branch

- **Status:** accepted
- **Sprint of origin:** the sprint that added moving a project's folder.

## Context

A person who moves a project's folder must be sure their work is safe in git and on GitHub first. The first real backup of a project with many local branches showed that "push everything" is the wrong default: the repository was connected to a host that builds every pushed branch, so an ordinary push of over a hundred branches would have started over a hundred preview builds, and a push to the main branch a production deployment. A backup was approved, not that.

Measured once, on one host: pushing commits into a reference area outside `refs/heads` (`refs/backup/<yyyymmdd>/...`) stored them like any other commits, kept them out of the branch list, and neither the deployment host nor the repository's workflows acted on them. Webhooks on those references were not checked.

## Decision

1. **The command is model-startable.** `/portfolio:move` carries no typed-only flag. The control is the shape of the scripts, not the wording of the text:
   - `scripts/portfolio/move.js` is a dry run unless given `--apply --plan <id>`, and the id must equal a freshly computed plan, so nothing changed since the person read the list.
   - The backup is a separate script, `scripts/portfolio/move-backup.js`, with its own dry run and its own `--apply --plan <id>`.
   - The dry runs and the applies are separate commands, so Claude Code's own permission prompt is the person's OK for each. Neither script is in any pre-approved set, and the command text holds no raw `git push` line, because the default allows any git command and a push written in the text would need no prompt.
2. **`git ls-remote`, not `git fetch`.** The plan reads what GitHub holds without writing anything locally. Where the remote's commit is not present locally, "ahead/behind" is "cannot tell", never a number. This departs from an earlier idea that a fetch runs; the fetch line is printed for the person.
3. **The only push is into the backup area, and only for a private repository.** Branches go to `refs/backup/<yyyymmdd>/heads/<branch>` and stashes to `.../stash/<n>`, each by commit id, never forced, never with a leading `+`. A branch whose name starts with a dash or that git rejects is skipped and named. If the area already exists on the remote, a time-suffixed area is used; nothing is overwritten. After the push the remote's listing is compared with the local ids and any difference is reported. The project's own pre-push hook is not run, because the move never runs a script of the project.
4. **Visibility comes from the host** through the `gh` command line tool (array arguments, no token handling of our own). Public, unknown, no `gh`, not signed in, or not GitHub: no push, one plain line naming the ordinary push the person could type themselves, after saying what it would set off (deployments recorded, workflows that run on a push). Backup references on a public repository can be fetched by anyone, so a public repository gets none.
5. **Removing a backup and restoring from it are printed lines, never run.**

## Rows (not done, said plainly)

- Renaming the repository on GitHub.
- Other systems that remember the folder (editors, task schedulers, other tools): reported where known, not edited.
- Moving across drives.
- Webhooks on backup references: not measured.
- Anything other than Windows: the commands refuse first and change nothing.

## Limits

- The measurement that the host and workflows ignore the backup area was made once, on one host. The dry run says so.
- A stash can hold work its owner chose not to commit; it goes up with the branches. The dry run says so.
- The plan id for the backup does not include the area name, so a time suffix added by a clash does not make the id differ; the apply prints the area it used.
- A sibling folder whose name ends in a dot or a colon (a name Explorer cannot make; WSL or a long-path prefix can) stays byte-identical: the rewriter only matches the project's own path when a separator, a quote or the end of a value or line follows it.
- An object-store entry (git's alternates list) that names a store INSIDE the project through a short name or a junction is not rewritten, so after the move git cannot reach the older history it points to. Nothing is deleted: the store sits in the moved folder, and the undo, or correcting that one line, brings the history back. The move's closing check now looks at every object-store entry of the project and of each repo inside it; when one no longer names a folder that exists it says "not as expected", with the undo line, instead of done.

## Enforcers

- `scripts/portfolio/move/push.test.js`: private pushes only into the area (no ordinary branch on the remote changes); public and unknown never push; odd and dash-leading names; a taken area gets the time-suffixed name; no refspec starts with a plus; stashes go by id; the source holds no force, mirror or ordinary branch push; apply needs the same plan id.
- `scripts/portfolio/move/host.test.js`: visibility and trigger answers, `unknown`/null with a reason for every failure, no network.
- `scripts/portfolio/move/doc.test.js`: the step order (dry run, wait, then `--apply`), no `git push` and no typed-only flag in the command text, nothing personal in the shipped text, and a pin that no pre-approved allow rule (default rows, ask-first set, speed profile) covers either script, proven with planted covering rules.
