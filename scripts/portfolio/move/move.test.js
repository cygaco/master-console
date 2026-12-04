"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const mcEnv = require("../../hooks/lib/mc-env");
const tp = require("./test-places");
const { fwd } = require("./paths");
const move = require("../move");
const backup = require("../move-backup");
const H = require("./host");

const guard = tp.leakGuard();
const iso = tp.isolate("mv-cli-");
test.after(() => { iso.restore(); guard.check(); });

const WIN = { skip: process.platform !== "win32" && "the move is proven on Windows only" };
const root = fs.realpathSync.native(iso.root);
const records = path.join(root, "records");
const noProcs = () => ({ names: [] });
let n = 0;

const LOCAL_GH = /\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i;
const localRepo = (u) => {
  const m = LOCAL_GH.exec(fwd(String(u)));
  return m ? { owner: m[1], repo: m[2] } : H.parseGithub(u);
};
const testHost = {
  ...H,
  parseGithub: localRepo,
  canonicalUrl: (u) => (localRepo(u) ? "https://github.com/o/r.git" : null),
  visibilityDetail: (u, o) => H.visibilityDetail("https://github.com/o/r.git", o),
  visibility: (u, o) => H.visibility("https://github.com/o/r.git", o),
  triggers: (u, d, o) => H.triggers("https://github.com/o/r.git", d, o),
};
function build() {
  const parent = path.join(root, `work-${++n}`);
  fs.mkdirSync(path.join(iso.dirs.home, "AppData", "Roaming"), { recursive: true });
  const from = tp.makeRepo(path.join(parent, "proj"));
  const bare = tp.makeBare(path.join(parent, "github.com", "o", "r.git"));
  tp.g(from, "remote", "add", "origin", fwd(bare));
  tp.g(from, "push", "-q", "-u", "origin", "main");
  tp.g(from, "branch", "only-here");
  return { from, to: path.join(parent, "moved"), bare, parent };
}

function fakeGh({ visibility = "PRIVATE", deployments = [1, 2, 3], fail = false } = {}) {
  const calls = [];
  const gh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (fail) return { status: -1, stdout: "", stderr: "", error: Object.assign(new Error("none"), { code: "ENOENT" }) };
    if (args[0] === "repo") return { status: 0, stdout: JSON.stringify({ nameWithOwner: "o/r", url: "https://github.com/o/r", visibility }), stderr: "", error: null };
    return { status: 0, stdout: deployments.join("\n") + "\n", stderr: "", error: null };
  };
  gh.calls = calls;
  return gh;
}

const flags = () => ["--records", records];
const dry = (w, ghRun) => move.run([w.from, w.to, ...flags()], { processes: noProcs, ghRun, hostApi: testHost });
const planOf = (r) => (r.out.join("\n").match(/^Plan id: ([0-9a-f]{64})$/m) || [])[1];
const REMOVAL = /worktree\s+(remove|prune)|Remove-Item|\b(rm|rmdir|del)\s+[-"'A-Za-z/\\:]/i;
const text = (r) => {
  const t = r.out.join("\n");
  assert.ok(!REMOVAL.test(t), "a printed line aims a removal at a work folder");
  return t;
};

test("the list says private first and names what a push would set off", WIN, () => {
  const w = build();
  const gh = fakeGh({ deployments: [11, 12, 13, 14] });
  const r = dry(w, gh);
  assert.strictEqual(r.code, 0, text(r));
  assert.match(text(r), /The GitHub copy is private\./);
  assert.match(text(r), /An ordinary push to GitHub could set off deployments \(recorded so far: 4\) and workflows that run on a push \(none\)\./);
  assert.ok(gh.calls.length >= 2, "the host was asked");
  assert.ok(gh.calls.every((c) => c[0] === "gh" && Array.isArray(c)), "every call is an argument array");
  assert.ok(!/git\s+push/i.test(text(r)), "no raw push line");
});

test("a repository that is not private, or that gh cannot answer for, gets no backup offer", WIN, () => {
  const w = build();
  for (const gh of [fakeGh({ visibility: "PUBLIC" }), fakeGh({ fail: true })]) {
    const r = dry(w, gh);
    assert.strictEqual(r.code, 0, text(r));
    assert.doesNotMatch(text(r), /Offer: Copy the work/);
    assert.doesNotMatch(text(r), /move-backup\.js/);
    assert.match(text(r), /No backup copy is offered/);
  }
});

test("the plan id does not change between the dry run and the apply when only the deployment count moved", WIN, () => {
  const w = build();
  const first = dry(w, fakeGh({ deployments: [1, 2, 3] }));
  const id = planOf(first);
  assert.ok(id, text(first));
  assert.strictEqual(planOf(dry(w, fakeGh({ deployments: [1, 2, 3, 4, 5, 6, 7] }))), id, "a new deployment count changes nothing");
  assert.notStrictEqual(planOf(dry(w, fakeGh({ visibility: "PUBLIC" }))), id, "a change of privacy does");
  const apply = move.run([w.from, w.to, "--apply", "--plan", id, ...flags()], { processes: noProcs, ghRun: fakeGh({ deployments: [9] }), hostApi: testHost });
  assert.strictEqual(apply.code, 0, text(apply));
  assert.ok(fs.existsSync(w.to) && !fs.existsSync(w.from));
  const undo = move.run(["--undo", w.from, w.to, ...flags()], { processes: noProcs });
  assert.strictEqual(undo.code, 0, text(undo));
  assert.ok(fs.existsSync(w.from) && !fs.existsSync(w.to));
});

test("the backup offer names the exact backup dry-run line, and that line is accepted and agrees on the project", WIN, () => {
  const w = build();
  const gh = fakeGh();
  const r = dry(w, gh);
  assert.match(text(r), /Offer: Copy the work that exists only here into a private backup area/);
  const line = r.out.find((l) => /move-backup\.js/.test(l));
  assert.ok(line, text(r));
  assert.ok(line.startsWith(`node "${fwd(path.resolve(__dirname, "..", "move-backup.js"))}" "`), line);
  const argv = [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]).slice(1);
  assert.deepStrictEqual(argv, [fwd(w.from)], "the project is named by its folder");
  assert.ok(!/--apply/.test(line), "it is the dry run");
  const b = backup.run(argv, { ghRun: gh, host: testHost });
  assert.strictEqual(b.code, 0, b.out.join("\n"));
  assert.match(b.out.join("\n"), /^Plan id: [0-9a-f]{16}$/m);
  assert.match(b.out.join("\n"), /Would copy 2 branches/);
});

test("a remote rewritten elsewhere gets no offer in the plan, and the backup refuses the same project", WIN, () => {
  const w = build();
  const other = tp.makeBare(path.join(w.parent, "github.com", "o", "elsewhere.git"));
  tp.g(w.from, "config", `url.${fwd(other)}.insteadOf`, fwd(w.bare));
  const gh = fakeGh();
  const r = dry(w, gh);
  assert.doesNotMatch(text(r), /Offer: Copy the work/);
  assert.doesNotMatch(text(r), /move-backup\.js/);
  assert.match(text(r), /No backup copy is offered/);
  const b = backup.run([fwd(w.from)], { ghRun: gh, host: testHost });
  assert.strictEqual(b.code, 1, b.out.join("\n"));
  assert.match(b.out.join("\n"), /rewrite setting|different repository|more than one/);
  assert.doesNotMatch(b.out.join("\n"), /Plan id/);
  assert.strictEqual(tp.g(other, "for-each-ref", "refs/backup"), "");
});

test("a project path holding a dollar sign, a backtick or a double quote is refused before anything is read", WIN, () => {
  for (const bad of ["$x", "`x", 'x"y']) {
    for (const argv of [[path.join(root, bad), path.join(root, "to"), ...flags()], [path.join(root, "from"), path.join(root, bad), ...flags()], ["--undo", path.join(root, bad), path.join(root, "to"), ...flags()]]) {
      const r = move.run(argv, { processes: () => { throw new Error("must not look"); }, ghRun: () => { throw new Error("must not ask"); } });
      assert.strictEqual(r.code, 1, argv.join(" "));
      assert.strictEqual(r.out.length, 1);
      assert.match(r.out[0], /dollar sign, a backtick or a double quote/);
    }
  }
});

test("a registered project whose folder holds a dollar sign is refused with the plain line before anything is read", WIN, () => {
  const parent = path.join(root, `work-${++n}`);
  const folder = path.join(parent, "a$b");
  fs.mkdirSync(folder, { recursive: true });
  const regFile = mcEnv.readEnv("PORTFOLIO_REGISTRY");
  fs.mkdirSync(path.dirname(regFile), { recursive: true });
  fs.writeFileSync(regFile, JSON.stringify({ products: { dollar: { repo_path: fwd(folder) } } }));
  try {
    const r = move.run(["dollar", path.join(parent, "moved"), ...flags()], { processes: () => { throw new Error("must not look"); }, ghRun: () => { throw new Error("must not ask"); } });
    assert.strictEqual(r.code, 1, text(r));
    assert.strictEqual(r.out.length, 1);
    assert.match(r.out[0], /dollar sign, a backtick or a double quote/);
    const r2 = move.run([fwd(path.join(parent, "x")), path.join(parent, "mo$ved"), ...flags()], {});
    assert.strictEqual(r2.code, 1);
  } finally {
    fs.rmSync(regFile, { force: true });
  }
});

test("with two remotes the plan offers a backup only when the backup would accept, and both pick the same remote", WIN, () => {
  const w = build();
  const second = tp.makeBare(path.join(w.parent, "github.com", "o", "second.git"));
  const elsewhere = tp.makeBare(path.join(w.parent, "github.com", "o", "elsewhere.git"));
  tp.g(w.from, "remote", "add", "second", fwd(second));
  tp.g(w.from, "config", "remote.origin.pushurl", fwd(elsewhere));
  const gh = fakeGh();
  const r = dry(w, gh);
  const offered = /Offer: Copy the work/.test(text(r));
  const b = backup.run([fwd(w.from)], { ghRun: gh, host: testHost });
  assert.strictEqual(b.code, 1, b.out.join("\n"));
  assert.strictEqual(offered, false, text(r));
  assert.doesNotMatch(text(r), /move-backup\.js/);
  assert.strictEqual(tp.g(elsewhere, "for-each-ref", "refs/backup"), "");
});

test("a backup whose every push is rejected says nothing was copied and makes no copied claim", WIN, () => {
  const w = build();
  tp.g(w.from, "branch", "odd@name");
  const hook = path.join(w.bare, "hooks", "pre-receive");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, "#!/bin/sh\necho rejected >&2\nexit 1\n", { mode: 0o755 });
  const gh = fakeGh();
  const d = backup.run([fwd(w.from)], { ghRun: gh, host: testHost, records });
  assert.strictEqual(d.code, 0, d.out.join("\n"));
  const id = (d.out.join("\n").match(/^Plan id: ([0-9a-f]{16})$/m) || [])[1];
  assert.ok(id, d.out.join("\n"));
  const b = backup.run([fwd(w.from), "--apply", "--plan", id], { ghRun: gh, host: testHost, records });
  const t = b.out.join("\n");
  assert.notStrictEqual(b.code, 0, t);
  assert.match(t, /Nothing was copied/);
  assert.doesNotMatch(t, /(branch|branches|stashes|items|names)\b[^\n]* (was|were) copied|are on GitHub under|Done:|To get something back/);
  assert.strictEqual(tp.g(w.bare, "for-each-ref", "refs/backup"), "");
});
