---
description: "From 'just MC' to something on screen — one in-project command with six steps: health (install check) → trackers (tracker files + check) → setup (intake) → canon (degrade-proof AI synthesis) → roadmap (epics + sprints) → paint (core loop serves). Step-driven, idempotent, resumable; says so when it is already finished."
user-invocable: true
---

# /bootstrap:spinup — Idea → on screen, one step-driven command

The single in-project on-ramp. Run it inside a project that has MC installed
(scaffolded via `/portfolio:new`, or a manual `/mc:setup`) and it takes you
from a bare framework to: **canonical product docs + a roadmap organized into
epics & sprints + the core loop running on screen.** One command; the steps below
are positional subcommands, not separate skills.

> **Two entry points, one implementation.** `bootstrap:spinup` is the real
> implementation (runs in the current project). From MC, `portfolio:spinup
> <slug>` is a thin wrapper that dispatches this skill into the chosen product
> via `portfolio:run`, forwarding the positional `<step>` + modifiers verbatim.
> Both reach the same result.

## Input — positional `<step>` subcommand (like `git commit`)

```
/bootstrap:spinup [<step>] [--clone <competitor-name|url>]
                  [--name <n>] [--what <w>] [--who <c>]
                  [--where android|ios|web|desktop-pc|desktop-mac]
                  [--research simple|deep] [--research-in <findings.json>]
                  [--allow-needs-input <field>]... [--repo-root <path>] [--resume] [--json]
                  [--serve-url <local url>] [--answers <file>] [--in-place]
```

- **`<step>` ∈ `{ health, trackers, setup, canon, roadmap, paint }`** — a positional SUBCOMMAND.
  Omitted ⇒ the full chain `health → trackers → setup → canon → roadmap → paint`.
  (`--phase <step>` is accepted as a back-compat alias.) An unknown dashed flag is
  refused with exit 2 and the usage line.
- **`--clone <target>`** — a MODIFIER on `setup`: derive intent from a competitor
  instead of structured args. Produces the clone doc under `_docs/clones/<slug>/`
  (kept) and feeds it into the same on-ramp.
- **`--name/--what/--who`** — structured intake captured by `setup` into the
  INTENT/brief artifact (raw → intent; canon synthesizes the substance).
- **`--where`** — the platform target. v1 scaffolds the web/PWA baseline for
  every target and records the target honestly; native packaging is a follow-on epic.
- **`--resume`** — run the FIRST missing steps, in order (a step recorded as
  complete is skipped; an older state file that lacks a newer step runs that step).
- **`--serve-url <url>`** — the local address the paint step checks (`http://` or
  `https://` on localhost, 127.0.0.1 or [::1], no user or password; anything else is
  refused with exit 2). Paint finishes when the first screen answers there.
- **`--answers <file>`** — a JSON file `{"name","what","who"}` (text, at most 200
  characters each) that sets `--name/--what/--who`; a missing or bad file is refused (exit 2).
- **`--run-app <script>`** — on a project of the person's own: runs exactly ONE `package.json` script, by name, through `paint`
  (for example `paint --run-app test --json --in-place`). Only a script name that is in the project's `package.json` is accepted. An
  install-type name (install, preinstall, postinstall, prepare, ci and the like) is refused, and a script that itself runs an install
  is refused. It never runs `npm install`: when `node_modules` is missing it runs nothing and says so. Non-Node projects run nothing.
  The result carries the exit code and the last 20 lines of output (`data.appRun`). Run it only after the person said yes to that exact command.
- **`--in-place`** — what the guided setup (`/mc:setup`) passes. Set up the project this runs in only;
  `--state`, `--clone` and a `--repo-root` other than the current folder are refused with it. If setup would create a
  NEW project instead, the run is refused (exit 2) before any step; creating a new
  project is `/portfolio:new`.

## Pipeline (idea → on screen)

```
spinup [health → trackers → setup → canon → roadmap → paint]
  → 1. health   the install check (scripts/check/install.js); no network. Done when it exits 0.
  → 2. trackers creates the tracker files that are missing (never overwrites), then runs the
                tracker validator; done when every check passes.
  → 3. setup    DETERMINISTIC: capture raw intake (--name/--what/--who/--where, or --clone)
                into the INTENT/brief + the install check. When setup would CREATE a new
                project (only without --in-place) it also creates + registers it, and the
                order becomes setup → health → trackers → canon → roadmap → paint.
  → 4. canon    AI SYNTHESIS (anti-degrade): scaffold _requirements/00-canonical/* then
                an AI synthesizes every thin field; fail-closed canon-no-unfilled-tokens gate.
  → 5. roadmap  roadmap:create — EPICS + sprints (core-loop first).
  → 6. paint    execute Epic-1's first sprint until the core loop SERVES (verify-before-claim).
```

When a step stops without finishing (a model turn is needed, or it failed) the driver
saves `lastAttempt {step, status, at, message}` in `.mc/spinup-state.json`. When every
step is complete it saves `finishedAt`; a later run with no step (with or without
`--resume`) prints `spin-up already finished at <time>` and exits 0 — an explicit
`<step>` still runs that step.

<!-- guide-anchor:DEV_SETUP anchor:spinup:preflight shape:checklist -->
> ⏱️ **Day-zero launch guide — DEV_SETUP (start the slow clocks NOW):** the moment you begin, fire off the long-lead developer-account signups — see [`_guides/DEV_SETUP_GUIDE.md`](../../../_guides/DEV_SETUP_GUIDE.md). Apple ~2d payment+verify, Google Play identity review + 12-tester / 14-day closed test, D-U-N-S days–weeks. The setup is cheap; the *waiting* is the cost — so start the waiting early. (Surfaced here by `/guides:integrate`.)
<!-- guide-anchor:API_LIMITS anchor:spinup:preflight shape:checklist -->
> ⏱️ **Day-zero launch guide — API_LIMITS (the limits ramp over time too):** third-party API usage tiers (OpenAI/AI, email, SMS, Stripe) rise gradually with account age + verified spend — money alone won't unlock them — so you can't just launch on a provider's API and serve unlimited users on day one. See [`_guides/API_LIMITS_GUIDE.md`](../../../_guides/API_LIMITS_GUIDE.md): start climbing tiers + request increases early, and architect for the ceiling (per-user quotas, backoff, fallback providers). (Surfaced here by `/guides:integrate`.)
<!-- guide-anchor:TESTING_ON_PC anchor:spinup:preflight shape:walkthrough -->
> ⏱️ **Day-zero launch guide — TESTING_ON_PC (mobile app, Windows PC, no Mac):** set up the PC test loop early — Android emulator via WHPX/Hyper-V (HAXM is dead), Expo Go/dev-client — and line up the things with lead time NOW: a cheap/refurbished Android test device, EAS + device-farm accounts, and arranged access to a real iPhone by launch-validation week (there is no legitimate iOS simulator on Windows). See [`_guides/TESTING_ON_PC_GUIDE.md`](../../../_guides/TESTING_ON_PC_GUIDE.md). (Surfaced here by `/guides:integrate`.)
<!-- guide-anchor:MINORS anchor:spinup:preflight shape:notice -->
> 🚸 **Day-zero fork — MINORS:** who is this product for? Anything under-13 (or "kids" as an audience) = 🔴 lawyer BEFORE building, not before launch; teens-as-target = amber lane with extra duties; general-audience 13+ still needs an honest age gate. See [`_guides/MINORS_GUIDE.md`](../../../_guides/MINORS_GUIDE.md). (Surfaced here by `/guides:integrate`.)
<!-- guide-anchor:COMPLIANCE_TRIGGERS anchor:spinup:preflight shape:notice -->
> ⚖️ **Day-zero triage — COMPLIANCE_TRIGGERS:** 10 questions that switch on extra duties (cross-border sales tax/MoR, SMS/TCPA, UGC/DMCA/CSAM, ad pixels/GPC, health/biometric data, sanctions). Answer them in writing on day zero and re-answer when adding feature classes. See [`_guides/COMPLIANCE_TRIGGERS_GUIDE.md`](../../../_guides/COMPLIANCE_TRIGGERS_GUIDE.md). (Surfaced here by `/guides:integrate`.)

### Steps 1–2 — health and trackers (DETERMINISTIC — no LLM, no network)
`health` runs `scripts/check/install.js --json` in the project and is done when it
exits 0; otherwise it fails naming each failing check. `trackers` runs
`scripts/trackers/init.js` (adds only what is missing) then
`scripts/trackers/validate.js --json`, and is done when the validator exits 0;
otherwise it fails naming every failing check.

### Step 3 — setup (DETERMINISTIC — no LLM)
Create the product repo only when the target isn't a MC repo yet and `--in-place`
is not given (reusing `portfolio:new`'s create callable, which also registers it);
otherwise operate in the project as it is. Setup does not register an existing
project. It captures RAW intake into the INTENT/brief artifact ONLY:
- **structured** `--name/--what/--who/--where` → a deterministic founding brief.
- **`--clone <target>`** → reuse the clone engine `scripts/portfolio/clone.js` (do
  NOT reimplement) — discover across **source classes** `product | review | landing |
  devdocs | appimg`, tag each, synthesize JTBDs / scored features / gaps /
  opportunities. The clone doc is written to `_docs/clones/<slug>/` **and kept**.
- **`--intent <file>`** → accept a brief the caller already wrote.
**A project the person already has** (a `package.json`, `pyproject.toml`, `requirements.txt`, `setup.py`, `Cargo.toml`, `go.mod`,
`Gemfile`, `pom.xml`, `build.gradle`, `*.csproj`, `composer.json`, `Makefile`, a README, or a `src/` or `app/` folder, besides Master
Console's own files) is recognised first. Setup then adds no app and no app lines to `.gitignore`, and drafts the brief from what is
there: the name (package.json, pyproject or Cargo name, else the folder name), the README's first prose paragraph, the stack from
the manifests, and the project's own commands. The three answers, when given, override the drafted lines. The `--json` result carries
what it found as `data.detected` (name, description, stack, commands). `paint` then does not ask for a web address: it lists the
commands it found (`data.appCommands`) and says so in one plain sentence.
Then runs the install check (`scripts/check/install.js`, the same check `/scan:install` runs) — a gappy install is a hard refuse.
setup is deterministic: with structured args it NEVER blocks on an interactive
prompt and NEVER exit-3 dead-ends; with no intent source at all it fails with a
clear error (it does not run an LLM discussion — the consumer gathers intake and
passes it as args, or writes a brief and passes `--intent`).

### Step 2 — canon (AI SYNTHESIS — anti-degrade, load-bearing)
Generate the full `_requirements/00-canonical/*` (7 narrative + 4 structured + the
DATA_AND_ACCOUNTS doc = 12 artifacts) from the setup brief. **The engine refuses
degraded output, no matter what a caller requests:**

1. **Scaffold (deterministic):** `scripts/canon/generate.js` renders the structural
   scaffold — valid shape, ZERO raw `{{tokens}}`; every thin field degrades to a
   visible `*needs input: <field>*` marker. This is scaffold ONLY — it NEVER ships as
   "done."
2. **Fail-closed gate (non-opt-out):** the step runs `scripts/checks/canon-no-unfilled-tokens.js`
   on the output. A raw `{{token}}`, an unreadable/empty dir, or a runner error →
   canon FAILS. There is no flag/tier/alias/skip that bypasses this gate.
3. **Synthesis handoff:** any remaining `*needs input:*` field → the step returns
   `needs_orchestration` with an `orchestration_prompt` to synthesize those
   substantive fields IN PLACE (grounded in the brief; never invent or
   generic-substitute). The consumer fulfills it and re-invokes `canon --resume`;
   the gate is the proof the synthesis was real.

**Research depth.** `--research simple` (the floor + default) or `--research deep`
(the explicit opt-up). The engine itself runs NO research: it writes a research
request file (`.canon-research-request.json` in the canon folder) for the model step,
and findings supplied with `--research-in` are used. **There is NO `--research off`/`light` and no `--auto`/skip path —
they are REJECTED non-zero (anti-degrade; the degraded-research regression class is
structurally impossible).** The bounded research fill (cited category signal) is
governed by `schemas/canon/research-fields.schema.json`; every finding MUST carry
`sources[]` (a finding with empty sources is THIN and dropped — never a silent pass).

**The one audited exception.** `--allow-needs-input <field>` may leave a
GENUINELY-EXTERNAL field unfilled (a real-world fact only the user can supply, e.g. a
D-U-N-S number) — per field, with a logged reason (`/enforcement:log`). It is NOT a
bulk escape and NEVER applies to thinkable substance.

### Step 5 — roadmap
Invoke `roadmap:create` to produce `ROADMAP.md` — grounded in the canonical docs
(preferred) or the brief/clone — with **EPICS + sprints, MVP-core-loop first**:
Epic 1's first sprint = the paint step (core loop on screen). A node process can't
run that synthesis, so the step returns `needs_orchestration`; the consumer runs
`roadmap:create` and re-invokes `roadmap --resume`. The roadmap step forces only an
untouched installer roadmap; a roadmap the person has edited is merged into, never
overwritten. There is no `--auto` thin-roadmap path (a templated roadmap is
degraded output).

### Step 6 — paint
Execute Epic-1's first sprint until the core loop **serves**, gated by
verify-before-claim: the first screen answers HTTP 200 at a local address. A live
`node` process or an existing worktree is not evidence. The gate is
`paint.verifyServe()` in `scripts/bootstrap/phases/paint.js`; it checks that
one answer and runs no build command. The first-sprint execution is product-side
(LLM-orchestrated); the step returns `needs_orchestration` and the consumer drives
it. Paint finishes when `verifyServe` passes on `--serve-url`. There is NO `--auto` self-complete path (a
bare-scaffold "serve" is a degraded first paint).

> **Visual confirmation is opt-in and needs Playwright.** The objective serve gate
> above (the first screen answers at a local address) is the only auto-verifiable
> check. A *visual* "does it look right" pass via the `visual-review` agent requires
> the Playwright MCP server connected (`mcp__playwright__browser_*`); when it is
> absent, `visual-review` correctly BAILS rather than fabricating — treat that as
> "not run," not a failure, and never claim a visual pass that didn't execute. Run
> the visual pass in a session where the MCP is connected, or document its absence.

<!-- design-overview-pointer (single bootstrap entry to the agent-grounding design library; anchor:none, NOT a guide-anchor marker) -->
> 🎨 **Design-principles guides (overview):** the first-screen UX is judged by the
> `design-lead` / `conversion-lead` / `design-quality` / `visual-review`
> agents, which ground their craft in the **design-principles guide library** —
> overview at [`_knowledge/design/README.md`](../../../_knowledge/design/README.md) (index
> `_knowledge/design/registry.json`). These are agent-grounding training references
> (`anchor: none`), not staged launch guides; the README is the one design-overview
> entry the bootstrap pipeline surfaces.
>
> ⌨️ **Reusable component patterns:** for a "type or speak, then send" input surface
> (chat, notes, capture), use the **input-composer pattern** —
> [`_knowledge/design/INPUT_COMPOSER_PATTERN.md`](../../../_knowledge/design/INPUT_COMPOSER_PATTERN.md).
> The scaffold already ships the reference component (`src/components/composer/`,
> `src/hooks/`, `src/lib/composer/`) into every product, so paint the composer from the
> pattern rather than rebuilding it; the doc's §7 taste gate + §8 checklist are the
> adoption bar.

## The consumer dispatch contract (expose, do not implement)

Each LLM step (`canon`, `roadmap`, `paint`; also any step that fails) returns — via the orchestrator's stable
`--json` status — a machine-readable handoff so ANY consumer (an in-loop Alpha
session, OR a product-side headless runner like the Master Console cockpit) can
drive **one step = one turn**:

```json
{ "phase": "canon", "status": "ok|needs_orchestration|failed", "ran": ["canon"],
  "orchestration_prompt": "<what to do>", "data": { "serveUrl": null, "firstAction": null, "roadmapPath": "ROADMAP.md" } }
```

A consumer fulfills the `orchestration_prompt` (synthesize canon / run
`roadmap:create` / execute the sprint) and re-invokes with `--resume` (which runs the
first missing step, so it picks up the same step; paint re-invokes as `paint --serve-url <url>`);
the engine's fail-closed gate is the proof the synthesis was real, not dumb. The
engine DEFINES + DOCUMENTS this contract; it does NOT spawn agents itself.

**Named enforcer:** `scripts/bootstrap/test-spinup-orchestrate.js` is the regression
enforcer of this contract — per-step seam (each step standalone + idempotent + resumable),
the anti-degrade gate (thin → `needs_orchestration`, raw `{{token}}` → fail, synthesized →
`done`), `--research off`/degrade-alias rejection, and the headless `--json` status shape.

## Execution — the orchestrator driver

```bash
node scripts/bootstrap/spinup-orchestrate.js [<step>] \
  [--name <n>] [--what <w>] [--who <c>] [--where <platform>] [--clone <target>] \
  [--intent <file>] [--research simple|deep] [--research-in <findings.json>] \
  [--allow-needs-input <field>] [--repo-root <dir>] [--resume] [--json] [--dry-run] \
  [--serve-url <local url>] [--run-app <script>] [--answers <file>] [--in-place]
```

- Each step is independently dispatchable, idempotent (2nd run = no-op), resumable.
- Deterministic steps run in-process by reusing existing engines (`portfolio:new`
  create/scaffold, `scripts/check/install.js`, `scripts/canon/generate.js`,
  `scripts/portfolio/clone.js`, `scripts/mc/generate-roadmap-scaffold.js`).
- LLM steps exit **3 (`needs_orchestration`)** with an `orchestration_prompt`; the
  consumer fulfills it then re-invokes `--resume`.
- Phase-state persists to `.mc/spinup-state.json` (completed steps, `lastAttempt`,
  `finishedAt`); `--resume` runs the first missing steps, `<step>` re-runs exactly one.
- The project folder comes only from where the setup runs or from `--repo-root`. A folder
  saved in `.mc/spinup-state.json` that differs is ignored and named in one line, and nothing
  saved there chooses a folder that is run or written. So after setup creates a new project,
  continue it with `--repo-root <new folder>` (with `--intent` and `--name` again: the new
  folder has no saved state yet), and pass again a brief that lies outside the folder.
- Seam + anti-degrade + headless-contract tests: `node scripts/bootstrap/test-spinup-orchestrate.js`.

## The remote is the person's line

This command never creates a GitHub repository and never pushes. When the person wants one, give them the exact line to type from
inside the project folder (the create path also returns it as `data.githubLine`):

```
gh repo create <name> --private --source=. --remote=origin --push
```

## Pre-flight — install completeness
The `health` step (and `setup`, after intake) runs the install check
(`scripts/check/install.js`, incl. the sprint-subsystem probe) and refuses
to proceed on a gappy install — a fresh `/portfolio:new` scaffold or a manual
`/mc:setup` must reach a complete, sprint-capable state first.

## Relationship
- `portfolio:spinup <slug>` — the from-MC wrapper (forwards `<step>` + modifiers).
- `bootstrap:ponder` — sit with direction before/around an on-ramp.
- `roadmap:create` — the roadmap step's engine (also runnable standalone).
- `/portfolio:new` — scaffolds the repo; `bootstrap:spinup setup` is it composed.

## Notes
- Reference paths via `paths.*` keys, not literals (path-lint enforces).
- Reversible per step: setup/canon/roadmap each write to their own dirs; the paint
  step's work is ordinary project files you review and commit like any other change.
- Supersedes the former standalone product-brief and competitor-clone skills —
  both are now `setup` intake modes. Their engines
  (`scripts/portfolio/bootstrap.js`, `scripts/portfolio/clone.js`) are reused.
