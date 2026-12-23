#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { refuseArg } = require("../hooks/lib/project-path");

for (let i = 2; i < process.argv.length; i++) {
  const flag = process.argv[i];
  const value = process.argv[i + 1];
  if (flag !== "--id" || value === undefined) continue;
  const refusal = refuseArg(value, { kind: "name", flag });
  if (refusal) {
    process.stderr.write(refusal + "\n");
    process.exit(2);
  }
}

const SPRINT = require("./paths");
const { readYamlMaybe, writeYaml, readText, render } = require("./fs");

function get(flag) {
  const i = process.argv.indexOf(flag);
  return i === -1 ? null : process.argv[i + 1];
}

const id = get("--id");
const title = get("--title");
if (!id || !title) {
  process.stderr.write("Usage: --id <id> --title <title> [--request <text>]\n");
  process.exit(2);
}
const REQUEST_CAP = 3000;
const requestGiven = typeof get("--request") === "string" ? get("--request").trim() : "";
const request = requestGiven.slice(0, REQUEST_CAP);

const repo = SPRINT.PROJECT;
const regPath = SPRINT.activeRegistry;
const now = new Date().toISOString();
const reg = readYamlMaybe(regPath) || {
  schema: "mc/sprint/active-sprints/v1",
  primary: null,
  sprints: [],
  created_at: now,
  updated_at: now,
};
if (!Array.isArray(reg.sprints)) reg.sprints = [];
const pointer = `.claude/project/sprint/sprints/${id}`;

if (reg.sprints.some((s) => s.id === id)) {
  process.stderr.write(`sprint ${id} already exists\n`);
  process.exit(1);
}
if (fs.existsSync(path.join(repo, pointer, "current.yaml"))) {
  process.stderr.write(`sprint ${id} was not opened: its folder ${pointer} already holds a record this command did not write; choose another id\n`);
  process.exit(1);
}

reg.sprints.push({
  id,
  title,
  status: "planning",
  lane: { type: "default", value: null, isolation_notes: "" },
  layout: "per_sprint_subdir",
  pointer,
  created_at: now,
  updated_at: now,
});
reg.primary = id;
reg.updated_at = now;

const head = spawnSync("git", ["-C", repo, "rev-parse", "--verify", "HEAD"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
  windowsHide: true,
});
const baseCommit = head.status === 0 ? head.stdout.trim() || null : null;

writeYaml(regPath, reg);
fs.mkdirSync(path.join(repo, pointer), { recursive: true });

const sprintDir = path.join(repo, pointer);
const tmplDir = path.join(SPRINT.templates, "init");
const renderData = {
  sprint_id: id,
  sprint_title: title,
  sprint_objective: "Run /sprint:plan to set this.",
  created_at: now,
  updated_at: now,
  project_name: "your project",
};
for (const t of [
  { tmpl: "current-sprint.yaml.tmpl", out: "current.yaml", fallback: minimalCurrent },
  { tmpl: "sprint-progress.yaml.tmpl", out: "progress.yaml", fallback: minimalProgress },
]) {
  const outPath = path.join(sprintDir, t.out);
  if (fs.existsSync(outPath)) continue;
  const tmplText = readText(path.join(tmplDir, t.tmpl));
  const extra = t.out === "current.yaml" ? { base_commit: baseCommit, ...(request ? { request } : {}) } : {};
  if (tmplText !== null) {
    const tail = Object.entries(extra)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`)
      .join("");
    const body = render(tmplText, renderData);
    fs.writeFileSync(outPath, tail ? `${body.replace(/\n*$/, "\n")}${tail}` : body, "utf8");
  } else {
    writeYaml(outPath, { ...t.fallback(id, title, now), ...extra });
  }
}
process.stdout.write(`tracker: current.yaml + progress.yaml ready for ${id}\n`);
process.stdout.write(
  request
    ? `request: ${request.length} characters of the person's request written into the sprint's record${requestGiven.length > REQUEST_CAP ? ` (cut from ${requestGiven.length})` : ""}\n`
    : "request: none given; the design step will write the direction from the sprint's title alone\n",
);

try {
  const ledger = require("./ledger");
  const lr = ledger.appendSprintRow({
    id,
    title,
    status: "planning",
    startedAt: now,
  });
  if (lr.written) {
    process.stdout.write(`roadmap: ROADMAP.md row added for ${id}\n`);
  } else if (lr.reason !== "already-present") {
    process.stderr.write(`roadmap: skipped (${lr.reason})\n`);
  }
} catch (err) {
  process.stderr.write(`roadmap: skipped (${err.message})\n`);
}

process.stdout.write(`added ${id} as primary\n`);

function minimalCurrent(id, title, now) {
  return {
    id,
    title,
    objective: "Run /sprint:plan to set this.",
    status: "not_started",
    created_at: now,
    updated_at: now,
    source_request: "",
    interpreted_intent: "",
    plan_contract: null,
    risk_level: "low",
    approval_state: "none_required",
    current_phase: "idle",
    tickets: {
      proposed: [],
      planned: [],
      designed: [],
      ready_for_execution: [],
      in_progress: [],
      blocked: [],
      waiting_on_human: [],
      waiting_on_external_service: [],
      in_review: [],
      qa_failed: [],
      redteam_failed: [],
      done: [],
      released: [],
      deferred: [],
      abandoned: [],
      reopened: [],
      superseded: [],
    },
    requirements: {
      prd: null,
      high_level_stories: null,
      granular_stories: null,
      copy: null,
      inputs: null,
      trace: null,
      acceptance_criteria: null,
      qa_plan: null,
      redteam_plan: null,
      release_plan: null,
    },
  };
}

function minimalProgress(id, _title, now) {
  return {
    sprint: id,
    updated_at: now,
    current_phase: "idle",
    current_command: "none",
    current_ticket: null,
    current_task: null,
    current_loop: null,
    status: "starting",
    last_completed_step: "tracker_initialized",
    next_action:
      "Run /sprint:plan with a brief plain-language request to begin.",
    active_files: [],
    modified_files: [],
    blockers: [],
    approvals_needed: [],
    external_services_needed: [],
    resume_command: "/sprint:plan",
    safe_to_continue: true,
    stop_reason: null,
  };
}
