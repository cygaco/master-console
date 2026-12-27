"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "capture-gh-traffic.mjs")).href);

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mc-traffic-"));
}

async function run(argv, answers, now) {
  const { main } = await load();
  const out = [];
  const err = [];
  const keep = { log: console.log, error: console.error };
  console.log = (...parts) => out.push(parts.join(" "));
  console.error = (...parts) => err.push(parts.join(" "));
  try {
    const fetchJson = typeof answers === "function" ? answers : (apiPath) => {
      if (!(apiPath in answers)) throw new Error(`unexpected request: ${apiPath}`);
      return answers[apiPath];
    };
    const code = main(argv, fetchJson, now || new Date("2026-01-15T10:00:00Z"));
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = keep.log;
    console.error = keep.error;
  }
}

function answersFor(views, clones) {
  const base = "repos/acme/widget";
  return {
    [`${base}/traffic/views`]: { count: views.reduce((n, r) => n + r.count, 0), uniques: 7, views },
    [`${base}/traffic/clones`]: { count: clones.reduce((n, r) => n + r.count, 0), uniques: 3, clones },
    [`${base}/traffic/popular/referrers`]: [{ referrer: "example.org", count: 4, uniques: 2 }],
    [`${base}/traffic/popular/paths`]: [{ path: "/acme/widget", title: "widget", count: 9, uniques: 5 }],
    [base]: { stargazers_count: 12, forks_count: 2, subscribers_count: 1, open_issues_count: 0 },
  };
}

const row = (day, count, uniques) => ({ timestamp: `${day}T00:00:00Z`, count, uniques });

test("a repository name is owner/name and cannot leave the output folder", async () => {
  const { parseRepo } = await load();
  assert.deepEqual(parseRepo("acme/widget"), { owner: "acme", name: "widget" });
  assert.deepEqual(parseRepo("a-b_c.d/e.f-g_h"), { owner: "a-b_c.d", name: "e.f-g_h" });
  for (const bad of ["", "acme", "acme/", "/widget", "acme/widget/extra", "../x/y", "acme/..", "./widget", "ac me/widget", "acme\\widget", "acme/wid?get", null, undefined]) {
    assert.equal(parseRepo(bad), null, `should refuse ${JSON.stringify(bad)}`);
  }
});

test("merging keeps every day and the larger number for a day seen twice", async () => {
  const { mergeDaily } = await load();
  const first = mergeDaily({}, { views: [row("2026-01-01", 5, 3), row("2026-01-02", 8, 4)] }, { clones: [row("2026-01-02", 2, 1)] });
  assert.deepEqual(first, {
    "2026-01-01": { views: 5, visitors: 3, clones: 0, cloners: 0 },
    "2026-01-02": { views: 8, visitors: 4, clones: 2, cloners: 1 },
  });
  const second = mergeDaily(first, { views: [row("2026-01-02", 6, 9), row("2026-01-03", 1, 1)] }, { clones: [row("2026-01-03", 4, 2)] });
  assert.deepEqual(Object.keys(second), ["2026-01-01", "2026-01-02", "2026-01-03"]);
  assert.deepEqual(second["2026-01-01"], first["2026-01-01"], "a day that left the window is kept");
  assert.deepEqual(second["2026-01-02"], { views: 8, visitors: 9, clones: 2, cloners: 1 }, "never lowered, raised when larger");
  assert.deepEqual(second["2026-01-03"], { views: 1, visitors: 1, clones: 4, cloners: 2 });
  assert.deepEqual(first["2026-01-02"], { views: 8, visitors: 4, clones: 2, cloners: 1 }, "the kept history given in is not changed");
});

test("merging skips a row with no usable date and takes missing lists as empty", async () => {
  const { mergeDaily } = await load();
  assert.deepEqual(mergeDaily(undefined, undefined, undefined), {});
  assert.deepEqual(mergeDaily({}, { views: [null, { count: 3 }, { timestamp: "soon", count: 3, uniques: 1 }] }, {}), {});
});

test("a run writes the history and a dated snapshot, and a second run adds to the history", async () => {
  const dir = tempDir();
  try {
    const one = await run(["--repo", "acme/widget", "--out", dir, "--json"],
      answersFor([row("2026-01-01", 5, 3)], [row("2026-01-01", 2, 1)]), new Date("2026-01-08T10:00:00Z"));
    assert.equal(one.code, 0, one.err);
    const summary = JSON.parse(one.out);
    assert.equal(summary.repo, "acme/widget");
    assert.equal(summary.daysKept, 1);
    const snapshot = JSON.parse(fs.readFileSync(path.join(dir, "snapshots", "2026-01-08.json"), "utf8"));
    assert.deepEqual(snapshot.counters, { stars: 12, forks: 2, watchers: 1, openIssues: 0 });
    assert.equal(snapshot.referrers[0].referrer, "example.org");

    const two = await run(["--repo", "acme/widget", "--out", dir],
      answersFor([row("2026-01-09", 7, 2)], [row("2026-01-09", 1, 1)]), new Date("2026-01-15T10:00:00Z"));
    assert.equal(two.code, 0, two.err);
    const kept = JSON.parse(fs.readFileSync(path.join(dir, "daily.json"), "utf8"));
    assert.deepEqual(Object.keys(kept.days), ["2026-01-01", "2026-01-09"]);
    assert.deepEqual(fs.readdirSync(path.join(dir, "snapshots")).sort(), ["2026-01-08.json", "2026-01-15.json"]);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["daily.json", "snapshots"], "no temporary file is left behind");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("--help says what it does and where it writes, and asks GitHub nothing", async () => {
  const result = await run(["--help"], () => { throw new Error("no request may be made"); });
  assert.equal(result.code, 0);
  assert.match(result.out, /^usage: node scripts\/capture-gh-traffic\.mjs --repo/);
  assert.match(result.out, /14 days/);
  assert.match(result.out, /gh-traffic/);
  assert.match(result.out, /Exit codes/);
});

test("wrong arguments stop before any request and write nothing", async () => {
  const dir = tempDir();
  try {
    const never = () => { throw new Error("no request may be made"); };
    for (const argv of [[], ["--repo"], ["--repo", "../x/y", "--out", dir], ["--repo", "acme/widget", "--nope"], ["--out", dir]]) {
      const result = await run(argv, never);
      assert.equal(result.code, 2, `argv ${JSON.stringify(argv)}`);
    }
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("when GitHub cannot be asked, nothing is written and the reason is one line", async () => {
  const dir = tempDir();
  try {
    const refused = await run(["--repo", "acme/widget", "--out", dir], () => {
      const error = new Error("Command failed");
      error.stderr = "gh: Must have push access to repository (HTTP 403)\nsecond line";
      throw error;
    });
    assert.equal(refused.code, 3);
    assert.match(refused.err, /nothing saved: gh: Must have push access to repository \(HTTP 403\)/);
    assert.doesNotMatch(refused.err, /second line/);
    const missing = await run(["--repo", "acme/widget", "--out", dir], () => {
      const error = new Error("spawn gh ENOENT");
      error.code = "ENOENT";
      throw error;
    });
    assert.equal(missing.code, 3);
    assert.match(missing.err, /not installed or not on PATH/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a history file that cannot be read is left as it is", async () => {
  const dir = tempDir();
  try {
    const dailyFile = path.join(dir, "daily.json");
    fs.writeFileSync(dailyFile, "{ not json");
    const result = await run(["--repo", "acme/widget", "--out", dir],
      answersFor([row("2026-01-01", 5, 3)], [row("2026-01-01", 2, 1)]));
    assert.equal(result.code, 4);
    assert.match(result.err, /cannot read the kept history/);
    assert.equal(fs.readFileSync(dailyFile, "utf8"), "{ not json");
    assert.deepEqual(fs.readdirSync(path.join(dir, "snapshots")), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
