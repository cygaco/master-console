#!/usr/bin/env node

"use strict";
const mcEnv = require("../hooks/lib/mc-env");

const fs = require("fs");
const path = require("path");
const { PATHS } = require("../hooks/lib/paths");
const { normalizeRole } = require("../hooks/lib/role-aliases");
const { verifyRecord, isValidGauntletRunId } = require("./attest-signing");
const { parseRequiredFlag } = require("../lib/strict-flag");
const securityChoice = require("./security-choice");
const pv = require("./provenance-verifier");
const readerVerdict = require("./reader-verdict");
const servedModel = require("../hooks/lib/served-model");
const servedReason = (r) => `${servedModel.servedProblem(r)}: run the Claude review again in a fresh session and record it with --agent-id`;
const isInProcessRecord = (r) => !!r && r.shape === pv.IN_PROCESS_SHAPE;
const modelShown = (r) =>
  isInProcessRecord(r) ? `${r.provider || "?"} (${servedModel.modelNote(r)})` : `${r.provider || "?"}/${r.model || "?"}`;
const CLAUDE_ONLY_ELIGIBLE = new Set(["failed", "no-record"]);
const FELL_BACK_REFUSED_REASON =
  "a Claude review of a security role counts only as the review runner's labelled Claude-only result, which needs this project's opt-in and both other labs signed out";

const NO_CLOSE_HEAD_REASON = "the close names no commit to bind a security review to, so no security review counts for it";
const FULL_COMMIT_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const sameHead = (r, head) => !!r && typeof r.code_sha === "string" && r.code_sha.toLowerCase() === head;

function closeBindingProblem(r, records, head, selectionOf) {
  if (!head) return NO_CLOSE_HEAD_REASON;
  if (!sameHead(r, head)) return "the security review ran on another commit than the head being closed";
  const runId = r.panel_run_id;
  if (typeof runId !== "string" || !runId) return "the security review names no panel run, so no runner start record vouches for it";
  const sel = selectionOf(runId);
  if (!sel || sel.ok !== true) return `its panel run cannot be selected: ${(sel && sel.reason) || "no selection"}`;
  const start = sel.start;
  const namedHunters = (i) =>
    Array.isArray(start.panel_packets)
      ? (start.panel_packets[i] && start.panel_packets[i].hunter_dispatch_ids) || []
      : start.panel_hunter_dispatch_ids || [];
  const per = sel.packets.map((p, i) => {
    const at = { index: p.index, ok: false };
    if (!p.lanes.length) return { ...at, reason: "the runner start names no lab lane for it" };
    if (p.missingLaneIds.length) return { ...at, reason: `no record of its lab lane ${p.missingLaneIds[0]}` };
    if (p.rejected.length) return { ...at, reason: p.rejected[0].reason };
    for (const x of p.labRecords) {
      const j = securityChoice.judgeClaudeOnlyOutcome(x, records, { verify: verifyRecord, selection: sel });
      if (j.accept !== true || j.kind !== "lab-pass") return { ...at, reason: `the ${x.provider} lab's review does not count: ${j.reason}` };
      if (!sameHead(x, head)) return { ...at, reason: `the ${x.provider} lab's review ran on another commit than the head being closed` };
    }
    const h = p.hunter || {};
    const fired = namedHunters(i).length > 0 || p.lanes.length >= 2 || !!p.hunterRecord || h.verdict === "fail";
    if (fired && h.verdict !== "pass" && h.verdict !== "warn") return { ...at, reason: h.reason || "the Claude hunter's review does not count" };
    return { index: p.index, ok: true, reason: null };
  });
  const all = pv.allPacketsPass(sel, per);
  if (!all.ok) return `its panel run does not pass: ${all.reason}`;
  const taken = sel.packets.some((p) => p.labRecords.some((x) => x === r || (x.dispatch_id === r.dispatch_id && x.attest_sig === r.attest_sig)));
  if (!taken) return "the runner start record of its panel run does not name it";
  return null;
}

function diversityFailClosedRoles(seam) {
  if (Array.isArray(seam)) return new Set(seam.map((r) => normalizeRole(String(r).trim())).filter(Boolean));
  const out = new Set([pv.PANEL_ROLE]);
  try {
    const roles = require("./registry-roles").loadRoles();
    for (const [name, row] of Object.entries(roles || {})) {
      if (row && typeof row === "object" && row.fails_closed_on_diversity_loss === true) out.add(normalizeRole(name));
    }
  } catch {
  }
  return out;
}

const FUTURE_SKEW_ALLOWANCE_MS = 24 * 60 * 60 * 1000;

function defaultCompletionsFile() {
  return (
    PATHS.dispatchCompletionsFile ||
    path.join(PATHS.runtime, "dispatch-completions.jsonl")
  );
}

function toMs(v) {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

function isProvidedBound(v) {
  if (v === undefined || v === null) return false;
  if (typeof v === "number") return true;
  return String(v).trim() !== "";
}

function recordCompletedMs(rec) {
  return toMs(rec.completed_at) ?? toMs(rec.started_at);
}

function isWellFormedOkRecord(rec) {
  if (!rec || typeof rec !== "object") return false;
  if (typeof rec.role !== "string" || !rec.role.trim()) return false;
  // liveness-verified: shape-only typed-success predicate; origin-proof SIGNATURE verification is applied in
  if (rec.ok !== true) return false;
  if (typeof rec.provider !== "string" || !rec.provider.trim()) return false;
  const t = toMs(rec.completed_at) ?? toMs(rec.started_at);
  if (t === null) return false;
  return true;
}

function readCompletions(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return { records: [], malformed: 0, malformedLineIndices: [], recordLineIndices: [], missing: true };
  }
  const records = [];
  const recordLineIndices = [];
  const malformedLineIndices = [];
  let malformed = 0;
  let lineIdx = 0;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) { lineIdx++; continue; }
    try {
      records.push(JSON.parse(trimmed));
      recordLineIndices.push(lineIdx);
    } catch {
      malformedLineIndices.push(lineIdx);
      malformed++;
    }
    lineIdx++;
  }
  return { records, malformed, malformedLineIndices, recordLineIndices, missing: false };
}

function verifyGauntlet(args = {}) {
  const runId = args.runId || "(unlabeled)";

  for (const [name, val] of [["since", args.since], ["until", args.until]]) {
    if (isProvidedBound(val) && toMs(val) === null) {
      throw new Error(
        `verifyGauntlet: unparseable window (${name}=${JSON.stringify(val)}) — refusing ` +
        "(whole-ledger scan is forbidden); pass valid ISO timestamps or epoch ms",
      );
    }
  }

  const sprintId = args.sprintId ? String(args.sprintId).trim() : null;
  const allowFailed = !!args.allowFailed;
  const strictFallback = !!args.strictFallback;
  const requireSignature = args.requireSignature === true;

  let gauntletRunId = null;
  if (args.gauntletRunId !== undefined && args.gauntletRunId !== null) {
    if (typeof args.gauntletRunId !== "string") {
      throw new Error(
        `verifyGauntlet: gauntletRunId was provided but is not a string (${typeof args.gauntletRunId}) — refusing (false/0/NaN/object would silently run an UNBOUND verify)`,
      );
    }
    const trimmed = args.gauntletRunId.trim();
    if (trimmed === "") {
      throw new Error(
        "verifyGauntlet: gauntletRunId was provided but is empty/whitespace — refusing (would silently run an UNBOUND verify)",
      );
    }
    if (!isValidGauntletRunId(trimmed)) {
      throw new Error(
        "verifyGauntlet: gauntletRunId is not a conforming run id (g-<32 lowercase hex>) — refusing (a guessable/settable label never binds)",
      );
    }
    if (!requireSignature) {
      throw new Error(
        "verifyGauntlet: gauntletRunId requires requireSignature === true (binding on an unsigned field is meaningless) — refusing",
      );
    }
    gauntletRunId = trimmed;
  }

  let requireMultiLab = new Set();
  if (args.requireMultiLabRoles !== undefined && args.requireMultiLabRoles !== null) {
    if (!Array.isArray(args.requireMultiLabRoles) || !args.requireMultiLabRoles.every((r) => typeof r === "string" && r.trim())) {
      throw new Error("verifyGauntlet: requireMultiLabRoles must be an array of role names — refusing (a malformed value would silently drop the multi-lab requirement)");
    }
    requireMultiLab = new Set(args.requireMultiLabRoles.map((r) => normalizeRole(r.trim())).filter(Boolean));
  }

  const bindSecurityHead = args.securityHead !== undefined;
  const securityHead =
    bindSecurityHead && typeof args.securityHead === "string" && FULL_COMMIT_RE.test(args.securityHead.trim().toLowerCase())
      ? args.securityHead.trim().toLowerCase()
      : null;

  const rolesIn = Array.isArray(args.roles) ? args.roles : [];
  const seen = new Set();
  const roles = [];
  for (const r of rolesIn) {
    const canon = normalizeRole(String(r).trim());
    if (!canon || seen.has(canon)) continue;
    seen.add(canon);
    roles.push(canon);
  }

  if (roles.length === 0) {
    const sinceMs0 = toMs(args.since);
    const untilMs0 = toMs(args.until);
    return {
      ok: false,
      runId,
      sprintId: sprintId || undefined,
      window: { sinceMs: sinceMs0, untilMs: untilMs0 },
      completionsFile: null,
      ledgerMissing: false,
      malformedLines: 0,
      malformedTainted: false,
      considered: 0,
      roles: [],
      missingRoles: [],
      labels: [],
      noRolesRequested: true,
    };
  }

  const sinceMs = toMs(args.since);
  const untilMs = toMs(args.until);
  const hasWindow = sinceMs !== null || untilMs !== null;

  let records;
  let malformed = 0;
  let malformedLineIndices = [];
  let recordLineIndices = [];
  let ledgerMissing = false;
  let completionsFile = null;
  if (Array.isArray(args.records)) {
    records = args.records;
  } else {
    completionsFile = args.completionsFile || defaultCompletionsFile();
    const read = readCompletions(completionsFile);
    records = read.records;
    malformed = read.malformed;
    malformedLineIndices = read.malformedLineIndices || [];
    recordLineIndices = read.recordLineIndices || [];
    ledgerMissing = read.missing;
  }

  const nowMs = Date.now();
  const effectiveUntilMs = untilMs ?? (hasWindow ? nowMs + FUTURE_SKEW_ALLOWANCE_MS : null);
  const hardCeilingMs = nowMs + FUTURE_SKEW_ALLOWANCE_MS;

  const inWindowBase = (rec) => {
    if (sprintId && rec.sprint_id !== undefined && rec.sprint_id !== sprintId) return false;
    if (sprintId && rec.sprint_id === undefined && sinceMs === null && untilMs === null) return false;
    const t = recordCompletedMs(rec);
    if (sinceMs === null && untilMs === null) return true;
    if (t === null) return false;
    if (sinceMs !== null && t < sinceMs) return false;
    if (effectiveUntilMs !== null && t > effectiveUntilMs) return false;
    if (t > hardCeilingMs) return false;
    return true;
  };
  const inWindow = (rec) => {
    const ok = inWindowBase(rec);
    if (ok && gauntletRunId && rec.gauntlet_run_id !== gauntletRunId) return false;
    return ok;
  };
  const considered = records.filter(inWindow);
  const foreignRunExcluded = gauntletRunId ? records.filter((r) => inWindowBase(r) && r.gauntlet_run_id !== gauntletRunId).length : 0;

  let filemalformedTainted = false;
  if (malformed > 0) {
    if (!hasWindow) {
      filemalformedTainted = true;
    } else {
      const inWindowLineIdxs = [];
      for (let i = 0; i < records.length; i++) {
        if (inWindowBase(records[i]) && i < recordLineIndices.length) {
          inWindowLineIdxs.push(recordLineIndices[i]);
        }
      }
      if (inWindowLineIdxs.length === 0) {
        filemalformedTainted = true;
      } else {
        const firstInWindowIdx = Math.min(...inWindowLineIdxs);
        const lastInWindowIdx  = Math.max(...inWindowLineIdxs);
        void lastInWindowIdx;
        filemalformedTainted = malformedLineIndices.some((idx) => idx >= firstInWindowIdx - 1);
      }
    }
  }

  const byRole = new Map();
  const runnerOutcomes = considered.filter((rec) => pv.isPanelOutcomeRecord(rec));
  const readerGatedRoles = readerVerdict.readerRoles(args.readerRoleSeams);
  const claudeOnlyOpts = { projectRoot: args.projectRoot, manifestPath: args.manifestPath, manifestSnapshot: args.manifestSnapshot };
  const labels = [];
  const failClosedRoles = diversityFailClosedRoles(args.diversityFailClosedRoles);
  const selections = new Map();
  const selectionOf = (runId) => {
    if (!selections.has(runId)) selections.set(runId, pv.selectPanelInvocation(records, { panelRunId: runId, verify: verifyRecord }));
    return selections.get(runId);
  };
  for (const rec of considered) {
    if (pv.isPanelStartRecord(rec) || pv.isPanelOutcomeRecord(rec)) continue;
    const canon = normalizeRole(rec.role);
    if (!canon) continue;
    if (!byRole.has(canon)) byRole.set(canon, []);
    byRole.get(canon).push(rec);
  }

  let illTypedTaint = false;

  const roleResults = roles.map((role) => {
    const recs = byRole.get(role) || [];
    let status;
    let record = null;
    let wellFormed = null;
    let diversity;
    let verdictReason;
    let uncountedLabs;
    let acceptedVerdict = null;

    if (recs.length === 0) {
      status = "no-record";
    } else {
      const sigOk = (r) => !requireSignature || verifyRecord(r);
      const validRecs = recs.filter((r) => r.ok === true && !r.fallback && isWellFormedOkRecord(r) && sigOk(r));
      const alone = new Map();
      const groupKey = (r) => {
        if (typeof r.panel_run_id === "string" && r.panel_run_id) return `panel ${r.panel_run_id}`;
        if (!alone.has(r)) alone.set(r, `alone ${alone.size}`);
        return alone.get(r);
      };
      const hasClaim = (r) => Object.prototype.hasOwnProperty.call(r, "diversity");
      const claimBad = (r) => {
        if (!hasClaim(r)) return false;
        const fromLedger = validRecs.filter((v) => groupKey(v) === groupKey(r)).map((v) => v.provider);
        if (!securityChoice.checkDiversityClaim(r.diversity, fromLedger).ok) return true;
        if (Array.isArray(r.lanes)) {
          // liveness-verified: these are the lane entries a record carries inside its own diversity claim, read only to
          const fromLanes = r.lanes.filter((l) => l && l.ok === true).map((l) => l.provider);
          if (!securityChoice.checkDiversityClaim(r.diversity, fromLanes).ok) return true;
        }
        return false;
      };
      const verdictGated = role === pv.PANEL_ROLE;
      const labJudgement = new Map();
      const judgeLab = (r) => {
        if (!labJudgement.has(r)) {
          let j = securityChoice.judgeClaudeOnlyOutcome(r, records, { verify: sigOk });
          if (j.accept === true && bindSecurityHead) {
            const why = closeBindingProblem(r, records, securityHead, selectionOf);
            if (why) j = { ...j, accept: false, kind: "not-passed", reason: why };
          }
          labJudgement.set(r, j);
        }
        return labJudgement.get(r);
      };
      const readerGated = readerGatedRoles.has(role);
      const readerJudgement = new Map();
      const judgeReader = (r) => {
        if (!readerJudgement.has(r)) readerJudgement.set(r, readerVerdict.judgeReaderRecord(role, r));
        return readerJudgement.get(r);
      };
      // liveness-verified: these two reads ARE ledger rows; each passes only through sigOk, defined above in this
      const okCandidates = recs.filter((r) => r.ok === true && !r.fallback && isWellFormedOkRecord(r) && sigOk(r) && !claimBad(r));
      const servedGated = role === pv.HUNTER_ROLE;
      const okRec = okCandidates.find((r) => (!verdictGated || judgeLab(r).accept === true) && (!servedGated || servedModel.servedVerified(r)));
      const unverifiedRec = servedGated && !okRec ? okCandidates[0] || null : null;
      const fbCandidates = recs.filter((r) => r.ok === true && r.fallback && isWellFormedOkRecord(r) && sigOk(r) && !claimBad(r));
      const fbRec = fbCandidates[0];
      const readerHeld = readerGated ? recs.filter((r) => sigOk(r) && readerVerdict.readerRecordHolds(role, r)) : [];
      const notPassedRec = verdictGated
        ? (!okRec && okCandidates.length ? okCandidates[0] : null)
        : readerHeld.find(readerVerdict.saysFail) || readerHeld[readerHeld.length - 1] || null;
      const forgedRec = recs.find((r) => r.ok === true && isWellFormedOkRecord(r) && sigOk(r) && claimBad(r));
      const illTypedRec = recs.find((r) => r.ok === true && !isWellFormedOkRecord(r));
      const unsignedRec = requireSignature
        ? recs.find((r) => r.ok === true && isWellFormedOkRecord(r) && !verifyRecord(r))
        : null;
      const failRec = recs.find((r) => r.ok !== true);

      if (okRec && !(readerGated && notPassedRec)) {
        status = "ran";
        record = okRec;
        wellFormed = true;
      } else if (notPassedRec) {
        status = "not-passed";
        record = notPassedRec;
        wellFormed = true;
        verdictReason = verdictGated ? judgeLab(notPassedRec).reason : judgeReader(notPassedRec).reason;
      } else if (unverifiedRec) {
        status = "not-passed";
        record = unverifiedRec;
        wellFormed = true;
        verdictReason = servedReason(unverifiedRec);
      } else if (fbRec) {
        status = "fell-back";
        record = fbRec;
        wellFormed = true;
      } else if (unsignedRec) {
        status = "unsigned";
        record = unsignedRec;
        wellFormed = false;
        illTypedTaint = true;
      } else if (forgedRec) {
        status = "forged-diversity";
        record = forgedRec;
        wellFormed = false;
        illTypedTaint = true;
      } else if (illTypedRec) {
        status = "ill-typed";
        record = illTypedRec;
        wellFormed = false;
        illTypedTaint = true;
      } else {
        status = "failed";
        record = failRec || recs[recs.length - 1];
        wellFormed = null;
      }

      if (readerGated && (status === "ran" || status === "fell-back")) {
        record = [...okCandidates, ...fbCandidates].reduce((a, b) => (recordCompletedMs(b) >= recordCompletedMs(a) ? b : a));
      }

      if (requireMultiLab.has(role) || recs.some(hasClaim)) {
        const countedRecs = verdictGated ? validRecs.filter((v) => judgeLab(v).accept === true) : validRecs;
        if (verdictGated) {
          if (countedRecs.length) acceptedVerdict = judgeLab(countedRecs[0]).verdict;
          const notCounted = validRecs.filter((v) => judgeLab(v).accept !== true);
          if (notCounted.length) {
            uncountedLabs = notCounted.map((v) => `the ${v.provider} lab's review does not count toward the labs that reviewed: ${judgeLab(v).reason}`).join("; ");
          }
        }
        const groups = new Map();
        for (const v of countedRecs) {
          const k = groupKey(v);
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k).push(v.provider);
        }
        const anyMulti = [...groups.values()].some((p) => securityChoice.deriveDiversity(p) === securityChoice.MULTI_LAB);
        const all = countedRecs.map((v) => v.provider);
        const flat = securityChoice.deriveDiversity(all);
        diversity = anyMulti
          ? securityChoice.MULTI_LAB
          : flat === securityChoice.MULTI_LAB
            ? securityChoice.SINGLE_LAB
            : flat;
      }
    }

    let satisfied;
    if (status === "ran") satisfied = true;
    else if (status === "fell-back") satisfied = !strictFallback;
    else if (status === "failed") satisfied = false;
    else satisfied = false;

    let multiLabReason;
    if (satisfied && requireMultiLab.has(role) && diversity !== securityChoice.MULTI_LAB) {
      satisfied = false;
      if (diversity === securityChoice.CLAUDE_ONLY || diversity === securityChoice.SINGLE_LAB) status = diversity;
      multiLabReason = uncountedLabs;
    }

    let label;
    if (status === securityChoice.CLAUDE_ONLY) {
      label = acceptedVerdict ? securityChoice.claudeOnlyLabel(acceptedVerdict) : securityChoice.CLAUDE_ONLY_LINE;
    }
    let reason = status === "not-passed" ? verdictReason : multiLabReason;
    const fellBackClosed = status === "fell-back" && failClosedRoles.has(role);
    const outcomes = role === pv.PANEL_ROLE && (CLAUDE_ONLY_ELIGIBLE.has(status) || fellBackClosed) ? runnerOutcomes : [];
    const candidates = [...(fellBackClosed ? [record] : []), ...outcomes];
    if (candidates.length) {
      const judged = candidates.map((o) => {
        let j = securityChoice.judgeClaudeOnlyOutcome(o, records, { verify: verifyRecord, ...claudeOnlyOpts });
        if (j.accept === true && bindSecurityHead && pv.isPanelOutcomeRecord(o)) {
          const why = !securityHead
            ? NO_CLOSE_HEAD_REASON
            : !sameHead(o, securityHead)
              ? "the review runner's Claude-only result is of another commit than the head being closed"
              : null;
          if (why) j = { ...j, accept: false, reason: why };
        }
        return { o, j };
      });
      const accepted = judged.find((x) => x.j.accept === true);
      const refusedOutcome = judged.find((x) => pv.isPanelOutcomeRecord(x.o));
      if (accepted) {
        status = "claude-only";
        record = accepted.o;
        wellFormed = true;
        diversity = securityChoice.CLAUDE_ONLY;
        label = accepted.j.label;
        satisfied = !requireMultiLab.has(role);
        labels.push({ role, text: label, counted: satisfied, dispatch_id: accepted.o.dispatch_id, hunter_dispatch_id: accepted.o.hunter_dispatch_id });
      } else if (refusedOutcome) {
        status = "claude-only-refused";
        record = refusedOutcome.o;
        satisfied = false;
        reason = refusedOutcome.j.reason;
      } else {
        status = "fell-back-refused";
        satisfied = false;
        reason = FELL_BACK_REFUSED_REASON;
      }
    }

    return {
      role, status, satisfied, record, count: recs.length, wellFormed,
      ...(isInProcessRecord(record) ? { model_note: servedModel.modelNote(record) } : {}),
      ...(diversity !== undefined ? { diversity } : {}),
      ...(label ? { label } : {}),
      ...(reason ? { reason } : {}),
    };
  });

  const missingRoles = roleResults
    .filter((r) => !r.satisfied)
    .map((r) => r.role);

  const malformedTainted = filemalformedTainted || illTypedTaint;

  return {
    ok: missingRoles.length === 0 && !malformedTainted,
    runId,
    ...(gauntletRunId ? { gauntletRunId, foreignRunExcluded } : {}),
    sprintId: sprintId || undefined,
    window: { sinceMs, untilMs },
    completionsFile,
    ledgerMissing,
    malformedLines: malformed,
    malformedTainted,
    considered: considered.length,
    roles: roleResults,
    missingRoles,
    labels,
  };
}

module.exports = {
  verifyGauntlet,
  readCompletions,
  defaultCompletionsFile,
  isWellFormedOkRecord,
};

if (require.main === module) {
  try {
    const argv = process.argv.slice(2);

    function getFlag(name) {
      const i = argv.indexOf(`--${name}`);
      if (i === -1) return undefined;
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) return true;
      return next;
    }

    if (argv.includes("--help") || argv.includes("-h")) {
      process.stdout.write(
        [
          "gauntlet-verify — verify each gauntlet role produced a well-formed completion record.",
          "",
          "typed-success enforcer: absence of an ok:true well-formed record for a required",
          "role IS the death signal. Malformed/ill-typed/no-record all fail-CLOSED.",
          "Never trust orchestrator narration; trust the ledger.",
          "",
          "Unbounded whole-ledger verification is REFUSED.",
          "Pass --sprint <id> or a time window (--since/--until) to correlate records to the",
          "current sprint/run. A historic ok:true must never green a never-ran lane.",
          "",
          "Usage:",
          "  node scripts/dispatch/gauntlet-verify.js --run <id> --roles a,b,c \\",
          "    [--sprint <sprint-id>] [--since <iso|ms>] [--until <iso|ms>] \\",
          "    [--completions <path>] [--allow-failed] [--strict-fallback] [--json]",
          "",
          "Exit: 0 = all roles have a well-formed record; 1 = no-record/ill-typed/malformed-tainted; 2 = usage/internal error.",
          "",
          "Flags:",
          "  --sprint <id>       Sprint correlation: records with a non-matching sprint_id are excluded.",
          "                      Records without sprint_id fall through to time-window correlation.",
          "                      Required when --since/--until are not provided.",
          "  --allow-failed      Accepted for backward compat; no longer greens a pure-failed role.",
          "                      A role whose only record is ok:false is never satisfied regardless of this flag.",
          "  --strict-fallback   Fail when any role only fell back to Claude (default: fell-back counts as ran, except for a role that fails closed on lab-diversity loss).",
          "  --multi-lab-roles a,b  Roles that must be reviewed by two or more labs (e.g. security-reviewer).",
          "                      Derived from the signed records' provider stamps, never from a label: a",
          "                      Claude-only (or one-lab) result is reported and does not satisfy the role; a",
          "                      record claiming a diversity its stamps do not back is refused.",
          "",
          "Security role, Claude-only result: when no lab review of security-reviewer counted, the review runner's",
          "signed outcome record of an accepted Claude-only fallback is judged by the one acceptance rule:",
          "  claude-only          counted (exit 0 if nothing else is missing) because this project switched on",
          "                       mc.securityClaudeOnlyFallback and every other lab was known to be signed out or not installed; always printed",
          "                       with its label \"<verdict> — reviewed by Claude only — no second lab\"; NOT a",
          "                       multi-lab review (unsatisfied when the role is in --multi-lab-roles).",
          "  claude-only-refused  the outcome record exists but does not count now; the row says why.",
          "  fell-back-refused    a fell-back record (for example a Claude review fallback) of a role that fails",
          "                       closed on lab-diversity loss never counts on its own; only the runner's labelled",
          "                       Claude-only result can (other roles: fell-back counts unless --strict-fallback).",
          "  --no-require-sig    Disable origin-proof signature verification. Default is ON — a",
          "                      forged UNSIGNED ok:true record is fail-closed as 'unsigned'. Escape for",
          "                      transition/debug only; also MC_GAUNTLET_REQUIRE_SIG=0.",
        ].join("\n") + "\n",
      );
      process.exit(0);
    }

    const runId = getFlag("run") || getFlag("run-id");
    const gauntletRunParsed = parseRequiredFlag(argv, "gauntlet-run");
    const sprintIdArg = getFlag("sprint");
    const rolesArg = getFlag("roles");
    const since = getFlag("since");
    const until = getFlag("until");
    const completionsFile = getFlag("completions");
    const jsonMode = argv.includes("--json");
    const allowFailed = argv.includes("--allow-failed");
    const strictFallback = argv.includes("--strict-fallback");
    const multiLabArg = getFlag("multi-lab-roles");
    if (argv.includes("--multi-lab-roles") && (multiLabArg === undefined || multiLabArg === true)) {
      process.stderr.write("Usage error: --multi-lab-roles needs a comma-separated role list. See --help.\n");
      process.exit(2);
    }
    const requireMultiLabRoles = multiLabArg
      ? String(multiLabArg).split(",").map((s) => s.trim()).filter(Boolean)
      : undefined;
    const requireSignature =
      !argv.includes("--no-require-sig") && mcEnv.readEnv("GAUNTLET_REQUIRE_SIG") !== "0";

    if (!rolesArg || rolesArg === true) {
      process.stderr.write(
        "Usage error: --roles <comma,separated,list> is required. See --help.\n",
      );
      process.exit(2);
    }
    const roles = String(rolesArg)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (roles.length === 0) {
      process.stderr.write("Usage error: --roles resolved to an empty list.\n");
      process.exit(2);
    }

    const hasSprintCorrelation = sprintIdArg && sprintIdArg !== true;
    const hasWindow = (since !== undefined && since !== true) || (until !== undefined && until !== true);
    if (!hasSprintCorrelation && !hasWindow) {
      process.stderr.write(
        "Usage error: gauntlet-verify requires --sprint <id> or a time window " +
        "(--since and/or --until) to prevent a historic ok:true record from satisfying " +
        "a never-ran lane. Unbounded whole-ledger verification is refused.\n",
      );
      process.exit(2);
    }
    for (const [flagName, flagVal] of [["--since", since], ["--until", until]]) {
      if (flagVal !== undefined && flagVal !== true && toMs(flagVal) === null) {
        process.stderr.write(
          `Usage error: ${flagName} value "${flagVal}" is not a parseable timestamp ` +
          "(ISO 8601 or epoch ms). Refusing — an unparseable window would silently widen " +
          "to an unbounded whole-ledger scan.\n",
        );
        process.exit(2);
      }
    }

    if (gauntletRunParsed.error) {
      process.stderr.write(
        `gauntlet-verify: ${gauntletRunParsed.error}. Refusing — a missing/ambiguous id would silently run an UNBOUND verify.
`,
      );
      process.exit(2);
    }

    const result = verifyGauntlet({
      runId: runId && runId !== true ? runId : undefined,
      sprintId: hasSprintCorrelation ? String(sprintIdArg) : undefined,
      roles,
      since: since === true ? undefined : since,
      until: until === true ? undefined : until,
      completionsFile:
        completionsFile && completionsFile !== true ? completionsFile : undefined,
      allowFailed,
      strictFallback,
      requireSignature,
      requireMultiLabRoles,
      gauntletRunId: gauntletRunParsed.present ? gauntletRunParsed.value : undefined,
    });

    if (jsonMode) {
      process.stdout.write(JSON.stringify(result) + "\n");
    } else {
      const SEP = "─".repeat(60);
      const lines = [];
      const counted = (result.labels || []).filter((l) => l && l.counted);
      const headerLabel = result.ok && counted.length ? ` (${counted.map((l) => `${l.role}: ${l.text}`).join("; ")})` : "";
      lines.push(
        `Gauntlet verification — run ${result.runId} — ${result.ok ? "PASS" : "FAIL"}${headerLabel}`,
      );
      lines.push(SEP);
      if (result.ledgerMissing) {
        lines.push(
          `  (!) completions ledger not found: ${result.completionsFile}`,
        );
        lines.push(
          "      No dispatch ever recorded — every role reads as no-record.",
        );
      }
      if (result.malformedTainted) {
        lines.push(
          `  (!) MALFORMED-TAINTED: ${result.malformedLines} unparseable ledger line(s) found; ` +
          `the ledger is not trustworthy (typed-success: fail-CLOSED).`,
        );
      } else if (result.malformedLines > 0) {
        lines.push(
          `  (i) skipped ${result.malformedLines} malformed ledger line(s) (no window active — lenient)`,
        );
      }
      for (const r of result.roles) {
        const icon =
          r.status === "ran"
            ? "ok"
            : r.status === "fell-back"
              ? "fb"
              : r.status === "failed" || r.status === "not-passed"
                ? "xx"
                : r.status === "ill-typed"
                  ? "~~"
                  : r.status === "unsigned"
                    ? "$$"
                    : r.status === "claude-only" && r.label
                      ? "co"
                      : "!!";
        const role = String(r.role).padEnd(12);
        const status = String(r.status).padEnd(10);
        let detail = "";
        if (r.status === "ill-typed" && r.record) {
          const provider = r.record.provider || "(missing)";
          const ts = r.record.completed_at || r.record.started_at || "(no timestamp)";
          detail = `ok:true but ILL-TYPED — provider=${provider}, ts=${ts} — NOT a valid success`;
        } else if (r.status === "unsigned" && r.record) {
          const provider = r.record.provider || "?";
          detail = `ok:true well-formed but UNSIGNED/forged — no valid origin-proof signature (provider=${provider}) — NOT trusted (fail-closed)`;
        } else if (r.status === "claude-only" && r.label) {
          detail = r.satisfied
            ? `${r.label}; counted because this project switched on the Claude-only fallback and every other lab was known to be signed out or not installed; NOT a multi-lab review`
            : `${r.label}; NOT a multi-lab review, so it does not satisfy a role that must be reviewed by two or more labs`;
        } else if (r.status === "not-passed" && r.record && r.role !== pv.PANEL_ROLE) {
          detail = `HELD — ${r.reason}${r.model_note ? ` [${r.model_note}]` : ""}`;
        } else if (r.status === "not-passed" && r.record) {
          detail = `${modelShown(r.record)} is not counted as a pass — ${r.reason}`;
        } else if (r.status === "claude-only-refused") {
          detail = `a review by Claude alone was recorded but does not count — ${r.reason || "refused"}`;
        } else if (r.status === "fell-back-refused" && r.record) {
          detail = `${modelShown(r.record)} fell back and does not count — ${r.reason}`;
        } else if (r.status === "forged-diversity" && r.record) {
          detail = `signed record claims diversity ${JSON.stringify(r.record.diversity)} but its provider stamps do not back it — claim REFUSED (fail-closed)`;
        } else if ((r.status === "claude-only" || r.status === "single-lab") && r.record) {
          detail = `reviewed by ${r.status === "claude-only" ? "Claude only" : "one lab"} — no second lab; NOT a multi-lab pass`;
        } else if (r.record) {
          detail = modelShown(r.record);
          if (r.count > 1) detail += ` (${r.count} records)`;
        } else {
          detail = "NO COMPLETION RECORD — silent death or never dispatched";
        }
        lines.push(`  ${icon}  ${role} ${status} ${detail}`.trimEnd());
      }
      lines.push(SEP);
      lines.push(`  considered ${result.considered} record(s) in window`);
      if (result.ok) {
        lines.push("  All required gauntlet roles produced a well-formed completion record.");
      } else {
        if (result.missingRoles.length > 0) {
          lines.push(
            `  MISSING/UNSATISFIED: ${result.missingRoles.join(", ")} — do NOT trust "all passed". Re-dispatch these roles.`,
          );
        }
        if (result.malformedTainted) {
          lines.push(
            "  LEDGER TAINTED by malformed/ill-typed records — re-inspect ledger before trusting any result.",
          );
        }
      }
      process.stdout.write(lines.join("\n") + "\n");
    }

    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    process.stderr.write(
      `[gauntlet-verify] internal error: ${err && err.message ? err.message : String(err)}\n`,
    );
    process.exit(2);
  }
}
