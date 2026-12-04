#!/usr/bin/env node
"use strict";

const path = require("path");

const KNOWN_PROVIDERS = Object.freeze(["claude", "openai", "antigravity"]);
const PASS_KEYS = Object.freeze(["second_pass", "third_pass"]);
const OPT_IN_KEY = "securityClaudeOnlyFallback";
const CLAUDE_ONLY = "claude-only";
const MULTI_LAB = "multi-lab";
const SINGLE_LAB = "single-lab";
const CLAUDE_ONLY_LINE = "reviewed by Claude only — no second lab";
const OPT_IN_OFF_REASON =
  "this project has not switched on the Claude-only fallback (mc.securityClaudeOnlyFallback in .claude/manifest.json)";

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const BAD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function projectRoot(opts) {
  return path.resolve((opts && opts.projectRoot) || process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, "..", ".."));
}

function manifestPathOf(opts) {
  return (opts && opts.manifestPath) || path.join(projectRoot(opts), ".claude", "manifest.json");
}

function loadProjectLayer(opts) {
  const o = opts || {};
  if (o.manifestSnapshot) {
    const s = o.manifestSnapshot;
    return { data: s.data || null, error: s.error || null };
  }
  const ep = require("./effective-pin");
  const snap = ep.readManifestSnapshot({ manifestPath: manifestPathOf(o) });
  if (snap.error) return { data: null, error: snap.error };
  if (snap.data !== null && !isPlainObject(snap.data)) return { data: null, error: "the project manifest is not a JSON object" };
  return { data: snap.data, error: null };
}

function tupleProblem(t) {
  if (!isPlainObject(t)) return "it is not an object with a provider and a model";
  if (typeof t.provider !== "string" || !KNOWN_PROVIDERS.includes(t.provider)) {
    return `provider "${typeof t.provider === "string" ? t.provider : "?"}" is not one of ${KNOWN_PROVIDERS.join(", ")}`;
  }
  if (typeof t.model !== "string" || !t.model.trim()) return "it names no model";
  if (t.effort !== undefined && t.effort !== null && typeof t.effort !== "string") return "the effort is not text";
  let err;
  try {
    err = require("./catalog").validateTuple(t.provider, t.model, t.effort || undefined);
  } catch (e) {
    return `the model list could not be read (${(e && e.message) || "error"})`;
  }
  return err || null;
}

function blockAll(passes, reason) {
  for (const p of passes) {
    p.blocked = reason;
    p.warning = `${p.key} for the review is blocked — ${reason}`;
  }
}

function applyProjectChoices(role, base, opts) {
  const o = opts || {};
  const out = base.map((p) => ({ ...p }));
  if (!out.length || typeof role !== "string" || BAD_KEYS.has(role)) return out;
  const warn = (pass, text) => {
    pass.warning = `${pass.key} choice for ${role} ignored — ${text}; using the product default`;
  };

  const layer = loadProjectLayer(o);
  if (layer.error) {
    blockAll(out, `the project settings could not be read (${layer.error})`);
    return out;
  }
  const manifest = layer.data;
  if (!manifest) return out;

  let pin = null;
  try {
    const ep = require("./effective-pin");
    const p = ep.effectivePin(role, {
      manifestSnapshot: Object.freeze({ file: manifestPathOf(o), data: manifest, error: null }),
      manifestPath: manifestPathOf(o),
      registryPath: o.registryPath,
      projectRoot: projectRoot(o),
    });
    if (p && p.source === "project") pin = p;
  } catch (e) {
    warn(out[0], `the saved pin could not be read (${(e && e.message) || "error"})`);
  }
  if (pin) {
    const tuple = { provider: pin.provider, model: pin.model, effort: pin.effort };
    const why = tupleProblem(tuple);
    if (why) warn(out[0], why);
    else {
      out[0].provider = tuple.provider;
      out[0].model = tuple.model;
      out[0].effort = tuple.effort || null;
      out[0].source = "project";
    }
  }

  const rp = has(manifest, "reviewPasses") ? manifest.reviewPasses : undefined;
  if (rp !== undefined) {
    if (!isPlainObject(rp)) {
      for (const p of out.slice(1)) warn(p, "reviewPasses in the project settings is not an object");
    } else if (has(rp, role)) {
      const entry = rp[role];
      for (const pass of out.slice(1)) {
        if (!PASS_KEYS.includes(pass.key)) continue;
        if (!isPlainObject(entry)) {
          warn(pass, `reviewPasses.${role} is not an object`);
          continue;
        }
        if (!has(entry, pass.key)) continue;
        const choice = entry[pass.key];
        const why = tupleProblem(choice);
        if (why) {
          warn(pass, why);
          continue;
        }
        pass.provider = choice.provider;
        pass.model = choice.model;
        pass.effort = choice.effort || null;
        pass.source = "project";
        if (pass.route && choice.provider !== "claude") delete pass.route;
      }
    }
  }
  return out;
}

function deriveDiversity(stamps) {
  const fams = new Set((Array.isArray(stamps) ? stamps : []).filter((s) => typeof s === "string" && s.trim()));
  if (fams.size >= 2) return MULTI_LAB;
  if (fams.size === 1) return fams.has("claude") ? CLAUDE_ONLY : SINGLE_LAB;
  return "none";
}

function checkDiversityClaim(claim, stamps) {
  const derived = deriveDiversity(stamps);
  if (claim === undefined) return { ok: true, derived, claim: null, reason: null };
  if (claim === derived) return { ok: true, derived, claim, reason: null };
  return {
    ok: false,
    derived,
    claim,
    reason: `claims diversity ${JSON.stringify(claim)} but its provider stamps show "${derived}" — claim refused`,
  };
}

function claudeOnlyOptIn(opts) {
  try {
    const layer = loadProjectLayer(opts);
    const m = layer.data;
    if (!m || !isPlainObject(m.mc)) return false;
    return has(m.mc, OPT_IN_KEY) && m.mc[OPT_IN_KEY] === true;
  } catch (_) {
    return false;
  }
}

function nonClaudeProviders() {
  let ids = null;
  try {
    ids = require("./catalog").PROVIDER_LIST.map((p) => (p && p.id) || p).filter((s) => typeof s === "string");
  } catch (_) {
    ids = null;
  }
  const all = ids && ids.length ? [...new Set([...ids, ...KNOWN_PROVIDERS])] : KNOWN_PROVIDERS;
  return all.filter((p) => p !== "claude");
}

const NO_OTHER_LAB_REASON = "no other lab's review was started, so there is no other lab to be missing";
const hasOtherLabLane = (lanes) => lanes.some((l) => l && typeof l.provider === "string" && l.provider !== "claude");

function evaluateClaudeOnly(lanes, ctx) {
  const no = (reason) => ({ accept: false, reason, verdict: null });
  if (!ctx || ctx.optIn !== true) return no(OPT_IN_OFF_REASON);
  const fired = Array.isArray(lanes) ? lanes : [];
  if (!hasOtherLabLane(fired)) return no(NO_OTHER_LAB_REASON);
  for (const l of fired) {
    if (!l || typeof l.provider !== "string") return no("a lane names no provider — the review holds");
    if (l.ok === true) return no(`the ${l.provider} lane finished, so this is not a Claude-only review`);
    if (l.dispatch_id_mismatch === true) {
      return no(`the ${l.provider} lane's result names another dispatch than the one the runner gave it — the review holds`);
    }
    if (String(l.verdict || "").toLowerCase() === "fail") return no(`the ${l.provider} lane reported fail — the review holds`);
  }
  const signedIn = isPlainObject(ctx.signedIn) ? ctx.signedIn : {};
  for (const p of nonClaudeProviders()) {
    if (!has(signedIn, p) || signedIn[p] !== false) {
      return no(`${p} is not known to be signed out, so a review by Claude alone does not count`);
    }
  }
  const hunter = isPlainObject(ctx.hunter) ? ctx.hunter : {};
  if (hunter.otherLabReview) return no("another lab reviewed this run; a Claude-only result cannot replace it");
  if (hunter.verdict === "fail") return no("the Claude review failed");
  if ((hunter.verdict !== "pass" && hunter.verdict !== "warn") || !isPlainObject(hunter.record)) {
    return no("no verified Claude review of this packet exists");
  }
  return { accept: true, reason: null, verdict: hunter.verdict };
}

function claudeOnlyLabel(verdict) {
  return `${verdict} — ${CLAUDE_ONLY_LINE}`;
}

function judgeClaudeOnly(selection, opts = {}) {
  const no = (reason) => ({ accept: false, verdict: null, label: null, reason });
  const o = isPlainObject(opts) ? opts : {};
  if (o.optIn !== true) return no(OPT_IN_OFF_REASON);
  if (!isPlainObject(selection) || selection.ok !== true) {
    const why = isPlainObject(selection) && typeof selection.reason === "string" && selection.reason ? selection.reason : "no runner start record was selected";
    return no(`the review runner's records could not be selected: ${why}`);
  }
  const namedOf = (lanes) => (Array.isArray(lanes) ? lanes : []).map((e) => {
    const r = isPlainObject(e) && isPlainObject(e.record) ? e.record : null;
    return { provider: isPlainObject(e) ? e.provider : undefined, ok: !!r && r.ok === true, verdict: r ? r.verdict : null };
  });
  const fired = Array.isArray(o.firedLanes) ? o.firedLanes : [];
  const packets = Array.isArray(selection.packets) ? selection.packets : [];
  if (packets.length >= 2) {
    const pv = require("./provenance-verifier");
    if (fired.some((l) => !isPlainObject(l) || !packets.some((p) => p.index === l.packet))) {
      return no("a lane the runner fired names no packet of this run — the review holds");
    }
    const per = packets.map((p) => {
      const h = isPlainObject(p.hunter) ? p.hunter : {};
      const named = namedOf(p.lanes);
      const ev = !hasOtherLabLane(named)
        ? { accept: false, reason: NO_OTHER_LAB_REASON, verdict: null }
        : evaluateClaudeOnly([...named, ...fired.filter((l) => l.packet === p.index)], {
            optIn: true,
            signedIn: o.signedIn,
            hunter: { verdict: h.verdict, record: h.record, otherLabReview: o.otherLabReview || null },
          });
      return { index: p.index, ok: ev.accept === true, reason: ev.reason, verdict: ev.verdict };
    });
    const all = pv.allPacketsPass(selection, per.map(({ index, ok, reason }) => ({ index, ok, reason })));
    if (!all.ok) return no(all.reason);
    const verdict = per.some((x) => x.verdict === "warn") ? "warn" : "pass";
    return { accept: true, verdict, label: claudeOnlyLabel(verdict), reason: null };
  }
  const named = namedOf(selection.lanes);
  if (!hasOtherLabLane(named)) return no(NO_OTHER_LAB_REASON);
  const hunter = isPlainObject(selection.hunter) ? selection.hunter : {};
  const ev = evaluateClaudeOnly([...named, ...fired], {
    optIn: true,
    signedIn: o.signedIn,
    hunter: { verdict: hunter.verdict, record: hunter.record, otherLabReview: o.otherLabReview || null },
  });
  if (!ev.accept) return no(ev.reason);
  return { accept: true, verdict: ev.verdict, label: claudeOnlyLabel(ev.verdict), reason: null };
}

const SIGNIN_KEYS = KNOWN_PROVIDERS;
const isSigninValue = (v) => v === true || v === false || v === null;
const isFullIsoTime = (s) => typeof s === "string" && Number.isFinite(Date.parse(s)) && new Date(Date.parse(s)).toISOString() === s;

function outcomeShapeProblem(o) {
  for (const k of ["provider", "ok", "fallback", "diversity"]) {
    if (has(o, k)) return `the runner outcome record carries a ${k} field, which the runner never writes`;
  }
  if (typeof o.dispatch_id !== "string" || !o.dispatch_id) return "the runner outcome record has no dispatch id";
  if (typeof o.panel_run_id !== "string" || !o.panel_run_id) return "the runner outcome record names no panel run";
  if (typeof o.panel_invocation_id !== "string" || !/^pi-[0-9a-f]{32}$/.test(o.panel_invocation_id)) {
    return "the runner outcome record names no well-formed runner invocation";
  }
  if (typeof o.packet_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(o.packet_sha256)) return "the runner outcome record names no packet digest";
  if (!isFullIsoTime(o.started_at) || !isFullIsoTime(o.completed_at)) return "the runner outcome record has no readable times";
  if (o.verdict !== "pass" && o.verdict !== "warn") return "the runner outcome record's verdict is not pass or warn";
  if (has(o, "packet_hunter_dispatch_ids")) {
    if (has(o, "hunter_dispatch_id")) return "the runner outcome record names its Claude review records both for the whole run and per packet";
    const ids = o.packet_hunter_dispatch_ids;
    if (!Array.isArray(ids) || ids.length < 2 || !ids.every((id) => typeof id === "string" && id)) {
      return "the runner outcome record's per-packet Claude review records are not one id for each packet";
    }
  } else if (typeof o.hunter_dispatch_id !== "string" || !o.hunter_dispatch_id) return "the runner outcome record names no Claude review record";
  const s = o.signin_snapshot;
  if (!isPlainObject(s) || JSON.stringify(Object.keys(s)) !== JSON.stringify(SIGNIN_KEYS) || !SIGNIN_KEYS.every((k) => isSigninValue(s[k]))) {
    return "the runner outcome record's sign-in snapshot is not one true/false/unknown value per lab";
  }
  return null;
}

function labRecordAlone(r, verify) {
  const no = (kind, reason) => ({ kind, verdict: null, reason });
  if (verify(r) !== true) return no("unsigned", "the review's record is not signed by this checkout");
  if (r.ok !== true) return no("not-passed", "the review did not finish");
  if (r.fallback) return no("not-passed", "the review fell back, so it is not the review of the lab it was sent to");
  if (!has(r, "verdict")) return no("not-passed", "the review ran; its verdict was not recorded");
  const v = r.verdict;
  if (v === "pass" || v === "warn") return { kind: "lab-pass", verdict: v, reason: null };
  if (typeof v !== "string" || !v) return no("not-passed", "the review ran but gave no verdict that could be read");
  return no("not-passed", `the review ran and its verdict is ${JSON.stringify(v)}`);
}

function packetRunProblem(r, records, verify) {
  const pv = require("./provenance-verifier");
  const runId = r && r.panel_run_id;
  const marked = pv.hasPacketMark(r);
  if (typeof runId !== "string" || !runId) {
    return marked ? "it says it is one packet of a run of several but names no panel run, so it counts for nothing" : null;
  }
  const several = marked || records.some((x) => pv.isPanelStartRecord(x) && x.panel_run_id === runId && (x.panel_packets != null || x.panel_change_sha256 != null));
  if (!several) return null;
  const sel = pv.selectPanelInvocation(records, { panelRunId: runId, verify: require("./attest-signing").verifyRecord });
  if (!sel.ok) {
    return marked
      ? `it says it is one packet of a run of several, and that run's start record cannot be selected, so it counts for nothing: ${sel.reason}`
      : `its run of several packets cannot be selected, so it does not count alone: ${sel.reason}`;
  }
  if (sel.packet_count < 2) return "it says it is one packet of a run of several, but its run's start record names one packet, so it counts for nothing";
  const per = sel.packets.map((p) => {
    const at = { index: p.index, ok: false, reason: null };
    if (!p.lanes.length) return { ...at, reason: "the runner start names no lab lane for it" };
    if (p.missingLaneIds.length) return { ...at, reason: `no record of its lab lane ${p.missingLaneIds[0]}` };
    if (p.rejected.length) return { ...at, reason: p.rejected[0].reason };
    for (const x of p.labRecords) {
      const j = labRecordAlone(x, verify);
      if (j.kind !== "lab-pass") return { ...at, reason: `the ${x.provider} lab's review does not count: ${j.reason}` };
    }
    const h = p.hunter || {};
    if (h.verdict !== "pass" && h.verdict !== "warn") return { ...at, reason: h.reason || "no Claude review of it counts" };
    return { index: p.index, ok: true, reason: null };
  });
  const all = pv.allPacketsPass(sel, per);
  if (!all.ok) return `its run of ${sel.packet_count} packets does not pass, so it does not count alone: ${all.reason}`;
  const named = sel.packets.some((p) => p.labRecords.some((x) => x === r || (x.dispatch_id === r.dispatch_id && x.attest_sig === r.attest_sig)));
  if (!named) return "the runner start record of its run of several packets does not name it";
  return null;
}

function packetOfSelectionProblem(r, sel) {
  const pv = require("./provenance-verifier");
  const marked = pv.hasPacketMark(r);
  const several = isPlainObject(sel) && Array.isArray(sel.packets) && sel.packets.length >= 2;
  if (!marked && !several) return null;
  if (!isPlainObject(sel) || sel.ok !== true || !isPlainObject(sel.start)) {
    return "it belongs to a run of several packets whose start record was not selected, so it counts for nothing";
  }
  const st = sel.start;
  if (!pv.isPanelStartRecord(st) || st.panel_run_id !== r.panel_run_id || require("./attest-signing").verifyRecord(st) !== true) {
    return "the selection it was judged under is not a signed start of its own run, so it counts for nothing";
  }
  if (marked && !several) return "it says it is one packet of a run of several, but its run's start record names one packet, so it counts for nothing";
  const taken = sel.packets.some((p) => Array.isArray(p.labRecords) && p.labRecords.some((x) => x === r || (x.dispatch_id === r.dispatch_id && x.attest_sig === r.attest_sig)));
  if (!taken) return "the runner start record of its run of several packets does not name it";
  return null;
}

function judgeClaudeOnlyOutcome(outcome, records, opts = {}) {
  const o = isPlainObject(opts) ? opts : {};
  const out = (kind, reason, verdict = null) => ({
    accept: kind === "accepted" || kind === "lab-pass", kind, verdict, label: kind === "accepted" ? claudeOnlyLabel(verdict) : null, reason,
  });
  const pv = require("./provenance-verifier");
  const verify = typeof o.verify === "function" ? o.verify : require("./attest-signing").verifyRecord;
  let role = isPlainObject(outcome) && typeof outcome.role === "string" ? outcome.role : "";
  try {
    role = require("../hooks/lib/role-aliases").normalizeRole(role);
  } catch (_) {
  }
  if (role === pv.PANEL_ROLE && !pv.isPanelOutcomeRecord(outcome) && !pv.isPanelStartRecord(outcome)) {
    const alone = labRecordAlone(outcome, verify);
    if (alone.kind !== "lab-pass") return out(alone.kind, alone.reason);
    const why = has(o, "selection")
      ? packetOfSelectionProblem(outcome, o.selection)
      : packetRunProblem(outcome, Array.isArray(records) ? records : [], verify);
    if (why) return out("not-passed", why);
    return out("lab-pass", null, alone.verdict);
  }
  if (!pv.isPanelOutcomeRecord(outcome)) return out("refused", "it is not the review runner's outcome record");
  if (verify(outcome) !== true) return out("unsigned", "the review runner's outcome record is not signed by this checkout");
  const shape = outcomeShapeProblem(outcome);
  if (shape) return out("ill-typed", shape);
  const all = Array.isArray(records) ? records : [];
  const selection = pv.selectPanelInvocation(all, {
    panelRunId: outcome.panel_run_id,
    invocationId: outcome.panel_invocation_id,
    packetSha: outcome.packet_sha256,
    sprintId: typeof outcome.sprint_id === "string" && outcome.sprint_id ? outcome.sprint_id : null,
    verify,
  });
  if (!selection.ok) return out("refused", `its runner invocation cannot be selected: ${selection.reason}`);
  const named = selection.outcomeRecord;
  if (!named || named.dispatch_id !== outcome.dispatch_id || named.attest_sig !== outcome.attest_sig) {
    return out("refused", "the runner start record of its invocation does not name this outcome record");
  }
  if (outcome.started_at !== selection.start.started_at) return out("refused", "its start time is not the runner start record's");
  const optIn = claudeOnlyOptIn({ projectRoot: o.projectRoot, manifestPath: o.manifestPath, manifestSnapshot: o.manifestSnapshot });
  const decision = judgeClaudeOnly(selection, {
    optIn,
    signedIn: outcome.signin_snapshot,
    otherLabReview: pv.liveOtherLabRecordFor(all, { panelRunId: outcome.panel_run_id, verify }),
  });
  if (!decision.accept) return out("refused", decision.reason);
  const packets = Array.isArray(selection.packets) ? selection.packets : [];
  if (packets.length >= 2) {
    if (!has(outcome, "packet_hunter_dispatch_ids")) {
      return out("refused", "its runner invocation is a run of several packets, but it does not name the Claude review record of each packet");
    }
    const picked = packets.map((p) => (p.hunterRecord && p.hunterRecord.dispatch_id) || null);
    if (picked.some((id) => !id) || JSON.stringify(picked) !== JSON.stringify(outcome.packet_hunter_dispatch_ids)) {
      return out("refused", "it names other Claude review records than the ones the runner start record's hunter rule picks for each packet");
    }
  } else if (has(outcome, "packet_hunter_dispatch_ids")) {
    return out("refused", "it names Claude review records per packet, but its runner invocation is one packet");
  } else if (!selection.hunterRecord || selection.hunterRecord.dispatch_id !== outcome.hunter_dispatch_id) {
    return out("refused", "it names another Claude review record than the one the runner start record's hunter rule picks");
  }
  if (decision.verdict !== outcome.verdict) {
    return out("refused", `its signed verdict (${outcome.verdict}) is not the verdict the Claude review records give (${decision.verdict})`);
  }
  return out("accepted", null, outcome.verdict);
}

async function checkSignedIn(opts) {
  const unknown = { claude: null, openai: null, antigravity: null };
  try {
    const detect = opts && typeof opts.detect === "function" ? opts.detect : require("./signin").detect;
    const base = opts && opts.detectOpts ? opts.detectOpts : {};
    const resolve = typeof base.resolveTool === "function" ? base.resolveTool : (id) => require("./safe-spawn").resolveTool(id);
    const doubtful = new Set();
    const resolveTool = (id) => {
      let t;
      try {
        t = resolve(id);
      } catch (e) {
        doubtful.add(id);
        throw e;
      }
      if (!t || (t.ok !== true && !/^tool '[^']+' not found on PATH$/.test(String(t && t.reason)))) doubtful.add(id);
      return t;
    };
    const rec = await detect({ ...base, resolveTool });
    const p = rec && rec.providers;
    if (!isPlainObject(p)) return unknown;
    const out = {};
    for (const k of KNOWN_PROVIDERS) out[k] = isPlainObject(p[k]) && typeof p[k].signedIn === "boolean" ? p[k].signedIn : null;
    const TOOL_PROVIDER = { claude: "claude", codex: "openai", agy: "antigravity" };
    for (const id of doubtful) if (TOOL_PROVIDER[id]) out[TOOL_PROVIDER[id]] = null;
    return out;
  } catch (_) {
    return unknown;
  }
}

function labRefusalReasons(opts) {
  const out = {};
  const resolve = opts && typeof opts.resolveTool === "function" ? opts.resolveTool : (id) => require("./safe-spawn").resolveTool(id);
  for (const [id, provider] of [["codex", "openai"], ["agy", "antigravity"]]) {
    try {
      const t = resolve(id);
      if (t && t.ok !== true && t.reason && !require("./claude-only-text").isNotFoundOnPath(t.reason)) out[provider] = String(t.reason);
    } catch (e) {
      out[provider] = String((e && e.message) || e);
    }
  }
  return out;
}

module.exports = {
  labRefusalReasons,
  KNOWN_PROVIDERS,
  PASS_KEYS,
  OPT_IN_KEY,
  CLAUDE_ONLY,
  MULTI_LAB,
  SINGLE_LAB,
  CLAUDE_ONLY_LINE,
  OPT_IN_OFF_REASON,
  loadProjectLayer,
  tupleProblem,
  applyProjectChoices,
  deriveDiversity,
  checkDiversityClaim,
  claudeOnlyOptIn,
  evaluateClaudeOnly,
  claudeOnlyLabel,
  judgeClaudeOnly,
  judgeClaudeOnlyOutcome,
  checkSignedIn,
};
