# ADR-0062 — A research map carries data, never a conclusion

- **Status:** accepted
- **Security-relevant:** yes (what a research check trusts).

## Context

An earlier version of a research pipeline had a check that read conclusions written by the same run it judged: score bands, where a claim would be used, a flag saying a correction was applied, labels, a receipt. Each fix moved the same trust one field further out, and the pipeline was never shipped.

## Decision

1. **The map carries data only, and every object is closed.** It has no field that states a result. An extra field is an error, not something that is ignored.
2. **One read-only checker computes every conclusion.** The shape is checked by `scripts/lib/schema-check.js`, which refuses any keyword it does not check, so the schema cannot hold a rule that nothing enforces.
3. **Only the checker reads the map.** Its table carries row ids, situations, outcomes and source counts. The roadmap create command's instructions take only row ids and source counts from it into a project's roadmap; no code enforces that. Situations and outcomes may hold only letters, digits, spaces and a few punctuation marks, with no domain-shaped word, no phone-shaped number and no run of five words from an excerpt.
4. **The map file must be ignored by git inside a git work tree.** Anything else is refused.
5. **The checker writes nothing.**

## Consequences

- The quote check shows only that the map agrees with itself: each quote is part of an excerpt the same run stored. It says nothing about what a source said. Nothing may call the quotes verified.
- The test that every file naming the map also names the checker is defense in depth, not the control. It matches the file name only, so a reader that builds the path is not caught. The control is that only the checker reads the map; what roadmap create takes from its table (row ids and source counts) is set by that command's instructions, which no code enforces. The session's own epic text can still be informed by pages it read, as in any research.
- Using map rows in public copy would need its own decision.
- [ADR-0063](0063-a-copy-brief-is-a-checker-output-and-the-collector-enforces-its-reading-limits.md) is that decision for the copy brief, and covers version 2 of the map and the collector.
- **Enforcer.** `scripts/checks/transformation-map-check.test.js`.
- **Not detected.** A fabricated excerpt: excerpts are not fetched again. A name or other personal detail written in plain words in a table field also passes the screen. So do fewer than five words in a row from an excerpt, and an excerpt's words reworded.
