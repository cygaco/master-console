# agy auth-fallback detector fixtures — provenance

ADR-0037. These two fixtures are the committed regression anchors for
`scripts/dispatch/agy-auth-tells.js` (`detectAgyAuthFallback`). The
genuine sample MUST be a real capture, and any derived fixture MUST document its transform — a
hand-authored "genuine" fixture encodes author assumptions.

## authenticated-serve.log — GENUINE (REDACTED real capture)
- Source: a real `agy` execution with a valid keyring. REDACTED capture, not byte-identical. These substitutions
  are applied in the committed file: the real home path → `<home>`, the project path → `<project-root>`, the
  account email → `operator@example.com`, the token expiry → `<expiry>`, the conversation
  id, request trace ids and response ids → `<conversation-id>`, `<trace-id-N>` and `<response-id-N>`, and every
  glog timestamp → shifted by one fixed offset onto a synthetic date (`0101`, starting in the second
  `12:00:00`), keeping the fractional seconds and every delta between lines. No other line was changed. (The committed redacted file therefore hashes differently from the
  original capture.)
- Shape: startup transients (`Model resolved via default`, `local chrome mode / eval mode`,
  `You are not logged into Antigravity`, `not authenticated`) at lines 1-53, THEN keyring load
  (`expired=false`, L54) and the three code-site auth-success lines (`ChainedAuth: authenticated
  via keyring` L55, `OAuth: authenticated successfully` L57, `silent auth succeeded` L68), then
  authenticated request execution with the resolver/request labels logged for "Gemini 3.1 Pro
  (High)". pid = 39296 on every line (glog field 3). SERVED-MODEL identity is UNPROVEN here (the log carries the requested/resolver LABEL, not an operator-account-config served-model attestation)
  — this fixture proves AUTHENTICATION, not which model actually served.
- Expected classification: `auth_fallback: false` (surface `auth-success`). This is the anchor that must never regress.

## unauthenticated-serve.log — DERIVED (documented transform)
- Derived from `authenticated-serve.log` by: (1) removing the three code-site auth-success lines
  (`ChainedAuth: authenticated via keyring`, `OAuth: authenticated successfully as ...`,
  `Print mode: silent auth succeeded`) and two other auth-result lines (`Auth succeeded, refreshing
  features and managers`, `applyAuthResult: …`); (2) flipping `expired=false` → `expired=true` on the
  keyring.go line. Same pid (39296), same timestamps — a synthetic UNauthenticated serve.
- Expected classification: `auth_fallback: true`. Represents the false-green:
  an unauthenticated serve that exits 0 with output but never authenticated.

## Edge cases
The sequence / concurrency / fail-closed edge cases (expired-then-refresh-success,
late-transient-after-success, interleaved-pid, rotation, indeterminate trio, year-rollover,
stdout-collision) are constructed programmatically in `../agy-auth-tells.test.js` from labeled
glog-line builders — each transform is auditable in-test rather than a separate hand-authored log.

## Real run files, scrubbed — for the run-file attribution tests
These are copies of real agy log files (each agy start writes its own `cli-<start time>.log`). Before they were
committed, the account email became `user@example.com`, the user name inside paths became `user`, every
conversation, installation and request id became a fixed placeholder, and any token- or key-looking value
became `<token>` or all zeros. Nothing else was changed, so the line structure is the real one. The
`agy-auth-tells.test.js` tests that use them are the last block of that file.
Second pass, applied to every file in this section: no file system path of the machine they came from is left. Every
workspace or project folder became `C:/Users/user/project` (written with backslashes where the log had them; a list of
workspace folders holds that one entry), every other folder name that is not agy's own became `project` or
`worktree-1`, `worktree-2` ... (numbered in the order they first appear in a file), the all-zero trace placeholder
became `0x0`, and one agy setting name that held the word "desktop" was written with "client" in its place. Only agy's
own folder (`.gemini/antigravity-cli`) keeps its name. Third pass: the token-expiry and token-refresh lines print a local
time with the machine's zone offset and name; in those lines the zone is written `+0000 UTC` and the time is moved by the
same offset (eight hours later), so each line stays consistent. The detector reads only the `expired=` word on those
lines, never the time. Line structure, log line times, process ids and prompt lengths are as they were.
- `real-print-run-signed-in.log` — one clean signed-in print-mode run. The language-server line names pid 64232 and
  the print-mode start line names a 47-byte prompt. Thread ids in field 3 differ from line to line (1, 66, 228 ...).
  Expected: `auth_fallback: false` for pid 64232 and 47 bytes, and indeterminate for any other pid or size.
- `real-toolless-print-run-signed-in.log` - one clean signed-in print-mode run made with the call that blocks agy's
  tools. That call makes agy print a warning of several lines; only the first is a log line, the rest are plain text.
  Scrubbed like the others, and the project folder name became `project`. The language-server line names pid 60724
  and the print-mode start line names a 27396-byte prompt. Expected: `auth_fallback: false` for that pid and size.
- `real-toolless-print-run-small-clock-step.log` - one clean signed-in print-mode run made with the same call that
  blocks agy's tools. Its log steps back by about half a millisecond once, between two lines written by different
  threads, and holds no two log headers run together. Scrubbed like the others, and the project folder name became
  `project`. The language-server line names pid 32752 and the print-mode start line names a 20307-byte prompt.
  Expected: `auth_fallback: false` for that pid and size.
- `real-same-second-collision.log` — the one file left behind by four agy runs that started in the same second and
  wrote into the same file. Lines of different processes overwrite each other and some are run together
  (two log headers in one line). One language-server pid (48968) and one prompt size (29086) survive, and they are
  not from the same run. Expected: indeterminate for every pid/size pair.
- `real-non-print-run.log` — a start of agy that was not a print-mode call (no "Print mode: starting" line).
  Expected: indeterminate.
- `print-run-no-sign-in-derived.log` — DERIVED from `real-print-run-signed-in.log` by deleting its three success lines
  (`ChainedAuth: authenticated via keyring`, `OAuth: authenticated successfully as ...`, `Print mode: silent auth
  succeeded`). No real print-mode run without any success line was available, so this stands in for one. Expected
  (the unchanged rule): `auth_fallback: true`.
