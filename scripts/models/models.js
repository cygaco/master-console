#!/usr/bin/env node
"use strict";
const HELP = [
  "models find [--json] [--provider <p>]      what each lab serves now, and what is gone",
  "models swap <old> <new> [--role <r>]       replace one configured model (shipped defaults unless --role)",
  "     flags: --dry-run  --no-ping  --no-regen",
  "models undo [<backup-id>] [--no-regen]     put back the last swap or catalog edit (or the named one)",
  "     --older-entry with an id: one made before the last install or update of Master Console",
  "models catalog add <provider> <model-id>   add a model to the catalog",
  "     fields: --display <name>  --api-id <id>  --context <tokens>  --max-output <tokens>",
  "             --input-price <usd/Mtok>  --output-price <usd/Mtok>  --effort <a,b,c>",
  "models catalog retire <provider> <model-id>   drop a model nothing names any more",
  "models catalog default <provider> <model-id>  move a lab's default to a catalog model",
  "models catalog names <provider>            take the display names the lab's tool serves now",
  "     catalog edits only show the plan; add --apply to write",
];

const CATALOG_USAGE =
  "usage: models catalog add|retire|default <provider> <model-id> [fields] [--apply]\n" +
  "       models catalog names <provider> [--apply]";
const CATALOG_FIELDS = {
  "--display": "display",
  "--api-id": "apiId",
  "--context": "context",
  "--max-output": "maxOutput",
  "--input-price": "inputPrice",
  "--output-price": "outputPrice",
  "--effort": "effort",
};

function parseCatalog(argv) {
  const pos = [];
  const fields = {};
  let apply = false;
  let dry = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") apply = true;
    else if (a === "--dry-run") dry = true;
    else if (Object.prototype.hasOwnProperty.call(CATALOG_FIELDS, a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) return { error: `missing value for ${a}` };
      fields[CATALOG_FIELDS[a]] = v;
    } else if (a.startsWith("--")) return { error: `unknown flag ${a}` };
    else pos.push(a);
  }
  const [action, provider, id] = pos;
  const wanted = action === "names" ? 2 : 3;
  if (pos.length !== wanted || !["add", "retire", "default", "names"].includes(action)) return { error: CATALOG_USAGE };
  if (apply && dry) return { error: "use --apply or --dry-run, not both" };
  if (action !== "add" && Object.keys(fields).length) return { error: `catalog ${action} takes no model fields` };
  return { action, provider, id, fields, apply };
}

const SWAP_FLAGS = new Set(["role", "dry-run", "no-ping", "no-regen"]);
const UNDO_FLAGS = new Set(["no-regen", "older-entry"]);

function parse(argv) {
  const o = { pos: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--role") o.flags.role = argv[++i];
    else if (a.startsWith("--")) o.flags[a.slice(2)] = true;
    else o.pos.push(a);
  }
  return o;
}

function main(argv, deps) {
  const d = deps || {};
  const out = d.out || ((s) => process.stdout.write(s + "\n"));
  const [verb, ...rest] = argv || [];
  if (!verb || verb === "help" || verb === "--help" || verb === "-h") {
    HELP.forEach((l) => out(l));
    return verb ? 0 : 2;
  }
  if (verb === "find") {
    let find;
    try {
      find = d.find || require("./find");
    } catch (_) {
      out("find is not installed");
      return 1;
    }
    return find.main(rest);
  }
  if (verb === "catalog") {
    const c = parseCatalog(rest);
    if (c.error) {
      out(c.error);
      if (c.error !== CATALOG_USAGE) out(CATALOG_USAGE);
      return 2;
    }
    const editLib = d.catalogLib || require("./catalog-edit");
    const r = editLib.catalogEdit({ ...(d.catalogOpts || {}), root: d.root, ...c });
    r.lines.forEach((l) => out(l));
    return r.ok ? 0 : 1;
  }
  const swapLib = d.swapLib || require("./swap");
  const p = parse(rest);
  if (verb === "swap" || verb === "undo") {
    const allowed = verb === "swap" ? SWAP_FLAGS : UNDO_FLAGS;
    const bad = Object.keys(p.flags).find((f) => !allowed.has(f));
    if (bad) {
      out(`unknown flag --${bad}; allowed: ${[...allowed].map((f) => "--" + f).join(" ")}`);
      return 2;
    }
  }
  if (verb === "swap") {
    if (p.pos.length !== 2 || p.flags.role === undefined && rest.includes("--role")) {
      out("usage: models swap <old> <new> [--role <r>] [--dry-run] [--no-ping] [--no-regen]");
      return 2;
    }
    const r = swapLib.swap({
      ...(d.swapOpts || {}),
      root: d.root,
      old: p.pos[0],
      new: p.pos[1],
      role: p.flags.role,
      dryRun: !!p.flags["dry-run"],
      noPing: !!p.flags["no-ping"],
      noRegen: !!p.flags["no-regen"],
    });
    r.lines.slice(0, 5).forEach((l) => out(l));
    return r.ok ? 0 : 1;
  }
  if (verb === "undo") {
    const r = swapLib.undo({ ...(d.swapOpts || {}), root: d.root, id: p.pos[0], noRegen: !!p.flags["no-regen"], olderEntry: !!p.flags["older-entry"], print: out });
    r.lines.slice(0, 5).forEach((l) => out(l));
    return r.ok ? 0 : 1;
  }
  out(`unknown command: ${verb}`);
  HELP.forEach((l) => out(l));
  return 2;
}

module.exports = { main };

if (require.main === module) {
  const code = main(process.argv.slice(2));
  Promise.resolve(code).then((c) => {
    process.exitCode = c;
  });
}
