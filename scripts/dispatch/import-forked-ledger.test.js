"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync, execFileSync } = require("child_process");

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "import-ledger-home-"));
const SECRET = crypto.randomBytes(32);
const SECRET_PATH = path.join(HOME, "secret");
fs.writeFileSync(SECRET_PATH, SECRET.toString("hex"));
require("../hooks/lib/mc-env").setEnv("ATTEST_SECRET_FILE", SECRET_PATH);
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const { signRecord, verifyRecord } = require("./attest-signing");
const { recordPanelStart } = require("../dispatch-review");
const { isVerifiedLivenessRecord, filterVerifiedLiveness } = require("./verified-liveness-read");
const { verifyGauntlet, readCompletions } = require("./gauntlet-verify");
const { attestPanelRun, readLedgerRecords } = require("../checks/cert-attest");
const { hunterBindingDigest } = require("./provenance-verifier");
const panelLanes = require("./panel-lanes");
const { importForkedLedger, main, Refusal, IMPORTED_BY } = require("./import-forked-ledger");

const TOOL = path.join(__dirname, "import-forked-ledger.js");
const FORK_SECRET = crypto.randomBytes(32);
const NOW = () => new Date("2020-01-02T03:04:05.000Z");

const signed = (row, secret) => ({ ...row, attest_sig: signRecord(row, secret) });
const started = (id, role = "reviewer") => ({
  dispatch_id: id, phase: "started", role, provider: "openai", ok: false, started_at: "2020-01-01T00:00:00.000Z",
});
const done = (id, extra = {}, secret = FORK_SECRET) =>
  signed({
    dispatch_id: id, role: "reviewer", provider: "openai", ok: true, fallback: false,
    started_at: "2020-01-01T00:00:00.000Z", completed_at: "2020-01-01T00:01:00.000Z", ...extra,
  }, secret);
const jsonl = (rows) => rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n";
const read = (file) => fs.readFileSync(file, "utf8");
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function fixture(t, { target = [], fork = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "import-ledger-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ledger = (dir) => path.join(dir, ".claude", "runtime", "dispatch-completions.jsonl");
  const to = ledger(root);
  const from = ledger(path.join(root, "trees", "one"));
  for (const [file, rows] of [[to, target], [from, fork]]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rows.length ? jsonl(rows) : "");
  }
  return { root, to, from };
}

const cli = (args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8", env: process.env });

test("a dry run counts the rows and writes nothing", (t) => {
  const f = fixture(t, { target: [done("d-old", {}, SECRET)], fork: [started("d-1"), done("d-1")] });
  const before = [sha(f.to), sha(f.from)];
  const files = () => fs.readdirSync(f.root, { recursive: true }).sort();
  const listing = files();
  const res = cli(["--from", f.from, "--to", f.to, "--json"]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.applied, false);
  assert.equal(report.fork_rows, 2);
  assert.equal(report.to_import, 2);
  assert.equal(report.imported, 0);
  assert.deepEqual([sha(f.to), sha(f.from)], before);
  assert.deepEqual(files(), listing, "no file appears, not even a signing secret");
});

test("apply appends exactly the missing rows, verbatim, and a second run appends nothing", (t) => {
  const kept = done("d-have", {}, SECRET);
  const oddLine = '{"dispatch_id":"d-odd", "role":"reviewer","elapsed_ms":1.0,"big":12345678901234567890}';
  const f = fixture(t, {
    target: [started("d-have"), kept, started("d-half")],
    fork: [started("d-have"), kept, started("d-half"), done("d-half"), started("d-new"), done("d-new"), oddLine],
  });
  const targetBefore = read(f.to);
  const forkBefore = sha(f.from);
  const forkLines = read(f.from).trim().split("\n");

  const report = importForkedLedger({ from: f.from, to: f.to, apply: true, now: NOW });
  assert.equal(report.already_present, 3);
  assert.equal(report.to_import, 4);
  assert.equal(report.imported, 4);

  const after = read(f.to);
  assert.ok(after.startsWith(targetBefore), "existing rows are byte-identical and in place");
  const added = after.slice(targetBefore.length).trimEnd().split("\n");
  const source = {
    path: "trees/one/.claude/runtime/dispatch-completions.jsonl",
    sha256: forkBefore, branch: null, tip: null,
    imported_ts: "2020-01-02T03:04:05.000Z", imported_by: IMPORTED_BY,
  };
  assert.deepEqual(
    added,
    forkLines.slice(3).map((line) => `${line.slice(0, -1)},"import_source":${JSON.stringify(source)}}`),
  );
  assert.equal(sha(f.from), forkBefore, "the fork is unchanged");

  const again = importForkedLedger({ from: f.from, to: f.to, apply: true, now: NOW });
  assert.equal(again.imported, 0);
  assert.equal(again.already_present, 7);
  assert.equal(read(f.to), after);
});

test("unusable rows are counted and never imported", (t) => {
  const f = fixture(t, {
    fork: [
      "{not json", "[1,2]", { role: "reviewer", ok: true }, { dispatch_id: 7, ok: true },
      { dispatch_id: "d-marked", import_source: { path: "elsewhere" } },
      done("d-1"), done("d-1"),
    ],
  });
  fs.writeFileSync(f.to, "{torn target line\n");
  const report = importForkedLedger({ from: f.from, to: f.to, apply: true, now: NOW });
  assert.equal(report.fork_rows, 7);
  assert.equal(report.parse_errors, 2);
  assert.equal(report.no_dispatch_id, 2);
  assert.equal(report.already_marked_imported, 1);
  assert.equal(report.repeated_in_fork, 1);
  assert.equal(report.target_parse_errors, 1);
  assert.equal(report.imported, 1);
  assert.equal(read(f.to).trimEnd().split("\n").length, 2);
});

test("a target that does not end with a newline gets one before the new rows", (t) => {
  const f = fixture(t, { fork: [done("d-1")] });
  const last = JSON.stringify(started("d-open"));
  fs.writeFileSync(f.to, last);
  importForkedLedger({ from: f.from, to: f.to, apply: true, now: NOW });
  const lines = read(f.to).split("\n");
  assert.equal(lines[0], last);
  assert.equal(JSON.parse(lines[1]).dispatch_id, "d-1");
  assert.equal(lines.length, 3);
});

test("the import records the branch and tip of the fork's worktree", (t) => {
  const f = fixture(t, { fork: [done("d-1")] });
  const tree = path.join(f.root, "trees", "one");
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  const git = (...args) => execFileSync("git", ["-C", tree, ...args], { encoding: "utf8", env }).trim();
  git("init", "-q");
  git("symbolic-ref", "HEAD", "refs/heads/fork-branch");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false",
    "-c", "core.hooksPath=no-hooks", "commit", "-q", "--allow-empty", "-m", "seed");
  importForkedLedger({ from: f.from, to: f.to, apply: true, now: NOW });
  const source = JSON.parse(read(f.to).trim()).import_source;
  assert.equal(source.branch, "fork-branch");
  assert.equal(source.tip, git("rev-parse", "HEAD"));
});

test("refusals: same file, missing --from, and a target that is not a regular file", (t) => {
  const f = fixture(t, { target: [done("d-a", {}, SECRET)], fork: [done("d-1")] });
  const refused = (args, message) => assert.throws(() => importForkedLedger(args), (e) => e instanceof Refusal && message.test(e.message));
  const before = sha(f.to);

  refused({ from: f.to, to: f.to, apply: true }, /same file/);
  refused({ from: path.join(path.dirname(f.to), ".", path.basename(f.to)), to: f.to, apply: true }, /same file/);
  const hard = path.join(f.root, "hard-link.jsonl");
  fs.linkSync(f.to, hard);
  refused({ from: hard, to: f.to, apply: true }, /same file/);
  refused({ to: f.to, apply: true }, /--from is required/);
  refused({ from: path.join(f.root, "absent.jsonl"), to: f.to, apply: true }, /cannot be read/);
  refused({ from: f.from, to: f.root, apply: true }, /not a regular file/);
  const absent = path.join(f.root, "no-ledger.jsonl");
  refused({ from: f.from, to: absent, apply: true }, /existing regular file/);
  assert.equal(fs.existsSync(absent), false);
  assert.equal(sha(f.to), before);

  assert.equal(cli(["--to", f.to]).status, 2);
  assert.equal(cli(["--from", f.from, "--to", f.to, "--aply"]).status, 2);
  assert.equal(cli(["--from", f.to, "--to", f.to, "--apply"]).status, 1);
});

test("refuses a symlinked target", (t) => {
  const f = fixture(t, { fork: [done("d-1")] });
  const link = path.join(f.root, "link.jsonl");
  try {
    fs.symlinkSync(f.to, link, "file");
  } catch (e) {
    t.skip(`this machine cannot create a file symlink (${e.code})`);
    return;
  }
  assert.throws(() => importForkedLedger({ from: f.from, to: link, apply: true }), /symlink/);
  assert.equal(read(f.to), "");
});

test("refuses when the secret beside the target is unusable", (t) => {
  const f = fixture(t, { fork: [done("d-1")] });
  fs.writeFileSync(path.join(path.dirname(f.to), ".attest-session-secret"), "not hex");
  assert.throws(() => importForkedLedger({ from: f.from, to: f.to, apply: true }), /malformed/);
  assert.equal(read(f.to), "");
});

test("a dispatch whose fork row verifies under the target's secret is held back whole", (t) => {
  const beside = crypto.randomBytes(32);
  for (const [label, secret] of [["beside the target", beside], ["resolved by the process", SECRET]]) {
    const f = fixture(t, {
      fork: [started("d-live"), done("d-live", {}, secret), started("d-death"),
        done("d-death", { ok: false }, secret), started("d-fork"), done("d-fork")],
    });
    fs.writeFileSync(path.join(path.dirname(f.to), ".attest-session-secret"), beside.toString("hex"));
    const report = importForkedLedger({ from: f.from, to: f.to, apply: true, now: NOW });
    assert.equal(report.held_verifiable, 4, label);
    assert.equal(report.imported, 2, label);
    const rows = readCompletions(f.to).records;
    assert.deepEqual([...new Set(rows.map((r) => r.dispatch_id))], ["d-fork"], label);
    assert.equal(rows.some((r) => isVerifiedLivenessRecord(r)), false, label);
  }
});

test("imported ok:true rows are unverified for the liveness reader and the gauntlet reader", (t) => {
  const f = fixture(t, { fork: [started("d-1"), done("d-1", { sprint_id: "demo" })] });
  importForkedLedger({ from: f.from, to: f.to, apply: true, now: NOW });
  const rows = readCompletions(f.to).records;
  assert.ok(rows.some((r) => r.ok === true), "the ledger does hold an ok:true row");
  assert.deepEqual(filterVerifiedLiveness(rows), []);

  const args = {
    roles: ["reviewer"], completionsFile: f.to, requireSignature: true,
    since: "2019-12-31T00:00:00.000Z", until: "2020-01-02T00:00:00.000Z",
  };
  const result = verifyGauntlet(args);
  assert.equal(result.ok, false);
  assert.equal(result.roles[0].status, "unsigned");
  assert.equal(result.roles[0].satisfied, false);

  const gauntletCli = spawnSync(process.execPath, [
    path.join(__dirname, "gauntlet-verify.js"), "--roles", "reviewer", "--completions", f.to,
    "--since", args.since, "--until", args.until, "--json",
  ], { encoding: "utf8", env: { ...process.env, MC_GAUNTLET_REQUIRE_SIG: "1" } });
  assert.equal(gauntletCli.status, 1, gauntletCli.stderr);

  fs.appendFileSync(f.to, jsonl([done("d-own", {}, SECRET)]));
  assert.equal(verifyGauntlet(args).roles[0].status, "ran");
});

test("imported rows attest no lane of the release panel", (t) => {
  const lanes = panelLanes.requiredLanes(panelLanes.loadManifest(), "panel-2family");
  const packet = crypto.createHash("sha256").update("packet").digest("hex");
  const evidence = crypto.createHash("sha256").update("evidence").digest("hex");
  const common = {
    ok: true, fallback: false, panel_run_id: "panel-demo", sprint_id: "demo", code_sha: "a".repeat(40),
    output_digest: "sha256:output", cmdline_checksum: "sha256:cmd", verdict: "pass", packet_sha256: packet,
  };
  const rowsFor = (secret) => [
    done("d-gpt", { ...common, role: "security-reviewer", shape: "subprocess-cross-provider", provider: "openai", tool_id: "codex" }, secret),
    done("d-hunter", {
      ...common, role: "security_claude_hunter", shape: "in-process-agent", provider: "claude", tool_id: "claude",
      completed_at: "2020-01-01T00:00:00.000Z", evidence_sha: evidence, output_digest: hunterBindingDigest(packet, evidence),
    }, secret),
  ];
  const attest = (file) => attestPanelRun({
    runId: "panel-demo", sprintId: "demo", profile: { name: "panel-2family" }, lanes,
    records: readLedgerRecords("demo", "panel-demo", file), codeSha: common.code_sha,
  });

  const withStart = (secret) => {
    const ledger = rowsFor(secret);
    const res = recordPanelStart(
      {
        panelRunId: "panel-demo", packetSha: packet, invocationId: "pi-" + "d".repeat(32),
        lanes: [{ dispatch_id: "d-gpt", provider: "openai" }], outcomeDispatchId: "d-outcome",
      },
      {
        readLedger: () => ledger.slice(), recordCompletion: (r) => ledger.push(signed(r, secret)),
        makeDispatchId: () => "d-start", runContext: () => ({ sprint_id: "demo" }),
        verify: (r) => verifyRecord(r, secret), now: () => Date.parse("2020-01-01T00:00:00.000Z"),
      },
    );
    assert.equal(res.ok, true, res.detail);
    return ledger;
  };

  const f = fixture(t, { fork: withStart(FORK_SECRET) });
  importForkedLedger({ from: f.from, to: f.to, apply: true, now: NOW });
  assert.equal(readLedgerRecords("demo", "panel-demo", f.to).length, 3, "the reader does see all three rows");
  const result = attest(f.to);
  assert.equal(result.ok, false);
  assert.deepEqual(result.lanes.map((l) => l.attested), lanes.map(() => false));

  const verified = verifyGauntlet({
    roles: ["security-reviewer", "security_claude_hunter"], completionsFile: f.to, requireSignature: true, sprintId: "demo",
    since: "2019-12-31T00:00:00.000Z", until: "2020-01-02T00:00:00.000Z",
  });
  assert.deepEqual(verified.roles.map((r) => r.satisfied), [false, false]);

  const own = fixture(t, { target: withStart(SECRET) });
  assert.equal(attest(own.to).ok, true, JSON.stringify(attest(own.to).lanes));
});

function blockPathCalls(t) {
  const touched = [];
  const block = (object, name) => t.mock.method(object, name, () => {
    touched.push(name);
    throw new Error(`reached ${name}`);
  });
  for (const name of ["lstatSync", "statSync", "readFileSync", "existsSync", "appendFileSync"]) block(fs, name);
  block(fs.realpathSync, "native");
  block(path, "resolve");
  return touched;
}

test("a network path for --from or --to is refused before it is resolved or opened, dry run included", (t) => {
  const f = fixture(t, { fork: [done("d-1")] });
  const shares = [String.raw`\\host.invalid\share\x.jsonl`, "//host.invalid/share/x.jsonl"];
  const attempts = shares.flatMap((share) => [{ from: share, to: f.to }, { from: share }, { from: f.from, to: share }]);
  const results = [];
  let errors = "";
  const touched = blockPathCalls(t);
  for (const args of attempts) {
    for (const apply of [false, true]) {
      try {
        importForkedLedger({ ...args, apply });
        results.push("accepted");
      } catch (e) {
        results.push(e instanceof Refusal && /network path/.test(e.message) ? "refused" : e.message);
      }
    }
  }
  t.mock.method(process.stderr, "write", (text) => { errors += text; return true; });
  const status = main(["--from", shares[0], "--to", f.to]);
  t.mock.restoreAll();
  assert.deepEqual(results, results.map(() => "refused"));
  assert.deepEqual(touched, []);
  assert.equal(status, 1);
  assert.match(errors, /refused: a network path is refused/);
  assert.equal(read(f.to), "");
});

test("refuses a --from that is a link", (t) => {
  const f = fixture(t, { fork: [done("d-1")] });
  const dirLink = path.join(f.root, "dir-link");
  fs.symlinkSync(path.dirname(f.from), dirLink, "junction");
  assert.throws(() => importForkedLedger({ from: dirLink, to: f.to, apply: true }),
    (e) => e instanceof Refusal && /symlink/.test(e.message));
  assert.equal(read(f.to), "");
});

test("refuses a --from that is a link to a file", (t) => {
  const f = fixture(t, { fork: [done("d-1")] });
  const link = path.join(f.root, "from-link.jsonl");
  try {
    fs.symlinkSync(f.from, link, "file");
  } catch (e) {
    t.skip(`this machine cannot create a file symlink (${e.code})`);
    return;
  }
  assert.throws(() => importForkedLedger({ from: link, to: f.to, apply: true }),
    (e) => e instanceof Refusal && /symlink/.test(e.message));
  assert.equal(read(f.to), "");
});

test("--to must be a project's dispatch-completions ledger; any other file is left as it is", (t) => {
  const f = fixture(t, { fork: [done("d-1")] });
  const others = [
    path.join(f.root, ".claude", "settings.json"),
    path.join(f.root, ".claude", "runtime", "other.jsonl"),
    path.join(f.root, "dispatch-completions.jsonl"),
    path.join(f.root, "runtime", "dispatch-completions.jsonl"),
    path.join(f.root, ".claude", "dispatch-completions.jsonl"),
  ];
  for (const file of others) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"keep":true}\n');
    const before = sha(file);
    const res = cli(["--from", f.from, "--to", file, "--apply"]);
    assert.equal(res.status, 1, `${file}: ${res.stdout}`);
    assert.match(res.stderr, /refused: .*not a project's dispatch-completions ledger/);
    assert.equal(sha(file), before, file);
  }
});
