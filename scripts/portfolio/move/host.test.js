"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const tp = require("./test-places");
const H = require("./host");

const guard = tp.leakGuard();
const iso = tp.isolate();
test.after(() => { iso.restore(); guard.check(); });

const ok = (stdout) => () => ({ status: 0, stdout, stderr: "", error: null });
const view = (visibility, nameWithOwner = "o/r", hostName = "github.com") => ok(JSON.stringify({ nameWithOwner, url: `https://${hostName}/${nameWithOwner}`, visibility }));
const fail = (stderr, error = null) => () => ({ status: 1, stdout: "", stderr, error });

test("parseGithub reads the usual spellings and refuses other hosts", () => {
  for (const u of ["https://github.com/o/r.git", "https://github.com/o/r", "git@github.com:o/r.git", "ssh://git@github.com/o/r.git"]) {
    assert.deepStrictEqual(H.parseGithub(u), { owner: "o", repo: "r" }, u);
  }
  for (const u of ["https://gitlab.com/o/r.git", "C:/some/folder", "", null, "https://github.com.evil.example/o/r"]) assert.strictEqual(H.parseGithub(u), null, String(u));
});

test("visibility asks gh with an argument array and maps its answer", () => {
  const calls = [];
  const run = (cmd, args) => { calls.push([cmd, args]); return view("PRIVATE")(); };
  assert.strictEqual(H.visibility("https://github.com/o/r.git", { run }), "private");
  assert.strictEqual(calls[0][0], "gh");
  assert.ok(Array.isArray(calls[0][1]) && calls[0][1].includes("github.com/o/r"));
  assert.strictEqual(H.visibility("git@github.com:o/r.git", { run: view("PUBLIC") }), "public");
});

test("anything unclear is unknown with a reason, never a guess", () => {
  const url = "https://github.com/o/r.git";
  assert.strictEqual(H.visibility("https://example.invalid/o/r.git", { run: view("PRIVATE") }), "unknown");
  assert.match(H.visibilityDetail("https://example.invalid/o/r.git", { run: view("PRIVATE") }).reason, /not on GitHub/);
  const noGh = H.visibilityDetail(url, { run: fail("", Object.assign(new Error("x"), { code: "ENOENT" })) });
  assert.strictEqual(noGh.visibility, "unknown");
  assert.match(noGh.reason, /not installed/);
  assert.match(H.visibilityDetail(url, { run: fail("To get started with GitHub CLI, please run: gh auth login") }).reason, /not signed in/);
  assert.strictEqual(H.visibility(url, { run: view("INTERNAL") }), "unknown");
  assert.strictEqual(H.visibility(url, { run: ok("") }), "unknown");
  assert.strictEqual(H.visibility(url, { run: () => { throw new Error("boom"); } }), "unknown");
});

test("every gh call names github.com, and a reply for another host or repository is unknown", () => {
  const url = "https://github.com/o/r.git";
  const seen = [];
  const rec = (inner) => (cmd, args) => { seen.push(args); return inner(cmd, args); };
  assert.strictEqual(H.visibility(url, { run: rec(view("PRIVATE")) }), "private");
  H.triggers(url, null, { run: rec(ok("1\n")) });
  assert.ok(seen[0].includes("github.com/o/r"), "the privacy lookup names the host");
  assert.ok(seen[1].includes("--hostname") && seen[1][seen[1].indexOf("--hostname") + 1] === "github.com", "the deployments lookup names the host");
  for (const [label, run] of [
    ["another host", view("PRIVATE", "o/r", "ghe.example.invalid")],
    ["another repository", view("PRIVATE", "o/other")],
    ["a reply that is not json", ok("PRIVATE\n")],
    ["a reply with no name", ok(JSON.stringify({ visibility: "PRIVATE" }))],
  ]) {
    const d = H.visibilityDetail(url, { run });
    assert.strictEqual(d.visibility, "unknown", label);
    assert.ok(d.reason, label);
  }
  assert.strictEqual(H.visibility(url, { run: view("PRIVATE", "O/R") }), "private", "owner and name compare without case");
});

test("the child environment of a gh call drops the host and enterprise token settings", () => {
  const saved = { GH_HOST: process.env.GH_HOST, GH_ENTERPRISE_TOKEN: process.env.GH_ENTERPRISE_TOKEN };
  process.env.GH_HOST = "ghe.example.invalid";
  process.env.GH_ENTERPRISE_TOKEN = "not-a-real-token";
  try {
    const r = H.defaultRun(process.execPath, ["-e", "process.stdout.write(String(process.env.GH_HOST) + '|' + String(process.env.GH_ENTERPRISE_TOKEN))"]);
    assert.strictEqual(r.stdout, "undefined|undefined");
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("workflow files: only those whose on: includes push are named", () => {
  const dir = path.join(iso.root, "proj", ".github", "workflows");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "a.yml"), "name: Build\non:\n  push:\n    branches: [main]\n  pull_request:\njobs: {}\n");
  fs.writeFileSync(path.join(dir, "b.yml"), "name: Lint\non: [pull_request]\n");
  fs.writeFileSync(path.join(dir, "c.yaml"), "on: push\njobs: {}\n");
  fs.writeFileSync(path.join(dir, "d.yml"), "name: Nightly\n'on':\n  schedule:\n    - cron: '0 0 * * *'\n");
  fs.writeFileSync(path.join(dir, "e.yml"), "name: List\non:\n  - push\n  - workflow_dispatch\n");
  assert.deepStrictEqual(H.pushWorkflowNames(path.join(iso.root, "proj")), ["Build", "c.yaml", "List"]);
  assert.deepStrictEqual(H.pushWorkflowNames(path.join(iso.root, "nowhere")), []);
});

test("triggers counts deployments over pages and reads the project's workflows; failures give null with a reason", () => {
  const proj = path.join(iso.root, "proj");
  let seen;
  const run = (cmd, args) => { seen = [cmd, args]; return { status: 0, stdout: "11\n12\n13\n", stderr: "", error: null }; };
  const t = H.triggers("https://github.com/o/r.git", proj, { run });
  assert.strictEqual(t.deployments, 3);
  assert.deepStrictEqual(t.pushWorkflows, ["Build", "c.yaml", "List"]);
  assert.ok(Array.isArray(seen[1]));
  const bad = H.triggers("https://github.com/o/r.git", proj, { run: fail("HTTP 404") });
  assert.strictEqual(bad.deployments, null);
  assert.ok(bad.reasons.length === 1);
  const notGh = H.triggers("C:/x", proj, { run });
  assert.deepStrictEqual([notGh.deployments, notGh.pushWorkflows], [null, null]);
});

test("sameRepo compares owner and name without case across spellings; canonicalUrl keeps only owner and name", () => {
  assert.strictEqual(H.sameRepo("https://github.com/O/r", "git@github.com:o/R.git"), true);
  assert.strictEqual(H.sameRepo("https://github.com/o/r", "https://github.com/o/s"), false);
  assert.strictEqual(H.sameRepo("https://example.org/o/r", "https://github.com/o/r"), false);
  assert.strictEqual(H.canonicalUrl("https://git@github.com/o/r"), "https://github.com/o/r.git");
  assert.strictEqual(H.canonicalUrl("https://example.org/o/r"), null);
});
