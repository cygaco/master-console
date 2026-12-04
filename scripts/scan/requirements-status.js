#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const { refuseArg, refuseWrite } = require("../hooks/lib/project-path");

const PROJECT = path.resolve(process.cwd());
const [id, status] = process.argv.slice(2);
const noteAt = process.argv.indexOf("--note");
const note = noteAt === -1 ? undefined : process.argv[noteAt + 1];

function fail(text) {
  process.stderr.write(text + "\n");
  process.exit(2);
}
if (!id || !["approved", "rejected", "deferred"].includes(status)) {
  fail("usage: requirements-status.js <entry-id> <approved|rejected|deferred> [--note <text>]");
}
const refusal = refuseArg(id, { kind: "name", flag: "entry-id" });
if (refusal) fail(refusal);

const now = new Date().toISOString();
const entry = { id, ts: now, type: "status_update", status, reviewed_at: now, reviewed_by: "user" };
if (note !== undefined) entry.review_note = note;
const REL_FILE = path.join(".claude", "project", "events", "requirements-staged.jsonl");
const writeRefusal = refuseWrite(REL_FILE, PROJECT, "requirements-staged.jsonl");
if (writeRefusal) fail(writeRefusal);
const file = path.join(PROJECT, REL_FILE);
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.appendFileSync(file, JSON.stringify(entry) + "\n");
console.log(`recorded ${status} for ${id}`);
