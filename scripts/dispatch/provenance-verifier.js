"use strict";
const servedModel = require("../hooks/lib/served-model");
const HUNTER_ROLE = "security_claude_hunter";
const IN_PROCESS_SHAPE = "in-process-agent";
const SUBPROCESS_CLAUDE_SHAPE = "subprocess-claude";
const CROSS_PROVIDER_SHAPE = "subprocess-cross-provider";
const PANEL_ROLE = "security-reviewer";

const RECOGNIZED_PROFILES = Object.freeze(["panel-3lab", "panel-2family"]);

function assertRecognizedProfile(profileName) {
  if (!RECOGNIZED_PROFILES.includes(profileName)) {
    throw new Error(
      `provenance-verifier: unrecognized panel profile ${JSON.stringify(profileName)} — recognized profiles are ` +
        `[${RECOGNIZED_PROFILES.join(", ")}]. A typo'd/unknown/absent profile FAILS CLOSED; it must ` +
        `never default to the floor contract.`,
    );
  }
}

function isHunterRecord(r) {
  return !!r && r.provider === "claude" && r.shape === IN_PROCESS_SHAPE && r.role === HUNTER_ROLE;
}

function isSanctionedHunterLane(laneId, lane) {
  return !!lane && laneId === "claude" && lane.provider === "claude" && lane.shape === IN_PROCESS_SHAPE;
}

function claudeLaneContract(profileName) {
  assertRecognizedProfile(profileName);
  return { shape: IN_PROCESS_SHAPE, role: HUNTER_ROLE, isHunter: true };
}

function hunterBindingDigest(packetSha, evidenceSha) {
  return require("crypto").createHash("sha256").update(`hunter-binding\n${String(packetSha)}\n${String(evidenceSha)}`).digest("hex");
}

function hunterPacketBound(r, expectedPacketSha) {
  if (!r || typeof expectedPacketSha !== "string" || !/^[0-9a-f]{64}$/.test(expectedPacketSha)) return false;
  if (r.packet_sha256 !== expectedPacketSha) return false;
  if (typeof r.evidence_sha !== "string" || !/^[0-9a-f]{64}$/.test(r.evidence_sha)) return false;
  return r.output_digest === hunterBindingDigest(r.packet_sha256, r.evidence_sha);
}

const HUNTER_WINDOW_MS = 60 * 60 * 1000;

function boundHunterRecordsFor(records, { panelRunId, sprintId = null, packetSha, verify } = {}) {
  if (!panelRunId || typeof verify !== "function") return [];
  return (records || []).filter(
    (r) =>
      verify(r) === true && isHunterRecord(r) && r.panel_run_id === panelRunId &&
      (sprintId == null || r.sprint_id === sprintId) && hunterPacketBound(r, packetSha),
  );
}

const hunterModelReason = (r) =>
  `${servedModel.servedProblem(r)}: no signed record of this run and packet shows a Claude model that may give this review; run the Claude review again in a fresh session`;

function hunterVerdictFor(records, { panelRunId, sprintId, packetSha, verify, sinceMs, untilMs, carrierIds } = {}) {
  const out = (verdict, record, reason) => ({ verdict, record, reason });
  const bound = boundHunterRecordsFor(records, { panelRunId, sprintId: null, packetSha, verify });
  const ofSprint = (r) => sprintId == null || r.sprint_id === sprintId;
  const isLive = (r) => r.ok === true && r.fallback === false;
  const isClean = (r) => r.verdict === "pass" || r.verdict === "warn";
  const inWindow = (r) => {
    if (sinceMs == null && untilMs == null) return true;
    const t = Date.parse(r.completed_at || "");
    return Number.isFinite(t) && (sinceMs == null || t >= sinceMs) && (untilMs == null || t <= untilMs);
  };
  const named = (r) =>
    carrierIds == null || (Array.isArray(carrierIds) && typeof r.dispatch_id === "string" && carrierIds.includes(r.dispatch_id));
  const eligible = bound.filter((r) => isLive(r) && isClean(r) && inWindow(r) && named(r) && ofSprint(r));
  const carrier = eligible.find(servedModel.servedVerified) || null;
  if (bound.some((r) => String(r.verdict).toLowerCase() === "fail")) {
    return out("fail", carrier, "a signed hunter record of this run and packet says fail");
  }
  if (bound.some((r) => !isLive(r) || !isClean(r))) {
    return out("error", carrier, "a signed hunter record of this run and packet is not a live pass or warn");
  }
  if (!carrier && eligible.length) return out("error", null, hunterModelReason(eligible[0]));
  if (!carrier) {
    return out("error", null, carrierIds == null
      ? "no live signed hunter pass or warn for this run and packet inside the time bounds"
      : "no live signed hunter pass or warn that the runner start names, for this run and packet inside the time bounds");
  }
  const verdict = bound.some((r) => r.verdict === "warn") ? "warn" : "pass";
  return out(verdict, carrier, "every signed hunter record of this run and packet is a live pass or warn");
}

function liveOtherLabRecordFor(records, { panelRunId, verify } = {}) {
  if (!panelRunId || typeof verify !== "function") return null;
  return (
    (records || []).find(
      (r) =>
        verify(r) === true && r.panel_run_id === panelRunId && typeof r.provider === "string" && r.provider !== "claude" &&
        r.ok === true,
    ) || null
  );
}

const PANEL_START_ROLE = "security-panel-start";
const PANEL_START_SHAPE = "panel-runner-start";
const PANEL_OUTCOME_ROLE = "security-panel-outcome";
const PANEL_OUTCOME_SHAPE = "panel-runner-outcome";
const PANEL_INVOCATION_ID_RE = /^pi-[0-9a-f]{32}$/;

function isPanelStartRecord(r) {
  return !!r && r.role === PANEL_START_ROLE && r.shape === PANEL_START_SHAPE;
}
function isPanelOutcomeRecord(r) {
  return !!r && r.role === PANEL_OUTCOME_ROLE && r.shape === PANEL_OUTCOME_SHAPE;
}

const NO_START_REASON =
  "this panel run has no start record from the runner (it ran before runs were recorded at start, or the record was lost); run the panel again";

function isFullIsoTime(s) {
  if (typeof s !== "string") return false;
  const t = Date.parse(s);
  return Number.isFinite(t) && new Date(t).toISOString() === s;
}
const isId = (v) => typeof v === "string" && v.trim() !== "" && v === v.trim();
const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const hasExactKeys = (o, keys) => JSON.stringify(Object.keys(o)) === JSON.stringify(keys);
const HEX64_RE = /^[0-9a-f]{64}$/;

const MAX_PANEL_PACKETS = 8;
const PACKET_ENTRY_KEYS = Object.freeze(["index", "packet_sha256", "lanes", "hunter_dispatch_ids"]);
const PACKET_LANE_KEYS = Object.freeze(["dispatch_id", "provider"]);

function panelStartProblem(start) {
  if (!start || typeof start !== "object") return "there is no runner start record";
  if (!isId(start.dispatch_id)) return "the runner start record has no dispatch id";
  if (typeof start.panel_invocation_id !== "string" || !PANEL_INVOCATION_ID_RE.test(start.panel_invocation_id)) {
    return "the runner start record has no well-formed invocation id";
  }
  if (!isFullIsoTime(start.started_at) || start.completed_at !== start.started_at) {
    return "the runner start record has no readable start time";
  }
  if (typeof start.packet_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(start.packet_sha256)) {
    return "the runner start record names no packet digest";
  }
  if (start.panel_packets != null || start.panel_change_sha256 != null) return multiPacketStartProblem(start);
  const lanes = start.panel_lanes;
  if (!Array.isArray(lanes)) return "the runner start record has no readable list of lab lanes";
  if (!lanes.every((l) => !!l && typeof l === "object" && !Array.isArray(l) && isId(l.dispatch_id) && isId(l.provider))) {
    return "the runner start record names a lab lane without a dispatch id and a provider";
  }
  const hunters = start.panel_hunter_dispatch_ids;
  if (!Array.isArray(hunters) || !hunters.every(isId)) return "the runner start record has no readable list of hunter records";
  if (!isId(start.panel_outcome_dispatch_id)) return "the runner start record names no outcome record id";
  const ids = [start.dispatch_id, ...lanes.map((l) => l.dispatch_id), ...hunters, start.panel_outcome_dispatch_id];
  if (new Set(ids).size !== ids.length) return "the runner start record names one dispatch id twice";
  return null;
}

function multiPacketStartProblem(start) {
  if (start.panel_lanes != null || start.panel_hunter_dispatch_ids != null) {
    return "the runner start record names lab lanes or hunter records both for the whole run and per packet";
  }
  if (typeof start.panel_change_sha256 !== "string" || !HEX64_RE.test(start.panel_change_sha256)) {
    return "the runner start record of several packets names no digest of the change";
  }
  const packets = start.panel_packets;
  if (!Array.isArray(packets)) return "the runner start record has no readable list of packets";
  if (packets.length < 2 || packets.length > MAX_PANEL_PACKETS) {
    return `the runner start record names ${packets.length} packet(s); a run of several packets names 2 to ${MAX_PANEL_PACKETS}`;
  }
  const providersOf = (lanes) => JSON.stringify(lanes.map((l) => l.provider).sort());
  for (const [i, p] of packets.entries()) {
    const which = `packet ${i + 1} of ${packets.length}`;
    if (!isPlainObject(p) || !hasExactKeys(p, PACKET_ENTRY_KEYS)) {
      return `the runner start record's ${which} is not exactly { index, packet_sha256, lanes, hunter_dispatch_ids }`;
    }
    if (p.index !== i + 1) return `the runner start record's ${which} says it is packet ${JSON.stringify(p.index)}`;
    if (typeof p.packet_sha256 !== "string" || !HEX64_RE.test(p.packet_sha256)) return `the runner start record's ${which} names no packet digest`;
    if (!Array.isArray(p.lanes) || !p.lanes.every((l) => isPlainObject(l) && hasExactKeys(l, PACKET_LANE_KEYS) && isId(l.dispatch_id) && isId(l.provider))) {
      return `the runner start record's ${which} names a lab lane that is not exactly a dispatch id and a provider`;
    }
    if (!Array.isArray(p.hunter_dispatch_ids) || !p.hunter_dispatch_ids.every(isId)) {
      return `the runner start record's ${which} has no readable list of hunter records`;
    }
    if (providersOf(p.lanes) !== providersOf(packets[0].lanes)) return `the runner start record's ${which} is not reviewed by the labs of packet 1`;
  }
  const digests = packets.map((p) => p.packet_sha256);
  if (new Set(digests).size !== digests.length) return "the runner start record names one packet digest for two packets";
  if (digests.includes(start.packet_sha256)) return "the runner start record names its list digest as one of its packets";
  if (start.packet_sha256 !== require("./review-packets").packetsDigest(digests)) {
    return "the runner start record's packet digest is not the digest of its list of packets";
  }
  if (!isId(start.panel_outcome_dispatch_id)) return "the runner start record names no outcome record id";
  const ids = [
    start.dispatch_id,
    ...packets.flatMap((p) => [...p.lanes.map((l) => l.dispatch_id), ...p.hunter_dispatch_ids]),
    start.panel_outcome_dispatch_id,
  ];
  if (new Set(ids).size !== ids.length) return "the runner start record names one dispatch id twice";
  return null;
}

function startPacketEntries(start) {
  if (Array.isArray(start.panel_packets)) {
    return start.panel_packets.map((p) => ({ index: p.index, packet_sha256: p.packet_sha256, lanes: p.lanes, hunterIds: p.hunter_dispatch_ids }));
  }
  return [{ index: 1, packet_sha256: start.packet_sha256, lanes: start.panel_lanes, hunterIds: start.panel_hunter_dispatch_ids }];
}

function labRecordProblem(r, lane, start, startMs, sprintId, packetSha, mark = null) {
  if (r.panel_run_id !== start.panel_run_id) return "the lab record is from another panel run";
  if (r.role !== PANEL_ROLE) return "the lab record is not a security review";
  if (r.provider !== lane.provider) return "the lab record ran on another provider than the runner start declares for this lane";
  if (r.shape !== CROSS_PROVIDER_SHAPE) return "the lab record is not a cross-provider subprocess record";
  if (typeof packetSha !== "string" || r.packet_sha256 !== packetSha) return "the lab record reviewed another packet than the runner start names";
  const markWhy = packetMarkProblem(r, mark);
  if (markWhy) return markWhy;
  if (!isFullIsoTime(r.started_at)) return "the lab record has no readable start time";
  const t = Date.parse(r.started_at);
  if (t < startMs) return "the lab record started before the runner start";
  if (sprintId != null && r.sprint_id !== sprintId) return "the lab record is from another sprint";
  return null;
}

function hasPacketMark(r) {
  return !!r && typeof r === "object" && r.panel_packet != null;
}

function packetMarkProblem(r, expected) {
  if (expected == null) {
    return hasPacketMark(r) ? "the lab record says it is one packet of a run of several, but the runner start names one packet" : null;
  }
  const m = r && r.panel_packet;
  if (!isPlainObject(m) || !hasExactKeys(m, ["index", "count"]) || m.index !== expected.index || m.count !== expected.count) {
    return `the lab record does not say it is packet ${expected.index} of ${expected.count}, as the runner start names it`;
  }
  return null;
}

function refusedSelection(reason, start = null) {
  return {
    ok: false, reason, start, invocationId: null,
    window: { sinceMs: Infinity, untilMs: -Infinity },
    lanes: [], labRecords: [], missingLaneIds: [], rejected: [],
    hunter: { verdict: "error", record: null, reason }, hunterRecord: null, outcomeRecord: null,
    packets: [], packet_count: 0,
  };
}

function summarizeSelection(sel) {
  const s = sel && typeof sel === "object" ? sel : refusedSelection("no selection");
  const ok = s.ok === true && !!s.start;
  const bound = (n) => (Number.isFinite(n) ? n : null);
  const ids = (records) => (Array.isArray(records) ? records : []).map((r) => (r && r.dispatch_id) || null);
  const packets = ok && Array.isArray(s.packets) ? s.packets : [];
  return {
    ok,
    reason: typeof s.reason === "string" ? s.reason : null,
    panel_invocation_id: ok ? s.invocationId || null : null,
    start_dispatch_id: ok ? s.start.dispatch_id || null : null,
    started_at: ok ? s.start.started_at || null : null,
    lab_dispatch_ids: ok ? ids(s.labRecords) : [],
    hunter_dispatch_id: ok && s.hunterRecord ? s.hunterRecord.dispatch_id || null : null,
    window: { sinceMs: ok ? bound(s.window && s.window.sinceMs) : null, untilMs: ok ? bound(s.window && s.window.untilMs) : null },
    packet_count: packets.length,
    packets: packets.map((p) => ({
      index: p.index,
      packet_sha256: p.packet_sha256,
      lab_dispatch_ids: ids(p.labRecords),
      hunter_dispatch_id: p.hunterRecord ? p.hunterRecord.dispatch_id || null : null,
    })),
  };
}

function allPacketsPass(selection, perPacket) {
  const sel = isPlainObject(selection) ? selection : null;
  const packets = sel && sel.ok === true && Array.isArray(sel.packets) ? sel.packets : [];
  if (packets.length < 1) {
    const why = sel && sel.ok !== true && typeof sel.reason === "string" && sel.reason ? `: ${sel.reason}` : "";
    return { ok: false, reason: `no packet of this run was selected${why}`, packet_count: 0, failing: [] };
  }
  const n = packets.length;
  const results = Array.isArray(perPacket) ? perPacket : [];
  const failing = [];
  let reason = null;
  for (let i = 0; i < n; i++) {
    const r = results[i];
    let why = null;
    if (!isPlainObject(r)) why = "it was not judged";
    else if (packets[i].index !== i + 1 || r.index !== packets[i].index) why = "its result is not in its place in the list";
    else if (r.ok !== true) why = typeof r.reason === "string" && r.reason ? r.reason : "it did not pass";
    if (why) {
      failing.push(i + 1);
      if (!reason) reason = `packet ${i + 1} of ${n}: ${why}`;
    }
  }
  if (!reason && results.length !== n) reason = `${results.length} results were given for a run of ${n} packets`;
  if (reason) return { ok: false, reason, packet_count: n, failing };
  return { ok: true, reason: `every one of the ${n} packet(s) passes`, packet_count: n, failing: [] };
}

function selectPanelInvocation(records, { panelRunId, verify, sprintId = null, invocationId = null, packetSha = null } = {}) {
  const refuse = refusedSelection;
  if (!isId(panelRunId)) return refuse("no panel run id to select");
  if (typeof verify !== "function") return refuse("no signature check to select with");
  const all = (Array.isArray(records) ? records : []).filter((r) => !!r && typeof r === "object");
  const starts = all.filter((r) => isPanelStartRecord(r) && r.panel_run_id === panelRunId);
  if (starts.length === 0) return refuse(NO_START_REASON);
  if (starts.length > 1) return refuse("more than one runner start names this panel run id");
  const start = starts[0];
  if (verify(start) !== true) return refuse("the runner start record is not signed by this checkout", start);
  const problem = panelStartProblem(start);
  if (problem) return refuse(problem, start);
  if (invocationId != null && start.panel_invocation_id !== invocationId) {
    return refuse("the runner start record of this panel run belongs to another runner invocation", start);
  }
  if (packetSha != null && start.packet_sha256 !== packetSha) {
    return refuse("the runner start record of this panel run names another packet", start);
  }
  const startMs = Date.parse(start.started_at);
  const window = { sinceMs: startMs - HUNTER_WINDOW_MS, untilMs: startMs };

  const signedById = new Map();
  for (const r of all) {
    if (typeof r.dispatch_id !== "string" || verify(r) !== true) continue;
    if (!signedById.has(r.dispatch_id)) signedById.set(r.dispatch_id, []);
    signedById.get(r.dispatch_id).push(r);
  }
  const carriersOf = (id) => signedById.get(id) || [];
  const entries = startPacketEntries(start);
  const named = [
    start.dispatch_id,
    ...entries.flatMap((e) => [...e.lanes.map((l) => l.dispatch_id), ...e.hunterIds]),
    start.panel_outcome_dispatch_id,
  ];
  if (named.some((id) => carriersOf(id).length > 1)) {
    return refuse("two signed records carry one dispatch id the runner start names", start);
  }

  const packets = entries.map((e) => {
    const lanes = [];
    const labRecords = [];
    const missingLaneIds = [];
    const rejected = [];
    for (const lane of e.lanes) {
      const [r] = carriersOf(lane.dispatch_id);
      const entry = { dispatch_id: lane.dispatch_id, provider: lane.provider, record: null };
      lanes.push(entry);
      if (!r) {
        missingLaneIds.push(lane.dispatch_id);
        continue;
      }
      const mark = entries.length >= 2 ? { index: e.index, count: entries.length } : null;
      const why = labRecordProblem(r, lane, start, startMs, sprintId, e.packet_sha256, mark);
      if (why) {
        rejected.push({ dispatch_id: lane.dispatch_id, reason: why });
        continue;
      }
      entry.record = r;
      labRecords.push(r);
    }
    const hunter = hunterVerdictFor(all, {
      panelRunId, sprintId, packetSha: e.packet_sha256, verify, ...window, carrierIds: e.hunterIds,
    });
    return { index: e.index, packet_sha256: e.packet_sha256, lanes, labRecords, missingLaneIds, rejected, hunter, hunterRecord: hunter.record };
  });
  const one = packets.length === 1 ? packets[0] : null;
  const severalReason = `a run of ${packets.length} packets is judged packet by packet`;
  const top = one || {
    lanes: [], labRecords: [], missingLaneIds: [], rejected: [],
    hunter: { verdict: "error", record: null, reason: severalReason }, hunterRecord: null,
  };

  const [o] = carriersOf(start.panel_outcome_dispatch_id);
  const oMs = o ? Date.parse(o.completed_at || "") : NaN;
  const outcomeRecord =
    o && isPanelOutcomeRecord(o) && o.panel_run_id === panelRunId && o.panel_invocation_id === start.panel_invocation_id &&
    Number.isFinite(oMs) && oMs >= startMs
      ? o
      : null;

  return {
    ok: true,
    reason: "one signed runner start names this panel run's records",
    start,
    invocationId: start.panel_invocation_id,
    window,
    lanes: top.lanes,
    labRecords: top.labRecords,
    missingLaneIds: top.missingLaneIds,
    rejected: top.rejected,
    hunter: top.hunter,
    hunterRecord: top.hunterRecord,
    outcomeRecord,
    packets,
    packet_count: packets.length,
  };
}

function laneContract(profileName, provider) {
  assertRecognizedProfile(profileName);
  if (provider === "claude") return claudeLaneContract(profileName);
  return { shape: CROSS_PROVIDER_SHAPE, role: PANEL_ROLE, isHunter: false };
}

function recordMatchesLane(r, contract, provider) {
  if (!r) return false;
  if (contract.isHunter) return isHunterRecord(r);
  return r.provider === provider && r.shape === contract.shape && r.role === contract.role;
}

function servedModelUnverifiableFromRecord(provider) {
  return provider === "antigravity";
}

const { readGitHead } = require("./git-head");

module.exports = {
  HUNTER_ROLE,
  HUNTER_WINDOW_MS,
  IN_PROCESS_SHAPE,
  SUBPROCESS_CLAUDE_SHAPE,
  CROSS_PROVIDER_SHAPE,
  PANEL_ROLE,
  RECOGNIZED_PROFILES,
  assertRecognizedProfile,
  isHunterRecord,
  isSanctionedHunterLane,
  claudeLaneContract,
  hunterBindingDigest,
  hunterPacketBound,
  boundHunterRecordsFor,
  hunterVerdictFor,
  liveOtherLabRecordFor,
  PANEL_START_ROLE,
  PANEL_START_SHAPE,
  PANEL_OUTCOME_ROLE,
  PANEL_OUTCOME_SHAPE,
  PANEL_INVOCATION_ID_RE,
  isPanelStartRecord,
  isPanelOutcomeRecord,
  panelStartProblem,
  MAX_PANEL_PACKETS,
  hasPacketMark,
  selectPanelInvocation,
  refusedSelection,
  summarizeSelection,
  allPacketsPass,
  laneContract,
  recordMatchesLane,
  servedModelUnverifiableFromRecord,
  readGitHead,
};
