#!/usr/bin/env node
"use strict";
const { DEFAULT_ROWS } = require("./sets.js");
const { appendChoice } = require("./record.js");
const files = require("./settings-files.js");

function readStdin(ms = 200) {
  if (process.stdin.isTTY) return Promise.resolve("");
  return new Promise((resolve) => {
    let text = "";
    const done = () => {
      clearTimeout(timer);
      process.stdin.destroy();
      resolve(text);
    };
    const timer = setTimeout(done, ms);
    process.stdin.on("data", (d) => {
      text += d;
    });
    process.stdin.on("end", done);
    process.stdin.on("error", done);
  });
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (command !== "default") {
    throw new files.Refusal("usage: grant.js default [--without R1,R3] [--dry-run] [--root <dir>]", 2);
  }
  const flags = files.parseFlags(rest, ["--without"]);
  const without = flags.without ? flags.without.split(",") : [];
  for (const id of without) {
    if (!DEFAULT_ROWS.some((r) => r.id === id)) throw new files.Refusal(`unknown permission row: ${id}`, 2);
  }
  if ((await readStdin()).includes("hook_event_name")) {
    throw new files.Refusal("this does not run from a hook; nothing was changed");
  }
  const root = files.projectRoot(flags.root);
  files.assertInside(root);
  files.assertIgnored(root);
  const local = files.localFile(root);
  const doc = files.readSettings(local);
  const compiled = files.readSettings(files.settingsFile(root));
  const rows = DEFAULT_ROWS.filter((r) => !without.includes(r.id));
  const added = rows.flatMap((r) => r.rules).filter(
    (rule) => !doc.allow.includes(rule) && !compiled.allow.includes(rule),
  );

  const covering = [...new Set([...doc.allow, ...compiled.allow])].filter((rule) => files.coversGrant(rule, root));
  const user = files.userCovering(root);
  if (user.rules.length > 0) {
    throw new files.Refusal(
      `Nothing was granted: your own setting in ${user.file} lets this command run without Claude Code asking you (${user.rules.join(", ")}), so this run is not your OK. Remove that rule, then run /mc:permissions again.`,
      2,
    );
  }
  const grantNow = covering.length === 0;

  if (flags.dryRun) {
    for (const rule of covering) console.log(`Would remove: ${rule}`);
    if (grantNow) for (const rule of added) console.log(`Would allow: ${rule}`);
    console.log("Dry run: nothing was changed.");
    return;
  }

  files.compileSettings(root, { dryRun: true, drop: covering });
  console.log(`Saved a copy of your settings from before at ${files.keepCopy(root)}`);
  let lines;
  try {
    files.writeAllow(local, doc, [...doc.allow.filter((rule) => !covering.includes(rule)), ...(grantNow ? added : [])]);
    lines = files.compileSettings(root, { drop: covering });
    if (grantNow) appendChoice(root, { choice: "default", without, added, at: new Date().toISOString() });
  } catch (err) {
    files.restore(local, doc);
    files.restore(files.settingsFile(root), compiled);
    throw err;
  }
  for (const rule of covering) console.log(files.removedLine(rule));
  for (const line of lines) console.log(line);
  if (!grantNow) {
    throw new files.Refusal(
      "Nothing was granted: a rule let this command run without Claude Code asking you, so this run is not your OK. That rule is now removed; run /mc:permissions again. Unless its auto mode or another rule of your own allows it, Claude Code will ask you.",
      2,
    );
  }
  for (const line of files.userWarnings(root)) console.log(line);

  const now = files.rowsAllowed(root, DEFAULT_ROWS);
  const inRows = new Set(now.flatMap((r) => r.rules));
  const others = files.allowedBeyondBookkeeping(root).filter((rule) => !inRows.has(rule));
  const words = [...now.map((r) => r.plain), "run Master Console's own bookkeeping commands"];
  if (others.length > 0) words.push(`and whatever these other allow rules cover: ${others.join(", ")}`);
  const kept = now.filter((r) => without.includes(r.id)).map((r) => r.id);
  const note = kept.length ? ` (${kept.join(", ")} was already allowed and is still allowed.)` : "";
  console.log(`Now allowed without asking: ${words.join("; ")}${files.stillWins(root)}.${note} ${files.STILL_APPLY}`);
}

main(process.argv.slice(2)).catch(files.report);
