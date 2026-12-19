#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");

const STEPS = ["health", "trackers", "setup", "canon", "roadmap", "paint"];
const CREATE_ORDER = ["setup", "health", "trackers", "canon", "roadmap", "paint"];
const NEEDS_ORCH = 3;

const RESEARCH_MODES = ["simple", "deep"];
const DEFAULT_RESEARCH = "simple";
const REJECTED_RESEARCH = new Set(["off", "light", "none", "skip", "auto", "fast"]);

function parseArgs(argv) {
  const out = {
    step: null,
    product: null,
    name: null,
    what: null,
    who: null,
    where: null,
    framework: null,
    database: null,
    auth: null,
    payments: null,
    hosting: null,
    analytics: null,
    intent: null,
    clone: null,
    resume: false,
    out: "_requirements/00-canonical",
    research: null,
    researchIn: null,
    allowNeedsInput: [],
    state: null,
    repoRoot: process.cwd(),
    json: false,
    dryRun: false,
    force: false,
    inPlace: false,
    serveUrl: null,
    runApp: null,
    projectChecks: null,
    answers: null,
    _unknownFlags: [],
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--phase" || a === "--step") out.step = argv[++i];
    else if (a === "--product") out.product = argv[++i];
    else if (a === "--name") out.name = argv[++i];
    else if (a === "--what") out.what = argv[++i];
    else if (a === "--who") out.who = argv[++i];
    else if (a === "--where") out.where = argv[++i];
    else if (a === "--framework" || a === "--stack-framework") out.framework = argv[++i];
    else if (a === "--database" || a === "--stack-database") out.database = argv[++i];
    else if (a === "--auth" || a === "--stack-auth") out.auth = argv[++i];
    else if (a === "--payments" || a === "--stack-payments") out.payments = argv[++i];
    else if (a === "--hosting" || a === "--stack-hosting") out.hosting = argv[++i];
    else if (a === "--analytics" || a === "--stack-analytics") out.analytics = argv[++i];
    else if (a === "--intent") out.intent = argv[++i];
    else if (a === "--clone") out.clone = argv[++i];
    else if (a === "--resume") out.resume = true;
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--research") out.research = argv[++i];
    else if (a === "--research-in") out.researchIn = argv[++i];
    else if (a === "--allow-needs-input") out.allowNeedsInput.push(argv[++i]);
    else if (a === "--state") out.state = argv[++i];
    else if (a === "--repo-root") out.repoRoot = argv[++i];
    else if (a === "--json") out.json = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--force") out.force = true;
    else if (a === "--in-place") out.inPlace = true;
    else if (a === "--serve-url") out.serveUrl = argv[++i];
    else if (a === "--answers") out.answers = argv[++i];
    else if (a === "--run-app") out.runApp = argv[++i];
    else if (a === "--project-checks") out.projectChecks = argv[++i];
    else if (a.startsWith("-")) out._unknownFlags.push(a);
    else if (!a.startsWith("-") && out.step === null && STEPS.includes(a)) out.step = a;
    else if (!a.startsWith("-") && out.step === null && out._badPositional == null) out._badPositional = a;
  }
  return out;
}

function resolveResearch(args) {
  if (args.research) {
    return { mode: args.research, source: "explicit --research" };
  }
  return { mode: DEFAULT_RESEARCH, source: "default (simple)" };
}

function stateFile(args) {
  return args.state || mcProjectPath(args.repoRoot, ".mc/spinup-state.json");
}

function mcProjectPath(root, rel) {
  try {
    return require("../hooks/lib/mc-dirs").resolveProjectPath(root, rel);
  } catch {
    return path.join(root, rel);
  }
}

function loadState(args) {
  const f = stateFile(args);
  if (fs.existsSync(f)) {
    try { return JSON.parse(fs.readFileSync(f, "utf8")); }
    catch {
      process.stderr.write(`spinup: state file ${f} is not valid JSON — starting fresh\n`);
    }
  }
  return { schema: "mc/bootstrap/spinup-state/v2", completed: [], phases: {} };
}

function saveState(args, state) {
  if (args.dryRun) return;
  const f = stateFile(args);
  if (!args.state) ignoreLocalState(args.repoRoot);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(state, null, 2) + "\n", "utf8");
}

function ignoreLocalState(repoRoot) {
  try {
    const gi = require("../lib/ensure-gitignore-line");
    if (gi.isGitWorkTree(repoRoot)) gi.ensureMcIgnored(repoRoot);
  } catch (e) {
    process.stderr.write(`spinup: could not add .mc/ to .gitignore: ${e.message}\n`);
  }
}

function loadPhase(name) {
  return require(path.join(__dirname, "phases", `${name}.js`));
}

function wouldCreate(args, carry) {
  const root = carry.repoRoot || args.repoRoot;
  const name = args.name || args.product || carry.product || null;
  return !!loadPhase("setup").wouldCreate({ repoRoot: root, name, product: name });
}

function stepList() { return STEPS.join("|"); }

function planSteps(args, state, order) {
  const seq = order || STEPS;
  if (args.step) {
    if (!STEPS.includes(args.step)) return { error: `unknown step "${args.step}" (${stepList()})` };
    return { steps: [args.step] };
  }
  if (args.resume) return { steps: seq.filter((s) => !(state.completed || []).includes(s)) };
  return { steps: seq.slice() };
}

const CARRY_KEYS = ["repoRoot", "product", "platform", "stack", "intentFile", "existingProject"];

function seedCarry(state) {
  const carry = {};
  for (const step of STEPS) {
    const d = state.phases[step] && state.phases[step].data;
    if (!d) continue;
    for (const k of CARRY_KEYS) if (Object.prototype.hasOwnProperty.call(d, k)) carry[k] = d[k];
  }
  return carry;
}

const CONTROL_CHARS = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const shown = (v) => String(v).replace(CONTROL_CHARS, " ").slice(0, MAX_ANSWER);
const oneLine = (v) => typeof v === "string" && v.length <= MAX_ANSWER && v.search(CONTROL_CHARS) === -1;

function isProjectBrief(root, file) {
  if (typeof file !== "string" || file.search(CONTROL_CHARS) !== -1 || !/\.md$/i.test(file)) return false;
  let base = path.resolve(root);
  let abs = path.resolve(base, file);
  try {
    abs = fs.realpathSync(abs);
    base = fs.realpathSync(base);
  } catch { }
  const rel = path.relative(base, abs);
  return !!rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function dropUntrusted(args, carry) {
  const root = path.resolve(args.repoRoot);
  const has = (k) => Object.prototype.hasOwnProperty.call(carry, k) && carry[k] != null;
  const lines = [];

  if (has("repoRoot") && !(typeof carry.repoRoot === "string" && sameFolder(carry.repoRoot, root))) {
    lines.push(`spinup: the saved state names another folder (${shown(carry.repoRoot)}); this run uses ${root}`);
  }
  delete carry.repoRoot;

  if (has("product") && !oneLine(carry.product)) {
    lines.push("spinup: the saved product name is not one short line of text and is ignored; pass --name");
    delete carry.product;
  }
  if (has("product") && !args.name && !args.product && loadPhase("setup").wouldCreate({ repoRoot: root, product: carry.product })) {
    lines.push(`spinup: the saved product name (${shown(carry.product)}) does not create a new project; pass --name`);
    delete carry.product;
  }
  if (has("intentFile") && !args.intent && !isProjectBrief(root, carry.intentFile)) {
    lines.push(`spinup: the saved brief (${shown(carry.intentFile)}) is not a .md file in this folder and is ignored; pass --intent`);
    delete carry.intentFile;
  }
  if (carry.existingProject === false && !fs.existsSync(path.join(root, "package.json")) &&
      require("./lib/existing-project").isExistingProject(root)) {
    lines.push("spinup: the saved state calls this a new project, but it already holds one; no app is added to it");
    delete carry.existingProject;
  }
  return lines;
}

function buildCtx(args, research, carry) {
  return {
    repoRoot: carry.repoRoot || args.repoRoot,
    product: args.product || args.name || carry.product || null,
    name: args.name,
    what: args.what,
    who: args.who,
    where: args.where || carry.platform || null,
    framework: args.framework || (carry.stack && carry.stack.framework) || null,
    database: args.database || (carry.stack && carry.stack.database) || null,
    auth: args.auth || (carry.stack && carry.stack.auth) || null,
    payments: args.payments || (carry.stack && carry.stack.payments) || null,
    hosting: args.hosting || (carry.stack && carry.stack.hosting) || null,
    analytics: args.analytics || (carry.stack && carry.stack.analytics) || null,
    stack: {
      framework: args.framework || (carry.stack && carry.stack.framework) || "",
      database: args.database || (carry.stack && carry.stack.database) || "",
      auth: args.auth || (carry.stack && carry.stack.auth) || "",
      payments: args.payments || (carry.stack && carry.stack.payments) || "",
      hosting: args.hosting || (carry.stack && carry.stack.hosting) || "",
      analytics: args.analytics || (carry.stack && carry.stack.analytics) || "",
    },
    intentFile: args.intent || carry.intentFile || null,
    cloneTarget: args.clone,
    serveUrl: args.serveUrl,
    existingProject: typeof carry.existingProject === "boolean" ? carry.existingProject : undefined,
    inPlace: args.inPlace,
    outDir: args.out,
    research,
    researchIn: args.researchIn,
    allowNeedsInput: args.allowNeedsInput,
    dryRun: args.dryRun,
    args,
    log: (m) => { if (!args.json) process.stdout.write(`  ${m}\n`); },
  };
}

function normalizeData(data) {
  const d = data || {};
  return Object.assign(
    { serveUrl: d.serveUrl || null, firstAction: d.firstAction || null, roadmapPath: d.roadmapPath || null },
    d,
  );
}

function emitJson(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
}

function usageLine() {
  return `usage: node scripts/bootstrap/spinup-orchestrate.js [${stepList()}] [--resume] [--json] [--dry-run] [--in-place] ` +
    `[--name <n> --what <w> --who <c>] [--where <platform>] [--intent <file>] [--clone <url>] [--out <dir>] ` +
    `[--research simple|deep] [--serve-url <local url>] [--run-app <script>] [--project-checks yes|no] [--answers <file>] [--repo-root <dir>] [--state <file>] [--force]`;
}

const MAX_ANSWER = 200;

function isLocalServeUrl(v) {
  if (typeof v !== "string") return false;
  let u;
  try { u = new URL(v); } catch { return false; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

function sameFolder(a, b) {
  const norm = (p) => {
    let r = path.resolve(p);
    try { r = fs.realpathSync(r); } catch { }
    return process.platform === "win32" ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

function loadAnswers(args) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(args.answers, "utf8").replace(/^\uFEFF/, "")); }
  catch { return "the answers file is missing or is not valid JSON"; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "the answers file must hold name, what and who";
  for (const k of ["name", "what", "who"]) {
    if (raw[k] === undefined) continue;
    const v = raw[k];
    if (typeof v !== "string" || v.length > MAX_ANSWER || /[\u0000-\u001f\u007f]/.test(v)) {
      return `the answer for "${k}" must be text of at most ${MAX_ANSWER} characters with no control characters`;
    }
    args[k] = v;
  }
  return null;
}

function validateInputs(args) {
  if (args.serveUrl != null && !isLocalServeUrl(args.serveUrl)) {
    return "--serve-url must be an http:// or https:// address on localhost, 127.0.0.1 or [::1], with no user or password";
  }
  if (args.runApp != null && (typeof args.runApp !== "string" || !args.runApp)) {
    return "--run-app needs the name of one package.json script";
  }
  if (args.projectChecks != null) {
    if (args.projectChecks !== "yes" && args.projectChecks !== "no") return "--project-checks needs yes or no";
    if (args.projectChecks === "no" && args.runApp != null) return "--run-app cannot be used with --project-checks no: a no runs nothing";
  }
  if (args.answers != null) {
    if (typeof args.answers !== "string" || !args.answers) return "--answers needs a file";
    const bad = loadAnswers(args);
    if (bad) return bad;
  }
  if (args.inPlace) {
    if (args.state) return "--state cannot be used with --in-place";
    if (args.clone) return "--clone cannot be used with --in-place";
    if (!sameFolder(args.repoRoot, process.cwd())) return "--repo-root must be the current folder when --in-place is used";
  }
  return null;
}

async function main() {
  const args = parseArgs(process.argv);

  if (args._unknownFlags.length) {
    const msg = `unknown flag ${args._unknownFlags.join(", ")}\n${usageLine()}`;
    if (args.json) emitJson({ phase: "args", status: "failed", ran: [], orchestration_prompt: null, data: normalizeData(), message: msg });
    else process.stderr.write(msg + "\n");
    return 2;
  }

  if (args._badPositional != null) {
    const msg = `unknown step "${args._badPositional}" (${stepList()}); product name goes via --name/--product`;
    if (args.json) emitJson({ phase: "args", status: "failed", ran: [], orchestration_prompt: null, data: normalizeData(), message: msg });
    else process.stderr.write(msg + "\n");
    return 2;
  }

  if (args.research) {
    if (REJECTED_RESEARCH.has(args.research)) {
      const msg = `--research "${args.research}" is rejected: there is NO path to degraded/un-synthesized canon. Use --research simple (default) or --research deep.`;
      if (args.json) emitJson({ phase: args.step || "args", status: "failed", ran: [], orchestration_prompt: null, data: normalizeData(), message: msg });
      else process.stderr.write(msg + "\n");
      return 2;
    }
    if (!RESEARCH_MODES.includes(args.research)) {
      const msg = `bad --research "${args.research}" (simple|deep)`;
      if (args.json) emitJson({ phase: args.step || "args", status: "failed", ran: [], orchestration_prompt: null, data: normalizeData(), message: msg });
      else process.stderr.write(msg + "\n");
      return 2;
    }
  }

  const bad = validateInputs(args);
  if (bad) {
    if (args.json) emitJson({ phase: "args", status: "failed", ran: [], orchestration_prompt: null, data: normalizeData(), message: bad });
    else process.stderr.write(bad + "\n");
    return 2;
  }

  const { mode: research, source: researchSource } = resolveResearch(args);
  const state = loadState(args);
  const carry = seedCarry(state);
  for (const line of dropUntrusted(args, carry)) process.stderr.write(line + "\n");
  const creating = !args.step && wouldCreate(args, carry);
  const plan = planSteps(args, state, creating ? CREATE_ORDER : STEPS);
  if (plan.error) {
    if (args.json) emitJson({ phase: args.step || "args", status: "failed", ran: [], orchestration_prompt: null, data: normalizeData(), message: plan.error });
    else process.stderr.write(plan.error + "\n");
    return 2;
  }

  if (!args.step && state.finishedAt) {
    if (args.json) emitJson({ status: "already_finished", finishedAt: state.finishedAt, state_file: stateFile(args) });
    else process.stdout.write(`spin-up already finished at ${state.finishedAt}\n`);
    return 0;
  }

  if (args.inPlace && plan.steps.includes("setup") && wouldCreate(args, carry)) {
    const msg = "this command sets up the project it runs in; creating a new project is /portfolio:new";
    if (args.json) emitJson({ phase: "args", status: "failed", ran: [], orchestration_prompt: null, data: normalizeData(), message: msg });
    else process.stderr.write(msg + "\n");
    return 2;
  }

  if (!args.json) process.stdout.write(`spinup: research mode = ${research} (${researchSource}); the engine runs no research itself — it only writes a research request file for the canon step\n`);

  const ran = [];
  let lastData = {};

  let checksWritten = args.projectChecks == null || args.dryRun;
  const writeProjectChecks = () => {
    if (checksWritten) return null;
    const r = require("./lib/project-checks-setting").setProjectChecks(carry.repoRoot || args.repoRoot, args.projectChecks === "yes");
    if (r.ok) { checksWritten = true; return null; }
    return r.missing ? null : r.message;
  };
  {
    const why = writeProjectChecks();
    if (why) {
      if (args.json) emitJson({ phase: "args", status: "failed", ran: [], orchestration_prompt: null, data: normalizeData(), message: why });
      else process.stderr.write(why + "\n");
      return 1;
    }
  }

  for (const name of plan.steps) {
    let phaseObj;
    try { phaseObj = loadPhase(name); }
    catch (e) {
      const msg = `step module missing: ${name} (${e.message})`;
      if (args.json) emitJson({ phase: name, status: "failed", ran: ran.map((r) => r.phase), orchestration_prompt: null, data: normalizeData(lastData), message: msg });
      else process.stderr.write(msg + "\n");
      return 1;
    }
    if (!args.json) process.stdout.write(`spinup: step ${name}...\n`);

    const ctx = buildCtx(args, research, carry);
    let res;
    try { res = await phaseObj.run(ctx); }
    catch (e) { res = { ok: false, status: "failed", message: e.message }; }
    ran.push({ phase: name, ...res });
    if (res.data) { Object.assign(carry, res.data); lastData = Object.assign({}, lastData, res.data); }

    if (res.status === "needs_orchestration" || !res.ok) {
      state.lastAttempt = { step: name, status: res.status === "needs_orchestration" ? "needs_orchestration" : "failed", at: new Date().toISOString(), message: res.message || null };
      saveState(args, state);
    }
    if (res.status === "needs_orchestration") {
      const out = { phase: name, status: "needs_orchestration", ran: ran.map((r) => r.phase), orchestration_prompt: res.orchestration_prompt || null, data: normalizeData(lastData), message: res.message };
      if (args.json) emitJson(out);
      else {
        process.stdout.write(`  NEEDS ORCHESTRATION (${name}): ${res.message}\n`);
        if (res.orchestration_prompt) process.stdout.write(`  → ${res.orchestration_prompt}\n`);
      }
      return NEEDS_ORCH;
    }
    if (!res.ok) {
      const out = { phase: name, status: "failed", ran: ran.map((r) => r.phase), orchestration_prompt: null, data: normalizeData(lastData), message: res.message };
      if (args.json) emitJson(out);
      else process.stdout.write(`  FAILED (${name}): ${res.message}\n`);
      return 1;
    }
    {
      const why = writeProjectChecks();
      if (why) {
        if (args.json) emitJson({ phase: name, status: "failed", ran: ran.map((r) => r.phase), orchestration_prompt: null, data: normalizeData(lastData), message: why });
        else process.stdout.write(`  FAILED (${name}): ${why}\n`);
        return 1;
      }
    }
    if (!state.completed.includes(name)) state.completed.push(name);
    state.phases[name] = { ok: true, at: new Date().toISOString(), data: res.data || null };
    if (state.lastAttempt && state.lastAttempt.step === name) delete state.lastAttempt;
    if (STEPS.every((s) => state.completed.includes(s)) && !state.finishedAt) state.finishedAt = new Date().toISOString();
    saveState(args, state);
  }

  const lastPhase = ran.length ? ran[ran.length - 1].phase : (args.step || null);
  const out = {
    phase: lastPhase,
    status: "ok",
    ran: ran.map((r) => r.phase),
    orchestration_prompt: null,
    message: ran.length ? ran[ran.length - 1].message || null : null,
    data: normalizeData(lastData),
    state_file: stateFile(args),
    completed: state.completed,
    finishedAt: state.finishedAt || null,
    research,
    research_source: researchSource,
  };
  if (args.json) emitJson(out);
  else process.stdout.write(`spinup: ${ran.length} step(s) complete — ${ran.map((r) => r.phase).join(" → ")}\n`);
  return 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code)).catch((e) => {
    process.stderr.write(`spinup-orchestrate fatal: ${e.stack || e.message}\n`);
    process.exit(1);
  });
}

module.exports = {
  parseArgs, validateInputs, isLocalServeUrl, planSteps, wouldCreate, usageLine, CREATE_ORDER, loadState, saveState, stateFile, buildCtx, seedCarry, normalizeData,
  resolveResearch, RESEARCH_MODES, REJECTED_RESEARCH, DEFAULT_RESEARCH, STEPS, NEEDS_ORCH,
};
