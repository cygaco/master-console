#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const SPRINT_ID = "SP-99999999-001";
const SPRINT_STORE = path.join(".claude", "project", "sprint");

function copyDir(src, dst) {
  fs.cpSync(src, dst, { recursive: true });
}

function buildProject() {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "mc-records-nohome-")));
  const home = path.join(tmp, "fakehome", "someone");
  fs.mkdirSync(home, { recursive: true });
  for (const rel of [
    ".claude/paths.json",
    "schemas/sprint",
    "_mc/templates/sprint",
    "scripts/hooks/lib",
    "scripts/sprint",
    "scripts/dispatch/legacy-cutoff.js",
  ]) {
    const src = path.join(REPO, rel);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (fs.statSync(src).isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
  const SPRINT = require("./paths");
  const routingRel = path.relative(REPO, SPRINT.routing);
  fs.mkdirSync(path.dirname(path.join(tmp, routingRel)), { recursive: true });
  fs.copyFileSync(SPRINT.routing, path.join(tmp, routingRel));
  const store = path.join(tmp, SPRINT_STORE);
  for (const sub of ["sprints", "history", "plan-contracts", "checkpoints", "decisions", "requirements", "releases", "full-reports"]) {
    fs.mkdirSync(path.join(store, sub), { recursive: true });
  }
  fs.mkdirSync(path.join(store, "sprints", SPRINT_ID), { recursive: true });
  fs.writeFileSync(
    path.join(store, "active-sprints.yaml"),
    [
      "schema: mc/sprint/active-sprints/v1",
      `primary: ${SPRINT_ID}`,
      "sprints:",
      `  - id: ${SPRINT_ID}`,
      '    title: "Records test sprint"',
      "    status: planning",
      "    lane:",
      "      type: feature",
      '      value: "lane"',
      '      isolation_notes: ""',
      "    layout: per_sprint_subdir",
      `    pointer: "${SPRINT_STORE.replace(/\\/g, "/")}/sprints/${SPRINT_ID}"`,
      '    created_at: "2026-01-01T00:00:00.000Z"',
      '    updated_at: "2026-01-01T00:00:00.000Z"',
      'created_at: "2026-01-01T00:00:00.000Z"',
      'updated_at: "2026-01-01T00:00:00.000Z"',
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(tmp, "payload.json"),
    JSON.stringify({
      source_request: "records test",
      interpreted_intent: "check records carry no absolute path",
      user_or_business_outcome: "records stay portable",
      requirement_areas: [{ id: "R-1", title: "one" }],
    }),
    "utf8",
  );
  spawnSync("git", ["init", "-q"], { cwd: tmp });
  return { tmp, home };
}

function envFor(tmp, home) {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: tmp, HOME: home, USERPROFILE: home };
  for (const k of Object.keys(env)) {
    if (/^(MC|WARPOS)_SPRINT_ID$/i.test(k)) delete env[k];
  }
  return env;
}

function run(tmp, home, args, label) {
  const r = spawnSync(process.execPath, args, { cwd: tmp, env: envFor(tmp, home), encoding: "utf8" });
  return { label, status: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

function walk(dir, out) {
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, name.name);
    if (name.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function forms(abs) {
  const fwd = abs.replace(/\\/g, "/");
  const bak = abs.replace(/\//g, "\\");
  const set = new Set([fwd, bak, bak.replace(/\\/g, "\\\\"), fwd.replace(/\//g, "\\/")]);
  const m = /^([A-Za-z]):\//.exec(fwd);
  if (m) {
    set.add(`/${m[1].toLowerCase()}/${fwd.slice(3)}`);
    set.add(`${m[1].toLowerCase()}:/${fwd.slice(3)}`);
  }
  return [...set];
}

function main() {
  const { tmp, home } = buildProject();
  const runs = [];
  const sd = ["--sprint", SPRINT_ID];
  const s = (n) => path.join(tmp, "scripts", "sprint", n);
  runs.push(run(tmp, home, [s("plan.js"), "--payload", path.join(tmp, "payload.json"), ...sd], "plan"));
  runs.push(run(tmp, home, [s("design.js"), "--documentation-scale", "m", ...sd], "design"));
  runs.push(run(tmp, home, [s("release.js"), "prepare", ...sd], "release prepare"));
  const promptAbs = path.join(tmp, ".claude", "runtime", "epsilon-prompts", "p.txt");
  runs.push(
    run(
      tmp,
      home,
      [
        "-e",
        `const f=require(${JSON.stringify(path.join(REPO, "scripts", "sprint", "full.js"))});` +
          `f.writeHaltReport({sprintId:${JSON.stringify(SPRINT_ID)},currentPhase:"design",preset:{preset_name:"x"},planContractId:null},` +
          `{halt_reason:"x",message:"m",next_human_action:${JSON.stringify("run node scripts/dispatch-claude.js builder " + promptAbs + " -w")}});`,
      ],
      "halt report",
    ),
  );
  const regPath = path.join(tmp, SPRINT_STORE, "active-sprints.yaml");
  fs.writeFileSync(regPath, fs.readFileSync(regPath, "utf8").replace("status: planning", "status: closed"), "utf8");
  const curPath = path.join(tmp, SPRINT_STORE, "sprints", SPRINT_ID, "current.yaml");
  if (fs.existsSync(curPath)) {
    fs.writeFileSync(curPath, fs.readFileSync(curPath, "utf8").replace(/^status: .*$/m, "status: closed"), "utf8");
  }
  runs.push(run(tmp, home, [s("retrospective.js"), "--no-synth", ...sd], "retrospective"));

  const store = path.join(tmp, SPRINT_STORE);
  const files = walk(store, []);
  assert.ok(files.length > 3, "the writers produced records: " + runs.map((r) => `${r.label}=${r.status}`).join(" "));
  for (const r of runs) {
    assert.ok(r.status === 0, `${r.label} ran (exit ${r.status}): ${r.out.slice(0, 400)}`);
  }
  const needles = [...forms(tmp), ...forms(home), ...forms(os.homedir())];
  const hits = [];
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    const hay = process.platform === "win32" ? text.toLowerCase() : text;
    for (const n of needles) {
      const nn = process.platform === "win32" ? n.toLowerCase() : n;
      if (hay.includes(nn)) {
        const line = text.split(/\r?\n/).find((l) => (process.platform === "win32" ? l.toLowerCase() : l).includes(nn));
        hits.push(`${path.relative(tmp, f).split(path.sep).join("/")} carries ${n} in: ${String(line).trim().slice(0, 300)}`);
        break;
      }
    }
  }
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
  }
  assert.deepStrictEqual(hits, [], "records carry an absolute path:\n  " + hits.join("\n  "));
  process.stdout.write(`ok: ${files.length} sprint records scanned, none carries an absolute path\n`);
}

try {
  main();
} catch (err) {
  process.stderr.write(`FAIL: ${err.message}\n`);
  process.exit(1);
}
