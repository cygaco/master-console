#!/usr/bin/env node
/* eslint-disable no-console */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = process.argv.includes("--root")
  ? path.resolve(process.argv[process.argv.indexOf("--root") + 1])
  : process.cwd();
const JSON_OUT = process.argv.includes("--json");

const KNOWN_DANGLING_SET = new Set([]);

const KNOWN_NOT_SHIPPED = [
  { prefix: "_mc/MANIFEST.json", reason: "build-output ownership manifest, not shipped from canonical" },
  { prefix: "LICENSE", reason: "the AGPL-3.0 text: no install step, hook, skill or non-test script reads it, and an install is a copy the user does not convey (section 2 of the license lets such copies be made and run without conditions); the framework repository and its public copy carry it, and a root LICENSE in a product would read as the product's own. The one shipped reader is checks/license-match.test.js, which checks the framework repository" },
  { prefix: "package.json", reason: "the framework's own package metadata; a product's root package.json is its own and an install must not write it" },
  { prefix: "package-lock.json", reason: "framework-dev metadata" },
  { prefix: "README.md", reason: "framework-repo readme; consumers get their own scaffolded PROJECT.md/README" },

  { prefix: ".gitattributes", reason: "framework-repo git config — dev-tooling, not shipped to consumers" },
  { prefix: "PROJECT.md", reason: "framework-repo project doc — dev-tooling; consumers get their own scaffolded PROJECT.md" },
  { prefix: "RELEASES.md", reason: "framework-repo release notes — dev-tooling, not shipped to consumers" },
  { prefix: "ROADMAP.md", reason: "framework-repo roadmap — dev-tooling, not shipped to consumers" },
  { prefix: "USER_GUIDE.md", reason: "framework-repo user guide — dev-tooling; consumers get per-product docs" },

  {
    match: (p) => /^scripts\/[^/]+\.js$/.test(p),
    reason: "top-level scripts not enumerated in TOP_LEVEL_SCRIPTS: the framework's own one-off, analysis, run-record and test scripts, which no install step or shipped script requires and no shipped skill tells the agent to run (scripts/points.js is named by the oneshot protocol, which says to skip that step)",
  },

  { prefix: "scripts/capture-gh-traffic.mjs", reason: "the repository maintainer's GitHub traffic archiver, run by hand from the framework checkout: no install step, hook, shipped skill or shipped script requires or names it" },

  { prefix: "scripts/testsuite/enforce.js", reason: "absent on purpose: scripts/sprint/release.js reads its absence as a product install and skips the framework's regression-seed gate (it checks the file before requiring it)" },
  { prefix: "scripts/testsuite/run", reason: "the regression-seed runner and its test: it reads the framework's own registry (_requirements/07-testing/recurring-bug-classes.json), which a product does not carry; only enforce.js runs it" },

  { prefix: "scripts/install-git-hooks.sh", reason: "dev git-hooks installer, not shipped" },
  { prefix: "scripts/path-lint.rules.generated.json", reason: "generated, not copied: the install's paths build step writes the product's own copy, and path-lint.js uses its embedded rules until it exists" },
  { prefix: "scripts/run-compliance.sh", reason: "a shell runner for one compliance review of one feature; no install step, hook or shipped script runs it (the oneshot protocol names it only as an optional alternative to the dispatch wrapper)" },
];
const LOCAL_RULES_FILE = path.join(ROOT, ".claude", "project", "memory", "mc-ship-coverage.local.json");
const PUBLISHER_RULES_FILE = path.join(ROOT, "scripts", "public-repo", "ship-coverage-not-shipped.json");
function readRules(file, label) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch (e) {
    if (e && e.code === "ENOENT") return null;
    console.error(`mc-ship-coverage: ${label} rules file unreadable`);
    process.exit(2);
  }
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch {
    cfg = null;
  }
  const okRule = (r) => r && typeof r.prefix === "string" && r.prefix && typeof r.reason === "string" && r.reason;
  if (!cfg || !Array.isArray(cfg.knownNotShipped) || !cfg.knownNotShipped.every(okRule)) {
    console.error(`mc-ship-coverage: ${label} rules file malformed (expected { "knownNotShipped": [{ "prefix", "reason" }] })`);
    process.exit(2);
  }
  return cfg.knownNotShipped.map((r) => ({ prefix: r.prefix, reason: `${label}: ${r.reason}` }));
}
const PUBLISHER_RULES = readRules(PUBLISHER_RULES_FILE, "publishing-repo");
const LOCAL_RULES = readRules(LOCAL_RULES_FILE, "instance-local");
KNOWN_NOT_SHIPPED.push(...(PUBLISHER_RULES || []), ...(LOCAL_RULES || []));

const MUST_SHIP_PREFIXES = [
  { prefix: "_guides/", reason: "product-facing launch guides must ship to consumer products" },
];
const MUST_NOT_SHIP_PREFIXES = [
  { prefix: "_planning/", reason: "operator planning scratch — must never ship to products" },
  { prefix: "_reports/", reason: "per-project report output — must never ship to products" },
];

function fail(msg) {
  console.error(`mc-ship-coverage: ${msg}`);
  process.exit(2);
}

function loadJson(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) fail(`missing ${rel} — run the manifest builders first`);
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    fail(`invalid JSON in ${rel}: ${e.message}`);
  }
}

function shippedPathSet(fm) {
  const set = new Set();
  const addEntry = (e) => {
    if (e && typeof e === "object") {
      if (e.src) set.add(e.src);
      if (e.dest) set.add(e.dest);
    }
  };
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      if (v.src || v.dest) addEntry(v);
      else for (const k of Object.keys(v)) walk(v[k]);
    }
  };
  walk(fm.assets);
  for (const key of ["generated_files", "version_file", "installer_script"]) {
    if (fm[key]) walk(fm[key]);
  }
  return set;
}

function isAllowlisted(p) {
  return KNOWN_NOT_SHIPPED.find((a) => {
    if (typeof a.match === "function") return a.match(p);
    return p === a.prefix || p.startsWith(a.prefix);
  });
}

function isKnownDangling(seededFrom) {
  return KNOWN_DANGLING_SET.has(seededFrom);
}

const HARD_SIGNAL_ROOTS = [
  "framework/",
  "schemas/",
  "patterns/",
  ".claude/commands/",
  ".claude/agents/",
];
function isHardSignal(p) {
  return HARD_SIGNAL_ROOTS.some((r) => p.startsWith(r));
}

function shippedClosure(shipped) {
  const { closureOf } = require("./config-path-resolves");
  const scripts = [...shipped].filter((p) => /\.(?:c?m?js)$/.test(p) && fs.existsSync(path.join(ROOT, p))).sort();
  const c = closureOf({ root: ROOT, scripts, has: (p) => shipped.has(p) });
  return { scripts: scripts.length, ...c };
}

function isPublicCopy() {
  if (fs.existsSync(path.join(ROOT, "scripts", "public-repo"))) return false;
  try {
    return fs.readFileSync(path.join(ROOT, "ci", "GENERATED"), "utf8").split(/\r?\n/)[0] === "mc/public-repo-generated/v1";
  } catch {
    return false;
  }
}

function main() {
  if (!fs.existsSync(path.join(ROOT, "_mc", "MANIFEST.json")) && isPublicCopy()) {
    const why = "this is the public copy, which carries no _mc/MANIFEST.json; ship coverage is checked in the publishing repository";
    console.log(JSON_OUT ? JSON.stringify({ ok: true, skipped: why }, null, 2) : `SKIP [mc-ship-coverage] ${why}`);
    process.exit(0);
  }
  const own = loadJson("_mc/MANIFEST.json");
  const fm = loadJson(".claude/framework-manifest.json");
  const shipped = shippedPathSet(fm);

  const ownPaths = own.paths || {};

  const danglingAllowlisted = [];
  const danglingUnallowlisted = [];
  let danglingTotal = 0;
  for (const [, entry] of Object.entries(ownPaths)) {
    if (!entry || !entry.seeded_from) continue;
    const sf = entry.seeded_from;
    const resolvedPath = path.join(ROOT, sf);
    if (fs.existsSync(resolvedPath)) continue;
    danglingTotal++;
    if (isKnownDangling(sf)) {
      danglingAllowlisted.push(sf);
    } else {
      danglingUnallowlisted.push(sf);
    }
  }

  const hardGaps = [];
  const infoGaps = [];
  let frameworkOwned = 0;
  for (const [p, entry] of Object.entries(ownPaths)) {
    if (!entry || entry.owner !== "framework") continue;
    if (entry.kind === "dir") continue;
    frameworkOwned++;
    if (shipped.has(p)) continue;
    if (isAllowlisted(p)) continue;
    if (isHardSignal(p)) hardGaps.push(p);
    else infoGaps.push(p);
  }

  const boundaryViolations = [];
  for (const d of MUST_NOT_SHIP_PREFIXES) {
    for (const p of shipped) {
      if (p === d.prefix || p.startsWith(d.prefix)) {
        boundaryViolations.push(`must-not-ship-present: ${p} — ${d.reason}`);
      }
    }
  }
  for (const m of MUST_SHIP_PREFIXES) {
    const present = [...shipped].some(
      (p) => p === m.prefix || p.startsWith(m.prefix),
    );
    if (!present) {
      boundaryViolations.push(`must-ship-missing: ${m.prefix} — ${m.reason}`);
    }
  }

  const falseRules = KNOWN_NOT_SHIPPED.filter((r) => typeof r.match !== "function").filter((r) => {
    const hits = Object.entries(ownPaths).filter(([p, e]) => e && e.owner === "framework" && e.kind !== "dir" && (p === r.prefix || p.startsWith(r.prefix)));
    return hits.length > 0 && hits.every(([p]) => shipped.has(p));
  }).map((r) => `${r.prefix} — every framework-owned path it matches is shipped`);

  const closure = shippedClosure(shipped);
  const closureGaps = closure.unresolved.map((u) => `${u.source}:${u.line} ${u.kind} ${u.entry}${u.target ? ` -> ${u.target}` : ""} (${u.why})`);

  const result = {
    ok:
      hardGaps.length === 0 &&
      boundaryViolations.length === 0 &&
      danglingUnallowlisted.length === 0 &&
      infoGaps.length === 0 &&
      falseRules.length === 0 &&
      closureGaps.length === 0 &&
      closure.staleOptional.length === 0,
    framework_owned_paths: frameworkOwned,
    shipped_paths: shipped.size,
    allowlisted_rules: KNOWN_NOT_SHIPPED.length,
    publisher_rules: PUBLISHER_RULES ? PUBLISHER_RULES.length : "none (no publishing-repo rules file in this tree)",
    instance_rules: LOCAL_RULES ? LOCAL_RULES.length : "none (no instance-local rules file)",
    hard_gaps: hardGaps,
    boundary_violations: boundaryViolations,
    info_gaps_count: infoGaps.length,
    info_gaps: infoGaps,
    rules_naming_only_shipped: falseRules,
    dangling_seeds_total: danglingTotal,
    dangling_allowlisted: danglingAllowlisted.length,
    dangling_unallowlisted: danglingUnallowlisted,
    closure_scripts_scanned: closure.scripts,
    closure_gaps: closureGaps,
    closure_stale_optional: closure.staleOptional.map((x) => `${x.module} <- ${x.from}`),
    closure_optional: closure.optional.map((o) => `${o.source}:${o.line} ${o.target} (${o.guard})`),
    closure_computed_count: closure.computed.length,
    closure_computed: closure.computed.map((c) => `${c.source}:${c.line}`),
  };

  if (JSON_OUT) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    if (result.ok) {
      console.log(
        `OK   [mc-ship-coverage] every framework-owned path ships or is allowlisted (${frameworkOwned} paths scanned, 0 hard_gaps, 0 info_gaps, 0 boundary_violations; publishing-repo rules: ${result.publisher_rules}); seeded_from: ${danglingTotal} dangling (KNOWN_DANGLING_SET empty; zero-tolerance).`,
      );
    } else {
      if (hardGaps.length) {
        console.error(
          `FAIL [mc-ship-coverage] ${hardGaps.length} essential-root path(s) ship to NOBODY (under framework/|schemas/|patterns/|commands|agents, not shipped, not allowlisted):`,
        );
        for (const g of hardGaps) console.error(`  - ${g}`);
        console.error(
          `Fix: add the covering dir to ASSET_DIRS in scripts/generate-framework-manifest.js, OR add a reviewed KNOWN_NOT_SHIPPED entry.`,
        );
      }
      if (infoGaps.length) {
        console.error(
          `FAIL [mc-ship-coverage] ${infoGaps.length} owner=framework path(s) are not shipped and not in KNOWN_NOT_SHIPPED (unallowlisted — every exclusion must be a conscious reviewed decision):`,
        );
        for (const g of infoGaps) console.error(`  - ${g}`);
        console.error(
          `Fix: add a reviewed KNOWN_NOT_SHIPPED entry with a reason, OR add the path to ASSET_DIRS in scripts/generate-framework-manifest.js to ship it.`,
        );
      }
      if (boundaryViolations.length) {
        console.error(
          `FAIL [mc-ship-coverage] ${boundaryViolations.length} ship-boundary violation(s):`,
        );
        for (const b of boundaryViolations) console.error(`  - ${b}`);
        console.error(
          `Fix: _guides/** must ship (ASSET_DIRS); _planning/** + _reports/** must never ship (walk-skip + absent from ASSET_DIRS).`,
        );
      }
      if (danglingUnallowlisted.length) {
        console.error(
          `FAIL [mc-ship-coverage] ${danglingUnallowlisted.length} seeded_from pointer(s) are dangling and NOT in KNOWN_DANGLING_SET (new regression — exact-match required):`,
        );
        for (const d of danglingUnallowlisted) console.error(`  - ${d}`);
        console.error(
          `Fix: either author the seed template at that path, OR add the exact seeded_from string to KNOWN_DANGLING_SET with a reason tying it to a tracked sprint.`,
        );
      }
      if (falseRules.length) {
        console.error(`FAIL [mc-ship-coverage] ${falseRules.length} not-shipped rule(s) name only files that ship (remove the rule, or stop shipping the files):`);
        for (const r of falseRules) console.error(`  - ${r}`);
      }
      if (closureGaps.length) {
        console.error(
          `FAIL [mc-ship-coverage] ${closureGaps.length} require/spawn target(s) in shipped scripts are not shipped (the script crashes in a product when it reaches them):`,
        );
        for (const g of closureGaps) console.error(`  - ${g}`);
        console.error(
          `Fix: ship the module (ASSET_DIRS / TOP_LEVEL_SCRIPTS in scripts/generate-framework-manifest.js), OR — only when the script works without it — guard the require (try, or an existsSync() check) and list the module in OPTIONAL_REQUIRES in scripts/checks/config-path-resolves.js with that script and the reason.`,
        );
      }
    }
    if (closure.staleOptional.length) {
      console.error(`FAIL [mc-ship-coverage] ${closure.staleOptional.length} OPTIONAL_REQUIRES entr(ies) in scripts/checks/config-path-resolves.js list a shipped script that no longer reaches the module (remove it from that entry):`);
      for (const x of closure.staleOptional) console.error(`  - ${x.module} <- ${x.from}`);
    }
    console.log(
      `INFO [mc-ship-coverage] require closure: ${closure.scripts} shipped script(s) scanned, ${closureGaps.length} unshipped target(s), ${closure.optional.length} guarded optional require(s) accepted.`,
    );
    console.log(
      `INFO [mc-ship-coverage] limit: ${closure.computed.length} require(<expression>) call(s) in shipped scripts (require(path.join(...)), require(variable)) are not resolved — their target is known only at run time:`,
    );
    if (closure.computed.length) {
      const byFile = new Map();
      for (const c of closure.computed) byFile.set(c.source, [...(byFile.get(c.source) || []), c.line]);
      console.log(`  ${[...byFile].map(([f, ls]) => `${f}:${ls.join(",")}`).join("; ")}`);
    }
    if (danglingTotal > 0 && danglingUnallowlisted.length === 0) {
      console.log(
        `INFO [mc-ship-coverage] seeded_from: ${danglingTotal} dangling pointer(s), all ${danglingAllowlisted.length} in KNOWN_DANGLING_SET (each an EXACT-string allowlist entry tied to a tracked sprint).`,
      );
    }
  }
  process.exit(result.ok ? 0 : 1);
}

main();
