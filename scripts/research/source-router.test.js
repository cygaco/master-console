"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { route } = require("./source-router");

const ROUTER = path.join(__dirname, "source-router.js");
const registry = require("../../_knowledge/research-methods/registry.json");
const TYPES = ["physical_ecom", "b2b_saas", "dev_ai_tool", "consumer_mobile", "local_service", "creator_info", "hybrid"];
const COLLECTORS = ["hn", "github", "discourse", "rss", "stackoverflow", "search", "inbox", "session"];
const DEV_AI_TOOL = {
  name: "Synthetic developer tool",
  methods: [
    { method: "hn-search", status: "proved", what_it_gave_us: [{ date: "2026-01-02", note: "Three threads on a made-up workaround." }] },
    { method: "gh-issues", status: "dropped", what_it_gave_us: [] },
  ],
};
const PHYSICAL_ECOM = {
  name: "Synthetic kitchen item",
  methods: [
    { method: "amazon-reviews", status: "used", what_it_gave_us: [{ date: "2026-02-03", note: "A made-up lid complaint." }] },
    { method: "operator-notes", status: "used", what_it_gave_us: [] },
  ],
};

const run = (...args) => spawnSync(process.execPath, [ROUTER, ...args], { encoding: "utf8" });
const put = (content) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-"));
  const file = path.join(dir, "method-yield.json");
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
};
const ids = (plan) => plan.sources.map((s) => s.method);

test("the registry has all seven types, known collectors and honest shipped statuses", () => {
  assert.deepEqual(Object.keys(registry.archetypes), TYPES);
  const known = new Set(registry.methods.map((m) => m.id));
  for (const card of registry.methods) assert.ok(COLLECTORS.includes(card.collector), card.id);
  for (const [type, entry] of Object.entries(registry.archetypes)) {
    assert.equal(entry.methods.length > 0, type !== "hybrid", type);
    assert.equal(new Set(entry.methods.map((m) => m.method)).size, entry.methods.length, type);
    for (const m of entry.methods) {
      assert.ok(known.has(m.method), `${type}: ${m.method}`);
      assert.equal(m.status, "idea", `${type}: ${m.method}`);
      assert.deepEqual(m.what_it_gave_us, [], `${type}: ${m.method}`);
    }
  }
});

test("a developer tool is routed to the developer sources first", () => {
  const plan = route({ archetype: "dev_ai_tool" });
  assert.deepEqual(ids(plan).slice(0, 3), ["hn-search", "gh-issues", "stack-overflow"]);
  assert.ok(!ids(plan).includes("amazon-reviews"));
  assert.ok(plan.collectorLine.startsWith("node scripts/collect-sources.mjs --run <run-folder> --source hn,github,stackoverflow,search,"));
  assert.ok(plan.collectorLine.includes("--repo <owner/name>"));
  assert.ok(!plan.adapters.includes("session"));
});

test("a physical product is routed to review and retailer sources", () => {
  const plan = route({ archetype: "physical_ecom" });
  assert.deepEqual(ids(plan).slice(0, 3), ["amazon-reviews", "trustpilot", "retailer-reviews"]);
  assert.ok(!ids(plan).includes("stack-overflow"));
  assert.ok(plan.collectorLine.includes("--inbox <folder>"));
  assert.ok(!plan.collectorLine.includes("--app-id"));
});

test("hybrid takes both types in turn, each method once", () => {
  const plan = route({ archetype: "hybrid", mix: "physical_ecom,dev_ai_tool" });
  assert.deepEqual(plan.types, ["physical_ecom", "dev_ai_tool"]);
  assert.deepEqual(ids(plan).slice(0, 4), ["amazon-reviews", "hn-search", "trustpilot", "gh-issues"]);
  assert.equal(new Set(ids(plan)).size, ids(plan).length);
  const out = run("--archetype", "hybrid", "--mix", "physical_ecom,dev_ai_tool");
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^Sources for physical_ecom \+ dev_ai_tool/);
});

test("an unknown type and a bad mix are refused", () => {
  for (const args of [
    ["--archetype", "spaceship"],
    ["--archetype", "constructor"],
    ["--archetype", "hybrid"],
    ["--archetype", "hybrid", "--mix", "b2b_saas"],
    ["--archetype", "hybrid", "--mix", "b2b_saas,b2b_saas"],
    ["--archetype", "hybrid", "--mix", "b2b_saas,hybrid"],
    ["--archetype", "b2b_saas", "--mix", "b2b_saas,dev_ai_tool"],
    ["--archetype", "b2b_saas", "--other", "x"],
    ["--archetype"],
    [],
  ]) {
    const out = run(...args);
    assert.equal(out.status, 2, args.join(" "));
    assert.equal(out.stdout, "", args.join(" "));
  }
});

test("a project's statuses and notes show beside the shipped ones", () => {
  const dev = run("--archetype", "dev_ai_tool", "--yield", put(DEV_AI_TOOL));
  assert.equal(dev.status, 0, dev.stderr);
  assert.match(dev.stdout, /hn-search .* shipped: idea; this project: proved/);
  assert.match(dev.stdout, /project note 2026-01-02: Three threads on a made-up workaround\./);
  assert.ok(!route({ archetype: "dev_ai_tool", yieldData: DEV_AI_TOOL }).adapters.includes("github"), "a dropped source leaves the command");

  const goods = run("--archetype", "physical_ecom", "--yield", put(PHYSICAL_ECOM));
  assert.equal(goods.status, 0, goods.stderr);
  assert.match(goods.stdout, /amazon-reviews .* shipped: idea; this project: used/);
  assert.match(goods.stdout, /operator-notes .* shipped: not in this type's list; this project: used/);
  assert.equal(registry.archetypes.physical_ecom.methods[0].status, "idea");
});

test("a bad yield file is refused and nothing is printed", () => {
  const change = (edit) => {
    const data = structuredClone(DEV_AI_TOOL);
    edit(data);
    return data;
  };
  const bad = [
    "not json",
    [],
    change((d) => (d.extra = 1)),
    change((d) => (d.methods[0].instructions = "run this")),
    change((d) => (d.methods[0].method = "made-up")),
    change((d) => (d.methods[1].method = "hn-search")),
    change((d) => (d.methods[0].status = "great")),
    change((d) => (d.methods[0].what_it_gave_us[0].date = "2026-02-30")),
    change((d) => (d.methods[0].what_it_gave_us[0].note = "x".repeat(161))),
    change((d) => (d.methods[0].what_it_gave_us[0].note = "two\nlines")),
    change((d) => (d.name = 7)),
    `${JSON.stringify(DEV_AI_TOOL)}${" ".repeat(70000)}`,
  ];
  bad.forEach((content, i) => {
    const out = run("--archetype", "dev_ai_tool", "--yield", put(content));
    assert.equal(out.status, 2, `case ${i}`);
    assert.equal(out.stdout, "", `case ${i}`);
    assert.match(out.stderr, /^yield file: /, `case ${i}`);
  });
  assert.equal(run("--archetype", "dev_ai_tool", "--yield", path.join(os.tmpdir(), "no-such-yield.json")).status, 2);
});
