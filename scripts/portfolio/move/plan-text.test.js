"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const tp = require("./test-places");
const { inspect } = require("./inspect");
const { planText } = require("./plan-text");
const { resolvePlaces } = require("./places");

const guard = tp.leakGuard();
const iso = tp.isolate();
test.after(() => { iso.restore(); guard.check(); });

const WIN = { skip: process.platform !== "win32" && "the move is proven on Windows only" };

function scenario() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(iso.root, "pt-")));
  const parent = path.join(root, "work");
  fs.mkdirSync(path.join(parent, "SIBLING-PRIVATE-NAME"), { recursive: true });
  const from = tp.makeRepo(path.join(parent, "proj"));
  const bare = tp.makeBare(path.join(root, "host", "github.com", "o", "r.git"));
  tp.g(from, "remote", "add", "origin", bare);
  tp.g(from, "push", "-q", "-u", "origin", "main");
  for (let i = 0; i < 3; i++) {
    fs.writeFileSync(path.join(from, "a.txt"), `v${i}\n`);
    tp.g(from, "commit", "-q", "-am", `local ${i}`);
  }
  for (const b of ["x1", "x2", "x3", "x4"]) tp.g(from, "branch", b);
  for (let i = 0; i < 2; i++) {
    fs.writeFileSync(path.join(from, "a.txt"), `s${i}\n`);
    tp.g(from, "stash", "push", "-q", "-m", `s${i}`);
  }
  fs.writeFileSync(path.join(from, "a.txt"), "dirty\n");
  fs.writeFileSync(path.join(iso.dirs.claude, ".claude.json"), JSON.stringify({ projects: { [from.replace(/\//g, "\\")]: { apiKeyHint: "SECRET-VALUE-123" } } }));
  const places = resolvePlaces({ flags: { records: path.join(root, "records") }, env: iso.env, homedir: iso.dirs.home });
  const plan = inspect({
    from, to: path.join(parent, "moved"), places, registry: { load: () => ({ products: {} }) }, journal: { unfinished: () => [] }, processes: () => ({ names: [] }),
    host: { visibility: () => "private", triggers: () => ({ deployments: 0, pushWorkflows: [] }) },
  });
  return { plan, from, parent };
}

test("the plan text is short, plain, and says each git fact in words", WIN, () => {
  const { plan } = scenario();
  plan.git.lastFetchAt = new Date(Date.now() - 125 * 86400000).toISOString();
  const lines = planText(plan);
  const text = lines.join("\n");
  assert.ok(lines.length >= 6 && lines.length <= 18, `got ${lines.length} lines:\n${text}`);
  assert.match(text, /3 commits on main exist only on this computer/);
  assert.match(text, /4 branches have no copy on GitHub/);
  assert.match(text, /2 stashes stay with the project/);
  assert.match(text, /GitHub was last checked 4 months ago/);
  assert.match(text, /private/);
  assert.match(text, /1 tracked file has unsaved changes/);
  assert.match(text, /will ask again at the new place/);
  assert.match(text, /reported, never edited/);
});

test("the plan text never names a sibling folder, a settings value or an id", WIN, () => {
  const { plan, parent } = scenario();
  const text = planText(plan).join("\n");
  assert.ok(!/SIBLING-PRIVATE-NAME/.test(text));
  assert.ok(!/SECRET-VALUE-123/.test(text));
  assert.ok(!/apiKeyHint/.test(text), "field names are not in the plan text either");
  assert.ok(!/\b[0-9a-f]{12,}\b/i.test(text), "no hashes or ids");
  assert.ok(!text.includes(parent.replace(/\\/g, "/") + "/SIBLING"), "no sibling path");
});

test("what could not be checked gets one line each: no remote, not GitHub, remote silent", WIN, () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(iso.root, "pn-")));
  const from = tp.makeRepo(path.join(root, "proj"));
  const places = resolvePlaces({ flags: { records: path.join(root, "records") }, env: iso.env, homedir: iso.dirs.home });
  const mk = () => inspect({ from, to: path.join(root, "moved"), places, registry: { load: () => ({ products: {} }) }, journal: { unfinished: () => [] }, processes: () => ({ names: [] }) });
  assert.match(planText(mk()).join("\n"), /could not check against a remote: this project has none/);
  const bare = tp.makeBare(path.join(root, "plain-host.git"));
  tp.g(from, "remote", "add", "origin", bare);
  assert.match(planText(mk()).join("\n"), /could not check GitHub: the remote is not GitHub/);
  tp.g(from, "remote", "set-url", "origin", path.join(root, "missing-host.git"));
  assert.match(planText(mk()).join("\n"), /did not answer/);
});

test("a remote head that is not here gives 'could not count', never a number", () => {
  const plan = {
    from: "C:/a/p", to: "C:/a/q", blockers: [], offers: [], notes: [], worktrees: { inside: [], outside: [], missing: [] }, foreign: [], configHits: [],
    claude: { exists: false }, installRecord: null, manifestSource: null, registry: null, products: [], processes: [],
    git: { dirty: [], untrackedCount: 0, stashes: 0, submodules: [], lfs: false, hooksPath: null, lastFetchAt: null,
      remotes: [{ name: "origin", url: "u", kind: "github", answered: true, heads: {}, visibility: "unknown" }],
      branches: [{ name: "main", upstream: "origin/main", aheadOfRemote: null, onlyHere: false }] },
  };
  const text = planText(plan).join("\n");
  assert.match(text, /could not count/);
  assert.ok(!/\d+ commits? on main/.test(text));
});

test("blockers are shown first as plain stop lines", () => {
  const plan = { from: "C:/a/p", to: "C:/a/q", blockers: [{ code: "NOT_WINDOWS", text: "Moving a project is proven on Windows only, so it is not available on this computer." }], offers: [], notes: [], git: null };
  const lines = planText(plan);
  assert.match(lines[1], /^Stop: Moving a project is proven on Windows only/);
});

test("workflows that run on a push: unknown is said as could not tell, never as none", () => {
  const base = (trig) => ({
    from: "C:/a", to: "C:/b", blockers: [], notes: [], offers: [], foreign: [], configHits: [], products: [], registry: null, installRecord: null, manifestSource: null,
    worktrees: { inside: [], outside: [], missing: [] }, claude: { exists: false },
    git: { dirty: [], untrackedCount: 0, branches: [], stashes: 0, submodules: [], lfs: false, hooksPath: null, lastFetchAt: null, remotes: [{ name: "origin", kind: "github", answered: true, visibility: "private", triggers: trig }] },
  });
  const line = (trig) => require("./plan-text").planText(base(trig)).find((l) => /could set off deployments/.test(l));
  assert.match(line({ deployments: 2, pushWorkflows: null }), /workflows that run on a push \(could not tell\)/);
  assert.doesNotMatch(line({ deployments: 2, pushWorkflows: null }), /none/);
  assert.match(line({ deployments: 2, pushWorkflows: [] }), /workflows that run on a push \(none\)/);
  assert.match(line({ deployments: null, pushWorkflows: ["ci"] }), /\(ci\)/);
});

test("a branch that cannot be counted is said so, and a refusal by git is a Stop line", () => {
  const { planText } = require("./plan-text");
  const plan = {
    from: "C:/a", to: "C:/b", notes: [], offers: [], foreign: [], configHits: [], products: [], registry: null, installRecord: null, manifestSource: null,
    blockers: [{ code: "GIT_UNREADABLE", text: "Git could not read the list of stashes (boom). Nothing can be listed truthfully until it can be read; fix that first." }],
    worktrees: { inside: [], outside: [], missing: [] }, claude: { exists: false },
    git: { dirty: [], untrackedCount: 0, stashes: 0, submodules: [], lfs: false, hooksPath: null, lastFetchAt: null,
      branches: [{ name: "odd", upstream: "origin/main", aheadOfRemote: null, onlyHere: false }, { name: "gone", upstream: "origin/gone", aheadOfRemote: null, onlyHere: true }],
      remotes: [{ name: "origin", kind: "github", answered: true, visibility: "private", triggers: { deployments: null, pushWorkflows: null } }] },
  };
  const out = planText(plan);
  assert.ok(out.some((l) => /^Stop: Git could not read the list of stashes/.test(l)));
  assert.ok(out.some((l) => /could not count what exists only here/.test(l)));
  assert.ok(out.some((l) => /1 branch has no copy on GitHub/.test(l)));
});
