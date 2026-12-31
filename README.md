# Master Console

**Master Console.** An AI operating system for Claude Code: it turns one assistant into an autonomous AI company — an architect that plans, a judge that second-guesses, builders that work in isolated branches, reviewers that check every build, and a memory that survives sessions.

**Version:** 2.9.3
**Status:** Public beta ([release notes](https://github.com/cygaco/master-console/releases/tag/v2.9.3))
**Skills:** 244 slash commands
**Hooks:** 90 automated hooks
**License:** [AGPL-3.0](LICENSE)

**Quickstart, about two minutes.** In your project folder, clone the engine with `git clone https://github.com/cygaco/master-console.git ../master-console`, install it with `node ../master-console/scripts/mc-setup.js .`, then start a new Claude Code session in that folder and type `/mc:setup`. You need Claude Code, Node.js 20 or newer and Git. Each step is spelled out in [Five-minute path](#five-minute-path).

## New in 2.9.3

A patch release with three security fixes. Master Console's review pages no longer hand your project's `.env` files to an AI reviewer, which can run at another AI provider; review diffs are now made by one script that shows only known kinds of source and text files and masks, as best it can, strings that look like a key. And the Gemini part of deep research uses an API key or is left out; the scripts no longer take the saved sign-in of Google's own tool. And the sign-in runbook keeps Supabase's "Confirm email" on; earlier versions switched it off, which by Supabase's reference could let a stranger into a customer's account (not tried on a live project). All three were in the public releases from 2.1.0 to 2.9.2, so update. If you ran a review on a project with real keys, or set up sign-in with our runbook, there is more to do: no update can replace a key that was sent or change that setting for you. A secret in a format the script does not know can still reach a reviewer. What is covered, what is not, and what the security readers said: [CHANGELOG.md](CHANGELOG.md).

## New in 2.9.2

The default mode is now called vibe: say what you want in plain words, and Master Console picks the path, builds it, checks it and shows you what changed, with no team started first. Big work is built in pieces and risky work gets a security review; you stay in vibe. Every change ends with a short receipt, and in a git repository you can say "undo that". Sprint mode is now called agile; every `/sprint:` command and the older mode names keep working. New apps get one command that runs the everyday checks (`npm run check`), a report card (`npm run report-card`), and a hook that asks for the check before the assistant says it is done. Projects from the earliest public releases (2.1.0, 2.3.0 and 2.3.1) now update with the ordinary command. You are told when a Claude helper is seen to run on another model than meant. A prompt that holds a key in a format Master Console recognises is kept out of its own journal; a key in another format is not. Details, the reviews and the known issues: [CHANGELOG.md](CHANGELOG.md).

## New in 2.8.3

A patch release with one fix: calls to Google's models work again. Google renamed the models in its command-line tool, and Master Console sent the old names, so by default the security reviewer and the research lead could not run there. Master Console now looks each model up in the tool's own list and sends the name it finds. To do that it asks the tool to list its models, at most once a day while nothing changes. One outside security reader read the fix in stages: the one high finding was closed with a PASS, and the last check of the saved list of names returned FAIL over one case that stays open as a known issue; the changelog's Security review section tells it stage by stage. Details: [CHANGELOG.md](CHANGELOG.md).

## New in 2.8.2

A patch release in three parts. The repository is ready for outside security review: the security policy names a second way to report and the times the maintainer aims for, and the folder `oss-scanner/` holds the files an outside security scanner reads. The shipped Claude models are Claude Opus 5.6 and Claude Sonnet 5.6. And the public copy's own test suite passes in a fresh clone of it, on Windows and in a Linux container with the network cut off. One outside security read of this release returned FAIL, and so did the same reader's check of the changes made for it; the changelog's Security review section says what was changed, what was not read and what stays open. Details: [CHANGELOG.md](CHANGELOG.md).

## New in 2.8.1

A patch release of four fixes for a sprint's own flow. In a project made from the public copy, the merge guard no longer refuses a sprint's merge over Master Console's own pages or over the form the installer writes the settings file in; on a sprint the design step now sends the person's own request with the sprint's title; and a builder that can run past nine minutes runs in the background form, so its record says what happened. Details: [CHANGELOG.md](CHANGELOG.md).

<details>
<summary><strong>Earlier releases, 2.8.0 back to 2.3.0</strong> (click to open)</summary>

## New in 2.8.0

A minor release. In a new project, a first request to build a product now sets up the working state and, for a web product, the base of the shipped web app, then points the model to a design direction, the build and its tests, a rendered check of the pages and one read of the code. A product's first sprint runs on a light budget by itself, puts the look first, and covers the public page and pricing of a paid web app. It also fixes more ways a folder someone else prepared could have Master Console restore, run or write something it did not ship. After it, project checks are off after every install and every update until you turn them on again, an undo that names no backup acts only on backups made since the last install or update, and an update takes its release only from `--source` or from the copy it runs from. Details: [CHANGELOG.md](CHANGELOG.md).

## New in 2.7.3

A patch release for projects in a folder someone else prepared: the app scaffold, the new-product command and the launch-film command copy only the template files Master Console ships, an install or an update writes nothing through a linked folder above Master Console's own files, and a restore from Master Console's own backups restores and deletes nothing when the backup names a place outside the project or behind a link (the CHANGELOG's [2.7.3] entry lists each fix and the versions it concerns); it carries 2.7.2's installer fix and 2.7.1's model updates, which were not published on their own. Details: [CHANGELOG.md](CHANGELOG.md).

## New in 2.7.2

A patch release that fixes the installer and the update for a project installed, with an installer you obtained from us, into a folder someone else prepared, with the installer's own copy kept outside that folder (the CHANGELOG's [2.7.2] entry says what could happen and in which versions), makes an install stop when a file at one of Master Console's own paths differs from its copy, and carries 2.7.1's model updates, which were not published on their own. Details: [CHANGELOG.md](CHANGELOG.md).

## New in 2.7.1

A patch release that brings the model settings up to date: a Google model that is no longer served is replaced in the default chains and as the Google default; OpenAI's newest model leads the judging and writing roles' chains with the earlier model right behind it, while security reviews stay on the earlier model; the OpenAI default is one model everywhere; the security panel's GPT pass passes its effort in the call; and an update moves your project's provider defaults when they are ones an earlier release shipped (set `"keepProviderDefaults": true` in the manifest's `mc` block to keep yours). Details: [CHANGELOG.md](CHANGELOG.md).

## New in 2.7.0

A minor release with version 2 of the research tooling: `/growth:research` now works for any type of product, reads first with a new source collector that enforces its request limits in its own code, and writes a version 2 research map; a new router prints the sources to read for each type of product; and after a pass the map checker can print a copy brief, a planning pull and a hook seed, to standard output only. The brief is a draft for a person to check: its screen does not catch a name written in plain words. The search source needs your own key, may bill you, and has been tested only offline. 2.6.0 was cut privately and not published; its content is in this release (see New in 2.6.0 below). Details: [CHANGELOG.md](CHANGELOG.md).

## New in 2.6.0

A minor release. A skill that deletes, deploys or spends no longer runs on a name that only sits inside a longer document the app marks as pasted: type its name yourself, or paste the command on its own; a paste the app does not mark still counts as typed. New research tooling: `/growth:research` reads public pages about a type of product, writes a research map and checks that git ignores the map's file; a checker judges the map, and `/roadmap:create` can plan with a map that passes. The map is an internal planning input; using its rows in public copy is not built. Details: [CHANGELOG.md](CHANGELOG.md).

## New in 2.5.2

A patch release. A message from another agent in the same session, or a notification the app wraps in a tag, no longer counts as you asking for a skill that deletes, deploys or spends. A message of your own whose first non-space text is `<` followed by a letter, `_`, `:` or `/` does not count as yours either; type the request again without the leading tag. Details: [CHANGELOG.md](CHANGELOG.md).

## New in 2.5.1

The first public release since 2.4.0. Full notes: [CHANGELOG.md](CHANGELOG.md).
- **An existing install can update from the public copy.** An install made from the public copy of 2.4.0 or later updates with the ordinary update command: pull the newest engine folder, preview with `--dry-run`, then apply with `--apply`, both from your project folder. Each public release now carries what the update needs (a release capsule built from the exact files it ships), and the update checks that capsule before it writes anything. The installer still refuses to run over an older install; use the update command for that.
- **The update refreshes the entry files, when you ask it to.** With `--refresh-entry-files`, the update replaces the framework text between the managed markers in CLAUDE.md, AGENTS.md and the other entry files, and the managed block in `.gitignore`, so an updated project gets the current entry text. It replaces only a block it can tell is unchanged since the install, but a write that fails partway, or a save you make during the update, can lose your own text (see Known issues). The flag is off by default (see Known issues).
- **The PowerShell tool meets the guards.** On Windows, a command the agent runs through the PowerShell tool is now read by the safety guards. Upper-case names and `.exe` endings, backtick escapes, PowerShell's own built-in aliases (`ri`, `iex`, `saps` and the rest) and the call operator with a path in quotes (`& 'C:\...\git.exe' push --force`) are all read as the command they run. Everyday PowerShell is not refused. A PowerShell command that carries an encoded command is always refused with one plain line, because it exists only to hide what it runs. The gate that approves a step on your behalf stays Bash-only.
- **Walk-away mode sees the PowerShell tool.** While the mode is on, a push, publish or deploy sent through the PowerShell tool is refused like its Bash twin, and so is text the guard cannot read. Named steps are Bash-tool commands: the same step sent through the PowerShell tool is refused as not named. Variables and subexpressions are not resolved, PowerShell 7's own alias list was not measured, and profile aliases and functions are not seen.
- **`/plain` says whether this session's messages count as the person asking.** One line shows the answer, so you can see why a skill was or was not allowed to start.

## New in 2.4.0

The first public release since 2.3.1; it includes the private releases 2.3.2, 2.3.3 and 2.3.4. Full notes: [CHANGELOG.md](CHANGELOG.md).
- **Setup.** `/mc:setup` is a guided setup for a new project or one you already have: it asks before it writes, drafts the project brief from an existing project without adding an app to it, runs one of the project's own scripts only after showing you the whole command, shows which of Claude Code, Codex and Gemini are installed and signed in, and ends by introducing Beta, the second-opinion judge. A new install asks before it acts; `/mc:permissions` shows one screen to allow edits inside the project, git and the builder, or to take that back.
- **Walk-away mode.** At switch-on you name the exact push, publish or deploy commands the run may make without asking; a step you did not name is not allowed (the guard refuses the forms it recognises), and the list ends at switch-off, a new session or after 24 hours.
- **Your journal.** `/mc:journal off` stops the session journal's new entries while every safety check keeps working.
- **Updates keep what is yours,** a project folder can be moved with its history and the move undone (`/portfolio:move`), and new guides cover cold outreach (written for the United States), community distribution, a staging copy, and checking that a release is really live.

**Updating.** An install made from the public copy of 2.4.0 or later can update with the ordinary update command to a public release that carries a release capsule (built from the exact files it ships). Public releases carry one from the release after 2.4.0 on; the public 2.4.0 itself carries none, so an update to 2.4.0 stops before it writes anything. Pull the newest engine, then preview, then apply:

```
git pull        # in the engine folder
node ../master-console/scripts/mc/update.js --to <version> --target . --dry-run
node ../master-console/scripts/mc/update.js --to <version> --target . --apply
```

Run both update commands from your project folder. Pass `--source <the Master Console folder>` when the copy you run the update from does not hold the release: the update looks for no folder by itself. The installer still refuses to run over an older install before it writes anything; use the update command for that.

**An install made from the public 2.1.0, 2.3.0 or 2.3.1** updates the same way from 2.9.2 on. The update adds the files that installer listed but never wrote. It takes out of `.claude/settings.json` the hook entries that installer wrote which Master Console no longer runs at that event (the script switched off, removed, or moved to another event), after saving a copy under `.mc-backup/`, and its report names each one. In such a project the five entry files (CLAUDE.md and the four beside it) keep the older form, framework text without the managed markers. When a release changes that text, the update rewrites an entry file you have not edited to the new text (measured on CLAUDE.md). That is the update's ordinary file step; the separate refresh of the framework text between the managed markers, and of the managed block in `.gitignore`, runs only with `--refresh-entry-files` and is off by default. If your project has committed run logs (for example `.claude/project/events/events.jsonl`), the update stops before it changes your project and prints which files they are and what to do about each (for a plain file name, the command that stops git tracking it and the .gitignore line that keeps git from adding it again); do that and run the update again.

**How it was reviewed.** Of the 616 shipped files that changed since 2.3.1, 93 were read by three labs (GPT, Gemini and Claude) at the version this release ships and 434 more by at least one other lab. Read by three labs; the two-family floor printed fail on 3 of 7 packets in the second and last round, every fail by GPT; no finding was confirmed hold-class, each is a listed known issue; released on the operator's decision. The Gemini read proves a live, signed-in read, not which model served it. Six later reads of the files changed after that round found eight items we treated as hold-class, each fixed with a test that failed first; the last of those reads printed pass on the two-family floor. Every printed line and the known issues: [CHANGELOG.md](CHANGELOG.md).

## New in 2.3.4

A private patch release: `/mc:setup` is a guided setup for a new or an existing project, and the first session after an install offers it; the framework's hooks start `node` directly, with no shell (Claude Code 2.1.139 or later); the guard hooks refuse a network path; and the installer, the settings compile and the update take more care with your settings files. The three browser roles still keep a shell; a public release waits for that to be fixed.

Before this release, a three-lab panel (GPT, Gemini and a Claude reader) read the 44 changed files that a scope rule, written before the count, marked as security-relevant; every finding it raised was either fixed and confirmed closed by the readers, or recorded as a known issue under our hold rules. Another 71 changed files were read once by a single non-Claude review, and 86 were not security-read. The panel's gating check never printed a clean pass: its last run failed on one item, a code comment about a leftover temporary file, which we recorded as a known issue rather than run a third fix round, and the Gemini reads were live and signed in, but their records cannot show which Gemini model answered, so the panel is not verified as three-lab. The guard that limits what the browser-driving review roles may run is not in this release; that gap is already in 2.3.3, and this release does not widen it.

The counts are 44, 71 and 86; the file-by-file lists are kept with the private release record. Full notes: [CHANGELOG.md](CHANGELOG.md).

## New in 2.3.3

A private patch release: an update brings stale framework copies up to date, no longer garbles a file that is not UTF-8, leaves a settings file it cannot read as it is and stops tracking committed run logs every time; the session scorecard and memory pruning are more careful with your files; and the code reviewers can read but no longer run commands. The three browser roles still keep a shell; a public release waits for that to be fixed. Full notes: [CHANGELOG.md](CHANGELOG.md).

## New in 2.3.2

A private patch release: an update no longer deletes or overwrites a file you added or edited in the framework folder; it keeps yours and writes the new version beside it. A dry run changes nothing, and a rollback never undoes a later edit of yours. Run state or run logs your project committed no longer stop an update: it stops tracking them (they stay on disk) and lists each one, and an update from 0.2.0 or later never loses a staged version. Full notes: [CHANGELOG.md](CHANGELOG.md).

## New in 2.3.1

A fix release for the update path: updating a product you have worked in (one that edited framework files or committed its `.mc/` folder) from 2.2.0 or 2.3.0 now applies instead of stopping, and your edits to framework files are kept. Full notes: [CHANGELOG.md](CHANGELOG.md).

The public copy of 2.3.1 does not carry the release capsule that `scripts/mc/update.js` needs, so the update command does not run from it: it stops with `Capsule 2.3.1 missing release.json` and changes nothing. A fresh install from that copy gets 2.3.1. Public copies carry their capsule from the release after 2.4.0 on (see the Updating note above).

Running a newer copy's installer over an existing install of an older version does not update it: the installer stops before it writes anything, names the folder's install record and the version it records, and exits with code 2. Use the update command instead.

## New in 2.3.0

2.3.0 is the first public release since 2.1.0 and includes 2.2.0, which was prepared but never published on its own. Full notes: [CHANGELOG.md](CHANGELOG.md).
- Every role has an ordered list of models to try, ending on Claude, so a Claude-only setup runs every role; `/mc:health` shows which tools you are signed in to.
- `/models:swap` finds what each lab serves now, swaps one model for another, and undoes the last swap.
- You can choose the models the security review uses; the shipped choice stays the default.
- Ask in plain words: the right skill starts on its own (Plain, on by default); a skill that deletes, deploys or spends starts only when your own message names or asks for it, never on the assistant's own idea.
- Lighter review rules and faster hooks: one review round sized to the risk, and unused checks removed.
- An install now copies every script its skills need; before, a few (such as the one behind `/models:check`) were left out, so those skills failed in an installed product. Update existing products.

</details>

## Watch the launch film

https://github.com/user-attachments/assets/c89ef43e-73c0-431a-a90f-00c9d091d5d2

[![Watch the Master Console launch film](docs/launch-film-thumbnail.png)](https://github.com/cygaco/master-console/releases/tag/launch-film-v1)

## Who it is for

Master Console is for developers and small teams who already use [Claude Code](https://claude.com/claude-code) and want it to run like a disciplined engineering organisation instead of a single chat: planned work, independent review, enforced policies and memory that survives between sessions. You install it into your own project; it adds agents, slash commands and hooks to that project's `.claude/` directory.

## What it does

- **Plans and builds** — an architect, builders working in isolated git worktrees, and a sprint lifecycle (plan → design → build → gauntlet → release → retro).
- **Reviews** — independent reviewers, a QA reviewer and a security panel check every build, optionally on a different AI lab than the one that wrote the code.
- **Enforces** — every policy names an enforcer; `/scan:full` runs the whole suite.
- **Remembers** — an events log, scored learnings and reasoning traces, stored in your project.

## Your journal

Nothing is sent to us: no telemetry. Master Console keeps a journal of your sessions in this project's folder; setup adds the journal's folders to this project's .gitignore. At session start a short recap goes to Claude so it can pick up where you left off. When you ask for a review or a second opinion, the parts it needs go to the AI tool doing it (Claude, or Codex or Gemini if you signed in to them). `/mc:journal off` turns the journal off for new entries (the safety checks keep working); then these stop: picking up where you left off, automatic session handoffs and recaps, event search, learning from your prompts, the retro reminder. For a new project, setup writes `"sessionClipboard": false` under `mc` in .claude/manifest.json, so the wrap is not copied to your clipboard; set it to true to have it copied.

## Maturity and platform limits

- **Tested on Windows.** The installer is Node.js (`scripts/mc-setup.js`); `install.ps1` runs the same Node installer. macOS and Linux are untested.
- **Prerequisites:** **Claude Code 2.1.139 or later** (the hooks use a form older versions do not run), **Node.js 20 or newer** (`package.json` declares `engines.node >= 20`), Git (on Windows: Git for Windows). Provider CLIs (OpenAI Codex, Antigravity) are optional; a missing CLI degrades to the fallback declared for that role.
- **Maturity:** a public beta: actively developed, single maintainer. The current version is at the top of this page. Known issues and their workarounds are pinned in [issue #1](https://github.com/cygaco/master-console/issues/1). Deprecated aliases from the pre-2.0.0 names are removed in 3.0.0.

## Five-minute path

Open a terminal in your project folder (any shell), then:

```
# 1. Clone the engine next to your project
git clone https://github.com/cygaco/master-console.git ../master-console

# 2. Install it into this project
node ../master-console/scripts/mc-setup.js .
```

On Windows, `..\master-console\install.ps1 -Target <your-project-dir>` is a second option; it runs the same Node installer (add `-DryRun` to see the plan without writing).

Then, in this order:

1. Open Claude Code in this folder: start a new Claude Code session (run `claude` here). If it asks whether you trust this folder, say yes; hooks do not run until you do.
2. Say yes when Claude offers the guided setup, or type /mc:setup. That offer in a new session has not yet been seen in a real interactive session, so don't wait for it: /mc:setup always starts the setup.
3. When the setup ends, say what to build first, in plain words. You are in vibe mode: it builds it, checks it and shows you. (To run it like a product team, type /mode:agile.)

/mc:health stays available as the optional full check.

- Desktop app: In the desktop app, click New session (same folder) and type /mc:setup.
- No need to quit the app; a new session is enough. Quit and reopen only after installing Node.js or Git.

### No terminal? Use the Claude desktop app

In the Claude desktop app, open the Code tab, choose Local, then Open folder, and pick your project. First check that Node.js 20 or newer and Git (on Windows: Git for Windows) are installed here. Then paste this:

```text
Set up Master Console in this folder for me. First check that Node.js 20 or newer and Git (on Windows: Git for Windows) are installed here; if either is missing, stop and tell me in plain words what to install. Then run git clone https://github.com/cygaco/master-console.git ../master-console and then, from this folder, node ../master-console/scripts/mc-setup.js . Show me in plain words what it did and the one thing I do next.
```

Claude clones the engine into a folder next to yours (`../master-console`) and runs the installer. Approve each command when asked, and stay in Manual permissions for this step (automatic mode may refuse downloading and running code). Then click New session (same folder) and type /mc:setup, the guided setup.

What still needs more than Claude: Node.js and Git come from their official installers; Gemini reviews stay off until one interactive `agy` sign-in; the Claude command-line tool is needed later for builders, and Claude can install it with your approval. The desktop app path has not been checked end to end yet, including whether the hooks run there.

Then read [USER_GUIDE.md](USER_GUIDE.md) for the daily rhythm. Details of each step are under [Quick start](#quick-start) below.

## Naming note

The brand is **Master Console**; the engine in this repository was built and released under its previous name. The rebrand landed in two steps:

1. **Brand layer (this README, the docs, the story)** — landed before 2.0.0.
2. **Identifier layer** — 2.0.0. The package name is `mc`; skills live under `mc:*` (and `scan:mc-*`); environment variables are `MC_*`; the framework directory is `_mc/` and per-install state is `.mc/`; the per-install gap register is a file named MC.md (created on first use); release tags are `mc@<version>` from 2.0.0 on. The previous identifiers keep working through 2.1.x as deprecated aliases and read-fallbacks and are removed in 3.0.0 (moved from 2.1.0) — the exact policy is in [CHANGELOG.md](CHANGELOG.md). Installs at 1.2.0 upgrade through the 1.2.0-to-2.0.0 migration set shipped with the release.

## What is this?

You know how using Claude Code feels like talking to a smart colleague? Master Console turns that colleague into a company.

Instead of one assistant you get **Alex**, one identity shown in four faces depending on the work:

| Face | Symbol | What Alex is doing |
|------|--------|--------------------|
| Alpha | α | Running it — architect, spec creator, orchestrator, your main session |
| Beta | β | Checking it — independent judgment on decisions, read-only, cites precedent |
| Gamma | γ | Running a change that needs two builders at once — called only then; vibe starts no team |
| Epsilon | ε | Delivering a sprint — plan → design → build → gauntlet → release → retro |

Under Alex sit the **departments** — Product (with Quality), Engineering and Growth — as directors, leads and specialist workers: builders and fixers that write code in isolated git worktrees, code-quality reviewers, a QA reviewer (traceability, integrity and 13 failure-mode personas), a three-lab security panel, and design/visual reviewers. Roles, models and reporting lines come from one registry file, `.claude/agents/_org/role-registry.json`. See [AGENTS.md](AGENTS.md) and [AGENT-STRUCTURE.md](AGENT-STRUCTURE.md).

Around the agents:

- **244 skills** — slash commands such as `/fix:fast`, `/research:deep`, `/sprint:full`, `/sleep:deep`. They live under `.claude/commands/<namespace>/<name>.md`.
- **Hooks** — things that happen automatically around every prompt, edit and command: secret scanning, formatting, path guards, dispatch guards, tracker validation. Registered in `.claude/settings.json`; the scripts are under `scripts/hooks/`.
- **Memory** — an append-only events log, scored learnings with a validation lifecycle, reasoning traces, and a sleep/dream consolidation cycle that prunes and promotes what the system learned.
- **Enforcement** — every policy names an enforcer or logs the gap; `/scan:full` runs the whole enforcer suite; the sprint lifecycle refuses to close without real evidence.
- **Cross-provider dispatch** — reviewers and judges can run on a different AI lab than the one that wrote the code, through each lab's own CLI.

## Quick start

### What you need

1. **Claude Code** — the desktop app, the CLI or the VS Code extension (builders later need the `claude` command)
2. **Node.js 20+** — the hooks and scripts are JavaScript (`package.json` declares `engines.node >= 20`)
3. **Git** — for version control and builder isolation (builders work in worktrees)

### Install

Open a terminal in your project folder (any shell), then:

```
# 1. Clone the engine next to your project
git clone https://github.com/cygaco/master-console.git ../master-console

# 2. Run the installer from inside your project
node ../master-console/scripts/mc-setup.js .
```

Then: start a new Claude Code session in this folder (run `claude` here) and say yes if it asks whether you trust the folder; say yes to the guided setup when Claude offers it, or type /mc:setup. When the setup ends, say what to build first, in plain words; you are in vibe mode, which builds it, checks it and shows you. In the desktop app, click New session (same folder) and type /mc:setup. /mc:health is the optional full check.

On Windows, `..\master-console\install.ps1 -Target <your-project>` is a second option (add `-DryRun` to see the plan without writing). install.ps1 runs the same Node installer. Both copy the agents, skills, hooks, schemas and templates enumerated in `.claude/framework-manifest.json`, detect your tech stack, write `.claude/manifest.json`, compile `.claude/settings.json`, and record an install snapshot so `/mc:update` can upgrade you later.

### Optional: provider CLIs

The role registry spreads roles across providers. Builders, fixers and the engineering leads run on Claude; the code-quality reviewers run on a different Claude model than the builders; Beta, the Product and Growth directors and leads, the ops analyst and the cabinet consult run on OpenAI through the Codex CLI; the security reviewer's Gemini lane and the research lead run through the Antigravity `agy` CLI. Dispatch is CLI-only — the engine never calls a provider API where a CLI exists.

```
# OpenAI — Beta, Product and Growth judgment, ops analyst
npm i -g @openai/codex
codex login

# Gemini — through the Antigravity `agy` CLI (the standalone `gemini` CLI is not used)
# Install and authenticate per the Antigravity CLI setup; see ANTIGRAVITY.md.
```

β and ε run on your Claude subscription by default; Codex and Gemini are optional add-ons, used when you are signed in to them. (The roles listed above as running on OpenAI or Gemini do so only when that tool is signed in; β's own teammate always runs on Claude, and its one-off consults use Codex, then Gemini, then Claude.) Every role has a list of models to try in order (the default preset, `.claude/agents/_org/presets/default.json`), and each list ends on Claude Opus 5.5, so a Claude-only setup runs every role. `/mc:health` shows which tools you are signed in to: it asks each tool's own status command (`claude auth status`, `codex login status`, and `agy models`, which contacts Gemini's own service to list its models); the engine itself calls no AI service to check. Its readiness check (`scripts/checks/dispatch-readiness.js`) opens the Codex and Gemini sign-in files only to see which kind of sign-in is there (a login or a metered key), and prints none of their contents. The answer is kept for 7 days; `/mc:health` refreshes it, so run it again after you sign in to or out of a tool. When the saved answer is missing or older than 7 days, a tool that is not installed is skipped and every installed tool is tried. Limits: which Claude models a given Claude plan offers is not something the engine can see, and Anthropic does not document per-plan access to Sonnet 5.5 (the builders' model); Fable models can bill to usage credits on some plans. The full security review needs Codex as well as Claude; the lighter one-pass review passes on its one lab (Gemini by default) and counts only as one lab's review, never as a multi-lab sign-off. Without Codex a full security review stays blocked rather than passing, unless the project's labelled Claude-only fallback is on (it is on for new installs) and Codex and Gemini are both signed out or not installed; with Gemini signed in but no Codex it stays blocked (see the known gaps below). Change a role's model with `/models:route` (your choice is kept in `.claude/manifest.json`, never in the shipped role files; `node scripts/dispatch.js set <role> --default` undoes it), or switch presets with `node scripts/dispatch/presets.js use <id>`. For a role that runs inside Claude Code, a pin chooses a tier (Opus, Sonnet, Haiku or Fable), not an exact version: Claude Code is told the tier when it starts the role. A pin that names the role's default model is still a pin; an entry that names only a provider is not. Full per-role chart: [AGENTS.md § Dispatch Topology](AGENTS.md).

Known gaps in this release:
- A saved "signed out" answer (`.claude/runtime/model-signin.json`) is used without a live re-check, so anything that can already edit your project could forge it to move a role to a later model on its list; each move is recorded, and security-review roles refuse instead of moving.
- The Claude-only security fallback is on for new installs; an existing project keeps whatever it has, and an update never changes it. To switch it on or off, set `mc.securityClaudeOnlyFallback` to `true` or `false` in `.claude/manifest.json`. With it on, a security review by Claude alone counts only when Codex and Gemini are both known to be signed out; a lab whose sign-in could not be read never counts as signed out, and the review stays held with one plain next step. A result that counts is labelled "reviewed by Claude only — no second lab", wherever it is shown. The security step has been driven by script as a gauntlet step, in a clone set up like an install with the other labs signed out, and returned its Claude-only label. A Claude-only project's sprint has been run once end to end with the setting on, in a throwaway install with Codex and Gemini not installed: a small change to a login check ran from plan to a close that said "done". Its security review ran on the full-panel tier, and with neither other lab present the labelled Claude-only result answered. What such a pass proves: "Passed on the conductor's saved copy of Claude reviewers' replies; the record binds the verdict to those bytes but cannot show the reviewer wrote them; no second lab read the change." One real full panel run on the main branch with both readers' selections compared side by side has NOT YET BEEN RUN. With the setting off, and without Codex or Gemini, a security review stays blocked rather than passing.
- A real full security panel run has passed its final check, on one small change and before that check was later made stricter; no real full run has passed the stricter check yet. That pass met the two-lab minimum only: the three-lab rating stays blocked, because nothing proves which model Gemini served.
- The guard reads a linked skill when the link sits directly in a skills or commands folder. For a link placed deeper, inside a subfolder of .claude/commands, name its folders and files after the skills, or the guard may not recognise a risky one. A broken, looping, oversized or unreadable link directly in those folders makes the guard refuse any skill it finds no readable file for, built-in ones included, until you repair or remove the link.

### Verify

```
/mc:health    — checks every system, reports green / yellow / red with plain-English fixes
/mc:doctor    — the full-coverage diagnostic
```

Then read **[USER_GUIDE.md](USER_GUIDE.md)** — the daily-rhythm guide: modes, the terminal setup, skill sequences, and (most important) git discipline.

## Start here — five skills

| Skill | What it does |
|-------|--------------|
| `/fix:fast` | Quick diagnosis: read the error, find the cause, fix it, verify |
| `/fix:deep` | Deep fix: framework selection, five candidate solutions, root cause, prevention |
| `/scan:full` | Run every check in parallel and get one unified health report |
| `/session:handoff` | Write a rich handoff document for the next session |
| `/commit:land` | Commit, push the branch, merge into the default branch |

## Asking in plain words

You do not need the slash or the exact skill name. Say what you want, typed or dictated — "show me what's next on the roadmap", "checkpoint this session", or a command read aloud, such as "session colon end" — and the assistant works out which skill you mean and what to give it. A command you type with the slash runs as usual.

For a skill that deletes, deploys or spends, it runs when your own message names it (a /command anywhere in the message, typed, pasted or dictated) or asks for it; inside a longer document the app marks as pasted you have to type its name yourself (a command pasted on its own still counts). A check stops the assistant from starting one you did not ask for, on its own idea or because text in a file or web page said so, when the skill's name or description names one of those actions, or when the skill is marked to ask first or to be started only by you; it judges those words, not what the skill's steps do.

This is on by default. Type `/plain` to see whether it is on and what it costs in tokens, and to switch it off or on. Switching it off leaves that check in place. More in [USER_GUIDE.md](USER_GUIDE.md#15-say-what-you-want).

## Modes

| Mode | Who is in the room | When |
|------|--------------------|------|
| `/mode:solo` | You + Alpha | Quick one-off tasks; it starts no helper on its own |
| `/mode:vibe` | Alpha, and a helper only when the change needs one | The default. Say what you want; it plans, builds, checks and shows you. No team up front |
| `/mode:agile` | Epsilon conducting the org | For product managers who vibe code and want sprints with written stories, the full review package, a release check and a retrospective. You enter it by choice |

`/mode:adhoc` and `/mode:sprint` are the older names of vibe and agile and keep working.

Entering a mode only sets it up; nothing builds until you give an explicit task.

## How it fits together

```
 You: plain words, or a /command
        │
        ▼
 Claude Code session       Alex α plans and hands out the work; β gives a second opinion
        │
        │   every prompt, command, edit, skill start and agent spawn passes through
        ▼
 Hooks                     scripts/hooks/, wired in .claude/settings.json
        │                  guards refuse, validators check, loggers record
        │
        ├──► Skills        .claude/commands/: the procedures the agents follow
        ├──► Builders      each one in its own git worktree, never in your working folder
        └──► Dispatch      scripts/dispatch/: reviewers, judges and the security panel, each through
        │                  its AI lab's own command-line tool
        ▼
 Records in your project   events log, learnings, trackers and the evidence a release needs
```

The installer and the updater (`scripts/mc-setup.js`, `scripts/mc/update.js`) copy the framework into your project and keep your own edits. What the project treats as trusted, where untrusted input enters and how a security finding is rated are in the [threat model](oss-scanner/threat_model.md).

## Repository layout

```
.
├── CLAUDE.md               — Alex's identity and operating doctrine (merged into your project)
├── AGENTS.md               — agent system router; AGENT-STRUCTURE.md — the org tree
├── install.ps1             — PowerShell installer; scripts/mc-setup.js — Node installer
├── .claude/
│   ├── agents/             — president/ (Alex's faces), engineering/, product/, growth/, _org/ (role registry)
│   ├── commands/           — the 244 skills, one .md per slash command, grouped by namespace
│   ├── project/reference/  — reasoning frameworks, operational loop, sprint workflow reference
│   └── settings.json       — compiled hook wiring
├── scripts/                — hooks/, dispatch/, sprint/, paths/, checks/, mc/ (install + release engine)
├── framework/              — paths registry source (framework/paths.registry.json)
├── _requirements/          — spec templates: canonical brief, design system, architecture, features, ops, security, testing
├── _mc/                    — framework zone: product templates (app scaffold, sprint, roadmap, portfolio, canonical docs)
├── patterns/               — validated implementation patterns
├── trackers/               — the enforced tracker system (ships templates; /trackers:init creates TRACKER.md and the epics/ and sprints/ directories; scripts/trackers/validate.js is the validator)
└── schemas/
```

The `.claude/` directory in this repository **is** the framework; the installer copies it into your project's `.claude/`. Paths inside agent specs are written for the installed location.

Project paths are never hard-coded in skills, agents or hooks; they are `paths.X` keys resolved from `framework/paths.registry.json` (the source) into `.claude/paths.json` (generated by `node scripts/paths/build.js`).

## Skills by namespace

Browse `.claude/commands/`. The namespaces:

| Namespace | Purpose |
|-----------|---------|
| `fix`, `qa`, `redteam`, `ui` | Diagnose and fix; QA personas; security red-team; design-system review |
| `scan` | Enforcers and health checks — `/scan:full` runs them all |
| `mode`, `session`, `turbo`, `permissions` | Modes, checkpoints, handoffs, resume, speed levers |
| `sprint`, `epic`, `trackers`, `roadmap`, `issues`, `report` | The planning and tracking lifecycle |
| `karpathy`, `etc` | Closed-loop artifact optimization; skill authoring with eval packs |
| `learn`, `sleep`, `beta`, `memory`, `reasoning` | Learning extraction, consolidation, judgment model, memory verification |
| `research`, `discover`, `maps`, `docs` | Multi-provider research; system discovery; relationship maps |
| `agents`, `models`, `hooks`, `skills`, `paths`, `manifest`, `enforcement`, `events` | Managing the engine itself |
| `bootstrap`, `portfolio`, `admin`, `cockpit`, `panel`, `guides`, `knowledge`, `playbook` | Product on-ramps, multi-product operation, founder panels, guide and knowledge libraries |
| `growth`, `content` | Message briefs, angles, landing pages, ad creative, posts |
| `mc` | Install, update, release, health, diagnostics of the engine (the pre-2.0.0 `warp` names remain as deprecated aliases until 3.0.0) |
| `commit`, `linters`, `fav`, `check` | Landing work; linters; favourites; deprecated `check:*` aliases for `scan:*` |

## Requirements system

The installer scaffolds a `_requirements/` folder skeleton — one place for every document a product needs:

| Folder | What goes here |
|--------|------|
| `00-canonical` | Product brief, model, glossary, golden paths |
| `01-design-system` | UX principles, colours, components |
| `03-architecture` | Stack, data flow, security |
| `04-features` | Feature specs (PRD, stories, inputs) |
| `05-operations` … `10-contracts` | Operations, security review, testing, automation, integrations, contracts |

The folders ship empty; author your specs from the templates in `_requirements/_standards/` (PRD, high-level and granular stories, inputs, review process). `_requirements/_audits/AUDIT_TEMPLATE.md` carries `<!-- GUIDANCE: -->` comments for a systematic review.

## Your project

The installer creates `.claude/manifest.json` in your project. It tells Alex what framework you use, where your source lives and what you are building. Edit `CLAUDE.md` to describe your project, edit the manifest to configure hooks and guards, author feature specs under `_requirements/` using the templates in `_requirements/_standards/`, and use `/skills:create` to add your own skills.

## Public product boundary

This repository is a **generated distribution** of a private upstream. It contains the blank framework only: agents, skills, hooks, scripts, schemas, templates and docs. It contains no operator, customer, session, journal, memory or private-product data.

- **Where your state lives.** After install, everything your own use produces stays in *your* project: `.claude/project/events/`, `.claude/project/memory/`, `.claude/runtime/`, and `.mc/`. The installer adds these to your `.gitignore`, so they are not committed by default.
- **Verify the boundary locally.** From the repository root:

  ```
  node ci/no-personal-content.js --root .
  ```

  The check needs a fingerprint file (`--fingerprints <file>` or the `MC_NPC_FINGERPRINTS_FILE` environment variable). The fingerprints are private by design; how they are supplied is explained in [CONTRIBUTING.md](CONTRIBUTING.md). Without one the check exits 2 rather than passing.

## Contributing

Issues and patches are welcome. Pull requests from forks cannot pass the personal-content check by design (it needs private fingerprints), so maintainers port accepted changes upstream and they ship in the next generated release. See [CONTRIBUTING.md](CONTRIBUTING.md).

New here? Opening a new issue offers five starter forms, each sized for a first contribution: try the install on macOS or Linux, fix one thing in the docs, report a guard that refused something harmless, report plain words that started the wrong skill, or write down a case no test covers.

## Documentation

- [USER_GUIDE.md](USER_GUIDE.md) — how to actually use it day to day
- [AGENTS.md](AGENTS.md) · [AGENT-STRUCTURE.md](AGENT-STRUCTURE.md) · [CLAUDE.md](CLAUDE.md) — the agent system and doctrine
- [CHANGELOG.md](CHANGELOG.md) — what changed, release by release
- [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- [oss-scanner/threat_model.md](oss-scanner/threat_model.md) — the threat model: what is trusted, where untrusted input enters, how severity is rated

## Support

- Run `/mc:health` first; it names the failing system and the fix.
- Bugs and questions: [GitHub issues](https://github.com/cygaco/master-console/issues). Security reports: see [SECURITY.md](SECURITY.md) — private vulnerability reporting on the repository; never put the details in a public issue.

## License

Master Console is free software under the [GNU Affero General Public License v3.0](LICENSE). The engine in this repository is fully open; a hosted **Master Console UI** may later be offered separately (open core). Contributions are accepted under the same license — see [CONTRIBUTING.md](CONTRIBUTING.md).
