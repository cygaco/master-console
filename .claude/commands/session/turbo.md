---
description: The walk-away mode — ask once which exact outward commands (a push to main, a release, a host launch) may go out, then work without asking about those; also pre-authorizes local actions (permissions.allow), checks that your user settings trust this repository for pushes, and switches the build cadence to the speed levers.
user-invocable: true
ask-first: true
---

# /session:turbo

The walk-away mode: you leave, and the job is finished when you return. At switch-on it puts a single
question to you; after that it does not ask again about the steps you named. Four things in one command:

0. **The walk-away list** — at switch-on the run lists the outward commands it plans (a push
   to main, a release publish, a deploy), each written out exactly with its folder and what it
   reaches. You answer once. What you named may go out for this session, only as written. A step not on this list is not allowed. The guard refuses the forms it recognises
   (the run notes it, carries on, and tells you at the end); a form it does not recognise is held only by
   this skill's instructions. The mode grants no push, publish or deploy permission of its own; it
   records what you named and refuses the recognised forms you did not name. The checks that are not
   questions are the run's own steps and the release command's; the mode does not run them.
   Engine: `scripts/turbo/walkaway.js`.
1. **Permission pre-auth** (the original `/turbo`) — additively merge curated
   `permissions.allow` entries by scope for a bounded TTL, removing the
   "yes manifest / yes destructive-git" keyboard cadence. Thin wrapper
   over `scripts/turbo/apply.js` (snapshots `.claude/settings.json`, writes a
   runtime state file with a TTL, pairs with `scripts/hooks/authorization-gate.js`).
2. **Push trust check** — turbo cannot grant a push: the harness safety check reads
   its trust rules only from the operator's own user settings
   (`~/.claude/settings.json` `autoMode`), never from the project's settings. Apply
   and `--status` check (read-only) whether that file trusts this repository (its
   own block, or an older whole-account block for its account). If it does not,
   they print the command the operator runs: `node scripts/operator/trust-my-repos.js`.
   That command is a dry run by default — it prints the exact lines it would add or
   replace and writes nothing; the operator re-runs it with `--write` to apply. It
   trusts this repository only unless `--whole-account` is named. Turbo never runs it.
3. **Speed cadence** — switched on by every apply. See "Speed cadence" below.

> Relocated from the root `/turbo` into the `session:` namespace (it's a
> session-scoped mode). `/turbo` remains as a thin alias so `/mode:*` `--turbo`
> references keep working.

## Inputs

```text
/session:turbo [--scope <csv>|all] [--ttl <duration>] [--reason "<text>"] [--off|--status]
```

- `--scope <csv>` — comma-separated scope vocab (below). Default: `manifest-edit,write-jsonl,worktree-ops`. There is no push scope (see the push trust check above).
- `--scope all` — every scope except the safety floor.
- `--ttl <duration>` — e.g. `30m`, `60m`, `2h`. Default: `60m`.
- `--reason "<text>"` — operator-readable reason logged with the authorization.
- `--off` — restore `.claude/settings.json` from the pre-turbo snapshot; delete the runtime auth file; end this session's walk-away list.
- `--status` — active scopes, TTL remaining, snapshot path, bypass counter, cadence, push trust. `node scripts/turbo/walkaway.js status` shows the walk-away list.

## Scope vocabulary

| Scope | Pattern category |
|---|---|
| `manifest-edit` | Edits / writes to `.claude/manifest.json` |
| `destructive-git` | `git rm`, `git reset --hard` (still safety-floored) |
| `node-e-fs` | `node -e` invocations that write files |
| `write-jsonl` | `.jsonl` file writes |
| `worktree-ops` | `git worktree` operations |

## Speed cadence (the build levers)

While turbo is on, bias the build toward these levers — each one removes a class of
round-trip (`apply.js` prints them and records `cadence: "speed"`):

1. **Parallel builds by default.** Fan out independent tickets / modules to
   concurrent builder subagents against a shared interface, rather than a serial
   ticket-by-ticket loop.
2. **Batched Beta.** For low-risk sprints, do ONE upfront plan-consult that
   pre-clears the phase boundaries (β names any boundary that genuinely needs a
   halt) instead of a SendMessage round-trip at all four boundaries. ESCALATE
   still hard-halts.
3. **Right-size the gauntlet, never skip it.** The gauntlet package selector
   (applied by hand until its runtime wiring lands) picks the package from the
   change classification trailer (`Change`/`Blast`/`Risks`): a minor non-security bugfix
   gets one focused reviewer, a major or release change gets the wider package. Turbo
   bounds the gauntlet by that package; it does not skip it.
4. **Work on main closes with the store update.** `/sprint:full` skips
   release-prep when HEAD is already on `origin/main`; the retro step's status flip
   to `closed` is the close. Merge through the broker
   (`node scripts/dispatch/broker-merge.js <branch> --sp-id <id>`).
5. **Don't over-deliberate reversible bookkeeping.** Cheap, reversible, local-only
   actions (status flips, local merges, doc edits) are act-don't-deliberate.

The matching `/sprint:full` `turbo` autonomy preset (in `paths.sprintFullAutonomy`)
encodes 2-4 declaratively (`beta_cadence: batched`, `gauntlet_package: auto`,
`parallel_builds_default`, `engine_sprint_fast_close`). Adding that preset widens
autonomy, so it requires explicit operator approval +
`scripts/sprint/full.js` cadence wiring; it is not enabled by default.

## What can be named, and what each kind reaches

A named step is an exact command. It is taken only exactly as written, alone, from the folder shown,
and only while what it reaches is unchanged. The same command with anything added, changed or wrapped
is not this step. The folder must exist when the mode is switched on, so the run prepares it first
(for example the public copy's folder) before it proposes.

| What can be named | Written exactly as |
|---|---|
| a branch push | `git push <remote> <branch>` or `git push <remote> <src>:<dst>` (`<remote>` is a configured remote name, not an address) |
| a tag push | `git push <remote> tag <tag>` |
| a release | `gh release create <tag>` (with `--notes-file <path>`, `--prerelease`, `--verify-tag`, `--latest` if wanted) or `gh release edit <tag> --draft=false` |
| an npm publish | `npm publish`, with the version you name (for example version 2.4.0) |
| a production deploy | `vercel deploy --prod`, `vercel --prod` or `netlify deploy --prod` |
| a canonical release | `node scripts/mc/release-canonical.js --canonical <path> --version <x.y.z> --apply` (with `--no-tag` if wanted) |

The line is plain: single spaces and plain names only. No quotes, variables, wildcards, redirects, `;`,
`&`, `|` or a leading `+`. A command outside that form cannot be named; the run says so. Anything else
(fly, wrangler, firebase, pnpm or yarn publish) is not on this table.

What each kind reaches is read at switch-on and shown on the screen in plain words. The files and settings
listed below are compared again when the step runs, and if any of them has changed or cannot be read, the
step is refused. What GitHub or the package registry answered (a visibility, a default branch, a release
list, whether a name is listed) is not asked again. If its owner changes one of these in the meantime, for
example makes the repository public, the step is not stopped. Only what is listed is compared: the guard
starts nothing, and it does not read what a script or a hook does.

| Kind | What it reaches (shown at switch-on) |
|---|---|
| any git push | one remote address only: the push address git itself reports for that remote (a remote with more than one address, or a separate push address, is refused), its visibility, the git config files (a config that includes another file cannot be named), and every hook file in the hooks folder (each is named on the screen, and a hook that runs on your push is said so). A config that follows tags or submodules on push, or a mirror, cannot be named. An ssh address cannot be named when `~/.ssh/config` has HostName, ProxyCommand, ProxyJump, Include or Match, or git's ssh command is set (an ssh alias is refused). The branch must be a plain branch name that already exists as a branch, not a tag or another ref: a name starting `heads/`, `tags/`, `remotes/` or `refs/`, or one that is also a tag or another ref, is refused, and the ref files are compared again when the step runs. The workflow and host files shown are the ones in this checkout's folder, not those of the commit pushed |
| a release | the same git files, plus the GitHub command line's own config; the host, repository and its visibility. `gh release create` makes the tag from the default branch when it does not exist yet (unless `--verify-tag`), and the screen says so. A release in a public repository that has none yet is a first publish and is not taken. Without `--prerelease` the release is not marked pre-release |
| an npm publish | the registry the publish goes to (for a scoped name, the scope's registry from `npm config get @scope:registry` when it is set), the npm config files from the folder up to the drive root, the package name, whether it is private, and its publish settings. A package with any lifecycle script around a publish (prepublishOnly, prepack, prepare, postpack, publish or postpublish), or a publish setting whose key ends in "registry", cannot be named. The version must arrive at exactly the one named. A name the registry does not list yet is a first publish and is not taken |
| a deploy | the host link file (`.vercel/project.json` or `.netlify/state.json`) with the project it names, and the host config file. With no link file it cannot be named, because its cost cannot be told |
| a canonical release | the clone at the path you name and its git files, and the release script there, which must match the hash this folder's framework manifest records for it; it cuts the release in that clone, then pushes its main and the tag to the address shown |

The environment names that redirect these tools (for example `GIT_DIR`, `GH_REPO`, `VERCEL_*`, `NOW_*`,
`NETLIFY_*`, `npm_config_*`) must be absent at switch-on and when the step runs.

Each item on the screen shows its plain line first, then the exact command and its folder. The plain
line is worked out from what was read, by one function; the run never writes the description itself, and
the script refuses any text you add to an item. "Public" or "private" comes only from the host's own answer.

## What the walk-away list can and cannot reach

**Never taken, named or not** (the mode refuses to put these on the list, and the guard refuses
the forms it recognises as commands; a form it does not recognise is held only by this skill's instructions):

- Any forced push, and any rewrite of pushed history
- Deleting anything on a remote (a repository, a release, a tag, a deployment, a backup ref)
- Delete branches matching `backup/*` or `pre-*`
- Service signups / purchases
- A step that starts or raises a charge (a plan upgrade, a new paid service, metered spend of 5 USD or more that the step causes), or whose cost cannot be told. The test: a deploy's cost is taken as told only when it is an ordinary deploy of a host project already linked in this folder (its link file), with no change of plan and no new resource, and the list names that host and project; nothing asks the host whether that project or its plan still exists. A fly or wrangler deploy cannot be named, and a fly release command could also run a migration. A step that creates or changes a billable thing (a new project, domain, add-on, database, scaling or region) or cannot name its existing host and project is never taken
- Delete tracked uncommitted user work
- A destructive data migration
- A secret, a credential or a person's data sent off the machine
- A new public surface: a new public repository, a visibility change, a first publish to a registry, a name or domain never used before, pricing, positioning or compliance claims
- Beta consultation `ESCALATE` returns (they hold only their own step)

**May go out when you name it, as the exact command:** a deploy on a host and project already in use (production
included, on a plan you already have), a publish of a named release, a push to main, a push
to an existing public remote (after the content check and the security read). A named publish carries its version
and is taken only when it arrives at exactly that one; the checks that are not questions are the run's own steps and the release
command's, and the mode does not run them. `gh release edit <tag> --draft=false` counts as publishing that release.

Outside the list: API spend ≥ 5 USD per session stays a floor of the permission layer.
Enforced at write time in `scripts/turbo/apply.js` and again in
`scripts/hooks/authorization-gate.js`; the walk-away refusals are in
`scripts/turbo/walkaway.js`. The cadence changes speed, never the floor.

**Limits, plainly.**

- The rule comes first: A step not on this list is not allowed. The guard refuses the forms it recognises: other pushes, publishes and deploys run as Bash-tool or PowerShell-tool commands. The run notes each one, carries on, and tells you at the end. The guard recognises a fixed set of shell commands: pushes, release publishing and deploys (vercel, netlify, fly, wrangler, firebase, npm publish, gh release create).
- What it does not see: other agent sessions this run starts, preview deploys, a deploy started by one of the project's own scripts (npm run ...), shell functions and aliases from your profile, and other commands it does not know. Named steps are Bash-tool commands; the same step sent through the PowerShell tool is refused. Those are held only by this skill's instructions.
- Commands run through the Bash tool and the PowerShell tool are checked. Named steps are Bash-tool commands: the same step sent through the PowerShell tool is refused as not named.
- Separate agent sessions the run starts have their own session, and the list does not reach them.
  What a push starts is shown from this checkout's workflow and host files; automation set up elsewhere is not seen.
- The run names every branch it plans to push at switch-on, each shown with its address and reach like any other named step. A branch push the screen does not name is not allowed while the mode is on; the guard refuses the forms it recognises. A bare `git push` is one of them. A refused push never stalls the run: it is noted, the run goes on, and the closing report gives what waited with its exact line (a very long line is cut after 4,000 characters, and the report says how much was cut).
- The person's list can be ended by the off command (`apply.js --off`). That returns to today's rules and grants nothing; it clears every session's list. A switch-off is recorded for the closing report, on a best-effort basis. A list that exists but cannot be read turns the mode off; that is recorded and printed in the closing report ("the walk-away list could not be read at <time>; from then on today's rules applied").
- The answer is the whole prompt: `OK <N>` (N is the number of items on the screen; it accepts all), `OK <N> without <i>[, <j>...]`, or `none`. A bare `OK`, a wrong N, or an answer to a proposal older than 30 minutes records nothing; the mode stays off.
- A run that shows you a different list than the one it recorded, and an answer given without reading it, are not caught.
- The list is a project file; a shell write the guard does not recognise is not stopped.
- A claim inside a named release's text is not checked by code; it rests on this skill.
- Claude Code's own safety check reads only your own settings. This mode cannot answer for it,
  and a step it refuses is to be reported, not reworded; that rests on this skill, not on code.

## How long

The walk-away list ends at the first of: `/session:turbo --off`, a new session, or 24 hours
after you named it (the end time is on the screen). The 24 hours are a bound the judge set, not your words; you can lift it. The local permissions last the TTL
(60 minutes by default, `--ttl` sets it).

## Procedure

### 1. Apply (permission layer)
Run `node scripts/turbo/apply.js --scope <csv> --ttl <duration> --reason "<text>"`.
It snapshots settings, merges the scoped `permissions.allow` entries, writes the
runtime state file + TTL, prints active scopes, the push trust result and the
speed cadence.

### 1b. The one question
Build the list of outward commands from the plan in hand. Each item is the exact command, written in
the form of the table above (its `command`), plus the version for an npm publish. Nothing else: the script
refuses any other field. Make sure each command's folder exists first (prepare, for example, the public
copy's folder before you propose). Run
`node scripts/turbo/walkaway.js propose --items '<json>'` and show the person the screen
exactly as printed. The script reads what each command reaches, works out the plain line and refuses anything the
mode never takes. It also refuses to propose while a list is active: switch the mode off first; do not add to what it prints, do not reword it, do not answer for them.
The person types one line: `OK <N>`, `OK <N> without <i>`, or `none`. The prompt hook records that typed line
as the list; a shell command that calls the hook's code is not stopped. Then run `node scripts/turbo/walkaway.js status` and say in one
line what was recorded. If nothing outward is planned, propose an empty list (`--items '[]'`):
the screen says so, and the answer still switches the refusals on.

### 1c. Work, then the report
Work without asking about named steps. Run a named step exactly as written, alone, from its folder. A named step whose check fails is not taken:
record it with `node scripts/turbo/walkaway.js note --held <n> --check <name> --why <text>`.
When the work is done, or the person returns, run `node scripts/turbo/walkaway.js report`
and give them: named and let through (the guard let the command pass, which is not proof it ran); named, no attempt seen; named and held (only what the run noted: which check, why); recognised but not named,
refused, each with its exact line (cut after 4,000 characters, saying how much was cut); every switch-off row; a list that could not be read; and any other step the run itself held.

### 2. Push trust
If the output says `push trust: MISSING`, hand the operator the printed command
(`node scripts/operator/trust-my-repos.js`) in one `▶️ RUN THIS` block: it previews
the change and writes nothing; after reading the preview the operator re-runs it with
`--write`. Never run it yourself: with `--write` it edits the operator's own user settings.

### 3. Status / Off
- `--status` → `node scripts/turbo/apply.js --status`.
- `--off` → `node scripts/turbo/apply.js --off` (restores the snapshot and ends this session's walk-away list).

## Reference
- Engine: `scripts/turbo/apply.js`; walk-away list: `scripts/turbo/walkaway.js`
- Push trust (operator-run): `scripts/operator/trust-my-repos.js`
- Authorization hook: `scripts/hooks/authorization-gate.js`
- Autonomy preset pairing: `paths.sprintFullAutonomy` (`turbo` — not enabled by default)
