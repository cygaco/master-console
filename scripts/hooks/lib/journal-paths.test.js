"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const journal = require("./journal-paths");

let failed = 0;
function ok(name, fn) {
  try {
    fn();
    console.log(`ok   - ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL - ${name}\n       ${String(e.message).split("\n").join("\n       ")}`);
  }
}

function gitCheckIgnore(gitignoreText, probes) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jp-ignore-"));
  try {
    spawnSync("git", ["init", "-q"], { cwd: tmp });
    fs.writeFileSync(path.join(tmp, ".gitignore"), gitignoreText);
    const r = spawnSync("git", ["check-ignore", "--no-index", "-v", "--stdin"], {
      cwd: tmp,
      input: probes.join("\n") + "\n",
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    assert.ok(r.status === 0 || r.status === 1, `git check-ignore failed: ${r.stderr}`);
    const ignored = new Set();
    for (const line of (r.stdout || "").split(/\r?\n/)) {
      const m = /^(.+?):(\d+):(.*)\t(.*)$/.exec(line);
      if (m && !m[3].startsWith("!")) ignored.add(m[4]);
    }
    return ignored;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function probeFor(line) {
  let p = line.replace(/^\//, "");
  if (p.endsWith("/")) return p + "__probe__";
  return p.replace(/\*\*/g, "x");
}

const blockText = journal.renderBlock(ROOT) + "\n";
const registry = journal.loadRegistry(ROOT);

ok("a: every line of the block ignores its own probe", () => {
  const lines = journal.journalIgnoreLines(ROOT);
  assert.ok(lines.length > 20, `block unexpectedly small (${lines.length})`);
  const probes = lines.map((l) => (l.includes("**") && !l.endsWith("/") ? l.replace(/^\//, "").replace("**", "p/q") : probeFor(l)));
  const ignored = gitCheckIgnore(blockText, probes);
  const dead = probes.filter((p) => !ignored.has(p));
  assert.deepStrictEqual(dead, [], `lines that ignore nothing: ${dead.join(", ")}`);
});

ok("b: every runtime-owned registry path that is not shipped or kept is ignored", () => {
  const entries = journal.journalEntries(ROOT);
  assert.ok(entries.length > 20, `entry set unexpectedly small (${entries.length})`);
  const probes = entries.map((e) => (e.kind === "dir" ? e.rel + "/__probe__" : e.rel));
  const covered = new Set(
    [".claude/agents/president/_system/beta/events.jsonl", ".claude/agents/president/_system/beta/mined/beta-source-data.md"],
  );
  const ignored = gitCheckIgnore(blockText, [...probes, ...covered]);
  const missing = entries.filter((e, i) => !ignored.has(probes[i])).map((e) => `${e.key} -> ${e.rel}`);
  assert.deepStrictEqual(missing, [], `registry paths the block does not ignore:\n${missing.join("\n")}`);
  for (const c of covered) assert.ok(ignored.has(c), `${c} is not ignored`);
  for (const key of ["planArchive", "compactSummary", "agentResultHashes", "lastCheckpoint", "sessionStartCommit", "storeLock", "buildsDir", "mcState", "mcBackup", "betaConsultDir"]) {
    assert.ok(registry[key] && registry[key].owner === "runtime", `registry key ${key} missing or not runtime-owned`);
  }
});

ok("c: no file the framework ships is ignored by the block", () => {
  const shipped = journal.shippedDests(ROOT);
  if (shipped.length === 0) {
    console.log("       (skipped: no framework manifest in this tree)");
    return;
  }
  const hidden = [...gitCheckIgnore(blockText, shipped)];
  assert.deepStrictEqual(hidden, [], `shipped files hidden by the block: ${hidden.slice(0, 20).join(", ")}`);
  const guard = gitCheckIgnore(blockText, journal.NEVER_IGNORE.map((p) => (p.endsWith("/") ? p + "x" : p)));
  assert.deepStrictEqual([...guard], [], `protected paths hidden: ${[...guard].join(", ")}`);
});

ok("d: a store missing from the list is reported", () => {
  const lines = journal.journalIgnoreLines(ROOT).filter((l) => l !== "/.claude/plans/"); // path-literal-allowed: the plan archive (paths.planArchive) is .claude/plans
  const ignored = gitCheckIgnore([journal.START, ...lines, journal.END].join("\n") + "\n", [".claude/plans/archive/x.md"]); // path-literal-allowed: the plan archive (paths.planArchive) is .claude/plans
  assert.ok(!ignored.has(".claude/plans/archive/x.md"), "dropping a path from the list must leave it un-ignored"); // path-literal-allowed: the plan archive (paths.planArchive) is .claude/plans
});

const PREVIOUS_RELEASE_BLOCK = [
  ".claude/runtime/",
  ".claude/content/",
  ".mc/",
  ".claude/project/events/",
  ".claude/project/memory/",
  ".claude/project/builds/",
  ".claude/project/decisions/provider-trace.jsonl",
  ".claude/agents/*/.workspace/",
  ".claude/agents/**/events.jsonl",
  ".claude/.session-id",
  ".claude/.session-prompts.log",
  ".claude/.session-tracking.jsonl",
  ".claude/.session-checkpoint.json",
  ".claude/.session-start-commit",
  ".claude/.store-lock",
];

function previousBlockProbe(line) {
  const p = line.replace(/\*\*/g, "p/q").replace(/\*/g, "x");
  return p.endsWith("/") ? p + "__probe__" : p;
}

function missingFromPreviousBlock(lines) {
  const probes = PREVIOUS_RELEASE_BLOCK.map(previousBlockProbe);
  const ignored = gitCheckIgnore([journal.START, ...lines, journal.END].join("\n") + "\n", probes);
  return PREVIOUS_RELEASE_BLOCK.filter((l, i) => !ignored.has(probes[i]));
}

ok("the generated block ignores the person's Beta preferences file and keeps the judgement model", () => {
  const mine = ".claude/agents/president/_system/beta/my-preferences.md";
  const kept = ".claude/agents/president/_system/beta/judgement-model.md";
  const ignored = gitCheckIgnore(blockText, [mine, kept]);
  assert.ok(ignored.has(mine), "my-preferences.md is not ignored");
  assert.ok(!ignored.has(kept), "the judgement model must stay committed");
});

ok("the public tree allowlist never lists the person's Beta preferences file, by name or by pattern", () => {
  const mine = ".claude/agents/president/_system/beta/my-preferences.md";
  const candidates = [path.join("scripts", "public-repo", "allowlist.txt"), path.join("ci", "public-allowlist.txt")];
  const listRel = candidates.find((c) => fs.existsSync(path.join(ROOT, c)));
  assert.ok(listRel, "no public allowlist found; looked for: " + candidates.join(", "));
  const lines = fs
    .readFileSync(path.join(ROOT, listRel), "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  assert.ok(lines.length > 50, `allowlist unexpectedly small (${listRel})`);
  const matches = (l) => {
    if (!/[*?]/.test(l)) return l === mine;
    const re = l.split("**").map((part) => part.split("*").map((x) => x.replace(/[.+^$(){}|[\]\?]/g, "\$&")).join("[^/]*")).join(".*");
    return new RegExp("^" + re + "$").test(mine);
  };
  const hits = lines.filter((l) => matches(l) || path.posix.basename(l) === "my-preferences.md");
  assert.deepStrictEqual(hits, [], `the public allowlist (${listRel}) covers the preferences file: ` + hits.join(", "));
});

ok("the generated block makes git ignore the builder worktree folder", () => {
  const probes = [".claude/worktrees/x/file", ".claude/worktrees/agent-1/src/a.js"];
  const ignored = gitCheckIgnore(blockText, probes);
  for (const p of probes) assert.ok(ignored.has(p), `${p} must be ignored by the managed block`);
});

ok("previous release's block: every path it ignored is still ignored", () => {
  const missing = missingFromPreviousBlock(journal.journalIgnoreLines(ROOT));
  assert.deepStrictEqual(missing, [], `old block lines the new block no longer covers: ${missing.join(", ")}`);
});

ok("previous release's block check has teeth: dropping a legacy line is caught", () => {
  const lines = journal.journalIgnoreLines(ROOT).filter((l) => l !== "/.claude/.session-prompts.log");
  assert.deepStrictEqual(missingFromPreviousBlock(lines), [".claude/.session-prompts.log"]);
});

ok("managed block: replaced in place, never doubled, line endings and BOM kept, UTF-16 refused", () => {
  const { ensureManagedBlock } = require("../../lib/ensure-gitignore-line");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jp-block-"));
  try {
    const opts = { start: journal.START, end: journal.END, lines: ["/a/", "/b"] };
    const gi = path.join(dir, ".gitignore");
    fs.writeFileSync(gi, "\uFEFFnode_modules\r\n");
    assert.strictEqual(ensureManagedBlock(dir, opts).status, "added");
    const first = fs.readFileSync(gi);
    assert.ok(first.toString("utf8").startsWith("\uFEFFnode_modules\r\n"), "BOM and user lines kept");
    assert.ok(!/[^\r]\n/.test(first.toString("utf8")), "line endings stay CRLF");
    assert.strictEqual(ensureManagedBlock(dir, opts).status, "current");
    assert.ok(first.equals(fs.readFileSync(gi)), "a second run changes no byte");
    assert.strictEqual(ensureManagedBlock(dir, { ...opts, lines: ["/a/", "/c"] }).status, "updated");
    const text = fs.readFileSync(gi, "utf8");
    assert.strictEqual(text.split(journal.START).length, 2, "block not doubled");
    assert.ok(text.includes("/c") && !text.includes("/b"));
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("node_modules\n", "utf16le")]);
    fs.writeFileSync(gi, utf16);
    const r = ensureManagedBlock(dir, opts);
    assert.strictEqual(r.status, "not-written");
    assert.ok(/UTF-8/.test(r.reason));
    assert.ok(utf16.equals(fs.readFileSync(gi)), "a UTF-16 file is left untouched");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

ok("managed block: markers that are not one start line then one end line leave the file byte for byte", () => {
  const { ensureManagedBlock } = require("../../lib/ensure-gitignore-line");
  const S = journal.START;
  const E = journal.END;
  const opts = { start: S, end: E, lines: ["/a/"] };
  const cases = {
    "two start lines, one end": `keep1\n${S}\nkeep2\n${S}\n/old\n${E}\n`,
    "one start line, two end lines": `${S}\n/old\n${E}\nkeep\n${E}\n`,
    "end line before start line": `${E}\nkeep\n${S}\n`,
    "start line without end line": `keep\n${S}\n/old\n`,
    "end line without start line": `keep\n${E}\n`,
  };
  for (const [name, text] of Object.entries(cases)) {
    for (const eol of ["\n", "\r\n"]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jp-markers-"));
      try {
        const gi = path.join(dir, ".gitignore");
        const bytes = Buffer.from(text.split("\n").join(eol), "utf8");
        fs.writeFileSync(gi, bytes);
        const r = ensureManagedBlock(dir, opts);
        assert.strictEqual(r.status, "not-written", `${name}: expected a refusal, got ${r.status}`);
        assert.ok(r.reason && r.reason.length > 0, `${name}: no reason given`);
        assert.ok(bytes.equals(fs.readFileSync(gi)), `${name}: the .gitignore changed`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jp-markers-"));
  try {
    const gi = path.join(dir, ".gitignore");
    fs.writeFileSync(gi, `secret.env ${S}\n`);
    assert.strictEqual(ensureManagedBlock(dir, opts).status, "added");
    assert.ok(fs.readFileSync(gi, "utf8").startsWith(`secret.env ${S}\n`), "the user's line is kept as it was");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

ok("registry unreadable, empty or missing journal keys: the list is refused, not shrunk", () => {
  const real = fs.readFileSync(path.join(ROOT, "framework", "paths.registry.json"), "utf8").replace(/^\uFEFF/, "");
  const withRegistry = (text, fn) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jp-reg-"));
    try {
      fs.mkdirSync(path.join(dir, "framework"));
      if (text !== null) fs.writeFileSync(path.join(dir, "framework", "paths.registry.json"), text);
      fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  withRegistry(null, (d) => assert.throws(() => journal.journalIgnoreLines(d), /could not be read/));
  withRegistry("{ not json", (d) => assert.throws(() => journal.journalIgnoreLines(d), /could not be read/));
  withRegistry('{"paths":{}}', (d) => assert.throws(() => journal.journalIgnoreLines(d), /lists no paths/));
  const parsed = JSON.parse(real);
  delete parsed.paths.storeLock;
  withRegistry(JSON.stringify(parsed), (d) => assert.throws(() => journal.journalIgnoreLines(d), /storeLock/));
  withRegistry("\uFEFF" + real, (d) => assert.ok(journal.journalIgnoreLines(d).length > 20));
});

ok("a runtime folder that holds a shipped file stays listed; only the shipped files are let through", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jp-shipped-"));
  try {
    fs.mkdirSync(path.join(dir, "framework"));
    fs.mkdirSync(path.join(dir, ".claude"));
    fs.copyFileSync(path.join(ROOT, "framework", "paths.registry.json"), path.join(dir, "framework", "paths.registry.json"));
    const kept = [".claude/plans/archive/keep.md", ".claude/plans/archive/deeper/keep2.md"]; // path-literal-allowed: the plan archive (paths.planArchive) is .claude/plans
    fs.writeFileSync(
      path.join(dir, ".claude", "framework-manifest.json"),
      JSON.stringify({ assets: { docs: kept.map((dest) => ({ dest })) } }),
    );
    const lines = journal.journalIgnoreLines(dir);
    assert.ok(lines.some((l) => l.startsWith("/.claude/plans/archive/") || l.startsWith("/.claude/plans/")), "the folder dropped out of the list"); // path-literal-allowed: the plan archive (paths.planArchive) is .claude/plans
    const text = [journal.START, ...lines, journal.END].join("\n") + "\n";
    const probes = [...kept, ".claude/plans/archive/other.md", ".claude/plans/archive/deeper/other.md", ".claude/plans/x.md"]; // path-literal-allowed: the plan archive (paths.planArchive) is .claude/plans
    const ignored = gitCheckIgnore(text, probes);
    for (const k of kept) assert.ok(!ignored.has(k), `${k} (shipped) is hidden`);
    for (const o of probes.slice(2)) assert.ok(ignored.has(o), `${o} (not shipped) is no longer ignored`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

ok("e: after a real install and one session of writers, git status lists no journal file", () => {
  const installer = path.join(ROOT, "scripts", "mc-setup.js");
  if (!fs.existsSync(installer)) {
    console.log("       (skipped: the installer is not part of this tree)");
    return;
  }
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "jp-e2e-"));
  try {
    const home = path.join(base, "home");
    const proj = path.join(base, "proj");
    fs.mkdirSync(home);
    fs.mkdirSync(proj);
    const sep = path.delimiter;
    let cleanPath = (process.env.PATH || "")
      .split(sep)
      .filter((d) => d && !["clip", "pbcopy", "xclip"].some((c) => fs.existsSync(path.join(d, c))))
      .join(sep);
    if (process.platform === "win32") {
      const shim = path.join(base, "shim");
      fs.mkdirSync(shim);
      fs.writeFileSync(path.join(shim, "clip.cmd"), "@echo off\r\nmore >nul\r\n");
      cleanPath = shim + sep + cleanPath;
    }
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      PATH: cleanPath,
      CLAUDE_PROJECT_DIR: proj,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    };
    const run = (cmd, args, input, cwd = proj) =>
      spawnSync(cmd, args, { cwd, env, input: input === undefined ? "" : input, encoding: "utf8", timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
    assert.strictEqual(run("git", ["init", "-q"]).status, 0);
    fs.writeFileSync(path.join(proj, "package.json"), '{"name":"t","version":"1.0.0"}\n');
    const inst = run(process.execPath, [installer, proj, "--yes"], "", base);
    assert.strictEqual(inst.status, 0, `installer failed:\n${(inst.stdout || "").slice(-1500)}\n${(inst.stderr || "").slice(-1500)}`);
    const written = fs.readFileSync(path.join(proj, ".gitignore"), "utf8");
    assert.ok(written.includes(journal.START) && written.includes(journal.END), "the .gitignore lacks the managed block markers");
    run("git", ["add", "-A"]);
    const c = run("git", ["-c", "commit.gpgsign=false", "commit", "-qm", "install", "--no-verify"]);
    assert.strictEqual(c.status, 0, `commit failed: ${c.stderr}`);

    const sid = "journal-paths-test";
    const hook = (rel) => path.join(proj, "scripts", "hooks", rel);
    const writers = [
      ["session-start", "session-start.js", [], { source: "startup", session_id: sid }],
      ["prompt-logger", "prompt-logger.js", [], { prompt: "x", session_id: sid }],
      [
        "session-tracker (plan write)",
        "session-tracker.js",
        [],
        {
          hook_event_name: "PostToolUse",
          session_id: sid,
          tool_name: "Write",
          tool_input: { file_path: path.join(proj, ".claude", "runtime", "plans", "x.md"), content: "plan text" },
          tool_response: { success: true },
        },
      ],
      [
        "session-tracker (agent result)",
        "session-tracker.js",
        [],
        {
          hook_event_name: "PostToolUse",
          session_id: sid,
          tool_name: "Agent",
          tool_input: { subagent_type: "backend-builder", prompt: "feature: demo\nbuild it" },
          tool_response: { content: [{ type: "text", text: "done" }] },
        },
      ],
      ["compact-saver", "compact-saver.js", [], { tool_response: { summary: "the summary" }, session_id: sid }, ["compactSummary"]],
      ["session-stop", "session-stop.js", [], { hook_event_name: "SessionEnd", session_id: sid }],
      ["handoff-live", "handoff-live.js", [], { session_id: sid }],
    ];
    const ran = [];
    for (const [label, file, args, stdin, expectKeys] of writers) {
      const f = hook(file);
      assert.ok(fs.existsSync(f), `writer ${label}: ${path.relative(proj, f)} is not in the install`);
      const r = run(process.execPath, [f, ...args], JSON.stringify(stdin));
      ran.push(`${label}: exit ${r.status}`);
      for (const key of expectKeys || []) {
        assert.ok(fs.existsSync(path.join(proj, registry[key].path)), `writer ${label} left no file for registry key ${key} (${registry[key].path})`);
      }
    }
    const expectedFiles = [];
    const btb = hook("build-transaction-boundary.js");
    assert.ok(fs.existsSync(btb), "writer build-transaction-boundary: not in the install");
    const buildEvent = { tool_name: "Agent", tool_input: { subagent_type: "builder", prompt: "feature: journal-demo\nbuild it" } };
    ran.push(`build-transaction-boundary: exit ${run(process.execPath, [btb], JSON.stringify(buildEvent)).status}`);
    const builds = path.join(proj, ".claude", "project", "builds");
    const txFiles = fs.existsSync(builds) ? fs.readdirSync(builds).map((d) => path.join(builds, d, "transaction.json")) : [];
    expectedFiles.push(["build-transaction-boundary", txFiles[0] || path.join(builds, "<none>", "transaction.json")]);
    const lockHolder = "const l=require(process.argv[1]);if(!l.acquireStoreLock())process.exit(3);";
    ran.push(`store-lock holder: exit ${run(process.execPath, ["-e", lockHolder, path.join(proj, "scripts", "hooks", "lib", "logger.js")]).status}`);
    expectedFiles.push(["store-lock holder", path.join(proj, ".claude", ".store-lock")]);
    for (const [label, file] of expectedFiles) {
      assert.ok(fs.existsSync(file), `writer ${label} left no file at ${path.relative(proj, file)} (${ran.join("; ")})`);
    }
    const bc = path.join(proj, "scripts", "dispatch", "beta-consult.js");
    if (fs.existsSync(bc)) {
      const r = run(process.execPath, [bc, "--boundary", "journal-test", "--claims", "a claim", "--dry-run"]);
      ran.push(`beta-consult: exit ${r.status}`);
    } else {
      ran.push("beta-consult: not in the install");
    }
    const st = run("git", ["status", "--porcelain", "--untracked-files=all"]);
    const dirty = (st.stdout || "").split(/\r?\n/).filter(Boolean);
    assert.deepStrictEqual(dirty, [], `journal files git would commit (writers: ${ran.join("; ")}):\n${dirty.join("\n")}`);
    assert.ok(fs.existsSync(path.join(proj, ".claude", "project", "events")), "no event log was written; the writers did not run");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
