---
description: Verify the capsule for /mc:update --to <v> is where the update takes it from - the folder passed with --source, else the project itself.
---

# /scan:mc-capsule-resolvable

Preflight gate composed by `scripts/mc/preflight.js`. Closes failure-mode F-1 (capsule missing for requested `--to <version>`).

Looks only where `/mc:update` itself takes the release from, in order:

1. `<--source>/framework/releases/<v>/release.json` (when `--source` is passed; a network path is refused)
2. `<target>/framework/releases/<v>/release.json` (the project's own copy)

No other folder is searched: not a folder beside the project, and not a folder the project's manifest or install record names.

If found and `release.json` parses → `status: green` (evidence carries `resolvedAt`).

If found but `release.json` is malformed → `status: red` (does NOT crash the aggregator).

If absent everywhere → `status: red`, with `remediation` listing every available version per searched location PLUS the exact `--source <path>` command the operator should run.

```bash
node scripts/checks/mc-capsule-resolvable.js --to <v> [--source <path>] [--target <path>] [--json]
```

