# ADR-0060 — The public copy carries a release capsule the generator builds from the files it ships

- **Status:** accepted
- **Security-relevant:** yes. The capsule is what the update engine trusts before it writes into a person's project, and the generator is the only thing that may write it.
- **Sprint of origin:** S-PUBUPD-01, the sprint that let an install made from the public copy update.

## Context

An install made from the public copy could not update. The update engine reads `framework/releases/<version>/release.json` from the source and stops with a "missing release.json" message when it is not there; the public copy left every release folder out. The workshop's own capsule cannot be used in its place: most of its listed sources are not in the public copy, and its hashes are of bytes before the generator strips comments and rebuilds the manifest. A public install records each file's hash from the public copy's own manifest, so only a capsule built from the public bytes matches what those installs recorded.

A capsule built while the copy is being generated cannot name the public commit it will become part of. The update engine's install record takes the commit from the capsule and otherwise keeps the old one, which would leave a stale merge base for the next update.

## Decision

A. **The generator builds the capsule at generation time, from the exact files it ships.** After the staged manifest is rebuilt and before the staging gate, `scripts/public-repo/generate.js` writes `framework/releases/<version>/release.json` (version, only the post-update checks whose script ships, only the migrations whose file ships, no private commit, no machine path, no notes), `framework-manifest.json` (the staged public manifest, byte for byte) and `checksums.json` (hashes of those files, no private commit). Two runs from the same ref give the same tree. The shape is checked by one shared validator (`scripts/mc/lib/public-capsule.js`) before the staging gate.

B. **A workshop capsule never ships.** The workshop's own `framework/releases/**` stay out of the public copy, and the allowlist still may not list any release path; only the capsule the generator writes is in the copy.

C. **The update checks that capsule only for a source that is a public copy.** A public copy carries the root file `ci/GENERATED`, written by the generator. When the source has it, the update refuses before writing if the capsule is missing or its shape is wrong. A workshop source is checked as before.

D. **The install record's commit comes from the source's HEAD** when the capsule names none, and only when the source's own version file and checksums agree with the capsule (`scripts/mc/lib/capsule-commit.js`). Otherwise the prior commit is kept, which is safe: a merge base is used only when its hash matches the record.

E. **The update refreshes the entry files and the `.gitignore` block** as a fresh install writes them, with the person's own text kept. A framework block is refreshed only when its text still hashes to what the install record holds; otherwise the file is left alone and the report says why.

## Alternatives considered

- **Ship the workshop's capsule.** Rejected: its hashes and file list describe files the public copy does not hold, and it can carry private commits and notes.
- **Leave the capsule out of the public root manifest** (the capsule's own manifest and checksums not listed). Rejected: the workshop lists its own release file in the capsule and the two others in the root manifest, and the update copies those two into the target; a fresh install and an updated one should carry the same files.
- **Run the workshop's release build in staging.** Rejected: it needs the private git history and the beta-honesty gate.
- **Let the update accept a public source with no capsule.** Rejected: the update would then write on a file list nobody checked.

## Consequences

- **Security-relevant.** The generator is the capsule's only writer, and the update engine reads it with a shape check. Any change to either needs the same review as a change to the public emit boundary.
- **Public 2.4.0 and earlier carry no capsule.** An install can update only to a public release made after this change; the first such release is the first public release after 2.4.0.
- **Only the newest capsule ships,** because the emit starts from an empty tree; an updated install keeps the old capsule folders it already has.
- **Known open points,** each a roadmap row: migration entries are copied whole into the public release file (a precondition of any public emit), a post-update check without a plain script name is kept (also a precondition), the validator's path containment and manifest-against-disk checks, and the public copy's content check refusing shipped text changed since 2.4.0.
- **Tests that pin the rule:** `tests/public-repo/` (the generator and the capsule's shape), `scripts/mc/update*.test.js` (the capsule check, the commit, the entry files) and `scripts/mc/lib/` tests for the validator.

## Supersedes

Nothing. The generator's earlier rule that release folders never ship stands for the workshop's own capsules (B).

## Amendment — 2026-12-12 (unit 8 of the public-update sprint; Beta B-1212-U-U8SHAPE)

The content check's history pass accepts the already-public places, each bound to its path, line, line hash and exact public commits (bound places). The quote places are private and never shipped; the shipped allowlist keeps one narrative place in the same bound form. Anything else still refuses: commit and tag messages, and any place not listed or not at its listed commits.
