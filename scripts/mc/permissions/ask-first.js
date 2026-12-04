#!/usr/bin/env node
"use strict";
const { appendChoice, readAdded } = require("./record.js");
const files = require("./settings-files.js");

function main(argv) {
  const flags = files.parseFlags(argv);
  const root = files.projectRoot(flags.root);
  files.assertInside(root);
  const local = files.localFile(root);
  const snapFile = files.snapshotFile(root);
  const snap = files.readSettings(snapFile);
  const doc = files.readSettings(local);
  const compiled = files.readSettings(files.settingsFile(root));
  const added = readAdded(root);
  const present = new Set([...doc.allow, ...compiled.allow, ...snap.allow]);
  const removed = added.filter((rule) => present.has(rule));

  const covering = [...present].filter((rule) => files.coversGrant(rule, root));
  const drop = [...added, ...covering];

  if (flags.dryRun) {
    for (const rule of covering) if (!removed.includes(rule)) console.log(`Would remove: ${rule}`);
    for (const rule of removed) console.log(`Would remove: ${rule}`);
    console.log("Dry run: nothing was changed.");
    return;
  }

  const entry = { choice: "ask-first", removed, at: new Date().toISOString() };
  if (drop.length === 0) {
    appendChoice(root, entry);
    for (const line of files.userWarnings(root)) console.log(line);
    const left = files.allowedBeyondBookkeeping(root);
    const said =
      left.length === 0
        ? "Nothing to remove: the agent already asks first before it edits files or runs commands."
        : `Nothing to remove. Still allowed by rules already in your settings (ones you wrote, or an older Master Console install wrote and you kept), left as they are: ${left.join(", ")}${files.stillWins(root)}.`;
    console.log(`${said} ${files.STILL_APPLY}`);
    return;
  }

  files.compileSettings(root, { dryRun: true, drop });
  console.log(`Saved a copy of your settings from before at ${files.keepCopy(root, [snapFile])}`);
  let lines;
  try {
    const taken = [...removed, ...covering];
    const takeOut = (file, from) => {
      if (from.allow.some((rule) => taken.includes(rule))) {
        files.writeAllow(file, from, from.allow.filter((rule) => !taken.includes(rule)));
      }
    };
    takeOut(local, doc);
    takeOut(files.settingsFile(root), compiled);
    lines = files.compileSettings(root, { drop });
    takeOut(snapFile, snap);
    appendChoice(root, covering.length > 0 ? { ...entry, removed_covering: covering } : entry);
  } catch (err) {
    files.restore(local, doc);
    files.restore(files.settingsFile(root), compiled);
    files.restore(snapFile, snap);
    throw err;
  }
  for (const rule of removed) console.log(`Removed: ${rule}`);
  for (const rule of covering) console.log(files.removedLine(rule));
  for (const line of lines) console.log(line);
  for (const line of files.userWarnings(root)) console.log(line);
  const left = files.allowedBeyondBookkeeping(root);
  const said =
    left.length === 0
      ? "The agent now asks first before it edits files or runs commands; its bookkeeping commands stay on."
      : `Still allowed by rules already in your settings (ones you wrote, or an older Master Console install wrote and you kept), left as they are: ${left.join(", ")}${files.stillWins(root)}.`;
  console.log(`${said} ${files.STILL_APPLY}`);
}

try {
  main(process.argv.slice(2));
} catch (err) {
  files.report(err);
}
