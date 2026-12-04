---
description: Run /mc:update across every registered portfolio product sequentially. No fail-fast — failures captured in the final summary.
---

# /portfolio:sync — Portfolio-Wide MC Update

Iterate the portfolio registry and run `/mc:update` against each product. Sequential (not parallel) to avoid gh rate-limit risk.

## Usage

```
/portfolio:sync
```

No arguments. Reads `~/.mc/portfolio.json` and processes every entry.

## Implementation

```bash
node scripts/portfolio/sync.js
```

The script:
1. Loads the registry via `scripts/portfolio/registry.js#load()`.
2. For each product: emits a per-product line, spawns the `scripts/mc/update.js` of the engine folder sync.js itself sits in, as `node <engine>/scripts/mc/update.js --to <version> --source <engine> --target <repo_path>` plus `--apply` (or `--dry-run`), with a 5min timeout.
3. **No fail-fast** — capture per-product failure in the summary and continue.
4. Skip rows when `repo_path` no longer exists (emit SKIP, don't abort).
5. Print final summary table: SLUG / FROM / TO / RESULT.
6. Exit code 0 only when all products succeed; ≥1 failure → exit 1 (but every product was still attempted).

## Telemetry

The sync event fires at start, once per product (`phase: per_product`), and once at end.
