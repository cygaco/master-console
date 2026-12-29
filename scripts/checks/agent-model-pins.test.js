"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const catalog = require("../dispatch/catalog");
const fm = require("../dispatch/frontmatter");

const ROOT = path.resolve(__dirname, "..", "..");
const AGENTS = path.join(ROOT, ".claude", "agents");
const NO_DEFINITION = new Set([".claude/agents/_system/frontmatter-guide.md"]);

const ALLOWED = {};

function definitions() {
  const files = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".md")) files.add(path.relative(ROOT, full).split(path.sep).join("/"));
    }
  };
  walk(AGENTS);
  const registry = JSON.parse(fs.readFileSync(path.join(AGENTS, "_org", "role-registry.json"), "utf8"));
  for (const row of Object.values(registry.roles)) if (row && typeof row.spec === "string") files.add(row.spec);
  const out = [];
  for (const rel of [...files].sort()) {
    const full = path.join(ROOT, rel);
    if (NO_DEFINITION.has(rel) || !fs.existsSync(full)) continue;
    const parsed = fm.readFile(full);
    const name = fm.getValue(parsed, "name");
    const model = fm.getValue(parsed, "model");
    if (name && model) out.push({ rel, model });
  }
  return out;
}

function problem(model) {
  const m = /^claude-(fable|opus|sonnet|haiku)-/.exec(model);
  if (!m) return `names "${model}", not a full Claude model id`;
  const current = catalog.resolveModelAlias(m[1]);
  return model === current ? null : `names ${model}; the current ${m[1]} model is ${current}`;
}

test("a shipped agent definition names the current full model id of its tier", () => {
  const all = definitions();
  assert.ok(all.length > 20, `expected the agent definitions, found ${all.length}`);
  const bad = all.filter((d) => !(ALLOWED[d.rel] && ALLOWED[d.rel][0] === d.model)).map((d) => [d.rel, problem(d.model)]).filter(([, p]) => p);
  assert.deepStrictEqual(bad, []);
});

test("the check fails a short name and an older id, and passes the current one", () => {
  assert.match(problem("opus"), /not a full Claude model id/);
  assert.match(problem("claude-opus-5-5"), /the current opus model is/);
  assert.strictEqual(problem(catalog.resolveModelAlias("sonnet")), null);
});

test("every entry of the short list is still needed and says why", () => {
  const all = new Map(definitions().map((d) => [d.rel, d.model]));
  for (const [rel, [model, reason]] of Object.entries(ALLOWED)) {
    assert.strictEqual(all.get(rel), model, `${rel} no longer names ${model}: take it off the list`);
    assert.ok(reason && reason.length > 10, `${rel} needs its reason`);
  }
});
