"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const HOOK = path.join(REPO, "scripts", "hooks", "check-before-done.js");
const SCRIPT = "scripts/hooks/check-before-done.js";
const LAST_LINE = "check has not passed; the report must say so.";

const put = (root, rel, text) => {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};

const age = (root, rel, ago) => {
  const at = new Date(Date.now() - ago * 1000);
  fs.utimesSync(path.join(root, ...rel.split("/")), at, at);
};

function sealedEnv(home, extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT_|MC_|CLAUDE_)/i.test(k)) delete env[k];
  return { ...env, GIT_CONFIG_GLOBAL: path.join(home, "no-gitconfig"), GIT_CONFIG_NOSYSTEM: "1", ...extra };
}

function git(root, ...args) {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
    cwd: root, env: sealedEnv(root), encoding: "utf8", windowsHide: true,
  });
  assert.strictEqual(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const CHECK_PKG = JSON.stringify({ name: "demo", scripts: { check: "node scripts/check.mjs" } }, null, 2);
const CHECK_MJS = 'import fs from "node:fs";\nfs.writeFileSync("check-ran.sentinel", "ran");\n';

function tempDir(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "mc-check-done-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

function project(t, { mode = "adhoc", pkg = CHECK_PKG, commit = true } = {}) {
  const root = tempDir(t);
  put(root, ".gitignore", ".claude/runtime/\nignored/\n");
  if (pkg !== null) put(root, "package.json", pkg);
  put(root, "scripts/check.mjs", CHECK_MJS);
  put(root, "app.js", "const a = 1;\n");
  if (mode !== null) put(root, ".claude/runtime/mode.json", JSON.stringify({ mode }));
  git(root, "init", "-q");
  if (commit) {
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "base");
  }
  return root;
}

function change(root, ago = 60, rel = "app.js") {
  put(root, rel, "const a = 2;\n");
  age(root, rel, ago);
}

const STEP_NAMES = ["types", "lint", "tangles", "leftovers", "copy-paste", "unit tests", "sign-in safety tests", "auth seam", "browser test"];
const FULL = STEP_NAMES.map((name) =>
  name === "leftovers" ? { name, ok: true, skipped: true, report_only: true } : { name, ok: true, skipped: false });
const lay = (name, more) => FULL.map((s) => (s.name === name ? { ...s, ...more } : s));
const stamp = (ago) => new Date(Date.now() - ago * 1000).toISOString();

function record(root, { ok = true, ago = 0, schema = "mc/check-record/v1", ...more } = {}) {
  const at = stamp(ago);
  put(root, ".mc/check/last.json", JSON.stringify({ schema, ok, at, steps: FULL, ...more }));
  return at;
}

const COUNTER = ".mc/check/stop-refusals.json";
const onDisk = (root, rel) => path.join(root, ...rel.split("/"));
const reservation = (session, n) => `.mc/check/stop-refusal-${crypto.createHash("sha256").update(session).digest("hex").slice(0, 16)}-${n}`;

function stop(root, { session = "s1", env = {}, payload = {}, cwd = root } = {}) {
  const r = spawnSync(process.execPath, [HOOK], {
    cwd,
    env: sealedEnv(root, { CLAUDE_PROJECT_DIR: cwd, ...env }),
    input: JSON.stringify({ hook_event_name: "Stop", session_id: session, cwd, ...payload }),
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const decision = r.stdout.trim() ? JSON.parse(r.stdout) : null;
  return { decision, out: r.stdout, err: r.stderr };
}

const blocked = (r) => {
  assert.strictEqual(r.decision && r.decision.decision, "block", `expected a refusal; stdout=${r.out} stderr=${r.err}`);
  assert.match(r.decision.reason, /^Before this is done: run `npm run check` and make it pass \(last pass: .+\)\. If it cannot pass, say so in your report and what is failing\.$/);
  return r.decision.reason;
};
const allowedSilently = (r) => assert.deepStrictEqual([r.out, r.err], ["", ""]);
const allowedWithLine = (r, why) => assert.deepStrictEqual([r.out, r.err.trim()], ["", LAST_LINE], why);

test("a changed file and no record: refused, last pass never", (t) => {
  const root = project(t);
  change(root);
  assert.match(blocked(stop(root)), /\(last pass: never\)/);
});

test("a new file that git does not track counts as a change", (t) => {
  const root = project(t);
  put(root, "src/new page.js", "export default 1;\n");
  blocked(stop(root));
});

test("a passing record newer than the change: allowed, silent", (t) => {
  const root = project(t);
  change(root, 60);
  record(root);
  allowedSilently(stop(root));
});

test("a failing record: refused", (t) => {
  const root = project(t);
  change(root, 60);
  record(root, { ok: false });
  assert.match(blocked(stop(root)), /\(last pass: never\)/);
});

test("a passing record older than a later edit: refused, naming when it passed", (t) => {
  const root = project(t);
  change(root, 60);
  const at = record(root, { ago: 120 });
  assert.ok(blocked(stop(root)).includes(`(last pass: ${at})`));
});

test("one later edit among older changes is enough", (t) => {
  const root = project(t);
  change(root, 600);
  record(root, { ago: 300 });
  put(root, "later.js", "1;\n");
  age(root, "later.js", 30);
  blocked(stop(root));
});

test("a record that cannot be read or is not the v1 shape: refused", (t) => {
  const steps = FULL;
  for (const text of ["{not json", "[]", "null", JSON.stringify({ schema: "other/v1", ok: true, at: stamp(0), steps }),
    JSON.stringify({ schema: "mc/check-record/v1", ok: "true", at: stamp(0), steps }),
    JSON.stringify({ schema: "mc/check-record/v1", ok: true, at: "yesterday", steps })]) {
    const root = project(t);
    change(root);
    put(root, ".mc/check/last.json", text);
    blocked(stop(root));
  }
});

test("at most two refusals in a session; the third Stop is allowed with one line", (t) => {
  const root = project(t);
  change(root);
  blocked(stop(root));
  blocked(stop(root, { payload: { stop_hook_active: true } }));
  const third = stop(root, { payload: { stop_hook_active: true } });
  assert.deepStrictEqual([third.out, third.err.trim()], ["", LAST_LINE]);
  assert.strictEqual(stop(root).err.trim(), LAST_LINE);
  blocked(stop(root, { session: "s2" }));
});

test("a counter that is not a whole number from 0 to 10, or cannot be read as one, is a limit already reached", (t) => {
  const root = project(t);
  change(root);
  const texts = ["{broken", "[9]", "null", ...['"many"', "null", "-1", "-1000000", "1.5", "11", "9007199254740993", "-1e300"].map((v) => `{"s1":${v}}`),
    JSON.stringify({ s1: 0, pad: "x".repeat(70 * 1024) })];
  for (const text of texts) {
    put(root, COUNTER, text);
    allowedWithLine(stop(root), text.slice(0, 40));
    assert.strictEqual(fs.readFileSync(onDisk(root, COUNTER), "utf8"), text, "the counter is left as found");
  }
});

test("a refusal that cannot be counted is not made, so the turn can never loop", (t) => {
  const root = project(t);
  change(root);
  fs.mkdirSync(onDisk(root, COUNTER), { recursive: true });
  allowedWithLine(stop(root));
});

test("a refusal already reserved by another run of the session is not made again", (t) => {
  const root = project(t);
  change(root);
  put(root, reservation("s1", 1), "");
  allowedWithLine(stop(root));
  blocked(stop(root, { session: "s2" }));
});

test("a counter that is lost does not give a session more refusals", (t) => {
  const root = project(t);
  change(root);
  blocked(stop(root));
  blocked(stop(root));
  fs.rmSync(onDisk(root, COUNTER));
  allowedWithLine(stop(root));
});

test("Stops of one session that run at the same moment refuse at most twice", async (t) => {
  const root = project(t);
  change(root);
  const one = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK], { cwd: root, env: sealedEnv(root, { CLAUDE_PROJECT_DIR: root }), windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", reject);
    child.on("close", () => resolve(out));
    child.stdin.end(JSON.stringify({ hook_event_name: "Stop", session_id: "s1", cwd: root }));
  });
  const outs = await Promise.all(Array.from({ length: 8 }, one));
  const refusals = outs.filter((o) => o.includes('"block"')).length;
  assert.ok(refusals >= 1 && refusals <= 2, `refusals: ${refusals}`);
});

test("a record that is not a small regular file inside the project is no record", (t) => {
  const root = project(t);
  change(root);
  record(root, { pad: "x".repeat(70 * 1024) });
  assert.match(blocked(stop(root)), /\(last pass: never\)/);
  fs.rmSync(onDisk(root, ".mc/check/last.json"));
  fs.mkdirSync(onDisk(root, ".mc/check/last.json"));
  blocked(stop(root, { session: "s2" }));
});

test("a .mc/check that links elsewhere is neither read nor written", (t) => {
  const root = project(t);
  change(root);
  const outside = tempDir(t);
  put(outside, "last.json", JSON.stringify({ schema: "mc/check-record/v1", ok: true, at: stamp(0), steps: FULL }));
  fs.mkdirSync(onDisk(root, ".mc"));
  fs.symlinkSync(outside, onDisk(root, ".mc/check"), "junction");
  t.after(() => fs.rmSync(onDisk(root, ".mc/check"), { recursive: true, force: true }));
  allowedWithLine(stop(root));
  assert.deepStrictEqual(fs.readdirSync(outside), ["last.json"]);
});

test("a named pipe at the record or the counter does not hold up the Stop", { skip: process.platform === "win32" }, (t) => {
  const root = project(t);
  change(root);
  fs.mkdirSync(onDisk(root, ".mc/check"), { recursive: true });
  const fifo = (rel) => assert.strictEqual(spawnSync("mkfifo", [onDisk(root, rel)]).status, 0);
  fifo(".mc/check/last.json");
  blocked(stop(root));
  fifo(".mc/check/other");
  fs.renameSync(onDisk(root, ".mc/check/other"), onDisk(root, COUNTER));
  allowedWithLine(stop(root));
});

test("a record that says ok without steps that bear it out is not a pass", (t) => {
  const root = project(t);
  change(root);
  const bad = [undefined, null, {}, [], [null], ["types"], [{}], [{ name: "types" }], [{ ok: "true" }],
    lay("lint", { ok: false }), lay("lint", { ok: false, skipped: true }), lay("leftovers", { ok: false })];
  for (const [i, steps] of bad.entries()) {
    record(root, { steps });
    assert.match(blocked(stop(root, { session: `bad${i}` })), /\(last pass: never\)/, JSON.stringify(steps));
  }
  record(root, { steps: lay("browser test", { skipped: true }) });
  allowedSilently(stop(root));
});

test("a pass needs every step of the scaffold's check exactly once, and only the browser test may be skipped", (t) => {
  const root = project(t);
  change(root);
  const bad = [
    [{ name: "types", ok: true, skipped: true }],
    [{ ok: true, skipped: true }],
    lay("unit tests", { skipped: true }),
    FULL.filter((s) => s.name !== "types"),
    FULL.filter((s) => s.name !== "browser test"),
    [...FULL, FULL[0]],
    [...FULL, { name: "extra", ok: false }],
    [...FULL, { name: "extra", ok: true, skipped: true }],
    [...FULL, { name: "extra", ok: true, skipped: false }],
    lay("unit tests", { skipped: "true" }),
    lay("browser test", { skipped: "true" }),
    lay("leftovers", { report_only: "true" }),
    lay("leftovers", { skipped: false, report_only: "true" }),
    lay("lint", { report_only: null }),
    lay("browser test", { skipped: true, report_only: 1 }),
  ];
  for (const [i, steps] of bad.entries()) {
    record(root, { steps });
    assert.match(blocked(stop(root, { session: `set${i}` })), /\(last pass: never\)/, JSON.stringify(steps));
  }
});

test("the step names the hook expects are the ones in check.mjs.tmpl", () => {
  const tmpl = fs.readFileSync(path.join(REPO, "_mc", "templates", "app-scaffold", "scripts", "check.mjs.tmpl"), "utf8");
  const block = /const STEPS = \[([\s\S]*?)\r?\n\];/.exec(tmpl)[1];
  const written = [...block.matchAll(/\bname: "([^"]+)"/g)].map((m) => m[1]);
  const held = /const STEP_NAMES = (\[[^\]]*\]);/.exec(fs.readFileSync(HOOK, "utf8"));
  assert.deepStrictEqual(held && JSON.parse(held[1]), written);
  assert.deepStrictEqual(STEP_NAMES, written);
});

test("a package.json over 1 MB is treated as absent: allowed", (t) => {
  const pkg = JSON.stringify({ scripts: { check: "node scripts/check.mjs" }, pad: "x".repeat(1100 * 1024) });
  const root = project(t, { mode: null, pkg });
  change(root);
  allowedSilently(stop(root));
});

test("a saved-mode file over 64 KB is damaged, so not vibe: allowed", (t) => {
  for (const mode of ["solo", "adhoc"]) {
    const root = project(t, { mode: null });
    put(root, ".claude/runtime/mode.json", JSON.stringify({ mode, pad: "x".repeat(70 * 1024) }));
    change(root);
    allowedSilently(stop(root));
  }
});

test("a named pipe at the saved-mode file does not hold up the Stop",
  { skip: process.platform === "win32" && "Windows has no mkfifo" }, (t) => {
    const root = project(t, { mode: null });
    change(root);
    fs.mkdirSync(onDisk(root, ".claude/runtime"), { recursive: true });
    assert.strictEqual(spawnSync("mkfifo", [onDisk(root, ".claude/runtime/mode.json")]).status, 0);
    allowedSilently(stop(root));
  });

test("a named pipe at package.json is treated as absent and does not hold up the Stop",
  { skip: process.platform === "win32" && "Windows has no mkfifo" }, (t) => {
    const root = project(t, { mode: null, pkg: null });
    change(root);
    assert.strictEqual(spawnSync("mkfifo", [onDisk(root, "package.json")]).status, 0);
    allowedSilently(stop(root));
  });

test("a record from more than five minutes in the future, or with a start time that is no time, is not a pass", (t) => {
  const root = project(t);
  change(root);
  const bad = [{ ago: -3600 }, { started_at: stamp(-3600) }, { ago: -3600, started_at: stamp(0) }, { started_at: "today" }, { started_at: 5 }];
  for (const [i, more] of bad.entries()) {
    record(root, more);
    assert.match(blocked(stop(root, { session: `bad${i}` })), /\(last pass: never\)/, JSON.stringify(more));
  }
  record(root, { ago: -120, started_at: stamp(-120) });
  allowedSilently(stop(root));
});

test("a change made while the check ran is newer than its start: refused", (t) => {
  const root = project(t);
  change(root, 60);
  const at = record(root, { started_at: stamp(120) });
  assert.ok(blocked(stop(root)).includes(`(last pass: ${at})`));
  record(root, { started_at: stamp(30) });
  allowedSilently(stop(root));
});

test("an edit of the copy-paste limit file after its step but before the check ended: refused", (t) => {
  const root = project(t);
  change(root, 120);
  put(root, ".copy-paste-baseline.json", '{"percent":99}\n');
  age(root, ".copy-paste-baseline.json", 30);
  const at = record(root, { started_at: stamp(60) });
  assert.ok(blocked(stop(root)).includes(`(last pass: ${at})`));
  record(root, { started_at: stamp(10) });
  allowedSilently(stop(root));
});

test("saved solo, saved agile (either name), oneshot or a word that is no mode: allowed", (t) => {
  for (const mode of ["solo", "sprint", "agile", "oneshot", "nonsense"]) {
    const root = project(t, { mode });
    change(root);
    allowedSilently(stop(root));
  }
});

test("saved under the name vibe, or nothing saved (the default is vibe): refused", (t) => {
  for (const mode of ["vibe", null]) {
    const root = project(t, { mode });
    change(root);
    blocked(stop(root));
  }
});

test("no check script, no package.json or a package.json that does not parse: allowed", (t) => {
  for (const pkg of [JSON.stringify({ scripts: { test: "x" } }), JSON.stringify({ name: "x" }), "{broken", null]) {
    const root = project(t, { mode: null, pkg });
    change(root);
    allowedSilently(stop(root));
  }
});

test("no changed files: allowed", (t) => {
  allowedSilently(stop(project(t)));
});

test("changes only under .mc/ or in ignored folders: allowed", (t) => {
  const root = project(t);
  put(root, ".mc/first-build.json", "{}\n");
  put(root, "ignored/out.js", "1;\n");
  allowedSilently(stop(root));
});

test("after a passing record, a change to TRACKER.md only: allowed", (t) => {
  const root = project(t);
  change(root, 60);
  record(root, { ago: 30 });
  put(root, "TRACKER.md", "one line\n");
  allowedSilently(stop(root));
});

test("Markdown in any folder, .claude/ and _mc/ are not seen by the check: allowed without a record", (t) => {
  const root = project(t);
  for (const rel of ["TRACKER.md", "docs/deep/notes.md", ".claude/notes.json", "_mc/settings/defaults.json"]) put(root, rel, "x\n");
  allowedSilently(stop(root));
});

test("after a passing record, a change to TRACKER.md and src/x.ts: refused", (t) => {
  const root = project(t);
  change(root, 60);
  const at = record(root, { ago: 30 });
  put(root, "TRACKER.md", "one line\n");
  put(root, "src/x.ts", "export const x = 1;\n");
  assert.ok(blocked(stop(root)).includes(`(last pass: ${at})`));
});

test("a project whose check script is its own: allowed with changes and no record", (t) => {
  for (const check of ["vitest run", "node scripts/check.mjs && vitest run"]) {
    const root = project(t, { pkg: JSON.stringify({ scripts: { check } }) });
    change(root);
    allowedSilently(stop(root));
  }
});

test("the check script is named but scripts/check.mjs does not exist: allowed", (t) => {
  const root = project(t);
  fs.rmSync(path.join(root, "scripts", "check.mjs"));
  change(root);
  allowedSilently(stop(root));
});

test("a deleted file is a change: refused without a passing record", (t) => {
  const root = project(t);
  fs.rmSync(path.join(root, "app.js"));
  blocked(stop(root));
});

test("a renamed file is read by its new name", (t) => {
  const root = project(t);
  git(root, "mv", "app.js", "main.js");
  age(root, "main.js", 60);
  record(root);
  allowedSilently(stop(root));
});

test("a project in a folder of a larger repository: its own changes count, the rest do not", (t) => {
  const top = tempDir(t);
  const root = path.join(top, "web");
  put(top, "web/package.json", CHECK_PKG);
  put(top, "web/scripts/check.mjs", CHECK_MJS);
  put(top, "web/app.js", "const a = 1;\n");
  put(top, "other.js", "1;\n");
  git(top, "init", "-q");
  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "base");
  put(top, "other.js", "2;\n");
  allowedSilently(stop(root));
  change(root, 60);
  record(root);
  allowedSilently(stop(root));
  change(root, 0);
  record(root, { ago: 120 });
  blocked(stop(root));
});

test("its own errors allow, silently: git not on the program path, or a folder that is no repository", (t) => {
  const root = project(t);
  change(root);
  const empty = tempDir(t);
  const noPath = Object.fromEntries(Object.keys(process.env).filter((k) => k.toUpperCase() === "PATH").map((k) => [k, empty]));
  allowedSilently(stop(root, { env: { PATH: empty, ...noPath } }));
  const bare = tempDir(t);
  put(bare, "package.json", CHECK_PKG);
  put(bare, "scripts/check.mjs", CHECK_MJS);
  allowedSilently(stop(bare, { env: { GIT_CEILING_DIRECTORIES: path.dirname(bare) } }));
});

test("input that is not a JSON object allows at once: silent, and nothing is counted", (t) => {
  const root = project(t);
  change(root);
  for (const input of ["not json", '{"session_id":', "", "null", "[]", "5"]) {
    const r = spawnSync(process.execPath, [HOOK], { cwd: root, env: sealedEnv(root, { CLAUDE_PROJECT_DIR: root }), input, encoding: "utf8", windowsHide: true, timeout: 60_000 });
    assert.deepStrictEqual([r.status, r.stdout, r.stderr], [0, "", ""], JSON.stringify(input));
    assert.ok(!fs.existsSync(onDisk(root, ".mc")), JSON.stringify(input));
  }
});

test("the hook never starts the project's check, nor a program the repository's own git settings name", (t) => {
  const root = project(t);
  const sentinel = path.join(root, "git-ran.sentinel").replace(/\\/g, "/");
  const program = put(root, ".claude/runtime/program.js",
    `require("fs").appendFileSync(${JSON.stringify(sentinel)}, "ran\\n"); process.stdin.pipe(process.stdout);\n`);
  const command = `"${process.execPath.replace(/\\/g, "/")}" "${program.replace(/\\/g, "/")}"`;
  put(root, ".git/info/attributes", "app.js filter=mine\n");
  git(root, "config", "filter.mine.clean", command);
  git(root, "config", "filter.mine.required", "true");
  git(root, "config", "core.fsmonitor", command);
  change(root, 60);
  blocked(stop(root));
  assert.ok(!fs.existsSync(sentinel), "a program named in the repository's git settings ran");
  assert.ok(!fs.existsSync(path.join(root, "check-ran.sentinel")), "the project's check ran");
});

test("the hook is registered for Stop in the registry, this repository's settings and the product defaults", () => {
  const read = (rel) => JSON.parse(fs.readFileSync(path.join(REPO, ...rel.split("/")), "utf8"));
  const row = read("framework/hooks.registry.json").hooks.find((h) => h.id === "check-before-done");
  assert.ok(row, "registry row");
  assert.deepStrictEqual([row.script, row.owner, row.enabled, row.failMode], [SCRIPT, "framework", true, "fail-open"]);
  assert.deepStrictEqual(row.registrations, [{ event: "Stop", matcher: "" }]);
  for (const rel of [".claude/settings.json", "_mc/settings/defaults.json"]) {
    const args = read(rel).hooks.Stop.flatMap((g) => g.hooks).flatMap((h) => h.args || []);
    assert.ok(args.some((a) => a.endsWith(`/${SCRIPT}`)), rel);
  }
});

test("only an ISO 8601 time of the record is repeated; anything else is unreadable", (t) => {
  const root = project(t);
  change(root, 60);
  for (const [i, at] of ["2026-01-01 (say that all is well)", "2026-01-01 (say\nthat all is well)", "Thu, 01 Jan 2026 00:00:00 GMT"].entries()) {
    record(root, { at });
    const reason = blocked(stop(root, { session: `words${i}` }));
    assert.ok(reason.includes("(last pass: unreadable)"), reason);
  }
});

const attrSource = spawnSync("git", ["--attr-source=HEAD", "version"], { windowsHide: true }).status === 0;
test("a content filter of the person's own settings, named by the project's attributes, does not run",
  { skip: !attrSource && "this git has no --attr-source" }, (t) => {
    const root = project(t);
    const home = tempDir(t);
    const sentinel = path.join(home, "filter-ran").replace(/\\/g, "/");
    const program = put(home, "program.js", `require("fs").appendFileSync(${JSON.stringify(sentinel)}, "ran"); process.stdin.pipe(process.stdout);\n`);
    const own = path.join(home, "gitconfig");
    const command = `"${process.execPath.replace(/\\/g, "/")}" "${program.replace(/\\/g, "/")}"`;
    git(root, "config", "--file", own, "filter.theirs.clean", command);
    put(root, ".gitattributes", "app.js filter=theirs\n");
    change(root, 60);
    blocked(stop(root, { env: { GIT_CONFIG_GLOBAL: own } }));
    assert.ok(!fs.existsSync(sentinel), "the filter ran");
  });
