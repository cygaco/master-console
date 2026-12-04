#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { verifyRecord, SECRET_FILE } = require("./attest-signing");
const { defaultCompletionsFile } = require("./gauntlet-verify");
const { isNetworkPath, REFUSAL_MESSAGE } = require("../hooks/lib/network-path");

const IMPORTED_BY = "import-forked-ledger";
const LEDGER_NAME = "dispatch-completions.jsonl";
const USAGE = "usage: import-forked-ledger.js --from <fork ledger> [--to <canonical ledger>] [--apply] [--json]";

class Refusal extends Error {}

function parseLines(text) {
  const out = [];
  for (const line of text.replace(/^﻿/, "").split("\n")) {
    const raw = line.trim();
    if (!raw) continue;
    let row = null;
    try {
      const v = JSON.parse(raw);
      if (v && typeof v === "object" && !Array.isArray(v)) row = v;
    } catch {
    }
    out.push({ raw, row });
  }
  return out;
}

function hasId(row) {
  return typeof row.dispatch_id === "string" && row.dispatch_id !== "";
}

function rowKey(row) {
  return JSON.stringify([row.dispatch_id, row.phase == null ? null : row.phase]);
}

function samePath(a, b) {
  const norm = (p) => {
    const real = fs.realpathSync.native(p);
    return process.platform === "win32" ? real.toLowerCase() : real;
  };
  if (norm(a) === norm(b)) return true;
  const x = fs.statSync(a, { bigint: true });
  const y = fs.statSync(b, { bigint: true });
  return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
}

function readSecrets(files) {
  const secrets = [];
  for (const file of new Set(files.map((f) => path.resolve(f)))) {
    let hex;
    try {
      hex = fs.readFileSync(file, "utf8").trim();
    } catch (e) {
      if (e.code === "ENOENT") continue;
      throw new Refusal(`cannot read the signing secret ${file} (${e.code})`);
    }
    if (!/^[0-9a-f]{64,}$/i.test(hex)) throw new Refusal(`the signing secret ${file} is malformed`);
    secrets.push(Buffer.from(hex, "hex"));
  }
  return secrets;
}

function ledgerRoot(file) {
  const runtime = path.dirname(file);
  const dotClaude = path.dirname(runtime);
  if (path.basename(runtime) !== "runtime" || path.basename(dotClaude) !== ".claude") return null;
  return path.dirname(dotClaude);
}

function worktreeInfo(forkFile) {
  const none = { branch: null, tip: null };
  const root = ledgerRoot(forkFile);
  if (!root || !fs.existsSync(path.join(root, ".git"))) return none;
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]) delete env[name];
  const git = (...args) => {
    try {
      return execFileSync("git", ["-C", root, "rev-parse", ...args], {
        env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30000,
      }).trim() || null;
    } catch {
      return null;
    }
  };
  return { branch: git("--abbrev-ref", "HEAD"), tip: git("HEAD") };
}

function recordedPath(given, forkFile, repoRoot) {
  const rel = path.relative(repoRoot, forkFile);
  const inside = rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
  return inside ? rel.split(path.sep).join("/") : given;
}

function importForkedLedger({ from, to, apply = false, now = () => new Date(), secretFiles } = {}) {
  if (!from) throw new Refusal("--from is required");
  for (const [flag, value] of [["--from", from], ["--to", to]]) {
    if (isNetworkPath(value)) throw new Refusal(REFUSAL_MESSAGE(`${flag} ${value}`));
  }
  const forkFile = path.resolve(from);
  const target = path.resolve(to || defaultCompletionsFile());

  let targetStat;
  try {
    targetStat = fs.lstatSync(target);
  } catch (e) {
    throw new Refusal(`the target ${target} cannot be read (${e.code}); it must be an existing regular file`);
  }
  if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
    throw new Refusal(`the target ${target} is a symlink or not a regular file`);
  }
  if (path.basename(target) !== LEDGER_NAME || ledgerRoot(target) === null) {
    throw new Refusal(`the target ${target} is not a project's dispatch-completions ledger (<root>/.claude/runtime/${LEDGER_NAME})`);
  }
  let forkStat;
  try {
    forkStat = fs.lstatSync(forkFile);
  } catch (e) {
    throw new Refusal(`the --from ledger ${forkFile} cannot be read (${e.code})`);
  }
  if (forkStat.isSymbolicLink()) throw new Refusal(`the --from ledger ${forkFile} is a symlink`);
  if (!forkStat.isFile()) throw new Refusal(`the --from ledger ${forkFile} is not a regular file`);
  if (samePath(forkFile, target)) throw new Refusal("--from and --to are the same file");

  const forkBytes = fs.readFileSync(forkFile);
  const forkLines = parseLines(forkBytes.toString("utf8"));
  const secrets = readSecrets(secretFiles || [path.join(path.dirname(target), ".attest-session-secret"), SECRET_FILE]);

  const verifiableIds = new Set();
  for (const { row } of forkLines) {
    if (row && hasId(row) && secrets.some((s) => verifyRecord(row, s))) verifiableIds.add(row.dispatch_id);
  }

  const targetText = fs.readFileSync(target, "utf8");
  const present = new Set();
  let targetParseErrors = 0;
  for (const { row } of parseLines(targetText)) {
    if (!row) targetParseErrors++;
    else if (hasId(row)) present.add(rowKey(row));
  }

  const counts = {
    fork_rows: forkLines.length,
    parse_errors: 0,
    no_dispatch_id: 0,
    already_marked_imported: 0,
    already_present: 0,
    repeated_in_fork: 0,
    held_verifiable: 0,
    to_import: 0,
    imported: 0,
    target_parse_errors: targetParseErrors,
  };
  const planned = new Set();
  const missing = [];
  for (const { raw, row } of forkLines) {
    if (!row) counts.parse_errors++;
    else if (!hasId(row)) counts.no_dispatch_id++;
    else if (Object.prototype.hasOwnProperty.call(row, "import_source")) counts.already_marked_imported++;
    else if (present.has(rowKey(row))) counts.already_present++;
    else if (verifiableIds.has(row.dispatch_id)) counts.held_verifiable++;
    else if (planned.has(rowKey(row))) counts.repeated_in_fork++;
    else {
      planned.add(rowKey(row));
      missing.push(raw);
    }
  }
  counts.to_import = missing.length;

  if (apply && missing.length) {
    const source = JSON.stringify({
      path: recordedPath(from, forkFile, ledgerRoot(target)),
      sha256: crypto.createHash("sha256").update(forkBytes).digest("hex"),
      ...worktreeInfo(forkFile),
      imported_ts: now().toISOString(),
      imported_by: IMPORTED_BY,
    });
    const block = missing.map((raw) => `${raw.slice(0, -1)},"import_source":${source}}\n`).join("");
    const lead = targetText === "" || targetText.endsWith("\n") ? "" : "\n";
    fs.appendFileSync(target, lead + block);
    counts.imported = missing.length;
  }

  return { from: forkFile, to: target, applied: apply, secrets_checked: secrets.length, ...counts };
}

function parseArgs(argv) {
  const opts = { apply: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") opts.apply = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--from" || a === "--to") {
      const key = a.slice(2);
      const value = argv[++i];
      if (!value || value.startsWith("--")) return { error: `${a} needs a path` };
      if (opts[key] !== undefined) return { error: `${a} was given twice` };
      opts[key] = value;
    } else return { error: `unknown argument ${a}` };
  }
  if (!opts.from) return { error: "--from is required" };
  return opts;
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.error) {
    process.stderr.write(`import-forked-ledger: ${opts.error}\n${USAGE}\n`);
    return 2;
  }
  let report;
  try {
    report = importForkedLedger(opts);
  } catch (e) {
    process.stderr.write(`import-forked-ledger: ${e instanceof Refusal ? "refused" : "failed"}: ${e.message}\n`);
    return 1;
  }
  if (opts.json) {
    process.stdout.write(JSON.stringify(report) + "\n");
  } else {
    const head = report.applied ? "APPLIED" : "DRY RUN (nothing written; pass --apply to append)";
    process.stdout.write(`${head}\n${Object.entries(report).map(([k, v]) => `  ${k}: ${v}`).join("\n")}\n`);
  }
  return 0;
}

module.exports = { importForkedLedger, parseArgs, main, Refusal, IMPORTED_BY };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
