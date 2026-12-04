#!/usr/bin/env node
/* eslint-disable no-console */
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const FIXTURE = path.join(REPO, "scripts", "canon", "fixtures", "acme-intent.md");
const ORCH = path.join(REPO, "scripts", "bootstrap", "spinup-orchestrate.js");
const driver = require("./spinup-orchestrate");
const setup = require("./phases/setup");
const canon = require("./phases/canon");
const roadmap = require("./phases/roadmap");
const paint = require("./phases/paint");
const health = require("./phases/health");
const trackers = require("./phases/trackers");
const { NARRATIVE, STRUCTURED } = require("../canon/generate");
const EXPECTED_CANON_ARTIFACTS = NARRATIVE.length + STRUCTURED.length;

let passed = 0;
let failed = 0;
function ok(n) { passed++; process.stdout.write(`  ok    ${n}\n`); }
function fail(n, d) { failed++; process.stdout.write(`  FAIL  ${n}\n`); if (d) process.stdout.write(`        ${d}\n`); }

function mkctx(over) {
  return Object.assign(
    { repoRoot: REPO, product: "Acme", intentFile: null, cloneTarget: null, outDir: "_requirements/00-canonical", research: "simple", dryRun: false, args: {}, allowNeedsInput: [], log: () => {} },
    over,
  );
}

function testDriver() {
  process.stdout.write("\nUNIT — driver (spinup-orchestrate.js)\n");
  const fresh = { completed: [], phases: {} };
  const all = driver.planSteps({ step: null, resume: false }, fresh);
  if (JSON.stringify(all.steps) === JSON.stringify(driver.STEPS)) ok("default plans every step in order");
  else fail("default plan", JSON.stringify(all));

  const single = driver.planSteps({ step: "canon", resume: false }, fresh);
  if (single.steps.length === 1 && single.steps[0] === "canon") ok("positional <step> runs JUST that step (independent)");
  else fail("single-step plan", JSON.stringify(single));

  const resumed = driver.planSteps({ step: null, resume: true }, { completed: ["setup", "canon"], phases: {} });
  if (JSON.stringify(resumed.steps) === JSON.stringify(["health", "trackers", "roadmap", "paint"]))
    ok("--resume runs the first missing steps (an old state file does not skip the new steps)");
  else fail("--resume plan", JSON.stringify(resumed));

  if (driver.STEPS.join(",") === "health,trackers,setup,canon,roadmap,paint") ok("in-place order: health, trackers, setup, canon, roadmap, paint");
  else fail("in-place order", driver.STEPS.join(","));
  const created = driver.planSteps({ step: null, resume: false }, fresh, driver.CREATE_ORDER);
  if (created.steps.join(",") === "setup,health,trackers,canon,roadmap,paint") ok("create order: setup, health, trackers, canon, roadmap, paint");
  else fail("create order", JSON.stringify(created));
  const createdResume = driver.planSteps({ step: null, resume: true }, { completed: ["setup"], phases: {} }, driver.CREATE_ORDER);
  if (createdResume.steps[0] === "health") ok("create order: resume continues with health after setup");
  else fail("create resume", JSON.stringify(createdResume));

  const missingRoot = path.join(os.tmpdir(), "spinup-no-such-" + process.pid);
  if (driver.wouldCreate({ repoRoot: missingRoot, name: null, product: null }, {}) === true) ok("wouldCreate: missing repo root → creates");
  else fail("wouldCreate missing root");
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-bare-"));
  const bareNamed = driver.wouldCreate({ repoRoot: bare, name: "Acme" }, {});
  const bareUnnamed = driver.wouldCreate({ repoRoot: bare, name: null }, {});
  fs.mkdirSync(path.join(bare, ".claude"));
  const installedNamed = driver.wouldCreate({ repoRoot: bare, name: "Acme" }, {});
  fs.rmSync(bare, { recursive: true, force: true });
  if (bareNamed === true && bareUnnamed === false && installedNamed === false) ok("wouldCreate: no .claude + a name → creates; installed or unnamed → in place");
  else fail("wouldCreate matrix", JSON.stringify({ bareNamed, bareUnnamed, installedNamed }));

  const pa = driver.parseArgs(["node", "x", "--serve-url", "http://localhost:3000", "--in-place", "--answers", "a.json"]);
  const pctx = driver.buildCtx(pa, "simple", {});
  if (pa.inPlace && pctx.inPlace === true && pctx.args.serveUrl === "http://localhost:3000")
    ok("--in-place and --serve-url reach the steps as ctx.inPlace / ctx.args.serveUrl");
  else fail("serve-url ctx", JSON.stringify({ a: pa.serveUrl, b: pctx.inPlace }));
  if (driver.parseArgs(["node", "x", "--build-cmd", "x"])._unknownFlags.join() === "--build-cmd") ok("--build-cmd is refused like any unknown flag");
  else fail("build-cmd removed");
  const goodUrls = ["http://localhost:3000", "https://127.0.0.1:8080/x", "http://[::1]:5173"];
  const badUrls = ["ftp://localhost", "http://example.com", "http://user:pw@localhost:3000", "http://localhost.evil.com", "file:///etc/passwd", "localhost:3000", "http://"];
  if (goodUrls.every((u) => driver.isLocalServeUrl(u)) && badUrls.every((u) => !driver.isLocalServeUrl(u))) ok("--serve-url: local http(s) accepted, everything else refused");
  else fail("serve-url matrix", JSON.stringify({ good: goodUrls.map((u) => driver.isLocalServeUrl(u)), bad: badUrls.map((u) => driver.isLocalServeUrl(u)) }));
  if (driver.parseArgs(["node", "x", "--resum"])._unknownFlags.join() === "--resum") ok("parser records an unknown dashed flag");
  else fail("unknown flag parse");

  const carry = driver.seedCarry({ completed: ["setup"], phases: { setup: { data: { intentFile: "_docs/briefs/x/x.brief.md", platform: "ios" } } } });
  if (carry.intentFile && carry.platform === "ios") ok("seedCarry threads setup output to later steps");
  else fail("seedCarry", JSON.stringify(carry));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-state-"));
  const args = { state: path.join(tmp, "s.json"), dryRun: false };
  const st = driver.loadState(args);
  st.completed.push("setup");
  driver.saveState(args, st);
  const re = driver.loadState(args);
  if (re.completed.includes("setup")) ok("phase-state persists + reloads (--resume durability)");
  else fail("state round-trip", JSON.stringify(re));
  const badFile = path.join(tmp, "bad.json");
  fs.writeFileSync(badFile, "{not json");
  const probeCode = "const d=require(" + JSON.stringify(path.join(__dirname, "spinup-orchestrate.js")) + ");console.log(JSON.stringify(d.loadState({state:" + JSON.stringify(badFile) + "})))";
  const probe = spawnSync(process.execPath, ["-e", probeCode], { encoding: "utf8" });
  let freshState = null;
  try { freshState = JSON.parse(probe.stdout); } catch { }
  if (freshState && freshState.completed.length === 0 && /not valid JSON/.test(probe.stderr)) ok("corrupt state file → reported on one line, treated as fresh");
  else fail("corrupt state", probe.stderr + probe.stdout);
  fs.rmSync(tmp, { recursive: true, force: true });

  const nd = driver.normalizeData({ roadmapPath: "ROADMAP.md" });
  if ("serveUrl" in nd && "firstAction" in nd && nd.roadmapPath === "ROADMAP.md") ok("normalizeData carries {serveUrl,firstAction,roadmapPath}");
  else fail("normalizeData", JSON.stringify(nd));
}

async function testHealthAndTrackers() {
  process.stdout.write("\nUNIT — health + trackers steps (injected runners)\n");
  const log = () => {};
  const h1 = await health.run({ repoRoot: "/x", log, args: { _runHealth: () => ({ code: 0, stdout: "[]", stderr: "" }) } });
  if (h1.ok && h1.status === "done") ok("health: install check exit 0 → done");
  else fail("health pass", JSON.stringify(h1));
  const checks = JSON.stringify([{ name: "manifest present", ok: true }, { name: "hooks wired", ok: false, detail: "settings.json has no hooks" }, { name: "sprint probe", ok: false, detail: null }]);
  const h2 = await health.run({ repoRoot: "/x", log, args: { _runHealth: () => ({ code: 1, stdout: checks, stderr: "" }) } });
  if (!h2.ok && h2.status === "failed" && /hooks wired \(settings\.json has no hooks\)/.test(h2.message) && /sprint probe/.test(h2.message) && !/manifest present/.test(h2.message))
    ok("health: names each failing check with its detail");
  else fail("health fail", JSON.stringify(h2));
  const bail = JSON.stringify({ ok: false, bailed: true, reason: "no package.json" });
  const h3 = await health.run({ repoRoot: "/x", log, args: { _runHealth: () => ({ code: 1, stdout: bail, stderr: "" }) } });
  if (!h3.ok && /no package\.json/.test(h3.message)) ok("health: the bail shape is reported with its reason");
  else fail("health bail", JSON.stringify(h3));

  const calls = [];
  const passInit = () => { calls.push("init"); return { code: 0, stdout: "", stderr: "" }; };
  const passVal = () => { calls.push("validate"); return { code: 0, stdout: JSON.stringify({ ok: true, checks: [] }), stderr: "" }; };
  const t1 = await trackers.run({ repoRoot: "/x", log, args: { _runTrackersInit: passInit, _runTrackersValidate: passVal } });
  if (t1.ok && t1.status === "done" && calls.join() === "init,validate") ok("trackers: init then validate, validate exit 0 → done");
  else fail("trackers pass", JSON.stringify(t1) + calls.join());
  const val = JSON.stringify({ ok: false, checks: [
    { check: "required-paths", status: "FAIL", details: ["missing TRACKER.md"] },
    { check: "definition-drift", status: "PASS", details: [] },
    { check: "modes-consult-tracker", status: "FAIL", details: [] },
  ] });
  const t2 = await trackers.run({ repoRoot: "/x", log, args: { _runTrackersInit: passInit, _runTrackersValidate: () => ({ code: 1, stdout: val, stderr: "" }) } });
  if (!t2.ok && t2.status === "failed" && /required-paths \(missing TRACKER\.md\)/.test(t2.message) && /modes-consult-tracker/.test(t2.message) && !/definition-drift/.test(t2.message))
    ok("trackers: names every failing check");
  else fail("trackers fail", JSON.stringify(t2));
  const t3 = await trackers.run({ repoRoot: "/x", log, args: { _runTrackersInit: () => ({ code: 2, stdout: "", stderr: "init: root refused" }), _runTrackersValidate: passVal } });
  if (!t3.ok && /init: root refused/.test(t3.message)) ok("trackers: init failure stops before validate and says why");
  else fail("trackers init fail", JSON.stringify(t3));
}

function stubProject(installOk) {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-proj-"));
  fs.mkdirSync(path.join(proj, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(proj, "scripts", "check"), { recursive: true });
  fs.mkdirSync(path.join(proj, "scripts", "trackers"), { recursive: true });
  fs.writeFileSync(path.join(proj, "package.json"), "{}\n");
  fs.writeFileSync(path.join(proj, "scripts", "check", "install.js"),
    installOk ? "console.log('[]');\n" : "console.log(JSON.stringify([{name:'manifest present',ok:false,detail:'missing'}]));process.exit(1);\n");
  fs.writeFileSync(path.join(proj, "scripts", "trackers", "init.js"), "process.exit(0);\n");
  fs.writeFileSync(path.join(proj, "scripts", "trackers", "validate.js"), "console.log(JSON.stringify({ok:true,checks:[]}));\n");
  return proj;
}

function stateOf(proj) { return path.join(proj, ".mc", "spinup-state.json"); }

function runCli(proj, extra) {
  const r = spawnSync(process.execPath, [ORCH, "--repo-root", proj, "--state", stateOf(proj), "--json", ...extra], { cwd: proj, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: proj } });
  let body = null;
  try { body = JSON.parse(r.stdout); } catch { }
  let st = null;
  try { st = JSON.parse(fs.readFileSync(stateOf(proj), "utf8")); } catch { }
  return { code: r.status, body, state: st, stderr: r.stderr };
}

function testStateAndFlagsCli() {
  process.stdout.write("\nUNIT — state, resume, finish, flags (driver CLI)\n");

  const bad = stubProject(false);
  const r1 = runCli(bad, ["health"]);
  const la = r1.state && r1.state.lastAttempt;
  if (r1.code === 1 && la && la.step === "health" && la.status === "failed" && la.at && /manifest present/.test(la.message))
    ok("a failed step saves lastAttempt {step, status, at, message}");
  else fail("lastAttempt failed", JSON.stringify({ code: r1.code, st: r1.state, err: r1.stderr }).slice(0, 400));
  fs.rmSync(bad, { recursive: true, force: true });

  const proj = stubProject(true);
  const r2 = runCli(proj, ["--resume"]);
  if (r2.code === 1 && r2.state && r2.state.completed.join() === "health,trackers,setup" && r2.body && r2.body.phase === "canon" && r2.state.lastAttempt.step === "canon" && !r2.state.finishedAt)
    ok("--resume runs health, trackers, setup (drafted from the project), then stops at canon and records it");
  else fail("resume chain", JSON.stringify({ code: r2.code, st: r2.state, body: r2.body && r2.body.message }).slice(0, 400));
  const r3 = runCli(proj, ["--resume"]);
  if (r3.body && Array.isArray(r3.body.ran) && r3.body.ran.join() === "canon") ok("a second --resume starts at the first missing step");
  else fail("resume first missing", JSON.stringify(r3.body).slice(0, 200));

  const oldSt = { schema: "mc/bootstrap/spinup-state/v2", completed: ["setup", "canon"], phases: { setup: { ok: true, at: "t", data: null }, canon: { ok: true, at: "t", data: null } } };
  fs.writeFileSync(stateOf(proj), JSON.stringify(oldSt));
  const r4 = runCli(proj, ["--resume"]);
  if (r4.state && r4.state.completed.includes("health") && r4.state.completed.includes("trackers") && r4.body && r4.body.ran[0] === "health")
    ok("an old state file does not skip the new health and trackers steps");
  else fail("old state resume", JSON.stringify({ code: r4.code, ran: r4.body && r4.body.ran }));

  const almost = { schema: "mc/bootstrap/spinup-state/v2", completed: driver.STEPS.filter((s) => s !== "health"), phases: {} };
  fs.writeFileSync(stateOf(proj), JSON.stringify(almost));
  const r5 = runCli(proj, ["--resume"]);
  if (r5.code === 0 && r5.state && r5.state.finishedAt && !r5.state.lastAttempt) ok("completing the last missing step saves finishedAt");
  else fail("finishedAt written", JSON.stringify({ code: r5.code, st: r5.state }).slice(0, 300));

  const fin = { schema: "mc/bootstrap/spinup-state/v2", completed: driver.STEPS.slice(), phases: {}, finishedAt: "2026-01-02T03:04:05.000Z" };
  fs.writeFileSync(stateOf(proj), JSON.stringify(fin));
  const f1 = runCli(proj, []);
  const f2 = runCli(proj, ["--resume"]);
  if (f1.code === 0 && f1.body && f1.body.status === "already_finished" && f1.body.finishedAt === fin.finishedAt && f2.code === 0 && f2.body.status === "already_finished")
    ok("after finishedAt, a run with no step (with or without --resume) says already finished and exits 0");
  else fail("already finished json", JSON.stringify({ f1: f1.body, c1: f1.code, c2: f2.code }));
  const text = spawnSync(process.execPath, [ORCH, "--repo-root", proj, "--state", stateOf(proj)], { cwd: proj, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: proj } });
  if (text.status === 0 && text.stdout.trim() === "spin-up already finished at 2026-01-02T03:04:05.000Z") ok("already finished prints the one plain line");
  else fail("already finished text", text.stdout + text.stderr);
  const f3 = runCli(proj, ["health"]);
  if (f3.code === 0 && f3.body && f3.body.status === "ok" && f3.body.ran.join() === "health") ok("an explicit step still runs after finishedAt");
  else fail("explicit step after finish", JSON.stringify(f3.body).slice(0, 200));

  const outTmp = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-la-out-"));
  const stDir = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-la-st-"));
  const stTmp = path.join(stDir, "s.json");
  const h = spawnSync(process.execPath, [ORCH, "canon", "--repo-root", REPO, "--intent", FIXTURE, "--product", "Acme", "--out", outTmp, "--state", stTmp, "--json"], { cwd: REPO, encoding: "utf8" });
  let hs = null;
  try { hs = JSON.parse(fs.readFileSync(stTmp, "utf8")); } catch { }
  if (h.status === 3 && hs && hs.lastAttempt && hs.lastAttempt.step === "canon" && hs.lastAttempt.status === "needs_orchestration" && hs.lastAttempt.message)
    ok("a hand-off to the model saves lastAttempt needs_orchestration");
  else fail("lastAttempt hand-off", JSON.stringify(hs));
  fs.rmSync(outTmp, { recursive: true, force: true });
  fs.rmSync(stDir, { recursive: true, force: true });

  const u = spawnSync(process.execPath, [ORCH, "--resum"], { cwd: proj, encoding: "utf8" });
  if (u.status === 2 && /unknown flag --resum/.test(u.stderr) && /usage: node scripts\/bootstrap\/spinup-orchestrate\.js/.test(u.stderr)) ok("an unknown flag exits 2 with the usage line");
  else fail("unknown flag", "exit " + u.status + " " + u.stderr);

  const target = path.join(os.tmpdir(), "spinup-inplace-" + process.pid);
  fs.mkdirSync(target, { recursive: true });
  const ip = spawnSync(process.execPath, [ORCH, "--in-place", "--name", "Acme", "--what", "x", "--who", "y"], { cwd: target, encoding: "utf8" });
  if (ip.status === 2 && /sets up the project it runs in/.test(ip.stderr) && /\/portfolio:new/.test(ip.stderr) && !/spinup: step/.test(ip.stdout) && !fs.existsSync(path.join(target, ".claude")))
    ok("--in-place refuses to create a new project (exit 2, nothing run, nothing created)");
  else fail("in-place refuse", "exit " + ip.status + " " + ip.stderr + " " + ip.stdout);
  fs.rmSync(target, { recursive: true, force: true });
  const inpl = (extra) => spawnSync(process.execPath, [ORCH, "--in-place", "--json", ...extra], { cwd: proj, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: proj } });
  const ok2 = inpl(["health"]);
  if (ok2.status === 0) ok("--in-place runs normally inside an installed project");
  else fail("in-place normal", ok2.stdout + ok2.stderr);
  const refusals = [
    [["--state", path.join(proj, "s.json"), "health"], "--state"],
    [["--clone", "https://example.com/x.git", "health"], "--clone"],
    [["--repo-root", path.dirname(proj), "health"], "--repo-root"],
  ];
  for (const [extra, label] of refusals) {
    const r = inpl(extra);
    if (r.status === 2 && /in-place/.test(r.stdout + r.stderr)) ok(`--in-place refuses ${label} (exit 2)`);
    else fail(`in-place refuses ${label}`, "exit " + r.status + " " + r.stdout + r.stderr);
  }
  const same = inpl(["--repo-root", proj, "health"]);
  if (same.status === 0) ok("--in-place accepts --repo-root naming the current folder");
  else fail("in-place same root", same.stdout + same.stderr);

  for (const bad of ["http://example.com", "ftp://localhost", "http://u:p@localhost:1"]) {
    const r = spawnSync(process.execPath, [ORCH, "--serve-url", bad, "--json"], { cwd: proj, encoding: "utf8" });
    if (r.status === 2 && /serve-url/.test(r.stdout + r.stderr)) ok(`--serve-url ${bad} exits 2`);
    else fail("serve-url refuse " + bad, "exit " + r.status);
  }
  const af = (name, content) => { const f = path.join(proj, name); fs.writeFileSync(f, content); return f; };
  const answersRun = (f) => spawnSync(process.execPath, [ORCH, "--answers", f, "--json", "health"], { cwd: proj, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: proj } });
  const goodAns = answersRun(af("ans-good.json", JSON.stringify({ name: "Acme", what: "sells mugs", who: "mug fans" })));
  if (goodAns.status === 0) ok("--answers with a valid file is accepted");
  else fail("answers good", goodAns.stdout + goodAns.stderr);
  const argsFromFile = driver.parseArgs(["node", "x", "--answers", path.join(proj, "ans-good.json")]);
  if (driver.validateInputs(argsFromFile) === null && argsFromFile.name === "Acme" && argsFromFile.what === "sells mugs" && argsFromFile.who === "mug fans")
    ok("--answers sets name, what and who exactly as the flags do");
  else fail("answers set", JSON.stringify([argsFromFile.name, argsFromFile.what, argsFromFile.who]));
  const badFiles = {
    missing: path.join(proj, "no-such.json"),
    notJson: af("ans-nj.json", "not json"),
    notString: af("ans-ns.json", JSON.stringify({ name: 5 })),
    tooLong: af("ans-long.json", JSON.stringify({ name: "x".repeat(201) })),
    control: af("ans-ctl.json", JSON.stringify({ what: "a\u0007b" })),
    array: af("ans-arr.json", "[]"),
  };
  for (const [label, f] of Object.entries(badFiles)) {
    const r = answersRun(f);
    if (r.status === 2 && !/spinup: step/.test(r.stdout)) ok(`--answers ${label} exits 2`);
    else fail("answers refuse " + label, "exit " + r.status);
  }
  fs.rmSync(proj, { recursive: true, force: true });
}

async function testSetup() {
  process.stdout.write("\nUNIT — setup step (deterministic, headless)\n");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-setup-"));
  fs.mkdirSync(path.join(tmp, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "package.json"), "{}\n");

  const passCheck = () => ({ code: 0, stdout: "", stderr: "" });
  const r1 = await setup.run(mkctx({
    repoRoot: tmp,
    product: "Acme",
    name: "Acme",
    what: "do X",
    who: "people",
    framework: "Next.js",
    database: "Supabase",
    auth: "Clerk",
    payments: "Stripe",
    hosting: "Vercel",
    analytics: "PostHog",
    args: { _runCheck: passCheck },
  }));
  if (r1.ok && r1.status === "done" && r1.data && r1.data.intentFile && r1.data.mode === "structured")
    ok("setup: structured --name/--what/--who → done (no interactive prompt)");
  else fail("setup structured", JSON.stringify(r1));

  const briefText = r1.data && r1.data.intentFile
    ? fs.readFileSync(path.join(tmp, r1.data.intentFile), "utf8")
    : "";
  if (/## Tech Stack/.test(briefText) && /Framework: Next\.js/.test(briefText) && /Analytics: PostHog/.test(briefText))
    ok("setup: structured stack intake captured in founding brief");
  else fail("setup stack intake", briefText.slice(0, 400));

  const r2 = await setup.run(mkctx({ repoRoot: tmp, product: "Acme", args: { _runCheck: passCheck } }));
  if (r2.ok && r2.status === "done" && (r2.data.mode === "brief-reuse" || r2.data.mode === "structured")) ok("setup: 2nd run idempotent (reuses brief)");
  else fail("setup idempotent", JSON.stringify(r2));

  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-setup2-"));
  fs.mkdirSync(path.join(tmp2, ".claude"), { recursive: true });
  const r3 = await setup.run(mkctx({ repoRoot: tmp2, product: "Zzz", args: { _runCheck: passCheck } }));
  if (!r3.ok && r3.status === "failed" && /intent source/.test(r3.message)) ok("setup: no intent source → failed (no exit-3 dead-end)");
  else fail("setup no-source", JSON.stringify(r3));

  const r4 = await setup.run(mkctx({ repoRoot: tmp, product: "Acme", args: { _runCheck: () => ({ code: 1, stdout: "", stderr: "" }) } }));
  if (!r4.ok && r4.status === "failed" && /install incomplete|scan:install/.test(r4.message)) ok("setup: preflight REFUSES gappy install");
  else fail("setup preflight", JSON.stringify(r4));

  const r5 = await setup.run(mkctx({ repoRoot: tmp, product: "Acme", where: "playstation", args: { _runCheck: passCheck } }));
  if (!r5.ok && /bad --where/.test(r5.message)) ok("setup: bad --where → failed");
  else fail("setup bad-where", JSON.stringify(r5));

  const r6 = await setup.run(mkctx({ repoRoot: tmp, product: "Acme", name: "Acme", what: "x", who: "y", where: "ios", args: { _runCheck: passCheck } }));
  if (r6.ok && r6.data.platform === "ios") ok("setup: --where ios recorded in data (web/PWA baseline)");
  else fail("setup where-ios", JSON.stringify(r6));

  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(tmp2, { recursive: true, force: true });
}

function fillNeedsInput(dir) {
  for (const f of fs.readdirSync(dir)) {
    if (!/\.(md|json)$/.test(f)) continue;
    const p = path.join(dir, f);
    let body = fs.readFileSync(p, "utf8");
    body = body.replace(/\*needs input:\s*([a-zA-Z0-9_]+)\s*\*/g, (_m, field) => `Synthesized ${field} substance.`);
    fs.writeFileSync(p, body, "utf8");
  }
}

async function testCanon() {
  process.stdout.write("\nUNIT — canon step (anti-degrade fail-closed gate)\n");
  if (!fs.existsSync(FIXTURE)) { fail("fixture present", FIXTURE); return; }
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-canon-"));
  const outRel = path.relative(REPO, out);

  const c1 = await canon.run(mkctx({ intentFile: FIXTURE, outDir: outRel, product: "Acme" }));
  if (c1.status === "needs_orchestration" && Array.isArray(c1.data.needs_input) && c1.data.needs_input.length > 0 && c1.orchestration_prompt)
    ok(`canon: thin intent → needs_orchestration (${c1.data.needs_input.length} fields, prompt present)`);
  else fail("canon thin", JSON.stringify(c1).slice(0, 300));

  const emitted = fs.existsSync(path.join(out, "CORE_BRIEF.md"));
  if (emitted) ok(`canon: ${EXPECTED_CANON_ARTIFACTS}-artifact scaffold on disk`);
  else fail("canon disk", "CORE_BRIEF.md missing");

  fillNeedsInput(out);
  const c2 = await canon.run(mkctx({ intentFile: FIXTURE, outDir: outRel, product: "Acme" }));
  if (c2.ok && c2.status === "done") ok("canon: synthesized canon → done (gate clean, no clobber)");
  else fail("canon synthesized", JSON.stringify(c2).slice(0, 300));

  const cb = fs.readFileSync(path.join(out, "CORE_BRIEF.md"), "utf8");
  fs.writeFileSync(path.join(out, "CORE_BRIEF.md"), cb + "\nLeak: {{vision}}\n");
  const c3 = await canon.run(mkctx({ intentFile: FIXTURE, outDir: outRel, product: "Acme" }));
  if (!c3.ok && c3.status === "failed" && /raw unfilled tokens/.test(c3.message)) ok("canon: raw {{token}} → failed (engine-bug gate)");
  else fail("canon raw-token", JSON.stringify(c3).slice(0, 300));

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-canon-empty-"));
  const g = canon.runGate(REPO, empty);
  if (g.code === 2) ok("canon gate: empty dir → fail-closed (exit 2)");
  else fail("canon gate empty", JSON.stringify(g));
  fs.rmSync(empty, { recursive: true, force: true });

  const noStack = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-canon-no-stack-"));
  fs.writeFileSync(path.join(noStack, "DATA_AND_ACCOUNTS.md"), "# Acme\n\n## Data Model\nx\n", "utf8");
  const sg = canon.runTechStackGate(REPO, noStack);
  if (sg.code === 1 && sg.errors.some((e) => /Tech Stack/.test(e))) ok("canon tech-stack gate: missing block => failed");
  else fail("canon tech-stack missing", JSON.stringify(sg));
  fs.rmSync(noStack, { recursive: true, force: true });

  const aud = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-canon-aud-"));
  await canon.run(mkctx({ intentFile: FIXTURE, outDir: aud, product: "Acme" }));
  fillNeedsInput(aud);
  fs.appendFileSync(path.join(aud, "CORE_BRIEF.md"), "\nDUNS: *needs input: dunsNumber*\n");
  const c4 = await canon.run(mkctx({ intentFile: FIXTURE, outDir: aud, product: "Acme", allowNeedsInput: ["dunsNumber"] }));
  if (c4.ok && c4.status === "done" && Array.isArray(c4.data.audited_needs_input) && c4.data.audited_needs_input.length === 1)
    ok("canon: --allow-needs-input audits a genuinely-external single field → done");
  else fail("canon allow-needs-input", JSON.stringify(c4).slice(0, 300));
  fs.rmSync(aud, { recursive: true, force: true });

  fs.rmSync(out, { recursive: true, force: true });
}

async function testRoadmap() {
  process.stdout.write("\nUNIT — roadmap step\n");
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-rm-"));
  fs.writeFileSync(path.join(out, "CORE_BRIEF.md"), "# Brief\nReal product.\n");
  fs.writeFileSync(path.join(out, "GOLDEN_PATHS.md"), "# Paths\nReal path.\n");
  const repoTmp = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-rmrepo-"));

  const r1 = await roadmap.run(mkctx({ repoRoot: repoTmp, outDir: path.relative(repoTmp, out) === "" ? out : out, product: "Acme" }));
  if (r1.status === "needs_orchestration" && r1.orchestration_prompt && /roadmap:create/.test(r1.orchestration_prompt) && /[Ee]pic/.test(r1.orchestration_prompt))
    ok("roadmap: bare canon → needs_orchestration (roadmap:create, EPIC-worded)");
  else fail("roadmap bare", JSON.stringify(r1).slice(0, 300));

  fs.writeFileSync(path.join(repoTmp, "ROADMAP.md"), "# R\n## Epics\n### E-1\n## Sprints\n<!-- ledger:sprints -->\n");
  const r2 = await roadmap.run(mkctx({ repoRoot: repoTmp, outDir: out, product: "Acme" }));
  if (r2.ok && r2.status === "done" && r2.data.grounded) ok("roadmap: grounded epics+ledger ROADMAP.md → done");
  else fail("roadmap grounded", JSON.stringify(r2).slice(0, 300));

  fs.rmSync(out, { recursive: true, force: true });
  fs.rmSync(repoTmp, { recursive: true, force: true });
}

async function testPaint() {
  process.stdout.write("\nUNIT — paint verify-before-claim (builds != serves)\n");
  const okGet = async () => ({ status: 200 });
  const badGet = async () => ({ status: 500 });
  const okRun = () => ({ code: 0, stdout: "", stderr: "" });

  const a = await paint.verifyServe({ buildCmd: "build", serveUrl: "http://localhost:1", entryModule: null, cwd: ".", runCmd: okRun, httpGet: okGet });
  if (a.pass) ok("serve gate: build clean + HTTP 200 → pass");
  else fail("serve pass", JSON.stringify(a));

  const b = await paint.verifyServe({ buildCmd: "build", serveUrl: "http://localhost:1", entryModule: null, cwd: ".", runCmd: okRun, httpGet: badGet });
  if (!b.pass) ok("serve gate: build clean but HTTP != 200 → FAIL (builds != serves)");
  else fail("serve builds-not-serves", JSON.stringify(b));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-paint-"));
  fs.writeFileSync(path.join(tmp, "package.json"), "{}\n");
  const rr = await paint.run(mkctx({ repoRoot: tmp, existingProject: false }));
  if (rr.status === "needs_orchestration" && !/auto/i.test(JSON.stringify(rr))) ok("paint.run: product-side (needs_orchestration; no --auto path)");
  else fail("paint run", JSON.stringify(rr).slice(0, 200));
  fs.rmSync(tmp, { recursive: true, force: true });
}

function testResearchRejection() {
  process.stdout.write("\nUNIT — anti-degrade: --research off + degrade aliases REJECTED non-zero\n");
  for (const bad of ["off", "light", "none", "auto", "fast"]) {
    const r = spawnSync(process.execPath, [ORCH, "--research", bad], { cwd: REPO, encoding: "utf8" });
    if (r.status === 2) ok(`--research ${bad} → exit 2 (rejected)`);
    else fail(`--research ${bad}`, `exit ${r.status}`);
  }
  if (driver.RESEARCH_MODES.join(",") === "simple,deep" && driver.DEFAULT_RESEARCH === "simple")
    ok("RESEARCH_MODES = simple,deep; DEFAULT = simple (floor)");
  else fail("research modes", JSON.stringify(driver.RESEARCH_MODES));
  const bs = spawnSync(process.execPath, [ORCH, "badstep"], { cwd: REPO, encoding: "utf8" });
  if (bs.status === 2) ok("unknown <step> → exit 2");
  else fail("bad step exit", `exit ${bs.status}`);
}

function testHeadlessJson() {
  process.stdout.write("\nUNIT — headless --json status (consumer dispatch contract)\n");
  const outTmp = fs.mkdtempSync(path.join(os.tmpdir(), "spinup-hl-out-"));
  const stateTmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "spinup-hl-st-")), "s.json");
  const r = spawnSync(process.execPath, [ORCH, "canon", "--repo-root", REPO, "--intent", FIXTURE, "--product", "Acme", "--out", outTmp, "--state", stateTmp, "--json"], { cwd: REPO, encoding: "utf8" });
  let parsed = null;
  try { parsed = JSON.parse(r.stdout); } catch { }
  if (parsed && parsed.status === "needs_orchestration" && parsed.orchestration_prompt && parsed.phase === "canon" && parsed.data && "serveUrl" in parsed.data)
    ok("canon --json: parseable needs_orchestration status w/ orchestration_prompt + stable data shape");
  else fail("headless canon json", `exit ${r.status} body=${(r.stdout || r.stderr || "").slice(0, 240)}`);
  if (r.status === driver.NEEDS_ORCH) ok("canon --json: exit 3 (needs_orchestration signal)");
  else fail("headless canon exit", `exit ${r.status}`);
  fs.rmSync(outTmp, { recursive: true, force: true });
}

(async () => {
  testDriver();
  await testHealthAndTrackers();
  testStateAndFlagsCli();
  await testSetup();
  await testCanon();
  await testRoadmap();
  await testPaint();
  testResearchRejection();
  testHeadlessJson();
  process.stdout.write(`\nspinup-orchestrate test: ${passed} passed, ${failed} failed\n`);
  process.exit(failed === 0 ? 0 : 1);
})();
