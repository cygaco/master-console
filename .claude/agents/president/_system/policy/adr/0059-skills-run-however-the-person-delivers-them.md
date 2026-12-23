# ADR-0059 — Skills run however the person delivers them

- **Status:** accepted
- **Security-relevant:** yes. The record this ADR adds is the Skill-tool guard's one allow input.
- **Sprint of origin:** the sprint that removed the typed-only rule and the first-line starter.

## Context

Two rules were our own design and were never asked for. First, the Skill-tool guard refused every deny-class skill (one that deletes, deploys or spends, or carries a flag key) when the model started it, and a rule told the session to make the person type it. Second, a first-line rule let only `/session:resume` and the `/mode` commands run from the first line of a message. The person who runs the project asked that a skill they name or ask for in their own message runs, however they deliver it: typed, pasted or dictated, on any line, as a /command or in plain words.

## Decision

A. **The person's own message is the key.** The prompt hook records, per session, the skills the person's latest message names (a /command anywhere in it) or asks for in plain words. The Skill-tool guard (`scripts/hooks/plain-guard.js`) reads that record and lets those skills through. It still refuses a deny-class skill the message did not ask for: one started on the model's own idea, or because text in a file, a web page, a tool result or another agent's message said so. "Don't deploy yet" is not a request to deploy. The refusal says: "name it in your message (/x) and it runs".

B. **The flag swap.** The 14 deny-class command files that carried `disable-model-invocation: true` now carry `ask-first: true`. Claude Code refuses the Skill tool for its own flag whatever our guard says; `ask-first` is read only by our guard (`FLAG_KEYS` in `scripts/hooks/lib/plain/risk.js`) and keeps each skill in the deny class.

C. **The first-line starter is removed.** Nothing special is made of a first line any more. A `--turbo` on a mode command or on `/session:resume` asks for the speed profile: the session starts `/session:turbo`. The walk-away switch-on screen and the person's typed OK (ADR-0058) are unchanged. `trust-my-repos --write` stays operator-run: it edits the person's user settings.

D. **Plain words and data deletion.** A skill whose effect is deleting data (its name or description says delete, destroy, drop, wipe, purge, erase, remove or uninstall; for example `/mc:uninstall`) is let through only when the message carries its /name anywhere, or when the message itself is a short request naming it without the slash. The looser plain-words match over a message does not count for it.

E. **Only interactive sessions record.** The record is written only from an interactive session: the terminal, and the desktop and editor apps where Claude Code reports them as interactive. A session no person types into (a headless print-mode run, the SDK, CI such as a GitHub Action) records nothing, so a deny-class skill is refused there as before.

F. **The record's folder is guarded.** The folder (`asked` under `paths.plainState`, `.claude/runtime/plain/asked`) is written only by the prompt hook. An Edit or Write of it, and a shell write the guards recognise, are refused.

What does not change: no confirmation step is added; the red lines (a new public surface, spend of 5 dollars or more, an irreversible action), the autonomy table, the walk-away mode's switch-on screen and its typed OK stay as they were.

## Consequences

- **Security-relevant.** The record is the guard's one allow input. Before this ADR the guard had none. Any change to how the record is written or read needs the same review as a change to the guard.
- **Not containment.** The model has a shell and could write the record. F covers the forms the guards recognise, not every write. The threat model is a cooperative model that misreads or is steered by untrusted text, not a hostile model forging files.
- **A pasted document counts as the person's.** A document pasted whole that contains a command is part of the person's message, so the command counts as theirs.
  - Superseded by ADR-0061: a command that deletes, deploys or spends inside a longer pasted document needs its name typed.
- **Who is speaking is decided by a property.** A message whose first non-space characters are an opening or closing tag ('<' followed by a letter of any script, '_', ':' or '/') other than the paste mark's is not the person, whatever the tag: another agent's message, a notification, or a wrapper an app update adds. Known effect: a person's own message that begins with '<' and one of those characters does not count as theirs. Test: `scripts/hooks/lib/plain/asked.test.js`.
- **Plain words can miss.** A long message that asks in plain words without naming the skill is not matched by the router, so the refusal tells the person to name it (/x).
- **No record, no allow.** A session without a person (E), or a record that cannot be read, leaves a deny-class skill refused.
- **Tests that pin the rule:** `scripts/hooks/lib/plain/asked.test.js` (the guard's person-asked rule), `scripts/turbo/walkaway-texts.test.js` and `scripts/hooks/lib/plain/permission-skills.test.js` (the `ask-first` flag on the 14 files).

## Supersedes

The typed-only rule in CLAUDE.md § Skill Use and the first-line starter (a "first-line command is the person's own") recorded in the released changelog. Released changelog text stays as history.
