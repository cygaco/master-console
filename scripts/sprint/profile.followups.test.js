"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const hookPoints = require("./hook-points");

const roles = (step, comp) => hookPoints.agentsForStep(step, comp).map((a) => a.role);

test("the design lead's design-step consult fires under the full profile only", () => {
  const ui = { unit_types: ["ui"], max_risk: "low", domains: [] };
  assert.ok(roles("design", { ...ui }).includes("design-lead"), "full (no profile named): fires as before");
  assert.ok(roles("design", { ...ui, profile: "full" }).includes("design-lead"), "full: fires");
  assert.ok(!roles("design", { ...ui, profile: "light" }).includes("design-lead"), "light: the direction call is the one design-lead call");
});

test("the hook coverage scan builds each sprint's composition with its recorded profile", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "checks", "sprint-hook-coverage.js"), "utf8");
  const derivations = src.match(/compositionFromTickets\(/g) || [];
  assert.ok(derivations.length >= 1);
  assert.match(src, /recordedProfile\(/, "reads the sprint's recorded profile");
  const bare = src.match(/=\s*hookPoints\.compositionFromTickets\(ticketFieldsFor\(sid\)\);/g) || [];
  assert.strictEqual(bare.length, 0, "no composition is built without the sprint's profile");
});
