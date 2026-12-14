# ADR-0061 — A command inside a longer pasted document needs its name typed

- **Status:** accepted
- **Security-relevant:** yes. It changes how the Skill-tool guard's one allow input is written and read.
- **Sprint of origin:** the sprint after the one that let skills run however the person delivers them.

## Context

ADR-0059 counts a pasted document as the person's message. So a long document that only mentions a deploy or delete command lets the model start it. The person who runs the project asked that a command that deletes, deploys or spends counts when they type its name or paste it on its own, and not when it only sits inside a longer pasted document. Everything else works as before, a pasted session starter included: a `--turbo` in it names `/session:turbo`, which is not "typed only". The one exception is the standalone `turbo` command (see Known false positive, below). The decision and its verbatim record are in the project's private records.

## Decision

1. **Two sides inside the deny class.** Who is in the class does not change. The side is computed for each call from the skill file, never stored as a list. "Typed only": the file has a deny word or a delete word, the skill is in the settings list `mc.plain.confirmFirst`, or the call is judged by its name alone. "As before": the file is in the class by a frontmatter flag alone. The test sits in `scripts/hooks/lib/plain/catalog.js` and uses the two word lists in `risk.js`. There is no new word list.
2. **Paste marks.** `scripts/hooks/lib/plain/paste.js` reads the app's opening and closing marks. A message is clean only when every mention of the mark is a strict mark, they go open then close, each close repeats its open's id and no id is used twice. Otherwise the whole message counts as inside a paste. A paste that, once its ends are trimmed, is one line of at most 40 words with no space character other than a plain space or a tab, and begins with a /name, counts that one name as typed. With routing on, such a line that the name layer matches as a request counts for that skill.
3. **The record** is version 2 and carries two lists: `names` (typed) and `pasted` (found only inside a paste). Together they are the list recorded before. A version 1 record reads as no record.
4. **The guard** lets a name in `names` through as before. For "typed only" skills the guard can only be stricter.
5. **A visible fallback.** A clean marked paste from the person updates `pastes-seen.json` in the plain state folder. `/plain` says when marked pastes were first and last seen, or that none has been seen. No guard module reads that file.
6. **The refusal** for a "typed only" call named only inside pasted text says so and asks the person to type it in a message of their own.

## Consequences

- **Security-relevant.** It supersedes ADR-0059's consequence "A pasted document counts as the person's". It keeps ADR-0059's "Who is speaking is decided by a property" as it is.
- **Enforcers.** `scripts/hooks/lib/plain/paste.test.js`, `scripts/hooks/plain-asked.test.js`, `scripts/hooks/plain-guard.test.js`, `scripts/hooks/lib/plain/asked.test.js`, `scripts/plain/status.test.js` and `scripts/hooks/plain-hooks.test.js`.
- **Not detected.** Nothing detects an app update that stops marking pastes. The "last" date in the `/plain` line is the only signal.
- **Unmarked pastes.** A paste the app does not mark counts as typed. The smallest marked paste seen was several hundred characters, and a short multi-line paste may not be marked. So a short pasted document with a deploy command may still count.
- **A mention of the mark.** A typed message that only mentions "pasted_content" is unclean, so a "typed only" command in it is refused.
- **After an update mid-session** the old record reads as no record, so every deny-class call is refused until the person's next message writes a version 2 record; they ask again in it.
- **Known false positive.** `turbo` is "typed only" only because its description says "Removes", which the delete-word test reads. It is to be fixed in its own change.
