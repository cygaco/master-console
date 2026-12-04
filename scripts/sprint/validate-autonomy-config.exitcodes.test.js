#!/usr/bin/env node
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const SCRIPT = path.join(__dirname, "validate-autonomy-config.js");
const REAL_DEFAULT_CONFIG = path.join(
  REPO_ROOT,
  ".claude",
  "agents",
  "president",
  "_system",
  "policy",
  "sprint-full-autonomy.json",
);

const NEEDED = [
  "scripts/sprint/validate-autonomy-config.js",
  "scripts/lib/schema-check.js",
  "schemas/sprint/sprint-full-autonomy.schema.json",
  ".claude/paths.json",
  "scripts/hooks/lib/project-path.js",
  "scripts/hooks/lib/network-path.js",
];

function copyTree(prefix) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  for (const rel of NEEDED) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, rel), path.join(tmp, rel));
  }
  return tmp;
}

function run(args, root = REPO_ROOT) {
  const script = root === REPO_ROOT ? SCRIPT : path.join(root, NEEDED[0]);
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 30000,
  });
  return { code: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

test("valid config: exits 0 and says the schema and contract checks both ran", () => {
  const res = run(["--file", REAL_DEFAULT_CONFIG]);
  assert.equal(res.code, 0, `stdout=${res.stdout} stderr=${res.stderr}`);
  assert.ok(res.stdout.includes("schema + contract checks both ran"), res.stdout);
});

test("a copy with no node_modules anywhere near it still exits 0", () => {
  const tmp = copyTree("autonomy-fresh-");
  try {
    fs.copyFileSync(REAL_DEFAULT_CONFIG, path.join(tmp, "autonomy.json"));
    const r = spawnSync(process.execPath, [path.join(tmp, "scripts/sprint/validate-autonomy-config.js"), "--file", "autonomy.json"], { cwd: tmp, encoding: "utf8", timeout: 30000 });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /both ran/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function withConfig(mutate, fn) {
  const tmp = copyTree("autonomy-broken-");
  try {
    const cfg = JSON.parse(fs.readFileSync(REAL_DEFAULT_CONFIG, "utf8"));
    mutate(cfg);
    const p = path.join(tmp, "autonomy.json");
    fs.writeFileSync(p, JSON.stringify(cfg, null, 2));
    return fn(p, tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test("a config the schema refuses exits 1, with or without --allow-schema-skip", () => {
  withConfig(
    (cfg) => {
      cfg.surprise = true;
    },
    (p, root) => {
      const plain = run(["--file", p], root);
      assert.equal(plain.code, 1, `stdout=${plain.stdout} stderr=${plain.stderr}`);
      assert.match(plain.stderr, /schema validation FAILED/);
      const flagged = run(["--file", p, "--allow-schema-skip"], root);
      assert.equal(flagged.code, 1, "--allow-schema-skip must never mask a schema failure");
    },
  );
});

test("a preset level outside the enum exits 1 (the nested preset schema is applied)", () => {
  withConfig(
    (cfg) => {
      cfg.presets[Object.keys(cfg.presets)[0]].pre_authorized_approval_levels = ["not_a_level"];
    },
    (p, root) => assert.equal(run(["--file", p], root).code, 1),
  );
});

test("--allow-schema-skip is accepted and changes nothing for a valid config", () => {
  const res = run(["--file", REAL_DEFAULT_CONFIG, "--allow-schema-skip"]);
  assert.equal(res.code, 0, `stdout=${res.stdout} stderr=${res.stderr}`);
  assert.match(res.stdout, /both ran/);
});

test("no-op guard: --allow-schema-skip does NOT mask a genuine contract failure", () => {
  withConfig(
    (cfg) => {
      cfg.hard_ceilings = cfg.hard_ceilings.slice(0, -1);
    },
    (p, root) => {
      assert.equal(run(["--file", p], root).code, 1, "broken config must fail without the flag");
      assert.equal(run(["--file", p, "--allow-schema-skip"], root).code, 1, "the flag must never mask a real failure");
    },
  );
});

test("a contract breach the schema cannot express (a preset_name that does not match its key) exits 1", () => {
  withConfig(
    (cfg) => {
      cfg.presets[Object.keys(cfg.presets)[0]].preset_name = "someone_else";
    },
    (p, root) => {
      const r = run(["--file", p], root);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /preset_name mismatch/);
    },
  );
});
