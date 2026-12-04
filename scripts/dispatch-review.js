#!/usr/bin/env node
"use strict";
const mcEnv = require("./hooks/lib/mc-env");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const registryRoles = require("./dispatch/registry-roles");

const AGENT = path.join(__dirname, "dispatch-agent.js");
const CLAUDE = path.join(__dirname, "dispatch-claude.js");
const ROOT = process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, "..");

const LANE_ID = { claude: "claude", antigravity: "agy", openai: "gpt" };
const securityChoice = require("./dispatch/security-choice");
const claudeOnlyText = require("./dispatch/claude-only-text");
const CLAUDE_ONLY_LINE = securityChoice.CLAUDE_ONLY_LINE;

function parseFlag(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
}

function laneFileName(passKey) {
  return String(passKey || "pass").replace(/[^A-Za-z0-9._-]/g, "_") + ".txt";
}

function persistLane(laneOutDir, passKey, out, err) {
  if (!laneOutDir) return null;
  try {
    fs.mkdirSync(laneOutDir, { recursive: true });
    const laneOut = path.join(laneOutDir, laneFileName(passKey));
    fs.writeFileSync(laneOut, out == null ? "" : String(out));
    if (err) fs.writeFileSync(laneOut.replace(/\.txt$/, ".stderr.txt"), String(err));
    return laneOut;
  } catch {
    return null;
  }
}

function spawnPass(role, promptFile, pass, domain, laneOutDir, presetDispatchId = null, packetMark = null) {
  return new Promise((resolve) => {
    let args;
    const presetId = pass.provider !== "claude" && typeof presetDispatchId === "string" && presetDispatchId ? presetDispatchId : null;
    if (pass.provider === "claude") {
      args = [CLAUDE, role, promptFile];
      if (pass.model) args.push("--model", pass.model);
    } else {
      args = [AGENT, role, promptFile, "--provider", pass.provider];
      if (pass.model) args.push("--model", pass.model);
      if (domain) args.push("--domain", domain);
      if (presetId) args.push("--dispatch-id", presetId);
      if (presetId && packetMark) args.push("--panel-packet", `${packetMark.index}/${packetMark.count}`);
    }
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => resolve({ pass, result: null, spawnError: e.message, presetDispatchId: presetId }));
    child.on("close", () => {
      const laneOut = persistLane(laneOutDir, pass.key, out, err);
      let result = null;
      const last = out.trim().split("\n").filter(Boolean).pop();
      try {
        result = last ? JSON.parse(last) : null;
      } catch {
      }
      resolve({ pass, result, stderrBytes: Buffer.byteLength(err, "utf8"), laneOut, presetDispatchId: presetId });
    });
  });
}

const VALID_REVIEW_VERDICTS = new Set(["pass", "warn", "fail"]);
function normalizeVerdict(v) {
  const s = String(v || "").toLowerCase();
  return VALID_REVIEW_VERDICTS.has(s) ? s : "error";
}
function verdictOf(result, role) {
  if (!result) return "error";
  if (isSecurityPanelRole(role)) {
    return require("./dispatch-agent").reviewVerdictFromOutput(typeof result.output === "string" ? result.output : "") || "error";
  }
  if (result.parsed && typeof result.parsed.verdict === "string") return normalizeVerdict(result.parsed.verdict);
  const text = typeof result.output === "string" ? result.output : "";
  const m = /"verdict"\s*:\s*"(pass|warn|fail)"/i.exec(text);
  if (m) return m[1].toLowerCase();
  return "error";
}

function resolvePassesForDispatch(passes, mode) {
  if (String(mode || "").toLowerCase() !== "primary") return passes;
  const restricted = passes.filter((p) => p.key === "primary");
  return restricted.length ? restricted : passes;
}

function reviewTierOf(passes, mode) {
  const narrowed = Array.isArray(passes) && passes.length === 1 && !!passes[0] && passes[0].key === "primary";
  return String(mode || "").toLowerCase() === "primary" && narrowed ? "primary" : "full";
}

const HUNTER_LINE = "Claude hunter lane: not run by this script — the conductor summons it in-process";

function splitInProcess(passes) {
  const notRun = passes.filter((p) => p && p.route === "in-process" && p.provider === "claude");
  return { fire: passes.filter((p) => !notRun.includes(p)), notRun };
}

function laneFromSettled(s, role) {
  const r = s.result || {};
  const isClaude = s.pass.provider === "claude";
  const preset = typeof s.presetDispatchId === "string" && s.presetDispatchId ? s.presetDispatchId : null;
  const envelopeId = typeof r.dispatch_id === "string" && r.dispatch_id ? r.dispatch_id : null;
  const idMismatch = !!preset && envelopeId !== preset;
  return {
    pass: s.pass.key,
    provider: s.pass.provider,
    model: s.pass.model,
    ok: !s.spawnError && !!r.ok && !idMismatch,
    verdict: idMismatch ? "error" : verdictOf(s.result, role),
    laneId: LANE_ID[s.pass.provider] || s.pass.provider,
    observedProvider: isClaude ? "claude" : r.provider || null,
    fallback: isClaude ? false : !!(r.fallback || r.quotaFallbackFrom),
    hasEvidence: !idMismatch && !s.spawnError && !!s.result,
    lane_out: s.laneOut ? path.relative(ROOT, s.laneOut) : null,
    dispatch_id: idMismatch ? null : preset || envelopeId,
    ...(idMismatch && envelopeId ? { dispatch_id_mismatch: true } : {}),
  };
}

function notRunGateLane(p) {
  return {
    pass: p.key, provider: p.provider, model: p.model, ok: false, verdict: "error",
    laneId: LANE_ID[p.provider] || p.provider, observedProvider: p.provider, fallback: false, hasEvidence: false, lane_out: null,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const role = argv[0];
  const packetsMode = argv[1] === "--packets";
  const packetsFile = packetsMode ? argv[2] || null : null;
  const originalPromptFile = packetsMode ? null : argv[1];
  const domain = parseFlag(argv, "--domain");
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const laneOutDir = parseFlag(argv, "--lane-out") || path.join(ROOT, "runtime", "reviews", `${role}-${ts}`);
  if (!role || (!originalPromptFile && !packetsFile) || (!packetsMode && argv.includes("--packets"))) {
    console.error(
      JSON.stringify({ ok: false, error: "Usage: node scripts/dispatch-review.js <role> <prompt-file> [--domain <d>]  |  <role> --packets <packets.json> [--domain <d>]" }),
    );
    process.exit(2);
  }
  if (packetsMode && !isSecurityPanelRole(role)) {
    console.error(JSON.stringify({ ok: false, role, error: "packets_not_for_this_role", detail: "a review of several packets is only run for the security review" }));
    process.exit(2);
  }
  let passes;
  try {
    passes = registryRoles.passesOf(role);
  } catch (e) {
    console.error(JSON.stringify({ ok: false, error: `cannot resolve passes for ${role}: ${e.message}` }));
    process.exit(2);
  }
  if (!passes.length) {
    console.error(JSON.stringify({ ok: false, role, error: `unknown role (no passes in registry)` }));
    process.exit(2);
  }
  const blocked = passes.find((p) => p.blocked);
  if (blocked) {
    console.error(JSON.stringify({ ok: false, role, error: "project_settings_unreadable", detail: blocked.blocked }));
    process.exit(1);
  }
  const declaredPasses = passes.length;
  const tierMode = mcEnv.readEnv("REVIEW_PASSES");
  passes = resolvePassesForDispatch(passes, tierMode);
  const tier = isSecurityPanelRole(role) ? reviewTierOf(passes, tierMode) : "full";
  const choiceWarnings = passes.filter((p) => p.warning).map((p) => p.warning);
  for (const w of choiceWarnings) console.error(`warning: ${w}`);

  const panelRunId = mcEnv.readEnv("PANEL_RUN_ID") || `panel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  mcEnv.setEnv("PANEL_RUN_ID", panelRunId);
  const { fire, notRun } = splitInProcess(passes);
  if (!fire.length) {
    console.error(JSON.stringify({ ok: false, role, error: "no_runnable_pass", detail: "every declared pass is summoned in-process by the conductor; this script has nothing to fire" }));
    process.exit(2);
  }
  for (const p of notRun) console.error(HUNTER_LINE);
  if (packetsMode) {
    await runPacketSet({ role, packetsFile, fire, notRun, declaredPasses, tier, panelRunId, laneOutDir, domain, choiceWarnings, passes });
    return;
  }
  let snapshot;
  try {
    snapshot = snapshotPacket(originalPromptFile, laneOutDir);
  } catch (e) {
    console.error(JSON.stringify({ ok: false, role, error: "packet_snapshot_failed", detail: e.message }));
    process.exit(2);
  }
  const promptFile = snapshot.file;
  const presetIds = new Map();
  let panelInvocationId = null;
  let panelStart = null;
  const labsToFire = fire.filter((p) => p.provider !== "claude");
  if (isSecurityPanelRole(role)) {
    const agent = require("./dispatch-agent");
    panelInvocationId = "pi-" + require("crypto").randomBytes(16).toString("hex");
    for (const p of labsToFire) presetIds.set(p, agent.makeDispatchId());
    const started = recordPanelStart({
      panelRunId,
      packetSha: snapshot.sha,
      invocationId: panelInvocationId,
      lanes: labsToFire.map((p) => ({ dispatch_id: presetIds.get(p), provider: p.provider })),
      outcomeDispatchId: agent.makeDispatchId(),
    });
    if (!started.ok) {
      console.error(JSON.stringify({ ok: false, role, error: started.error, detail: started.detail, panel_run_id: panelRunId }));
      process.exit(1);
    }
    panelStart = started.start;
  }
  const settled = await Promise.all(fire.map((p) => spawnPass(role, promptFile, p, domain, laneOutDir, presetIds.get(p) || null)));
  const lanes = settled.map((s) => laneFromSettled(s, role));
  let panelLanes = null;
  try {
    panelLanes = require("./dispatch/panel-lanes");
  } catch (e) {
    if (panelLoaderFailClosed(role, e)) {
      console.error(JSON.stringify({ ok: false, role, error: "panel_loader_error", detail: e.message || String(e) }));
      process.exit(1);
    }
    panelLanes = null;
  }
  if (panelLanes) {
    try {
      const observed = lanes.map((l) => ({
        laneId: l.laneId,
        provider: l.provider,
        shape: l.provider === "claude" ? "subprocess-claude" : "subprocess-cross-provider",
      }));
      const tooth = panelLanes.assertCliOnlyPanel(observed);
      if (!tooth.ok) {
        console.error(JSON.stringify({ ok: false, role, error: "panel_cli_only_violation", violations: tooth.violations }));
        process.exit(1);
      }
    } catch (e) {
      console.error(JSON.stringify({ ok: false, role, error: "panel_tooth_error", detail: e.message }));
      process.exit(1);
    }
  }

  let merged = mergeLanes(role, lanes, { declaredPasses, tier });
  merged = await applyClaudeOnlyFallback(role, lanes, merged, {
    sprintId: mcEnv.readEnv("SPRINT_ID") || null,
    panelRunId,
    invocationId: panelInvocationId,
    packetSha: snapshot.sha,
    declaredPasses,
  });
  if (notRun.length) {
    merged.not_run_lanes = notRun.map((p) => ({ pass: p.key, provider: p.provider, model: p.model, route: p.route, run_by_this_script: false, note: HUNTER_LINE }));
    merged.hunter_note = HUNTER_LINE;
  }
  if (choiceWarnings.length) merged.choice_warnings = choiceWarnings;
  merged.lane_out_dir = path.relative(ROOT, laneOutDir);
  merged.panel_run_id = panelRunId;
  if (panelInvocationId) merged.panel_invocation_id = panelInvocationId;

  if (panelLanes && isSecurityPanelRole(role) && merged.diversity === securityChoice.CLAUDE_ONLY) {
    let valid = null;
    try {
      valid = panelLanes.validatePanelManifest();
    } catch {
      valid = null;
    }
    const recorded = valid && valid.ok
      ? recordClaudeOnlyOutcome(merged, { start: panelStart, panelRunId, signedIn: merged.claude_only_signin })
      : null;
    if (!valid || !valid.ok) {
      downgradeClaudeOnly(merged, "the panel manifest did not validate");
    } else if (!recorded.ok) {
      downgradeClaudeOnly(merged, `the Claude-only result could not be recorded, so the gauntlet could not count it (${recorded.reason})`);
    } else {
      merged.claude_only_outcome = { dispatch_id: recorded.record.dispatch_id };
      merged.panel = {
        floor_pass: false,
        manifest_valid: true,
        contract_evaluated: "claude-only-fallback",
        floor: { contract: "claude-only-fallback", status: "CLAUDE-ONLY", reason: CLAUDE_ONLY_LINE },
        binding: { contract: "panel-3lab-binding", status: "NOT-CLAIMED", reason: "a Claude-only review is not a multi-lab sign-off" },
        selection: merged.selection || null,
      };
      console.error(CLAUDE_ONLY_LINE);
    }
  } else if (panelLanes && isSecurityPanelRole(role)) {
    const panelGate = applyPanelGate(panelLanes, [...lanes, ...notRun.map(notRunGateLane)], {
      sprintId: mcEnv.readEnv("SPRINT_ID") || null,
      panelRunId,
      invocationId: panelInvocationId,
      packetSha: snapshot.sha,
      tier,
    });
    applyGateOutcome(merged, panelGate);
    merged.selection = panelGate.selection || null;
  }
  if (isSecurityPanelRole(role)) merged.packet_count = 1;

  console.log(JSON.stringify(merged));
  process.exit(merged.ok ? 0 : 1);
}

async function runPacketSet({ role, packetsFile, fire, notRun, declaredPasses, tier, panelRunId, laneOutDir, domain, choiceWarnings }) {
  const fail = (error, detail, exit = 1) => {
    console.error(JSON.stringify({ ok: false, role, error, detail, panel_run_id: panelRunId }));
    process.exit(exit);
  };
  const set = loadPacketSet(packetsFile, laneOutDir);
  if (!set.ok) return fail(set.error, set.detail, set.exit);
  const n = set.packets.length;
  const { capFor } = require("./hooks/lib/concurrency-lock");
  const wave = oneWaveLimit(fire, capFor);
  if (n > wave) return fail("panel_packets_over_one_wave", `this review needs ${n} packets; one run can fire at most ${wave} at once`);
  const agent = require("./dispatch-agent");
  const invocationId = "pi-" + require("crypto").randomBytes(16).toString("hex");
  const labsToFire = fire.filter((p) => p.provider !== "claude");
  const ids = new Map();
  const idOf = (pk, p) => ids.get(`${pk.index} ${p.key}`) || null;
  for (const pk of set.packets) for (const p of labsToFire) ids.set(`${pk.index} ${p.key}`, agent.makeDispatchId());
  const started = recordPanelStart({
    panelRunId,
    invocationId,
    packets: set.packets.map((pk) => ({ packetSha: pk.sha, lanes: labsToFire.map((p) => ({ dispatch_id: idOf(pk, p), provider: p.provider })) })),
    changeSha: set.changeSha,
    outcomeDispatchId: agent.makeDispatchId(),
  });
  if (!started.ok) return fail(started.error, started.detail);
  const jobs = [];
  for (const pk of set.packets) {
    for (const p of fire) {
      jobs.push({ key: p.provider, pk, p, run: () => spawnPass(role, pk.file, p, domain, pk.laneDir, idOf(pk, p), { index: pk.index, count: n }) });
    }
  }
  const settled = await runPooled(jobs, capFor);
  const packetLanes = set.packets.map((pk) => ({ index: pk.index, packet_sha256: pk.sha, lanes: [], settled: [] }));
  settled.forEach((s, i) => {
    const pl = packetLanes[jobs[i].pk.index - 1];
    const lane = laneFromSettled(s && s.pass ? s : { pass: jobs[i].p, result: null, spawnError: "the lane gave no answer", presetDispatchId: idOf(jobs[i].pk, jobs[i].p) }, role);
    lane.packet = jobs[i].pk.index;
    pl.lanes.push(lane);
    pl.settled.push(s);
  });
  let panelLanes;
  try {
    panelLanes = require("./dispatch/panel-lanes");
  } catch (e) {
    return fail("panel_loader_error", (e && e.message) || String(e));
  }
  try {
    const lanes = packetLanes.flatMap((p) => p.lanes);
    const tooth = panelLanes.assertCliOnlyPanel(lanes.map((l) => ({ laneId: l.laneId, provider: l.provider, shape: l.provider === "claude" ? "subprocess-claude" : "subprocess-cross-provider" })));
    if (!tooth.ok) return fail("panel_cli_only_violation", tooth.violations);
  } catch (e) {
    return fail("panel_tooth_error", e.message);
  }
  const result = await judgePacketRun({
    role, set, packetLanes, notRun, fire, declaredPasses, tier, panelRunId, invocationId, start: started.start, laneOutDir, choiceWarnings, panelLanes,
  });
  for (const line of result.packet_lines || []) console.error(line);
  delete result.packet_lines;
  console.log(JSON.stringify(result));
  process.exit(result.ok ? 0 : 1);
}

const LAB_SAW = Object.freeze({ diff: "was sent the diff", text: "was sent requirements and paths, not the diff" });

function crossPartReports(output) {
  try {
    if (typeof output !== "string" || !require("./dispatch-agent").reviewVerdictFromOutput(output)) return [];
    const lines = output.trim().split("\n");
    const last = lines.length - 1;
    const fenced = lines[last].trim() === "```";
    const first = fenced ? lines.findIndex((l) => l.startsWith("```")) + 1 : lines.findIndex((l) => l.startsWith("{"));
    const obj = JSON.parse(lines.slice(first, fenced ? last : undefined).join("\n"));
    const raw = obj && obj.cross_part;
    const list = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
    return list.slice(0, 50).map((x) => {
      const s = typeof x === "string" ? x : JSON.stringify(x);
      return typeof x === "string" || s.length > 2000 ? String(s).slice(0, 2000) : x;
    });
  } catch {
    return [];
  }
}

async function judgePacketRun({ role, set, packetLanes, notRun, fire, declaredPasses, tier, panelRunId, invocationId, start, laneOutDir, choiceWarnings, panelLanes, deps = {} }) {
  const n = packetLanes.length;
  const lanes = packetLanes.flatMap((p) => p.lanes);
  const sprintId = mcEnv.readEnv("SPRINT_ID") || null;
  let merged = mergePacketRun(role, packetLanes, { declaredPasses, tier });
  merged = await applyClaudeOnlyFallback(role, lanes, merged, {
    sprintId, panelRunId, invocationId, packetSha: start.packet_sha256, declaredPasses, packetLanes, readLedger: deps.readLedger,
  }, deps);
  if (notRun.length) {
    merged.not_run_lanes = notRun.map((p) => ({ pass: p.key, provider: p.provider, model: p.model, route: p.route, run_by_this_script: false, note: HUNTER_LINE }));
    merged.hunter_note = HUNTER_LINE;
  }
  if (choiceWarnings && choiceWarnings.length) merged.choice_warnings = choiceWarnings;
  merged.lane_out_dir = path.relative(ROOT, laneOutDir);
  merged.panel_run_id = panelRunId;
  merged.panel_invocation_id = invocationId;
  const packetMerges = merged.packet_merges || [];
  delete merged.packet_merges;
  if (merged.diversity === securityChoice.CLAUDE_ONLY) {
    let valid = null;
    try {
      valid = panelLanes.validatePanelManifest();
    } catch {
      valid = null;
    }
    const recorded = valid && valid.ok
      ? recordClaudeOnlyOutcome(merged, { start, panelRunId, signedIn: merged.claude_only_signin }, deps.readLedger ? { readLedger: deps.readLedger } : {})
      : null;
    if (!valid || !valid.ok) {
      downgradeClaudeOnly(merged, "the panel manifest did not validate");
    } else if (!recorded.ok) {
      downgradeClaudeOnly(merged, `the Claude-only result could not be recorded, so the gauntlet could not count it (${recorded.reason})`);
    } else {
      merged.claude_only_outcome = { dispatch_id: recorded.record.dispatch_id };
      merged.panel = {
        floor_pass: false,
        manifest_valid: true,
        contract_evaluated: "claude-only-fallback",
        floor: { contract: "claude-only-fallback", status: "CLAUDE-ONLY", reason: CLAUDE_ONLY_LINE },
        binding: { contract: "panel-3lab-binding", status: "NOT-CLAIMED", reason: "a Claude-only review is not a multi-lab sign-off" },
        selection: merged.selection || null,
      };
    }
  } else {
    const panelGate = applyPanelGate(panelLanes, [...lanes, ...notRun.map(notRunGateLane)], {
      sprintId, panelRunId, invocationId, packetSha: start.packet_sha256, tier, packetMerges, readLedger: deps.readLedger,
    });
    applyGateOutcome(merged, panelGate);
    merged.selection = panelGate.selection || null;
  }
  const claudeOnly = merged.diversity === securityChoice.CLAUDE_ONLY;
  const gatePackets = merged.panel && Array.isArray(merged.panel.packets) ? merged.panel.packets : [];
  const selPackets = merged.selection && Array.isArray(merged.selection.packets) ? merged.selection.packets : [];
  const runReason = merged.panel && merged.panel.floor ? merged.panel.floor.reason : "the panel gate did not judge this run";
  merged.packet_count = n;
  merged.packets = packetLanes.map((p) => {
    const m = packetMerges.find((x) => x.index === p.index) || null;
    const g = gatePackets.find((x) => x.index === p.index) || null;
    const s = selPackets.find((x) => x.index === p.index) || null;
    let verdict = m ? (claudeOnly ? m.hunter_verdict || "error" : m.verdict) : "error";
    let reason = null;
    if (!claudeOnly && !(g && g.ok === true)) {
      reason = g ? g.reason : runReason;
      const hunterFail = !!(g && g.floor && g.floor.laneStatus && g.floor.laneStatus.claude === "fail");
      if (verdict === "pass" || verdict === "warn") verdict = hunterFail ? "fail" : "error";
    }
    return {
      index: p.index,
      packet_sha256: p.packet_sha256,
      verdict,
      floor_status: g ? g.floor.status : claudeOnly ? "CLAUDE-ONLY" : (merged.panel && merged.panel.floor && merged.panel.floor.status) || null,
      lanes: p.lanes.map((l) => ({ provider: l.provider, ok: l.ok === true, verdict: l.verdict, dispatch_id: l.dispatch_id || null })),
      hunter_dispatch_id: (s && s.hunter_dispatch_id) || null,
      reason,
    };
  });
  const worst = worstVerdict(merged.packets.map((p) => p.verdict));
  if (worst !== "pass" && worst !== "warn") merged.ok = false;
  for (const holder of [merged, merged.parsed]) if (holder) holder.verdict = worst;
  merged.mergedVerdict = worst;
  merged.reviewed_in = `reviewed in ${n} parts`;
  const labs = [...new Set([...(fire || []), ...notRun].map((p) => p.provider))];
  merged.labs_saw = labs.map((lab) => ({ lab, saw: LAB_SAW[set && set.kind] || "unknown" }));
  merged.cross_part = [];
  for (const p of packetLanes) {
    p.lanes.forEach((l, i) => {
      const s = p.settled && p.settled[i];
      if (!l.ok || !l.dispatch_id || !s || !s.result) return;
      const reports = crossPartReports(s.result.output);
      if (reports.length) merged.cross_part.push({ packet: p.index, lab: l.provider, dispatch_id: l.dispatch_id, reports });
    });
  }
  merged.packet_lines = [
    ...merged.packets.map((p) => `packet ${p.index} of ${n}: ${p.verdict}${p.lanes.length ? ` (${p.lanes.map((l) => `${l.provider} ${l.ok ? l.verdict : "dead"}`).join(", ")})` : ""}${p.reason ? ` — ${p.reason}` : ""}`),
    ...(claudeOnly ? [CLAUDE_ONLY_LINE] : []),
    `Security review over ${n} packets: ${worst} — ${merged.reviewed_in}`,
  ];
  return merged;
}

function snapshotPacket(file, laneOutDir) {
  return snapshotBytes(fs.readFileSync(file), laneOutDir);
}
function snapshotBytes(bytes, laneOutDir) {
  fs.mkdirSync(laneOutDir, { recursive: true });
  const copy = path.join(laneOutDir, `packet.snapshot.${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.txt`);
  fs.writeFileSync(copy, bytes, { flag: "wx", mode: 0o444 });
  return { file: copy, sha: require("crypto").createHash("sha256").update(bytes).digest("hex") };
}

const PLAIN_FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PACKET_SET_KEYS = Object.freeze(["kind", "change_kind", "header_file", "change_file", "change_sha256", "packets", "packets_digest"]);
const PACKET_SET_ENTRY_KEYS = Object.freeze(["index", "file", "sha256"]);
const sha256Hex = (bytes) => require("crypto").createHash("sha256").update(bytes).digest("hex");

function loadPacketSet(packetsFile, laneOutDir) {
  const rp = require("./dispatch/review-packets");
  const no = (error, detail, exit = 1) => ({ ok: false, error, detail, exit });
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(packetsFile, "utf8"));
  } catch (e) {
    return no("packet_set_unreadable", `the packet set could not be read (${(e && e.message) || "error"})`, 2);
  }
  const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  if (!plain(manifest) || JSON.stringify(Object.keys(manifest)) !== JSON.stringify(PACKET_SET_KEYS) || manifest.kind !== rp.PACKET_SET_KIND) {
    return no("packet_set_invalid", "the packet set is not a list of security review packets as review-packets.js writes it");
  }
  if (!rp.CHANGE_KINDS.includes(manifest.change_kind)) return no("packet_set_invalid", "the packet set names no known kind of change");
  for (const k of ["header_file", "change_file"]) {
    if (typeof manifest[k] !== "string" || !PLAIN_FILE_NAME_RE.test(manifest[k])) return no("packet_set_invalid", `the packet set's ${k} is not a plain file name in its own folder`);
  }
  if (!Array.isArray(manifest.packets) || !manifest.packets.length) return no("packet_set_invalid", "the packet set lists no packet");
  const dir = path.dirname(path.resolve(packetsFile));
  const decode = (bytes) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  let header;
  let changeBytes;
  let change;
  try {
    header = decode(fs.readFileSync(path.join(dir, manifest.header_file)));
    changeBytes = fs.readFileSync(path.join(dir, manifest.change_file));
    change = decode(changeBytes);
  } catch (e) {
    return no("packet_set_unreadable", `the header or the change of the packet set could not be read as UTF-8 text (${(e && e.message) || "error"})`, 2);
  }
  const changeSha = sha256Hex(changeBytes);
  if (manifest.change_sha256 !== changeSha) return no("packet_set_not_the_split", "the change's digest is not the one the packet set names");
  const split = rp.splitReviewPacket({ header, change, kind: manifest.change_kind });
  if (!split.ok) return no("packet_set_not_the_split", `the named change cannot be split: ${split.reason}`);
  const n = split.packets.length;
  if (manifest.packets.length !== n) {
    return no("packet_set_not_the_split", `the packet set lists ${manifest.packets.length} packet(s), but the split of the named change is ${n}`);
  }
  const listed = [];
  for (const [i, e] of manifest.packets.entries()) {
    const which = `packet ${i + 1} of ${n}`;
    if (!plain(e) || JSON.stringify(Object.keys(e)) !== JSON.stringify(PACKET_SET_ENTRY_KEYS) || e.index !== i + 1 ||
      typeof e.file !== "string" || !PLAIN_FILE_NAME_RE.test(e.file)) {
      return no("packet_set_invalid", `${which} of the packet set is not exactly { index, file, sha256 } with its place in the list and a plain file name`);
    }
    let bytes;
    try {
      bytes = fs.readFileSync(path.join(dir, e.file));
    } catch (err) {
      return no("packet_set_unreadable", `${which} could not be read (${(err && err.message) || "error"})`, 2);
    }
    if (!bytes.equals(Buffer.from(split.packets[i], "utf8")) || e.sha256 !== sha256Hex(bytes)) {
      return no("packet_set_not_the_split", `${which} is not the split of the named change`);
    }
    listed.push({ index: i + 1, bytes, sha: e.sha256 });
  }
  if (new Set(listed.map((p) => p.sha)).size !== n) return no("packet_set_not_the_split", "two packets of the set have one digest");
  const digest = rp.packetsDigest(listed.map((p) => p.sha));
  if (!digest || manifest.packets_digest !== digest) return no("packet_set_not_the_split", "the packet set's list digest is not the digest of its packets");
  if (n < 2) {
    return no("packet_set_fits_one_lab", "this change fits one lab, so it is reviewed as one prompt file, as before: node scripts/dispatch-review.js <role> <prompt-file>", 2);
  }
  const width = Math.max(2, String(n).length);
  const packets = [];
  try {
    for (const p of listed) {
      const laneDir = path.join(laneOutDir, `packet-${String(p.index).padStart(width, "0")}`);
      const snap = snapshotBytes(p.bytes, laneDir);
      if (snap.sha !== p.sha) return no("packet_snapshot_failed", `the copy of packet ${p.index} of ${n} is not its bytes`, 2);
      packets.push({ index: p.index, file: snap.file, sha: snap.sha, laneDir });
    }
  } catch (e) {
    return no("packet_snapshot_failed", (e && e.message) || "error", 2);
  }
  return { ok: true, kind: manifest.change_kind, changeSha, packetsDigest: digest, packets };
}

function oneWaveLimit(firedPasses, capFor) {
  const pv = require("./dispatch/provenance-verifier");
  return Math.min(pv.MAX_PANEL_PACKETS, ...firedPasses.map((p) => capFor(p.provider)));
}

function runPooled(jobs, capOf) {
  return new Promise((resolve) => {
    const results = new Array(jobs.length);
    const active = new Map();
    let next = 0;
    let done = 0;
    if (!jobs.length) return resolve(results);
    const pump = () => {
      for (let i = next; i < jobs.length; i++) {
        if (results[i] !== undefined || jobs[i].started) continue;
        const k = jobs[i].key;
        if ((active.get(k) || 0) >= Math.max(1, capOf(k))) continue;
        jobs[i].started = true;
        active.set(k, (active.get(k) || 0) + 1);
        Promise.resolve()
          .then(() => jobs[i].run())
          .then((v) => {
            results[i] = v;
          }, (e) => {
            results[i] = { error: (e && e.message) || String(e) };
          })
          .then(() => {
            active.set(k, active.get(k) - 1);
            done++;
            if (done === jobs.length) resolve(results);
            else pump();
          });
      }
      while (next < jobs.length && jobs[next].started) next++;
    };
    pump();
  });
}

function isSecurityPanelRole(role) {
  return role === "security-reviewer";
}

function panelLoaderFailClosed(role, err) {
  const moduleAbsent = err && err.code === "MODULE_NOT_FOUND" && /panel-lanes/.test(String((err && err.message) || ""));
  if (moduleAbsent && !isSecurityPanelRole(role)) return false;
  return true;
}

function defaultReadLedger() {
  try {
    return require("./checks/cert-attest").readPanelLedger() || [];
  } catch {
    return [];
  }
}

const RUN_ID_REUSED_DETAIL =
  "this panel run id already has a runner start; a run id serves one runner invocation, so mint a new one";

function recordPanelStart(ctx = {}, deps = {}) {
  const pv = require("./dispatch/provenance-verifier");
  const refuse = (error, detail) => ({ ok: false, error, detail });
  try {
    const agent = deps.recordCompletion && deps.makeDispatchId && deps.runContext ? null : require("./dispatch-agent");
    const readLedger = deps.readLedger || defaultReadLedger;
    const write = deps.recordCompletion || agent.recordCompletion;
    const mint = deps.makeDispatchId || agent.makeDispatchId;
    const runContext = deps.runContext || agent.runContext;
    const verify = deps.verify || require("./dispatch/attest-signing").verifyRecord;
    const now = deps.now || Date.now;
    const panelRunId = ctx.panelRunId;
    if (typeof panelRunId !== "string" || !panelRunId.trim() || panelRunId !== panelRunId.trim()) {
      return refuse("panel_start_invalid", "no well-formed panel run id");
    }
    if (!deps.recordCompletion && mcEnv.readEnv("PANEL_RUN_ID") !== panelRunId) {
      return refuse("panel_start_invalid", "the panel run id is not the one the shared writer stamps (MC_PANEL_RUN_ID)");
    }
    const several = ctx.packets != null;
    if (several) {
      if (ctx.packetSha != null || ctx.lanes != null) return refuse("panel_start_invalid", "a start of several packets names its digests and lanes per packet only");
      if (!Array.isArray(ctx.packets) || ctx.packets.length < 2) return refuse("panel_start_invalid", "a start of several packets names at least two packets");
      if (!ctx.packets.every((p) => !!p && typeof p.packetSha === "string" && /^[0-9a-f]{64}$/.test(p.packetSha) && Array.isArray(p.lanes))) {
        return refuse("panel_start_invalid", "a packet of the start names no packet digest or no list of lab lanes");
      }
      if (typeof ctx.changeSha !== "string" || !/^[0-9a-f]{64}$/.test(ctx.changeSha)) return refuse("panel_start_invalid", "no digest of the change");
    }
    const packetSha = several ? require("./dispatch/review-packets").packetsDigest(ctx.packets.map((p) => p.packetSha)) : ctx.packetSha;
    if (typeof packetSha !== "string" || !/^[0-9a-f]{64}$/.test(packetSha)) return refuse("panel_start_invalid", "no packet digest");
    if (typeof ctx.invocationId !== "string" || !pv.PANEL_INVOCATION_ID_RE.test(ctx.invocationId)) {
      return refuse("panel_start_invalid", "no well-formed invocation id");
    }
    if (!several && !Array.isArray(ctx.lanes)) return refuse("panel_start_invalid", "no list of lab lanes");
    const lanesOf = (list) => list.map((l) => ({ dispatch_id: l && l.dispatch_id, provider: l && l.provider }));
    const before = readLedger(null) || [];
    if (before.some((r) => pv.isPanelStartRecord(r) && r.panel_run_id === panelRunId)) {
      return refuse("panel_run_id_reused", RUN_ID_REUSED_DETAIL);
    }
    const hunterIdsFor = (sha) => [
      ...new Set(
        pv.boundHunterRecordsFor(before, { panelRunId, packetSha: sha, verify })
          .map((r) => r.dispatch_id)
          .filter((id) => typeof id === "string" && id),
      ),
    ];
    const startedAt = new Date(now()).toISOString();
    const rc = runContext() || {};
    const head = {
      run_id: rc.run_id ?? null,
      phase_id: rc.phase_id ?? null,
      plan_item_id: rc.plan_item_id ?? null,
      sprint_id: rc.sprint_id ?? null,
      panel_run_id: panelRunId,
      dispatch_id: mint(),
      started_at: startedAt,
      completed_at: startedAt,
      packet_sha256: packetSha,
      panel_invocation_id: ctx.invocationId,
    };
    const record = several
      ? {
        ...head,
        panel_packets: ctx.packets.map((p, i) => ({ index: i + 1, packet_sha256: p.packetSha, lanes: lanesOf(p.lanes), hunter_dispatch_ids: hunterIdsFor(p.packetSha) })),
        panel_change_sha256: ctx.changeSha,
        panel_outcome_dispatch_id: ctx.outcomeDispatchId,
        role: pv.PANEL_START_ROLE,
        shape: pv.PANEL_START_SHAPE,
      }
      : {
        ...head,
        panel_lanes: lanesOf(ctx.lanes),
        panel_hunter_dispatch_ids: hunterIdsFor(ctx.packetSha),
        panel_outcome_dispatch_id: ctx.outcomeDispatchId,
        role: pv.PANEL_START_ROLE,
        shape: pv.PANEL_START_SHAPE,
      };
    const problem = pv.panelStartProblem(record);
    if (problem) return refuse("panel_start_invalid", problem);
    write(record);
    if (typeof deps.afterWrite === "function") deps.afterWrite();
    const after = readLedger(null) || [];
    const starts = after.filter((r) => pv.isPanelStartRecord(r) && r.panel_run_id === panelRunId);
    if (starts.length > 1) return refuse("panel_run_id_reused", RUN_ID_REUSED_DETAIL);
    const selection = pv.selectPanelInvocation(after, { panelRunId, verify, invocationId: ctx.invocationId, packetSha });
    if (!selection.ok || !selection.start || selection.start.dispatch_id !== record.dispatch_id) {
      return refuse("panel_start_unconfirmed", `the runner could not read back its own start record: ${selection.reason}`);
    }
    return { ok: true, start: selection.start, startedAt, startMs: Date.parse(startedAt), selection };
  } catch (e) {
    return refuse("panel_start_unconfirmed", `the runner could not write its start record (${(e && e.message) || "error"})`);
  }
}

function requireToolIdOf() {
  try {
    return require("./dispatch-agent").providerToolId;
  } catch {
    return (p) => ({ openai: "codex", antigravity: "agy" }[p] ?? p);
  }
}

function panelBlocked(reason) {
  const r = { status: "BLOCKED-INCONCLUSIVE", reason: `panel gate fail-closed: ${reason}` };
  return { floor_pass: false, manifest_valid: false, floor: r, binding: r };
}

function selectLiveInvocation(records, { panelRunId = null, sprintId = null, invocationId = null, packetSha = null } = {}) {
  const pv = require("./dispatch/provenance-verifier");
  if (typeof packetSha !== "string" || !/^[0-9a-f]{64}$/.test(packetSha)) {
    return pv.refusedSelection("the runner gave no digest of the packet it reviewed, so no record can be bound to it");
  }
  if (typeof invocationId !== "string" || !pv.PANEL_INVOCATION_ID_RE.test(invocationId)) {
    return pv.refusedSelection("the runner gave no well-formed invocation id of its own, so no runner start can be bound to it");
  }
  const { verifyRecord } = require("./dispatch/attest-signing");
  return pv.selectPanelInvocation(records || [], { panelRunId, verify: verifyRecord, sprintId, invocationId, packetSha });
}

function applyPanelGate(panelLanes, lanes, ctx = {}) {
  const { panelStatus, STATUS, loadManifest, validatePanelManifest } = panelLanes;
  let validation;
  try {
    validation = validatePanelManifest();
  } catch (e) {
    return panelBlocked(`manifest validation threw: ${e.message}`);
  }
  if (!validation || !validation.ok) {
    return panelBlocked(`manifest INVALID: ${((validation && validation.errors) || []).join("; ")}`);
  }
  const manifest = loadManifest();

  const sprintId = ctx.sprintId || mcEnv.readEnv("SPRINT_ID") || null;
  const panelRunId = ctx.panelRunId || mcEnv.readEnv("PANEL_RUN_ID") || null;
  const readLedger = ctx.readLedger || defaultReadLedger;
  const pv = require("./dispatch/provenance-verifier");
  let sel;
  try {
    sel = selectLiveInvocation(readLedger(null) || [], { panelRunId, sprintId, invocationId: ctx.invocationId, packetSha: ctx.packetSha });
  } catch (e) {
    sel = pv.refusedSelection(`the ledger could not be read (${(e && e.message) || "error"})`);
  }
  const namedRecordOf = (view) => (l) => {
    if (l.ok !== true || l.dispatch_id_mismatch === true) return null;
    if (typeof l.dispatch_id !== "string" || l.dispatch_id === "") return null;
    const entry = view.lanes.find((e) => e.dispatch_id === l.dispatch_id && e.provider === l.provider);
    return (entry && entry.record) || null;
  };
  const namedRecordFor = namedRecordOf(sel);
  const toolIdOf = requireToolIdOf();
  const buildObserved = (profileName, laneSet = lanes, view = sel, named = namedRecordFor) =>
    laneSet.map((l) => {
      if (pv.servedModelUnverifiableFromRecord(l.provider)) {
        return {
          laneId: l.laneId,
          contractedProvider: l.provider,
          observedProvider: l.observedProvider,
          fallback: true,
          alive: false,
          verdict: "error",
          hasEvidence: false,
        };
      }
      const contract = pv.laneContract(profileName, l.observedProvider);
      let rec;
      let verdict = l.verdict;
      let counted;
      if (contract.isHunter) {
        rec = view.hunter.record;
        verdict = view.hunter.verdict;
        counted = !!rec || verdict === "fail";
      } else {
        const r = named(l);
        // liveness-verified: the selection took this record only after attest-signing verifyRecord checked its
        const live = !!r && r.ok === true && r.fallback === false;
        rec = live && pv.recordMatchesLane(r, contract, l.observedProvider) && !!r.output_digest && !!r.cmdline_checksum &&
          r.tool_id === toolIdOf(l.observedProvider) ? r : null;
        counted = !!rec;
      }
      return {
        laneId: l.laneId,
        contractedProvider: l.provider,
        observedProvider: rec ? rec.provider : l.observedProvider,
        fallback: !counted,
        alive: counted,
        verdict,
        hasEvidence: counted,
      };
    });
  const floorProfile = { name: "panel-2family", ...manifest.profiles["panel-2family"] };
  const bindingProfile = { name: "panel-3lab", ...manifest.profiles["panel-3lab"] };
  if (sel.ok && Array.isArray(sel.packets) && sel.packets.length >= 2) {
    return packetRunGate({ panelLanes, lanes, sel, ctx, pv, floorProfile, bindingProfile, buildObserved, namedRecordOf, toolIdOf });
  }
  if (ctx.tier === "primary") return primaryTierGate(lanes, sel, namedRecordFor, toolIdOf, STATUS, pv);
  const floor = panelStatus(floorProfile, buildObserved("panel-2family"), { agyOperatorOwned: true });
  const binding = panelStatus(bindingProfile, buildObserved("panel-3lab"), { agyOperatorOwned: true });
  const selection = pv.summarizeSelection(sel);
  if (!sel.ok) {
    const reason = `panel gate fail-closed: ${sel.reason}`;
    return {
      floor_pass: false,
      manifest_valid: true,
      contract_evaluated: "panel-2family-floor",
      floor: { contract: "panel-2family-floor", claude_channel: "in-process-hunter", status: STATUS.BLOCKED_INCONCLUSIVE, reason, families: floor.families, laneStatus: floor.laneStatus },
      binding: { contract: "panel-3lab-binding", claude_channel: "in-process-hunter", status: STATUS.BLOCKED_INCONCLUSIVE, reason, operator_blocked: null },
      selection,
    };
  }
  return {
    floor_pass: floor.status === STATUS.PASS,
    manifest_valid: true,
    contract_evaluated: "panel-2family-floor",
    floor: { contract: "panel-2family-floor", claude_channel: "in-process-hunter", status: floor.status, reason: floor.reason, families: floor.families, laneStatus: floor.laneStatus },
    binding: { contract: "panel-3lab-binding", claude_channel: "in-process-hunter", status: binding.status, reason: binding.reason, operator_blocked: binding.operator_blocked || null },
    selection,
  };
}

function onePacketView(sel, p) {
  return {
    ...sel,
    lanes: p.lanes, labRecords: p.labRecords, missingLaneIds: p.missingLaneIds, rejected: p.rejected, hunter: p.hunter, hunterRecord: p.hunterRecord,
    packets: [], packet_count: 0,
  };
}

function packetRunGate({ panelLanes, lanes, sel, ctx, pv, floorProfile, bindingProfile, buildObserved, namedRecordOf, toolIdOf }) {
  const { panelStatus, STATUS } = panelLanes;
  const n = sel.packets.length;
  const merges = Array.isArray(ctx.packetMerges) ? ctx.packetMerges : [];
  const primary = ctx.tier === "primary";
  const per = sel.packets.map((p) => {
    const view = onePacketView(sel, p);
    const named = namedRecordOf(view);
    const laneSet = lanes.filter((l) => l.packet === p.index || (l.packet == null && l.ok === false && l.hasEvidence === false));
    let floor;
    let binding;
    if (primary) {
      const g = primaryTierGate(laneSet, view, named, toolIdOf, STATUS, pv, sel);
      floor = g.floor;
      binding = g.binding;
    } else {
      floor = panelStatus(floorProfile, buildObserved("panel-2family", laneSet, view, named), { agyOperatorOwned: true });
      binding = panelStatus(bindingProfile, buildObserved("panel-3lab", laneSet, view, named), { agyOperatorOwned: true });
    }
    const m = merges.find((x) => x && x.index === p.index) || null;
    const floorOk = floor.status === STATUS.PASS;
    const mergeOk = !!m && m.ok === true;
    const reason = !floorOk ? floor.reason : !mergeOk ? (m ? `its lanes merged to ${m.verdict}` : "its lanes were not merged") : null;
    return { index: p.index, packet_sha256: p.packet_sha256, ok: floorOk && mergeOk, reason, floor, binding };
  });
  const all = pv.allPacketsPass(sel, per.map(({ index, ok, reason }) => ({ index, ok, reason })));
  const firstBad = per.find((x) => !x.ok) || null;
  const bindingBad = per.find((x) => x.binding.status !== STATUS.PASS) || null;
  const channel = primary ? {} : { claude_channel: "in-process-hunter" };
  return {
    floor_pass: all.ok === true,
    manifest_valid: true,
    contract_evaluated: primary ? "primary-tier" : "panel-2family-floor",
    floor: {
      contract: primary ? "primary-tier" : "panel-2family-floor",
      ...channel,
      status: all.ok ? STATUS.PASS : firstBad && firstBad.floor.status !== STATUS.PASS ? firstBad.floor.status : STATUS.BLOCKED_INCONCLUSIVE,
      reason: all.ok ? all.reason : `panel gate held: ${all.reason}`,
    },
    binding: {
      contract: "panel-3lab-binding",
      ...channel,
      status: bindingBad ? bindingBad.binding.status : STATUS.PASS,
      reason: bindingBad ? `packet ${bindingBad.index} of ${n}: ${bindingBad.binding.reason}` : `every one of the ${n} packets passes`,
      operator_blocked: (bindingBad && bindingBad.binding.operator_blocked) || null,
    },
    packet_count: n,
    packets: per.map((x) => ({
      index: x.index,
      packet_sha256: x.packet_sha256,
      ok: x.ok,
      reason: x.reason,
      floor: { status: x.floor.status, reason: x.floor.reason, ...(x.floor.laneStatus ? { laneStatus: x.floor.laneStatus } : {}), ...(x.floor.families ? { families: x.floor.families } : {}) },
      binding: { status: x.binding.status, reason: x.binding.reason },
    })),
    selection: pv.summarizeSelection(sel),
  };
}

function primaryTierGate(lanes, sel, namedRecordFor, toolIdOf, STATUS, pv, runSel = sel) {
  const selection = pv.summarizeSelection(sel);
  const result = (reason, status, laneStatus) => ({
    floor_pass: reason === null,
    manifest_valid: true,
    contract_evaluated: "primary-tier",
    floor: {
      contract: "primary-tier",
      status: reason === null ? STATUS.PASS : status || STATUS.BLOCKED_INCONCLUSIVE,
      reason: reason === null ? "the primary tier passed on its one primary pass" : `primary tier held: ${reason}`,
      ...(laneStatus ? { laneStatus } : {}),
    },
    binding: { contract: "panel-3lab-binding", status: "NOT-CLAIMED", reason: "a primary-tier review is one lab's review, not a multi-lab sign-off" },
    selection,
  });
  if (!sel.ok) return result(`panel gate fail-closed: ${sel.reason}`);
  const l = lanes.length === 1 ? lanes[0] : null;
  if (!l || l.pass !== "primary") return result(`the primary tier reviews on its one primary pass, but this run had ${lanes.length} lanes`);
  if (l.ok !== true) return result(`the primary pass (${l.provider}) did not complete`);
  if (l.fallback === true || l.observedProvider !== l.provider) {
    return result(`the primary pass was contracted to ${l.provider} but ran on ${l.observedProvider || "an unknown provider"}`);
  }
  if (l.verdict !== "pass" && l.verdict !== "warn") {
    return result(`the primary pass (${l.provider}) returned verdict ${JSON.stringify(l.verdict)}`, l.verdict === "fail" ? STATUS.FAIL : undefined);
  }
  const r = namedRecordFor(l);
  const contract = pv.laneContract("panel-2family", l.provider);
  // liveness-verified: the selection took this record only after attest-signing verifyRecord checked its signature
  const live = !!r && r.ok === true && r.fallback === false && pv.recordMatchesLane(r, contract, l.provider) &&
    !!r.output_digest && !!r.cmdline_checksum && r.tool_id === toolIdOf(l.provider);
  if (r && r.ok === true && r.fallback === true && r.auth_fallback !== undefined && r.auth_fallback !== null && r.auth_fallback !== false) {
    return result(`the record of the primary pass (${l.provider}) is marked a fallback because its sign-in could not be confirmed (sign-in state: ${String(r.auth_fallback)})`);
  }
  if (!live) return result(`the runner start names no signed, live record of the primary pass (${l.provider}) on its contracted executable`);
  const judged = securityChoice.judgeClaudeOnlyOutcome(r, [], { selection: runSel });
  if (!judged.accept || judged.kind !== "lab-pass") {
    return result(`the signed record of the primary pass (${l.provider}) does not count as a pass: ${judged.reason}`);
  }
  if (sel.hunter && sel.hunter.verdict === "fail") return result("a signed Claude hunter record of this run and packet says fail", STATUS.FAIL, { claude: "fail" });
  return result(null);
}

function mergeLanes(role, lanes, opts) {
  const anyFail = lanes.some((l) => l.verdict === "fail");
  const anyError = lanes.some((l) => !l.ok || !VALID_REVIEW_VERDICTS.has(String(l.verdict || "").toLowerCase()));
  const multipass = lanes.length > 1 || !!(opts && Number.isInteger(opts.declaredPasses) && opts.declaredPasses > 1);
  const live = lanes.filter((l) => l.ok);
  const liveFamilies = [...new Set(live.map((l) => l.provider))];
  const bar = opts && opts.tier === "primary" ? 1 : 2;
  const belowBar = multipass && liveFamilies.length < bar;
  const mergedVerdict = anyFail ? "fail" : anyError || belowBar ? "error" : lanes.some((l) => l.verdict === "warn") ? "warn" : "pass";
  const clean = !anyFail && !anyError && !belowBar;

  const survivingLanes = live.map((l) => ({ pass: l.pass, provider: l.provider, verdict: l.verdict, lane_out: l.lane_out || null }));
  const survivingVerdict = liveFamilies.length === 1 && live.length >= 1 ? live[0].verdict : null;

  const result = {
    ok: clean,
    role,
    multipass,
    passes_run: lanes.length,
    lanes,
    allLanesOk: lanes.every((l) => l.ok),
    mergedVerdict,
    verdict: mergedVerdict,
    live_lanes: live.length,
    live_families: liveFamilies.length,
    below_bar: belowBar,
    surviving_lanes: survivingLanes,
    surviving_verdict: survivingVerdict,
    parsed: { agent: role, verdict: mergedVerdict, lanes },
  };

  if (belowBar && opts && opts.claudeOnly) {
    const co = opts.claudeOnly;
    const evidence = co.hunter && typeof co.hunter === "object" ? co.hunter : {};
    const ev = securityChoice.judgeClaudeOnly(evidence.panelSelection, {
      optIn: co.optIn,
      signedIn: co.signedIn,
      otherLabReview: evidence.otherLabReview || null,
      firedLanes: lanes,
    });
    if (ev.accept) {
      result.ok = true;
      result.mergedVerdict = ev.verdict;
      result.verdict = ev.verdict;
      result.diversity = securityChoice.CLAUDE_ONLY;
      result.verdict_text = ev.label;
      const carried = evidence.panelSelection.hunter.record;
      result.claude_only_evidence = {
        dispatch_id: carried.dispatch_id || null,
        completed_at: carried.completed_at || null,
        panel_invocation_id: evidence.panelSelection.invocationId || null,
      };
      result.parsed = { agent: role, verdict: ev.verdict, diversity: securityChoice.CLAUDE_ONLY, lanes };
    } else {
      result.claude_only_declined = ev.reason;
    }
  }
  return result;
}

function worstVerdict(verdicts) {
  const list = (Array.isArray(verdicts) ? verdicts : []).map((v) => String(v || "").toLowerCase());
  if (!list.length) return "error";
  if (list.includes("fail")) return "fail";
  if (list.some((v) => !VALID_REVIEW_VERDICTS.has(v))) return "error";
  return list.includes("warn") ? "warn" : "pass";
}

function mergePacketRun(role, packetLanes, opts = {}) {
  const per = (Array.isArray(packetLanes) ? packetLanes : []).map((p) => ({
    index: p.index,
    merged: mergeLanes(role, p.lanes, { declaredPasses: opts.declaredPasses, tier: opts.tier }),
  }));
  const lanes = per.flatMap((p) => p.merged.lanes);
  const worst = worstVerdict(per.map((p) => p.merged.mergedVerdict));
  const result = {
    ok: per.length > 0 && per.every((p) => p.merged.ok === true),
    role,
    multipass: per.some((p) => p.merged.multipass),
    passes_run: lanes.length,
    lanes,
    allLanesOk: lanes.every((l) => l.ok),
    mergedVerdict: worst,
    verdict: worst,
    live_lanes: lanes.filter((l) => l.ok).length,
    live_families: per.length ? Math.min(...per.map((p) => p.merged.live_families)) : 0,
    below_bar: per.some((p) => p.merged.below_bar),
    surviving_lanes: per.flatMap((p) => p.merged.surviving_lanes.map((s) => ({ packet: p.index, ...s }))),
    surviving_verdict: per.length && per.every((p) => p.merged.surviving_verdict) ? worstVerdict(per.map((p) => p.merged.surviving_verdict)) : null,
    parsed: { agent: role, verdict: worst, lanes },
    packet_merges: per.map((p) => ({ index: p.index, ok: p.merged.ok === true, verdict: p.merged.mergedVerdict, below_bar: p.merged.below_bar })),
  };
  if (result.below_bar && opts.claudeOnly) {
    const co = opts.claudeOnly;
    const evidence = co.hunter && typeof co.hunter === "object" ? co.hunter : {};
    const sel = evidence.panelSelection;
    const ev = securityChoice.judgeClaudeOnly(sel, { optIn: co.optIn, signedIn: co.signedIn, otherLabReview: evidence.otherLabReview || null, firedLanes: lanes });
    if (ev.accept) {
      result.ok = true;
      result.mergedVerdict = ev.verdict;
      result.verdict = ev.verdict;
      result.diversity = securityChoice.CLAUDE_ONLY;
      result.verdict_text = ev.label;
      result.claude_only_evidence = {
        packet_hunter_dispatch_ids: sel.packets.map((p) => (p.hunterRecord && p.hunterRecord.dispatch_id) || null),
        panel_invocation_id: sel.invocationId || null,
      };
      result.parsed = { agent: role, verdict: ev.verdict, diversity: securityChoice.CLAUDE_ONLY, lanes };
      result.packet_merges = result.packet_merges.map((m) => {
        const p = sel.packets.find((x) => x.index === m.index);
        return { ...m, hunter_verdict: p && p.hunter ? p.hunter.verdict : "error" };
      });
    } else {
      result.claude_only_declined = ev.reason;
    }
  }
  return result;
}

async function applyClaudeOnlyFallback(role, lanes, merged, ctx, deps = {}) {
  if (!merged.below_bar || !isSecurityPanelRole(role)) return merged;
  const optIn = deps.optIn || (() => securityChoice.claudeOnlyOptIn());
  const anyLabFailed = lanes.some((l) => String(l.verdict || "").toLowerCase() === "fail");
  const missing = [...new Set(lanes.filter((l) => l.ok !== true && l.provider !== "claude").map((l) => l.provider))];
  const noLabResult = lanes.length > 0 && lanes.every((l) => l.ok !== true && String(l.verdict || "").toLowerCase() !== "fail");
  const presenceOf = (list) => {
    const out = {};
    for (const p of list) out[p] = claudeOnlyText.labPresence(p, deps.resolveTool ? { resolveTool: deps.resolveTool } : {});
    return out;
  };
  if (optIn() !== true) {
    if (noLabResult) {
      merged.claude_only_declined = securityChoice.OPT_IN_OFF_REASON;
      const step = claudeOnlyText.claudeOnlyNextStep({ optIn: false, missing, presence: presenceOf(missing) });
      merged.claude_only_next_step = step;
      console.error(step);
    }
    return merged;
  }
  const signedIn = await (deps.checkSignedIn || (() => securityChoice.checkSignedIn()))();
  const hunter = (deps.hunterEvidence || claudeHunterEvidence)({ ...ctx, lanes });
  const declared = ctx && Number.isInteger(ctx.declaredPasses) ? ctx.declaredPasses : merged.multipass ? Math.max(lanes.length, 2) : undefined;
  const result = Array.isArray(ctx && ctx.packetLanes)
    ? mergePacketRun(role, ctx.packetLanes, { declaredPasses: declared, claudeOnly: { optIn: true, signedIn, hunter } })
    : mergeLanes(role, lanes, { declaredPasses: declared, claudeOnly: { optIn: true, signedIn, hunter } });
  result.claude_only_signin = signedIn;
  if (hunter && hunter.selection) result.selection = hunter.selection;
  if (result.diversity !== securityChoice.CLAUDE_ONLY && !anyLabFailed) {
    let reasons = {};
    try {
      reasons = (deps.refusalReasons || (() => securityChoice.labRefusalReasons()))() || {};
    } catch {
      reasons = {};
    }
    const step = claudeOnlyText.claudeOnlyNextStep({ optIn: true, signedIn, reasons, missing, presence: presenceOf(missing) });
    if (step) {
      result.claude_only_next_step = step;
      console.error(step);
    }
  }
  try {
    const labs = {};
    for (const p of ["openai", "antigravity"]) {
      const presence = claudeOnlyText.labPresence(p, deps.resolveTool ? { resolveTool: deps.resolveTool } : {});
      labs[p] = claudeOnlyText.labStatusLine(p, signedIn && typeof signedIn === "object" ? signedIn[p] : null, presence);
    }
    result.claude_only_labs = labs;
  } catch {
  }
  return result;
}

function applyGateOutcome(merged, panelGate) {
  merged.panel = panelGate;
  if (!panelGate.floor_pass) {
    merged.ok = false;
    const hunterFailed = (f) => !!(f && f.laneStatus && f.laneStatus.claude === "fail");
    const heldAs = hunterFailed(panelGate.floor) || (Array.isArray(panelGate.packets) && panelGate.packets.some((p) => p && hunterFailed(p.floor))) ? "fail" : "error";
    for (const holder of [merged, merged.parsed]) {
      if (!holder) continue;
      for (const k of holder === merged ? ["verdict", "mergedVerdict"] : ["verdict"]) {
        if (holder[k] === "pass" || holder[k] === "warn") holder[k] = heldAs;
      }
    }
  }
  return merged;
}

function downgradeClaudeOnly(merged, reason) {
  merged.ok = false;
  merged.verdict = "error";
  merged.mergedVerdict = "error";
  if (merged.parsed) {
    merged.parsed.verdict = "error";
    delete merged.parsed.diversity;
  }
  delete merged.diversity;
  delete merged.verdict_text;
  delete merged.claude_only_evidence;
  delete merged.claude_only_outcome;
  merged.claude_only_declined = reason;
}

function claudeHunterEvidence(ctx = {}) {
  const pv = require("./dispatch/provenance-verifier");
  const none = (reason, sel) => ({ verdict: "error", record: null, reason, selection: pv.summarizeSelection(sel), panelSelection: sel });
  try {
    const { verifyRecord } = require("./dispatch/attest-signing");
    const records = (ctx.readLedger || defaultReadLedger)(null) || [];
    const sel = selectLiveInvocation(records, {
      panelRunId: ctx.panelRunId || null, sprintId: ctx.sprintId || null, invocationId: ctx.invocationId, packetSha: ctx.packetSha,
    });
    if (!sel.ok) return none(sel.reason, sel);
    return {
      ...sel.hunter,
      invocationId: sel.invocationId,
      selection: pv.summarizeSelection(sel),
      panelSelection: sel,
      otherLabReview: pv.liveOtherLabRecordFor(records, { panelRunId: ctx.panelRunId, verify: verifyRecord }),
    };
  } catch (e) {
    const reason = `the ledger could not be read (${(e && e.message) || "error"})`;
    return none(reason, pv.refusedSelection(reason));
  }
}

function recordClaudeOnlyOutcome(merged, ctx = {}, deps = {}) {
  const pv = require("./dispatch/provenance-verifier");
  const refuse = (reason) => ({ ok: false, reason });
  try {
    const start = ctx.start;
    if (!start || !pv.isPanelStartRecord(start) || typeof start.panel_outcome_dispatch_id !== "string" || !start.panel_outcome_dispatch_id) {
      return refuse("this invocation has no runner start record to write the outcome under");
    }
    if (!merged || merged.diversity !== securityChoice.CLAUDE_ONLY || (merged.verdict !== "pass" && merged.verdict !== "warn")) {
      return refuse("the result is not an accepted Claude-only pass or warn");
    }
    const several = Array.isArray(start.panel_packets);
    const evidence = merged.claude_only_evidence || {};
    const hunterId = several ? null : evidence.dispatch_id;
    const packetHunterIds = several ? evidence.packet_hunter_dispatch_ids : null;
    if (several) {
      if (!Array.isArray(packetHunterIds) || packetHunterIds.length !== start.panel_packets.length || !packetHunterIds.every((id) => typeof id === "string" && id)) {
        return refuse("the accepted result does not name one Claude review record for each packet");
      }
    } else if (typeof hunterId !== "string" || !hunterId) return refuse("the accepted result names no Claude review record");
    const agent = deps.recordCompletion && deps.runContext ? null : require("./dispatch-agent");
    const write = deps.recordCompletion || agent.recordCompletion;
    const runContext = deps.runContext || agent.runContext;
    const readLedger = deps.readLedger || defaultReadLedger;
    const verify = deps.verify || require("./dispatch/attest-signing").verifyRecord;
    const now = deps.now || Date.now;
    const seen = ctx.signedIn && typeof ctx.signedIn === "object" ? ctx.signedIn : {};
    const snap = {};
    for (const k of securityChoice.KNOWN_PROVIDERS) snap[k] = seen[k] === true || seen[k] === false ? seen[k] : null;
    const rc = runContext() || {};
    const record = {
      run_id: rc.run_id ?? null,
      phase_id: rc.phase_id ?? null,
      plan_item_id: rc.plan_item_id ?? null,
      sprint_id: rc.sprint_id ?? null,
      dispatch_id: start.panel_outcome_dispatch_id,
      started_at: start.started_at,
      completed_at: new Date(now()).toISOString(),
      packet_sha256: start.packet_sha256,
      panel_invocation_id: start.panel_invocation_id,
      verdict: merged.verdict,
      ...(several ? { packet_hunter_dispatch_ids: [...packetHunterIds] } : { hunter_dispatch_id: hunterId }),
      signin_snapshot: snap,
      role: pv.PANEL_OUTCOME_ROLE,
      shape: pv.PANEL_OUTCOME_SHAPE,
    };
    write(record);
    const after = readLedger(null) || [];
    const sel = pv.selectPanelInvocation(after, {
      panelRunId: start.panel_run_id, invocationId: start.panel_invocation_id, packetSha: start.packet_sha256, verify,
    });
    const back = sel.ok ? sel.outcomeRecord : null;
    if (!back || back.dispatch_id !== record.dispatch_id) {
      return refuse(sel.ok ? "the one selection of this invocation does not take the outcome record back" : sel.reason);
    }
    const judged = securityChoice.judgeClaudeOnlyOutcome(back, after, { verify, ...(deps.judgeOpts || {}) });
    if (!judged.accept || judged.verdict !== merged.verdict) return refuse(`the gauntlet check would not count it: ${judged.reason}`);
    return { ok: true, record: back, judged };
  } catch (e) {
    return refuse(`the outcome record could not be written (${(e && e.message) || "error"})`);
  }
}

if (require.main === module) main();
module.exports = { loadPacketSet, oneWaveLimit, runPooled, mergePacketRun, judgePacketRun, worstVerdict, crossPartReports, LAB_SAW, laneFromSettled, spawnPass, recordPanelStart, defaultReadLedger, snapshotPacket, verdictOf, mergeLanes, persistLane, laneFileName, isSecurityPanelRole, applyPanelGate, panelLoaderFailClosed, resolvePassesForDispatch, reviewTierOf, splitInProcess, notRunGateLane, HUNTER_LINE, claudeHunterEvidence, recordClaudeOnlyOutcome, downgradeClaudeOnly, applyGateOutcome, applyClaudeOnlyFallback, primaryTierGate };
