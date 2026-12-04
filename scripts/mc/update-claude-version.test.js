"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { run } = require("./update.js");

const reply = (stdout, status = 0) => () => ({ status, stdout, stderr: "" });
const tree = (root) => {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(root, p) + ":" + fs.statSync(p).size);
    }
  };
  walk(root);
  return out.sort();
};

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-claude-version-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const target = path.join(base, "t");
  const source = path.join(base, "s");
  fs.mkdirSync(path.join(target, ".claude"), { recursive: true });
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(target, ".claude/settings.json"), "{}\n");
  return { target, source };
}

const opts = (fx, extra) => ({ to: "9.9.9", source: fx.source, target: fx.target, apply: true, noDiscover: true, ...extra });

test("an apply with a Claude Code older than the minimum stops before any write and says how to update it", async (t) => {
  const fx = fixture(t);
  const before = tree(fx.target);
  const r = await run(opts(fx, { claudeVersionRun: reply("2.1.100 (Claude Code)\n") }));
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /Claude Code 2\.1\.100 is installed\. Hooks need 2\.1\.139 or later\. Update it with: claude update/);
  assert.deepStrictEqual(tree(fx.target), before);
});

test("a Claude Code version that cannot be read prints one line naming the minimum and goes on", async (t) => {
  const fx = fixture(t);
  const lines = [];
  const orig = process.stderr.write;
  process.stderr.write = (s, ...rest) => {
    lines.push(String(s));
    return true;
  };
  let r;
  try {
    r = await run(opts(fx, { claudeVersionRun: reply("", 1) })).catch((e) => ({ thrown: e.message }));
  } finally {
    process.stderr.write = orig;
  }
  const named = lines.filter((l) => /Claude Code older than 2\.1\.139/.test(l));
  assert.strictEqual(named.length, 1, lines.join(""));
  assert.ok(!r.error || !/Hooks need 2\.1\.139 or later\. Update it/.test(r.error), "not stopped by the version");
});

test("a new enough Claude Code is not mentioned", async (t) => {
  const fx = fixture(t);
  const lines = [];
  const orig = process.stderr.write;
  process.stderr.write = (s) => {
    lines.push(String(s));
    return true;
  };
  let r;
  try {
    r = await run(opts(fx, { claudeVersionRun: reply("2.1.139 (Claude Code)\n") })).catch((e) => ({ thrown: e.message }));
  } finally {
    process.stderr.write = orig;
  }
  assert.ok(!lines.some((l) => /Claude Code older than 2\.1\.139/.test(l)), lines.join(""));
  assert.ok(!r.error || !/Hooks need/.test(r.error));
});

test("a dry run is not stopped by an old Claude Code", async (t) => {
  const fx = fixture(t);
  const r = await run(opts(fx, { apply: false, dryRun: true, claudeVersionRun: reply("2.1.100 (Claude Code)\n") })).catch((e) => ({ thrown: e.message }));
  assert.ok(!r.error || !/Hooks need/.test(r.error), JSON.stringify(r).slice(0, 300));
});
