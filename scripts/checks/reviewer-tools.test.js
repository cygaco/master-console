#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { harness } = require("./lib/fixture-harness");
const { readSpecTools, frontmatterOf } = require("./consult-roster-no-dispatch");
const { ROLE_ALIASES, normalizeRole } = require("../hooks/lib/role-aliases");

const h = harness("reviewer-tools");
const ROOT = path.resolve(__dirname, "..", "..");
const HUNTER_ROLE = "security_claude_hunter";
const FORBIDDEN = ["bash", "write", "edit", "notebookedit"];
const SECURITY_ROLES = ["security-reviewer", HUNTER_ROLE];
const BROWSER_ROLES = ["design-quality", "test-runner", "visual-review"];
const NEVER_A_VERDICT = /its result is never a security verdict/i;
const DUPLICATE_FIX = "move the old backups with `node scripts/dispatch.js backups`, or delete the extra file";

function checkSpec(absSpec) {
  const r = readSpecTools(absSpec);
  if (!r.determined) {
    return { ok: false, violations: [`no confirmable tools: line in ${absSpec} (a spec without one inherits every tool)`] };
  }
  const has = [...r.tools];
  const bad = has.includes("*") ? FORBIDDEN.slice() : FORBIDDEN.filter((t) => has.includes(t));
  return { ok: bad.length === 0, violations: bad.map((t) => `${absSpec} grants ${t}`) };
}

function readOrgJson(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, ".claude/agents/_org", name), "utf8"));
}

const registry = readOrgJson("role-registry.json");
const hookPoints = readOrgJson("sprint-hook-points.json");
const panelManifest = readOrgJson("panel-lane-manifest.json");

function specPath(reg, roleId) {
  const role = reg.roles && reg.roles[roleId];
  if (!role || !role.spec) throw new Error(`${roleId} has no spec in role-registry.json`);
  return path.join(ROOT, role.spec);
}

function hunterSpecPath() {
  return specPath(registry, HUNTER_ROLE);
}

function allStrings(node, out = []) {
  if (typeof node === "string") out.push(node);
  else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      out.push(k);
      allStrings(v, out);
    }
  }
  return out;
}

function reviewPathRoles(reg, hooks, panel, aliases = ROLE_ALIASES) {
  const roles = reg.roles || {};
  const isReviewer = (id) => !!roles[id] && roles[id].kind === "reviewer";
  const set = new Set([HUNTER_ROLE]);
  for (const id of Object.keys(roles)) {
    if (isReviewer(id) || roles[id].binding_verdict === true) set.add(id);
  }
  for (const row of hooks.rows || []) {
    if (row.step === "gauntlet" || row.step === "release") set.add(normalizeRole(row.role));
  }
  for (const s of allStrings(panel)) {
    const id = normalizeRole(s);
    if (Object.prototype.hasOwnProperty.call(roles, id)) set.add(id);
  }
  let size;
  do {
    size = set.size;
    for (const [name, target] of Object.entries(aliases)) {
      if (set.has(name) || set.has(target)) set.add(name).add(target);
    }
  } while (set.size > size);
  for (const name of Object.keys(aliases)) if (!roles[name]) set.delete(name);
  return set;
}

const keepsShell = (reg, id) =>
  !!(reg.roles && reg.roles[id] && Object.prototype.hasOwnProperty.call(reg.roles[id], "keeps_shell"));

function checkReviewSpecs(reg, roleIds, resolveSpec) {
  const violations = [];
  for (const id of roleIds) {
    if (keepsShell(reg, id)) continue;
    let abs;
    try {
      abs = resolveSpec(id);
    } catch (e) {
      violations.push(e.message);
      continue;
    }
    violations.push(...checkSpec(abs).violations);
  }
  return { ok: violations.length === 0, violations };
}

function checkKeepsShellSet(reg) {
  const marked = Object.keys(reg.roles || {}).filter((id) => keepsShell(reg, id));
  const violations = [
    ...marked.filter((id) => !BROWSER_ROLES.includes(id)).map((id) => `${id} must not carry keeps_shell`),
    ...BROWSER_ROLES.filter((id) => !marked.includes(id)).map((id) => `${id} is missing keeps_shell`),
  ];
  return { ok: violations.length === 0, violations };
}

function specName(abs) {
  const front = frontmatterOf(fs.readFileSync(abs, "utf8").replace(/^\uFEFF/, ""));
  const m = front.match(/^name:[ \t]*(.+?)[ \t]*$/m);
  return m ? m[1].replace(/[ \t]+#.*$/, "").replace(/^["']|["']$/g, "") : null;
}

function mdFiles(dir, seen = new Set(), out = []) {
  const real = fs.realpathSync(dir);
  if (seen.has(real)) return out;
  seen.add(real);
  for (const entry of fs.readdirSync(dir)) {
    const abs = path.join(dir, entry);
    const stat = fs.statSync(abs, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isDirectory()) mdFiles(abs, seen, out);
    else if (/\.md$/i.test(entry)) out.push(abs);
  }
  return out;
}

function checkUniqueNames(agentsDir, names) {
  const byName = new Map();
  for (const abs of mdFiles(agentsDir)) {
    const name = specName(abs);
    if (!names.has(name)) continue;
    const rel = path.relative(agentsDir, abs).split(path.sep).join("/");
    byName.set(name, [...(byName.get(name) || []), rel]);
  }
  const violations = [...byName]
    .filter(([, files]) => files.length > 1)
    .map(([name, files]) =>
      `${name} is named by ${files.length} files under ${agentsDir}: ${files.sort().join(", ")} — ${DUPLICATE_FIX}`,
    );
  return { ok: violations.length === 0, violations };
}

function report(label, res) {
  if (!res.ok) process.stderr.write(`  ${label}:\n    ${res.violations.join("\n    ")}\n`);
  return res;
}

h.pass("the live Claude security hunter spec grants no Bash, Write, Edit or NotebookEdit", () =>
  report("live hunter", checkSpec(hunterSpecPath())),
);

h.test("the live hunter spec still grants its read tools", () => {
  const r = readSpecTools(hunterSpecPath());
  for (const t of ["read", "grep", "glob"]) {
    if (!r.tools.has(t)) throw new Error(`hunter spec lost ${t}`);
  }
});

const reviewRoles = reviewPathRoles(registry, hookPoints, panelManifest);

h.test("the review-path set derived from data holds the security roles and more", () => {
  for (const id of SECURITY_ROLES) {
    if (!reviewRoles.has(id)) throw new Error(`derived set lost ${id}`);
  }
  if (![...reviewRoles].some((id) => !SECURITY_ROLES.includes(id) && !keepsShell(registry, id))) {
    throw new Error("derived set holds no code or quality reviewer");
  }
});

h.pass("no review-path spec without keeps_shell grants Bash, Write, Edit or NotebookEdit", () =>
  report("review path", checkReviewSpecs(registry, reviewRoles, (id) => specPath(registry, id))),
);

h.pass("exactly the three browser roles carry keeps_shell", () =>
  report("keeps_shell", checkKeepsShellSet(registry)),
);

h.test("each browser role's spec says its result is never a security verdict", () => {
  const missing = BROWSER_ROLES.filter(
    (id) => !NEVER_A_VERDICT.test(fs.readFileSync(specPath(registry, id), "utf8")),
  );
  if (missing.length) throw new Error(`sentence missing from: ${missing.join(", ")}`);
});

h.test("no role name the security path counts resolves to a keeps_shell role", () => {
  const names = [
    ...SECURITY_ROLES,
    ...Object.keys(ROLE_ALIASES).filter((a) => SECURITY_ROLES.includes(normalizeRole(a))),
  ];
  for (const name of names) {
    const id = normalizeRole(name);
    if (keepsShell(registry, id)) throw new Error(`${name} resolves to ${id}, which keeps a shell`);
  }
});

const reviewNames = new Set(reviewRoles);
for (const id of reviewRoles) {
  const role = registry.roles[id];
  const name = role && role.spec && fs.existsSync(specPath(registry, id)) && specName(specPath(registry, id));
  if (name) reviewNames.add(name);
}

h.pass("each review-path role is named by one file under .claude/agents", () =>
  report("duplicate names", checkUniqueNames(path.join(ROOT, ".claude/agents"), reviewNames)),
);

h.violation("a reviewer given keeps_shell is caught", () => {
  const roles = { "backend-reviewer": { kind: "reviewer", keeps_shell: "planted" } };
  for (const id of BROWSER_ROLES) roles[id] = { keeps_shell: "fixture" };
  return checkKeepsShellSet({ roles });
});

const fx = h.sealedDir({
  "inline-bash.md": "---\nname: x\ntools: Read, Grep, Glob, Bash\n---\nbody\n",
  "bracket-write.md": "---\nname: x\ntools: [Read, Write]\n---\nbody\n",
  "block-edit.md": "---\nname: x\ntools:\n  - Read\n  - Edit\n---\nbody\n",
  "notebook.md": "---\nname: x\ntools: Read, NotebookEdit\n---\nbody\n",
  "star.md": "---\nname: x\ntools: *\n---\nbody\n",
  "no-tools.md": "---\nname: x\nmodel: y\n---\ntools: Read\n",
  "clean.md": "---\nname: x\ntools: Read, Grep, Glob\n---\nYou may use Bash in prose; that is not a grant.\n",
}, "reviewer-tools");

function checkPlantedRole(id, kind, rows) {
  const reg = { roles: { [id]: { kind } } };
  const set = reviewPathRoles(reg, { rows }, {});
  return checkReviewSpecs(reg, [...set].filter((r) => r === id), () => fx.file("inline-bash.md"));
}

function checkPlantedTarget(roles, aliases, target) {
  const set = reviewPathRoles({ roles }, { rows: [] }, {}, aliases);
  return checkReviewSpecs({ roles }, [...set].filter((r) => r === target), () => fx.file("inline-bash.md"));
}

try {
  h.violation("a verdict role of another kind with Bash is caught", () =>
    checkPlantedTarget({ "side-judge": { kind: "check", binding_verdict: true } }, {}, "side-judge"),
  );
  h.violation("an alias from a reviewer to an unselected role with Bash is caught", () =>
    checkPlantedTarget(
      { "old-reviewer": { kind: "reviewer" }, "side-role": { kind: "tool" } },
      { "old-reviewer": "side-role" },
      "side-role",
    ),
  );
  h.violation("an unselected role aliased onto a reviewer, with Bash, is caught", () =>
    checkPlantedTarget(
      { "new-reviewer": { kind: "reviewer" }, "side-role": { kind: "tool" } },
      { "side-role": "new-reviewer" },
      "side-role",
    ),
  );
  h.violation("a role two aliases away from a reviewer, with Bash, is caught", () =>
    checkPlantedTarget(
      { "new-reviewer": { kind: "reviewer" }, "far-role": { kind: "tool" } },
      { "far-role": "old-name", "old-name": "new-reviewer" },
      "far-role",
    ),
  );
  h.violation("inline Bash is caught", () => checkSpec(fx.file("inline-bash.md")));
  h.violation("a reviewer of any name with Bash is caught through the derived set", () =>
    checkPlantedRole("new-reviewer", "reviewer", []),
  );
  h.violation("a non-reviewer on a gauntlet row with Bash is caught", () =>
    checkPlantedRole("side-role", "tool", [{ role: "side-role", step: "gauntlet" }]),
  );
  h.violation("bracketed Write is caught", () => checkSpec(fx.file("bracket-write.md")));
  h.violation("block-list Edit is caught", () => checkSpec(fx.file("block-edit.md")));
  h.violation("NotebookEdit is caught", () => checkSpec(fx.file("notebook.md")));
  h.violation("a catch-all * grant is caught", () => checkSpec(fx.file("star.md")));
  h.failClosed("a spec with no frontmatter tools: line fails closed", () => checkSpec(fx.file("no-tools.md")));
  h.failClosed("a missing spec fails closed", () => checkSpec(fx.file("absent.md")));
  h.pass("Read, Grep, Glob passes (prose mentioning Bash is not a grant)", () => checkSpec(fx.file("clean.md")));
} finally {
  fx.cleanup();
}

const named = (name) => `---\nname: ${name}\ntools: Read\n---\nbody\n`;
const dupRoles = new Set(["backend-reviewer", HUNTER_ROLE]);
const trees = h.sealedDir({
  "dot/engineering/reviewer.md": named("backend-reviewer"),
  "dot/.old/copies/reviewer.md": named("backend-reviewer"),
  "plain/engineering/reviewer.md": named("backend-reviewer"),
  "plain/zz/other-file.md": `\uFEFF---\r\nname: "backend-reviewer"\r\n---\r\nbody\r\n`,
  "single/engineering/reviewer.md": named("backend-reviewer"),
  "single/security/hunter.md": named(HUNTER_ROLE),
  "single/notes.md": "no frontmatter\nname: backend-reviewer\n",
  "other/a.md": named("some-builder"),
  "other/b/a.md": named("some-builder"),
  "other/engineering/reviewer.md": named("backend-reviewer"),
}, "reviewer-names");

try {
  for (const [tree, second] of [["dot", ".old/copies/reviewer.md"], ["plain", "zz/other-file.md"]]) {
    h.violation(`a second file with a reviewer's name is caught (${tree} folder)`, () =>
      checkUniqueNames(trees.file(tree), dupRoles),
    );
    h.test(`the failure names both files and the fix (${tree} folder)`, () => {
      const text = checkUniqueNames(trees.file(tree), dupRoles).violations.join("\n");
      for (const part of ["backend-reviewer", "engineering/reviewer.md", second, DUPLICATE_FIX]) {
        if (!text.includes(part)) throw new Error(`missing ${part} in: ${text}`);
      }
    });
  }
  h.pass("one file per name passes", () => checkUniqueNames(trees.file("single"), dupRoles));
  h.pass("a repeated name that is not a review-path role is not flagged", () =>
    checkUniqueNames(trees.file("other"), dupRoles),
  );
  h.failClosed("a missing agents folder fails closed", () => checkUniqueNames(trees.file("absent"), dupRoles));
} finally {
  trees.cleanup();
}

h.done();
