"use strict";
const mcEnv = require("../hooks/lib/mc-env");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, "..", "..");
const SECRET_FILE =
  mcEnv.readEnv("ATTEST_SECRET_FILE") || path.join(ROOT, ".claude", "runtime", ".attest-session-secret");

const SIGNED_FIELDS = Object.freeze([
  "role",
  "shape",
  "provider",
  "tool_id",
  "panel_run_id",
  "code_sha",
  "output_digest",
  "evidence_sha",
  "cmdline_checksum",
  "completed_at",
  "verdict",
  "ok",
  "fallback",
  "sprint_id",
  "started_at",
  "auth_fallback",
  "workorder_digest",
  "dispatch_id",
  "gauntlet_run_id",
  "packet_sha256",
  "panel_invocation_id",
  "panel_lanes",
  "panel_hunter_dispatch_ids",
  "panel_outcome_dispatch_id",
  "hunter_dispatch_id",
  "signin_snapshot",
  "panel_packets",
  "panel_change_sha256",
  "packet_hunter_dispatch_ids",
  "panel_packet",
  "requested_model",
  "served_model",
  "served_source",
]);

let _cachedSecret;
function sessionSecret() {
  if (_cachedSecret !== undefined) return _cachedSecret;
  try {
    if (fs.existsSync(SECRET_FILE)) {
      const hex = fs.readFileSync(SECRET_FILE, "utf8").trim();
      if (/^[0-9a-f]{64,}$/i.test(hex)) return (_cachedSecret = Buffer.from(hex, "hex"));
    }
    const secret = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
    fs.writeFileSync(SECRET_FILE, secret.toString("hex"), { mode: 0o600 });
    return (_cachedSecret = secret);
  } catch (e) {
    _cachedSecret = null;
    return _cachedSecret;
  }
}

function canonicalIdentityString(record, fields = SIGNED_FIELDS) {
  const segs = fields.map((f) => `${f}=${record && record[f] != null ? JSON.stringify(record[f]) : ""}`);
  let end = fields.length;
  while (end > 0 && !(record && record[fields[end - 1]] != null)) end--;
  return segs.slice(0, end).join("\x1f");
}

function signRecord(record, secret = sessionSecret()) {
  if (!secret) return null;
  return crypto.createHmac("sha256", secret).update(canonicalIdentityString(record)).digest("hex");
}

function verifyRecord(record, secret = sessionSecret()) {
  if (!secret || !record) return false;
  const sig = record.attest_sig;
  if (typeof sig !== "string" || !/^[0-9a-f]{64}$/i.test(sig)) return false;
  const expected = signRecord(record, secret);
  if (!expected) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"));
  } catch {
    return false;
  }
}

const GAUNTLET_RUN_ID_RE = /^g-[0-9a-f]{32}$/;
function isValidGauntletRunId(id) {
  return typeof id === "string" && GAUNTLET_RUN_ID_RE.test(id);
}

module.exports = { isValidGauntletRunId, sessionSecret, canonicalIdentityString, signRecord, verifyRecord, SIGNED_FIELDS, SECRET_FILE };
