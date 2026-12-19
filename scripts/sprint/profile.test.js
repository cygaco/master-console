"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const profile = () => require("./profile");
const { LABEL: CLAUDE_ONLY } = require("../dispatch/claude-only-text");

const reg = (statuses) => ({ schema: "x", sprints: statuses.map((s, i) => ({ id: `SP-T-${i}`, status: s })) });
const ALL = { state: "known", providers: { claude: { signedIn: true }, openai: { signedIn: true }, antigravity: { signedIn: true } } };
const CLAUDE_ONLY_SIGNIN = { state: "known", providers: { claude: { signedIn: true }, openai: { signedIn: false }, antigravity: { signedIn: false } } };

test("a project with no closed sprint gets the light profile by itself, printed with its way out", () => {
  for (const registry of [null, reg([]), reg(["planning"]), reg(["planning", "superseded"])]) {
    const c = profile().chooseProfile({ registry });
    assert.strictEqual(c.profile, "light", JSON.stringify(registry));
    assert.strictEqual(c.auto, true);
    assert.match(c.line, /light/i);
    assert.ok(c.line.includes("--profile full"), `the line names the way out: ${c.line}`);
  }
});

test("a project with a closed sprint keeps the full profile; an explicit choice always wins; anything else is refused", () => {
  for (const s of ["closed", "done", "retrospected", "released"]) assert.strictEqual(profile().chooseProfile({ registry: reg(["planning", s]) }).profile, "full", s);
  assert.strictEqual(profile().chooseProfile({ explicit: "full", registry: null }).profile, "full");
  assert.strictEqual(profile().chooseProfile({ explicit: "light", registry: reg(["closed"]) }).profile, "light");
  assert.throws(() => profile().chooseProfile({ explicit: "cheap", registry: null }), /light|full/);
});

test("the sprint command takes --profile light|full", () => {
  const full = require("./full");
  const a = full.parseArgs(["node", "full.js", "--profile", "light", "a request"]);
  assert.strictEqual(a.profile, "light");
  const b = full.parseArgs(["node", "full.js", "--profile", "full", "a request"]);
  assert.strictEqual(b.profile, "full");
  const c = full.parseArgs(["node", "full.js", "a request"]);
  assert.ok(c.profile === undefined || c.profile === null, "no flag: chosen later by the project's sprints");
});

test("the light plan cuts only the named things", () => {
  const light = profile().planFor("light", { signin: ALL });
  const full = profile().planFor("full", { signin: ALL });
  assert.strictEqual(light.builders.parallel, 1);
  assert.ok(full.builders.parallel >= 1);
  assert.strictEqual(light.requirementsDispatch, null, "no separate requirements dispatch at the highest effort");
  assert.ok(full.requirementsDispatch, "the full plan keeps its requirements dispatch");
  assert.strictEqual(light.codeReads.length, 1, "one code read, not three reviewers");
  assert.deepStrictEqual(light.designConsults, ["design-lead"], "only the direction call");
  assert.strictEqual(light.claudeSecurityLane, false);
  assert.strictEqual(light.releasePrep, false, "no release-prep step for a first sprint");
  assert.deepStrictEqual(light.judgeConsults, ["plan"], "the boundary consults folded into one plan consult");
  assert.strictEqual(light.escalateStops, true, "an ESCALATE still stops");
});

test("the light plan keeps the one outside security read, every stop condition, the test stages and the rendered check", () => {
  const light = profile().planFor("light", { signin: ALL });
  const full = profile().planFor("full", { signin: ALL });
  assert.strictEqual(light.securityReads.length, 1, "exactly one outside security read");
  const read = light.securityReads[0];
  assert.notStrictEqual(read.provider, "claude", "a lab other than the builder's");
  assert.ok(typeof read.model === "string" && read.model.length > 0, "its model is named");
  assert.ok(full.stopConditions.length >= 4, "the full plan lists its stop conditions");
  for (const s of ["cost_threshold", "beta_escalate", "hold_class_finding", "security_review_held"]) assert.ok(full.stopConditions.includes(s), `full has ${s}`);
  for (const s of full.stopConditions) assert.ok(light.stopConditions.includes(s), `light keeps the stop condition ${s}`);
  assert.ok(full.testStages.length >= 1);
  for (const s of full.testStages) assert.ok(light.testStages.includes(s), `light keeps the test stage ${s}`);
  assert.strictEqual(light.renderedCheck, true);
});

test("a light plan whose security read cannot reach another lab carries the Claude-only label, never silence", () => {
  const light = profile().planFor("light", { signin: CLAUDE_ONLY_SIGNIN });
  assert.strictEqual(light.securityReads.length, 1);
  assert.strictEqual(light.securityReads[0].label, CLAUDE_ONLY);
});

test("the sprint command's text gives the light path as at most eight steps, each one command or one file", () => {
  const text = fs.readFileSync(path.join(ROOT, ".claude", "commands", "sprint", "full.md"), "utf8");
  const start = text.search(/^#{2,3} .*light profile/im);
  assert.ok(start >= 0, "a light profile section");
  const rest = text.slice(text.indexOf("\n", start) + 1);
  const end = rest.search(/^#{2,3} /m);
  const section = end >= 0 ? rest.slice(0, end) : rest;
  const steps = section.split(/\r?\n/).filter((l) => /^\d+\.\s/.test(l));
  assert.ok(steps.length >= 6 && steps.length <= 8, `six to eight numbered steps, found ${steps.length}`);
  assert.match(section, /--profile full/);
  assert.match(section, /scripts\/first-build\/serve\.js/, "the walkthrough runs through the server helper");
  assert.match(section, /tests\//, "the walkthrough is written as the product's own test under tests/");
  assert.match(section, /scripts\/first-build\/check\.js --sprint/, "the rendered check on the sprint path");
  assert.match(section, /ignore file/i, "a change that writes local storage adds that folder to the ignore file");
  assert.doesNotMatch(section, /node -e/);
});
