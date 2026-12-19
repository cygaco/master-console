#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const { readPriorRecord } = require("./lib/install-record");
const { assertInside } = require("../hooks/lib/plain/safefs");

function insideTarget(target, dest) {
  if (typeof dest !== "string" || path.isAbsolute(dest) || /^[A-Za-z]:/.test(dest) || dest.split(/[\\/]/).includes("..")) return null;
  try {
    return assertInside(target, dest);
  } catch {
    return null;
  }
}

function parseArgs(argv) {
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i === -1 ? null : argv[i + 1];
  };
  return {
    target: get("--target") || process.cwd(),
    dryRun: argv.includes("--dry-run"),
    filter: get("--filter"),
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const target = path.resolve(opts.target);
  const fi = path.join(target, ".claude", "framework-installed.json");
  if (!fs.existsSync(fi)) {
    console.error(`framework-installed.json missing at ${fi}`);
    process.exit(2);
  }
  const installed = readPriorRecord(target);
  if (!installed) {
    console.error(`framework-installed.json at ${fi} is a link, cannot be read, or was left unfinished; nothing was written`);
    process.exit(2);
  }
  const assets = installed.assets || [];

  const filter = opts.filter ? new RegExp(opts.filter) : null;
  const kept = [];
  const dropped = [];

  for (const a of assets) {
    const abs = insideTarget(target, a.dest);
    if (!abs) {
      console.error(`skipped ${JSON.stringify(a.dest)}: not a plain path inside the target; its entry is kept`);
      kept.push(a);
      continue;
    }
    if (fs.existsSync(abs)) {
      kept.push(a);
      continue;
    }
    if (filter && !filter.test(a.dest)) {
      kept.push(a);
      continue;
    }
    dropped.push(a.dest);
  }

  console.log(
    JSON.stringify(
      {
        target,
        dryRun: opts.dryRun,
        droppedCount: dropped.length,
        keptCount: kept.length,
        droppedSample: dropped.slice(0, 20),
      },
      null,
      2,
    ),
  );

  if (!opts.dryRun && dropped.length > 0) {
    installed.assets = kept;
    fs.writeFileSync(fi, JSON.stringify(installed, null, 2) + "\n");
    console.log(
      `wrote pruned framework-installed.json (${kept.length} assets remain)`,
    );
  }
}

main();
