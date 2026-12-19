"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");

const AUDITED = {
  "scripts/hooks/team-guard.js": "BLOCKS: sprint branch (a worker passes on a project-scoped team record carrying the sprint face, or by a read-only role) and adhoc branch",
  "scripts/hooks/lib/mode.js": "no block: the adhoc heartbeat as a legacy fallback for the mode",
  "scripts/hooks/mode-lifecycle-guard.js": "no block: finds this project's team for its report-only advisory",
  "scripts/hooks/session-start.js": "no block: team readiness advisory; writes the session's team-live marker",
  "scripts/hooks/session-end-team-teardown.js": "no block: request-only teardown record",
  "scripts/hooks/smart-context.js": "no block: team lines in its context (switched off)",
  "scripts/teams/lifecycle.js": "no block: a script, not a hook",
  "scripts/checks/adhoc-team-hygiene.js": "no block: a script, not a hook",
};

const READS_TEAMS = /(['"`])teams\1|\.claude[\\/]+teams/;

function scriptFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "node_modules") scriptFiles(p, out); }
    else if (/\.(c|m)?js$/.test(e.name) && !/\.test\.(c|m)?js$/.test(e.name)) out.push(p);
  }
  return out;
}

test("every script that reads the team records folder is audited, and every audited file still exists", () => {
  const readers = scriptFiles(path.join(ROOT, "scripts"))
    .filter((f) => READS_TEAMS.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(ROOT, f).split(path.sep).join("/"))
    .sort();
  const unaudited = readers.filter((f) => !(f in AUDITED));
  assert.deepStrictEqual(unaudited, [], "audit each new reader of the team records folder and add it here with its class");
  for (const f of Object.keys(AUDITED)) assert.ok(fs.existsSync(path.join(ROOT, f)), `audited file is missing: ${f}`);
});

test("the read-only role library reads role files, never the team records folder", () => {
  const lib = path.join(ROOT, "scripts", "hooks", "lib", "read-only-role.js");
  assert.ok(fs.existsSync(lib), "scripts/hooks/lib/read-only-role.js exists");
  assert.doesNotMatch(fs.readFileSync(lib, "utf8"), READS_TEAMS);
});
