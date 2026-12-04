#!/usr/bin/env node
"use strict";
const path = require("path");
const { writeYaml, nowIso } = require("./fs");
const { approvalId } = require("./ids");
const SPRINT = require("./paths");

const args = process.argv.slice(2);
const USAGE = "usage: request-approval.js --required-for <text> --linked-release <RL-id> [--sprint <id>]";
const flag = (n) => {
  const i = args.indexOf(n);
  if (i === -1) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) {
    process.stderr.write(`${n} needs a value. ${USAGE}\n`);
    process.exit(2);
  }
  return v;
};
const requiredFor = flag("--required-for");
const linked = flag("--linked-release");
if (!requiredFor || !linked) {
  process.stderr.write(USAGE + "\n");
  process.exit(2);
}
const id = approvalId(SPRINT.approvals);
const now = nowIso();
writeYaml(path.join(SPRINT.approvals, id + ".yaml"), {
  schema: "mc/sprint/approval/v1",
  id,
  sprint: flag("--sprint") || process.env.SPRINT_ID || "SP-...",
  level: "release_approval_required",
  required_for: requiredFor,
  linked_release: linked,
  state: "pending",
  requested_by: "alpha",
  decided_by: null,
  decided_at: null,
  reason: "",
  evidence: [],
  created_at: now,
  updated_at: now,
});
console.log("approval:", id);
