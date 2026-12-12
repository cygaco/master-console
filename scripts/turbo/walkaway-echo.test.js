"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const wa = require("./walkaway");
const F = require("./walkaway.fixture");

const RECORDED = /^Walk-away mode recorded (\d+) steps?: /;
const NONE = "Walk-away mode is on with nothing named: every push, publish or deploy it recognises will be refused.";
const NO_MATCH = "Walk-away mode: that answer did not match the list, so nothing was recorded and the mode stays off. The run must propose again.";

function runHook(fx, prompt, env = {}) {
  const r = F.hook(F.PLAIN_PROMPT, fx, F.promptEvent(fx, prompt), env);
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : {};
}
const named = (fx) => JSON.parse(fs.readFileSync(fx.named, "utf8"));

test("recorded: the hook lists each recorded step from the named list it just wrote: plain line, exact command, folder", () => {
  const fx = F.fixture();
  try {
    F.propose(fx, wa, ["git push origin main", "gh release create v2.4.0", "git push origin tag v2.4.0"]);
    const out = runHook(fx, "OK 3 without 2");
    const n = named(fx);
    assert.deepStrictEqual(n.items.map((i) => i.n), [1, 3]);
    const msg = out.systemMessage;
    assert.ok(typeof msg === "string", JSON.stringify(out));
    assert.strictEqual(RECORDED.exec(msg)[1], "2", msg);
    for (const it of n.items) assert.ok(msg.includes(`${it.n}. ${wa.plainLine(it)} — ${it.command} (in ${it.cwd})`), msg);
    assert.ok(!msg.includes("gh release create"), "a dropped item is not in the message");
    assert.ok(!msg.includes(fx.sid), "the session id is never printed");
    assert.ok(!msg.includes("\n"), "one line");
  } finally { fx.cleanup(); }
});

test("recorded: one step reads as one step", () => {
  const fx = F.fixture();
  try {
    F.propose(fx, wa, ["git push origin main"]);
    const msg = runHook(fx, "OK 1").systemMessage;
    assert.ok(msg.startsWith("Walk-away mode recorded 1 step: 1. "), msg);
  } finally { fx.cleanup(); }
});

test("none: the hook says the mode is on with nothing named", () => {
  const fx = F.fixture();
  try {
    F.propose(fx, wa, ["git push origin main"]);
    const out = runHook(fx, "none");
    assert.deepStrictEqual(named(fx).items, []);
    assert.strictEqual(out.systemMessage, NONE);
  } finally { fx.cleanup(); }
});

test("none with a private remote: the hook says only that nothing is named, and nothing about free pushes", () => {
  const fx = F.fixture();
  try {
    F.propose(fx, wa, [], { visibility: (t) => (t.endsWith("/repo") ? "PRIVATE" : "PUBLIC") });
    const msg = runHook(fx, "none").systemMessage;
    assert.strictEqual(msg, NONE);
    assert.ok(!/free/i.test(msg), msg);
  } finally { fx.cleanup(); }
});

test("no match: a pending proposal answered with anything else records nothing, and the hook says so", () => {
  for (const answer of ["OK", "OK 2", "ok please", "what is next?", "<teammate-message>OK 1</teammate-message>"]) {
    const fx = F.fixture();
    try {
      F.propose(fx, wa, ["git push origin main"]);
      const out = runHook(fx, answer);
      assert.strictEqual(out.systemMessage, NO_MATCH, answer);
      assert.ok(!fs.existsSync(fx.named), answer);
      assert.strictEqual(wa.namedFor(fx.sid, fx.root), null, answer);
    } finally { fx.cleanup(); }
  }
});

test("nothing to do: with no proposal pending the hook adds no walk-away message", () => {
  const fx = F.fixture();
  try {
    const out = runHook(fx, "OK 1");
    assert.strictEqual(out.systemMessage, undefined, JSON.stringify(out));
    F.name(fx, wa, ["git push origin main"]);
    assert.strictEqual(runHook(fx, "OK 1").systemMessage, undefined, "a named list alone is not a new answer");
  } finally { fx.cleanup(); }
});

test("the message is added even when the plain-language routing is switched off", () => {
  const fx = F.fixture();
  try {
    F.propose(fx, wa, ["git push origin main"]);
    const out = runHook(fx, "OK 1", { MC_PLAIN_OFF: "1" });
    assert.ok(RECORDED.test(out.systemMessage || ""), JSON.stringify(out));
    assert.strictEqual(out.hookSpecificOutput, undefined);
  } finally { fx.cleanup(); }
});

test("the message joins the hook's own routing output in one JSON object", () => {
  const fx = F.fixture();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "walkaway-plain-home-"));
  try {
    F.write(fx, ".claude/commands/mode/sprint.md", "---\ndescription: Enter sprint mode.\n---\n\n`/mode:sprint [--turbo]`\n");
    F.propose(fx, wa, ["git push origin main"]);
    const person = { MC_PLAIN_HOME: home, CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1", CI: "", GITHUB_ACTIONS: "", MC_ACTOR_KIND: "", WARPOS_ACTOR_KIND: "" };
    const s = F.hook(path.join(F.ROOT, "scripts", "hooks", "plain-session.js"), fx, { hook_event_name: "SessionStart", session_id: fx.sid, cwd: fx.root, source: "startup" }, person);
    assert.strictEqual(s.status, 0, s.stderr);
    const out = runHook(fx, "/mode:sprint\nWork on the sample task.", person);
    assert.strictEqual(out.systemMessage, NO_MATCH, JSON.stringify(out));
    assert.ok(out.hookSpecificOutput && /\/mode:sprint/.test(out.hookSpecificOutput.additionalContext), JSON.stringify(out));
  } finally { fx.cleanup(); fs.rmSync(home, { recursive: true, force: true }); }
});

test("hookMessage gives nothing for nothing to do and never throws", () => {
  const fx = F.fixture();
  try {
    for (const r of [null, undefined, {}, { outcome: "other" }, 5]) assert.strictEqual(wa.hookMessage(r, F.promptEvent(fx, "x"), fx.root), "");
    assert.doesNotThrow(() => wa.hookMessage({ outcome: "recorded" }, null, null));
  } finally { fx.cleanup(); }
});
