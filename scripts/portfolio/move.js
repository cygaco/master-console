#!/usr/bin/env node
"use strict";
const path = require("path");
const { platformGate, fwd, MoveRefusal } = require("./move/paths");
const { isNetworkPath } = require("../hooks/lib/network-path");

const USAGE = [
  "Usage:",
  "  move.js <project> <new place>                         show the list (nothing is written)",
  "  move.js <project> <new place> --apply --plan <id>     do the move",
  "  move.js --undo <from> <to>                            put everything back",
  "Flags: --records <dir> --claude-dir <dir> --claude-json <file> --codex-config <file> --save-as-is --json",
];

function parseArgs(argv) {
  const a = { pos: [], flags: {}, apply: false, plan: null, undo: false, saveAsIs: false, json: false };
  const needs = { "--records": "records", "--claude-dir": "claudeDir", "--claude-json": "claudeJson", "--codex-config": "codexConfig", "--plan": "plan" };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (needs[t]) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) return { error: `${t} needs a value.` };
      if (t === "--plan") a.plan = v;
      else if (t === "--codex-config") (a.flags.codexConfig = a.flags.codexConfig || []).push(v);
      else a.flags[needs[t]] = v;
    } else if (t === "--apply") a.apply = true;
    else if (t === "--undo") a.undo = true;
    else if (t === "--save-as-is") a.saveAsIs = true;
    else if (t === "--json") a.json = true;
    else if (t.startsWith("--")) return { error: `Unknown flag ${t}.` };
    else a.pos.push(t);
  }
  return a;
}

function networkPlace(a) {
  for (let i = 0; i < a.pos.length; i++) if (isNetworkPath(a.pos[i])) return `argument ${i + 1}`;
  const names = { records: "--records", claudeDir: "--claude-dir", claudeJson: "--claude-json" };
  for (const k of Object.keys(names)) if (isNetworkPath(a.flags[k])) return `the ${names[k]} value`;
  for (const c of a.flags.codexConfig || []) if (isNetworkPath(c)) return "the --codex-config value";
  return null;
}

function placeFlags(a) {
  const out = [];
  const q = (v) => `"${fwd(v)}"`;
  if (a.flags.records) out.push(`--records ${q(a.flags.records)}`);
  if (a.flags.claudeDir) out.push(`--claude-dir ${q(a.flags.claudeDir)}`);
  if (a.flags.claudeJson) out.push(`--claude-json ${q(a.flags.claudeJson)}`);
  for (const c of a.flags.codexConfig || []) out.push(`--codex-config ${q(c)}`);
  return out;
}

function makeHost(from, ghRun, hostApi) {
  const hostMod = hostApi || require("./move/host");
  const push = require("./move/push");
  const opts = ghRun ? { run: ghRun } : {};
  return {
    visibility: (url) => {
      const t = push.backupTarget(from, { host: hostMod, run: ghRun });
      return t.ok && t.remote && t.remote.configured === url ? t.visibility : "unknown";
    },
    triggers: (url) => hostMod.triggers(url, from, opts),
  };
}

const PRINT_UNSAFE = /[$`"]/;
const UNSAFE_LINE = "A folder name with a dollar sign, a backtick or a double quote cannot be used here. Nothing was done.";

function run(argv, deps = {}) {
  const out = [];
  const say = deps.say || ((l) => out.push(l));
  const finish = (code) => ({ code, out });
  const platform = deps.platform || process.platform;

  const gate = platformGate(platform);
  if (gate) { say(gate); return finish(1); }

  const a = parseArgs(argv);
  if (a.error) { say(a.error); for (const l of USAGE) say(l); return finish(2); }
  const netPlace = networkPlace(a);
  if (netPlace) { say(`A network path is refused: ${netPlace}. Nothing was done.`); return finish(1); }
  if (a.undo ? a.pos.length !== 2 || a.apply || a.json : a.pos.length !== 2) { for (const l of USAGE) say(l); return finish(2); }
  if (a.pos.some((p) => PRINT_UNSAFE.test(p))) { say(UNSAFE_LINE); return finish(1); }
  if (!a.apply && a.plan) { say("--plan goes with --apply."); return finish(2); }
  if (a.apply && !a.plan) { say("--apply needs --plan <id>, the id printed with the list."); return finish(2); }
  if ((a.apply || a.json) && a.undo) return finish(2);
  if (a.json && a.apply) { say("--json is for the list only."); return finish(2); }

  try {
    const registry = require("./registry");
    const journalMod = require("./move/journal");
    const { resolvePlaces, resolveProject } = require("./move/places");
    const engine = require("./move/engine");
    const { inspect, planId } = require("./move/inspect");
    const { planText } = require("./move/plan-text");

    const places = resolvePlaces({ flags: a.flags, env: process.env });
    const ctx = {
      places, registry, say, platform,
      tool: path.resolve(__dirname, "move.js"),
      recordsFlag: a.flags.records ? path.resolve(a.flags.records) : null,
      processes: deps.processes || null, host: deps.host || null,
    };

    if (a.undo) {
      const r = engine.undo(ctx, { from: fwd(a.pos[0]), to: fwd(a.pos[1]) });
      return finish(r.code);
    }

    const project = resolveProject(a.pos[0], { registry });
    const to = fwd(path.resolve(a.pos[1]));
    if (PRINT_UNSAFE.test(project.from) || PRINT_UNSAFE.test(to)) { say(UNSAFE_LINE); return finish(1); }
    ctx.host = deps.host || makeHost(project.from, deps.ghRun, deps.hostApi);
    const plan =engine.prepare(inspect({ from: project.from, to, places, registry, journal: journalMod, host: ctx.host, platform, processes: ctx.processes }));
    const id = planId(plan);

    if (a.apply) {
      if (id !== a.plan) {
        say("The project or its surroundings changed since the list was shown (or the plan id is not the one printed). Nothing was changed. Run it again without --apply to see the new list.");
        return finish(1);
      }
      const r = engine.move(ctx, plan, { saveAsIs: a.saveAsIs });
      return finish(r.code);
    }

    if (a.json) { say(JSON.stringify(plan, null, 2)); return finish(plan.blockers.length ? 1 : 0); }
    for (const l of planText(plan)) say(l);
    if (plan.blockers.length) return finish(1);
    say(`Plan id: ${id}`);
    const offersSave = plan.offers.some((o) => o.code === "SAVE_AS_IS");
    const flags = [`--apply --plan ${id}`, ...(offersSave ? ["--save-as-is"] : []), ...placeFlags(a)];
    say("To do it, run:");
    say(`node "${fwd(ctx.tool)}" "${plan.from}" "${plan.to}" ${flags.join(" ")}`);
    if (plan.offers.some((o) => o.code === "BACKUP_PUSH")) {
      say("To see the backup first (it only shows what it would copy and pushes nothing), run:");
      say(`node "${fwd(path.resolve(__dirname, "move-backup.js"))}" "${plan.from}"`);
    }
    return finish(0);
  } catch (e) {
    if (e instanceof MoveRefusal) { say(e.message); return finish(e.code || 1); }
    throw e;
  }
}

module.exports = { run, parseArgs };

if (require.main === module) {
  const r = run(process.argv.slice(2), { say: (l) => process.stdout.write(l + "\n") });
  process.exit(r.code);
}
