#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const LINE_RES = {
  version: /^\*\*Version:\*\* (\S+)\s*$/m,
  skills: /^\*\*Skills:\*\* (\d+) slash commands\s*$/m,
  hooks: /^\*\*Hooks:\*\* (\d+) automated hooks\s*$/m,
};

function parseReadme(text) {
  const found = {};
  for (const [k, re] of Object.entries(LINE_RES)) {
    const m = String(text).match(re);
    found[k] = m ? (k === "version" ? m[1] : Number(m[1])) : null;
  }
  return found;
}

function countHooks(settings) {
  let n = 0;
  const hooks = (settings && settings.hooks) || {};
  for (const ev of Object.keys(hooks)) {
    for (const group of hooks[ev] || []) n += ((group && group.hooks) || []).length;
  }
  return n;
}

const NEWLINE = String.fromCharCode(10);
const SETTINGS_REL = ".claude/settings.json";
const isSkillPath = (f) => f.startsWith(".claude/commands/") && f.endsWith(".md");

function trackedSkills(root) {
  const out = execSync("git ls-files -- .claude/commands", {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return out
    .split("\n")
    .map((s) => s.trim())
    .filter(isSkillPath);
}

function countTrackedSkills(root) {
  return trackedSkills(root).length;
}

function publishSources(root) {
  const read = (name) => fs.readFileSync(path.join(root, "scripts", "public-repo", name), "utf8");
  const policy = JSON.parse(read("policy.json"));
  if (policy.schema !== "mc/public-repo-policy/v1" || !policy.seeds || typeof policy.seeds !== "object") {
    throw new Error("scripts/public-repo/policy.json: unknown schema or no seeds object");
  }
  const paths = read("allowlist.txt").split(NEWLINE).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (new Set(paths).size !== paths.length) throw new Error("scripts/public-repo/allowlist.txt: duplicate entries");
  const seeded = (p) => Object.prototype.hasOwnProperty.call(policy.seeds, p);
  return new Map(paths.map((p) => [p, seeded(p) ? `scripts/public-repo/seeds/${policy.seeds[p]}` : p]));
}

function publicCopy(root) {
  const publishDir = path.join(root, "scripts", "public-repo");
  if (!fs.existsSync(path.join(publishDir, "allowlist.txt"))) {
    const left = ["policy.json", "generate.js"].filter((f) => fs.existsSync(path.join(publishDir, f)));
    if (left.length) throw new Error(`scripts/public-repo has ${left.join(" and ")} but no allowlist.txt; the public copy cannot be counted`);
    return null;
  }
  const sources = publishSources(root);

  const tracked = new Set(trackedSkills(root));
  const skills = [...sources.keys()].filter(isSkillPath);
  const absent = skills.filter((p) => sources.get(p) === p && !tracked.has(p));
  if (absent.length) throw new Error(`the publish allowlist names skill file(s) that are not tracked: ${absent.slice(0, 5).join(", ")}`);
  if (!sources.has(SETTINGS_REL)) throw new Error(`the publish allowlist does not list ${SETTINGS_REL}; the public hook count cannot be derived`);
  return { skills: skills.length, settingsSource: sources.get(SETTINGS_REL) };
}

function expectedFromTree(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const pub = publicCopy(root);
  const settingsSource = pub ? pub.settingsSource : SETTINGS_REL;
  const settings = JSON.parse(fs.readFileSync(path.join(root, settingsSource), "utf8"));
  return {
    version: String(pkg.version),
    skills: pub ? pub.skills : countTrackedSkills(root),
    hooks: countHooks(settings),
    counted: `${pub ? "public copy per the publish allowlist" : "tracked tree"}, hooks from ${settingsSource}`,
  };
}

function evaluate(found, expected) {
  const problems = [];
  for (const k of ["version", "skills", "hooks"]) {
    if (found[k] === null || found[k] === undefined) {
      problems.push({ field: k, expected: expected[k], found: null, kind: "missing" });
    } else if (String(found[k]) !== String(expected[k])) {
      problems.push({ field: k, expected: expected[k], found: found[k], kind: "drift" });
    }
  }
  return { ok: problems.length === 0, problems };
}

function versionLineProblem(text, version) {
  const { problems } = evaluate(parseReadme(text), { version });
  return problems.find((p) => p.field === "version") || null;
}

function parseArgs(argv) {
  const o = { readme: null, root: null, json: false, expect: {}, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--readme") o.readme = argv[++i];
    else if (a === "--root") o.root = argv[++i];
    else if (a === "--json") o.json = true;
    else if (a === "--expect-version") o.expect.version = argv[++i];
    else if (a === "--expect-skills") o.expect.skills = Number(argv[++i]);
    else if (a === "--expect-hooks") o.expect.hooks = Number(argv[++i]);
    else if (a === "--help" || a === "-h") o.help = true;
    else {
      process.stderr.write(`unknown argument: ${a}\n`);
      process.exit(2);
    }
  }
  return o;
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    process.stdout.write("usage: readme-drift.js [--readme file] [--root dir] [--json] [--expect-version v] [--expect-skills n] [--expect-hooks n]\n");
    return 0;
  }
  const root = path.resolve(o.root || process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, "..", ".."));
  const readme = o.readme ? path.resolve(o.readme) : path.join(root, "README.md");

  let text;
  try {
    text = fs.readFileSync(readme, "utf8");
  } catch (e) {
    process.stderr.write(`FAIL [readme-drift] README unreadable: ${readme} (${e.message})\n`);
    return 2;
  }
  let expected;
  try {
    const fromTree = Object.keys(o.expect).length === 3 ? {} : expectedFromTree(root);
    expected = { ...fromTree, ...o.expect };
  } catch (e) {
    process.stderr.write(`FAIL [readme-drift] could not derive expected values from the tree: ${e.message}\n`);
    return 2;
  }
  const found = parseReadme(text);
  const r = evaluate(found, expected);
  if (o.json) {
    process.stdout.write(JSON.stringify({ ok: r.ok, readme, expected, found, problems: r.problems }, null, 2) + "\n");
  } else if (r.ok) {
    process.stdout.write(`OK   [readme-drift] ${path.basename(readme)}: version ${expected.version} · ${expected.skills} slash commands · ${expected.hooks} automated hooks${expected.counted ? ` (counted: ${expected.counted})` : ""}\n`);
  } else {
    process.stderr.write(`FAIL [readme-drift] ${readme} — ${r.problems.length} problem(s):\n`);
    for (const p of r.problems) {
      const label = p.field === "version" ? "**Version:**" : p.field === "skills" ? "**Skills:**" : "**Hooks:**";
      process.stderr.write(`  - ${p.field}: expected ${JSON.stringify(p.expected)}, found ${p.kind === "missing" ? "MISSING line" : JSON.stringify(p.found)}  (line form: ${label} …)\n`);
    }
    process.stderr.write(`\nFix: update the three fact lines in README.md to the values above (version from package.json; skills and hooks counted from: ${expected.counted || "the --expect-* values"}).\n`);
  }
  return r.ok ? 0 : 1;
}

if (require.main === module) process.exit(main());

module.exports = { LINE_RES, publishSources, parseReadme, countHooks, countTrackedSkills, expectedFromTree, evaluate, versionLineProblem };
