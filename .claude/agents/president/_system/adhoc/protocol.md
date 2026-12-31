# Vibe Protocol

The steps of a change in vibe mode (stable id `adhoc`), run by the lead; Gamma follows the same steps when it is called for a change that needs two builders.

## When to use

- **Vibe is the default:** changes asked for in plain words. Vibe stays in vibe: it never tells the person to change modes and never changes the saved mode. Agile mode is the product team's way (stories, sprints, reviews).
- **Too big, risky or unclear** (detail: `.claude/commands/mode/vibe.md`, same heading): too big is built in pieces (five listed at most, smallest useful first, the next when the person says so); risky is built here with the security review, and one plain line says what will happen to real data and how to undo it before anything touches it; unclear gets stated defaults and at most one question.
- **Before building:** read the area's README.md when `_knowledge/topics.json` lists the topic; name the step only the person can do, with its guide; look up an outside fact that matters (a few minutes, one line on what and where). Never say the product is compliant, legal or allowed.
- **No team up front:** a builder, a reviewer, the judge (β) or Gamma is called only when the change needs it. β is for a real trade-off, and is always asked before the person is.

## 1. Pick the path

The assistant picks one; the person never has to choose.

- **A question:** read and answer; no plan, nothing built.
- **A small fix or tweak:** fix it directly, run the checks, show the change.
- **Something is broken:** reproduce it, find the cause, write a test that fails, fix, re-run, say what was wrong.
- **A feature:** every step below.

Knowledge in three layers, so a growing library does not slow every request:

- **Always loaded:** what the project is and the rules (`CLAUDE.md`), its stage (`paths.currentStage`: `.claude/agents/president/_system/policy/current-stage.md`), current work (`TRACKER.md`), the last handoff (`paths.handoffLatest`).
- **Fetched when relevant:** decisions and learnings about the area being touched, the design direction for a page, the patterns already in the files being changed.
- **Only on request:** deep research, long specialist guides, full history.

## 2. The four-line plan (features)

In the chat; no file, no ticket; skipped for trivial changes.

```
Goal: what the person gets
Approach: how it will be built
Boundary: what stays unchanged
Done when: what will be true and checked
```

It waits for the person only when the plan holds a choice only they can make.

## 3. Build

- Build in small steps. The lead edits directly for small changes; a builder is used only when the change is big enough to hand off.
- A handed-off builder's whole brief is the four-line plan (for a bug: how to reproduce it and the failing test).
- Every change adds or updates a test; a test is never weakened. A bug gets a failing test first.
- Run the project's one check command until it passes (`npm run check` in a project made from the Master Console scaffold; otherwise its build and test commands). Types stay strict.
- **Save points** before and after each change, and "undo that" by revert: the rules are on the vibe page, § Save points and "undo that". Files are committed by name; no reset, restore, clean or history rewrite.

> ### ⚠ CANONICAL DISPATCH — NO EXCEPTIONS
>
> **Builders and fixers** (`*-builder`, `*-fixer`, `stub-scaffold`) **MUST** be dispatched via Bash subprocess: `node scripts/dispatch-claude.js <role>` for Claude-routed build roles (the bounded wrapper; raw `claude -p --agent <build-role>` silently REAPS and is blocked by the dispatch-route-guard hook), `node scripts/dispatch-agent.js <role>` for OpenAI/Gemini-routed. **Do NOT use the in-process `Agent` tool** for them: it returns the full agent response into the conversation, while Bash dispatch parses only the JSON envelope. See `.claude/agents/president/gamma.md` Dispatch Method for the full reference pattern.

```bash
# build-chain Claude role (builder/fixer/*-builder/stub-scaffold) — bounded, recorded:
node scripts/dispatch-claude.js <build-role> <prompt-file> --model sonnet -w
# non-build Claude role (test-runner/visual-review) — raw fallback is allowed:
claude -p --model sonnet --agent <agent-name> "prompt"
```

Builders are `frontend-builder`, `backend-builder` and `security-builder`: one per feature area, dispatched one after another.

## 3.5 Integration phase (multi-builder features only)

A change that needs two builders is Gamma's (`.claude/agents/president/gamma.md`).

When a feature was built by **more than one builder** (e.g. `frontend-builder` +
`backend-builder`), Gamma runs an explicit **integration phase** AFTER the builders
return and BEFORE the gauntlet — it OWNS the FE↔BE seam (shared files, generated types,
env/data contracts, an end-to-end smoke test, and FE/BE merge order/conflict policy). The
producer (backend) defines the shape; the consumer (frontend) adapts (`own-the-integration-seam`).
Gamma writes a per-run integration manifest to `runtime/integration/<feature>/manifest.json`
and runs the **reject-not-lint** acceptance gate:

```bash
node scripts/checks/integration-seam-gate.js runtime/integration/<feature>/manifest.json
```

exit 0 = seam governed (or single-builder N/A) → proceed to the gauntlet; exit 1 = blocking
defect (fix brief → builder/fixer, two rounds at most, re-run the gate); exit 2 =
fail-closed error → HALT. In oneshot (no α/β) an unresolved conflict is parked via
`scripts/arbitration/emit.js` (owner `gamma_integration`) and the run-end resolver blocks
ship-ready. Full detail: `.claude/agents/president/gamma.md` → "Integration phase".
Single-builder features skip this step.

## 4. Look

Anything a person sees is opened and looked at, on desktop and on phone, before the review. For a larger visual change the `visual-review` role can look as well (in-process `Agent` tool: it needs the browser tools).

## 5. One review, sized by risk

One round, readers in parallel, depth sized to the change's risk (`paths.decisionPolicy` § Review and hold rules). A real change gets one independent review.

| The change | Who reads it |
|---|---|
| Low risk, mostly screens | `frontend-reviewer` |
| Low risk, mostly server or data code | `backend-reviewer` |
| Low risk, mostly behaviour | `qa-reviewer` |
| On the risk list: who can see what (sign-in, permissions), payments, changing or deleting real data, secrets | the above, plus the three-lab security panel (`paths.agentDispatchGuide` § "Security runs as a 3-lab panel") |

The security read before anything goes public is never skipped. With no requirements map the testing reviewer skips its requirement-to-test check (`.claude/agents/product/quality/qa-reviewer.md`, "no `_requirements/` yet").

The lead may call these read-only reviewers itself; Gamma dispatches them by Bash (`node scripts/dispatch-agent.js <role> <prompt-file>` for OpenAI/Gemini-routed, `claude -p --agent <role>` for the Claude fallback).

The reviewer specs list no shell. Before any reviewer is dispatched, run the change's tests and the git/npm commands yourself, write the diff file (with `node scripts/dispatch/review-diff.js` and in no other way: it leaves secrets files out), test result file and repo facts file, and name them in each brief (the `REVIEW INPUTS` block: `.claude/agents/president/gamma.md`).

**A reviewer FAIL holds the change.** Only a hold-class finding (an outsider-usable security hole, data loss, a false claim about a user's data) holds it; every other finding is listed as left, and fixed afterwards. The dispatcher CANNOT override a binding FAIL: a change whose hold-class finding still stands is reported as failed, never as done. `scripts/checks/adhoc-fail-override.js` (`/scan:adhoc-fail-override`) rejects that in a `GAMMA_RESULT`; for a change the lead reports without one, nothing detects it.

## 6. Fix loop

- Two rounds at most; the second needs a product reason in one sentence.
- A small fix is made directly; a handed-off one goes to the fixer of the failing reviewer's area through the bounded wrapper: `node scripts/dispatch-claude.js <pod>-fixer <fix-brief-file> --model sonnet -w`.
- After a fix, only the finding that fix was for is checked again.
- When a fix for the same problem has failed twice: commit that attempt and revert it, say in two lines what is known and what was tried, find the cause with the failing test, and get the reviewer's diagnosis before the next change. Never a third blind attempt.

## 7. Report

A receipt of at most five short lines, only those that apply, each from something that happened in this session: Done, Checked (with anything not checked or left), Read, You, Saved (with the time, only when measured). The lines are defined on the vibe page, § The receipt and the tracker line.

Save notes for the next session. Gamma returns the same facts as its `GAMMA_RESULT` (shape: `.claude/agents/president/gamma.md`).

## 8. One tracker line

Each finished change adds one line at the end of the `# Untracked Work` section of `TRACKER.md`:

```
- <YYYY-MM-DD> · <what changed> · checked: <checks>
```

Remove the words "None currently recorded." from that section if they are there. Keep the line free of links and of the tracker's banned vague phrases: `scripts/trackers/validate.js` turns red on a banned phrase or a link to a missing file. It does not read the line's shape, so nothing detects a malformed or missing line. Pinned by `tests/regression/S-MODES-01/vibe-tracker-line.test.js`.

## What vibe does NOT do

- No tickets, plan contracts, or separate requirement and acceptance documents
- No tracker per feature, no release orchestration, no retrospectives
- No scheduled review rounds, and no judge (β) at fixed points
- No asking the person to approve ordinary build choices
- No telling the person to change modes
- No store.json state machine updates, cycle counting or heartbeat management
- No points/XP/rank calculation
- No lead agent analysis (unless caller requests)
- No pre-flight skeleton verification
- No phase sequencing — the person decides what to build

Agile keeps the tickets, documents, review rounds, judge points, release and retrospective.
