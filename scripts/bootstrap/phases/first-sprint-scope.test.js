"use strict";
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");

test("the roadmap rule names the first-version list for Epic-1 sprint-1 and keeps EPICS + sprints", () => {
  const src = read("scripts/bootstrap/phases/roadmap.js");
  assert.ok(!src.includes("Epic-1 sprint-1 = the core loop on screen via the paint step)"), "no longer only the core loop on screen");
  const rules = src.match(/Epic-1 sprint-1 = [^`]*/g) || [];
  assert.ok(rules.length >= 2, "both rule strings are present");
  for (const r of rules) assert.match(r, /_mc\/templates\/first-version\/FIRST_VERSION\.md/, `rule names the list: ${r}`);
  assert.match(src, /EPICS \+ sprints/, "the roadmap prompt still asks for EPICS + sprints");
});

test("the first-version list gains a section for any public web page and keeps its unit-test line", () => {
  const text = read("_mc/templates/first-version/FIRST_VERSION.md");
  const start = text.search(/^## .*public web page/im);
  assert.ok(start >= 0, "a section for any public web page");
  const rest = text.slice(text.indexOf("\n", start) + 1);
  const end = rest.search(/^## /m);
  const section = end >= 0 ? rest.slice(0, end) : rest;
  for (const re of [/title/i, /description/i, /\bog\b|Open Graph/i, /canonical/i, /robots\.txt/, /sitemap\.xml/, /metadata route/i]) assert.match(section, re);
  assert.ok(text.includes("- [ ] Unit tests cover the core logic, and one smoke test covers the main path."), "the unit-test line is kept");
});

test("the decision policy says beside its public-surface rule what is NOT a publication", () => {
  const text = read(".claude/agents/president/_system/policy/decision-policy.md");
  const start = text.indexOf("## Escalation red lines");
  assert.ok(start >= 0);
  const rest = text.slice(start + 1);
  const end = rest.search(/^## /m);
  const section = end >= 0 ? rest.slice(0, end) : rest;
  const sentence = section.split(/\r?\n/).find((l) => /not a publication|is not publishing/i.test(l));
  assert.ok(sentence, "one sentence says what is not a publication");
  for (const re of [/own code/i, /draft/i, /test mode/i, /labell?ed test/i]) assert.match(sentence, re);
  assert.match(sentence, /deploy/i, "deploying stays the founder's");
  assert.match(sentence, /push/i, "pushing public stays the founder's");
  assert.match(sentence, /post/i, "posting stays the founder's");
});

test("the three red lines and the asked-once list are byte-identical to the base", () => {
  const lines = read(".claude/agents/president/_system/policy/decision-policy.md").split(/\r?\n/);
  const want = {
    "- **A new public surface**": "f6df60a1d172ede6527c02e4306c66f45a56e86efe2940d39782c0817029ddd6",
    "- **Spend of $5 or more**": "052a39c3457b99beb8359187a70332a2658ac2f9788634ce718f5f0158774db6",
    "- **An irreversible action**": "2256f18829b0bef5e6b36c1fca60dd99c280648282d916aa84b29ec168824a1e",
    "3. Asked once:": "af37e3d5dc64de298c18c9162d4ba7275025b39d547e32753123a81d47334e01",
  };
  for (const [prefix, digest] of Object.entries(want)) {
    const hits = lines.filter((l) => l.startsWith(prefix));
    assert.strictEqual(hits.length, 1, `one line starts ${prefix}`);
    assert.strictEqual(sha(hits[0]), digest, `${prefix} is unchanged`);
  }
});
