"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const ps = require("./providers-status");

const BASE = process.platform === "win32" ? "C:" : "";
const WORK = BASE + "/work";
const MINE = WORK + "/mine";
const OTHER_A = BASE + "/secret/other-project-alpha";
const OTHER_B = BASE + "/secret/other-project-beta";
const OTHER_FIELD = "PRIVATE-FIELD-VALUE-123";
const AGY_OK = "gemini-4-argon-high\tGemini 4 Argon (High)\n";

function fakeHome(projects) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ps-home-"));
  fs.writeFileSync(
    path.join(home, ".claude.json"),
    JSON.stringify({ userID: OTHER_FIELD, oauthAccount: { emailAddress: "x@example.invalid" }, projects }),
  );
  return home;
}

function tools(spec) {
  return {
    resolveTool: (id) => (spec[id] === "missing" ? { ok: false, reason: `tool '${id}' not found on PATH` } : { ok: true, path: `/fake/${id}`, kind: "native" }),
    exec: async (s) => spec[s.id] || { exit: null, stdout: "", stderr: "" },
  };
}

const CLAUDE_OK = { exit: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }), stderr: "" };
const CODEX_OK = { exit: 0, stdout: "", stderr: "Logged in using ChatGPT\n" };
const AGY_SIGNED = { exit: 0, stdout: AGY_OK, stderr: "" };

test("Claude only: Codex and Gemini are not installed, never asked", async () => {
  const home = fakeHome({});
  const asked = [];
  const t = tools({ claude: CLAUDE_OK, codex: "missing", agy: "missing" });
  const r = await ps.status({ ...t, exec: async (s) => (asked.push(s.id), t.exec(s)), home, root: "/p/mine", gitRoot: "/p/mine" });
  assert.deepStrictEqual(r.codex, { installed: false, signedIn: null });
  assert.deepStrictEqual(r.antigravity, { installed: false, signedIn: null });
  assert.strictEqual(r.claude.signedIn, true);
  assert.ok(!asked.includes("codex") && !asked.includes("agy"));
  const text = ps.render(r);
  assert.match(text, /Codex: not installed/);
  assert.match(text, /Gemini: not installed/);
  assert.match(text, /Claude Code: installed, signed in/);
});

test("all three signed in", async () => {
  const home = fakeHome({});
  const r = await ps.status({ ...tools({ claude: CLAUDE_OK, codex: CODEX_OK, agy: AGY_SIGNED }), home, root: "/p/mine", gitRoot: "/p/mine" });
  assert.match(ps.render(r), /Codex: installed, signed in/);
  assert.match(ps.render(r), /Gemini: installed, signed in/);
});

test("Claude Code missing", async () => {
  const home = fakeHome({});
  const r = await ps.status({ ...tools({ claude: "missing", codex: CODEX_OK, agy: AGY_SIGNED }), home, root: "/p/mine", gitRoot: "/p/mine" });
  assert.strictEqual(r.claude.installed, false);
  assert.match(ps.render(r), /Claude Code: not installed/);
  assert.ok(!/trusted/.test(ps.render(r)));
});

test("Codex says not logged in -> installed, not signed in", async () => {
  const home = fakeHome({});
  const r = await ps.status({
    ...tools({ claude: CLAUDE_OK, codex: { exit: 1, stdout: "", stderr: "Not logged in\n" }, agy: "missing" }),
    home, root: "/p/mine", gitRoot: "/p/mine",
  });
  assert.deepStrictEqual(r.codex, { installed: true, signedIn: false });
  assert.match(ps.render(r), /Codex: installed, not signed in/);
});

test("an unreadable answer stays unknown, never signed out", async () => {
  const home = fakeHome({});
  const r = await ps.status({
    ...tools({ claude: CLAUDE_OK, codex: { exit: null, stdout: "", stderr: "" }, agy: { exit: 1, stdout: "", stderr: "" } }),
    home, root: "/p/mine", gitRoot: "/p/mine",
  });
  assert.strictEqual(r.codex.signedIn, null);
  assert.strictEqual(r.antigravity.signedIn, null);
  assert.match(ps.render(r), /Codex: installed, sign-in could not be read/);
});

test("trust: this folder's flag only; two other projects and other fields never appear", async () => {
  const home = fakeHome({
    [OTHER_A]: { hasTrustDialogAccepted: true, secret: OTHER_FIELD },
    [OTHER_B]: { hasTrustDialogAccepted: false },
    [MINE]: { hasTrustDialogAccepted: true },
  });
  const r = await ps.status({ ...tools({ claude: CLAUDE_OK, codex: "missing", agy: "missing" }), home, root: MINE, gitRoot: MINE });
  assert.strictEqual(r.claude.folderTrusted, true);
  const both = JSON.stringify(r) + "\n" + ps.render(r);
  for (const leak of [OTHER_A, OTHER_B, "other-project", OTHER_FIELD, "example.invalid", "secret"]) {
    assert.ok(!both.includes(leak), `leaked: ${leak}`);
  }
  assert.match(ps.render(r), /Claude Code: this folder is trusted/);
});

test("trust: a folder with no entry is not trusted yet; a folder inside a trusted one is", () => {
  const home = fakeHome({ [OTHER_A]: { hasTrustDialogAccepted: true } });
  assert.strictEqual(ps.readFolderTrust({ home, root: MINE, gitRoot: MINE }), false);
  const home2 = fakeHome({ [WORK]: { hasTrustDialogAccepted: true } });
  assert.strictEqual(ps.readFolderTrust({ home: home2, root: MINE, gitRoot: MINE }), true);
});

test("trust: a missing or unreadable config is unknown", () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "ps-empty-"));
  assert.strictEqual(ps.readFolderTrust({ home: empty, root: "/p/x", gitRoot: "/p/x" }), null);
  fs.writeFileSync(path.join(empty, ".claude.json"), "{ not json");
  assert.strictEqual(ps.readFolderTrust({ home: empty, root: "/p/x", gitRoot: "/p/x" }), null);
});

test("it never writes the user config", async () => {
  const home = fakeHome({ [MINE]: { hasTrustDialogAccepted: true } });
  const f =path.join(home, ".claude.json");
  const before = fs.readFileSync(f);
  const mtime = fs.statSync(f).mtimeMs;
  await ps.status({ ...tools({ claude: CLAUDE_OK, codex: "missing", agy: "missing" }), home, root: MINE, gitRoot: MINE });
  assert.ok(before.equals(fs.readFileSync(f)));
  assert.strictEqual(fs.statSync(f).mtimeMs, mtime);
  assert.deepStrictEqual(fs.readdirSync(home), [".claude.json"]);
});

const { execFileSync } = require("child_process");
const BS = String.fromCharCode(92);
const EOL = String.fromCharCode(10);
const CR = String.fromCharCode(13);
function repo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ps-repo-"));
  execFileSync("git", ["init", "-q"], { cwd: d });
  fs.mkdirSync(path.join(d, path.dirname(ps.PREFS_REL)), { recursive: true });
  return d;
}
const git = (d, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@e.invalid", ...a], { cwd: d, stdio: "ignore" });
const rule = "/" + ps.PREFS_REL + EOL;

test("prefs check: ignored and untracked is ok", () => {
  const d = repo();
  fs.writeFileSync(path.join(d, ".gitignore"), rule);
  assert.strictEqual(ps.checkPrefsIgnored({ root: d }).ok, true);
});
test("prefs check: a tracked file is not ok", () => {
  const d = repo();
  fs.writeFileSync(path.join(d, ".gitignore"), rule);
  fs.writeFileSync(path.join(d, ps.PREFS_REL), "x" + EOL);
  git(d, "add", "-f", ps.PREFS_REL);
  git(d, "commit", "-q", "-m", "x");
  assert.strictEqual(ps.checkPrefsIgnored({ root: d }).ok, false);
});
test("prefs check: a nearer .gitignore that negates the rule is not ok", () => {
  const d = repo();
  fs.writeFileSync(path.join(d, ".gitignore"), rule);
  fs.writeFileSync(path.join(d, path.dirname(ps.PREFS_REL), ".gitignore"), "!my-preferences.md" + EOL);
  assert.strictEqual(ps.checkPrefsIgnored({ root: d }).ok, false);
});
test("prefs check: no ignore rule at all is not ok", () => {
  assert.strictEqual(ps.checkPrefsIgnored({ root: repo() }).ok, false);
});

test("trust key: backslash is a separator only on Windows", () => {
  assert.strictEqual(ps.keyOf("C:" + BS + "Work" + BS + "Mine" + BS, "win32"), "c:/work/mine");
  assert.strictEqual(ps.keyOf("/srv/proj/a" + BS + "b/", "linux"), "/srv/proj/a" + BS + "b");
});
test("trust key: git's toplevel keeps every character but its trailing newline", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ps-top-"));
  execFileSync("git", ["init", "-q"], { cwd: d });
  const got = ps.gitRootOf(d, {});
  assert.ok(!got.endsWith(EOL) && !got.endsWith(CR));
  let raw = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: d, encoding: "utf8" });
  if (raw.endsWith(EOL)) raw = raw.slice(0, -1);
  assert.strictEqual(got, path.resolve(raw));
});
