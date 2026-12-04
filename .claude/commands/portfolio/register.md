---
description: Register an existing local repo as a portfolio product in ~/.mc/portfolio.json.
---

# /portfolio:register — Register, Update or Remove a Product

`/portfolio:register <slug> <path> [<github-url>]` — Add a product to the portfolio registry. Idempotent: re-registering an existing slug with the same path is a no-op (exits 0; the path comparison ignores letter case on Windows).

`/portfolio:register --update <slug> <new-path>` — Point an existing entry at a new folder (e.g. after moving a project). Every other field is kept; `last_synced` is refreshed.

`/portfolio:register --remove <slug>` — Delete an entry from the registry.

## Input

`$ARGUMENTS` — `<slug> <path> [<github-url>]`

- **slug** — `^[a-z0-9][a-z0-9-]{0,63}$`. Exits 2 on invalid.
- **path** — absolute or relative (resolved to absolute). Must exist on disk. Exits 4 if not found.
- **github-url** — optional. `https://github.com/`, `git@github.com:`, or `git://github.com/` schemes only.
- **--update** `<slug> <new-path>` — the new path must exist on disk (exits 4 if not); an unknown slug exits 4.
- **--remove** `<slug>` — an unknown slug exits 4.
- The slug `move` is reserved (it collides with a `/portfolio:*` skill name).

## What it does

1. Validates slug regex and path existence.
2. Loads current registry via `registry.js`.
3. If slug already registered at same path → exits 0 with "already registered" note.
4. If slug already registered at a DIFFERENT path → exits 2 with existing-path context.
5. Writes new entry with `role: "product"`, `last_synced: now`, `remote_type: "github"` if github_url provided.
6. Prints success banner.
7. Emits `portfolio_register` event.

## Procedure

```bash
node scripts/portfolio/register.js $ARGUMENTS
```

## Exit codes

- `0` — registered (or already registered at same path)
- `2` — invalid slug, duplicate slug at different path, invalid github-url, wrong arguments, or an invalid updated entry
- `4` — path does not exist on disk, or (`--update` / `--remove`) the slug is not registered

## TRACE

Emits `portfolio_register` with `{slug, status: "registered"|"rejected", rejection_reason?}`. Path stored as `path_offset` in event (relative to HOME). Fail-open.
