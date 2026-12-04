#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const { refuseArg } = require("../hooks/lib/project-path");

const PROJECT = path.resolve(process.env.CLAUDE_PROJECT_DIR || ".");
const args = process.argv.slice(2);

function fail(text) {
  process.stderr.write(text + "\n");
  process.exit(2);
}
function flag(name) {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

const mode = args[0];
if (mode === "add") {
  const cat = args[1];
  if (!cat || cat.startsWith("--")) fail("usage: record.js add <category> (--json <data> | --file <path>)");
  const inline = flag("--json");
  const file = flag("--file");
  if ((inline === undefined) === (file === undefined)) fail("give exactly one of --json and --file");
  let text = inline;
  if (file !== undefined) {
    const refusal = refuseArg(file, { kind: "path", root: PROJECT, flag: "--file" });
    if (refusal) fail(refusal);
    try {
      text = fs.readFileSync(path.resolve(PROJECT, file), "utf8");
    } catch (e) {
      fail(`cannot read ${file}: ${e.code || e.message}`);
    }
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    fail(`not valid JSON: ${e.message}`);
  }
  const { log } = require("../hooks/lib/logger");
  const session = flag("--session");
  const opts = session === undefined ? undefined : { session };
  if (args.includes("--each")) {
    if (!Array.isArray(data)) fail("--each needs a list");
    data.forEach((item) => log(cat, item, opts));
  } else {
    log(cat, data, opts);
  }
  if (args.includes("--say-ok")) console.log("OK");
} else if (mode === "read") {
  const cat = flag("--cat");
  const hours = Number(flag("--since-hours"));
  if (!cat || !Number.isFinite(hours) || hours <= 0) fail("usage: record.js read --cat <category> --since-hours <n>");
  const { query } = require("../hooks/lib/logger");
  console.log(JSON.stringify(query({ cat, since: Date.now() - hours * 3600000 })));
} else {
  fail("usage: record.js add|read ...");
}
