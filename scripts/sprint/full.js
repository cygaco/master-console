#!/usr/bin/env node

"use strict";
const mcEnv = require("../hooks/lib/mc-env");

const fs = require("fs");
const { isVerifiedLivenessRecord } = require("../dispatch/verified-liveness-read");
const path = require("path");
const crypto = require("crypto");
const { spawnSync, execSync, execFileSync } = require("child_process");

const SPRINT = require("./paths");
const { toRepoRelative } = require("../hooks/lib/paths");
const { MODE, defaultId, resolveName } = require("../hooks/lib/mode-lifecycle");
const {
  readYamlMaybe,
  writeYaml,
  ensureDir,
  nowIso,
  writeText,
} = require("./fs");
const heartbeat = require("./heartbeat");
const hookPoints = require("./hook-points");
const hookConsult = require("./hook-consult");
const epsilonRuntime = require("./epsilon-runtime");
const budget = require("./profile");

const PHASE_TO_HOOK_STEPS = Object.freeze({
  plan: ["plan"],
  design: ["design"],
  execute: ["build", "gauntlet"],
  "release-prep": ["release"],
  retro: ["retro"],
});

function sprintComposition(sprintId) {
  const tickets = [];
  try {
    for (const f of fs.readdirSync(SPRINT.tickets)) {
      if (!/\.(ya?ml|json)$/.test(f)) continue;
      const t = readYamlMaybe(path.join(SPRINT.tickets, f));
      if (t && t.sprint === sprintId) tickets.push(t);
    }
  } catch {
  }
  const composition = hookPoints.compositionFromTickets(tickets);
  return budget.recordedProfile(sprintId) === "light" ? { ...composition, profile: "light" } : composition;
}

const gauntletDecision = require("./gauntlet-decision");
function resolveGauntletDecision(sprintId, composition, opts = {}) {
  return gauntletDecision.resolveGauntletDecision(sprintId, composition, opts);
}

function securityHandoffOpt(opts) {
  return opts && typeof opts.securityHandoff === "string" && opts.securityHandoff ? { securityHandoff: path.resolve(opts.securityHandoff) } : {};
}

const SECURITY_HUNTER_HALTS = Object.freeze(["security_hunter_required", "security_handoff_refused"]);
const SECURITY_REVIEW_HELD = epsilonRuntime.SECURITY_REVIEW_HELD;

function rosterRoles(decision) {
  const roles = new Set();
  for (const st of (decision && Array.isArray(decision.stages)) ? decision.stages : []) {
    for (const r of Array.isArray(st && st.roster) ? st.roster : []) if (r && r.role) roles.add(r.role);
  }
  return [...roles];
}

function gauntletConductProblems(result) {
  if (!result || typeof result !== "object") return { problems: [], focusedTestsZero: false };
  const problems = [];
  if (result.halt_reason) problems.push({ kind: result.halt_reason, detail: `gauntlet step halted: ${result.halt_reason}` });
  if (result.verify && result.verify.ok === false) {
    const held = (Array.isArray(result.verify.roles) ? result.verify.roles : []).filter((r) => r && r.status === "not-passed" && typeof r.reason === "string" && r.reason);
    const base = result.verify.halt_reason || result.verify.error || "gauntlet-verify reported ok:false";
    problems.push({ kind: "gauntlet_verify_failed", detail: held.length ? `${base} (${held.map((r) => `${r.role}: ${r.reason}`).join("; ")})` : base });
  }
  for (const d of Array.isArray(result.dispatched) ? result.dispatched : []) {
    if (d && d.reason === "empty_review_scope_refused") {
      problems.push({ kind: "empty_review_scope_refused", detail: `role '${d.role}' refused an empty review scope (no changed file, or none of a kind a review may show)` });
    }
  }
  const stageResults = Array.isArray(result.stage_results) ? result.stage_results : [];
  const failedStages = stageResults.filter((sr) => sr && sr.ok === false);
  if (Number.isInteger(result.halted_at_stage) || failedStages.length) {
    const failing = failedStages.find((sr) => sr.stage === result.halted_at_stage) || failedStages[0] || null;
    const out = failing && typeof failing.output === "string" && failing.output.trim() ? `\n${failing.output.trim()}` : "";
    const where = Number.isInteger(result.halted_at_stage) ? result.halted_at_stage : failing && failing.stage;
    problems.push({ kind: "gauntlet_stage_failed", detail: `gauntlet stage ${where}${failing && failing.name ? ` (${failing.name})` : ""} failed${failing && failing.failed_cmd ? ` [${failing.failed_cmd}]` : ""}${failing && failing.exit_code !== undefined ? ` exit ${failing.exit_code}` : ""}${out}` });
  }
  const focusedTestsZero = (Array.isArray(result.stage_results) ? result.stage_results : []).some((sr) => sr && sr.finding === "focused_tests:0");
  return { problems, focusedTestsZero };
}

function savedTraceRows(sprintId) {
  try {
    return fs.readFileSync(require("./routing").tracePath(), "utf8").split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter((r) => r && r.sprint_id === sprintId);
  } catch {
    return [];
  }
}

function recordRoutingTrace(row) {
  try {
    const result = require("./routing").recordTrace({
      model: mcEnv.readEnv("RECORDING_MODEL") || "claude:claude-opus-4-8",
      recorded_by: "/sprint:full",
      allow_single_vendor: true,
      auto_override: true,
      ...row,
    });
    if (!result.ok) process.stderr.write(`routing-trace: ${result.message}\n`);
    return !!result.ok;
  } catch (err) {
    process.stderr.write(`routing-trace: skipped (${err.message})\n`);
    return false;
  }
}

function recordExecutionTraces(sprintId) {
  const cur = readSprintCurrent(sprintId);
  const lane = (k) => (cur.tickets && Array.isArray(cur.tickets[k]) ? cur.tickets[k] : []);
  if (lane("done").length === 0 || HELD_LANES.some((k) => lane(k).length > 0)) return;
  const have = new Set(savedTraceRows(sprintId).filter((r) => r.phase === "execution").map((r) => r.artifact_id));
  for (const ticket of lane("done")) {
    if (have.has(ticket)) continue;
    recordRoutingTrace({ phase: "execution", artifact_id: ticket, ticket_id: ticket, sprint: sprintId, notes: "recorded by /sprint:full: the ticket is done after the build step" });
  }
}

function recordGauntletTraces(sprintId, result) {
  const runId = result && typeof result.gauntlet_run_id === "string" ? result.gauntlet_run_id : "";
  // liveness-verified: neither .ok read here is a ledger row. `result` is conductStep's in-memory gauntlet result:
  if (!runId || !result.verify || result.verify.ok !== true || Number.isInteger(result.halted_at_stage) || result.halt_reason) return;
  const roles = [...new Set((Array.isArray(result.dispatched) ? result.dispatched : []).filter((d) => d && d.spawned === true && d.ok === true && d.role).map((d) => d.role))];
  const have = savedTraceRows(sprintId);
  for (const phase of ["qa", "redteam"]) {
    if (have.some((r) => r.phase === phase && typeof r.notes === "string" && r.notes.includes(runId))) continue;
    recordRoutingTrace({ phase, artifact_id: runId, sprint: sprintId, notes: `gauntlet run ${runId} verified as passed; roles: ${roles.join(", ") || "(none recorded)"}` });
  }
}

function emitPhaseConsults(sprintId, phase, opts = {}) {
  const steps = PHASE_TO_HOOK_STEPS[phase] || [];
  if (!steps.length) return { ok: true };
  if (!sprintId) {
    if (opts.epsilon && steps.includes("gauntlet")) {
      const detail = "the gauntlet step cannot be conducted without a sprint id";
      return { ok: false, halt_reason: "gauntlet_not_conducted:no_sprint_id", message: detail, findings: [{ kind: "gauntlet_not_conducted:no_sprint_id", detail }] };
    }
    return { ok: true };
  }
  let gauntletResult = null;
  const extraFindings = [];
  let conductingStep = null;
  const conducted = opts.conducted && typeof opts.conducted.ran === "function" ? opts.conducted : null;
  let gauntletStartHead = null;
  let buildConducted = false;
  try {
    const composition = sprintComposition(sprintId);
    if (opts.epsilon) {
      for (const step of steps) {
        conductingStep = step;
        const prior = conducted && step !== "gauntlet" ? conducted.ran(step, !!opts.epsilonDispatch) : null;
        if (prior) {
          process.stderr.write(prior.outcome === "handed_off"
            ? `[full.js] the ${step} step was handed to the conductor for sprint ${sprintId} (recorded ${prior.at || "earlier"}); not conducting it again.\n`
            : `[full.js] the ${step} step already ran for sprint ${sprintId} (recorded ${prior.at || "earlier"}); not conducting it again.\n`);
          if (step === "build") buildConducted = true;
          continue;
        }
        if (step === "gauntlet" && buildConducted) recordExecutionTraces(sprintId);
        if (step === "gauntlet") {
          if (conducted && conducted.resumed) {
            process.stderr.write(`[full.js] the gauntlet step runs again on resume: a saved note that it ran is not proof that it passed (sprint ${sprintId}).\n`);
          }
          if (conducted && typeof conducted.head === "function") gauntletStartHead = conducted.head();
          if (opts.gauntletPackage === "full") {
            process.stderr.write(`[full.js] gauntlet-package: "full" escape hatch — skipping the lean selector, forcing the verified FULL package (sprint ${sprintId}).\n`);
            const { profile: _light, ...wide } = composition;
            const forced = gauntletDecision.resolveGauntletDecision(sprintId, wide, { root: opts.root, packageMode: "full" });
            if (!forced.decision) {
              const kind = `gauntlet_resolution_refused:${forced.halt_reason || "selection_threw"}`;
              return { ok: false, halt_reason: kind, message: forced.error || kind, ...(forced.next_step ? { next_human_action: forced.next_step } : {}), findings: [{ kind: forced.halt_reason || "selection_threw", detail: forced.error || kind, override: "full" }] };
            }
            (typeof opts.emit === "function" ? opts.emit : emit)("gauntlet-package-full-override", { sprint: sprintId, package: forced.decision.package, roles: rosterRoles(forced.decision) });
            gauntletResult = epsilonRuntime.conductStep(step, wide, sprintId, { dispatch: !!opts.epsilonDispatch, gauntletDecision: forced.decision, ...securityHandoffOpt(opts) });
            continue;
          }
          const { decision, error } = resolveGauntletDecision(sprintId, composition, { root: opts.root });
          if (decision) {
            gauntletResult = epsilonRuntime.conductStep(step, composition, sprintId, { dispatch: !!opts.epsilonDispatch, gauntletDecision: decision, ...securityHandoffOpt(opts) });
          } else {
            process.stderr.write(`[full.js] gauntlet-package: selector unavailable this run (${error}) — forcing the FULL roster (never falling open to a narrower gauntlet) (sprint ${sprintId}).\n`);
            const forcedFull = gauntletDecision.resolveGauntletDecision(sprintId, composition, { root: opts.root, packageMode: "full" });
            if (!forcedFull.decision) {
              const kind = `gauntlet_resolution_refused:${forcedFull.halt_reason || "selection_threw"}`;
              return { ok: false, halt_reason: kind, message: forcedFull.error || kind, ...(forcedFull.next_step ? { next_human_action: forcedFull.next_step } : {}), findings: [{ kind: forcedFull.halt_reason || "selection_threw", detail: forcedFull.error || kind, override: "full" }] };
            }
            (typeof opts.emit === "function" ? opts.emit : emit)("gauntlet-package-full-override", { sprint: sprintId, package: forcedFull.decision.package, roles: rosterRoles(forcedFull.decision) });
            gauntletResult = epsilonRuntime.conductStep(step, composition, sprintId, { dispatch: !!opts.epsilonDispatch, gauntletDecision: forcedFull.decision, ...securityHandoffOpt(opts) });
          }
          continue;
        }
        const stepResult = epsilonRuntime.conductStep(step, composition, sprintId, { dispatch: !!opts.epsilonDispatch });
        const outcome = epsilonRuntime.stepOutcome(stepResult, !!opts.epsilonDispatch);
        const entries = stepResult && Array.isArray(stepResult.dispatched) ? stepResult.dispatched : [];
        const needsConductor = (d) => d && d.spawned !== true && String(d.reason || "").startsWith("requires-orchestrator");
        if (outcome === "failed") {
          // liveness-verified: `d` is not a ledger row. It is an entry of conductStep's own `dispatched` list for this
          const bad = entries.find((d) => d && (d.spawned === true ? d.ok !== true : !needsConductor(d))) || null;
          const who = bad && bad.role ? bad.role : `a ${step} role`;
          const why = !bad ? "no result came back" : bad.reason ? bad.reason : Number.isInteger(bad.exit_code) ? `exit ${bad.exit_code}` : "it did not finish";
          const kind = `step_not_conducted:${step}`;
          const detail = `${who} did not run (${why}). Nothing was recorded as built.`;
          return { ok: false, halt_reason: kind, message: detail, next_human_action: `${detail} Fix that, then run /sprint:full --sprint ${sprintId} --resume.`, findings: [{ kind, detail }] };
        }
        if (outcome === "handed_off") {
          const handed = entries.filter(needsConductor);
          const roles = handed.map((d) => d.role);
          if (conducted) conducted.record(step, !!opts.epsilonDispatch, undefined, undefined, { outcome, roles, head: typeof conducted.head === "function" ? conducted.head() : null, ...(step === "release" && opts.releaseCheck ? { release_check: opts.releaseCheck } : {}) });
          if (step === "build") {
            const lines = handed.filter((d) => d.prompt_file).map((d) => `node scripts/dispatch-claude.js ${d.role} ${cliArg(d.prompt_file)} --model sonnet -w`);
            const detail = `the build step was not run by the sprint: ${roles.join(", ") || "its builders"} must be started by the conductor`;
            const next = `The sprint does not start builders itself. Start each builder: ${lines.length ? lines.join(" ; ") : "node scripts/dispatch-claude.js <role> <prompt file> --model sonnet -w"} . When it has committed real changes, bring its commits onto the sprint branch, then run /sprint:full --sprint ${sprintId} --resume. Before you resume, mark each ticket done: node scripts/sprint/ticket.js update --sprint ${sprintId} --id <ticket> --status done --add-commit <sha>`;
            return { ok: false, halt_reason: "build_handed_to_conductor", message: detail, next_human_action: next, findings: [{ kind: "build_handed_to_conductor", detail }] };
          }
        } else if (conducted) {
          conducted.record(step, !!opts.epsilonDispatch, undefined, undefined, { outcome, ...(step === "release" && opts.releaseCheck ? { release_check: opts.releaseCheck } : {}) });
        }
        if (step === "build") buildConducted = true;
      }
    } else {
      for (const step of steps) hookConsult.emitStepConsults(step, composition, sprintId);
      if (steps.includes("build") || steps.includes("gauntlet")) {
        hookConsult.emitDesignTouch(composition, sprintId);
      }
    }
  } catch (e) {
    if (opts.epsilon) {
      const where = conductingStep ? `the ${conductingStep} step` : "reading the sprint composition";
      const detail = `${where} threw: ${e && e.message ? e.message : String(e)}`;
      const kind = `conduct_threw:${conductingStep || "composition"}`;
      return { ok: false, halt_reason: kind, message: detail, findings: [{ kind, detail }] };
    }
  }

  if (opts.epsilon && steps.includes("gauntlet") && (gauntletResult === null || typeof gauntletResult !== "object")) {
    const detail = "the gauntlet step produced no result (not conducted)";
    return { ok: false, halt_reason: "gauntlet_not_conducted", message: detail, findings: [{ kind: "gauntlet_not_conducted", detail }] };
  }
  if (opts.epsilon && gauntletResult && SECURITY_HUNTER_HALTS.includes(gauntletResult.halt_reason)) {
    const stoppedForHunter = gauntletResult.halt_reason === "security_hunter_required";
    const detail = (gauntletResult.message || gauntletResult.halt_reason) + (stoppedForHunter ? " This stop wrote nothing into the checkout. Do not commit before you resume." : "");
    const handoff = gauntletResult.security_handoff && gauntletResult.security_handoff.file;
    const resume = handoff && gauntletResult.halt_reason === "security_hunter_required" ? { resume_command: securityHandoffResumeCommand(sprintId, handoff) } : {};
    return { ok: false, halt_reason: gauntletResult.halt_reason, message: detail, findings: [{ kind: gauntletResult.halt_reason, detail, ...(handoff ? { handoff } : {}) }], ...resume };
  }
  if (opts.epsilon && gauntletResult && gauntletResult.halt_reason === SECURITY_REVIEW_HELD) {
    const detail = gauntletResult.message || gauntletResult.halt_reason;
    const next = typeof gauntletResult.claude_only_next_step === "string" && gauntletResult.claude_only_next_step ? { next_human_action: gauntletResult.claude_only_next_step } : {};
    return { ok: false, halt_reason: gauntletResult.halt_reason, message: detail, findings: [{ kind: gauntletResult.halt_reason, detail }], ...next };
  }
  if (opts.epsilon && gauntletResult && gauntletResult.halt_reason === "inprocess_readers_not_recorded") {
    const detail = gauntletResult.message || gauntletResult.halt_reason;
    const next = typeof gauntletResult.next_human_action === "string" && gauntletResult.next_human_action ? { next_human_action: gauntletResult.next_human_action } : {};
    return { ok: false, halt_reason: gauntletResult.halt_reason, message: detail, findings: [{ kind: gauntletResult.halt_reason, detail }], ...next };
  }
  const heldReaders = gauntletResult && !gauntletResult.halt_reason && gauntletResult.verify && gauntletResult.verify.ok === false && Array.isArray(gauntletResult.verify.roles)
    ? gauntletResult.verify.roles.filter((r) => r && r.status === "not-passed" && r.role !== require("../dispatch/provenance-verifier").PANEL_ROLE && typeof r.reason === "string" && r.reason)
    : [];
  if (opts.epsilon && heldReaders.length) {
    const detail = `${heldReaders.map((r) => r.reason).join("; ")}. Fix what the reader found, then run the gauntlet step again.`;
    return { ok: false, halt_reason: "gauntlet_reader_verdict_held", message: detail, findings: [{ kind: "gauntlet_reader_verdict_held", detail }], next_human_action: `Fix what ${heldReaders.map((r) => r.role).join(", ")} found, then run the gauntlet step again.` };
  }
  if (opts.epsilon && gauntletResult && gauntletResult.halt_reason === "inprocess_reader_verdict_held") {
    const detail = gauntletResult.message || gauntletResult.halt_reason;
    const next = typeof gauntletResult.next_human_action === "string" && gauntletResult.next_human_action ? { next_human_action: gauntletResult.next_human_action } : {};
    return { ok: false, halt_reason: gauntletResult.halt_reason, message: detail, findings: [{ kind: gauntletResult.halt_reason, detail }], ...next };
  }
  // liveness-verified: gauntletResult.verify is the AGGREGATE return of conductGauntletStep's gauntlet-verify
  if (opts.epsilon && opts.epsilonDispatch && gauntletResult && !Number.isInteger(gauntletResult.halted_at_stage) && !(gauntletResult.verify && gauntletResult.verify.ok === true)) {
    const detail = "the dispatched gauntlet step returned no passing gauntlet-verify result (verify.ok !== true; not verified)";
    return { ok: false, halt_reason: "gauntlet_not_verified", message: detail, findings: [{ kind: "gauntlet_not_verified", detail }] };
  }
  if (opts.epsilon && gauntletResult && gauntletResult.verify === null && !opts.epsilonDispatch) {
    process.stderr.write(`[full.js] gauntlet: conduct_mode:plan-only — no dispatch, no gauntlet-verify (not a close) (sprint ${sprintId}).\n`);
    extraFindings.push({ kind: "conduct_mode:plan-only" });
  }

  const { problems: conductProblems, focusedTestsZero } = gauntletConductProblems(gauntletResult);
  const problems = conductProblems;
  if (focusedTestsZero) {
    process.stderr.write(`[full.js] gauntlet: stage 1 (sanity) finding focused_tests:0 — an empty Focused test set (sprint ${sprintId}).\n`);
  }
  if (problems.length) {
    return {
      ok: false,
      halt_reason: `gauntlet_step_refused:${problems.map((p) => p.kind).join(",")}`,
      message: problems.map((p) => p.detail).join("; "),
      findings: problems,
    };
  }
  for (const l of gauntletResult && Array.isArray(gauntletResult.labels) ? gauntletResult.labels : []) {
    if (l && typeof l.text === "string" && l.text) extraFindings.push({ kind: l.kind === "readers_claude_only" ? "reader_claude_only" : "security_review_claude_only", detail: l.text, ...(l.role ? { role: l.role } : {}) });
  }
  for (const rf of gauntletResult && Array.isArray(gauntletResult.reader_findings) ? gauntletResult.reader_findings : []) {
    const items = Array.isArray(rf.items) ? rf.items.filter((x) => typeof x === "string" && x) : [];
    if (!items.length) extraFindings.push({ kind: "reader_warn", role: rf.role, detail: `${rf.role} answered warn; its findings could not be read from its reply` });
    for (const it of items) extraFindings.push({ kind: "reader_warn", role: rf.role, detail: it });
  }
  if (opts.epsilon && opts.epsilonDispatch && steps.includes("gauntlet") && gauntletResult) recordGauntletTraces(sprintId, gauntletResult);
  if (conducted && opts.epsilon && steps.includes("gauntlet") && gauntletResult) {
    conducted.record("gauntlet", !!opts.epsilonDispatch, extraFindings.filter((f) => f.kind === "security_review_claude_only" || f.kind === "reader_claude_only" || f.kind === "reader_warn"), gauntletStartHead);
  }
  return extraFindings.length ? { ok: true, findings: extraFindings } : { ok: true };
}

const REPO_ROOT = SPRINT.PROJECT;
const PATHS = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, ".claude", "paths.json"), "utf8"),
);

const HARD_CEILINGS = Object.freeze([
  "push_to_remote",
  "paid_service_signup",
  "production_deploy",
  "destructive_migration",
  "secret_to_remote",
]);

const FORBIDDEN_PRE_AUTH = Object.freeze([
  "production_release_approval",
  "paid_service_approval",
]);

const PHASES = Object.freeze([
  "plan",
  "design",
  "execute",
  "release-prep",
  "retro",
]);

const PHASE_TYPICAL_SPEND_USD = Object.freeze({
  plan: 0.75,
  design: 2.0,
  execute: 1.5,
  "release-prep": 0.5,
  retro: 0.5,
});

function parseArgs(argv) {
  const out = {
    request: null,
    autonomy: "moderate",
    scope: "recommended",
    documentationScale: "auto",
    mode: null,
    sprint: null,
    resume: false,
    closeOnMain: null,
    branch: null,
    evidence: null,
    allowMain: false,
    costAcknowledged: false,
    help: false,
    betaVerdict: null,
    betaMessage: null,
    pendingPhase: null,
    costGate: null,
    epsilon: mcEnv.readEnv("EPSILON_RUNTIME") === "on",
    epsilonDispatch: false,
    _epsilonExplicit: false,
    _epsilonDispatchExplicit: false,
    gauntletPackage: "auto",
    securityHandoff: null,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const value = () => (argv[i + 1] !== undefined && !argv[i + 1].startsWith("-") ? argv[++i] : "");
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--close-on-main") out.closeOnMain = value();
    else if (a === "--branch") out.branch = value();
    else if (a === "--evidence") out.evidence = value();
    else if (a === "--autonomy") out.autonomy = argv[++i];
    else if (a === "--scope") out.scope = argv[++i];
    else if (a === "--profile") out.profile = value();
    else if (a === "--documentation-scale") out.documentationScale = argv[++i];
    else if (a === "--mode") {
      const word = argv[++i];
      out.mode = resolveName(word)?.id || word;
    }
    else if (a === "--sprint") out.sprint = argv[++i];
    else if (a === "--resume") out.resume = true;
    else if (a === "--allow-main") out.allowMain = true;
    else if (a === "--cost-acknowledged") out.costAcknowledged = true;
    else if (a === "--beta-verdict") out.betaVerdict = argv[++i];
    else if (a === "--beta-message") out.betaMessage = argv[++i];
    else if (a === "--pending-phase") out.pendingPhase = argv[++i];
    else if (a === "--cost-gate") out.costGate = argv[++i];
    else if (a === "--gauntlet-package") {
      const v = argv[++i];
      if (v === "full" || v === "auto") out.gauntletPackage = v;
      else if (v === "differential") {
        out.gauntletPackageError =
          '--gauntlet-package "differential" was removed; use "auto" (default) or "full". ' +
          "The full-suite differential is `node scripts/sprint/gauntlet-package.js close --differential`.";
      } else {
        out.gauntletPackageError = `--gauntlet-package ${JSON.stringify(v === undefined ? "" : v)} is not a known value; use "auto" (default) or "full".`;
      }
    }
    else if (a === "--security-handoff") {
      const v = argv[++i];
      if (typeof v === "string" && v.trim() && !v.startsWith("--")) out.securityHandoff = v;
      else out.securityHandoffError = "--security-handoff requires the hand-off file the gauntlet step wrote";
    }
    else if (a === "--epsilon") { out.epsilon = true; out._epsilonExplicit = true; }
    else if (a === "--epsilon-dispatch") {
      out.epsilon = true; out.epsilonDispatch = true;
      out._epsilonExplicit = true; out._epsilonDispatchExplicit = true;
    }
    else if (a === "--no-epsilon") {
      out.epsilon = false; out.epsilonDispatch = false;
      out._epsilonExplicit = true; out._epsilonDispatchExplicit = true;
    }
    else if (a === "--no-epsilon-dispatch") {
      out.epsilonDispatch = false; out._epsilonDispatchExplicit = true;
    }
    else if (!a.startsWith("--") && out.request === null) out.request = a;
  }
  return out;
}

function printHelp() {
  process.stdout.write(`
/sprint:full — autonomous sprint orchestrator

Usage:
  node scripts/sprint/full.js "<request>" [flags]
  node scripts/sprint/full.js --close-on-main <sha> --sprint <id> (--branch <ref> | --evidence <path>)

Flags:
  --autonomy <preset>           conservative | moderate (default) | aggressive
  --scope <variant>             minimal_safe | recommended (default) | expanded
  --documentation-scale <s>     auto (default) | xs | s | m | l | xl
  --profile <p>                 light | full: the budget. Without it, a first sprint (none has ended yet)
                                is light and any later one is full
  --mode <m>                 solo | vibe (adhoc still accepted); default: current session mode
  --sprint <SP-id>              target a specific sprint (default: new sprint)
  --resume                      resume an in-progress run; requires --sprint
  --close-on-main <sha>         close a sprint whose work is already on origin/main: no phases
                                1-4, no release record, no approval, no push; only the retro
                                step and its store update. <sha> is a commit id reachable from
                                origin/main. This does not fetch: run \`git fetch origin\` first.
                                Needs --sprint, and proof that ties the commit to the sprint:
  --branch <ref>                the sprint's lane branch (a branch lane recorded in the store
                                is checked too); every commit on it must already be on
                                origin/main by patch (git cherry shows no "+" line)
  --evidence <path>             required when there is no lane branch: an existing file, such
                                as the lane's done or landing record; its sha256 is stored
  --allow-main                  override branch-protection (requires aggressive)
  --cost-acknowledged           raise cost threshold 2x for this run only
  --cost-gate <on|off>          override the cost-estimate halt for this run
                                (persistent toggle: scripts/sprint/cost-gate.js)
  --beta-verdict <v>            DECIDE | DIRECTIVE | ESCALATE — verdict from Beta consultation
  --beta-message "<text>"       message accompanying the Beta verdict
  --pending-phase <boundary>    phase boundary the verdict applies to (e.g. before_plan)
  --epsilon                     ε-conduct the sprint: run each phase's hook-points through
                                the ε runtime (registry-driven) instead of telemetry-only
                                consults (ADR-0009; additive — default is the script path)
  --epsilon-dispatch            as --epsilon, and ALSO write a real per-agent completion
                                record per dispatched agent (the liveness ledger)
  --security-handoff <file>     resume the gauntlet step with the hand-off it wrote when it
                                stopped for the Claude security hunter (record the hunter first)
  --help, -h                    show this message

Hard ceilings (never bypassable by any preset):
  ${HARD_CEILINGS.join(", ")}

Preset semantics documentation is not included in this release.
`);
}

function emit(kind, data) {
  try {
    const { log } = require("../hooks/lib/logger");
    log("audit", { kind, ...data }, { actor: "alpha", source: "/sprint:full" });
  } catch {
  }
}

function loadPreset(name) {
  const cfgPath = path.join(REPO_ROOT, PATHS.sprintFullAutonomy);
  if (!fs.existsSync(cfgPath)) {
    return {
      ok: false,
      error: `autonomy config missing at ${cfgPath}. /sprint:full cannot run without a preset bundle.`,
    };
  }
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch (err) {
    return { ok: false, error: `autonomy config parse error: ${err.message}` };
  }
  if (!cfg.presets || !cfg.presets[name]) {
    const available = Object.keys(cfg.presets || {}).join(", ") || "(none)";
    return {
      ok: false,
      error: `unknown preset '${name}'. Valid: ${available}.`,
    };
  }
  const preset = cfg.presets[name];

  for (const level of preset.pre_authorized_approval_levels || []) {
    if (FORBIDDEN_PRE_AUTH.includes(level)) {
      return {
        ok: false,
        error: `preset '${name}' attempts to pre-authorize forbidden level '${level}'. HARD CEILING. Fix the preset config.`,
      };
    }
  }
  for (const target of preset.release_approval_targets || []) {
    if (target === "production") {
      return {
        ok: false,
        error: `preset '${name}' attempts to pre-authorize production release. HARD CEILING. Fix the preset config.`,
      };
    }
  }
  const declared = (cfg.hard_ceilings || []).slice().sort();
  const expected = HARD_CEILINGS.slice().sort();
  const match =
    declared.length === expected.length &&
    declared.every((v, i) => v === expected[i]);
  if (!match) {
    return {
      ok: false,
      error: `autonomy config hard_ceilings[] drift from hardcoded enum. Declared=${JSON.stringify(declared)} expected=${JSON.stringify(expected)}.`,
    };
  }
  return { ok: true, preset };
}

function currentBranch() {
  try {
    return execSync("git rev-parse --abbrev-ref HEAD", {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    }).trim();
  } catch {
    return null;
  }
}

function checkBranchProtection(args, preset, sprintId) {
  const branch = currentBranch();
  if (!branch) return { ok: true };
  const onMain = branch === "main" || branch === "master";
  if (!onMain) return { ok: true };
  const allowMainEffective =
    args.allowMain && preset.branch_protection_allow_main === true;
  if (allowMainEffective) {
    emit("sprint_full_branch_protection_override", {
      sprint_id: sprintId,
      current_branch: branch,
      preset: preset.preset_name,
    });
    return { ok: true };
  }
  emit("sprint_full_branch_protection_blocked", {
    sprint_id: sprintId,
    current_branch: branch,
    allow_main_set: args.allowMain,
    preset: preset.preset_name,
    ts: nowIso(),
  });
  return {
    ok: false,
    halt_reason: "branch_protection",
    message: `/sprint:full refused to start: current branch is ${branch}. /sprint:full commits locally throughout the run — committing to ${branch} can leak partial work. Action: switch to a feature branch via \`git switch -c sprint/<SP-id>\` then re-run. Override with --allow-main (requires --autonomy aggressive).`,
  };
}

function makeCostCounter(thresholdUsd, costAcknowledged, gateEnabled = true) {
  const effective = costAcknowledged ? thresholdUsd * 2 : thresholdUsd;
  return {
    cumulative: 0,
    threshold: effective,
    bumpedByAck: costAcknowledged,
    gateEnabled,
    add(phase, ticketCount = 1) {
      const per = PHASE_TYPICAL_SPEND_USD[phase] || 0;
      const inc = phase === "execute" ? per * ticketCount : per;
      this.cumulative += inc;
      return inc;
    },
    exceeded() {
      if (!this.gateEnabled) return false;
      return this.cumulative > this.threshold;
    },
  };
}

function runHelper(scriptRel, args, opts = {}) {
  const scriptAbs = path.join(REPO_ROOT, scriptRel);
  const result = spawnSync(process.execPath, [scriptAbs, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { ...process.env, ...(opts.env || {}) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    code: result.status,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    error: result.error || null,
  };
}

function offTreeHaltDir(sprintId) {
  return path.join(path.dirname(heartbeat.heartbeatPath(sprintId)), "halts");
}

function relativizeProjectRoot(text) {
  if (typeof text !== "string" || text === "") return text;
  const root = path.resolve(REPO_ROOT);
  const fwd = root.split("\\").join("/");
  const forms = new Set([fwd, root, root.split("\\").join("\\\\")]);
  const m = /^([A-Za-z]):\//.exec(fwd);
  if (m) forms.add("/" + m[1].toLowerCase() + "/" + fwd.slice(3));
  let out = text;
  for (const form of [...forms].sort((a, b) => b.length - a.length)) {
    const esc = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(esc + "(?:\\\\\\\\|[\\\\/])+", "gi"), "").replace(new RegExp(esc + "(?![A-Za-z0-9._-])", "gi"), ".");
  }
  return out;
}

function portableReportText(text) {
  let out = relativizeProjectRoot(text);
  for (const re of require("../check/privacy").machineHomeMatchers()) {
    out = out.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"), "~");
  }
  return out;
}

function writeHaltReport(state, halt, dirOverride) {
  const dir = dirOverride || path.join(REPO_ROOT, PATHS.sprintFullReports, state.sprintId);
  ensureDir(dir);
  const ts = nowIso();
  const safeTs = ts.replace(/[:.]/g, "-");
  const filename = `halt-${safeTs}.md`;
  const filePath = path.join(dir, filename);
  const body = portableReportText(`# /sprint:full halt — ${state.sprintId}

**Phase:** ${state.currentPhase}
**Halt reason:** ${halt.halt_reason}
**Preset:** ${state.preset.preset_name}
**Beta verdict (if any):** ${halt.beta_verdict || "—"}
**Resume command:** \`${halt.resume_command || `/sprint:full --sprint ${state.sprintId} --resume`}\`
**Next human action:** ${halt.next_human_action || halt.message || "Investigate halt reason and resume."}
**Timestamp:** ${ts}

## Details

${halt.message || "(no additional details)"}

## Links

- Plan Contract: ${state.planContractId ? `paths.sprintPlanContracts/${state.planContractId}.yaml` : "—"}
- Current sprint: paths.sprintSprints/${state.sprintId}/current.yaml
- Progress: paths.sprintSprints/${state.sprintId}/progress.yaml
- Run timeline so far: see events.jsonl filter kind=sprint_full_*
`);
  writeText(filePath, body, { force: true });
  emit("sprint_full_halt", {
    sprint_id: state.sprintId,
    phase: state.currentPhase,
    halt_reason: halt.halt_reason,
    resume_command:
      halt.resume_command || `/sprint:full --sprint ${state.sprintId} --resume`,
    beta_verdict: halt.beta_verdict || null,
    halt_report_path: filePath,
  });
  return filePath;
}

function securityReviewLines(state) {
  const labels = (Array.isArray(state && state.findings) ? state.findings : []).filter((f) => f && f.kind === "security_review_claude_only" && typeof f.detail === "string");
  return labels.map((f) => `Security review: ${f.detail}\n`).join("");
}

const GAPS_EXIT = 3;

const HELD_LANES = Object.freeze([
  "proposed", "planned", "designed", "ready_for_execution", "in_progress", "blocked", "waiting_on_human",
  "waiting_on_external_service", "in_review", "qa_failed", "redteam_failed", "reopened",
]);

const FINISHED_LANES = Object.freeze(["done", "released", "superseded"]);

function readSprintCurrent(sprintId) {
  return readYamlMaybe(path.join(REPO_ROOT, ".claude", "project", "sprint", "sprints", sprintId, "current.yaml")) || {};
}

function readHaltFiles(sprintId) {
  const out = [];
  for (const dir of [path.join(REPO_ROOT, PATHS.sprintFullReports, sprintId), offTreeHaltDir(sprintId)]) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((f) => /^halt-.*\.md$/.test(f)); } catch { continue; }
    for (const f of names) {
      let text = "";
      try { text = fs.readFileSync(path.join(dir, f), "utf8"); } catch { continue; }
      const field = (label) => { const m = text.match(new RegExp(`^\\*\\*${label}:\\*\\*[ \\t]*(.*)$`, "m")); return m ? m[1].trim() : ""; };
      out.push({ at: field("Timestamp") || f.replace(/^halt-/, "").replace(/\.md$/, ""), phase: field("Phase") || "unknown", reason: field("Halt reason") || "unknown", file: f });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

function gauntletRecordFindings(sprintId) {
  try {
    const parsed = JSON.parse(fs.readFileSync(conductedStepsPath(sprintId), "utf8"));
    const entry = parsed && Array.isArray(parsed.steps) ? parsed.steps.find((e) => e && e.step === "gauntlet") : null;
    return entry && Array.isArray(entry.findings) ? entry.findings.filter((f) => f && typeof f.kind === "string" && f.kind !== "security_review_claude_only") : [];
  } catch {
    return [];
  }
}

function openEscalations(state) {
  const open = new Set(readEscalatedBoundaries(state.sprintId));
  for (const d of Array.isArray(state.betaDirectives) ? state.betaDirectives : []) {
    if (d && d.waits_for_operator) open.add(d.boundary || "unknown boundary");
  }
  for (const c of Array.isArray(state.betaConsultations) ? state.betaConsultations : []) {
    if (!c) continue;
    if (c.verdict === "ESCALATE") open.add(c.phase_boundary);
    else open.delete(c.phase_boundary);
  }
  return [...open];
}

function closeFacts(state, current) {
  const cur = current || readSprintCurrent(state.sprintId);
  const lane = (k) => (cur.tickets && Array.isArray(cur.tickets[k]) ? cur.tickets[k] : []);
  const done = lane("done");
  const deferred = lane("deferred");
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const gaps = [];
  if (typeof state.outcome === "string" && state.outcome.startsWith("halted:")) {
    return { outcome: state.outcome, gaps: [], exit_code: 1 };
  }
  if (done.length === 0) {
    gaps.push(`nothing shipped: 0 tickets done${deferred.length ? `, ${deferred.length} set aside` : ""}`);
  } else if (deferred.length) {
    gaps.push(`${plural(deferred.length, "ticket")} set aside: ${deferred.join(", ")}`);
  }
  for (const k of Object.keys(cur.tickets || {})) {
    const ids = lane(k);
    if (ids.length === 0 || k === "deferred" || FINISHED_LANES.includes(k)) continue;
    gaps.push(`${plural(ids.length, "ticket")} ${k.split("_").join(" ")}: ${ids.join(", ")}`);
  }
  const waiting = openEscalations(state);
  if (waiting.length) gaps.push(`a decision is still waiting for the operator (${waiting.join(", ")})`);
  const rc = state.releaseCheck;
  if (!rc) gaps.push("the release check did not run in this sprint");
  else if (rc.result === "refused") gaps.push(`the release check refused: ${rc.reason || "no reason given"}`);
  else if (rc.result === "incomplete") gaps.push(`the release check did not fully run: ${rc.reason || "no reason given"}`);
  else if (rc.result !== "passed" && rc.result !== "not_needed") gaps.push(`the release check did not pass (${rc.result})`);
  if (Array.isArray(state.halts) && state.halts.length) gaps.push(`the run ended with a halt: ${state.halts[state.halts.length - 1].halt_reason}`);
  return gaps.length ? { outcome: "closed with gaps", gaps, exit_code: GAPS_EXIT } : { outcome: "done", gaps: [], exit_code: 0 };
}

function retroLine(state) {
  const r = state.retro || {};
  if (!r.written) return "Retro: retro.md was not written" + (r.detail ? ` (${r.detail})` : "") + ".";
  return r.skeleton ? "Retro: retro.md was written but is still a skeleton (no one has filled it in)." : "Retro: retro.md was written.";
}

function releaseCheckLine(state) {
  const rc = state.releaseCheck;
  if (!rc) return "Release check: did not run in this sprint.";
  if (rc.result === "not_needed") return `Release check: not needed (${rc.reason || "work already on the main line"}).`;
  return `Release check: ${rc.result}${rc.release_id ? ` for ${rc.release_id}` : ""}${rc.reason ? ` — ${rc.reason}` : ""}.`;
}

function writeFinalReport(state) {
  const dir = path.join(REPO_ROOT, PATHS.sprintFullReports, state.sprintId);
  ensureDir(dir);
  const filePath = path.join(dir, "sprint-full-report.md");
  const dur =
    state.timeline.length > 0 && state.startedAt
      ? (Date.now() - new Date(state.startedAt).getTime()) / 1000
      : 0;

  const current = readSprintCurrent(state.sprintId);
  const lane = (k) =>
    (current.tickets && Array.isArray(current.tickets[k])
      ? current.tickets[k]
      : []);
  const doneTickets = lane("done");
  const deferredTickets = lane("deferred");
  const abandonedTickets = lane("abandoned");
  const releasedTickets = lane("released");
  const facts = closeFacts(state, current);
  const haltFiles = readHaltFiles(state.sprintId);
  const knownIssues = gauntletRecordFindings(state.sprintId);
  const waiting = (Array.isArray(state.betaDirectives) ? state.betaDirectives : []).filter(
    (d) => d && d.waits_for_operator,
  );
  const waitingBlock = waiting.length
    ? `**Waiting for the operator:** ${waiting.length} judge ESCALATE${waiting.length === 1 ? "" : "s"}\n` +
      waiting.map((d) => `- ${d.boundary || "(unknown boundary)"}: ${sanitizeBetaMessage(d.message) || "(no message)"}${d.ts ? ` (${d.ts})` : ""}`).join("\n") +
      "\n"
    : "";
  let body = `# /sprint:full report — ${state.sprintId}

**Title:** ${state.sprintTitle || "(unknown)"}
**Preset:** ${state.preset.preset_name}
**Started:** ${state.startedAt} (this leg only)
**Completed:** ${nowIso()}
**Total duration:** ${dur.toFixed(1)}s (this leg only)
**Cost estimate:** $${state.cost.cumulative.toFixed(2)} (this leg only; threshold $${state.cost.threshold.toFixed(2)}${state.cost.bumpedByAck ? ", bumped 2× via --cost-acknowledged" : ""})
**Outcome:** ${facts.outcome}
${facts.gaps.map((g) => `- ${g}\n`).join("")}${releaseCheckLine(state)}
${retroLine(state)}
${securityReviewLines(state)}${waitingBlock}
## Phase timeline

| # | Phase | Duration | Exit | Auto-approvals | Notes |
|---|---|---|---|---|---|
`;
  for (const row of state.timeline) {
    body += `| ${row.idx} | ${row.phase} | ${row.duration_ms}ms | ${row.exit_code} | ${row.auto_approvals_recorded || 0} | ${row.notes || ""} |\n`;
  }
  body += `
## Decisions auto-approved

${
  state.autoApprovals.length === 0
    ? "(none)"
    : state.autoApprovals
        .map((a) => `- ${a.level} for ${a.linked_to} (${a.ts})`)
        .join("\n")
}

## Tickets

- Done: ${doneTickets.length}${doneTickets.length ? ` (${doneTickets.join(", ")})` : ""}
- Released: ${releasedTickets.length}${releasedTickets.length ? ` (${releasedTickets.join(", ")})` : ""}
- Deferred: ${deferredTickets.length}${deferredTickets.length ? ` (${deferredTickets.join(", ")})` : ""}
- Abandoned: ${abandonedTickets.length}${abandonedTickets.length ? ` (${abandonedTickets.join(", ")})` : ""}

## Beta consultations

${
  state.betaConsultations.length === 0
    ? "(none — solo mode or skipped)"
    : state.betaConsultations
        .map(
          (c) =>
            `- ${c.phase_boundary}: ${c.verdict}` +
            `${c.beta_message ? ` — ${c.beta_message}` : ""} (${c.ts})`,
        )
        .join("\n")
}

## Halts (recoverable)

${
  haltFiles.length > 0
    ? haltFiles.map((h) => `- ${h.at}: ${h.phase}: ${h.reason}`).join("\n")
    : state.halts.length > 0
      ? state.halts.map((h) => `- ${h.phase}: ${h.halt_reason} → ${h.resume_command}`).join("\n")
      : facts.outcome === "done" ? "(none — clean run)" : "(no halts recorded)"
}
${
  knownIssues.length
    ? `\n## Known issues from the gauntlet\n\n${knownIssues.map((f) => `- ${f.kind}${f.detail ? `: ${f.detail}` : ""}${f.role ? ` (${f.role})` : ""}`).join("\n")}\n`
    : ""
}`;
  writeText(filePath, portableReportText(body), { force: true });
  emit("sprint_full_done", {
    sprint_id: state.sprintId,
    outcome: facts.outcome,
    gaps: facts.gaps,
    total_duration_ms: dur * 1000,
    tickets_done: doneTickets.length,
    tickets_released: releasedTickets.length,
    tickets_deferred: deferredTickets.length,
    tickets_abandoned: abandonedTickets.length,
    beta_consultations: state.betaConsultations.length,
    auto_approvals_total: state.autoApprovals.length,
    cumulative_cost_estimate: state.cost.cumulative,
    report_path: filePath,
  });
  return filePath;
}

function checkpoint(state, status, nextAction, resumeNotes, resumeCommand, outDir) {
  runHelper("scripts/sprint/checkpoint.js", checkpointArgs(state, status, nextAction, resumeNotes, resumeCommand, outDir));
}

function checkpointArgs(state, status, nextAction, resumeNotes, resumeCommand, outDir) {
  return [
    ...(outDir ? ["--out-dir", outDir] : []),
    "--sprint",
    state.sprintId,
    "--phase",
    state.currentPhase,
    "--command",
    "/sprint:full",
    "--status",
    status,
    "--last-completed-step",
    `sprint_full_${state.currentPhase}_${status}`,
    "--next-action",
    nextAction || `Continue /sprint:full --sprint ${state.sprintId} --resume`,
    "--resume-command",
    resumeCommand || `/sprint:full --sprint ${state.sprintId} --resume`,
    "--resume-notes",
    resumeNotes ||
      `phase=${state.currentPhase} status=${status} preset=${state.preset.preset_name}`,
    "--safe-to-continue",
    "true",
  ];
}

const BETA_VERDICTS = Object.freeze(["DECIDE", "DIRECTIVE", "ESCALATE"]);

function validateBetaVerdict(v) {
  return BETA_VERDICTS.includes(v);
}

const sanitizeBetaMessage = (m) => (m || "").replace(/[\r\n]+/g, " ").slice(0, 500);

function betaBoundariesPath(sprintId) {
  return path.join(
    REPO_ROOT,
    PATHS.sprintFullReports,
    sprintId,
    "beta-boundaries.json",
  );
}

function readClearedBetaBoundaries(sprintId) {
  try {
    const fp = betaBoundariesPath(sprintId);
    if (!fs.existsSync(fp)) return [];
    const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
    const arr = parsed && Array.isArray(parsed.cleared) ? parsed.cleared : [];
    return arr.filter((b) => PHASES.some((p) => `before_${p}` === b));
  } catch {
    return [];
  }
}

function readEscalatedBoundaries(sprintId) {
  try {
    const parsed = JSON.parse(fs.readFileSync(betaBoundariesPath(sprintId), "utf8"));
    const arr = parsed && Array.isArray(parsed.escalated) ? parsed.escalated : [];
    return arr.filter((b) => PHASES.some((p) => `before_${p}` === b));
  } catch {
    return [];
  }
}

function recordClearedBetaBoundary(sprintId, boundary, verdict) {
  try {
    const cleared = readClearedBetaBoundaries(sprintId);
    const escalated = readEscalatedBoundaries(sprintId).filter((b) => b !== boundary || !verdict);
    if (verdict === "ESCALATE") escalated.push(boundary);
    if (!cleared.includes(boundary)) cleared.push(boundary);
    const fp = betaBoundariesPath(sprintId);
    ensureDir(path.dirname(fp));
    fs.writeFileSync(
      fp,
      JSON.stringify(
        { schema: "mc/sprint-full/beta-boundaries/v1", sprint: sprintId, cleared, escalated, updated_at: nowIso() },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  } catch {
  }
}

const CONDUCTED_STEPS = Object.freeze([...new Set(Object.values(PHASE_TO_HOOK_STEPS).flat())]);

function conductedStepsPath(sprintId) {
  return path.join(REPO_ROOT, PATHS.sprintFullReports, sprintId, "conducted-steps.json");
}

function gitHead(root) {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" }).trim();
    return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

const toSlashes = (p) => String(p).split("\\").join("/");
const SPRINT_RECORD_PREFIXES = [`${toSlashes(PATHS.sprintRoot).replace(/\/+$/, "")}/`, "TRACKER.md", "trackers/"];

function gitFilesChanged(root, from, to) {
  try {
    const out = execFileSync("git", ["log", "-z", "--name-only", "--format=", `${from}..${to}`], { cwd: root, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return out.split(String.fromCharCode(0)).map((l) => l.replace(/^\n+/, "")).filter(Boolean);
  } catch {
    return null;
  }
}

function conductedStepsLedger(sprintId, opts = {}) {
  const file = opts.file || conductedStepsPath(sprintId);
  const headOf = typeof opts.head === "function" ? opts.head : () => gitHead(REPO_ROOT);
  const filesChanged = typeof opts.filesChanged === "function" ? opts.filesChanged : (from, to) => gitFilesChanged(REPO_ROOT, from, to);
  const buildLanded = (from) => {
    const now = headOf();
    if (!from || !now || now === from) return false;
    const files = filesChanged(from, now);
    if (!Array.isArray(files)) return false;
    return files.some((f) => !SPRINT_RECORD_PREFIXES.some((pre) => toSlashes(f).startsWith(pre)));
  };
  let entries = [];
  if (opts.resume) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (parsed && parsed.sprint === sprintId && Array.isArray(parsed.steps)) {
        entries = parsed.steps.filter((e) => e && CONDUCTED_STEPS.includes(e.step) && typeof e.dispatch === "boolean");
      }
    } catch {
      entries = [];
    }
  } else {
    try { fs.rmSync(file, { force: true }); } catch { }
  }
  const write = () => {
    try {
      ensureDir(path.dirname(file));
      fs.writeFileSync(file, JSON.stringify({ schema: "mc/sprint-full/conducted-steps/v1", sprint: sprintId, steps: entries, updated_at: nowIso() }, null, 2) + "\n", "utf8");
    } catch {
    }
  };
  const movedReason = (from, to) =>
    `the gauntlet review started on commit ${from} but HEAD moved to ${to} before it ended, so it is not counted as a review of either commit`;
  return {
    file,
    resumed: !!opts.resume,
    head() {
      return headOf();
    },
    ran(step, dispatch) {
      for (const e of entries) {
        if (e.step !== step || !(e.dispatch === true || e.dispatch === !!dispatch)) continue;
        if (step === "build" && e.outcome === "handed_off" && !buildLanded(e.head)) continue;
        if (step === "gauntlet") {
          if (e.moved_to !== undefined) {
            process.stderr.write(`[full.js] ${movedReason(e.head, e.moved_to)}; conducting the gauntlet again.\n`);
            continue;
          }
          const head = headOf();
          if (!head || e.head !== head) continue;
        }
        return e;
      }
      return null;
    },
    record(step, dispatch, findings, startHead, extra) {
      if (!CONDUCTED_STEPS.includes(step)) return;
      const entry = { step, dispatch: !!dispatch, at: nowIso() };
      if (step !== "gauntlet" && extra && typeof extra === "object") {
        if (typeof extra.outcome === "string") entry.outcome = extra.outcome;
        if (Array.isArray(extra.roles)) entry.roles = extra.roles;
        if (typeof extra.head === "string") entry.head = extra.head;
        if (extra.release_check && typeof extra.release_check === "object") entry.release_check = { release_id: extra.release_check.release_id || null, result: extra.release_check.result, reason: extra.release_check.reason || null, at: extra.release_check.at || null };
      }
      if (step === "gauntlet") {
        const head = headOf();
        if (!head || typeof startHead !== "string" || !startHead) return;
        entry.head = startHead;
        if (head !== startHead) {
          entry.moved_to = head;
          process.stderr.write(`[full.js] ${movedReason(startHead, head)}.\n`);
          entries = entries.filter((e) => e.step !== step).concat([entry]);
          write();
          return;
        }
      }
      const kept = (Array.isArray(findings) ? findings : []).filter((f) => f && typeof f.kind === "string");
      if (kept.length) entry.findings = kept;
      entries = entries.filter((e) => e.step !== step).concat([entry]);
      write();
    },
  };
}

function cliArg(s) {
  return /^[A-Za-z0-9_\-.,:/\\@%+=]+$/.test(s) ? s : `"${String(s).replace(/(["$`])/g, "\\$1")}"`;
}

function securityHandoffResumeCommand(sprintId, handoffFile) {
  return `/sprint:full --sprint ${sprintId} --resume --security-handoff ${cliArg(path.resolve(handoffFile))}`;
}

function maybeConsultBeta(state, boundary, args) {
  if (state.mode !== MODE.VIBE) return { ok: true, verdict: null };

  const hasVerdict =
    args && args.betaVerdict !== null && args.betaVerdict !== undefined;
  const verdictAppliesHere =
    hasVerdict &&
    (args.pendingPhase === null ||
      args.pendingPhase === undefined ||
      args.pendingPhase === boundary);

  if (!verdictAppliesHere) {
    const resumeCmd =
      `/sprint:full --sprint ${state.sprintId} --resume` +
      ` --pending-phase ${boundary}` +
      ` --beta-verdict <DECIDE|DIRECTIVE|ESCALATE>` +
      ` --beta-message "<response from Beta>"`;
    return {
      ok: false,
      halt_reason: "beta_consult_pending",
      boundary,
      message:
        `Beta consultation required at phase boundary '${boundary}'. ` +
        `Consult Beta (Alex β) about the upcoming phase, then resume: ${resumeCmd}`,
      resume_command: resumeCmd,
      next_human_action:
        `Consult Beta (Alex β) about '${boundary}', obtain a verdict ` +
        `(DECIDE | DIRECTIVE | ESCALATE), then resume with the verdict.`,
    };
  }

  const verdict = args.betaVerdict;
  if (!validateBetaVerdict(verdict)) {
    return {
      ok: false,
      halt_reason: "invalid_beta_verdict",
      boundary,
      message: `Unrecognized Beta verdict '${verdict}'. Must be DECIDE | DIRECTIVE | ESCALATE.`,
    };
  }
  const betaMessage = sanitizeBetaMessage(args.betaMessage);
  if (!betaMessage.trim()) {
    const resumeCmd =
      `/sprint:full --sprint ${state.sprintId} --resume` +
      ` --pending-phase ${boundary}` +
      ` --beta-verdict ${verdict}` +
      ` --beta-message "<Beta's actual rationale>"`;
    return {
      ok: false,
      halt_reason: "beta_message_required",
      boundary,
      beta_verdict: verdict,
      message:
        `Beta verdict '${verdict}' at phase boundary '${boundary}' was supplied with an empty beta_message. ` +
        `A consult without a rationale is a placeholder consult — refused at runtime. ` +
        `Re-consult Beta (Alex β) and resume with the real one-line rationale: ${resumeCmd}`,
      resume_command: resumeCmd,
      next_human_action:
        `Obtain Beta's actual rationale for the '${verdict}' verdict at '${boundary}', then resume with a non-empty --beta-message.`,
    };
  }

  const substanceGateOn = mcEnv.readEnv("BETA_SUBSTANCE_GATE") !== "off";
  if (substanceGateOn) {
    const m = betaMessage.trim();
    const tokenRe = /\b(DECIDE|DIRECTIVE|ESCALATE|DECISION|CLASS\s+[ABC]\b|conf(?:idence)?|0\.\d{2})\b/i;
    const groundRe = /\b(SP-\d|T-\d|EVT-|RI-\d|DP-|LRN-|L-20|ADR-|per\b|because\b|precedent|rubric|reversib|blast[- ]radius|trade-?off)\b/i;
    let cannedReason = null;
    if (m.length < 40) {
      cannedReason = `only ${m.length} chars (< 40) — too terse to be a real consult`;
    } else if (!tokenRe.test(m) && !groundRe.test(m)) {
      cannedReason = "no decision token nor grounding reference — boilerplate";
    }
    if (cannedReason) {
      const resumeCmd =
        `/sprint:full --sprint ${state.sprintId} --resume` +
        ` --pending-phase ${boundary}` +
        ` --beta-verdict ${verdict}` +
        ` --beta-message "<Beta's actual, specific rationale>"`;
      return {
        ok: false,
        halt_reason: "beta_message_non_substantive",
        boundary,
        beta_verdict: verdict,
        message:
          `Beta verdict '${verdict}' at phase boundary '${boundary}' was supplied with a NON-SUBSTANTIVE beta_message (${cannedReason}). ` +
          `Canned/boilerplate verdicts are refused at runtime (β verdicts must be real consults, not templated strings). ` +
          `Re-consult Beta (Alex β) for a specific, grounded rationale and resume: ${resumeCmd}`,
        resume_command: resumeCmd,
        next_human_action:
          `Obtain Beta's actual, specific rationale (the decision + WHY — reference the ticket/risk/precedent) for '${verdict}' at '${boundary}', then resume with a substantive --beta-message.`,
      };
    }
  }

  const ts = nowIso();
  const latencyMs = 0;
  const model = mcEnv.readEnv("BETA_MODEL") || "claude-opus-4-8";

  emit("sprint_full_beta_consult", {
    verdict,
    beta_message: betaMessage,
    latency_ms: latencyMs,
    model,
    phase_boundary: boundary,
    topic_tags: ["sprint_full_phase_boundary"],
    sprint_id: state.sprintId,
    ts,
    via_cli_resume: !!(args && args.resume),
    substance_gate: substanceGateOn ? "on" : "off",
  });

  state.betaConsultations.push({
    phase_boundary: boundary,
    verdict,
    beta_message: betaMessage,
    latency_ms: latencyMs,
    model,
    ts,
  });

  args.betaVerdict = null;
  args.betaMessage = null;
  if (args.pendingPhase === boundary) args.pendingPhase = null;

  if (verdict === "DECIDE") {
    return { ok: true, verdict: "DECIDE" };
  }

  if (verdict === "DIRECTIVE") {
    if (!state.betaDirectives) state.betaDirectives = [];
    state.betaDirectives.push({ boundary, message: betaMessage, ts });
    return { ok: true, verdict: "DIRECTIVE", directive: betaMessage };
  }

  if (verdict === "ESCALATE") {
    if (!state.betaDirectives) state.betaDirectives = [];
    state.betaDirectives.push({ boundary, message: betaMessage, ts, waits_for_operator: true });
    return { ok: true, verdict: "ESCALATE", waiting_action: betaMessage };
  }

  /* c8 ignore next */
  return { ok: false, halt_reason: "invalid_beta_verdict", boundary, message: `Unexpected verdict state for '${verdict}'.` };
}

function checkDesignWithoutRoster(sprintId) {
  try {
    const completionsPath = path.join(REPO_ROOT, PATHS.dispatchCompletionsFile);
    const hasLedger = fs.existsSync(completionsPath);
    let hasDesignRecord = false;
    if (hasLedger) {
      const lines = fs.readFileSync(completionsPath, "utf8").split(/\r?\n/).filter(Boolean);
      const _reqSig = mcEnv.readEnv("LIVENESS_REQUIRE_SIG") !== "0";
      hasDesignRecord = lines.some((line) => {
        try {
          const rec = JSON.parse(line);
          return rec.sprint === sprintId && rec.step === "design" && isVerifiedLivenessRecord(rec, { requireSignature: _reqSig });
        } catch { return false; }
      });
    }
    if (!hasDesignRecord) {
      emit("design_without_roster", {
        sprint_id: sprintId,
        ledger_exists: hasLedger,
        warning:
          "design artifacts scaffolded but no ε-dispatch roster records found for " +
          "design step — consult records may be telemetry-only (report-only, enforcer-ramp)",
        enforcement: "report-only",
      });
    }
  } catch {
  }
}

function phase1Plan(state, args) {
  state.currentPhase = "plan";
  mcEnv.setEnv("PHASE_ID", state.currentPhase);
  emit("sprint_full_phase_started", {
    sprint_id: state.sprintId,
    phase: "plan",
    phase_index: 0,
    cumulative_cost_estimate: state.cost.cumulative,
    ts: nowIso(),
  });
  const startTs = Date.now();

  const current = readYamlMaybe(
    path.join(
      REPO_ROOT,
      ".claude",
      "project",
      "sprint",
      "sprints",
      state.sprintId,
      "current.yaml",
    ),
  );

  const choice = budget.decideForSprint(state.sprintId, { explicit: args.profile, planned: !!(state.resuming && current && current.plan_contract) });
  state.profile = choice.profile;
  state.firstSprint = choice.firstSprint;
  process.stdout.write(`[sprint:full] ${choice.line}\n`);

  if (state.resuming && current && current.plan_contract) {
    state.planContractId = path.basename(current.plan_contract, ".yaml");
    state.sprintTitle = current.title;
    state.timeline.push({
      idx: 1,
      phase: "plan",
      duration_ms: 0,
      exit_code: 0,
      notes: "skipped (resume)",
    });
    state.cost.add("plan");
    return { ok: true, skipped: true };
  }

  const payloadGlob = `${REPO_ROOT}/.mc/plan-payload-*.json`;
  let payloadFile = null;
  try {
    const candidates = fs
      .readdirSync(path.join(REPO_ROOT, ".mc"))
      .filter((f) => f.startsWith("plan-payload-") && f.endsWith(".json"))
      .map((f) => path.join(REPO_ROOT, ".mc", f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    payloadFile = candidates[0] || null;
  } catch {
  }
  if (!payloadFile) {
    return {
      ok: false,
      halt_reason: "plan_payload_missing",
      message:
        "Phase 1 (plan) requires a payload JSON at .mc/plan-payload-*.json constructed by Alpha from the verbatim request. None found. /sprint:full's skill body is the right place to construct this — see .claude/commands/sprint/full.md.",
    };
  }

  try {
    const pl = JSON.parse(fs.readFileSync(payloadFile, "utf8"));
    if (pl && pl.sprint && pl.sprint !== state.sprintId) {
      return {
        ok: false,
        halt_reason: "plan_payload_sprint_mismatch",
        message:
          `Most-recent plan-payload (${path.basename(payloadFile)}) targets sprint '${pl.sprint}', ` +
          `not '${state.sprintId}'. The skill body likely skipped item 1 of "Step 1 — Skill body ` +
          `responsibilities" in .claude/commands/sprint/full.md (write .mc/plan-payload-<slug>.json ` +
          `for THIS sprint) — Phase 1 (plan) would plan the WRONG sprint. ` +
          `Write the correct payload for ${state.sprintId}, then resume.`,
      };
    }
  } catch {
  }

  const res = runHelper("scripts/sprint/plan.js", [
    "--sprint",
    state.sprintId,
    "--payload",
    payloadFile,
  ]);
  state.cost.add("plan");
  if (res.code !== 0) {
    return {
      ok: false,
      halt_reason: "plan_payload_invalid",
      message: `scripts/sprint/plan.js exited ${res.code}.\nstderr: ${res.stderr}`,
    };
  }
  const pcMatch = (res.stdout || "").match(/plan-contract:.*?(PC-\d{8}-\d{4})/);
  if (pcMatch) state.planContractId = pcMatch[1];

  if (state.planContractId) {
    const pcPath = path.join(
      REPO_ROOT,
      ".claude",
      "project",
      "sprint",
      "plan-contracts",
      `${state.planContractId}.yaml`,
    );
    const pc = readYamlMaybe(pcPath);
    if (pc) {
      const status =
        (pc.plan_quality && pc.plan_quality.status) || "needs_design";
      state.planQuality = status;
      state.planContractScope = pc.scope ? pc.scope.size : "m";
      if (status !== "pass" && status !== "needs_design") {
        return {
          ok: false,
          halt_reason: "plan_quality_fail",
          message: `Plan Contract ${state.planContractId} returned plan_quality=${status}. Blocking questions need operator input. See ${pc.tracker_paths && pc.tracker_paths.plan_contract}#open_questions.blocking.`,
        };
      }
    }
  }

  const dur = Date.now() - startTs;
  state.timeline.push({
    idx: 1,
    phase: "plan",
    duration_ms: dur,
    exit_code: 0,
    notes: state.planContractId
      ? `PC=${state.planContractId} quality=${state.planQuality}`
      : "",
  });
  emit("sprint_full_phase_completed", {
    sprint_id: state.sprintId,
    phase: "plan",
    duration_ms: dur,
    helper_exit_code: 0,
    auto_approvals_recorded: 0,
  });
  checkpoint(
    state,
    "running",
    `Phase 2: design (--documentation-scale ${deriveDocScale(state)})`,
    `Plan Contract ${state.planContractId} created`,
  );
  if (state.cost.exceeded()) {
    return {
      ok: false,
      halt_reason: "cost_threshold",
      message: `Cumulative cost estimate $${state.cost.cumulative.toFixed(2)} exceeds threshold $${state.cost.threshold.toFixed(2)}.`,
    };
  }
  return { ok: true };
}

function deriveDocScale(state) {
  if (state.documentationScale && state.documentationScale !== "auto") {
    return state.documentationScale;
  }
  const map = { xs: "xs", s: "s", m: "m", l: "m", xl: "l" };
  return map[state.planContractScope || "m"] || "m";
}

const DIRECTION_REL = "_requirements/01-design-system/DIRECTION.md";

function hasScreens(sprintId) {
  if (["src/app", "app"].some((d) => fs.existsSync(path.join(REPO_ROOT, d)))) return true;
  return sprintComposition(sprintId).unit_types.includes("ui");
}

function phase2Design(state) {
  state.currentPhase = "design";
  mcEnv.setEnv("PHASE_ID", state.currentPhase);

  if (state.resuming) {
    const currentPath = path.join(
      REPO_ROOT,
      ".claude",
      "project",
      "sprint",
      "sprints",
      state.sprintId,
      "current.yaml",
    );
    const cur = readYamlMaybe(currentPath) || {};
    const buckets = cur.tickets || {};
    const tixCount =
      (buckets.ready_for_execution || []).length +
      (buckets.in_progress || []).length +
      (buckets.done || []).length +
      (buckets.deferred || []).length +
      (buckets.proposed || []).length +
      (buckets.planned || []).length +
      (buckets.designed || []).length;
    if (tixCount > 0) {
      state.timeline.push({
        idx: 2,
        phase: "design",
        duration_ms: 0,
        exit_code: 0,
        notes: `resume: ${tixCount} ticket(s) already minted — skipping rescaffold + halt`,
      });
      emit("sprint_full_phase_completed", {
        sprint_id: state.sprintId,
        phase: "design",
        duration_ms: 0,
        helper_exit_code: 0,
        auto_approvals_recorded: 0,
        notes: "skipped on resume (tickets exist)",
      });
      return { ok: true, skipped: true };
    }
  }

  emit("sprint_full_phase_started", {
    sprint_id: state.sprintId,
    phase: "design",
    phase_index: 1,
    cumulative_cost_estimate: state.cost.cumulative,
    ts: nowIso(),
  });
  const startTs = Date.now();
  const scale = deriveDocScale(state);
  if (hasScreens(state.sprintId)) {
    const look = runHelper("scripts/first-build/design.js", ["--sprint", state.sprintId]);
    const said = String((look.code === 0 ? look.stdout : look.stderr || look.stdout) || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() || "";
    process.stdout.write(
      look.code === 0
        ? `[sprint:full] ${said || "design: the step ran"}\n`
        : `[sprint:full] design: the direction step did not run (exit ${look.code}${said ? `: ${said.slice(0, 200)}` : ""}); the sprint goes on.\n`,
    );
  }
  const res = runHelper("scripts/sprint/design.js", [
    "--sprint",
    state.sprintId,
    "--documentation-scale",
    scale,
  ]);
  state.cost.add("design");
  if (res.code !== 0) {
    return {
      ok: false,
      halt_reason: "design_scaffold_failed",
      message: `scripts/sprint/design.js exited ${res.code}.\nstderr: ${res.stderr}`,
    };
  }
  if (state.epsilonDispatch) checkDesignWithoutRoster(state.sprintId);
  const dur = Date.now() - startTs;
  state.timeline.push({
    idx: 2,
    phase: "design",
    duration_ms: dur,
    exit_code: 0,
    notes: `scale=${scale}; skill body owns hand-edit + ticket minting`,
  });
  emit("sprint_full_phase_completed", {
    sprint_id: state.sprintId,
    phase: "design",
    duration_ms: dur,
    helper_exit_code: 0,
    auto_approvals_recorded: 0,
  });
  checkpoint(
    state,
    "halted",
    `Skill body: review design scaffold, fill placeholders, mint tickets via ticket.js, then /sprint:full --sprint ${state.sprintId} --resume`,
    `Design scaffolded at scale=${scale}; awaiting ticket minting`,
  );
  if (state.cost.exceeded()) {
    return {
      ok: false,
      halt_reason: "cost_threshold",
      message: `Cumulative cost estimate $${state.cost.cumulative.toFixed(2)} exceeds threshold $${state.cost.threshold.toFixed(2)}.`,
    };
  }
  return {
    ok: false,
    halt_reason: "tickets_pending",
    message:
      `Phase 2 (design) scaffolded requirements at scale=${scale}. ` +
      `The skill body must now: (1) review and fill the rendered templates in ` +
      `.claude/project/sprint/requirements/${state.sprintId}/, ` +
      `(2) mint tickets via \`node scripts/sprint/ticket.js create --sprint ${state.sprintId} --title "<title>" --type <type> --risk <level>\` ` +
      `for each story, setting status=ready_for_execution. ` +
      `Then resume: \`/sprint:full --sprint ${state.sprintId} --resume\`.`,
    next_human_action: `Review design scaffold, fill placeholders, mint tickets, then run: /sprint:full --sprint ${state.sprintId} --resume`,
    resume_command: `/sprint:full --sprint ${state.sprintId} --resume`,
  };
}

// ── Phase 3: execute ─────────────────────────────────────────────────

function phase3Execute(state) {
  state.currentPhase = "execute";
  mcEnv.setEnv("PHASE_ID", state.currentPhase);
  emit("sprint_full_phase_started", {
    sprint_id: state.sprintId,
    phase: "execute",
    phase_index: 2,
    cumulative_cost_estimate: state.cost.cumulative,
    ts: nowIso(),
  });
  const startTs = Date.now();

  const esdGate = runHelper("scripts/sprint/external-service.js", [
    "gate",
    "--phase",
    "execute",
  ]);
  if (esdGate.code !== 0) {
    return {
      ok: false,
      halt_reason: "esd_signup",
      message: `external-service.js gate failed.\nstderr: ${esdGate.stderr}\nstdout: ${esdGate.stdout}`,
    };
  }

  const currentPath = path.join(
    REPO_ROOT,
    ".claude",
    "project",
    "sprint",
    "sprints",
    state.sprintId,
    "current.yaml",
  );
  const current = readYamlMaybe(currentPath) || {};
  const ready = (
    (current.tickets && current.tickets.ready_for_execution) ||
    []
  ).slice();
  const done = ((current.tickets && current.tickets.done) || []).slice();
  const deferred = (
    (current.tickets && current.tickets.deferred) ||
    []
  ).slice();
  const inProgress = (
    (current.tickets && current.tickets.in_progress) ||
    []
  ).slice();
  const allTicketsAccountedFor =
    ready.length === 0 &&
    inProgress.length === 0 &&
    (done.length > 0 || deferred.length > 0);
  if (ready.length === 0 && inProgress.length > 0) {
    state.timeline.push({
      idx: 3,
      phase: "execute",
      duration_ms: 0,
      exit_code: 1,
      notes: `${inProgress.length} ticket(s) still in progress, none ready — halting until they are marked done`,
    });
    const markDone = (t) => `node scripts/sprint/ticket.js update --sprint ${state.sprintId} --id ${t} --status done --add-commit <sha>`;
    const message = `Phase 3 (execute) found ${inProgress.length} ticket(s) still in progress for sprint ${state.sprintId}, none ready: ${inProgress.join(", ")}.`;
    return {
      ok: false,
      halt_reason: "tickets_in_progress",
      message,
      next_human_action:
        `${message} When its commits are on the sprint branch, mark each ticket done: ${inProgress.map(markDone).join(" ; ")} . ` +
        `Then resume with /sprint:full --sprint ${state.sprintId} --resume.`,
    };
  }
  if (ready.length === 0 && !allTicketsAccountedFor) {
    state.timeline.push({
      idx: 3,
      phase: "execute",
      duration_ms: 0,
      exit_code: 1,
      notes:
        "0 ready_for_execution tickets and 0 done — halting (skill body must mint tickets via /sprint:design)",
    });
    return {
      ok: false,
      halt_reason: "no_tickets_ready",
      message:
        `Phase 3 (execute) found 0 tickets in ready_for_execution AND 0 in done/deferred for sprint ${state.sprintId}. ` +
        `This means /sprint:design scaffolded the requirement templates but the skill body (Alpha) did not mint tickets. ` +
        `Action: (a) hand-edit .claude/project/sprint/requirements/${state.sprintId}/{prd,acceptance-criteria,granular-stories,...}.md to reflect real scope, then (b) mint tickets via \`node scripts/sprint/ticket.js create --sprint ${state.sprintId} --title "<title>" ...\` setting status=ready_for_execution. Resume with \`/sprint:full --sprint ${state.sprintId} --resume\`.`,
    };
  }
  if (ready.length === 0 && allTicketsAccountedFor) {
    state.timeline.push({
      idx: 3,
      phase: "execute",
      duration_ms: 0,
      exit_code: 0,
      notes: `resume: ${done.length} done, ${deferred.length} deferred — advancing`,
    });
    return { ok: true };
  }

  const uiReady = ready.filter((id) => {
    const t = readYamlMaybe(path.join(SPRINT.tickets, `${id}.yaml`));
    return !!t && String(t.unit_type || "").toLowerCase() === "ui";
  });
  if (uiReady.length && !fs.existsSync(path.join(REPO_ROOT, DIRECTION_REL))) {
    const command = `node scripts/first-build/design.js --sprint ${state.sprintId}`;
    const message = `Phase 3 (execute) did not hand ${uiReady.join(", ")} to a builder: ${DIRECTION_REL} is absent, and a screen is built from it. Write it with: ${command}`;
    return {
      ok: false,
      halt_reason: "design_direction_missing",
      message,
      next_human_action: `Run ${command} , then /sprint:full --sprint ${state.sprintId} --resume.`,
    };
  }

  const policy = state.preset.stop_condition_policy;
  let autoApprovalsThisPhase = 0;
  for (const ticketId of ready) {
    runHelper("scripts/sprint/ticket.js", [
      "update",
      "--sprint",
      state.sprintId,
      "--id",
      ticketId,
      "--status",
      "in_progress",
      "--owner-agent",
      "alpha",
    ]);

    state.cost.add("execute", 1);
    if (state.cost.exceeded()) {
      return {
        ok: false,
        halt_reason: "cost_threshold",
        message: `Cumulative cost estimate $${state.cost.cumulative.toFixed(2)} exceeds threshold $${state.cost.threshold.toFixed(2)}.`,
      };
    }
  }

  const dur = Date.now() - startTs;
  state.timeline.push({
    idx: 3,
    phase: "execute",
    duration_ms: dur,
    exit_code: 0,
    auto_approvals_recorded: autoApprovalsThisPhase,
    notes: `${ready.length} ticket(s) handed off to Ralph loops`,
  });
  emit("sprint_full_phase_completed", {
    sprint_id: state.sprintId,
    phase: "execute",
    duration_ms: dur,
    helper_exit_code: 0,
    auto_approvals_recorded: autoApprovalsThisPhase,
  });
  checkpoint(
    state,
    "running",
    "Phase 4: release-prep (prepare + check, never deploy)",
    `Execute handed off ${ready.length} ticket(s)`,
  );
  return { ok: true };
}

function findExistingStagingRelease(sprintId, target) {
  try {
    const releasesDir = path.join(REPO_ROOT, PATHS.sprintReleases);
    if (!fs.existsSync(releasesDir)) return null;
    const files = fs
      .readdirSync(releasesDir)
      .filter((f) => /^RL-\d{8}-\d{3,4}\.yaml$/.test(f));
    for (const f of files) {
      const rel = readYamlMaybe(path.join(releasesDir, f));
      if (!rel || rel.sprint !== sprintId) continue;
      const recTarget = rel.deployment_target || rel.deployment_environment;
      if (recTarget === "production") continue;
      if (recTarget === target) return rel.id || path.basename(f, ".yaml");
    }
    return null;
  } catch {
    return null;
  }
}

function workOnOriginMain(root = REPO_ROOT, sinceIso = null, baseCommit = null) {
  const git = (...argv) =>
    spawnSync("git", ["-C", root, ...argv], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  try {
    let range;
    if (baseCommit) {
      if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(baseCommit))) return false;
      if (git("merge-base", "--is-ancestor", baseCommit, "HEAD").status !== 0) return false;
      range = [`${baseCommit}..HEAD`];
    } else {
      const since = sinceIso ? new Date(sinceIso) : null;
      if (!since || !Number.isFinite(since.getTime())) return false;
      range = [`--since=${since.toISOString()}`, "HEAD"];
    }
    const revList = (...extra) => {
      const r = git("rev-list", ...range, ...extra);
      return r.status === 0 ? r.stdout.split(/\s+/).filter(Boolean) : null;
    };
    const own = revList();
    if (!own || own.length === 0) return false;
    const notOnMain = revList("^origin/main");
    return Array.isArray(notOnMain) && notOnMain.length === 0;
  } catch {
    return false;
  }
}

function releaseRefusalReason(res) {
  const text = portableReportText(`${res.stderr || ""}\n${res.stdout || ""}`);
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l) || `release.js check exited ${res.code}`;
  return line.replace(/^\/sprint:release:\s*/, "").replace(/^refused\s*[—-]\s*/, "").replace(/\.$/, "");
}

function recordedCheckResult(releaseId) {
  const record = readYamlMaybe(path.join(REPO_ROOT, PATHS.sprintReleases, `${releaseId}.yaml`));
  if (record && record.last_check_result === "passed") return { result: "passed", reason: null };
  const why = record ? record.last_check_reason || "the release record does not say it passed" : "the release record could not be read";
  return { result: "incomplete", reason: portableReportText(String(why)) };
}

function runReleaseCheck(state, releaseId, run) {
  const res = run("scripts/sprint/release.js", ["check", "--id", releaseId]);
  const checked = res.code === 0 ? recordedCheckResult(releaseId) : { result: "refused", reason: releaseRefusalReason(res) };
  state.releaseCheck = { release_id: releaseId, ...checked, at: nowIso() };
  emit("sprint_full_release_check", { sprint_id: state.sprintId, release_id: releaseId, result: state.releaseCheck.result, reason: state.releaseCheck.reason });
  return state.releaseCheck;
}

function phase4ReleasePrep(state, opts = {}) {
  const run = typeof opts.runHelper === "function" ? opts.runHelper : runHelper;
  const cp = typeof opts.checkpoint === "function" ? opts.checkpoint : checkpoint;
  state.currentPhase = "release-prep";
  mcEnv.setEnv("PHASE_ID", state.currentPhase);
  emit("sprint_full_phase_started", {
    sprint_id: state.sprintId,
    phase: "release-prep",
    phase_index: 3,
    cumulative_cost_estimate: state.cost.cumulative,
    ts: nowIso(),
  });
  const startTs = Date.now();

  const currentPath = path.join(
    REPO_ROOT,
    ".claude",
    "project",
    "sprint",
    "sprints",
    state.sprintId,
    "current.yaml",
  );
  const currentForCheck = readYamlMaybe(currentPath) || {};
  const ticketsDone = (
    (currentForCheck.tickets && currentForCheck.tickets.done) ||
    []
  ).slice();
  const ticketsDeferred = (
    (currentForCheck.tickets && currentForCheck.tickets.deferred) ||
    []
  ).slice();
  if (ticketsDone.length === 0 && ticketsDeferred.length === 0) {
    return {
      ok: false,
      halt_reason: "no_tickets_done",
      message:
        `Phase 4 (release-prep) refuses to mint a release record for sprint ${state.sprintId}: 0 tickets in 'done' and 0 in 'deferred'. ` +
        `A release for zero completed work is not a release. ` +
        `Action: complete at least one ticket (mark it 'done' via \`node scripts/sprint/ticket.js update --sprint ${state.sprintId} --id <T-id> --status done\`), or formally abandon the sprint via /sprint:retrospective with no release. ` +
        `Resume with \`/sprint:full --sprint ${state.sprintId} --resume\`.`,
    };
  }

  if (!budget.releasePrepRuns(state.profile, state.firstSprint)) {
    const reason = "the light profile leaves the release step out of a first sprint";
    state.releaseCheck = { release_id: null, result: "not_needed", reason, at: nowIso() };
    process.stdout.write(`[sprint:full] release-prep skipped: ${reason}; --profile full includes it.\n`);
    const dur = Date.now() - startTs;
    state.timeline.push({ idx: 4, phase: "release-prep", duration_ms: dur, exit_code: 0, auto_approvals_recorded: 0, notes: `skipped: ${reason}` });
    emit("sprint_full_phase_completed", { sprint_id: state.sprintId, phase: "release-prep", duration_ms: dur, helper_exit_code: 0, auto_approvals_recorded: 0, notes: "skipped: light profile, first sprint" });
    cp(state, "running", "Phase 5: retrospective", reason);
    return { ok: true, skipped: true, reason: "light_first_sprint" };
  }

  const onMain = typeof opts.onMain === "function" ? opts.onMain : workOnOriginMain;
  if (onMain(REPO_ROOT, currentForCheck.created_at, currentForCheck.base_commit)) {
    state.releaseCheck = { release_id: null, result: "not_needed", reason: "work already on origin/main, so there is no release record to check", at: nowIso() };
    const dur = Date.now() - startTs;
    state.timeline.push({
      idx: 4,
      phase: "release-prep",
      duration_ms: dur,
      exit_code: 0,
      auto_approvals_recorded: 0,
      notes: "work already on origin/main — no release record; close is the store update",
    });
    emit("sprint_full_phase_completed", {
      sprint_id: state.sprintId,
      phase: "release-prep",
      duration_ms: dur,
      helper_exit_code: 0,
      auto_approvals_recorded: 0,
      notes: "skipped: work already on origin/main",
    });
    cp(state, "running", "Phase 5: retrospective", "work already on origin/main — release-prep skipped");
    return { ok: true, skipped: true, reason: "on_main" };
  }

  const levels = state.preset.pre_authorized_approval_levels || [];
  const includesReleaseApproval = levels.includes("release_approval_required");
  const targets = state.preset.release_approval_targets || [];
  const target = "staging";
  const isNonProductionTarget = target !== "production";
  const canAutoApprove =
    includesReleaseApproval && targets.includes(target) && isNonProductionTarget;
  if (!canAutoApprove) {
    return {
      ok: false,
      halt_reason: "approval_beyond_preset",
      message: `release_approval_required is outside preset '${state.preset.preset_name}' pre-authorization (or target '${target}' not in release_approval_targets). Operator action: record approval via scripts/sprint/release.js approve, OR re-run with --autonomy aggressive (subject to hard ceilings — never auto-deploys to production).`,
    };
  }

  const existingRelease = findExistingStagingRelease(state.sprintId, target);
  if (existingRelease) {
    runReleaseCheck(state, existingRelease, run);
    emit("sprint_full_release_prep_resume_skip", {
      sprint_id: state.sprintId,
      release_id: existingRelease,
      target,
      ts: nowIso(),
    });
    const dur = Date.now() - startTs;
    state.timeline.push({
      idx: 4,
      phase: "release-prep",
      duration_ms: dur,
      exit_code: 0,
      auto_approvals_recorded: 0,
      notes: `resume: release record ${existingRelease} already prepared (target=${target}) — skipping prepare; release check ${state.releaseCheck.result}`,
    });
    emit("sprint_full_phase_completed", {
      sprint_id: state.sprintId,
      phase: "release-prep",
      duration_ms: dur,
      helper_exit_code: 0,
      auto_approvals_recorded: 0,
      notes: "skipped on resume (release record exists)",
    });
    cp(
      state,
      "running",
      "Phase 5: retrospective",
      `resume: release record already prepared — skipping (target=${target})`,
    );
    process.stdout.write(
      `resume: release record already prepared (${existingRelease}) — skipping\n`,
    );
    return { ok: true, skipped: true };
  }

  const prepRes = run("scripts/sprint/release.js", [
    "prepare",
    "--title",
    state.sprintTitle || `Sprint ${state.sprintId}`,
    "--version",
    `${state.sprintId}-staging`,
    "--target",
    target,
  ]);
  state.cost.add("release-prep");
  if (prepRes.code === 3) {
    return {
      ok: false,
      halt_reason: "regression_seed_failed",
      message:
        `Phase 4 (release-prep) blocked by the regression-seed gate for sprint ${state.sprintId}.\n` +
        `${prepRes.stdout || ""}${prepRes.stderr || ""}` +
        `\nResume after fixing with \`/sprint:full --sprint ${state.sprintId} --resume\`.`,
    };
  }
  if (prepRes.code !== 0) {
    return {
      ok: false,
      halt_reason: "release_prepare_failed",
      message: `release.js prepare exited ${prepRes.code}.\nstderr: ${prepRes.stderr}`,
    };
  }
  const preparedIds = [...String(prepRes.stdout || "").matchAll(/^release prepared:[ \t]*(RL-\d{8}-\d{3,4})[ \t]*\r?$/gm)];
  const releaseId = preparedIds.length ? preparedIds[preparedIds.length - 1][1] : findExistingStagingRelease(state.sprintId, target);
  if (releaseId) {
    runReleaseCheck(state, releaseId, run);
  } else {
    state.releaseCheck = { release_id: null, result: "refused", reason: "release.js prepare did not report a release id, so there was nothing to check", at: nowIso() };
  }

  const dur = Date.now() - startTs;
  state.timeline.push({
    idx: 4,
    phase: "release-prep",
    duration_ms: dur,
    exit_code: 0,
    auto_approvals_recorded: 0,
    notes: `prepared for target=${target}; release check ${state.releaseCheck.result}${state.releaseCheck.reason ? ` (${state.releaseCheck.reason})` : ""}; deploy is operator-invoked`,
  });
  emit("sprint_full_phase_completed", {
    sprint_id: state.sprintId,
    phase: "release-prep",
    duration_ms: dur,
    helper_exit_code: 0,
    auto_approvals_recorded: 0,
  });
  cp(
    state,
    "running",
    "Phase 5: retrospective",
    `Release prepared (target=${target}); release check ${state.releaseCheck.result}`,
  );
  return { ok: true };
}

function flipActiveSprintsStatusForRetro(sprintId) {
  try {
    const reg = readYamlMaybe(SPRINT.activeRegistry);
    if (!reg || !Array.isArray(reg.sprints)) return { changed: false, reason: "no_registry" };
    const entry = reg.sprints.find((s) => s.id === sprintId);
    if (!entry) return { changed: false, reason: "not_in_registry" };
    if (["closed", "abandoned", "retrospected"].includes(entry.status)) {
      return { changed: false, reason: "already_terminal", from: entry.status };
    }
    const prev = entry.status;
    const now = nowIso();
    entry.status = "closed";
    entry.updated_at = now;
    reg.updated_at = now;
    writeYaml(SPRINT.activeRegistry, reg);
    return { changed: true, from: prev, to: "closed", reason: "ok" };
  } catch (err) {
    return { changed: false, reason: `error: ${err.message}` };
  }
}

function phase5Retro(state) {
  state.currentPhase = "retro";
  mcEnv.setEnv("PHASE_ID", state.currentPhase);
  emit("sprint_full_phase_started", {
    sprint_id: state.sprintId,
    phase: "retro",
    phase_index: 4,
    cumulative_cost_estimate: state.cost.cumulative,
    ts: nowIso(),
  });
  flipActiveSprintsStatusForRetro(state.sprintId);
  const startTs = Date.now();
  const res = runHelper("scripts/sprint/retrospective.js", [
    "--sprint",
    state.sprintId,
    "--signed-off-by",
    "alpha",
    "--no-synth",
  ]);
  state.cost.add("retro");
  try {
    const retroText = res.code === 0 ? fs.readFileSync(path.join(SPRINT.history, state.sprintId, "retro.md"), "utf8") : null;
    state.retro = retroText === null
      ? { written: false, skeleton: false, detail: `the retrospective exited ${res.code}` }
      : { written: true, skeleton: retroText.includes("<TO FILL>") };
  } catch {
    state.retro = { written: false, skeleton: false, detail: "no retro.md on disk" };
  }
  const dur = Date.now() - startTs;
  state.timeline.push({
    idx: 5,
    phase: "retro",
    duration_ms: dur,
    exit_code: res.code,
    notes:
      res.code === 0
        ? "retro.yaml + retro.md written"
        : `retro exited ${res.code} (skeleton fallback)`,
  });
  emit("sprint_full_phase_completed", {
    sprint_id: state.sprintId,
    phase: "retro",
    duration_ms: dur,
    helper_exit_code: res.code,
    auto_approvals_recorded: 0,
  });
  return { ok: true };
}

function runPhaseLoop(state, args, deps) {
  const sprintId = state.sprintId;
  const phaseFns = deps.phaseFns;
  const pendingIdx = Number.isInteger(deps.pendingIdx) ? deps.pendingIdx : -1;
  const io = {
    writeHaltReport,
    checkpoint,
    heartbeat: (id, patch) => heartbeat.emit(id, patch),
    ...(deps.io || {}),
  };
  const conducted = conductedStepsLedger(sprintId, { resume: !!args.resume, file: deps.conductedFile, head: deps.head });

  const clearedBoundaries = args.resume ? readClearedBetaBoundaries(sprintId) : [];

  for (let i = 0; i < phaseFns.length; i++) {
    const boundary = `before_${PHASES[i]}`;
    const alreadyCleared =
      args.resume && clearedBoundaries.includes(boundary);
    const beforePending = args.resume && pendingIdx !== -1 && i < pendingIdx;
    const answersEscalation =
      args.pendingPhase === boundary && !!args.betaVerdict && readEscalatedBoundaries(sprintId).includes(boundary);
    if ((alreadyCleared || beforePending) && !answersEscalation) {
    } else if (!budget.judgeAsksAt(state.profile, i)) {
      if (state.mode === MODE.VIBE) {
        state.betaConsultations.push({ phase_boundary: boundary, verdict: "FOLDED", beta_message: "folded into the plan consult (light profile)", ts: nowIso() });
        emit("sprint_full_beta_folded", { sprint_id: sprintId, phase_boundary: boundary, into: `before_${PHASES[0]}` });
      }
    } else {
      const consult = maybeConsultBeta(state, boundary, args);
      if (!consult.ok) {
        state.halts.push({
          phase: state.currentPhase,
          halt_reason: consult.halt_reason,
          resume_command:
            consult.resume_command || `/sprint:full --sprint ${sprintId} --resume`,
        });
        state.outcome = `halted:${consult.halt_reason}`;
        io.heartbeat(sprintId, { phase: state.currentPhase, status: "halted", reason: consult.halt_reason });
        const haltPath = io.writeHaltReport(state, consult);
        process.stderr.write(
          `/sprint:full halted (${consult.halt_reason}). See ${haltPath}\n`,
        );
        io.checkpoint(
          state,
          "halted",
          consult.message || "halt",
          `halt_reason=${consult.halt_reason}`,
        );
        return 1;
      }
      if (consult.verdict) {
        recordClearedBetaBoundary(sprintId, boundary, consult.verdict);
        clearedBoundaries.push(boundary);
      }
    }
    io.heartbeat(sprintId, { phase: PHASES[i], status: "running" });
    let result = phaseFns[i]();
    if (result.ok && state.profile === "light" && openEscalations(state).includes(`before_${PHASES[0]}`)) {
      const command = `/sprint:full --sprint ${sprintId} --resume --pending-phase before_${PHASES[0]} --beta-verdict <DECIDE|DIRECTIVE> --beta-message "<the answer>"`;
      result = {
        ok: false,
        halt_reason: "beta_escalate",
        message: `The judge answered ESCALATE at the plan consult, so the sprint stops for the operator. After the operator decides: ${command}`,
        next_human_action: `Take the judge's question to the operator, then resume: ${command}`,
        resume_command: command,
      };
    }
    if (!result.ok) {
      state.halts.push({
        phase: state.currentPhase,
        halt_reason: result.halt_reason,
        resume_command: `/sprint:full --sprint ${sprintId} --resume`,
      });
      state.outcome = `halted:${result.halt_reason}`;
      io.heartbeat(sprintId, { phase: state.currentPhase, status: "halted", reason: result.halt_reason });
      const haltPath = io.writeHaltReport(state, result);
      process.stderr.write(
        `/sprint:full halted (${result.halt_reason}). See ${haltPath}\n`,
      );
      io.checkpoint(
        state,
        "halted",
        result.message || "halt",
        `halt_reason=${result.halt_reason}`,
      );
      return 1;
    }
    const consultResult = emitPhaseConsults(sprintId, PHASES[i], { epsilon: state.epsilon, epsilonDispatch: state.epsilonDispatch, gauntletPackage: state.gauntletPackage, securityHandoff: state.securityHandoff, conducted, releaseCheck: state.releaseCheck || null });
    if (consultResult && consultResult.ok === false) {
      const resumeCommand = consultResult.resume_command || `/sprint:full --sprint ${sprintId} --resume`;
      state.halts.push({
        phase: state.currentPhase,
        halt_reason: consultResult.halt_reason,
        resume_command: resumeCommand,
      });
      state.outcome = `halted:${consultResult.halt_reason}`;
      io.heartbeat(sprintId, { phase: state.currentPhase, status: "halted", reason: consultResult.halt_reason });
      const offTree = SECURITY_HUNTER_HALTS.includes(consultResult.halt_reason) ? offTreeHaltDir(sprintId) : null;
      const haltPath = offTree ? io.writeHaltReport(state, consultResult, offTree) : io.writeHaltReport(state, consultResult);
      process.stderr.write(
        `/sprint:full halted (${consultResult.halt_reason}). See ${haltPath}\n`,
      );
      io.checkpoint(
        state,
        "halted",
        consultResult.message || "halt",
        `halt_reason=${consultResult.halt_reason}`,
        resumeCommand,
        ...(offTree ? [offTree] : []),
      );
      return 1;
    }
    if (consultResult && Array.isArray(consultResult.findings) && consultResult.findings.length) {
      state.findings = [...(Array.isArray(state.findings) ? state.findings : []), ...consultResult.findings];
    }
  }

  return 0;
}

function laneBranchRef(root, ref) {
  if (!ref || String(ref).startsWith("-") || /^(HEAD|@)$/i.test(String(ref))) return null;
  const r = spawnSync("git", ["-C", root, "rev-parse", "--symbolic-full-name", String(ref)], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  const full = r.status === 0 ? r.stdout.trim() : "";
  if (!/^refs\/(heads|remotes)\/\S+$/.test(full)) return null;
  if (/^refs\/heads\/(main|master)$|^refs\/remotes\/[^/]+\/(main|master|HEAD)$/.test(full)) return null;
  return full;
}

function closeOnMainProof(root, { sha, branch = null, recordedBranches = [], evidence = null }) {
  const git = (...argv) =>
    spawnSync("git", ["-C", root, ...argv], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  const refuse = (reason, message) => ({ ok: false, reason, message });

  if (!/^[0-9a-f]{7,64}$/i.test(String(sha))) {
    return refuse("sha_unresolved", `'${sha}' is not a commit id.`);
  }
  const parsed = git("rev-parse", "--verify", "--quiet", `${sha}^{commit}`);
  if (parsed.status !== 0) return refuse("sha_unresolved", `commit '${sha}' does not resolve in ${root}.`);
  const commit = parsed.stdout.trim();
  if (git("merge-base", "--is-ancestor", commit, "origin/main").status !== 0) {
    return refuse("not_on_origin_main", `commit ${commit} is not reachable from origin/main (run \`git fetch origin\` first if it landed recently).`);
  }

  const lanes = new Map();
  let named = null;
  if (branch !== null) {
    const full = laneBranchRef(root, branch);
    if (!full) return refuse("branch_unusable", `--branch '${branch}' is not a lane branch that resolves here (the main line, HEAD, tags and commit ids do not count).`);
    lanes.set(full, branch);
    named = branch;
  }
  for (const recorded of recordedBranches) {
    const full = laneBranchRef(root, recorded);
    if (!full) continue;
    if (!lanes.has(full)) lanes.set(full, recorded);
    if (named === null) named = recorded;
  }
  let plusCount = null;
  for (const [full, name] of lanes) {
    const cherry = git("cherry", "origin/main", full);
    if (cherry.status !== 0) return refuse("cherry_failed", `git cherry origin/main ${name} failed.`);
    const missing = cherry.stdout.split(/\r?\n/).filter((l) => l.startsWith("+")).length;
    if (missing > 0) return refuse("branch_not_on_main", `${missing} commit(s) on branch '${name}' are not on origin/main.`);
    plusCount = 0;
  }

  let evidencePath = null;
  let evidenceSha256 = null;
  if (evidence !== null) {
    const abs = path.resolve(evidence || ".");
    let bytes;
    try {
      bytes = fs.readFileSync(abs);
    } catch {
      return refuse("evidence_unreadable", `--evidence '${evidence}' is not a readable file.`);
    }
    evidenceSha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    const rel = path.relative(root, abs);
    evidencePath = (rel.startsWith("..") || path.isAbsolute(rel) ? abs : rel).replace(/\\/g, "/");
  }
  if (lanes.size === 0 && evidencePath === null) {
    return refuse("no_branch_or_evidence", "no lane branch is recorded or named: pass --branch <ref>, or --evidence <path> naming the lane's done or landing record.");
  }
  return { ok: true, sha: commit, branch: named, evidencePath, evidenceSha256, cherryPlusCount: plusCount };
}

function closeSprintOnMain(args) {
  const sprintId = args.sprint;
  if (!sprintId || !args.closeOnMain) {
    process.stderr.write("Usage: full.js --close-on-main <sha> --sprint <id> (--branch <ref> | --evidence <path>)\n");
    return 2;
  }
  const entry = SPRINT.entry(sprintId);
  if (!entry) {
    process.stderr.write(`unknown sprint: ${sprintId}. See ${SPRINT.activeRegistry} for the live set.\n`);
    return 2;
  }
  if (SPRINT.CLOSED_STATUSES.has(entry.status)) {
    process.stdout.write(`${sprintId} is already ${entry.status}; nothing written.\n`);
    return 0;
  }
  if (args.allowMain && args.autonomy !== "aggressive") {
    process.stderr.write("--allow-main requires --autonomy aggressive.\n");
    return 2;
  }
  const presetResult = loadPreset(args.autonomy);
  if (!presetResult.ok) {
    process.stderr.write(presetResult.error + "\n");
    return 2;
  }
  const bp = checkBranchProtection(args, presetResult.preset, sprintId);
  if (!bp.ok) {
    process.stderr.write(bp.message + "\n");
    return 1;
  }

  const files = SPRINT.forSprint(sprintId);
  const recordedBranches = [entry.lane, (readYamlMaybe(files.current) || {}).lane]
    .filter((l) => l && l.type === "branch" && l.value)
    .map((l) => l.value);
  const proof = closeOnMainProof(REPO_ROOT, {
    sha: args.closeOnMain,
    branch: args.branch,
    recordedBranches,
    evidence: args.evidence,
  });
  if (!proof.ok) {
    process.stderr.write(`close on main refused (${proof.reason}): ${proof.message}\n`);
    return 1;
  }

  mcEnv.setEnv("SPRINT_ID", sprintId);
  const progress = fs.existsSync(files.progress) ? readYamlMaybe(files.progress) : { sprint: sprintId };
  if (!progress) {
    process.stderr.write(`close on main refused (progress_unreadable): ${files.progress}\n`);
    return 1;
  }
  const closedTs = nowIso();
  writeYaml(files.progress, {
    ...progress,
    updated_at: closedTs,
    stop_reason: null,
    closed_on_main: {
      sha: proof.sha,
      branch: proof.branch,
      evidence_path: proof.evidencePath,
      evidence_sha256: proof.evidenceSha256,
      cherry_plus_count: proof.cherryPlusCount,
      closed_ts: closedTs,
    },
  });
  emit("sprint_full_close_on_main", {
    sprint_id: sprintId,
    sha: proof.sha,
    note: "closed on main",
    from_status: entry.status,
  });

  const state = {
    sprintId,
    currentPhase: "boot",
    preset: presetResult.preset,
    cost: makeCostCounter(presetResult.preset.cost_estimate_threshold_usd, false, false),
    timeline: [],
  };
  phase5Retro(state);
  const status = SPRINT.statusOf(sprintId);
  if (!SPRINT.CLOSED_STATUSES.has(status)) {
    process.stderr.write(`close on main failed: the registry still reads '${status}' for ${sprintId}.\n`);
    return 1;
  }
  state.currentPhase = "retrospective";
  checkpoint(state, "completed", "Sprint closed: its work is on origin/main", `closed on main: ${proof.sha}`);
  const retroExit = state.timeline[0].exit_code;
  process.stdout.write(
    `${sprintId} closed on main (${proof.sha}); registry status: ${status}` +
      `${retroExit === 0 ? "" : `; the retrospective was not written (exit ${retroExit})`}.\n`,
  );
  return 0;
}

function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    printHelp();
    return 0;
  }
  if (args.securityHandoffError) {
    process.stderr.write(`${args.securityHandoffError}\n`);
    return 2;
  }
  if (args.gauntletPackageError) {
    process.stderr.write(`${args.gauntletPackageError}\n`);
    return 2;
  }
  if (args.closeOnMain !== null) return closeSprintOnMain(args);
  if (!args.resume && (!args.request || args.request.length < 10)) {
    process.stderr.write(
      'Usage: /sprint:full "<request>" [...]\n\nRun with --help for full options.\n',
    );
    return 2;
  }
  if (args.allowMain && args.autonomy !== "aggressive") {
    process.stderr.write("--allow-main requires --autonomy aggressive.\n");
    return 2;
  }
  if (args.profile !== undefined && !budget.PROFILES.includes(args.profile)) {
    process.stderr.write(`--profile takes light or full. Got: ${args.profile || "(nothing)"}\n`);
    return 2;
  }
  if (args.betaVerdict !== null &&!validateBetaVerdict(args.betaVerdict)) {
    process.stderr.write(
      `--beta-verdict must be one of DECIDE, DIRECTIVE, ESCALATE. Got: ${args.betaVerdict}\n`,
    );
    return 2;
  }
  if ((args.betaVerdict || args.pendingPhase) && !args.resume) {
    process.stderr.write(
      "--beta-verdict / --pending-phase are resume-only. Re-run with --resume (and --sprint <id>).\n",
    );
    return 2;
  }
  if (args.securityHandoff && !args.resume) {
    process.stderr.write(
      "--security-handoff continues a halted run. Re-run with --resume (and --sprint <id>).\n",
    );
    return 2;
  }
  const pendingIdx = args.pendingPhase
    ? PHASES.findIndex((p) => `before_${p}` === args.pendingPhase)
    : -1;
  if (args.pendingPhase && pendingIdx === -1) {
    process.stderr.write(
      `--pending-phase '${args.pendingPhase}' is not a valid phase boundary. ` +
      `Valid: ${PHASES.map((p) => `before_${p}`).join(", ")}.\n`,
    );
    return 2;
  }

  const _envEpsilonSet = Object.values(mcEnv.envNames("EPSILON_RUNTIME")).some((n) => Object.prototype.hasOwnProperty.call(process.env, n));
  if (!args._epsilonExplicit && !_envEpsilonSet) {
    try {
      const modeLib = require("../hooks/lib/mode");
      if (modeLib.isSprint()) {
        args.epsilon = true;
        if (!args._epsilonDispatchExplicit) args.epsilonDispatch = true;
      }
    } catch {
    }
  }

  const presetResult = loadPreset(args.autonomy);
  if (!presetResult.ok) {
    process.stderr.write(presetResult.error + "\n");
    return 2;
  }
  const preset = presetResult.preset;

  let sprintId = args.sprint;
  if (!sprintId) {
    sprintId = SPRINT.active();
  }
  if (!sprintId) {
    process.stderr.write(
      "No sprint id resolved. Pass --sprint <SP-id> or have the skill body run scripts/sprint/add-sprint.js first.\n",
    );
    return 2;
  }

  if (!args.sprint) {
    const closedStatus = SPRINT.statusOf(sprintId);
    if (closedStatus && SPRINT.CLOSED_STATUSES.has(closedStatus)) {
      process.stderr.write(
        `Auto-resolved sprint '${sprintId}' is '${closedStatus}' (closed). Refusing to absorb new work into a finished sprint. ` +
          `Pass --sprint <open-SP-id> to target a specific sprint, or mint a new one via scripts/sprint/add-sprint.js.\n`,
      );
      return 2;
    }
  }

  if (!mcEnv.readEnv("RUN_ID")) {
    mcEnv.setEnv(
      "RUN_ID",
      "run-" + Date.now().toString(36) + "-" + crypto.randomBytes(4).toString("hex")
    );
  }
  mcEnv.setEnv("SPRINT_ID", sprintId);

  const costGateEnabled =
    args.costGate === "off"
      ? false
      : args.costGate === "on"
        ? true
        : require("./cost-gate").isCostGateEnabled();
  const cost = makeCostCounter(
    preset.cost_estimate_threshold_usd,
    args.costAcknowledged,
    costGateEnabled,
  );
  if (!costGateEnabled) {
    process.stdout.write(
      "[sprint:full] cost-gate OFF — heuristic cost halts disabled for this run " +
        "(hard ceilings + the real >$5 operator rule are unaffected).\n",
    );
  }
  const state = {
    sprintId,
    sprintTitle: null,
    planContractId: null,
    planContractScope: null,
    planQuality: null,
    documentationScale: args.documentationScale,
    mode: args.mode || defaultId(),
    preset,
    cost,
    resuming: args.resume,
    currentPhase: "boot",
    startedAt: nowIso(),
    timeline: [],
    autoApprovals: [],
    betaConsultations: [],
    betaDirectives: [],
    halts: [],
    tickets: { done: [], deferred: [], abandoned: [] },
    outcome: null,
    epsilon: !!args.epsilon,
    epsilonDispatch: !!args.epsilonDispatch,
    gauntletPackage: args.gauntletPackage || "auto",
    securityHandoff: args.securityHandoff || null,
  };

  const bp = checkBranchProtection(args, preset, sprintId);
  if (!bp.ok) {
    process.stderr.write(bp.message + "\n");
    writeHaltReport(state, bp);
    return 1;
  }

  emit("sprint_full_started", {
    sprint_id: sprintId,
    preset_name: preset.preset_name,
    scope: args.scope,
    documentation_scale: args.documentationScale,
    mode: state.mode,
    branch: currentBranch(),
    started_at: state.startedAt,
  });
  if (args.resume) {
    emit("sprint_full_resume", {
      sprint_id: sprintId,
      ts: nowIso(),
    });
  }

  if (args.profile !== undefined) budget.decideForSprint(sprintId, { explicit: args.profile });

  const code = runPhaseLoop(state, args, {
    pendingIdx,
    phaseFns: [
      () => phase1Plan(state, args),
      () => phase2Design(state),
      () => phase3Execute(state),
      () => phase4ReleasePrep(state),
      () => phase5Retro(state),
    ],
  });
  if (code !== 0) return code;

  return finishSprint(state);
}

function finishSprint(state, io = {}) {
  const facts = closeFacts(state);
  state.outcome = facts.outcome;
  const status = facts.exit_code === 0 ? "done" : facts.exit_code === GAPS_EXIT ? "closed_with_gaps" : "halted";
  heartbeat.emit(state.sprintId, { phase: "retro", status });
  const reportPath = writeFinalReport(state);
  const cp = typeof io.checkpoint === "function" ? io.checkpoint : checkpoint;
  if (facts.exit_code === 0) {
    process.stdout.write(`/sprint:full done. Report: ${reportPath}\n`);
    cp(state, "completed", "Sprint pipeline complete", `Outcome=done`);
  } else {
    process.stdout.write(`/sprint:full closed with gaps:\n${facts.gaps.map((g) => `  - ${g}\n`).join("")}Report: ${reportPath}\n`);
    cp(state, status, `Sprint closed with gaps: ${facts.gaps.join("; ")}`, `Outcome=closed with gaps`);
  }
  return facts.exit_code;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  main,
  parseArgs,
  loadPreset,
  HARD_CEILINGS,
  FORBIDDEN_PRE_AUTH,
  PHASES,
  PHASE_TYPICAL_SPEND_USD,
  makeCostCounter,
  checkBranchProtection,
  writeHaltReport,
  writeFinalReport,
  GAPS_EXIT,
  recordGauntletTraces,
  closeFacts,
  finishSprint,
  readHaltFiles,
  phase2Design,
  phase3Execute,
  phase4ReleasePrep,
  workOnOriginMain,
  closeOnMainProof,
  findExistingStagingRelease,
  flipActiveSprintsStatusForRetro,
  maybeConsultBeta,
  validateBetaVerdict,
  BETA_VERDICTS,
  readClearedBetaBoundaries,
  recordClearedBetaBoundary,
  betaBoundariesPath,
  conductedStepsLedger,
  gitFilesChanged,
  conductedStepsPath,
  securityHandoffResumeCommand,
  checkpointArgs,
  runPhaseLoop,
  emitPhaseConsults,
  gauntletConductProblems,
  resolveGauntletDecision,
  sprintComposition,
  checkDesignWithoutRoster,
};
