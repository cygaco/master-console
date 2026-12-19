"use strict";
const fs = require("fs");
const path = require("path");
const SPRINT = require("./paths");
const { PATHS } = require("../hooks/lib/paths");

const PROFILES = Object.freeze(["light", "full"]);
const ENDED_STATUSES = Object.freeze(["closed", "done", "retrospected", "released"]);
const SECURITY_ROLE = "security-reviewer";

function isFirstSprint(registry) {
  const sprints = registry && Array.isArray(registry.sprints) ? registry.sprints : [];
  return !sprints.some((s) => s && ENDED_STATUSES.includes(s.status));
}

function chooseProfile({ explicit, registry } = {}) {
  if (explicit !== undefined && explicit !== null) {
    if (!PROFILES.includes(explicit)) throw new Error(`--profile takes light or full, not ${JSON.stringify(explicit)}`);
    const other = explicit === "light" ? "full" : "light";
    return { profile: explicit, auto: false, line: `${explicit} profile: chosen with --profile ${explicit}; --profile ${other} chooses the ${other} one.` };
  }
  if (isFirstSprint(registry)) {
    return { profile: "light", auto: true, line: "light profile: chosen for a first sprint (no sprint has ended yet); --profile full chooses the full one." };
  }
  return { profile: "full", auto: true, line: "full profile: an earlier sprint has ended; --profile light chooses the light one." };
}

function recordPath(sprintId) {
  return path.join(PATHS.sprintFullReports, sprintId, "profile.json");
}

function readRecord(sprintId) {
  try {
    const r = JSON.parse(fs.readFileSync(recordPath(sprintId), "utf8"));
    return r && PROFILES.includes(r.profile) ? r : null;
  } catch {
    return null;
  }
}

function recordedProfile(sprintId) {
  const r = readRecord(sprintId);
  return r ? r.profile : "full";
}

function readRegistry() {
  if (!fs.existsSync(SPRINT.activeRegistry)) return { ok: true, registry: null };
  try {
    return { ok: true, registry: require("./fs").readYamlMaybe(SPRINT.activeRegistry) };
  } catch {
    return { ok: false, registry: null };
  }
}

function decideForSprint(sprintId, { explicit, planned = false } = {}) {
  const saved = readRecord(sprintId);
  const read = readRegistry();
  const firstSprint = saved ? saved.first_sprint === true : read.ok && isFirstSprint(read.registry);
  let choice;
  if (explicit !== undefined && explicit !== null) choice = chooseProfile({ explicit, registry: read.registry });
  else if (saved) choice = { profile: saved.profile, auto: false, line: `${saved.profile} profile: kept from this sprint's earlier run; --profile ${saved.profile === "light" ? "full" : "light"} changes it.` };
  else if (planned || !read.ok) choice = { profile: "full", auto: true, line: "full profile: this sprint was already under way; --profile light chooses the light one." };
  else choice = chooseProfile({ registry: read.registry });
  try {
    fs.mkdirSync(path.dirname(recordPath(sprintId)), { recursive: true });
    fs.writeFileSync(recordPath(sprintId), JSON.stringify({ sprint: sprintId, profile: choice.profile, first_sprint: firstSprint }, null, 2) + "\n", "utf8");
  } catch (e) {
    process.stderr.write(`[sprint:full] the profile choice could not be saved (${e.code || e.message}); a resume chooses it again.\n`);
  }
  return { ...choice, firstSprint };
}

function releasePrepRuns(profile, firstSprint) {
  return !(profile === "light" && firstSprint);
}

function judgeAsksAt(profile, phaseIndex) {
  return profile !== "light" || phaseIndex === 0;
}

function loadPreset(name) {
  return JSON.parse(fs.readFileSync(PATHS.sprintFullAutonomy, "utf8")).presets[name];
}

function securityPlan(profile, row, composition, signin) {
  const runtime = require("./epsilon-runtime");
  const hookPoints = require("./hook-points");
  const tier = row ? runtime.resolveReviewPasses(row, hookPoints.normalizeComposition(composition)) : null;
  const fired = runtime.securityReviewPasses({ review_passes: tier });
  const inSession = (p) => p.provider === "claude" && p.route === "in-process";
  const opts = { channel: "cli" };
  if (signin) Object.assign(opts, { signin, toolPresent: () => true });
  const head = require("../dispatch/model-resolve").resolveRole(SECURITY_ROLE, opts);
  const first = { provider: head.provider, model: head.model };
  if (head.provider === "claude") first.label = require("../dispatch/claude-only-text").LABEL;
  return {
    claudeSecurityLane: fired.some(inSession),
    securityReads: [first, ...fired.filter((p) => p.key !== "primary" && !inSession(p)).map((p) => ({ provider: p.provider, model: p.model }))],
  };
}

function planFor(profile, { signin, preset = "moderate" } = {}) {
  if (!PROFILES.includes(profile)) throw new Error(`the profile is light or full, not ${JSON.stringify(profile)}`);
  const hookPoints = require("./hook-points");
  const composition = {
    unit_types: ["frontend", "backend", "security", "ui"],
    max_risk: "high",
    domains: ["marketing", "copy"],
    change: "release",
    blast: "major",
    surfaces: ["security"],
    profile,
  };
  const registry = hookPoints.load();
  const at = (step) => hookPoints.agentsForStep(step, composition, registry);
  const design = at("design");
  const gauntlet = at("gauntlet");
  const writer = design.find((r) => r.writes === "requirements");
  let requirementsDispatch = null;
  if (writer) {
    const m = require("../dispatch/model-resolve").resolveRole(writer.role, { channel: "cli", ...(signin ? { signin, toolPresent: () => true } : {}) });
    requirementsDispatch = { role: writer.role, provider: m.provider, model: m.model, effort: m.effort };
  }
  const decision = require("./gauntlet-package").selectPackage({
    trailer: { change: composition.change, blast: composition.blast, risks: ["security"] },
    composition,
    fullRoster: gauntlet,
    security: { hit: true, by: [] },
  });
  const policy = loadPreset(preset).stop_condition_policy;
  const phases = require("./full").PHASES;
  return {
    profile,
    builders: { parallel: at("build").length },
    requirementsDispatch,
    codeReads: gauntlet.filter((r) => r.reads === "code").map((r) => r.role),
    designConsults: [...new Set(["design-lead", ...design.map((r) => r.role)])],
    ...securityPlan(profile, gauntlet.find((r) => r.role === SECURITY_ROLE), composition, signin),
    releasePrep: releasePrepRuns(profile, true),
    judgeConsults: phases.filter((_, i) => judgeAsksAt(profile, i)),
    escalateStops: profile === "light",
    stopConditions: [...new Set([
      ...Object.keys(policy).filter((k) => policy[k] !== "auto_continue"),
      "cost_threshold",
      "beta_escalate",
      "hold_class_finding",
      "security_review_held",
      ...decision.stages.filter((s) => s.stop_on_fail).map((s) => s.name),
    ])],
    testStages: decision.stages.filter((s) => s.kind === "tests").map((s) => s.name),
    renderedCheck: gauntlet.some((r) => r.reads === "rendered"),
  };
}

module.exports = {
  PROFILES,
  ENDED_STATUSES,
  isFirstSprint,
  chooseProfile,
  decideForSprint,
  recordedProfile,
  releasePrepRuns,
  judgeAsksAt,
  planFor,
};
