#!/usr/bin/env node
"use strict";
const mcEnv = require("../hooks/lib/mc-env");

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const pv = require("../dispatch/provenance-verifier");
const servedModel = require("../hooks/lib/served-model");
const readerVerdictLib = require("../dispatch/reader-verdict");

const SPRINT = require("./paths");
const hookPoints = require("./hook-points");
const hookConsult = require("./hook-consult");
const registryRoles = require("../dispatch/registry-roles");
const securityChoice = require("../dispatch/security-choice");
const claudeOnlyText = require("../dispatch/claude-only-text");
const { reviewInputsText } = require("../dispatch/review-inputs");
const { isShown, isShownIn, makeReviewDiff } = require("../dispatch/review-diff");
const { maskKeys } = require("../dispatch/key-shapes");
const { normalizeProviderId } = require("../dispatch/catalog");
const { parseRequiredFlag } = require("../lib/strict-flag");

const { foregroundAwareTimeout, WRAPPER_DEFAULTS } = require("../dispatch/timeout-policy");

const PARENT_GRACE_MS = 45000;

const LIFECYCLE = Object.freeze(["plan", "design", "build", "gauntlet", "release", "retro"]);

const BETA_BOUNDARIES = Object.freeze([
  "plan->design",
  "design->build",
  "gauntlet->release",
  "release->retro",
]);

const ROUTE = Object.freeze({
  DISPATCH_CLAUDE: "dispatch-claude",
  CLAUDE_AGENT: "claude-agent",
  CLAUDE_RAW: "claude-raw",
  AGENT_TOOL: "agent-tool",
  DISPATCH_AGENT: "dispatch-agent",
  UNRESOLVED: "unresolved",
});

function effectivePinSafe(role) {
  try {
    const ep = require("../dispatch/effective-pin");
    const pin = ep.effectivePin(role);
    return pin ? { ...pin, provider: ep.effectiveProviderForRole(role) } : null;
  } catch {
    return null;
  }
}

function resolveRoute(role, roles, usePin, walkOpts) {
  const r = roles && roles[role];
  if (!r || typeof r !== "object") {
    return {
      role,
      route: ROUTE.UNRESOLVED,
      provider: null,
      model: null,
      residency: "ephemeral",
      build_chain: false,
      claude_pinned: false,
      kind: null,
      resolved: false,
    };
  }
  const pin = usePin ? effectivePinSafe(role) : null;
  const provider = pin ? pin.provider : (r.provider || require("../dispatch/effective-pin").DEFAULT_PROVIDER);
  const build_chain = r.build_chain === true;
  const claude_pinned = r.claude_pinned === true;
  const kind = r.kind || null;
  const residency = String(r.residency || "").toLowerCase() === "persistent" ? "persistent" : "ephemeral";

  let route;
  if (build_chain) {
    route = ROUTE.DISPATCH_CLAUDE;
  } else if (provider === "claude" && claude_pinned) {
    route = ROUTE.AGENT_TOOL;
  } else if (provider === "claude" && kind === "tool") {
    route = ROUTE.CLAUDE_RAW;
  } else if (provider === "claude") {
    route = ROUTE.CLAUDE_AGENT;
  } else {
    route = ROUTE.DISPATCH_AGENT;
  }

  if (route === ROUTE.DISPATCH_AGENT && usePin && r.fails_closed_on_diversity_loss !== true && !r.second_pass && !r.third_pass) {
    try {
      const res = require("../dispatch/model-resolve").resolveRole(role, { channel: "cli", ...(walkOpts && walkOpts.signin ? { signin: walkOpts.signin } : {}), ...(walkOpts && walkOpts.projectRoot ? { projectRoot: walkOpts.projectRoot } : {}) });
      if (res && res.provider === "claude" && res.model) {
        return {
          role, route: ROUTE.CLAUDE_AGENT, provider: "claude", model: res.model, residency, build_chain, claude_pinned, kind, resolved: true,
          chain_walk: { index: res.index, skipped: res.skipped, signin_state: res.signin_state },
        };
      }
    } catch {
    }
  }

  return { role, route, provider, model: (pin && pin.model) || r.model || null, residency, build_chain, claude_pinned, kind, resolved: true };
}

function canDispatchBuilders(step, routeInfo) {
  return step === "build" && routeInfo.build_chain === true;
}

function enrichCompositionForGauntlet(composition, decision) {
  if (!decision || !decision.trailer) return composition;
  const surfaces = decision.security && decision.security.hit ? ["security"] : [];
  return {
    ...composition,
    change: decision.trailer.change,
    blast: decision.trailer.blast,
    surfaces: [...new Set([...(composition.surfaces || []), ...surfaces])],
  };
}

function resolveReviewPasses(row, nc) {
  const pw = row && row.passes_when;
  if (!pw || typeof pw !== "object") return null;
  if (nc.profile === "light" && Array.isArray(pw["profile:light"])) return pw["profile:light"].length > 1 ? "all" : "primary";
  if (!nc.change && !nc.blast) return null;
  const matchesKey = (key) => {
    if (key === "default") return false;
    const i = key.indexOf(":");
    if (i === -1) return false;
    const field = key.slice(0, i);
    const value = key.slice(i + 1).toLowerCase();
    if (field === "change") return nc.change === value;
    if (field === "blast") return nc.blast === value;
    if (field === "risk_surface") return nc.surfaces && nc.surfaces.has(value);
    return false;
  };
  const matchedKeys = Object.keys(pw).filter(matchesKey);
  const list = matchedKeys.length
    ? [...new Set(matchedKeys.flatMap((k) => pw[k]))]
    : pw.default || ["primary"];
  return list.length > 1 ? "all" : "primary";
}

function planStep(step, composition, opts = {}) {
  const registry = opts.registry || hookPoints.load();
  const roles = opts.roles || hookPoints.loadRoles();
  const rows = hookPoints.agentsForStep(step, composition, registry);
  const nc = hookPoints.normalizeComposition(composition);

  const agents = rows.map((row) => {
    const routeInfo = resolveRoute(row.role, roles, opts.usePin !== undefined ? opts.usePin : !opts.roles);
    return {
      role: row.role,
      step,
      mode: row.mode,
      matched_via: row.matched_via || null,
      report_only: row.report_only === true,
      order: row.order,
      route: routeInfo.route,
      provider: routeInfo.provider,
      model: routeInfo.model,
      residency: routeInfo.residency,
      resolved: routeInfo.resolved,
      chain_walk: routeInfo.chain_walk || null,
      can_dispatch_builders: canDispatchBuilders(step, routeInfo),
      is_author_consult: step === "design",
      is_builder: routeInfo.build_chain === true,
      is_reviewer: routeInfo.kind === "reviewer",
      package_scope: row.package_scope || null,
      review_passes: resolveReviewPasses(row, nc),
    };
  });

  return {
    step,
    agents,
    block_roles: agents.filter((a) => a.mode === "block" && !a.report_only).map((a) => a.role),
    advisory_roles: agents.filter((a) => a.mode === "advisory").map((a) => a.role),
    report_only_roles: agents.filter((a) => a.report_only).map((a) => a.role),
    builder_roles: agents.filter((a) => a.is_builder).map((a) => a.role),
    reviewer_roles: agents.filter((a) => a.is_reviewer).map((a) => a.role),
    gauntlet_fixed: step === "gauntlet",
    beta_boundary: betaBoundaryAfter(step),
  };
}

function betaBoundaryAfter(step) {
  switch (step) {
    case "plan":
      return "plan->design";
    case "design":
      return "design->build";
    case "gauntlet":
      return "gauntlet->release";
    case "release":
      return "release->retro";
    default:
      return null;
  }
}

function planLifecycle(composition, opts = {}) {
  const registry = opts.registry || hookPoints.load();
  const roles = opts.roles || hookPoints.loadRoles();
  const steps = LIFECYCLE.map((step) => planStep(step, composition, { registry, roles, usePin: !opts.roles }));
  const nc = hookPoints.normalizeComposition(composition);
  return {
    composition: { unit_types: [...nc.unit_types], max_risk: nc.max_risk, domains: [...nc.domains] },
    steps,
    beta_boundaries: BETA_BOUNDARIES.slice(),
    sole_builder_dispatcher: assertSoleBuilderDispatcher(steps),
    consults_cannot_dispatch: assertConsultsCannotDispatch(steps),
  };
}

function assertSoleBuilderDispatcher(steps) {
  const violations = [];
  for (const s of steps) {
    for (const a of s.agents) {
      if (a.can_dispatch_builders && a.step !== "build") {
        violations.push(`${a.role}@${a.step} carries builder-dispatch authority outside the build step`);
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

function assertConsultsCannotDispatch(steps) {
  const violations = [];
  const design = steps.find((s) => s.step === "design");
  if (design) {
    for (const a of design.agents) {
      if (a.can_dispatch_builders) {
        violations.push(`design author-consult ${a.role} must not carry builder-dispatch authority`);
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

function compositionForSprint(sprintId, ticketsDir = SPRINT.tickets) {
  const tickets = [];
  try {
    for (const f of fs.readdirSync(ticketsDir)) {
      if (!/\.(ya?ml|json)$/.test(f)) continue;
      const { readYamlMaybe } = require("./fs");
      const t = readYamlMaybe(path.join(ticketsDir, f));
      if (t && t.sprint === sprintId) tickets.push(t);
    }
  } catch {
  }
  const composition = hookPoints.compositionFromTickets(tickets);
  return require("./profile").recordedProfile(sprintId) === "light" ? { ...composition, profile: "light" } : composition;
}

let _telemetry = null;
function telemetry() {
  if (_telemetry) return _telemetry;
  try {
    const da = require("../dispatch-agent");
    _telemetry = {
      recordCompletion: da.recordCompletion,
      makeDispatchId: da.makeDispatchId,
      cmdlineChecksum: da.cmdlineChecksum,
      AGENT_ROOT: da.AGENT_ROOT,
      runContext: da.runContext,
      ok: true,
    };
  } catch (e) {
    _telemetry = { ok: false, error: e.message };
  }
  return _telemetry;
}

function servedFields(agentPlan, served) {
  const fields = {
    requested_model: agentPlan.model || servedModel.UNKNOWN,
    served_model: served.served.join(", ") || servedModel.UNKNOWN,
    served_source: served.source,
  };
  const differs = served.served.some((m) => servedModel.bare(m) !== servedModel.bare(fields.requested_model));
  if (agentPlan.role === pv.HUNTER_ROLE && !servedModel.servedVerified(fields)) fields.served_note = servedModel.servedProblem(fields);
  else if (differs) fields.served_note = `${fields.served_model}, not the pinned ${fields.requested_model}`;
  return fields;
}

function recordAgentDispatch(
  agentPlan,
  sprintId,
  { ok, promptBytes = 0, evidenceBytes, evidenceSha, elapsedMs = 0, via = "epsilon-runtime", verdict, shape = "in-process-agent", packetSha, outputDigest, reviewOutput, served = {} } = {},
) {
  if (typeof ok !== "boolean") {
    return { recorded: false, reason: "refusing to record without a real spawn outcome (ok must be a boolean returned by spawnAgent / derived from real evidence bytes)" };
  }
  const t = telemetry();
  if (!t.ok) return { recorded: false, reason: `telemetry unavailable: ${t.error}` };
  const now = new Date().toISOString();
  const startedAt = elapsedMs > 0 ? new Date(Date.parse(now) - elapsedMs).toISOString() : now;
  const dispatchId = t.makeDispatchId();
  const stdoutBytes = typeof evidenceBytes === "number" ? evidenceBytes : ok ? 1 : 0;
  t.recordCompletion({
    dispatch_id: dispatchId,
    pid: process.pid,
    role: agentPlan.role,
    provider: agentPlan.provider,
    model: agentPlan.model || null,
    started_at: startedAt,
    completed_at: now,
    elapsed_ms: elapsedMs,
    prompt_bytes: promptBytes,
    cmdline_checksum: t.cmdlineChecksum(agentPlan.role, agentPlan.provider, promptBytes),
    exit_code: ok ? 0 : 1,
    stdout_bytes: stdoutBytes,
    stderr_bytes: 0,
    fallback: false,
    ok,
    chain_walk: agentPlan.chain_walk || null,
    shape,
    run_id: mcEnv.readEnv("RUN_ID") || null,
    panel_run_id: mcEnv.readEnv("PANEL_RUN_ID") || null,
    code_sha: (() => { try { return require("../dispatch/git-head").readGitHead(agentRoot()) || null; } catch { return null; } })(),
    phase_id: agentPlan.step,
    sprint_id: sprintId,
    via,
    step: agentPlan.step,
    route: agentPlan.route,
    ...(evidenceSha ? { evidence_sha: evidenceSha } : {}),
    ...(verdict ? { verdict } : {}),
    ...(packetSha ? { packet_sha256: packetSha, output_digest: outputDigest } : {}),
    ...served,
  }, reviewOutput !== undefined ? { reviewOutput } : {});
  return { recorded: true, dispatch_id: dispatchId };
}

const { spawnSync: _spawnSync } = require("child_process");

function agentRoot() {
  const t = telemetry();
  return (t.ok && t.AGENT_ROOT) || path.resolve(__dirname, "..", "..");
}

function passesForRole(role) {
  try {
    return require(path.join(agentRoot(), "scripts", "dispatch", "registry-roles")).passesOf(role);
  } catch {
    return [];
  }
}

const REQ_FILES_BY_STEP = Object.freeze({
  design: ["prd.md", "high-level-stories.md", "inputs.md"],
  build: ["prd.md", "granular-stories.md", "acceptance-criteria.md", "inputs.md", "copy.md"],
  gauntlet: ["acceptance-criteria.md", "granular-stories.md", "qa-plan.md", "redteam-plan.md"],
  release: ["acceptance-criteria.md"],
});

function loadRequirementArtifacts(sprintId, step) {
  const reqDir = path.join(agentRoot(), ".claude", "project", "sprint", "requirements", sprintId);
  const wanted = REQ_FILES_BY_STEP[step] || ["prd.md", "acceptance-criteria.md"];
  const chunks = [];
  for (const f of wanted) {
    try {
      const txt = fs.readFileSync(path.join(reqDir, f), "utf8").trim();
      if (txt) chunks.push(`===== ${f} =====\n${txt}`);
    } catch {
    }
  }
  return { reqDir, chunks };
}

function sanitizePromptValue(v) {
  const s = String(v === undefined || v === null ? "" : v);
  const stripped = s.replace(/[\x00-\x1f\x7f`"]/g, "").slice(0, 400);
  return stripped || "<empty>";
}

function reviewScopeBlock(scope, root = agentRoot()) {
  const all = Array.isArray(scope && scope.files) ? scope.files : [];
  const open = (f) => mayBeOpened(root, f);
  const files = all.filter(open);
  const closed = all.filter((f) => !open(f));
  const listed = (list) => `\`\`\`\n${list.map((f) => JSON.stringify(sanitizePromptValue(f))).join("\n")}\n\`\`\`\n`;
  return (
    `\n\n--- REVIEW SCOPE (package: ${sanitizePromptValue(scope && scope.package)}) ---\n` +
    (files.length
      ? `Focused + Touchpoint files for this review (one JSON-encoded path per line):\n${listed(files)}`
      : "No Focused/Touchpoint files were resolved for this review.\n") +
    (closed.length ? `In scope by name only: not a source or text file of a known kind, named like a secrets file, or it looks like a Kubernetes Secret. Do not open them; say in your result that they were not reviewed:\n${listed(closed)}` : "") +
    "Files outside this list are OUT OF SCOPE for this review; if you notice a concern in an " +
    "out-of-scope file, report it as `scope_escape` with the path — do not review it.\n"
  );
}

function mayBeOpened(root, file) {
  return isShownIn(root, file) && isShown(sanitizePromptValue(file));
}

function builderTrailerSentence(trailer) {
  const lines = require("../checks/change-trailer").exampleLines(trailer || {});
  return ` When you commit, end the message of your newest commit with these three lines (Change, Blast, Risks):${String.fromCharCode(10)}${lines.join(String.fromCharCode(10))}`;
}
function readerReplyText(opts) {
  const parts = [""];
  if (opts.reviewedLine) parts.push(`Begin your reply with this exact line: ${opts.reviewedLine}`);
  if (opts.readerNonce) {
    parts.push(
      "End your reply with ONE json block (a fenced json block) and nothing after it. Its top-level \"verdict\" is pass, warn or fail; " +
      `put "nonce": "${opts.readerNonce}" as a top-level key of that block; list what you found as arrays of strings under "findings" (or "blocking_issues").`,
    );
  }
  return `\n${parts.join("\n")}\n`;
}

const BUILDER_TEST_SENTENCE = "Every change comes with at least one test of the product that runs with node --test (for example test/<name>.test.js).";
const BUILDER_LOOK_SENTENCE = "The source of the look is _requirements/01-design-system/DIRECTION.md: read it before you build a screen and follow it.";
function stepPromptParts(agentPlan, sprintId, opts = {}) {
  const header =
    `Sprint ${sprintId} — lifecycle step "${agentPlan.step}". You are dispatched as role ` +
    `"${agentPlan.role}" (route ${agentPlan.route}). Carry out your ${agentPlan.step}-step ` +
    `responsibility per your role spec and return your result envelope.` +
    (agentPlan.step === "build" && agentPlan.is_builder === true ? ` ${agentPlan.role === "frontend-builder" ? `${BUILDER_LOOK_SENTENCE} ` : ""}${BUILDER_TEST_SENTENCE}${opts.oneBuilder ? " You are the only builder of this sprint: build every unit in it, server side included." : ""}${builderTrailerSentence(opts.trailer)}` : "");
  const { reqDir, chunks } = typeof opts.loadRequirements === "function" ? opts.loadRequirements(sprintId, agentPlan.step) : loadRequirementArtifacts(sprintId, agentPlan.step);
  const body = chunks.length
    ? `\n\n--- SPRINT REQUIREMENT ARTIFACTS (${chunks.length} loaded from ${path.relative(agentRoot(), reqDir)}/) ---\n\n${chunks.join("\n\n")}\n`
    :
      `\n\n[no requirement artifacts at ${path.relative(agentRoot(), reqDir)}/ — dispatching with the step directive ONLY. A real build needs prd.md / granular-stories.md / acceptance-criteria.md authored by the design phase first.]\n`;
  const scope = opts.reviewScope ? reviewScopeBlock(opts.reviewScope) : "";
  return {
    header, body, scope,
    ...(opts.reviewInputs ? { inputs: reviewInputsText(opts.reviewInputs) } : {}),
    ...(opts.reviewedLine || opts.readerNonce ? { reply: readerReplyText(opts) } : {}),
  };
}

function writeStepPrompt(agentPlan, sprintId, opts = {}) {
  const dir = path.join(agentRoot(), ".claude", "runtime", "epsilon-prompts");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sprintId}-${agentPlan.step}-${agentPlan.role}.txt`);
  const { header, body, scope, inputs = "", reply = "" } = stepPromptParts(agentPlan, sprintId, opts);
  fs.writeFileSync(file, header + body + scope + reply + inputs);
  return file;
}

function capturedOutputTail(r, max = 4000) {
  const text = maskKeys(`${(r && r.stdout) || ""}${(r && r.stderr) || ""}`).text;
  return text.length > max ? text.slice(text.length - max) : text;
}

function surfaceStageFailure(stage, f) {
  process.stderr.write(`[epsilon-runtime] gauntlet stage ${stage.stage} (${stage.name}) FAILED${f.failed_cmd ? ` (${f.failed_cmd})` : ""} exit ${f.exit_code}:
${f.output || "(no captured output)"}
`);
}

function interpretSpawn(r, agentPlan, recordedByCli) {
  if (!r || r.error) {
    return { spawned: false, ok: false, recorded: false, route: agentPlan.route, reason: `spawn failed: ${(r && r.error && r.error.message) || "no result"}` };
  }
  const exit = typeof r.status === "number" ? r.status : 1;
  const outBytes = Buffer.byteLength(r.stdout || "");
  const ok = exit === 0 && outBytes > 0;
  const result = reviewResultOf(r.stdout);
  return {
    spawned: true, ok, recorded: recordedByCli, route: agentPlan.route, exit_code: exit, output_bytes: outBytes, reaped: !ok,
    ...claudeOnlyFields(result),
    ...(agentPlan.role === SECURITY_ROLE ? securityRunnerOutcome(r, result, exit) : {}),
  };
}

function oneLine(s, max = 300) {
  const t = String(s).replace(/[\x00-\x1f\x7f]+/g, " ").trim();
  return t.length > max ? t.slice(0, max) + "..." : t;
}

function securityRunnerOutcome(r, result, exit) {
  const verdict = result && typeof result.verdict === "string" ? result.verdict.toLowerCase() : null;
  let reason = null;
  const nextStep = result && typeof result === "object" && typeof result.claude_only_next_step === "string" ? result.claude_only_next_step : "";
  const labs = result && typeof result === "object" && result.claude_only_labs && typeof result.claude_only_labs === "object" ? result.claude_only_labs : null;
  if (result && typeof result === "object") {
    const floor = result.panel && result.panel.floor && result.panel.floor.reason;
    const why = [nextStep, result.error, result.detail, result.claude_only_declined, floor, result.below_bar ? "fewer than two labs completed the review" : null]
      .filter((x) => typeof x === "string" && x);
    reason = `the review runner returned verdict ${JSON.stringify(verdict)}${why.length ? `: ${why.join("; ")}` : ""}`;
  } else {
    let err = null;
    try {
      err = JSON.parse(String(r.stderr || "").trim().split("\n").pop());
    } catch {
      err = null;
    }
    const why = err && typeof err === "object" ? [err.error, err.detail].filter((x) => typeof x === "string" && x) : [];
    reason = why.length ? `the review runner stopped (exit ${exit}): ${why.join(": ")}` : `the review runner exited ${exit} with no result`;
  }
  return {
    review_verdict: verdict,
    review_reason: oneLine(reason, 300 + nextStep.length),
    ...(nextStep ? { claude_only_next_step: oneLine(nextStep, nextStep.length) } : {}),
    ...(labs ? { claude_only_labs: labs } : {}),
  };
}

const RUNNER_ROUTES = new Set([ROUTE.DISPATCH_AGENT, ROUTE.DISPATCH_CLAUDE, ROUTE.CLAUDE_RAW]);
const SECURITY_REVIEW_HELD = "security_review_held";

function securityHoldReason(agentPlan, out) {
  if (!agentPlan || agentPlan.role !== SECURITY_ROLE || !RUNNER_ROUTES.has(agentPlan.route)) return null;
  const verdict = out && typeof out.review_verdict === "string" ? out.review_verdict.trim().toLowerCase() : "";
  // liveness-verified: `out` is not a ledger row. It is what this step's own spawn call returned (spawnAgent, built
  if (out && out.ok === true && (verdict === "pass" || verdict === "warn")) return null;
  if (out && out.ok === true && verdict === "") return "the review runner exited ok but reported no verdict";
  const why = (out && (out.review_reason || out.reason)) || (verdict ? `the review runner returned verdict ${JSON.stringify(verdict)}` : "the review runner did not report a pass");
  const keep = out && typeof out.claude_only_next_step === "string" ? out.claude_only_next_step.length : 0;
  return oneLine(why, 300 + keep);
}

function labsNote(out) {
  const labs = out && out.claude_only_labs && typeof out.claude_only_labs === "object" ? out.claude_only_labs : null;
  if (!labs) return "";
  const lines = ["openai", "antigravity"].map((p) => labs[p]).filter((x) => typeof x === "string" && x);
  return lines.length ? " " + lines.map((l) => oneLine(l, 400)).join(" ") : "";
}

function claudeOnlyDisplay(out) {
  return {
    ...(out && typeof out.claude_only_next_step === "string" && out.claude_only_next_step ? { claude_only_next_step: out.claude_only_next_step } : {}),
    ...(out && out.claude_only_labs && typeof out.claude_only_labs === "object" ? { claude_only_labs: out.claude_only_labs } : {}),
  };
}

function reviewResultOf(stdout) {
  const last = String(stdout || "").trim().split("\n").pop();
  try {
    return JSON.parse(last);
  } catch {
    return null;
  }
}

function claudeOnlyFields(o) {
  return o && o.diversity === securityChoice.CLAUDE_ONLY
    ? { diversity: o.diversity, verdict_text: o.verdict_text, ...(o.claude_only_labs && typeof o.claude_only_labs === "object" ? { claude_only_labs: o.claude_only_labs } : {}) }
    : {};
}

function claudeOnlyNote(dispatched) {
  return (dispatched || [])
    .filter((d) => d && d.diversity === securityChoice.CLAUDE_ONLY)
    .map((d) => ` ${d.role}: ${d.verdict_text}${labsNote(d)}`)
    .join("");
}

const REQUIRES_ORCHESTRATOR = "requires-orchestrator";
const REQUIRES_WORKTREE_REASON = `${REQUIRES_ORCHESTRATOR}: a build role needs an isolated worktree; the conductor starts it with -w`;

function stepOutcome(result, dispatch) {
  if (!dispatch) return "plan_only";
  const list = result && Array.isArray(result.dispatched) ? result.dispatched : null;
  if (!list) return "failed";
  let handedOff = false;
  for (const d of list) {
    if (!d || typeof d !== "object") return "failed";
    if (d.spawned === true) {
      // liveness-verified: `d` is not a ledger row. It is an entry of the step result's own `dispatched` list, copied
      if (d.ok !== true) return "failed";
    } else if (typeof d.reason === "string" && d.reason.startsWith(REQUIRES_ORCHESTRATOR)) {
      handedOff = true;
    } else {
      return "failed";
    }
  }
  return handedOff ? "handed_off" : "dispatched";
}

function spawnAgent(agentPlan, sprintId, opts = {}) {
  const run = opts.run || _spawnSync;
  const root = agentRoot();
  const env = { ...process.env, ...(opts.env || {}) };
  if (!mcEnv.readEnv("RUN_ID", env)) {
    mcEnv.setEnv("RUN_ID", "run-" + Date.now().toString(36) + "-" + crypto.randomBytes(4).toString("hex"), env);
  }
  mcEnv.setEnv("PHASE_ID", agentPlan.step, env);
  mcEnv.setEnv("SPRINT_ID", sprintId, env);
  if (agentPlan.review_passes) mcEnv.setEnv("REVIEW_PASSES", agentPlan.review_passes, env);
  else mcEnv.unsetEnv("REVIEW_PASSES", env);
  if (opts.background === true) mcEnv.setEnv("DISPATCH_BACKGROUND", "1", env);
  const common = {
    encoding: "utf8",
    env,
    maxBuffer: 32 * 1024 * 1024,
  };

  if (agentPlan.route === ROUTE.CLAUDE_AGENT || agentPlan.route === ROUTE.AGENT_TOOL) {
    return { spawned: false, ok: false, recorded: false, route: agentPlan.route, reason: "requires-orchestrator: in-process Claude teammate — dispatched by ε-the-agent / α via the harness Agent tool, not from a node script" };
  }
  if (agentPlan.route === ROUTE.UNRESOLVED) {
    return { spawned: false, ok: false, recorded: false, route: agentPlan.route, reason: "unresolved route (no role-registry row)" };
  }

  const packetsManifest = typeof opts.packetsManifest === "string" && opts.packetsManifest ? opts.packetsManifest : null;
  const multiPass = passesForRole(agentPlan.role).length > 1;
  if (packetsManifest && !(agentPlan.route === ROUTE.DISPATCH_AGENT && multiPass)) {
    return { spawned: false, ok: false, recorded: false, route: agentPlan.route, reason: "a review of several packets runs only through the review runner of a multi-pass role" };
  }
  const promptFile = packetsManifest ? null : opts.promptFile || writeStepPrompt(agentPlan, sprintId, { ...(opts.trailer ? { trailer: opts.trailer } : {}), ...(opts.oneBuilder ? { oneBuilder: true } : {}) });

  if (agentPlan.route === ROUTE.DISPATCH_AGENT) {
    const childBaseMs = foregroundAwareTimeout(opts.timeoutMs || WRAPPER_DEFAULTS["epsilon-agent"], opts);
    env.DISPATCH_BUILDER_TIMEOUT_MS = String(childBaseMs);
    const reviewScript = multiPass ? "scripts/dispatch-review.js" : "scripts/dispatch-agent.js";
    const input = packetsManifest ? ["--packets", packetsManifest] : [promptFile];
    const r = run(process.execPath, [path.join(root, reviewScript), agentPlan.role, ...input], {
      ...common,
      timeout: childBaseMs + PARENT_GRACE_MS,
    });
    return interpretSpawn(r, agentPlan, true);
  }
  if (agentPlan.route === ROUTE.DISPATCH_CLAUDE) {
    if (!opts.worktree) {
      return { spawned: false, ok: false, recorded: false, route: agentPlan.route, reason: REQUIRES_WORKTREE_REASON, prompt_file: promptFile };
    }
    const args = [path.join(root, "scripts/dispatch-claude.js"), agentPlan.role, promptFile, "--worktree", opts.worktree];
    const childBaseMs = foregroundAwareTimeout(opts.timeoutMs || WRAPPER_DEFAULTS["epsilon-claude"], opts);
    env.DISPATCH_BUILDER_TIMEOUT_MS = String(childBaseMs);
    const r = run(process.execPath, args, {
      ...common,
      timeout: childBaseMs + PARENT_GRACE_MS,
    });
    return interpretSpawn(r, agentPlan, true);
  }
  try {
    const { shapeDoor } = require(path.join(root, "scripts/dispatch/dispatch-shape.js"));
    const killThis = /^(report|off|0)$/i.test(String(mcEnv.readEnv("SHAPE_DOOR_EPSILON", env) || ""));
    const door = shapeDoor("subprocess-claude", { kind: "agent", id: agentPlan.role }, env, killThis ? { reportOnlyPin: true } : { enforceDefault: true });
    if (door.mismatch && door.mismatch.mismatch && !door.suppressed) {
      process.stderr.write(
        `[epsilon-runtime] CLAUDE_RAW shape-resolver ${door.action === "refuse" ? "VIOLATION" : "advisory"} (${door.mode}): role '${agentPlan.role}' spawned raw as 'subprocess-claude' but the resolver picks '${door.mismatch.expected}' (${door.mismatch.expectedReason || door.mismatch.reason}).\n`,
      );
    }
    if (door.action === "refuse") {
      return { spawned: false, ok: false, recorded: false, reason: "dispatch_shape_mismatch", expected: door.mismatch.expected, actual: "subprocess-claude", severity: door.mismatch.severity, role: agentPlan.role };
    }
  } catch {
  }
  const bin = env.DISPATCH_CLAUDE_BIN || "claude";
  const binArgs = env.DISPATCH_CLAUDE_BIN_ARGS ? JSON.parse(env.DISPATCH_CLAUDE_BIN_ARGS) : [];
  const prompt = fs.readFileSync(promptFile, "utf8");
  const rawBaseMs = foregroundAwareTimeout(opts.timeoutMs || WRAPPER_DEFAULTS["epsilon-claude"], opts);
  const r = run(bin, [...binArgs, "-p", "--agent", agentPlan.role], { ...common, input: prompt, timeout: rawBaseMs + PARENT_GRACE_MS });
  const out = interpretSpawn(r, agentPlan, false);
  if (out.spawned) {
    recordAgentDispatch(agentPlan, sprintId, { ok: out.ok, promptBytes: Buffer.byteLength(prompt), shape: "subprocess-claude" });
    out.recorded = true;
  }
  return out;
}

function recordInProcessCompletion(agentPlan, sprintId, { evidenceFile, elapsedMs = 0, packetFile, agentId, servedLog } = {}) {
  if (agentPlan.route !== ROUTE.CLAUDE_AGENT && agentPlan.route !== ROUTE.AGENT_TOOL) {
    return {
      recorded: false,
      reason: `record-inprocess is for in-process routes only (CLAUDE_AGENT / AGENT_TOOL); role '${agentPlan.role}' resolves to route '${agentPlan.route}', a CLI/subprocess role — dispatch it via 'node scripts/dispatch-agent.js ${agentPlan.role} <prompt-file>' (or spawnAgent), which capture real subprocess output. NB: design-lead is the common case here — it is a deliberate cross-provider consult lead, not an in-process teammate, so this refusal is correct.${agentPlan.role === "security-reviewer" ? " The Claude security read is role security_claude_hunter: summon it with the Agent tool and record it with `node scripts/sprint/epsilon-runtime.js record-inprocess --sprint <id> --role security_claude_hunter --step gauntlet --evidence <returned-json-file> --packet <the file it read>`." : ""}`,
    };
  }
  if (!evidenceFile || !fs.existsSync(evidenceFile)) {
    return { recorded: false, reason: "refusing to record without the Agent-tool return evidence (--evidence <file>): no spawn behind it" };
  }
  let buf;
  try {
    buf = fs.readFileSync(evidenceFile);
  } catch (e) {
    return { recorded: false, reason: `evidence unreadable: ${e.message}` };
  }
  const isHunter = agentPlan.role === pv.HUNTER_ROLE;
  let packetSha;
  if (isHunter) {
    let pbuf;
    try {
      pbuf = packetFile ? fs.readFileSync(packetFile) : null;
    } catch {
      pbuf = null;
    }
    if (!pbuf || pbuf.length === 0) {
      return { recorded: false, reason: `refusing to record the ${pv.HUNTER_ROLE} without the review packet it ran on (--packet <file>, readable and non-empty)` };
    }
    packetSha = crypto.createHash("sha256").update(pbuf).digest("hex");
  }
  const evidenceBytes = buf.length;
  const evidenceSha = crypto.createHash("sha256").update(buf).digest("hex");
  const ok = evidenceBytes > 0;
  const readerRole = require("../dispatch/reader-verdict").writerReaderRoles().has(agentPlan.role);
  let verdict;
  try {
    if (readerRole) throw new Error("the record writer reads this reader's verdict");
    const parsed = JSON.parse(buf.toString("utf8"));
    const v = parsed && typeof parsed.verdict === "string" ? parsed.verdict.toLowerCase() : null;
    if (v === "pass" || v === "fail" || v === "warn") verdict = v;
  } catch {
  }
  if (isHunter && !verdict) verdict = "error";
  const fields = servedFields(agentPlan, servedModel.servedFor(agentId, buf.toString("utf8"), { role: agentPlan.role, log: servedLog || servedModel.logFile(agentRoot()) }));
  const result = recordAgentDispatch(agentPlan, sprintId, {
    served: fields,
    ok,
    evidenceBytes,
    evidenceSha,
    elapsedMs,
    via: "epsilon-agent",
    verdict,
    ...(readerRole ? { reviewOutput: buf } : {}),
    ...(isHunter ? { packetSha, outputDigest: pv.hunterBindingDigest(packetSha, evidenceSha) } : {}),
  });
  return { ...result, ok, evidence_bytes: evidenceBytes, evidence_sha: evidenceSha, ...fields, model_note: servedModel.modelNote({ ...fields, model: agentPlan.model }) };
}

function defaultVerifyGauntlet(args) {
  try {
    const { verifyGauntlet } = require("../dispatch/gauntlet-verify");
    return verifyGauntlet(args);
  } catch (e) {
    return { ok: false, error: `gauntlet-verify unavailable: ${e.message}` };
  }
}

function defaultBaseGateCheck(cmd, base, root) {
  const fs2 = require("fs");
  const os = require("os");
  let tmp = null;
  try {
    tmp = fs2.mkdtempSync(path.join(os.tmpdir(), "mc-base-gate-"));
  } catch {
    return false;
  }
  try {
    const add = _spawnSync("git", ["-C", root, "worktree", "add", "--detach", "-q", tmp, base], { encoding: "utf8" });
    if (!add || typeof add.status !== "number" || add.status !== 0) return false;
    if (!fs2.existsSync(path.join(tmp, cmd))) return false;
    const r = _spawnSync(process.execPath, [path.join(tmp, cmd)], { encoding: "utf8", cwd: tmp });
    const exit = r && typeof r.status === "number" ? r.status : 1;
    return exit !== 0;
  } catch {
    return false;
  } finally {
    try { _spawnSync("git", ["-C", root, "worktree", "remove", "--force", tmp], { encoding: "utf8" }); } catch { }
    try { fs2.rmSync(tmp, { recursive: true, force: true }); } catch { }
  }
}

function computeSmokeExecution(root, requested, opts = {}) {
  const rt = require("../checks/run-tests");
  const discover = opts.discoverTestFiles || rt.discoverTestFiles;
  const loadQ = opts.loadQuarantine || rt.loadQuarantine;
  const want = [...new Set(requested.map((f) => rt.normalizeFocusedFile(f, root)).filter(Boolean))];
  const discovered = new Set(discover(root));
  const { entries } = loadQ(path.join(root, "tests", "quarantine.json"), root);
  const quarantined = new Set((entries || []).map((e) => e.file));
  const executed_files = want.filter((f) => discovered.has(f) && !quarantined.has(f));
  const not_executable = want.filter((f) => !discovered.has(f) || quarantined.has(f));
  return { executed_files, not_executable };
}

const SECURITY_ROLE = pv.PANEL_ROLE;
const SECURITY_HANDOFF_KIND = "security-hunter-handoff";
const SECURITY_HUNTER_REQUIRED = "security_hunter_required";
const SECURITY_HANDOFF_REFUSED = "security_handoff_refused";

function securityDeclaredPasses(opts = {}) {
  let passes;
  if (typeof opts.passesForRole === "function") passes = opts.passesForRole(SECURITY_ROLE);
  else if (opts.roles) passes = require("../dispatch/registry-roles").registryPassesOf(SECURITY_ROLE, opts.roles);
  else passes = passesForRole(SECURITY_ROLE);
  return Array.isArray(passes) ? passes : [];
}

function securityReviewPasses(secPlan, opts = {}) {
  const passes = securityDeclaredPasses(opts);
  if (secPlan && secPlan.review_passes === "primary") {
    const primary = passes.filter((p) => p && p.key === "primary");
    if (primary.length) return primary;
  }
  return passes;
}

const isHunterPass = (p) => !!p && p.route === "in-process" && p.provider === "claude";

const SIGNIN_PROBE =
  "require(process.argv[1]).checkSignedIn().then((r)=>process.stdout.write(JSON.stringify(r)),()=>process.stdout.write('{}'))";
function checkSignedInSync() {
  const unknown = { claude: null, openai: null, antigravity: null };
  try {
    const r = _spawnSync(process.execPath, ["-e", SIGNIN_PROBE, path.join(__dirname, "..", "dispatch", "security-choice.js")], {
      encoding: "utf8",
      timeout: 120000,
      env: process.env,
    });
    const parsed = JSON.parse(String((r && r.stdout) || "").trim() || "{}");
    const out = {};
    for (const k of Object.keys(unknown)) out[k] = parsed && typeof parsed[k] === "boolean" ? parsed[k] : null;
    return out;
  } catch {
    return unknown;
  }
}

function securityNeedsHunter(secPlan, opts = {}) {
  if (!secPlan || secPlan.route !== ROUTE.DISPATCH_AGENT) return false;
  if (securityReviewPasses(secPlan, opts).some(isHunterPass)) return true;
  if (securityDeclaredPasses(opts).length < 2) return false;
  const optIn = typeof opts.claudeOnlyOptIn === "function" ? opts.claudeOnlyOptIn() : securityChoice.claudeOnlyOptIn();
  if (optIn !== true) return false;
  const s = typeof opts.checkSignedIn === "function" ? opts.checkSignedIn() : checkSignedInSync();
  return !!s && s.openai === false && s.antigravity === false;
}

function settingOffNote(opts = {}) {
  try {
    const optIn = typeof opts.claudeOnlyOptIn === "function" ? opts.claudeOnlyOptIn() : securityChoice.claudeOnlyOptIn();
    return optIn === true ? "" : ` ${claudeOnlyText.SETTING_OFF}`;
  } catch {
    return "";
  }
}

function mintPanelRunId() {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
  let tail = "";
  for (const b of crypto.randomBytes(8)) tail += alphabet[b % 36];
  return `panel-${Date.now().toString(36)}-${tail}`;
}
const PANEL_RUN_ID_RE = /^panel-[0-9a-z]+-[0-9a-z]{8}$/;

const sha256Hex = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

const posixQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
const PLAIN_ARG_RE = /^[A-Za-z0-9_.,:=+-]+$/;
const RECORD_PATH_FLAGS = new Set(["--evidence", "--packet"]);
function commandLine(argv, quote) {
  return argv
    .map((a, i) => {
      if (i === 0) return a;
      const isPath = i === 1 || RECORD_PATH_FLAGS.has(argv[i - 1]);
      return !isPath && PLAIN_ARG_RE.test(a) ? a : quote(a);
    })
    .join(" ");
}
function buildRecordCommand(dir, sprintId, panelRunId, files = null) {
  const evidenceFile = files ? files.evidenceFile : path.join(dir, HANDOFF_HUNTER_RETURN);
  const packetFile = files ? files.packetFile : path.join(dir, HANDOFF_PACKET_COPY);
  const argv = [
    "node", __filename, "record-inprocess",
    "--sprint", sprintId, "--role", pv.HUNTER_ROLE, "--step", "gauntlet",
    "--evidence", evidenceFile, "--packet", packetFile,
    "--agent-id", servedModel.ID_PLACEHOLDER,
  ];
  const env = { MC_PANEL_RUN_ID: panelRunId };
  return {
    env,
    argv,
    line: `MC_PANEL_RUN_ID=${posixQuote(panelRunId)} ${commandLine(argv, posixQuote)}`,
    line_powershell: `$env:MC_PANEL_RUN_ID=${psQuote(panelRunId)}; ${commandLine(argv, psQuote)}; Remove-Item Env:MC_PANEL_RUN_ID`,
    evidence_file: evidenceFile,
  };
}

const HANDOFF_FILE = "handoff.json";
const HANDOFF_PACKET_COPY = "packet.snapshot.txt";
const HANDOFF_HUNTER_RETURN = "hunter-return.json";
const CODE_SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const safeSprintId = (sprintId) => String(sprintId).replace(/[^A-Za-z0-9._-]/g, "_");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function handoffBase(opts = {}) {
  return opts.handoffDir || path.join(agentRoot(), ".claude", "runtime", "epsilon-handoffs");
}

function readTreeState(opts = {}) {
  const root = agentRoot();
  if (typeof opts.readTreeState === "function") return opts.readTreeState(root) || {};
  return readTreeStateAt(root);
}

function readTreeStateAt(root) {
  let codeSha = null;
  try {
    codeSha = require("../dispatch/git-head").readGitHead(root) || null;
  } catch {
    codeSha = null;
  }
  let clean = null;
  let changed = [];
  try {
    const r = _spawnSync("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8", timeout: 60000 });
    if (r && !r.error && r.status === 0 && typeof r.stdout === "string") {
      clean = r.stdout.trim() === "";
      changed = r.stdout.split(/\r?\n/).filter((l) => l.trim() !== "").slice(0, 10).map((l) => l.slice(3).trim());
    }
  } catch {
    clean = null;
  }
  return { code_sha: codeSha, clean, changed };
}

function treeRefusal(tree, codeSha) {
  if (!tree || typeof tree.code_sha !== "string" || !CODE_SHA_RE.test(tree.code_sha)) {
    return "the checked-out commit could not be read, so a hunter review cannot be bound to the code";
  }
  if (codeSha !== null && tree.code_sha !== codeSha) {
    return `the checked-out commit is ${tree.code_sha}, not ${codeSha}, the commit the hand-off was written on; run the gauntlet step again without the hand-off to get a new one, and summon the hunter on that`;
  }
  if (tree.clean !== true) {
    const paths = tree.clean === false && Array.isArray(tree.changed) ? tree.changed.filter((x) => typeof x === "string" && x) : [];
    if (codeSha !== null && paths.length) {
      return `These files changed after the security review was handed off: ${paths.join(", ")}. Undo them and run the same command again. If you meant the change, commit it and resume without --security-handoff to get a new hand-off.`;
    }
    return `the checkout ${tree.clean === false ? "has uncommitted or untracked changes" : "could not be checked for uncommitted changes"}, so a hunter review cannot be bound to the code; commit the changes, then run the gauntlet step again${codeSha !== null ? " without the hand-off" : ""}`;
  }
  return null;
}

function writeSecurityPrompt(agentPlan, sprintId, decision, rosterEntry, opts = {}) {
  return writeStepPrompt(agentPlan, sprintId, {
    reviewScope: { package: decision.package, files: rosterEntry ? rosterEntry.files : [] },
    loadRequirements: opts.loadRequirements,
  });
}

const SECURITY_PACKETS_HANDOFF_KIND = "security-hunter-handoff-packets";
const rp = require("../dispatch/review-packets");
const SECURITY_PACKET_READS = "read requirements and paths, not the diff";

function securityPacketParts(agentPlan, sprintId, decision, rosterEntry, opts = {}) {
  const p = stepPromptParts(agentPlan, sprintId, {
    reviewScope: { package: decision.package, files: rosterEntry ? rosterEntry.files : [] },
    loadRequirements: opts.loadRequirements,
  });
  return { header: p.header + p.scope, change: p.body, kind: "text", text: p.header + p.body + p.scope };
}

function securityPacketFits(parts) {
  return rp.packetCost(parts.text) <= rp.PACKET_COST_MAX;
}

const packetNo = (i, n) => String(i).padStart(Math.max(2, String(n).length), "0");

function writeSecurityPacketsHandoff(parts, sprintId, opts = {}, tree = {}) {
  const dir = path.join(handoffBase(opts), `${safeSprintId(sprintId)}-gauntlet-security-${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`);
  const set = rp.writePacketSet(dir, { header: parts.header, change: parts.change, kind: "text" });
  if (!set.ok) throw new Error(set.reason);
  const n = set.manifest.packets.length;
  if (n < 2 || n > pv.MAX_PANEL_PACKETS) {
    throw new Error(`the security packet splits into ${n} packet(s); a hand-off of several packets holds 2 to ${pv.MAX_PANEL_PACKETS}`);
  }
  const panelRunId = mintPanelRunId();
  const packets = set.manifest.packets.map((p) => ({
    index: p.index,
    file: path.join(dir, p.file),
    packet_sha256: p.sha256,
    evidence_file: path.join(dir, `hunter-return-${packetNo(p.index, n)}.json`),
  }));
  const recordCommands = packets.map((p) => buildRecordCommand(dir, sprintId, panelRunId, { packetFile: p.file, evidenceFile: p.evidence_file }));
  const handoff = {
    kind: SECURITY_PACKETS_HANDOFF_KIND,
    role: SECURITY_ROLE,
    sprint_id: sprintId,
    reads: SECURITY_PACKET_READS,
    packets_file: set.packetsFile,
    packets,
    packets_digest: set.manifest.packets_digest,
    change_sha256: set.manifest.change_sha256,
    panel_run_id: panelRunId,
    created_at: new Date().toISOString(),
    code_sha: tree.code_sha,
    tree_clean: tree.clean === true,
    record_commands: recordCommands,
  };
  const file = path.join(dir, HANDOFF_FILE);
  fs.writeFileSync(file, JSON.stringify(handoff, null, 2) + "\n", { flag: "wx" });
  return { file, dir, packets_file: set.packetsFile, packets, packets_digest: handoff.packets_digest, panel_run_id: panelRunId, record_commands: recordCommands };
}

function writeSecurityHandoff(promptFile, sprintId, opts = {}, tree = {}) {
  const dir = path.join(handoffBase(opts), `${safeSprintId(sprintId)}-gauntlet-security-${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`);
  fs.mkdirSync(dir, { recursive: true });
  const bytes = fs.readFileSync(promptFile);
  const packetFile = path.join(dir, HANDOFF_PACKET_COPY);
  fs.writeFileSync(packetFile, bytes, { flag: "wx", mode: 0o444 });
  const packetSha = sha256Hex(bytes);
  const panelRunId = mintPanelRunId();
  const recordCommand = buildRecordCommand(dir, sprintId, panelRunId);
  const handoff = {
    kind: SECURITY_HANDOFF_KIND,
    role: SECURITY_ROLE,
    sprint_id: sprintId,
    packet_file: packetFile,
    packet_sha256: packetSha,
    panel_run_id: panelRunId,
    created_at: new Date().toISOString(),
    code_sha: tree.code_sha,
    tree_clean: tree.clean === true,
    record_command: recordCommand,
  };
  const file = path.join(dir, HANDOFF_FILE);
  fs.writeFileSync(file, JSON.stringify(handoff, null, 2) + "\n", { flag: "wx" });
  return { file, dir, packet_file: packetFile, packet_sha256: packetSha, panel_run_id: panelRunId, record_command: recordCommand };
}

const HANDOFF_KEYS = ["kind", "role", "sprint_id", "packet_file", "packet_sha256", "panel_run_id", "created_at", "code_sha", "tree_clean", "record_command"];
const PACKETS_HANDOFF_KEYS = [
  "kind", "role", "sprint_id", "reads", "packets_file", "packets", "packets_digest", "change_sha256", "panel_run_id", "created_at",
  "code_sha", "tree_clean", "record_commands",
];
const HANDOFF_PACKET_KEYS = ["index", "file", "packet_sha256", "evidence_file"];
const RECORD_COMMAND_KEYS = ["env", "argv", "line", "line_powershell", "evidence_file"];
const sameKeys = (o, keys) => !!o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).sort().join("\n") === keys.slice().sort().join("\n");
function canonicalPath(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    try {
      return path.join(fs.realpathSync.native(path.dirname(p)), path.basename(p));
    } catch {
      return null;
    }
  }
}
const samePath = (a, b) => typeof a === "string" && typeof b === "string" && canonicalPath(a) !== null && canonicalPath(a) === canonicalPath(b);

function loadSecurityHandoff(file, sprintId, opts = {}) {
  const no = (reason) => ({ ok: false, reason });
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    return no(`the security hand-off ${file} cannot be read (${e.code || e.message})`);
  }
  const base = canonicalPath(handoffBase(opts));
  const real = canonicalPath(file);
  const dir = real ? path.dirname(real) : null;
  if (!base || !real || path.basename(real) !== HANDOFF_FILE || path.dirname(dir) !== base) {
    return no(`${file} is not a ${HANDOFF_FILE} in its own folder under the hand-off folder ${handoffBase(opts)}; use the file the gauntlet step wrote`);
  }
  let h;
  try {
    h = JSON.parse(raw.replace(/^﻿/, ""));
  } catch (e) {
    return no(`the security hand-off ${file} cannot be read as JSON (${e.message})`);
  }
  if (!h || typeof h !== "object" || Array.isArray(h) || (h.kind !== SECURITY_HANDOFF_KIND && h.kind !== SECURITY_PACKETS_HANDOFF_KIND) || h.role !== SECURITY_ROLE) {
    return no(`${file} is not a security hand-off written by this step`);
  }
  if (typeof h.sprint_id !== "string" || h.sprint_id !== sprintId) {
    return no(`the security hand-off belongs to sprint ${JSON.stringify(h.sprint_id)}, not ${sprintId}; run the gauntlet step without it to get one for this sprint`);
  }
  if (!new RegExp(`^${escapeRe(safeSprintId(sprintId))}-gauntlet-security-[0-9a-z]+-[0-9a-f]{8}$`).test(path.basename(dir))) {
    return no(`the security hand-off's folder ${path.basename(dir)} is not a hand-off folder of sprint ${sprintId}`);
  }
  const keys = h.kind === SECURITY_PACKETS_HANDOFF_KIND ? PACKETS_HANDOFF_KEYS : HANDOFF_KEYS;
  if (!sameKeys(h, keys)) {
    const extra = Object.keys(h).filter((k) => !keys.includes(k));
    const missing = keys.filter((k) => !(k in h));
    return no(`the security hand-off does not hold exactly the fields the step writes (${[...missing.map((k) => `missing ${k}`), ...extra.map((k) => `unexpected ${JSON.stringify(k)}`)].join(", ")})`);
  }
  const severalPackets = h.kind === SECURITY_PACKETS_HANDOFF_KIND;
  if (!severalPackets && (typeof h.packet_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(h.packet_sha256))) return no("the security hand-off names no valid packet digest");
  if (typeof h.panel_run_id !== "string" || !PANEL_RUN_ID_RE.test(h.panel_run_id)) return no("the security hand-off names no valid panel run id");
  const created = typeof h.created_at === "string" ? Date.parse(h.created_at) : NaN;
  if (!Number.isFinite(created) || new Date(created).toISOString() !== h.created_at || created > Date.now() + 5 * 60 * 1000) {
    return no("the security hand-off names no valid creation time");
  }
  if (typeof h.code_sha !== "string" || !CODE_SHA_RE.test(h.code_sha)) return no("the security hand-off names no valid commit");
  if (h.tree_clean !== true) return no("the security hand-off was written on a checkout with uncommitted changes; commit them and run the gauntlet step again without the hand-off");
  if (severalPackets) return loadPacketsHandoff(h, dir, sprintId);
  const packetFile = path.join(dir, HANDOFF_PACKET_COPY);
  if (!samePath(h.packet_file, packetFile)) return no(`the security hand-off's packet copy is not the ${HANDOFF_PACKET_COPY} in its own folder`);
  if (!recordCommandIs(h.record_command, buildRecordCommand(dir, sprintId, h.panel_run_id), h.panel_run_id)) {
    return no("the security hand-off's record command is not the one the step writes for this hand-off");
  }
  let bytes;
  try {
    bytes = fs.readFileSync(packetFile);
  } catch {
    return no(`the read-only packet copy ${packetFile} of the hand-off is missing`);
  }
  if (sha256Hex(bytes) !== h.packet_sha256) return no("the read-only packet copy no longer matches the digest in the hand-off");
  return { ok: true, handoff: { ...h, packet_file: packetFile } };
}

function recordCommandIs(rc, want, panelRunId) {
  const argvOk =
    sameKeys(rc, RECORD_COMMAND_KEYS) && Array.isArray(rc.argv) && rc.argv.length === want.argv.length &&
    rc.argv.every((a, i) => typeof a === "string" && (want.argv[i] === a || ((i === 1 || RECORD_PATH_FLAGS.has(want.argv[i - 1])) && samePath(a, want.argv[i]))));
  const envOk = argvOk && sameKeys(rc.env, ["MC_PANEL_RUN_ID"]) && rc.env.MC_PANEL_RUN_ID === panelRunId;
  const linesOk = envOk && rc.line === `MC_PANEL_RUN_ID=${posixQuote(panelRunId)} ${commandLine(rc.argv, posixQuote)}` &&
    rc.line_powershell === `$env:MC_PANEL_RUN_ID=${psQuote(panelRunId)}; ${commandLine(rc.argv, psQuote)}; Remove-Item Env:MC_PANEL_RUN_ID`;
  return !!linesOk && samePath(rc.evidence_file, want.evidence_file);
}

function loadPacketsHandoff(h, dir, sprintId) {
  const no = (reason) => ({ ok: false, reason });
  if (h.reads !== SECURITY_PACKET_READS) return no(`the security hand-off does not say what the labs read ("${SECURITY_PACKET_READS}")`);
  const list = h.packets;
  if (!Array.isArray(list) || list.length < 2 || list.length > pv.MAX_PANEL_PACKETS) {
    return no(`the security hand-off does not list 2 to ${pv.MAX_PANEL_PACKETS} packets`);
  }
  const n = list.length;
  const packets = [];
  for (const [i, p] of list.entries()) {
    const which = `packet ${i + 1} of ${n}`;
    if (!sameKeys(p, HANDOFF_PACKET_KEYS) || p.index !== i + 1) return no(`the security hand-off's ${which} is not exactly { index, file, packet_sha256, evidence_file } in its place`);
    if (typeof p.packet_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(p.packet_sha256)) return no(`the security hand-off's ${which} names no valid packet digest`);
    const file = path.join(dir, `packet-${packetNo(i + 1, n)}.txt`);
    const evidence = path.join(dir, `hunter-return-${packetNo(i + 1, n)}.json`);
    if (!samePath(p.file, file) || !samePath(p.evidence_file, evidence)) return no(`the security hand-off's ${which} does not name its own files in the hand-off's folder`);
    let bytes;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      return no(`the read-only copy of ${which} of the hand-off is missing`);
    }
    if (sha256Hex(bytes) !== p.packet_sha256) return no(`the read-only copy of ${which} no longer matches the digest in the hand-off`);
    packets.push({ index: i + 1, file, packet_sha256: p.packet_sha256, evidence_file: evidence });
  }
  const digests = packets.map((p) => p.packet_sha256);
  if (new Set(digests).size !== n) return no("the security hand-off names one packet digest for two packets");
  if (h.packets_digest !== rp.packetsDigest(digests)) return no("the security hand-off's list digest is not the digest of its packets");
  if (typeof h.change_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(h.change_sha256)) return no("the security hand-off names no valid digest of the change");
  const packetsFile = path.join(dir, "packets.json");
  if (!samePath(h.packets_file, packetsFile)) return no("the security hand-off's packet set is not the packets.json in its own folder");
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(packetsFile, "utf8"));
  } catch {
    return no("the packet set of the security hand-off cannot be read");
  }
  const wantManifest = {
    kind: rp.PACKET_SET_KIND, change_kind: "text", header_file: "header.txt", change_file: "change.txt", change_sha256: h.change_sha256,
    packets: packets.map((p) => ({ index: p.index, file: path.basename(p.file), sha256: p.packet_sha256 })), packets_digest: h.packets_digest,
  };
  if (JSON.stringify(manifest) !== JSON.stringify(wantManifest)) return no("the packet set of the security hand-off is not the one the step wrote for these packets");
  let changeBytes;
  try {
    changeBytes = fs.readFileSync(path.join(dir, "change.txt"));
  } catch {
    return no("the change of the security hand-off's packet set is missing");
  }
  if (sha256Hex(changeBytes) !== h.change_sha256) return no("the change of the security hand-off's packet set no longer matches its digest");
  const rcs = h.record_commands;
  if (!Array.isArray(rcs) || rcs.length !== n) return no("the security hand-off does not hold one record command per packet");
  for (const [i, p] of packets.entries()) {
    const want = buildRecordCommand(dir, sprintId, h.panel_run_id, { packetFile: p.file, evidenceFile: p.evidence_file });
    if (!recordCommandIs(rcs[i], want, h.panel_run_id)) {
      return no(`the security hand-off's record command of packet ${i + 1} of ${n} is not the one the step writes for that packet`);
    }
  }
  return { ok: true, handoff: { ...h, packets_file: packetsFile, packets } };
}

function defaultReadPanelLedger(sprintId, panelRunId) {
  try {
    return require("../checks/cert-attest").readLedgerRecords(sprintId, panelRunId) || [];
  } catch {
    return [];
  }
}

const HUNTER_AGE_MARGIN_MS = 5 * 60 * 1000;

function checkSecurityHandoffDispatch(promptFile, handoff, sprintId, opts = {}) {
  const no = (reason) => ({ ok: false, reason });
  let sha;
  try {
    sha = sha256Hex(fs.readFileSync(promptFile));
  } catch (e) {
    return no(`the security packet could not be read (${e.code || e.message})`);
  }
  if (sha !== handoff.packet_sha256) {
    return no("the security packet changed since the Claude hunter reviewed it; run the gauntlet step without the hand-off to get a new one, and summon the hunter on that");
  }
  const tree = treeRefusal(readTreeState(opts), handoff.code_sha);
  if (tree !== null) return no(tree);
  const verify = typeof opts.verifyRecord === "function" ? opts.verifyRecord : require("../dispatch/attest-signing").verifyRecord;
  const read = typeof opts.readLedger === "function" ? opts.readLedger : defaultReadPanelLedger;
  const records = read(sprintId, handoff.panel_run_id) || [];
  const ofRun = records.filter((r) => pv.isHunterRecord(r) && r.panel_run_id === handoff.panel_run_id && r.sprint_id === sprintId);
  if (!ofRun.length) {
    return no(`no Claude hunter record exists for panel run ${handoff.panel_run_id}; summon the hunter on ${handoff.packet_file} and record it with the command in the hand-off`);
  }
  const signed = ofRun.filter((r) => verify(r) === true);
  if (!signed.length) return no(`the Claude hunter record of panel run ${handoff.panel_run_id} is not signed, so it cannot carry the Claude lane`);
  const bound = signed.filter((r) => pv.hunterPacketBound(r, handoff.packet_sha256));
  if (!bound.length) {
    return no(`the signed Claude hunter record of panel run ${handoff.panel_run_id} is not bound to the packet in the hand-off`);
  }
  const onCommit = bound.filter((r) => r.code_sha === handoff.code_sha);
  if (!onCommit.length) {
    return no(`the signed Claude hunter record of panel run ${handoff.panel_run_id} was made on commit ${JSON.stringify(bound[0].code_sha)}, not ${handoff.code_sha}, the commit the hand-off was written on`);
  }
  const maxAgeMs = pv.HUNTER_WINDOW_MS - HUNTER_AGE_MARGIN_MS;
  const verified = onCommit.filter(servedModel.servedVerified);
  if (!verified.length) {
    return no(`${servedModel.servedProblem(onCommit[0])}: the Claude hunter record of panel run ${handoff.panel_run_id} does not show a Claude model that may give this review; run the Claude review again in a fresh session and record it with --agent-id`);
  }
  const fresh = verified.filter((r) => {
    const t = Date.parse(r.completed_at || "");
    return Number.isFinite(t) && Date.now() - t <= maxAgeMs;
  });
  if (!fresh.length) {
    return no(`the Claude hunter record of panel run ${handoff.panel_run_id} is older than the ${Math.round(maxAgeMs / 60000)} minutes the review runner can still count it; run the gauntlet step again without the hand-off to get a new one, and summon the hunter on that`);
  }
  return { ok: true, reason: null };
}

function checkSecurityPacketsDispatch(parts, handoff, sprintId, opts = {}) {
  const no = (reason) => ({ ok: false, reason });
  const n = handoff.packets.length;
  const split = rp.splitReviewPacket({ header: parts.header, change: parts.change, kind: "text" });
  const changed = "the security packet changed since the Claude hunters reviewed it; run the gauntlet step without the hand-off to get a new one, and summon the hunters on that";
  if (!split.ok) return no(`${changed} (it no longer splits: ${split.reason})`);
  if (split.packets.length !== n) return no(`${changed} (it now splits into ${split.packets.length} packets, not ${n})`);
  for (const [i, text] of split.packets.entries()) {
    if (sha256Hex(Buffer.from(text, "utf8")) !== handoff.packets[i].packet_sha256) return no(`${changed} (packet ${i + 1} of ${n} is not the one in the hand-off)`);
  }
  if (sha256Hex(Buffer.from(parts.change, "utf8")) !== handoff.change_sha256) return no(`${changed} (its change is not the one in the hand-off)`);
  const tree = treeRefusal(readTreeState(opts), handoff.code_sha);
  if (tree !== null) return no(tree);
  const verify = typeof opts.verifyRecord === "function" ? opts.verifyRecord : require("../dispatch/attest-signing").verifyRecord;
  const read = typeof opts.readLedger === "function" ? opts.readLedger : defaultReadPanelLedger;
  const records = read(sprintId, handoff.panel_run_id) || [];
  const ofRun = records.filter((r) => pv.isHunterRecord(r) && r.panel_run_id === handoff.panel_run_id && r.sprint_id === sprintId);
  const maxAgeMs = pv.HUNTER_WINDOW_MS - HUNTER_AGE_MARGIN_MS;
  for (const p of handoff.packets) {
    const which = `packet ${p.index} of ${n}`;
    const summon = `summon the hunter on ${p.file} and record it with its command in the hand-off`;
    const bound = ofRun.filter((r) => pv.hunterPacketBound(r, p.packet_sha256));
    if (!bound.length) return no(`${which}: no Claude hunter record of panel run ${handoff.panel_run_id} is bound to it; ${summon}`);
    const signed = bound.filter((r) => verify(r) === true);
    if (!signed.length) return no(`${which}: the Claude hunter record bound to it is not signed, so it cannot carry the Claude lane; ${summon}`);
    const onCommit = signed.filter((r) => r.code_sha === handoff.code_sha);
    if (!onCommit.length) {
      return no(`${which}: the signed Claude hunter record bound to it was made on commit ${JSON.stringify(signed[0].code_sha)}, not ${handoff.code_sha}, the commit the hand-off was written on`);
    }
    const verified = onCommit.filter(servedModel.servedVerified);
    if (!verified.length) {
      return no(`${which}: ${servedModel.servedProblem(onCommit[0])}: its Claude hunter record does not show a Claude model that may give this review; run the Claude review again in a fresh session and record it with --agent-id`);
    }
    const fresh = verified.filter((r) => {
      const t = Date.parse(r.completed_at || "");
      return Number.isFinite(t) && Date.now() - t <= maxAgeMs;
    });
    if (!fresh.length) {
      return no(`${which}: its Claude hunter record is older than the ${Math.round(maxAgeMs / 60000)} minutes the review runner can still count it; run the gauntlet step again without the hand-off to get a new one, and summon the hunters on that`);
    }
  }
  return { ok: true, reason: null };
}

function checkHandoffForStep(sec, sprintId, decision, secEntry, handoff, opts) {
  if (handoff.kind === SECURITY_PACKETS_HANDOFF_KIND) {
    return checkSecurityPacketsDispatch(securityPacketParts(sec, sprintId, decision, secEntry, opts), handoff, sprintId, opts);
  }
  return checkSecurityHandoffDispatch(writeSecurityPrompt(sec, sprintId, decision, secEntry, opts), handoff, sprintId, opts);
}

const REVIEW_INPUTS_TOO_LARGE = "review_inputs_too_large";
const GEMINI_ROUTE_PROVIDER = "antigravity";
const GIT_TIMEOUT_MS = 60 * 1000;
const AUDIT_TIMEOUT_MS = 120 * 1000;
const COMMAND_MAX_BUFFER = 256 * 1024 * 1024;
const COMMIT_ID_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const NO_DIFF_REASON = "the gauntlet decision names no base and head";

function boundedCommand(run, bin, args, root, timeout, encoding = "utf8") {
  let r;
  try {
    r = run(bin, args, { cwd: root, encoding, timeout, maxBuffer: COMMAND_MAX_BUFFER, windowsHide: true });
  } catch (e) {
    r = { error: e };
  }
  const exit = r && typeof r.status === "number" ? r.status : null;
  let failed = null;
  if (r && r.error) failed = r.error.code === "ETIMEDOUT" ? `timed out after ${timeout / 1000}s` : `did not run (${r.error.code || r.error.message})`;
  else if (exit === null) failed = r && r.signal ? `stopped by ${r.signal}` : "returned no exit code";
  return { exit, stdout: String((r && r.stdout) || ""), stderr: String((r && r.stderr) || ""), failed };
}

function factSection(label, c) {
  const outcome = c.failed ? `FAILED: ${c.failed}` : `exit code: ${c.exit}`;
  const errors = (c.failed || c.exit !== 0) && c.stderr ? `\nstderr:\n${c.stderr}` : "";
  const text = `===== ${label} =====\n${outcome}\n${c.stdout}${errors}`;
  return text.endsWith("\n") ? text : `${text}\n`;
}

function npmCommand(args) {
  const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  return fs.existsSync(cli) ? [process.execPath, [cli, ...args]] : ["npm", args];
}

function testResultText(entries) {
  const head = "The conductor's own record of the test and mechanical stages that ran before the reviewers.\n";
  if (!entries.length) return `${head}\nNo test or mechanical stage ran before the reviewers in this step.\n`;
  return head + entries.map((e) => {
    const title = `\n===== stage ${e.stage} (${e.name}) =====\n`;
    if (e.skipped) return `${title}skipped: ${e.skipped}\n`;
    return `${title}command: ${e.command}\nexit code: ${e.exit}\n${e.note ? `note: ${e.note}\n` : ""}output (tail):\n${e.output || "(no captured output)"}\n`;
  }).join("");
}

function writeReviewInputs({ sprintId, gauntletRunId, decision, testLog, run, root, opts = {} }) {
  const base = opts.reviewInputsDir || path.join(root, ".claude", "runtime", "epsilon-review-inputs");
  const dir = path.resolve(base, `${sprintId}-${gauntletRunId}`);
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args) => boundedCommand(run, "git", args, root, GIT_TIMEOUT_MS);
  const firstLine = (c) => (!c.failed && c.exit === 0 ? c.stdout.trim().split("\n")[0].trim() : "");
  const revision = (v) => (typeof v === "string" && v && !v.startsWith("-") ? v : null);
  const commitId = (rev) => (COMMIT_ID_RE.test(rev) ? rev : firstLine(git("rev-parse", "--verify", `${rev}^{commit}`)) || rev);

  const from = revision(decision && decision.base);
  const to = revision(decision && decision.head);
  const branchName = firstLine(git("rev-parse", "--abbrev-ref", "HEAD"));

  let diff = null;
  let diffFile = null;
  if (from && to) {
    const made = makeReviewDiff({ base: from, head: to, git: (args, encoding) => boundedCommand(run, "git", args, root, GIT_TIMEOUT_MS, encoding) });
    diff = made.ok ? made.text : made.error;
    diffFile = path.join(dir, "diff.txt");
    fs.writeFileSync(diffFile, diff);
  }

  const tests = maskKeys(testResultText(testLog)).text;
  const testFile = path.join(dir, "tests.txt");
  fs.writeFileSync(testFile, tests);

  const sections = [
    factSection("git worktree list", git("worktree", "list")),
    factSection("git ls-files", git("ls-files")),
  ];
  if (fs.existsSync(path.join(root, "package-lock.json"))) {
    const [bin, args] = npmCommand(["audit", "--json"]);
    sections.push(factSection("npm audit --json", boundedCommand(run, bin, args, root, AUDIT_TIMEOUT_MS)));
  }
  const facts = sections.join("\n");
  const factsFile = path.join(dir, "facts.txt");
  fs.writeFileSync(factsFile, facts);

  return {
    root,
    branch: branchName === "HEAD" ? "detached" : branchName || "unknown",
    head: to ? commitId(to) : firstLine(git("rev-parse", "HEAD")) || "unknown",
    base: from ? commitId(from) : "none",
    diffFile,
    diffMissing: NO_DIFF_REASON,
    testFile,
    factsFile,
    inline: { diff: diff === null ? `none (${NO_DIFF_REASON})` : diff, tests, facts },
  };
}

const INPROCESS_READERS_NOT_RECORDED = "inprocess_readers_not_recorded";
const INPROCESS_READER_VERDICT_HELD = "inprocess_reader_verdict_held";
const READERS_CLAUDE_ONLY_LABEL = "Passed on the conductor's saved copy of Claude reviewers' replies; the record binds the verdict to those bytes but cannot show the reviewer wrote them; no second lab read these readers' part of the review.";
const READERS_WAIT_DEFAULT_MINUTES = 30;
const READERS_POLL_MS = 10000;

function readerModelNotes(rows) {
  return rows
    .filter((r) => servedModel.hasServedFields(r.record))
    .map((r) => [r.role, servedModel.modelNote(r.record)])
    .filter(([, note]) => !/^ran on [^,]+$/.test(note))
    .map(([role, note]) => ` ${role}: ${note}.`)
    .join("");
}

function readersWaitMs(opts) {
  if (Number.isFinite(opts.readersWaitMs) && opts.readersWaitMs >= 0) return opts.readersWaitMs;
  const m = Number(mcEnv.readEnv("INPROCESS_READERS_WAIT_MINUTES"));
  return (Number.isFinite(m) && m > 0 ? m : READERS_WAIT_DEFAULT_MINUTES) * 60000;
}

function sleepBlocking(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));
}

function reviewedLine(sprintId, decision) {
  return `REVIEWED ${sprintId} ${(decision && decision.base) || ""}..${(decision && decision.head) || ""}`;
}

function writeReadersRequest(collected, sprintId, gauntletRunId, opts) {
  const base = handoffBase(opts);
  const stem = `${safeSprintId(sprintId)}-gauntlet-readers-${gauntletRunId}`;
  const dir = path.join(base, stem);
  fs.mkdirSync(dir, { recursive: true });
  const createdMs = Date.now();
  const readers = collected.map((c) => {
    const evidenceFile = path.join(dir, `${safeSprintId(c.role)}.reply.txt`);
    const line = [
      "node", __filename, "record-inprocess", "--sprint", sprintId, "--role", c.role, "--step", "gauntlet",
      "--gauntlet-run", gauntletRunId, "--evidence", evidenceFile, "--agent-id", servedModel.ID_PLACEHOLDER,
    ].map((x) => (/^[A-Za-z0-9_.\/:\\=@%+,-]+$/.test(x) ? x : JSON.stringify(x))).join(" ");
    return { role: c.role, prompt_file: path.resolve(c.promptFile), evidence_file: evidenceFile, record_command: line };
  });
  const file = path.join(base, `${stem}.json`);
  fs.writeFileSync(file, JSON.stringify({ sprint: sprintId, gauntlet_run_id: gauntletRunId, created_at: new Date(createdMs).toISOString(), readers }, null, 2) + "\n");
  return { file, readers, createdMs, requestMtimeMs: fs.statSync(file).mtimeMs };
}

function readerReplyCounts(reader, req, ctx) {
  let stat;
  let bytes;
  try {
    stat = fs.statSync(reader.evidence_file);
    bytes = fs.readFileSync(reader.evidence_file);
  } catch {
    return false;
  }
  if (!stat.isFile() || bytes.length === 0) return false;
  if (stat.mtimeMs < req.requestMtimeMs) return false;
  const first = bytes.toString("utf8").replace(/^﻿/, "").split(/\r?\n/, 1)[0];
  if (first !== ctx.expectedLine) return false;
  const digest = sha256Hex(bytes);
  let records;
  try {
    records = ctx.readLedger();
  } catch {
    return false;
  }
  const carrying = records.filter((r) => r && r.evidence_sha === digest);
  if (carrying.length !== 1) return false;
  const rec = carrying[0];
  if (rec.role !== reader.role || rec.gauntlet_run_id !== ctx.gauntletRunId || rec.sprint_id !== ctx.sprintId) return false;
  if (rec.ok !== true) return false;
  if (!ctx.wellFormed(rec) || !ctx.verifyRecord(rec)) return false;
  const t = Date.parse(rec.completed_at ?? rec.started_at);
  if (!Number.isFinite(t)) return false;
  return t >= req.requestMtimeMs && t <= ctx.deadlineMs;
}

function waitForInProcessReaders(collected, sprintId, gauntletRunId, decision, opts) {
  const req = writeReadersRequest(collected, sprintId, gauntletRunId, opts);
  const waitMs = readersWaitMs(opts);
  const minutes = Math.max(1, Math.round(waitMs / 60000));
  process.stderr.write(
    `Waiting up to ${minutes} minutes for ${collected.map((c) => c.role).join(", ")}: summon each with the Agent tool on its prompt file, ` +
    `save its reply to a file, and run its record command with the helper's id in place of HELPER_ID (all in ${req.file}, run ${gauntletRunId}).\n`,
  );
  const clock = opts.readersClock || Date.now;
  const sleep = opts.readersSleep || sleepBlocking;
  const verifyFn = opts.verifyGauntlet || defaultVerifyGauntlet;
  const readLedger = opts.readLedger || (() => {
    const gv = require("../dispatch/gauntlet-verify");
    return gv.readCompletions(gv.defaultCompletionsFile()).records;
  });
  const deadline = clock() + waitMs;
  const verifyRecord = opts.verifyRecord || require("../dispatch/attest-signing").verifyRecord;
  const wellFormed = opts.isWellFormedOkRecord || require("../dispatch/gauntlet-verify").isWellFormedOkRecord;
  const ctx = { expectedLine: reviewedLine(sprintId, decision), gauntletRunId, sprintId, readLedger, deadlineMs: deadline, verifyRecord, wellFormed };
  const since = new Date(req.createdMs).toISOString();
  const until = new Date(deadline).toISOString();
  let missing = req.readers.slice();
  for (;;) {
    if (clock() > deadline) return { file: req.file, missing: missing.map((r) => r.role) };
    let result = null;
    try {
      result = verifyFn({
        runId: sprintId, sprintId, gauntletRunId, roles: missing.map((r) => r.role),
        since, until, requireSignature: true,
      });
    } catch {
      result = null;
    }
    const rows = (result && Array.isArray(result.roles)) ? result.roles : [];
    const satisfied = new Set(rows.filter((r) => r && r.satisfied === true).map((r) => r.role));
    const heldRows = new Map(rows.filter((r) => r && r.status === "not-passed" && r.satisfied !== true).map((r) => [r.role, r]));
    const held = [];
    missing = missing.filter((r) => {
      if (!(satisfied.has(r.role) || heldRows.has(r.role)) || !readerReplyCounts(r, req, ctx)) return true;
      if (heldRows.has(r.role) && !satisfied.has(r.role)) held.push({ role: r.role, reason: heldRows.get(r.role).reason || `${r.role}'s verdict holds the gauntlet` });
      return false;
    });
    if (clock() > deadline) return { file: req.file, missing: missing.length ? missing.map((r) => r.role) : req.readers.map((r) => r.role) };
    if (held.length) return { file: req.file, missing: missing.map((r) => r.role), held };
    if (!missing.length) return { file: req.file, missing: [] };
    const left = deadline - clock();
    if (left <= 0) return { file: req.file, missing: missing.map((r) => r.role) };
    sleep(Math.min(READERS_POLL_MS, left));
  }
}

function conductGauntletStep(composition, sprintId, decision, opts = {}) {
  const gauntletRunId = "g-" + crypto.randomBytes(16).toString("hex");
  const envSnap = mcEnv.snapshotEnv("GAUNTLET_RUN_ID");
  mcEnv.setEnv("GAUNTLET_RUN_ID", gauntletRunId);
  try {
    return conductGauntletStepBody(composition, sprintId, decision, opts, gauntletRunId);
  } finally {
    mcEnv.restoreEnv(envSnap);
  }
}

function conductGauntletStepBody(composition, sprintId, decision, opts, gauntletRunId) {
  const enriched = enrichCompositionForGauntlet(composition, decision);
  const plan = planStep("gauntlet", enriched, opts);

  const stages = (decision.stages || []).slice().sort((a, b) => a.stage - b.stage);
  const agentStages = stages.filter((s) => s.kind === "agents");
  function stageForRole(role, quiet) {
    for (const s of agentStages) {
      if ((s.roster || []).some((r) => r.role === role)) return s.stage;
    }
    if (agentStages.length) {
      if (!quiet) {
        process.stderr.write(
          `[epsilon-runtime] gauntlet_package_registry_mismatch: registry matched '${role}' but no package stage names it — dispatching at the last agent stage anyway (registry is authoritative); reconcile the matrix / rows.\n`,
        );
      }
      return agentStages[agentStages.length - 1].stage;
    }
    return null;
  }
  const rosterEntryFor = (stageNo, role) => {
    const s = agentStages.find((x) => x.stage === stageNo);
    return (s && (s.roster || []).find((r) => r && r.role === role)) || null;
  };

  const stopBeforeStages = (haltReason, rawMessage, extra = {}) => {
    const message = haltReason === SECURITY_HUNTER_REQUIRED ? `${rawMessage}${settingOffNote(opts)}` : rawMessage;
    return stopRecord(haltReason, message, extra);
  };
  const stopRecord = (haltReason, message, extra = {}) => ({
    step: "gauntlet",
    gauntlet_run_id: gauntletRunId,
    plan,
    consulted: [],
    dispatched: [],
    beta_boundary: plan.beta_boundary,
    package: decision.package,
    stage_results: [],
    halted_at_stage: null,
    halt_reason: haltReason,
    message,
    verify: { ok: false, halt_reason: haltReason, roles: [], runId: sprintId },
    labels: [],
    ...extra,
  });
  let handoff = null;
  const sec = opts.dispatch ? plan.agents.find((a) => a.role === SECURITY_ROLE) : null;
  const secStage = sec ? stageForRole(SECURITY_ROLE, true) : null;
  const secEntry = secStage === null ? null : rosterEntryFor(secStage, SECURITY_ROLE);
  const secDispatches = !!sec && secStage !== null && !(!!secEntry && Array.isArray(secEntry.files) && secEntry.files.length === 0);
  if (opts.dispatch && opts.securityHandoff) {
    const loaded = loadSecurityHandoff(opts.securityHandoff, sprintId, opts);
    if (!loaded.ok) return stopBeforeStages(SECURITY_HANDOFF_REFUSED, `the gauntlet step did not run: ${loaded.reason}`);
    handoff = loaded.handoff;
    if (secDispatches) {
      let check;
      try {
        check = checkHandoffForStep(sec, sprintId, decision, secEntry, handoff, opts);
      } catch (e) {
        check = { ok: false, reason: `the security packet could not be written (${e.code || e.message})` };
      }
      if (!check.ok) return stopBeforeStages(SECURITY_HANDOFF_REFUSED, `the gauntlet step did not run: ${check.reason}`);
    }
  } else if (opts.dispatch && secDispatches && securityNeedsHunter(sec, opts)) {
    const tree = readTreeState(opts);
    const refusal = treeRefusal(tree, null);
    if (refusal !== null) return stopBeforeStages(SECURITY_HANDOFF_REFUSED, `the gauntlet step did not run: ${refusal}`);
    let parts;
    try {
      parts = securityPacketParts(sec, sprintId, decision, secEntry, opts);
    } catch (e) {
      return stopBeforeStages(SECURITY_HANDOFF_REFUSED, `the gauntlet step did not run: the security packet could not be written (${e.code || e.message})`);
    }
    if (!securityPacketFits(parts)) {
      let hp;
      try {
        hp = writeSecurityPacketsHandoff(parts, sprintId, opts, tree);
      } catch (e) {
        return stopBeforeStages(SECURITY_HANDOFF_REFUSED, `the gauntlet step did not run: the security packet is too large for one lab and could not be split into packets (${e.code || e.message})`);
      }
      const n = hp.packets.length;
      return stopBeforeStages(
        SECURITY_HUNTER_REQUIRED,
        `the security packet is too large for one lab, so it is reviewed in ${n} packets (every lab will ${SECURITY_PACKET_READS}): summon the Claude security hunter once for each of the ${n} packets, record each with its command in ${hp.file}, then run the gauntlet step again with --security-handoff ${hp.file}`,
        {
          security_handoff: {
            file: hp.file, packets_file: hp.packets_file, packet_count: n, packets_digest: hp.packets_digest, panel_run_id: hp.panel_run_id,
            reads: SECURITY_PACKET_READS,
            packets: hp.packets.map((p, i) => ({
              index: p.index, packet_file: p.file, packet_sha256: p.packet_sha256,
              record_command: hp.record_commands[i].line, record_command_powershell: hp.record_commands[i].line_powershell,
            })),
          },
        },
      );
    }
    let h;
    try {
      h = writeSecurityHandoff(writeSecurityPrompt(sec, sprintId, decision, secEntry, opts), sprintId, opts, tree);
    } catch (e) {
      return stopBeforeStages(SECURITY_HANDOFF_REFUSED, `the gauntlet step did not run: the security hand-off could not be written (${e.code || e.message})`);
    }
    return stopBeforeStages(
      SECURITY_HUNTER_REQUIRED,
      `summon the Claude security hunter on ${h.packet_file}, record it with the command in ${h.file}, then run the gauntlet step again with --security-handoff ${h.file}`,
      {
        security_handoff: {
          file: h.file, packet_file: h.packet_file, packet_sha256: h.packet_sha256, panel_run_id: h.panel_run_id,
          record_command: h.record_command.line, record_command_powershell: h.record_command.line_powershell,
        },
      },
    );
  }

  const consulted = hookConsult.emitStepConsults("gauntlet", enriched, sprintId, opts.logFn);
  hookConsult.emitDesignTouch(enriched, sprintId, opts.logFn);

  const run = opts.run || _spawnSync;
  const root = agentRoot();
  const stageResults = [];
  const dispatched = [];
  const testLog = [];
  let reviewInputs = null;
  const needsReviewInputs = () => plan.agents.some((a) => {
    if (a.role === SECURITY_ROLE) return false;
    const at = stageForRole(a.role, true);
    if (at === null) return false;
    const entry = rosterEntryFor(at, a.role);
    return !(entry && Array.isArray(entry.files) && entry.files.length === 0);
  });
  let haltedAtStage = null;
  let verifyWindowStart = null;
  let securityRefusal = null;
  let securityHeldOut = null;
  let securityHeld = null;
  let readersMissing = null;
  let readersHeld = null;
  const readerGatedRoles = readerVerdictLib.readerRoles();
  let readersRequest = null;

  for (const stage of stages) {
    if (haltedAtStage !== null || readersMissing !== null) break;

    if (stage.kind === "mechanical") {
      const cmds = Array.isArray(stage.cmds) ? stage.cmds : [];
      let stageOk = true;
      const preExisting = [];
      let failure = null;
      if (!cmds.length) testLog.push({ stage: stage.stage, name: stage.name, skipped: "no commands" });
      for (const cmd of cmds) {
        const r = run(process.execPath, [path.join(root, cmd)], { encoding: "utf8" });
        const exit = r && typeof r.status === "number" ? r.status : 1;
        const record = { stage: stage.stage, name: stage.name, command: `node ${cmd}`, exit, output: capturedOutputTail(r) };
        testLog.push(record);
        if (exit === 0) continue;
        if (stage.stage === 3 && decision && decision.base && decision.head) {
          const baseGateCheck = opts.baseGateCheck || defaultBaseGateCheck;
          if (baseGateCheck(cmd, decision.base, root)) {
            preExisting.push(cmd);
            record.note = "this command also fails at the base commit, so it did not stop the step";
            continue;
          }
        }
        stageOk = false;
        failure = { failed_cmd: cmd, exit_code: exit, output: capturedOutputTail(r) };
        break;
      }
      if (preExisting.length) {
        process.stderr.write(`[epsilon-runtime] gauntlet stage 3: pre-existing red at base ${decision && decision.base} (not gating): ${preExisting.join(", ")}\n`);
      }
      if (failure) surfaceStageFailure(stage, failure);
      stageResults.push({ stage: stage.stage, name: stage.name, ok: stageOk, ...(failure || {}), ...(preExisting.length ? { pre_existing_red: preExisting } : {}) });
      if (!stageOk && stage.stop_on_fail) haltedAtStage = stage.stage;
      continue;
    }

    if (stage.kind === "tests") {
      const isFullSuite = stage.files === "FULL_SUITE";
      const files = isFullSuite ? [] : Array.isArray(stage.files) ? stage.files : [];
      if (!isFullSuite && !files.length) {
        const isSanity = stage.stage === 1;
        stageResults.push({
          stage: stage.stage,
          name: stage.name,
          ok: true,
          skipped: "no files",
          ...(isSanity ? { finding: "focused_tests:0" } : {}),
        });
        testLog.push({ stage: stage.stage, name: stage.name, skipped: "no files" });
        continue;
      }
      let smokeExec = null;
      if (stage.name === "smoke" && !isFullSuite) {
        let computed;
        try {
          computed = computeSmokeExecution(root, files, opts);
        } catch (e) {
          computed = { error: e && e.message ? e.message : String(e) };
        }
        if (computed.error || computed.not_executable.length) {
          const failure = computed.error
            ? { error: "smoke_file_not_executable", detail: `quarantine/discovery unreadable (fail-closed): ${computed.error}`, not_executable: files.slice(), executed_files: [], golden_executed: 0 }
            : { error: "smoke_file_not_executable", not_executable: computed.not_executable, executed_files: computed.executed_files, golden_executed: computed.executed_files.length };
          const failOutput = `smoke_file_not_executable: ${failure.not_executable.join(", ")}${failure.detail ? " (" + failure.detail + ")" : ""}`;
          surfaceStageFailure(stage, { exit_code: "n/a", output: failOutput });
          stageResults.push({ stage: stage.stage, name: stage.name, ok: false, exit_code: "n/a", output: failOutput, ...failure });
          testLog.push({ stage: stage.stage, name: stage.name, skipped: `not run: ${failOutput}` });
          if (stage.stop_on_fail) haltedAtStage = stage.stage;
          continue;
        }
        smokeExec = { executed_files: computed.executed_files, golden_executed: computed.executed_files.length };
      }
      const args = [path.join(root, "scripts", "checks", "run-tests.js")];
      if (!isFullSuite) args.push("--files", files.join(","));
      if (decision && typeof decision.base === "string" && decision.base) args.push("--base", decision.base);
      const r = run(process.execPath, args, { encoding: "utf8" });
      const exit = r && typeof r.status === "number" ? r.status : 1;
      const stageOk = exit === 0;
      const command = ["node scripts/checks/run-tests.js", ...args.slice(1)].join(" ");
      testLog.push({ stage: stage.stage, name: stage.name, command, exit, output: capturedOutputTail(r) });
      const failure = stageOk ? null : { output: capturedOutputTail(r) };
      if (failure) surfaceStageFailure(stage, { exit_code: exit, ...failure });
      stageResults.push({ stage: stage.stage, name: stage.name, ok: stageOk, exit_code: exit, ...(failure || {}), ...(smokeExec || {}) });
      if (!stageOk && stage.stop_on_fail) haltedAtStage = stage.stage;
      continue;
    }

    if (stage.kind === "agents") {
      if (verifyWindowStart === null) verifyWindowStart = new Date().toISOString();
      const roster = (stage.roster || []).reduce((m, r) => { m[r.role] = r; return m; }, {});
      const toDispatch = plan.agents.filter((a) => stageForRole(a.role) === stage.stage);
      if (opts.dispatch) {
        const spawn = opts.spawn || spawnAgent;
        const collected = [];
        if (reviewInputs === null && needsReviewInputs()) {
          reviewInputs = writeReviewInputs({ sprintId, gauntletRunId, decision, testLog, run, root, opts });
        }
        for (const a of toDispatch) {
          const rosterEntry = roster[a.role];
          if (rosterEntry && Array.isArray(rosterEntry.files) && !rosterEntry.files.some((f) => mayBeOpened(root, f))) {
            dispatched.push({ role: a.role, route: a.route, spawned: false, ok: false, recorded: false, reason: "empty_review_scope_refused" });
            continue;
          }
          const promptOpts = {
            reviewScope: { package: decision.package, files: rosterEntry ? rosterEntry.files : [] },
            loadRequirements: opts.loadRequirements,
          };
          if (a.role !== SECURITY_ROLE) {
            const lab = a.route === ROUTE.DISPATCH_AGENT;
            const row = (opts.roles || hookPoints.loadRoles())[a.role];
            const shared = { ...reviewInputs, keepsShell: Boolean(row && row.keeps_shell) };
            promptOpts.reviewInputs = lab
              ? { ...shared, factsNotInlined: reviewInputs.inline.facts.length }
              : { ...shared, inline: null };
            if (lab && normalizeProviderId(a.provider) === GEMINI_ROUTE_PROVIDER) {
              const p = stepPromptParts(a, sprintId, promptOpts);
              const cost = rp.packetCost(p.header + p.body + p.scope + p.inputs);
              if (cost > rp.PACKET_COST_MAX) {
                const reason = `${REVIEW_INPUTS_TOO_LARGE}: the prompt with the review inputs costs ${cost} characters as a command-line argument, over the limit of ${rp.PACKET_COST_MAX}`;
                process.stderr.write(`[epsilon-runtime] '${a.role}' was not dispatched: ${reason}\n`);
                dispatched.push({ role: a.role, route: a.route, spawned: false, ok: false, recorded: false, reason });
                continue;
              }
            }
          }
          if (a.role !== SECURITY_ROLE && (a.route === ROUTE.CLAUDE_AGENT || a.route === ROUTE.AGENT_TOOL)) promptOpts.reviewedLine = reviewedLine(sprintId, decision);
          if (readerGatedRoles.has(a.role)) promptOpts.readerNonce = readerVerdictLib.readerNonce(gauntletRunId, a.role);
          const promptFile = writeStepPrompt(a, sprintId, promptOpts);
          if (handoff && a.role === SECURITY_ROLE) {
            const several = handoff.kind === SECURITY_PACKETS_HANDOFF_KIND;
            const check = several
              ? checkSecurityPacketsDispatch(securityPacketParts(a, sprintId, decision, rosterEntry, opts), handoff, sprintId, opts)
              : checkSecurityHandoffDispatch(promptFile, handoff, sprintId, opts);
            if (!check.ok) {
              if (securityRefusal === null) securityRefusal = check.reason;
              dispatched.push({ role: a.role, route: a.route, spawned: false, ok: false, recorded: false, reason: check.reason });
              continue;
            }
            const env = { ...(opts.env || {}), ...mcEnv.envPair("GAUNTLET_RUN_ID", gauntletRunId), ...mcEnv.envPair("PANEL_RUN_ID", handoff.panel_run_id) };
            const out = several
              ? spawn(a, sprintId, { ...opts, packetsManifest: handoff.packets_file, env })
              : spawn(a, sprintId, { ...opts, promptFile: handoff.packet_file, env });
            const changed = treeRefusal(readTreeState(opts), handoff.code_sha);
            const runnerHeld = securityHoldReason(a, out);
            const held = runnerHeld ?? (changed !== null ? `the checkout changed while the security review ran: ${changed}` : null);
            const shown = runnerHeld !== null ? out : null;
            if (held !== null && securityHeld === null) { securityHeld = held; securityHeldOut = shown; }
            dispatched.push({ role: a.role, route: a.route, spawned: out.spawned, ok: out.ok, recorded: out.recorded, reason: out.reason, ...claudeOnlyFields(out), ...claudeOnlyDisplay(shown), ...(held !== null ? { held } : {}) });
            continue;
          }
          const out = spawn(a, sprintId, { ...opts, promptFile, env: { ...(opts.env || {}), ...mcEnv.envPair("GAUNTLET_RUN_ID", gauntletRunId) } });
          const held = securityHoldReason(a, out);
          if (held !== null && securityHeld === null) { securityHeld = held; securityHeldOut = out; }
          if (a.role !== SECURITY_ROLE && (a.route === ROUTE.CLAUDE_AGENT || a.route === ROUTE.AGENT_TOOL) && out && out.spawned === false && typeof out.reason === "string" && out.reason.startsWith("requires-orchestrator")) collected.push({ role: a.role, promptFile });
          dispatched.push({ role: a.role, route: a.route, spawned: out.spawned, ok: out.ok, recorded: out.recorded, reason: out.reason, ...claudeOnlyFields(out), ...claudeOnlyDisplay(out), ...(held !== null ? { held } : {}) });
        }
        if (collected.length) {
          const waited = waitForInProcessReaders(collected, sprintId, gauntletRunId, decision, opts);
          readersRequest = { file: waited.file, roles: collected.map((c) => c.role) };
          if (waited.held && waited.held.length) readersHeld = waited.held;
          else if (waited.missing.length) readersMissing = waited.missing;
        }
      }
      stageResults.push({ stage: stage.stage, name: stage.name, ok: true, dispatched: toDispatch.length });
      continue;
    }

    stageResults.push({ stage: stage.stage, name: stage.name, ok: false, error: `unknown stage kind '${stage.kind}'` });
    if (stage.stop_on_fail) haltedAtStage = stage.stage;
  }

  let verify = null;
  let haltReason = null;
  if (haltedAtStage === null && verifyWindowStart !== null) {
    if (opts.dispatch && agentStages.length > 0 && dispatched.length === 0) {
      haltReason = "empty_gauntlet";
      verify = { ok: false, halt_reason: haltReason, roles: [], runId: sprintId };
    } else {
      const scheduledRoles = opts.dispatch ? agentStages.flatMap((s) => (s.roster || []).map((r) => r && r.role).filter(Boolean)) : [];
      const verifyRoles = [...new Set([...dispatched.map((d) => d.role), ...scheduledRoles])];
      if (verifyRoles.length) {
        const verifyFn = opts.verifyGauntlet || defaultVerifyGauntlet;
        verify = verifyFn({
          runId: sprintId,
          sprintId,
          gauntletRunId,
          roles: verifyRoles,
          since: verifyWindowStart,
          until: new Date().toISOString(),
          requireSignature: true,
        });
      }
    }
  }

  if (readersHeld !== null && haltReason === null) {
    haltReason = INPROCESS_READER_VERDICT_HELD;
    verify = { ...(verify || { roles: [], runId: sprintId }), ok: false, halt_reason: haltReason, reader_held: readersHeld };
  }
  if (readersMissing !== null && haltReason === null) {
    haltReason = INPROCESS_READERS_NOT_RECORDED;
    verify = { ...(verify || { roles: [], runId: sprintId }), ok: false, halt_reason: haltReason };
  }
  if (securityRefusal !== null && haltReason === null) {
    haltReason = SECURITY_HANDOFF_REFUSED;
    verify = { ...(verify || { roles: [], runId: sprintId }), ok: false, halt_reason: haltReason };
  }
  if (securityHeld !== null && haltReason === null) {
    haltReason = SECURITY_REVIEW_HELD;
    verify = { ...(verify || { roles: [], runId: sprintId }), ok: false, halt_reason: haltReason };
  }

  if (opts.dispatch && haltedAtStage === null && haltReason === null) {
    const roleStatus = {};
    for (const r of verify && Array.isArray(verify.roles) ? verify.roles : []) if (r && r.role) roleStatus[r.role] = { satisfied: r.satisfied === true, status: r.status, ...(typeof r.label === "string" && r.label ? { label: r.label } : {}), ...(servedModel.hasServedFields(r.record) ? { model_note: r.model_note } : {}) };
    const stageRecs = {};
    for (const sr of stageResults) stageRecs[String(sr.stage)] = sr;
    // liveness-verified: `rec` is not a ledger row. It is this step's own in-memory stage result (stageResults, pushed
    const inProcess = (s, rec) => (rec && rec.ok === true ? { ok: true, by: "ran in this step (ok)" } : { ok: false, why: rec ? "the stage did not pass in this step" : "the stage did not run in this step" });
    const { gaps } = require("./gauntlet-package").stageRecordGaps(decision, { stages: stageRecs, roles: roleStatus }, { evidence: inProcess });
    if (gaps.length) {
      haltReason = "stage_without_record";
      verify = { ...(verify || { roles: [], runId: sprintId }), ok: false, halt_reason: haltReason, stage_gaps: gaps };
    }
  }

  const readerRows = verify && Array.isArray(verify.roles) ? verify.roles.filter((r) => r && readerGatedRoles.has(r.role) && (r.status === "ran" || (r.status === "fell-back" && r.satisfied === true)) && r.record) : [];
  const readerWarns = readerRows
    .filter((r) => r.record.verdict === "warn")
    .map((r) => ({ role: r.role, verdict: "warn", items: Array.isArray(r.record.verdict_findings) ? r.record.verdict_findings.filter((x) => typeof x === "string" && x) : [] }));
  // liveness-verified: `verify` is not a ledger row. It is the whole result of this step's gauntlet check (verifyGauntlet,
  const readersClaudeOnlyLabels = verify && verify.ok === true && readerRows.some((r) => r.record.shape === "in-process-agent")
    ? [{ role: readerRows.filter((r) => r.record.shape === "in-process-agent").map((r) => r.role).join(", "), text: READERS_CLAUDE_ONLY_LABEL + readerModelNotes(readerRows), counted: true, kind: "readers_claude_only" }]
    : [];

  return {
    step: "gauntlet",
    gauntlet_run_id: gauntletRunId,
    plan,
    consulted,
    dispatched,
    beta_boundary: plan.beta_boundary,
    package: decision.package,
    stage_results: stageResults,
    halted_at_stage: haltedAtStage,
    halt_reason: haltReason,
    ...(securityRefusal !== null ? { message: `the security review was not started: ${securityRefusal}` } : {}),
    ...(readersMissing !== null && haltReason === INPROCESS_READERS_NOT_RECORDED
      ? { message: `These readers were not recorded in time: ${readersMissing.join(", ")}. Run the gauntlet step again; it makes a new request.`, next_human_action: `Run the gauntlet step again; it makes a new request for: ${readersMissing.join(", ")}.` }
      : {}),
    ...(readersHeld !== null && haltReason === INPROCESS_READER_VERDICT_HELD
      ? { message: `${readersHeld.map((h) => h.reason).join("; ")}. Fix what the reader found, then run the gauntlet step again; it makes a new request.`, next_human_action: `Fix what ${readersHeld.map((h) => h.role).join(", ")} found, then run the gauntlet step again.` }
      : {}),
    ...(readerWarns.length ? { reader_findings: readerWarns } : {}),
    ...(readersRequest !== null ? { inprocess_readers: { request_file: readersRequest.file, roles: readersRequest.roles } } : {}),
    ...(securityRefusal === null && haltReason === SECURITY_REVIEW_HELD ? { message: `the security review did not pass: ${securityHeld}${labsNote(securityHeldOut)}`, ...claudeOnlyDisplay(securityHeldOut) } : {}),
    ...(handoff && handoff.kind === SECURITY_PACKETS_HANDOFF_KIND
      ? { security_handoff: { file: opts.securityHandoff, packets_file: handoff.packets_file, packet_count: handoff.packets.length, packets_digest: handoff.packets_digest, panel_run_id: handoff.panel_run_id, reads: handoff.reads } }
      : handoff ? { security_handoff: { file: opts.securityHandoff, packet_file: handoff.packet_file, packet_sha256: handoff.packet_sha256, panel_run_id: handoff.panel_run_id } } : {}),
    verify,
    labels: [...(verify && Array.isArray(verify.labels) ? verify.labels : []), ...readersClaudeOnlyLabels],
  };
}

function conductStep(step, composition, sprintId, opts = {}) {
  if (step === "gauntlet" && opts.gauntletDecision) {
    return conductGauntletStep(composition, sprintId, opts.gauntletDecision, opts);
  }

  const plan = planStep(step, composition, opts);

  if (step === "gauntlet" && opts.dispatch) {
    const sec = plan.agents.find((a) => a.role === SECURITY_ROLE);
    if (sec && securityNeedsHunter(sec, opts)) {
      return {
        step, plan, consulted: [], dispatched: [], beta_boundary: plan.beta_boundary,
        halt_reason: SECURITY_HUNTER_REQUIRED,
        message: "nothing was dispatched: this gauntlet step's security review needs the Claude hunter recorded first, and only the gauntlet step under a package decision writes the hand-off for it; run the step again with --gauntlet-package auto (or full)",
      };
    }
  }

  const consulted = hookConsult.emitStepConsults(step, composition, sprintId, opts.logFn);
  if (step === "build" || step === "gauntlet") {
    hookConsult.emitDesignTouch(composition, sprintId, opts.logFn);
  }

  const dispatched = [];
  let securityHeldOut = null;
  let securityHeld = null;
  if (opts.dispatch) {
    const spawn = opts.spawn || spawnAgent;
    let spawnOpts = step === "build" && composition && (composition.change || composition.blast || composition.risks)
      ? { ...opts, trailer: { change: composition.change, blast: composition.blast, risks: composition.risks } }
      : opts;
    if (step === "build" && composition && composition.profile === "light") spawnOpts = { ...spawnOpts, oneBuilder: true };
    for (const a of plan.agents) {
      const out = spawn(a, sprintId, spawnOpts);
      const held = securityHoldReason(a, out);
      if (held !== null && securityHeld === null) { securityHeld = held; securityHeldOut = out; }
      dispatched.push({ role: a.role, route: a.route, spawned: out.spawned, ok: out.ok, recorded: out.recorded, reason: out.reason, ...(typeof out.prompt_file === "string" && out.prompt_file ? { prompt_file: path.resolve(out.prompt_file) } : {}), ...claudeOnlyFields(out), ...claudeOnlyDisplay(out), ...(held !== null ? { held } : {}) });
    }
  }

  const held = securityHeld !== null ? { halt_reason: SECURITY_REVIEW_HELD, message: `the security review did not pass: ${securityHeld}${labsNote(securityHeldOut)}`, ...claudeOnlyDisplay(securityHeldOut) } : {};
  return { step, plan, consulted, dispatched, beta_boundary: plan.beta_boundary, ...held };
}

function assertNoFailOverride(epsilonResult, reviewerVerdicts = []) {
  let evaluate;
  try {
    ({ evaluate } = require("../checks/adhoc-fail-override"));
  } catch (e) {
    return { ok: false, errors: [`override gate unavailable (fail-closed): ${e.message}`] };
  }
  const out = evaluate({ result: epsilonResult, reviewerVerdicts });
  return { ok: out.result === "PASS", errors: out.errors };
}

function parseCliComposition(argv) {
  const ci = argv.indexOf("--composition");
  if (ci !== -1 && argv[ci + 1]) {
    try {
      return JSON.parse(argv[ci + 1]);
    } catch (e) {
      process.stderr.write(`bad --composition JSON: ${e.message}\n`);
      process.exit(2);
    }
  }
  const si = argv.indexOf("--sprint");
  const sprintId = si !== -1 ? argv[si + 1] : SPRINT.active();
  if (!sprintId) {
    process.stderr.write("no --sprint <id> and no active sprint — cannot derive composition\n");
    process.exit(2);
  }
  return compositionForSprint(sprintId);
}

function stepHalted(s, dispatch) {
  if (!s) return true;
  if (s.halt_reason) return true;
  if (Number.isInteger(s.halted_at_stage)) return true;
  if (typeof s.step === "string" && s.step !== "gauntlet" && dispatch) {
    const outcome = stepOutcome(s, dispatch);
    if (outcome === "failed" || (s.step === "build" && outcome === "handed_off")) return true;
  }
  // liveness-verified: `s.verify` is not a ledger row. It is the whole gauntlet check result that conductGauntletStep
  return !!dispatch && s.verify !== null && s.verify !== undefined && !(s.verify && s.verify.ok === true);
}

function main(argv) {
  const cmd = argv[2] || "plan";
  const json = argv.includes("--json");
  const si = argv.indexOf("--sprint");
  const sprintId = si !== -1 ? argv[si + 1] : SPRINT.active() || "SP-EPSILON-DRYRUN";

  if (cmd === "plan") {
    const composition = parseCliComposition(argv);
    const lifecycle = planLifecycle(composition);
    if (json) {
      process.stdout.write(JSON.stringify(lifecycle, null, 2) + "\n");
    } else {
      process.stdout.write(`ε lifecycle plan — composition ${JSON.stringify(lifecycle.composition)}\n`);
      for (const s of lifecycle.steps) {
        const tags = s.agents
          .map((a) => `${a.role}[${a.route}${a.mode === "block" ? ",block" : ""}${a.can_dispatch_builders ? ",dispatch" : ""}]`)
          .join(", ");
        process.stdout.write(`  ${s.step.padEnd(9)} → ${tags || "(none)"}${s.beta_boundary ? `   βǁ ${s.beta_boundary}` : ""}\n`);
      }
      const inv = [];
      if (!lifecycle.sole_builder_dispatcher.ok) inv.push(...lifecycle.sole_builder_dispatcher.violations);
      if (!lifecycle.consults_cannot_dispatch.ok) inv.push(...lifecycle.consults_cannot_dispatch.violations);
      process.stdout.write(
        inv.length === 0
          ? `  invariants: OK (ε sole builder-dispatcher; consults cannot dispatch)\n`
          : `  invariants: VIOLATED:\n${inv.map((v) => "    - " + v).join("\n")}\n`,
      );
    }
    const invOk = lifecycle.sole_builder_dispatcher.ok && lifecycle.consults_cannot_dispatch.ok;
    return invOk ? 0 : 1;
  }

  if (cmd === "conduct") {
    if (argv.includes("--help") || argv.includes("-h")) {
      process.stdout.write(CONDUCT_HELP);
      return 0;
    }
    const dispatch = argv.includes("--dispatch");
    const stepIdx = argv.indexOf("--step");
    const onlyStep = stepIdx !== -1 ? argv[stepIdx + 1] : null;
    const steps = onlyStep ? [onlyStep] : LIFECYCLE;
    if (onlyStep && !LIFECYCLE.includes(onlyStep)) {
      process.stderr.write(`unknown --step '${onlyStep}'. one of: ${LIFECYCLE.join(" | ")}\n`);
      return 2;
    }
    const handoffFlag = parseRequiredFlag(argv, "security-handoff");
    const pkgFlag = parseRequiredFlag(argv, "gauntlet-package");
    for (const f of [handoffFlag, pkgFlag]) {
      if (f.error) {
        process.stderr.write(`conduct: ${f.error}\n`);
        return 2;
      }
    }
    if (pkgFlag.present && pkgFlag.value !== "auto" && pkgFlag.value !== "full") {
      process.stderr.write(`conduct: --gauntlet-package must be "auto" or "full"\n`);
      return 2;
    }
    if (handoffFlag.present && !dispatch) {
      process.stderr.write("conduct: --security-handoff needs --dispatch (it starts the security review)\n");
      return 2;
    }
    const composition = parseCliComposition(argv);
    let gauntletDecision = null;
    if ((handoffFlag.present || pkgFlag.present) && steps.includes("gauntlet")) {
      const resolved = require("./gauntlet-decision").resolveGauntletDecision(sprintId, composition, { packageMode: pkgFlag.present ? pkgFlag.value : "auto" });
      if (!resolved.decision) {
        process.stderr.write(`conduct: no gauntlet package decision for sprint ${sprintId} (${resolved.error || resolved.halt_reason}); nothing was run. Try --gauntlet-package full.\n`);
        return 1;
      }
      gauntletDecision = resolved.decision;
    }
    const out = [];
    for (const step of steps) {
      const stepOpts = { dispatch };
      if (step === "gauntlet" && gauntletDecision) {
        stepOpts.gauntletDecision = gauntletDecision;
        if (handoffFlag.present) stepOpts.securityHandoff = path.resolve(handoffFlag.value);
      }
      out.push(conductStep(step, composition, sprintId, stepOpts));
      if (stepHalted(out[out.length - 1], dispatch)) break;
    }
    if (json) {
      process.stdout.write(JSON.stringify({ sprint_id: sprintId, dispatch, steps: out }, null, 2) + "\n");
    } else {
      process.stdout.write(`ε conduct ${dispatch ? "(dispatch)" : "(plan-only)"} — sprint ${sprintId}\n`);
      for (const s of out) {
        process.stdout.write(
          `  ${s.step.padEnd(9)} consulted=[${s.consulted.join(", ")}]` +
            (dispatch ? ` dispatched=${s.dispatched.filter((d) => d.recorded).length}/${s.dispatched.length}` : "") +
            claudeOnlyNote(s.dispatched) +
            `\n`,
        );
        if (s.halt_reason) process.stdout.write(`  halted: ${s.halt_reason}${s.message ? ` — ${s.message}` : ""}\n`);
        else if (Number.isInteger(s.halted_at_stage)) {
          const sr = (s.stage_results || []).find((r) => r && r.stage === s.halted_at_stage);
          process.stdout.write(`  halted: stage ${s.halted_at_stage}${sr && sr.name ? ` (${sr.name})` : ""} did not pass${sr && sr.failed_cmd ? `: ${sr.failed_cmd}` : ""}\n`);
        } else if (s.step !== "gauntlet" && stepHalted(s, dispatch)) {
          process.stdout.write(stepOutcome(s, dispatch) === "handed_off"
            ? `  halted: the builders were not started; start each with dispatch-claude.js <role> <prompt file> --model sonnet -w, then bring their commits onto the sprint branch\n`
            : `  halted: a role did not run or did not pass, so the step is not recorded as conducted\n`);
        } else if (stepHalted(s, dispatch)) {
          process.stdout.write(`  halted: the gauntlet check did not pass${s.verify && s.verify.error ? `: ${s.verify.error}` : ""}\n`);
        }
        if (s.security_handoff && s.security_handoff.record_command) {
          process.stdout.write(`  record the hunter with (POSIX shell): ${s.security_handoff.record_command}\n`);
          if (s.security_handoff.record_command_powershell) {
            process.stdout.write(`  record the hunter with (PowerShell): ${s.security_handoff.record_command_powershell}\n`);
          }
        }
      }
    }
    return out.some((s) => stepHalted(s, dispatch)) ? 1 : 0;
  }

  if (cmd === "record-inprocess") {
    const get = (flag) => {
      const i = argv.indexOf(flag);
      return i !== -1 ? argv[i + 1] : null;
    };
    const role = get("--role");
    const step = get("--step");
    const evidenceFile = get("--evidence");
    const packetFile = get("--packet");
    const agentId = get("--agent-id");
    const elapsedMs = parseInt(get("--elapsed-ms") || "0", 10) || 0;
    if (!role || !step || !evidenceFile) {
      process.stderr.write(
        "usage: epsilon-runtime.js record-inprocess --sprint <id> --role <role> --step <step> --evidence <file> [--packet <file>] [--agent-id <id>] [--elapsed-ms <n>]\n",
      );
      return 2;
    }
    if (role === pv.HUNTER_ROLE && !packetFile) {
      process.stderr.write(`record-inprocess: role ${pv.HUNTER_ROLE} requires --packet <file> (the review packet it ran on). Refusing — nothing written.\n`);
      return 2;
    }
    const grFlag = parseRequiredFlag(argv, "gauntlet-run");
    if (grFlag.error) {
      process.stderr.write(`record-inprocess: ${grFlag.error}. Refusing — nothing written.
`);
      return 2;
    }
    if (grFlag.present && !require("../dispatch/attest-signing").isValidGauntletRunId(grFlag.value)) {
      process.stderr.write(`record-inprocess: --gauntlet-run value is not a conforming run id (g-<32 lowercase hex>). Refusing — nothing written.
`);
      return 2;
    }
    const roles = hookPoints.loadRoles();
    const rr = resolveRoute(role, roles, true);
    const agentPlan = { role, step, route: rr.route, provider: rr.provider, model: rr.model, chain_walk: rr.chain_walk || null };
    const grSnap = mcEnv.snapshotEnv("GAUNTLET_RUN_ID");
    if (grFlag.present) mcEnv.setEnv("GAUNTLET_RUN_ID", grFlag.value);
    let out;
    try {
      out = recordInProcessCompletion(agentPlan, sprintId, { evidenceFile, elapsedMs, packetFile, agentId });
    } finally {
      mcEnv.restoreEnv(grSnap);
    }
    if (out.recorded && out.served_source === "none") {
      process.stderr.write(`record-inprocess: served model unknown; --agent-id takes the helper id the Agent tool returned, and --evidence what that helper replied, unchanged but for white space.${role === pv.HUNTER_ROLE ? ` This Claude review does not count: ${servedModel.NOT_VERIFIED}; run it again in a fresh session.` : ""}\n`);
    }
    process.stdout.write(JSON.stringify({ command: "record-inprocess", sprint_id: sprintId, ...agentPlan, ...out }, null, json ? 2 : 0) + "\n");
    return out.recorded ? 0 : 1;
  }

  process.stderr.write(
    "usage: epsilon-runtime.js <plan | conduct | record-inprocess> --sprint <id> [--composition <json>] [--dispatch] [--step <step>] [--gauntlet-package auto|full] [--security-handoff <file>] [--role <r> --evidence <file>] [--json]\n" +
      "       epsilon-runtime.js conduct --help\n",
  );
  return 2;
}

const CONDUCT_HELP = `usage: epsilon-runtime.js conduct --sprint <id> [--composition <json>] [--dispatch] [--step <step>]
                                  [--gauntlet-package auto|full] [--security-handoff <file>] [--json]

  --dispatch                 spawn each agent on its route (default: plan only, nothing spawned)
  --step <step>              conduct one lifecycle step (${LIFECYCLE.join(" | ")})
  --gauntlet-package <mode>  conduct the gauntlet step under a package decision ("auto" or "full")
  --security-handoff <file>  conduct the gauntlet step with the hand-off an earlier run wrote (implies a package
                             decision, "auto" unless --gauntlet-package says otherwise; needs --dispatch)

The security review's Claude hunter. The security review needs the in-process Claude hunter when the passes its
runner will fire (every pass, or only the primary pass when the review's tier for this change is "primary") include
the hunter's pass, or, on either tier, when the review declares more than one pass, this project switched on the
Claude-only fallback and both other labs are signed out.
  - Under a package decision (--gauntlet-package or --security-handoff), with --dispatch and no hand-off, the step
    stops before any stage with "security_hunter_required" and writes a hand-off: a read-only copy of the security
    packet, its sha256, the panel run id, and the record-inprocess command. Summon the hunter on that copy, save its
    returned JSON, run the record command with the helper's id in place of HELPER_ID, then run the step again with --security-handoff <file>. The security
    review starts only when the packet is unchanged and a signed hunter record of that panel run is bound to it.
    A packet too large for one lab is reviewed in 2 or more packets: the hand-off then lists each packet's read-only
    copy, digest and record command; summon the hunter once for each and run each command.
    A hand-off from another sprint, a malformed one or one whose copy is missing is refused.
  - Without a package decision, a dispatched gauntlet step whose security review needs the hunter stops before
    anything is dispatched with "security_hunter_required" and writes no hand-off: run it with --gauntlet-package.
A security review whose runner does not pass halts the step with "security_review_held" and the runner's reason.
Exit: 0 ok, 1 a step halted, 2 usage.
`;

if (require.main === module) process.exit(main(process.argv));

module.exports = {
  LIFECYCLE,
  BETA_BOUNDARIES,
  PARENT_GRACE_MS,
  ROUTE,
  resolveRoute,
  canDispatchBuilders,
  enrichCompositionForGauntlet,
  resolveReviewPasses,
  planStep,
  planLifecycle,
  betaBoundaryAfter,
  assertSoleBuilderDispatcher,
  assertConsultsCannotDispatch,
  compositionForSprint,
  recordAgentDispatch,
  recordInProcessCompletion,
  spawnAgent,
  interpretSpawn,
  claudeOnlyNote,
  reviewScopeBlock,
  sanitizePromptValue,
  writeStepPrompt,
  loadRequirementArtifacts,
  conductStep,
  conductGauntletStep,
  securityReviewPasses,
  securityNeedsHunter,
  securityRunnerOutcome,
  writeSecurityHandoff,
  loadSecurityHandoff,
  checkSecurityHandoffDispatch,
  stepPromptParts,
  REVIEW_INPUTS_TOO_LARGE,
  securityPacketParts,
  securityPacketFits,
  writeSecurityPacketsHandoff,
  checkSecurityPacketsDispatch,
  SECURITY_PACKETS_HANDOFF_KIND,
  SECURITY_PACKET_READS,
  readTreeState,
  readTreeStateAt,
  stepHalted,
  stepOutcome,
  REQUIRES_WORKTREE_REASON,
  SECURITY_HUNTER_REQUIRED,
  SECURITY_HANDOFF_REFUSED,
  SECURITY_REVIEW_HELD,
  securityHoldReason,
  defaultVerifyGauntlet,
  defaultBaseGateCheck,
  assertNoFailOverride,
};
