"use strict";

const GRANT_SCRIPT = "scripts/mc/permissions/grant.js";
const SCREEN_SCRIPT = "scripts/mc/permissions/screen.js";

const EDIT_RULE = "Edit(./**)";

const ENGINE_COMMANDS = [
  { script: "scripts/mode-set.js", why: "records which working mode the session is in", pathArgs: [] },
  { script: "scripts/checks/adhoc-team-hygiene.js", why: "checks which helper agents are still around", pathArgs: [] },
  { script: "scripts/dispatch/harness-spawn-model.js", why: "looks up which model a helper agent runs on", pathArgs: [] },
  { script: "scripts/trackers/validate.js", why: "checks that the project's trackers are consistent", pathArgs: [] },
  { script: "scripts/skills/skill-hook-points.js", why: "looks up what a command has to run at a given point", pathArgs: [] },
  { script: "scripts/hooks/first-run.js", why: "records that the first-session offer was dismissed", pathArgs: [] },
  { script: SCREEN_SCRIPT, why: "shows the permissions screen; it changes nothing", pathArgs: [] },
  {
    script: "scripts/sprint/ticket.js",
    why: "creates and updates the sprint's tickets",
    pathArgs: [
      { flag: "--id", kind: "name", argv: ["update", "--id", "{}", "--status", "planned"] },
      { flag: "--sprint", kind: "name", argv: ["create", "--title", "t", "--type", "chore", "--sprint", "{}"] },
    ],
  },
  {
    script: "scripts/sprint/add-sprint.js",
    why: "adds a sprint to the project's list",
    pathArgs: [{ flag: "--id", kind: "name", argv: ["--id", "{}", "--title", "t"] }],
  },
  {
    script: "scripts/sprint/validate-autonomy-config.js",
    why: "checks the sprint's settings file",
    pathArgs: [
      { flag: "--file", kind: "path", argv: ["--file", "{}"] },
      { flag: "--schema", kind: "path", argv: ["--schema", "{}"] },
    ],
  },
];

const FORBIDDEN_SCRIPTS = [
  "scripts/turbo/apply.js",
  "scripts/dispatch-claude.js",
  "scripts/dispatch-agent.js",
  "scripts/dispatch-review.js",
  "scripts/sprint/full.js",
  "scripts/sprint/epsilon-runtime.js",
  "scripts/sprint/release.js",
  "scripts/mc/update.js",
  "scripts/mc-setup.js",
  GRANT_SCRIPT,
  "scripts/mc/permissions/ask-first.js",
];

const ruleFor = (script) => `Bash(node ${script} *)`;

const DEFAULT_ROWS = [
  {
    id: "R1",
    rules: [EDIT_RULE],
    plain: "edit and create files in this project",
    implication:
      "It can change, add or overwrite any file in this project, including Master Console's own settings and guards and git's hook scripts, so it can change what it is allowed to do. Commit often so you can undo.",
  },
  {
    id: "R2",
    rules: ["Bash(git *)"],
    plain: "run any git command",
    implication:
      "This includes pushing to your remote repositories and discarding uncommitted changes, and git can be told to start another program.",
  },
  {
    id: "R3",
    rules: ["Bash(node scripts/dispatch-claude.js *)", "Bash(MC_DISPATCH_BACKGROUND=1 node scripts/dispatch-claude.js *)"],
    plain: "start builder agents with Master Console's builder command",
    implication: "Each builder is another Claude Code run that uses your plan's usage; it works in its own copy of the project.",
  },
];

const BOOKKEEPING_ROW = {
  id: "--",
  plain: "run Master Console's own bookkeeping commands (always on)",
  implication:
    "They read and update this project's trackers and records, and refuse a network location or a path outside the project.",
};

const askFirstAllow = () => ENGINE_COMMANDS.map((c) => ruleFor(c.script));

function defaultAllow({ without = [] } = {}) {
  for (const id of without) {
    if (!DEFAULT_ROWS.some((r) => r.id === id)) throw new Error(`unknown permission row: ${id}`);
  }
  return [...askFirstAllow(), ...DEFAULT_ROWS.filter((r) => !without.includes(r.id)).flatMap((r) => r.rules)];
}

module.exports = {
  GRANT_SCRIPT,
  SCREEN_SCRIPT,
  EDIT_RULE,
  ENGINE_COMMANDS,
  FORBIDDEN_SCRIPTS,
  DEFAULT_ROWS,
  BOOKKEEPING_ROW,
  ruleFor,
  askFirstAllow,
  defaultAllow,
};
