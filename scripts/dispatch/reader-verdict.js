#!/usr/bin/env node
"use strict";

const fs = require("fs");
const crypto = require("crypto");

const NOT_NONCE_REASON = "the reply's final block does not carry this run's nonce";
const SECURITY_ROLE = "security-reviewer";
const HUNTER_ROLE = "security_claude_hunter";

const LIST_KEYS = /^(findings|issues|blocking_issues|blockers|warnings|concerns|problems|defects|violations|recommendations)$/i;
const ITEM_TEXT_KEYS = ["message", "description", "summary", "title", "issue", "detail", "details", "text", "finding", "reason"];
const ITEM_MAX = 300;

function topLevelKeyCount(body, key) {
  let depth = 0;
  let n = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"') {
      let j = i + 1;
      while (j < body.length && body[j] !== '"') j += body[j] === "\\" ? 2 : 1;
      if (depth === 1) {
        let k = j + 1;
        while (k < body.length && /\s/.test(body[k])) k++;
        if (body[k] === ":") {
          let name;
          try { name = JSON.parse(body.slice(i, j + 1)); } catch { name = null; }
          if (name === key) n++;
        }
      }
      i = j;
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
  }
  return n;
}

function plain(s) {
  return String(s).replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
}

function itemText(item) {
  if (typeof item === "string") return plain(item).slice(0, ITEM_MAX);
  if (item && typeof item === "object" && !Array.isArray(item)) {
    for (const k of ITEM_TEXT_KEYS) if (typeof item[k] === "string" && item[k].trim()) return plain(item[k]).slice(0, ITEM_MAX);
  }
  try { return plain(JSON.stringify(item)).slice(0, ITEM_MAX); } catch { return ""; }
}

function findingsOf(obj) {
  const items = [];
  for (const k of Object.keys(obj)) {
    if (!LIST_KEYS.test(k) || !Array.isArray(obj[k])) continue;
    for (const it of obj[k]) {
      const t = itemText(it);
      if (t) items.push(t);
    }
  }
  return items;
}

const CLOSING_FENCE = /^(`{3,}|~{3,})$/;
const OPENING_FENCE = /^(`{3,}|~{3,})(.*)$/;
const VERDICT_KEY = /["'\\]verdict["'\\]*\s*:/i;

function endingBlock(lines) {
  const end = lines.length - 1;
  const closing = CLOSING_FENCE.exec(lines[end].trim());
  if (!closing) return null;
  const mark = closing[1];
  for (let i = end - 1; i >= 0; i--) {
    const m = OPENING_FENCE.exec(lines[i].trim());
    if (m && m[1][0] === mark[0] && m[1].length >= mark.length) return { start: i, end };
  }
  return null;
}

function tryObject(body) {
  try {
    const o = JSON.parse(body);
    return o && typeof o === "object" && !Array.isArray(o) ? o : null;
  } catch {
    return null;
  }
}

const none = (reason) => ({ verdict: null, reason, findings: [] });

function parseReaderVerdict(bytes, opts = {}) {
  let text;
  try {
    text = (Buffer.isBuffer(bytes) ? bytes.toString("utf8") : String(bytes == null ? "" : bytes)).replace(/^﻿/, "").replace(/\r\n?/g, "\n").trim();
  } catch {
    return none("the reply could not be read");
  }
  if (!text) return none("the reply is empty");
  const lines = text.split("\n");
  let body;
  let outside;
  let obj = null;

  const block = endingBlock(lines);
  if (block) {
    body = lines.slice(block.start + 1, block.end).join("\n").trim();
    outside = [...lines.slice(0, block.start + 1), ...lines.slice(block.end)].join("\n");
  } else {
    const first = /^REVIEWED /.test(lines[0]) ? 1 : 0;
    const whole = lines.slice(first).join("\n").trim();
    if (!(whole.startsWith("{") && whole.endsWith("}") && tryObject(whole))) {
      const afterBlock = lines.slice(0, -1).some((l) => CLOSING_FENCE.test(l.trim()));
      return none(afterBlock ? "there is text after the final json block" : "the reply has no final json block");
    }
    body = whole;
    outside = lines.slice(0, first).join("\n");
  }
  if (VERDICT_KEY.test(outside)) return none("a verdict key appears outside the final block");

  obj = tryObject(body);
  if (!obj) return none("the final block is not valid json");
  const n = topLevelKeyCount(body, "verdict");
  if (n > 1) return none("the final block names its verdict more than once");
  if (n === 0 || obj.verdict === undefined) return none("the final block has no verdict");
  const v = obj.verdict;
  if (v === null) return none("the final block's verdict is empty");
  if (typeof v !== "string") return none("the final block's verdict is not a word");
  const word = v.trim().toLowerCase();
  if (!word) return none("the final block's verdict is empty");
  let verdict = null;
  if (word === "pass") verdict = "pass";
  else if (word === "warn" || word === "warning") verdict = "warn";
  else if (word === "fail") verdict = "fail";
  else if (word === "not_applicable") return none("the final block's verdict is not_applicable, which holds: whether a reader applies is not the reader's call");
  else return none(`the final block's verdict is ${JSON.stringify(plain(v).slice(0, 40))}, not pass, warn or fail`);

  if (typeof opts.expectedNonce === "string") {
    const got = typeof obj.nonce === "string" ? obj.nonce : "";
    const a = Buffer.from(got);
    const b = Buffer.from(opts.expectedNonce);
    if (!opts.expectedNonce || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return none(NOT_NONCE_REASON);
  }
  return { verdict, reason: null, findings: findingsOf(obj) };
}

function readerNonce(gauntletRunId, role) {
  if (typeof gauntletRunId !== "string" || !gauntletRunId || typeof role !== "string" || !role) return null;
  let secret;
  try { secret = require("./attest-signing").sessionSecret(); } catch { secret = null; }
  if (!secret) return null;
  return crypto.createHmac("sha256", secret).update(`reader-nonce\n${gauntletRunId}\n${role}`).digest("hex").slice(0, 24);
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, ""));
}

function readerRoles(seams = {}) {
  const skip = (r) => r === SECURITY_ROLE || r === HUNTER_ROLE;
  try {
    const p = seams.hookPointsFile || require("../hooks/lib/paths").PATHS.sprintHookPoints;
    const reg = readJson(p);
    const rows = Array.isArray(reg.rows) ? reg.rows : null;
    if (!rows) throw new Error("no rows");
    return new Set(rows.filter((r) => r && r.step === "gauntlet" && r.mode === "block" && typeof r.role === "string" && !skip(r.role)).map((r) => r.role));
  } catch {
    try {
      const roles = seams.roles || require("./registry-roles").loadRoles();
      return new Set(Object.keys(roles).filter((r) => !skip(r) && roles[r] && roles[r].kind === "reviewer" && roles[r].binding_verdict === true));
    } catch {
      return new Set(["frontend-reviewer", "backend-reviewer", "qa-reviewer", "visual-review", "design-quality"]);
    }
  }
}

const KNOWN_READERS = ["frontend-reviewer", "backend-reviewer", "qa-reviewer", "visual-review", "design-quality"];

function writerReaderRoles(seams = {}) {
  const set = new Set([...KNOWN_READERS, ...readerRoles(seams)]);
  try {
    const roles = seams.roles || (seams.loadRoles || require("./registry-roles").loadRoles)();
    for (const r of Object.keys(roles)) if (roles[r] && roles[r].binding_verdict === true) set.add(r);
  } catch {
  }
  set.delete(SECURITY_ROLE);
  set.delete(HUNTER_ROLE);
  return set;
}

function judgeReaderRecord(role, r) {
  if (!Object.prototype.hasOwnProperty.call(r, "verdict")) return { accept: false, reason: `${role}'s verdict was not recorded` };
  const v = r.verdict;
  if (v === "pass" || v === "warn") return { accept: true, reason: null };
  if (v === "fail") return { accept: false, reason: `${role} answered FAIL` };
  const why = typeof r.verdict_reason === "string" && r.verdict_reason ? r.verdict_reason.slice(0, 200) : "its reply had no verdict that could be read";
  return { accept: false, reason: `${role}'s verdict could not be read: ${why}` };
}


const saysFail = (r) => r.verdict === "fail";

function readerRecordHolds(role, r) {
  return r.ok === true ? judgeReaderRecord(role, r).accept !== true : saysFail(r);
}

function judgeReaderReply(bytes, { gauntletRunId, role } = {}) {
  if (bytes === undefined || bytes === null) return none("no reply was handed to the record writer");
  if (typeof gauntletRunId === "string" && gauntletRunId) {
    const nonce = readerNonce(gauntletRunId, role);
    if (!nonce) return none("no nonce could be made for this run, so the reply's verdict cannot be accepted");
    return parseReaderVerdict(bytes, { expectedNonce: nonce });
  }
  return parseReaderVerdict(bytes);
}

module.exports = { judgeReaderRecord, readerRecordHolds, saysFail, parseReaderVerdict, readerNonce, readerRoles, writerReaderRoles, judgeReaderReply, topLevelKeyCount, NOT_NONCE_REASON };
