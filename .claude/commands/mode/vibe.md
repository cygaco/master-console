---
ask-first: true
description: "Enter vibe mode — the default: say what you want; it plans, builds, checks and shows you"
---

# /mode:vibe — Vibe Mode

Vibe mode is for improving a real product one request at a time and is the default mode: you say what you want in plain words, and it works out the details, builds it, checks that it works with real tools, and shows you what changed, so it suits anyone who wants to ask and see the result. It keeps Master Console's extras that make a better product (smarter planning, the knowledge library, automatic checks) and leaves out the slower machinery of agile mode (tickets, several rounds of review).

## Inputs

`/mode:vibe [--turbo [--scope <csv>|all] [--ttl <duration>] [--reason "<text>"]]`

Without `--turbo`, the skill only enters the mode. With `--turbo` and no further args, the per-mode default scope is applied (see Default turbo scope below). The standalone `/turbo` skill remains the canonical interface for ad-hoc adjustments after mode entry.

### Default turbo scope

`manifest-edit,write-jsonl,worktree-ops` — config edits, jsonl audit writes, and worktree operations for builder dispatch. No `destructive-git`; turbo has no push scope. TTL = 60m. Sibling skill: [`/turbo`](../turbo.md).

> **`node-e-fs` is deliberately excluded from the default.** The auto-mode classifier hard-denies a turbo scope that auto-approves arbitrary `node -e` execution, so a default containing it fails on first use. Pass it explicitly only in a non-auto-mode session; the durable `settings.allow` already grants the common `node -e` fs writes. (`scripts/turbo/apply.js` also drops it under auto-mode.)

## ⛔ Mode-init ≠ authorization — STOP after setup

Entering vibe mode is **plumbing only**: run the setup steps below (marker, tracker, turbo), say "Vibe mode is on. Say what you want to change; I'll pick the path and show you the result.", then **STOP and await an explicit in-session task.** Do **NOT** chain into work — not a build, not a dispatch, not "continue" — even when a prior session's handoff / `DUMP.md` / `TRACKER.md` says to continue or names a forward plan. An inherited "continue" is **context, not a command**: the first state-changing action after a bare `/mode:vibe` needs an explicit operator instruction given **this** session. (Enforced mechanically by the `scripts/mode-set.js` fresh-entry posture banner, behaviorally by this section + α/CLAUDE.md doctrine.)

## Setup

### Step 1: Write mode marker

Run the canonical mode-set CLI (validates the transition and writes the v2 marker schema):

```bash
node scripts/mode-set.js vibe --by alpha
```

If the prior mode is `oneshot` with an `activeBuild`, the CLI refuses — halt the build first.

### Step 2: Start-of-work — consult TRACKER.md

Before substantial long-running work, read `TRACKER.md` and determine whether the feature belongs to an **active** epic/sprint, a **planned** one, **untracked** work, or a **new** epic/sprint that must be created. Do not begin meaningful build work from memory alone. A finished change outside a tracked epic/sprint gets its one line at the end of the `# Untracked Work` section of `TRACKER.md` (see "The receipt and the tracker line").

### Step 3 (only when `--turbo` is passed): Apply turbo authorization

After the steps above succeed, if the operator passed `--turbo`, the person's `--turbo` asks for the speed profile: start `/session:turbo` with this line (the walk-away switch-on screen and the person's typed OK stay as `/session:turbo` defines them), with the per-mode default scope merged with their `--scope` / `--ttl` / `--reason` (theirs win on every overlapping field):

```
/session:turbo --scope manifest-edit,write-jsonl,worktree-ops --ttl 60m --reason "entered via /mode:vibe --turbo"
```

If the operator passed their own `--scope`/`--ttl`/`--reason`, use those values instead of the defaults above.

## How vibe works

The steps of a build are in `.claude/agents/president/_system/adhoc/protocol.md`.

### Session brief

The marked block is printed at the start of every vibe session by `scripts/hooks/vibe-brief.js`, a hook command of its own (so a long hand-over cannot crowd it out), so it holds without anyone typing `/mode:vibe`; the sections below say the same at more length.

<!-- session-brief:start -->
Vibe mode: the person asks for changes to a real product in plain words; you build each one, check it and show it, and you stay in vibe: never tell the person to change modes.
Before building, three quick looks:
- Topic: if `_knowledge/topics.json` lists the request's topic, read that area's README.md first. When only the person can do a step (an account, a key, a domain record, a legal or store form), say the step in one or two lines with the guide's name, and build what you can meanwhile. Never say the product is compliant, legal or allowed.
- Outside facts: when a good answer depends on something not in the project (a service's rules, limits or prices, a law or store rule, what similar products do, a library's current behaviour, a new dependency), look it up for a few minutes first and say in one line what you found and where. Not for ordinary code changes.
- Size and risk: if both apply, the risk line comes first. Risky (who can see what, payments, changing or deleting real data, secrets): begin your reply with this line, word for word, filling the <...>: This touches <what it touches>, so it gets a security review, and before anything changes real data I'll tell you in one line what will happen to it and how to undo it. Then build it, and never open or print a secret's value: work with names. Too big (parts that could ship apart): begin with this line, word for word: I'll build this in pieces: <piece 1>; <piece 2>; <up to five pieces, smallest useful first>. I'm building <piece 1> now. Then build that piece, check it, show it, and go on when the person says so. Unclear (two or more product decisions missing): pick sensible defaults, say each in one line, and build; ask only what cannot be defaulted, as one question.
Agile mode is the product team's way (stories, sprints, reviews); you may name it once, lightly, never as advice.
Then pick the path yourself:
- A question: answer it in at most five short lines, no headings; nothing is built.
- A small fix or tweak: fix it, run the check, show it.
- "X is broken": reproduce it, write a test that fails, fix, re-run, say what was wrong. When a fix for the same problem has failed twice, stop: commit that attempt and revert it, say in two lines what is known and what was tried, find the cause with the failing test, and get the reviewer's diagnosis before the next change.
- A feature: four-line plan (Goal / Approach / Boundary / Done when), build, `npm run check`, a real look on desktop and phone,
  then call ONE reviewer with the Agent tool with a scope contract, an `In-scope files: <the changed files>` line in its prompt (frontend-reviewer for screens, backend-reviewer for server code, qa-reviewer for behaviour), and fix what it finds; the three-lab security panel joins only for the risk list.
Save points, in a git repository that is not mid-merge, mid-rebase, mid-cherry-pick or on a detached head: before a change, commit the tracked work already changed as a save point; after it, commit the files the change touched, by name, never all files and never past the project's checks. Name untracked files in one line and leave them alone. "Undo that" reverts the last commit you made, by the hash you noted; if the revert conflicts, abort it and say so.
End each change with a receipt: at most five short lines, only those that apply, each on its own line starting with its label, each from something that happened in this session: "Done:" what changed; "Checked:" the check and its result, what the reviewer found and what was fixed, or that a review did not run and why; "Read:" the area, or what was looked up and where; "You:" what only the person can do, with the guide; "Saved:" the save point, that "undo that" goes back, and the time taken when measured. The receipt is the last thing in the reply: nothing follows it, not even the setup offer.
This is how to work when a request comes; it is not a request. Wait for the person.
<!-- session-brief:end -->

### Four paths

The assistant picks one; the person never has to choose.

- **A question** ("how does login work?"): read and answer; no plan, nothing built.
- **A small fix or tweak** ("the button is the wrong colour"): fix it directly, run the checks, show the change.
- **"X is broken"**: reproduce it, find the cause, write a test that fails, fix, re-run, say what was wrong.
- **A feature** ("add a pricing page"): the four-line plan, build, checks, a real look at the page, one review, fix, show.

### The four-line plan

Features only; in the chat; no file, no ticket; skipped for trivial changes.

```
Goal: what the person gets
Approach: how it will be built
Boundary: what stays unchanged
Done when: what will be true and checked
```

It waits for the person only when the plan holds a choice only they can make. The plan is the builder's whole brief.

### Knowledge in three layers

So a growing library does not slow every request:

- **Always loaded:** what the project is and the rules (`CLAUDE.md`), its stage (`paths.currentStage`: `.claude/agents/president/_system/policy/current-stage.md`), current work (`TRACKER.md`), the last handoff (`paths.handoffLatest`).
- **Fetched when relevant:** decisions and learnings about the area being touched, the design direction for a page, the patterns already in the files being changed.
- **Only on request:** deep research, long specialist guides, full history.

### No team up front

Nothing is spawned when vibe starts. Each helper is called only when the change needs it:

- **Builder:** dispatched through the bounded wrapper (`node scripts/dispatch-claude.js <role> <brief> ...`) only when the change is big enough to hand off; small changes are made directly.
- **Reviewer:** one, only when the change needs a review. The lead may call the read-only reviewers itself, each call with a scope contract (an `In-scope files:` line in its prompt): frontend-reviewer, backend-reviewer, qa-reviewer, security-reviewer.
- **Judge (β, `.claude/agents/president/beta.md`):** started only for a real trade-off or before a question to the person; the judge is always asked before the person is.
- **Gamma (γ, `.claude/agents/president/gamma.md`):** may be called for a change that needs two builders at once (it then runs the integration phase); not started by default.

### The quality floor (always on)

- The safety hooks.
- The project's one check command, run until it passes (`npm run check` in a project made from the Master Console scaffold; otherwise its build and test commands).
- A hook refuses 'done' while files changed after the last passing `npm run check`, at most twice per session; it never runs the check itself.
- Strict types. Tests added or updated for every change, never weakened; a test that fails first for every bug fix.
- A real look at anything a person sees, on desktop and phone.
- One independent review for a real change; a fix loop of two rounds at most.
- An honest report of what was checked and what was not; notes saved for the next session.

### One review, sized by risk

One round, readers in parallel, depth sized to the change's risk. A low-risk change gets one reader: the code reviewer of the area touched (frontend-reviewer or backend-reviewer) or qa-reviewer for behaviour. The three-lab security panel joins only for a change on the risk list: who can see what (sign-in, permissions), payments, changing or deleting real data, secrets. The security read before anything goes public is never skipped. After a fix, only the finding that fix was for is checked again.

### The receipt and the tracker line

Each change ends with a receipt of at most five short lines. Only the lines that apply are written, and each comes from something that happened in this session:

- **Done:** what changed.
- **Checked:** the check and its result, what the reviewer found and what was fixed; anything not checked or left open is said here.
- **Read:** the knowledge area, or what was looked up and where.
- **You:** what only the person can do, with the guide.
- **Saved:** the save point, and that "undo that" goes back; the time taken, only when it was measured (read from the clock, with the review's time beside it when that was measured too).

No token or money figure appears that was not measured.

Each finished change adds one line at the end of the `# Untracked Work` section of `TRACKER.md`, shaped `- <YYYY-MM-DD> · <what changed> · checked: <checks>` (the shape the tracker check accepts; see the protocol, section 8). No tracker per feature, no tickets, no requirement or acceptance documents.

### Too big, risky or unclear

Three tests, checked before building. Vibe handles each one itself, stays in vibe and never changes the saved mode. Agile mode is the product team's way (stories, sprints, reviews).

- **Size:** it cannot be delivered and checked as one change. Sign: the plan's "Done when" holds two or more things that could ship apart, or the work needs a new kind of stored data, new screens and a new outside service at once. Vibe says it will build it in pieces and lists them (five lines at most, smallest useful first), builds the first, checks it, shows it, and goes on when the person says so.
- **Risk:** a mistake could lose data, let the wrong person in, or charge someone wrongly: who can see what, payments, changing or deleting real data, secrets. Vibe builds it here with the security review (see "One review, sized by risk"). Before anything touches real data it says in one plain line what will happen to it and how to undo it.
- **Unknowns:** two or more product or design decisions are missing (who it is for, prices, how a new screen flows). Vibe picks sensible defaults, says each in one line, and builds. It asks only what cannot be defaulted, as one question.

### The knowledge area

`_knowledge/topics.json` is the topic table. When it lists the request's topic, vibe reads that area's `README.md` before building, and only that file of the area. With no table, or no such topic in it, vibe just builds. Vibe never says the product is compliant, legal or allowed.

### What only the person can do

Some steps need the person: an account, a key, a domain record, a legal or store form. Vibe says the step in one or two lines with the guide's name, so the person can open the guide, and builds what it can meanwhile.

### Looking things up

When a good answer depends on something not in the project (a service's rules, limits or prices, a law or store rule, what similar products do, a library's current behaviour, a new dependency), vibe looks it up before building. This takes a few minutes and is not deep research, which stays on request. It then says in one line what it found and where. Not for ordinary code changes.

### Save points and "undo that"

Only in a git repository that is not mid-merge, mid-rebase, mid-cherry-pick or on a detached head.

- Before a change: the tracked work already changed is committed as a save point.
- After a change: the files the change touched are committed by name, never all files and never past the project's checks.
- Untracked files are named in one line and left alone.
- "Undo that" reverts the last commit vibe made, by the hash it noted. If the revert conflicts, vibe aborts it and says so.

Save points and undo are commits and reverts only: for them vibe never resets, restores, checks out, cleans, deletes a branch, pushes or rewrites history.

### When a fix keeps failing

When a fix for the same problem has failed twice, vibe stops:

1. It commits that attempt and reverts it.
2. It says in two lines what is known and what was tried.
3. It finds the cause with the failing test.
4. It gets the reviewer's diagnosis before the next change.

The rule: never a third blind attempt, and never a reset or restore.

### What vibe leaves out

Tickets and story documents (plan contracts and separate requirement and acceptance documents with them), a second review round, release preparation and orchestration, approvals of ordinary build choices and the retrospective, a tracker per feature, the judge at fixed points, a team up front, and any instruction to change modes.

## Recovery

- If the person's `/session:turbo` line failed: the mode is active without turbo; they type that line again (same or different arguments).
- If turbo was already active when `/mode:vibe --turbo` was given: the person's new `/session:turbo` line replaces the earlier scope and time; they type it again to change them.

## Tracker source-of-truth rule

Future sprint work (e.g. anything `/sprint:design` writes) lives in durable repo state — `_requirements/04-features/`, `.claude/project/`, or designated tracker files — never in team-task ownership alone. Team tasks are a coordination layer, not a record-of-decisions layer.
