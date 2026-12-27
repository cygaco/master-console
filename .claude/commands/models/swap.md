---
description: Update or refresh the model table: find the latest models each lab serves, swap one in, undo. For "are we on the latest models", "any new models out", "refresh the model list", "swap us to the newest Gemini", "check for newer models and switch"; a question only runs find, swaps nothing. Also adds or retires a catalog model.
user-invocable: true
namespace: models
reads: [scripts/dispatch/catalog.js, scripts/dispatch/catalog-models.json, .claude/agents/_org/presets, .claude/agents/_org/role-registry.json, .claude/agents/_org/panel-lane-manifest.json]
writes: [scripts/dispatch/catalog-models.json, .claude/agents/_org/presets, .claude/agents/_org/role-registry.json, .claude/agents/_org/panel-lane-manifest.json, .claude/manifest.json]
---

# /models:swap — find, swap, undo

One command, `scripts/models/models.js`: find, swap, undo, and catalog for editing the model list.

**When to use it:** a lab serves a newer model, or retires one, and you want every place that
names the old model to move to the new one without hand-editing JSON.

**Plain requests that mean this flow:** "update the model table", "are we on the latest models",
"any new models out we should be using", "refresh the model list", "swap us to the newest Gemini"
(or GPT, or Claude), "check for newer models and switch". The flow is:

1. `find` shows what is new and what is gone.
2. For a change of a DEFAULT, run one quick same-packet smoke through the old and new models
   (same small review packet, compare time and catches), then get a judge ruling on the default.
   Adding a model as an option needs neither.
3. One `swap`.
4. `undo` if a real run misbehaves.

**A question only finds.** A question ("are we on the latest models", "any new models out") means:
run the find step (`node scripts/models/models.js find`) and report what is new and what is no
longer served. Swap nothing until the person asks for a swap.

## find — what is served now

```
node scripts/models/models.js find
```

Lists, per lab, the models its tool serves that the catalog lacks, and the configured models it no
longer serves. For antigravity it also lists the models served under a new display name.

## swap — replace one model with another

```
node scripts/models/models.js swap gemini-4-argon-high gemini-4-carbon-high
```

- Replaces the old model with the new one in every preset, the role registry and the panel lane
  manifest, and in the `provider_model:` line of each role spec's frontmatter (never the body), then
  syncs the role specs. That edits the **shipped defaults**.
- With `--role <role>` only that role changes, as a project-layer pin; the shipped defaults stay.
- A new model missing from the catalog is added from the lab's served list. A model the lab does not
  serve is refused and nothing is written. A swap stays within one lab.
- Takes a backup first, runs the model checks (model-resolution, model-chain, spec sync), and undoes
  itself if any check is red.
- The live check reports "ok" only when the model that answered is the new one.
- Flags: `--dry-run` (print the plan, write nothing), `--no-ping` (skip the live check),
  `--no-regen` (skip manifest regeneration). Any other flag is refused (exit 2) before anything runs.

## catalog — add, retire, or move a lab's default

```
node scripts/models/models.js catalog add <provider> <model-id> [--display <name>] [--api-id <id>]
     [--context <tokens>] [--max-output <tokens>] [--input-price <usd/Mtok>]
     [--output-price <usd/Mtok>] [--effort <a,b,c>] [--apply]
node scripts/models/models.js catalog retire <provider> <model-id> [--apply]
node scripts/models/models.js catalog default <provider> <model-id> [--apply]
node scripts/models/models.js catalog names <provider> [--apply]
```

When `find` reports renamed models, `catalog names <provider>` shows the plan and `--apply` moves the
catalog's display names to the ones the lab's tool serves now. Nothing else changes and no role moves.
It works for antigravity only, and only when `agy models` gives its full list. A renamed model that is
written by hand in the catalog source is listed in the plan and left as it is.

- Each one only prints its plan until you add `--apply`. Never edit the catalog source by hand: the
  command writes `scripts/dispatch/catalog-models.json` and changes only the entry it edits.
- `add`: take prices, context size and effort levels from the lab's own pages or the saved copies in
  `runtime/models-research`; leave out what you do not know. Antigravity needs `--display`, the exact
  name `agy --model` accepts. `--api-id` is the lab's API id when it differs from the model id.
- `retire` (a shut-down model): it refuses while a preset, a role pin, a role spec's frontmatter, the
  project manifest, the fallback or sprint routing policy, or the lab's default still names the model,
  and prints where. Run `swap <old> <new>` first, then change by hand the places it marks as ones swap
  does not edit. It does not search script source, so search the scripts for the id too.
- `default`: the model must already be in the catalog. Changing a default is a judgment call, so get a
  judge ruling first (step 2 above). Only the catalog's default moves; role pins and the other
  `default_model` settings stay where they are.
- To clear a shut-down model that the deep audit (`/models:check`) reports: add the replacement if the
  catalog lacks it, `swap`, move the default if it was the default, then `retire`. Run
  `node scripts/models/check.js` again to confirm.
- `undo` puts a catalog edit back too. Use the id the edit prints, with `--no-regen` (a catalog edit
  regenerates nothing).

## undo — put the last swap or catalog edit back

```
node scripts/models/models.js undo [<backup-id>] [--no-regen]
```

`--no-regen` skips manifest regeneration after the restore.

Restores the files from the latest swap or catalog edit that took effect (or `undo <backup-id>`) and re-syncs the role specs. A swap that rolled itself back is skipped. Before restoring, it saves what is there now and prints that snapshot id, so edits made after the swap are not lost.
