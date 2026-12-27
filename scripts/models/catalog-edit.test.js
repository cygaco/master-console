#!/usr/bin/env node
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mc-catalog-")));
const SRC = path.resolve(__dirname, "..", "..");
process.env.CLAUDE_PROJECT_DIR = ROOT;
const A = (rel) => path.join(ROOT, ...rel.split("/"));
const copy = (rel) => {
  fs.mkdirSync(path.dirname(A(rel)), { recursive: true });
  fs.copyFileSync(path.join(SRC, ...rel.split("/")), A(rel));
};
for (const dir of ["scripts/dispatch", "scripts/hooks/lib"]) {
  for (const f of fs.readdirSync(path.join(SRC, ...dir.split("/")))) {
    if (/\.js$/.test(f) && !/\.test\.js$/.test(f)) copy(`${dir}/${f}`);
  }
}
copy("scripts/dispatch-agent.js");
copy("scripts/agents/provider-trace.js");
copy("scripts/models/check.js");

const ROWS = "scripts/dispatch/catalog-models.json";
const CATALOG = "scripts/dispatch/catalog.js";
const SHIPPED_ROWS = fs.readFileSync(path.join(SRC, ...ROWS.split("/")), "utf8").replace(/\r\n/g, "\n");
const SHIPPED_CATALOG = fs.readFileSync(path.join(SRC, ...CATALOG.split("/")));
const BARE_ROWS = `${SHIPPED_ROWS.slice(0, SHIPPED_ROWS.indexOf("\n  ]"))}\n  ]\n}\n`;

process.chdir(ROOT);
const lib = require(path.join(SRC, "scripts", "models", "catalog-edit.js"));
const models = require(path.join(SRC, "scripts", "models", "models.js"));
const swapLib = require(path.join(SRC, "scripts", "models", "swap.js"));

const BACKUPS = A(".claude/runtime");
const w = (rel, text) => {
  fs.mkdirSync(path.dirname(A(rel)), { recursive: true });
  fs.writeFileSync(A(rel), text, "utf8");
};
const rowsText = () => fs.readFileSync(A(ROWS), "utf8");
const PINS = [
  ".claude/agents/_org/presets/default.json",
  ".claude/agents/_org/role-registry.json",
  ".claude/agents/_org/panel-lane-manifest.json",
  ".claude/manifest.json",
  ".claude/agents/president/_system/policy/provider-fallback.json",
  ".claude/agents/president/_system/policy/sprint-routing.json",
  ".claude/agents/x/one.md",
];
const REGISTRY_TEXT = JSON.stringify({
  roles: {
    beta: { tier: "face", provider: "openai", model: "gpt-6.2-sol", effort: "high" },
    "design-quality": { tier: "lead", provider: "claude", model: "claude-opus-5-5", effort: "high", claude_pinned: true },
  },
});
const presetText = (betaHead) =>
  JSON.stringify({
    id: "default",
    kind: "full",
    reason: "test setup",
    evidence: ["test setup"],
    chains: {
      beta: [betaHead, { provider: "antigravity", model: "gemini-4-argon-high", effort: null }, { provider: "claude", model: "claude-opus-5-5", effort: "high" }],
      "design-quality": [{ provider: "claude", model: "claude-opus-5-5", effort: "high" }],
    },
  });
const PRESET_TEXT = presetText({ provider: "openai", model: "gpt-6.2-sol", effort: "high" });
const LOCK = `${ROWS}.lock`;
function fixture() {
  fs.rmSync(A(".claude"), { recursive: true, force: true });
  fs.rmSync(A(LOCK), { force: true });
  w(ROWS, SHIPPED_ROWS);
  fs.writeFileSync(A(CATALOG), SHIPPED_CATALOG);
  for (const rel of PINS) w(rel, rel.endsWith(".md") ? "---\nname: one\n---\n" : "{}\n");
  w(PINS[0], PRESET_TEXT);
  w(PINS[1], REGISTRY_TEXT);
  w(".claude/framework-installed.json", '{"installId":"catalog-test-install","assets":[]}\n');
}

const realStderr = process.stderr.write;
process.stderr.write = function (chunk, ...rest) {
  return String(chunk).startsWith("[registry-roles]") ? true : realStderr.call(process.stderr, chunk, ...rest);
};

const run = (o) => lib.catalogEdit({ root: ROOT, ...o });
const cli = (args) => {
  const lines = [];
  const code = models.main(["catalog", ...args], { root: ROOT, out: (s) => lines.push(s) });
  return { code, text: lines.join("\n") };
};
const undo = (id) => swapLib.undo({ root: ROOT, id, noRegen: true, syncSpecs: () => ({ ok: true, detail: "ok" }) });
const catalog = () => lib.loadCatalog(ROOT);
const catalogUntouched = () => ok(fs.readFileSync(A(CATALOG)).equals(SHIPPED_CATALOG), "catalog.js changed");

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fixture();
    fn();
    passed++;
  } catch (e) {
    failures.push(`${name}: ${e.message}`);
  }
}
const ok = (c, m) => {
  if (!c) throw new Error(m);
};
const eq = (a, b, m) => {
  if (a !== b) throw new Error(`${m || "not equal"}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
};
const once = (text, from, to) => {
  eq(text.split(from).length, 2, `anchor ${JSON.stringify(from)}`);
  return text.replace(from, () => to);
};

const ADD = ["add", "openai", "gpt-9-test", "--context", "1000", "--input-price", "2.5", "--output-price", "10", "--effort", "low,high"];
const ADDED_BLOCK = [
  "    },",
  "    {",
  '      "provider": "openai",',
  '      "id": "gpt-9-test",',
  '      "displayName": "gpt-9-test",',
  '      "effortLevels": ["low", "high"],',
  '      "contextTokens": 1000,',
  '      "pricing": {',
  '        "inPerMTok": 2.5,',
  '        "outPerMTok": 10',
  "      }",
  "    }",
  "  ]",
].join("\n");

test("add, retire and default write nothing without --apply", () => {
  for (const args of [ADD, ["retire", "claude", "claude-sonnet-4-6"], ["default", "openai", "gpt-6-luna"]]) {
    const r = cli(args);
    eq(r.code, 0, r.text);
    ok(/^plan: /.test(r.text) && /nothing written/.test(r.text), r.text);
  }
  eq(rowsText(), SHIPPED_ROWS, "data file changed");
  ok(!fs.existsSync(BACKUPS), "a backup was taken");
  catalogUntouched();
});

test("add writes exactly the new row, byte for byte elsewhere, and the catalog serves it", () => {
  const r = cli([...ADD, "--apply"]);
  eq(r.code, 0, r.text);
  eq(rowsText(), once(SHIPPED_ROWS, "    }\n  ]", ADDED_BLOCK), "data file");
  const c = catalog();
  const m = c.getModel("openai", "gpt-9-test");
  ok(m && m.pricing.inPerMTok === 2.5 && m.contextTokens === 1000, "model fields");
  eq(c.validateTuple("openai", "gpt-9-test", "high"), null);
  ok(/undo: node scripts\/models\/models\.js undo \S+ --no-regen/.test(r.text), r.text);
  catalogUntouched();
});

test("a data file with a byte-order mark is refused: the catalog would ignore all of it", () => {
  const original = "﻿" + SHIPPED_ROWS;
  w(ROWS, original);
  const r = run({ action: "add", provider: "openai", id: "gpt-9-test", apply: true });
  ok(!r.ok && /byte-order mark/.test(r.lines[0]), r.lines[0]);
  eq(rowsText(), original);
});

test("CRLF line endings survive an edit, and undo restores the exact bytes", () => {
  const original = SHIPPED_ROWS.replace(/\n/g, "\r\n");
  w(ROWS, original);
  const r = run({ action: "add", provider: "openai", id: "gpt-9-test", apply: true });
  ok(r.ok, r.lines.join("|"));
  const after = rowsText();
  ok(!/[^\r]\n/.test(after), "line endings lost");
  const added = '    },\r\n    {\r\n      "provider": "openai",\r\n      "id": "gpt-9-test",\r\n      "displayName": "gpt-9-test"\r\n    }\r\n  ]';
  eq(after, once(original, "    }\r\n  ]", added), "data file");
  ok(undo(r.backup).ok, "undo");
  eq(rowsText(), original, "not byte-identical after undo");
});

test("retiring a data row removes only that row (first, middle and last)", () => {
  const block = (id, display) => `    {\n      "provider": "antigravity",\n      "id": "${id}",\n      "displayName": "${display}"\n    },\n`;
  for (const [id, display] of [["gemini-4-neon-high", "Gemini 4 Neon (High)"], ["gemini-4-carbon-high", "Gemini 4 Carbon (High)"]]) {
    fixture();
    const moved = String(SHIPPED_CATALOG).replace('defaultModel: "gemini-4-neon-high"', 'defaultModel: "gemini-4-argon-high"');
    ok(moved !== String(SHIPPED_CATALOG), "the catalog's Google default line was found");
    fs.writeFileSync(A(CATALOG), moved);
    const r = run({ action: "retire", provider: "antigravity", id, apply: true });
    ok(r.ok, r.lines.join("|"));
    eq(rowsText(), once(SHIPPED_ROWS, block(id, display), ""), id);
    ok(!catalog().getModel("antigravity", id), "still served");
  }
  fixture();
  const last = run({ action: "retire", provider: "openai", id: "gpt-6.2-astra", apply: true });
  ok(last.ok, last.lines.join("|"));
  const tail = /,\n    \{\n      "provider": "openai",\n      "id": "gpt-6\.2-astra",[^}]*\}/;
  eq(rowsText(), SHIPPED_ROWS.replace(tail, ""), "last row");
  catalogUntouched();
});

test("retiring a built-in entry adds a mark, drops it at load and never edits catalog.js", () => {
  w(ROWS, BARE_ROWS);
  const r = run({ action: "retire", provider: "claude", id: "claude-sonnet-4-6", apply: true });
  ok(r.ok, r.lines.join("|"));
  const added = '  ],\n  "retired": [\n    {\n      "provider": "claude",\n      "id": "claude-sonnet-4-6"\n    }\n  ]\n}';
  eq(rowsText(), once(BARE_ROWS, "  ]\n}", added), "data file");
  ok(!catalog().getModel("claude", "claude-sonnet-4-6"), "still served");
  const second = run({ action: "retire", provider: "openai", id: "gpt-5.6-terra", apply: true });
  ok(second.ok, second.lines.join("|"));
  eq(JSON.parse(rowsText()).retired.length, 2, "second mark appended");
  catalogUntouched();
  const again = run({ action: "retire", provider: "claude", id: "claude-sonnet-4-6", apply: true });
  ok(!again.ok && /already retired/.test(again.lines[0]), again.lines[0]);
  const back = run({ action: "add", provider: "claude", id: "claude-sonnet-4-6", apply: true });
  ok(!back.ok && /undo that retire/.test(back.lines[0]), back.lines[0]);
});

test("after a retire the model check no longer reports the id as dead", () => {
  const id = "gemini-3.1-pro-high";
  w("research/gemini.json", JSON.stringify({ fetched_at: new Date().toISOString(), models: [], deprecations: [{ id: "gemini-3.1-pro-preview" }] }));
  const dead = () => {
    const r = spawnSync(process.execPath, [A("scripts/models/check.js"), "--json", "--no-tool-probe", "--provider", "antigravity", "--research-dir", A("research")], { cwd: ROOT, encoding: "utf8" });
    return JSON.parse(r.stdout).findings.filter((f) => f.level === "ERROR").map((f) => f.id);
  };
  ok(dead().includes(id), "fixture should report it dead before the retire");
  const r = run({ action: "retire", provider: "antigravity", id, apply: true });
  ok(r.ok, r.lines.join("|"));
  ok(!dead().includes(id), "still reported dead");
});

const PIN_CASES = [
  ["a preset chain", PINS[0], '{ "chains": { "beta": [ { "provider": "openai", "model": "gpt-6-luna" } ] } }'],
  ["a second pass in the role registry", PINS[1], '{ "roles": { "r": { "second_pass": { "provider": "openai", "model": "gpt-6-luna" } } } }'],
  ["a panel lane", PINS[2], '{ "lanes": { "l": { "provider": "openai", "model": "gpt-6-luna" } } }'],
  ["a project provider default", PINS[3], '{ "providers": { "openai": { "default_model": "gpt-6-luna" } } }'],
  ["a fallback policy", PINS[4], '{ "policies": { "r": { "fallback": "openai:gpt-6-luna" } } }'],
  ["a sprint routing list", PINS[5], '{ "tiers": { "cheap": [ "openai:gpt-6-luna" ] } }'],
  ["spec frontmatter", PINS[6], "---\r\nname: one\r\nprovider_model: gpt-6-luna   # note\r\n---\r\n"],
];
for (const [name, rel, text] of PIN_CASES) {
  test(`retire refuses while ${name} names the id, and says where`, () => {
    w(rel, text);
    const r = cli(["retire", "openai", "gpt-6-luna", "--apply"]);
    eq(r.code, 1, r.text);
    ok(r.text.includes(rel), r.text);
    ok(/models\.js swap gpt-6-luna <new>/.test(r.text), r.text);
    eq(rowsText(), SHIPPED_ROWS, "data file changed");
    ok(!fs.existsSync(BACKUPS), "a backup was taken");
  });
}

test("retire also refuses on an alias, on the provider default and on an unreadable pin file", () => {
  w(PINS[6], "---\nmodel: sonnet\n---\n");
  const alias = cli(["retire", "claude", "claude-sonnet-5-6", "--apply"]);
  ok(alias.code === 1 && alias.text.includes("frontmatter model"), alias.text);
  const dflt = cli(["retire", "openai", "gpt-6.2-sol", "--apply"]);
  ok(dflt.code === 1 && /provider default/.test(dflt.text) && /catalog default openai/.test(dflt.text), dflt.text);
  w(PINS[1], "{ not json");
  const broken = cli(["retire", "openai", "gpt-6-luna", "--apply"]);
  ok(broken.code === 1 && /cannot read/.test(broken.text), broken.text);
  eq(rowsText(), SHIPPED_ROWS, "data file changed");
});

test("a mention in prose, or another lab's use of the same text, does not block a retire", () => {
  w(PINS[0], '{ "reason": "we used gpt-6-luna once", "chains": { "b": [ { "provider": "claude", "model": "gpt-6-luna" } ] } }');
  w(PINS[6], "---\nname: one\n---\nprovider_model: gpt-6-luna\n");
  const r = run({ action: "retire", provider: "openai", id: "gpt-6-luna" });
  ok(r.ok, r.lines.join("|"));
});

test("default moves the lab's default and a later move rewrites only that value", () => {
  w(ROWS, BARE_ROWS);
  const a = run({ action: "default", provider: "openai", id: "gpt-6-luna", apply: true });
  ok(a.ok, a.lines.join("|"));
  const first = once(BARE_ROWS, "  ]\n}", '  ],\n  "defaults": {\n    "openai": "gpt-6-luna"\n  }\n}');
  eq(rowsText(), first, "data file");
  eq(catalog().PROVIDERS.openai.defaultModel, "gpt-6-luna");
  const b = run({ action: "default", provider: "openai", id: "gpt-6.2-sol", apply: true });
  ok(b.ok, b.lines.join("|"));
  eq(rowsText(), once(first, '"openai": "gpt-6-luna"', '"openai": "gpt-6.2-sol"'), "second move");
  const c = run({ action: "default", provider: "anthropic", id: "claude-opus-4-8", apply: true });
  ok(c.ok, c.lines.join("|"));
  eq(catalog().PROVIDERS.claude.defaultModel, "claude-opus-4-8");
  eq(catalog().PROVIDERS.openai.defaultModel, "gpt-6.2-sol");
  catalogUntouched();
});

test("a default move keeps the other labs' entries in a block the file already holds", () => {
  const start = once(BARE_ROWS, "  ]\n}", '  ],\n  "defaults": {\n    "claude": "claude-opus-5-6"\n  }\n}');
  w(ROWS, start);
  const r = run({ action: "default", provider: "openai", id: "gpt-6-luna", apply: true });
  ok(r.ok, r.lines.join("|"));
  eq(rowsText(), once(start, '"claude-opus-5-6"\n', '"claude-opus-5-6",\n    "openai": "gpt-6-luna"\n'), "data file");
  eq(catalog().PROVIDERS.claude.defaultModel, "claude-opus-5-6");
  eq(catalog().PROVIDERS.openai.defaultModel, "gpt-6-luna");
});

test("default refuses an unknown id, an alias and the current default", () => {
  for (const [provider, id] of [["openai", "gpt-9-none"], ["claude", "opus"], ["openai", "gpt-6.2-sol"], ["openai", "claude-opus-5-5"]]) {
    const r = cli(["default", provider, id, "--apply"]);
    eq(r.code, 1, `${id}: ${r.text}`);
  }
  eq(rowsText(), SHIPPED_ROWS, "data file changed");
});

test("bad input is refused and nothing is written", () => {
  const cases = [
    ["add", "nolab", "m-1"],
    ["add", "constructor", "m-1"],
    ["add", "openai", "Bad Id"],
    ["add", "openai", "../x"],
    ["add", "openai", "gpt-6.1-sol"],
    ["add", "claude", "gpt-6.1-sol"],
    ["add", "openai", "m-1", "--display", 'a "quote"'],
    ["add", "openai", "m_1"],
    ["add", "antigravity", "m-1"],
    ["add", "openai", "m-1", "--effort", "high,--evil"],
    ["add", "openai", "m-1", "--context", "-5"],
    ["add", "openai", "m-1", "--context", "1.5"],
    ["add", "openai", "m-1", "--input-price", "free"],
    ["add", "openai", "m-1", "--api-id", "Bad Id"],
    ["retire", "openai", "gpt-9-none"],
  ];
  for (const args of cases) {
    const r = cli([...args, "--apply"]);
    eq(r.code, 1, `${args.join(" ")}: ${r.text}`);
  }
  eq(rowsText(), SHIPPED_ROWS, "data file changed");
  ok(!fs.existsSync(BACKUPS), "a backup was taken");
});

test("wrong usage exits 2", () => {
  const cases = [[], ["add", "openai"], ["drop", "openai", "m-1"], ["add", "openai", "m-1", "--bogus"], ["add", "openai", "m-1", "--context"], ["retire", "openai", "m-1", "--display", "x"], ["add", "openai", "m-1", "--apply", "--dry-run"]];
  for (const args of cases) eq(cli(args).code, 2, args.join(" "));
  eq(rowsText(), SHIPPED_ROWS, "data file changed");
});

test("undo, bare or by id, restores the data file byte for byte", () => {
  for (const args of [ADD, ["retire", "claude", "claude-sonnet-4-6"], ["default", "openai", "gpt-6-luna"]]) {
    fixture();
    const r = cli([...args, "--apply"]);
    eq(r.code, 0, r.text);
    ok(rowsText() !== SHIPPED_ROWS, "apply should change the file");
    const u = undo();
    ok(u.ok, u.lines.join("|"));
    eq(rowsText(), SHIPPED_ROWS, args[0]);
  }
});

test("undo removes a data file the edit created", () => {
  fs.rmSync(A(ROWS));
  const r = run({ action: "add", provider: "openai", id: "gpt-9-test", apply: true });
  ok(r.ok && fs.existsSync(A(ROWS)), r.lines.join("|"));
  ok(undo(r.backup).ok, "undo");
  ok(!fs.existsSync(A(ROWS)), "file left behind");
});

test("an edit the reloaded catalog does not show is rolled back", () => {
  const deaf = SHIPPED_CATALOG.toString("utf8").replace("const rows = doc && Array.isArray(doc.models) ? doc.models : [];", "const rows = [];");
  fs.writeFileSync(A(CATALOG), deaf);
  const r = run({ action: "add", provider: "openai", id: "gpt-9-test", apply: true });
  ok(!r.ok && r.undone, r.lines.join("|"));
  eq(rowsText(), SHIPPED_ROWS, "not restored");
  ok(!undo().ok, "a rolled-back edit must not be undoable");
});

test("a data file that is not valid JSON is left alone", () => {
  w(ROWS, "{ broken");
  const r = run({ action: "add", provider: "openai", id: "gpt-9-test", apply: true });
  ok(!r.ok && /not valid JSON/.test(r.lines[0]), r.lines[0]);
  eq(rowsText(), "{ broken");
});

test("empty and one-line lists are patched correctly", () => {
  for (const start of ['{ "schema": "mc/catalog-models/v1", "models": [] }\n', "{}\n"]) {
    w(ROWS, start);
    const r = run({ action: "add", provider: "openai", id: "gpt-9-test", apply: true });
    ok(r.ok, r.lines.join("|"));
    eq(JSON.parse(rowsText()).models.length, 1);
    const gone = run({ action: "retire", provider: "openai", id: "gpt-9-test", apply: true });
    ok(gone.ok, gone.lines.join("|"));
    eq(JSON.parse(rowsText()).models.length, 0);
  }
});

test("catalog.js ignores a default or retirement it cannot honour", () => {
  const providers = { openai: { id: "openai", cli: "codex", defaultModel: "a", models: [{ id: "a" }, { id: "b" }] } };
  w("bad.json", JSON.stringify({
    models: [],
    defaults: { openai: "zzz", constructor: "a" },
    retired: [{ provider: "openai", id: "a" }, { provider: "toString", id: "b" }, null],
  }));
  const { mergeDataRows } = catalog();
  const real = process.stderr.write;
  let warned = 0;
  process.stderr.write = () => (warned++, true);
  try {
    mergeDataRows(providers, A("bad.json"));
  } finally {
    process.stderr.write = real;
  }
  eq(providers.openai.defaultModel, "a");
  eq(providers.openai.models.length, 2);
  eq(warned, 5, "warnings");
  w("good.json", JSON.stringify({ models: [], defaults: { openai: "b" }, retired: [{ provider: "openai", id: "a" }] }));
  mergeDataRows(providers, A("good.json"));
  eq(providers.openai.defaultModel, "b");
  eq(providers.openai.models.map((m) => m.id).join(), "b");
});

test("the input shapes match the ones catalog.js enforces on data rows", () => {
  const src = SHIPPED_CATALOG.toString("utf8");
  for (const name of ["DATA_ROW_ID", "DATA_ROW_DISPLAY", "DATA_ROW_EFFORT"]) {
    const m = src.match(new RegExp(`const ${name} = (.+);\\r?\\n`));
    ok(m, `${name} not found`);
    eq(String(lib[name]), m[1], name);
  }
});

test("the usage text lists the catalog command", () => {
  const lines = [];
  models.main(["help"], { out: (s) => lines.push(s) });
  for (const a of ["add", "retire", "default"]) ok(lines.some((l) => l.includes(`models catalog ${a} `)), a);
});

const untouched = () => {
  eq(rowsText(), SHIPPED_ROWS, "data file changed");
  ok(!fs.existsSync(BACKUPS), "a backup was taken");
  ok(!fs.existsSync(A(LOCK)), "a lock was left behind");
  catalogUntouched();
};

test("retire is refused while a preset names the model, also when the preset spells the lab another way (gpt for openai)", () => {
  w(PINS[0], presetText({ provider: "gpt", model: "gpt-6-luna", effort: "high" }));
  for (const args of [["retire", "openai", "gpt-6-luna"], ["retire", "openai", "gpt-6-luna", "--apply"]]) {
    const r = cli(args);
    eq(r.code, 1, r.text);
    ok(/preset default: beta\[0\] gpt\/gpt-6-luna/.test(r.text), r.text);
    ok(/models\.js swap gpt-6-luna <new>/.test(r.text), r.text);
  }
  untouched();
});

test("an add is refused when it would move a role to another lab (a project pin names a model the catalog does not list yet)", () => {
  w(PINS[3], JSON.stringify({ agentProviders: { beta: { provider: "antigravity", model: "gemini-9-test" } } }));
  for (const args of [["add", "antigravity", "gemini-9-test", "--display", "Gemini 9 Test"], ["add", "antigravity", "gemini-9-test", "--display", "Gemini 9 Test", "--apply"]]) {
    const r = cli(args);
    eq(r.code, 1, r.text);
    ok(/would change which lab 1 role\(s\) run on/.test(r.text), r.text);
    ok(/^ {2}beta: cli, all three signed in: openai -> antigravity/m.test(r.text), r.text);
  }
  untouched();
});

test("an add cannot move a role that runs only on Claude off Claude", () => {
  w(PINS[3], JSON.stringify({ agentProviders: { "design-quality": { provider: "openai", model: "gpt-9-test" } } }));
  const r = cli([...ADD, "--apply"]);
  eq(r.code, 1, r.text);
  ok(/design-quality runs only on Claude now and would leave it: cli, all three signed in: claude -> openai/.test(r.text), r.text);
  ok(!/^ {2}beta/m.test(r.text), r.text);
  untouched();
});

test("a change to the data file between plan and write is refused, and the other writer's change is kept", () => {
  const real = require(path.join(SRC, "scripts", "dispatch", "backup.js"));
  const other = once(SHIPPED_ROWS, '"id": "gpt-6.2-astra"', '"id": "gpt-6.2-astra-other"');
  let raced = false;
  const racing = Object.assign(Object.create(real), {
    createBackup(...a) {
      const entry = real.createBackup(...a);
      if (!raced) {
        raced = true;
        w(ROWS, other);
      }
      return entry;
    },
  });
  const r = run({ action: "add", provider: "openai", id: "gpt-9-test", apply: true, backup: racing });
  ok(!r.ok && /changed while this edit was being planned/.test(r.lines[0]), r.lines.join("|"));
  eq(rowsText(), other, "the other writer's change was lost");
  ok(!undo().ok, "the abandoned backup must not be undoable");
  eq(rowsText(), other, "undo put back the old file");
});

test("an apply writes a temporary file in the same folder and renames it over the data file", () => {
  const renames = [];
  const realRename = fs.renameSync;
  fs.renameSync = (from, to) => (renames.push([from, to]), realRename(from, to));
  let r;
  try {
    r = run({ action: "add", provider: "openai", id: "gpt-9-test", apply: true });
  } finally {
    fs.renameSync = realRename;
  }
  ok(r.ok, r.lines.join("|"));
  const into = renames.filter(([, to]) => path.resolve(to) === path.resolve(A(ROWS)));
  eq(into.length, 1, "renames onto the data file");
  eq(path.dirname(path.resolve(into[0][0])), path.dirname(path.resolve(A(ROWS))), "temporary file folder");
  eq(fs.readdirSync(path.dirname(A(ROWS))).filter((n) => n.endsWith(".tmp")).length, 0, "a temporary file was left behind");
  ok(JSON.parse(rowsText()).models.some((m) => m.id === "gpt-9-test"), "row not written");
});

const holdLock = (msAgo, text) => {
  const at = new Date(Date.now() - msAgo);
  const held = text === undefined ? `${JSON.stringify({ pid: 4242, at: at.toISOString() })}\n` : text;
  w(LOCK, held);
  fs.utimesSync(A(LOCK), at, at);
  return held;
};

test("a second apply while the lock is held is refused at once, and the file and the lock are left as they are", () => {
  const held = holdLock(5000);
  const r = cli([...ADD, "--apply"]);
  eq(r.code, 1, r.text);
  ok(r.text.includes(LOCK) && /pid 4242, \d+ s old/.test(r.text) && /nothing written/.test(r.text), r.text);
  eq(fs.readFileSync(A(LOCK), "utf8"), held, "the lock was changed or broken");
  eq(rowsText(), SHIPPED_ROWS, "data file changed");
  ok(!fs.existsSync(BACKUPS), "a backup was taken");
  catalogUntouched();
});

test("two applies racing on one snapshot cannot both succeed: one wins, the other refuses, and no edit is lost", () => {
  const realRename = fs.renameSync;
  let second = null;
  fs.renameSync = (from, to) => {
    if (second === null && path.resolve(to) === path.resolve(A(ROWS))) {
      second = "running";
      second = run({ action: "add", provider: "openai", id: "gpt-9-second", apply: true });
    }
    return realRename(from, to);
  };
  let first;
  try {
    first = run({ action: "add", provider: "openai", id: "gpt-9-first", apply: true });
  } finally {
    fs.renameSync = realRename;
  }
  ok(second && typeof second === "object", "the second apply did not run");
  const said = `first: ${first.lines.join("|")}; second: ${second.lines.join("|")}`;
  eq([first, second].filter((r) => r.ok).length, 1, `exactly one apply succeeds (${said})`);
  ok(first.ok && !second.ok && second.lines[0].includes(LOCK), said);
  const ids = JSON.parse(rowsText()).models.map((m) => m.id);
  eq(ids.includes("gpt-9-first"), true, "the edit reported done is in the file");
  eq(ids.includes("gpt-9-second"), false, "the refused edit is not in the file");
  ok(!fs.existsSync(A(LOCK)), "a lock was left behind");
});

test("a stale lock is reported with its age and is not broken", () => {
  for (const [msAgo, text, age] of [[3 * 3600 * 1000, undefined, /pid 4242, 3 h old/], [2 * 86400 * 1000, "not a lock I can read\n", /\(2 days old\)/]]) {
    const held = holdLock(msAgo, text);
    for (const args of [[...ADD, "--apply"], ["retire", "claude", "claude-sonnet-4-6", "--apply"]]) {
      const r = cli(args);
      eq(r.code, 1, r.text);
      ok(r.text.includes(LOCK) && age.test(r.text), r.text);
    }
    eq(fs.readFileSync(A(LOCK), "utf8"), held, "the lock was changed or broken");
  }
  eq(rowsText(), SHIPPED_ROWS, "data file changed");
  ok(!fs.existsSync(BACKUPS), "a backup was taken");
});

test("an add that would change where a role runs under a preset that is not selected is refused, naming the preset", () => {
  w(".claude/agents/_org/presets/fast.json", JSON.stringify({
    id: "fast",
    kind: "overlay",
    reason: "test setup",
    evidence: ["test setup"],
    chains: { beta: [{ provider: "antigravity", model: "gemini-9-test", effort: null }, { provider: "claude", model: "claude-opus-5-5", effort: "high" }] },
  }));
  for (const args of [["add", "antigravity", "gemini-9-test", "--display", "Gemini 9 Test"], ["add", "antigravity", "gemini-9-test", "--display", "Gemini 9 Test", "--apply"]]) {
    const r = cli(args);
    eq(r.code, 1, r.text);
    ok(/would change which lab \d+ role\(s\) run on/.test(r.text), r.text);
    ok(/^ {2}beta: preset fast, cli, all three signed in: openai -> antigravity/m.test(r.text), r.text);
    ok(/\(under preset fast\)$/m.test(r.text), r.text);
  }
  untouched();
});

try {
  process.chdir(SRC);
  fs.rmSync(ROOT, { recursive: true, force: true });
} catch (_) {
}
if (failures.length) {
  console.error(failures.map((f) => `FAIL ${f}`).join("\n"));
  console.error(`${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`${passed} passed, 0 failed`);
