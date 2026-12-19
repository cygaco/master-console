"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { switchedOff, judgePictures, buildPicturePrompt } = require("./picture");

const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "pic-sw-")); TEMP.push(d); return d; };
const put = (root, rel, body) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };

test("a settings file that is there and cannot be read switches the call off", () => {
  const home = tmp();
  put(home, ".mc/settings.json", "{ not json");
  assert.match(switchedOff(tmp(), home), /your settings file could not be read/);
  const root = tmp();
  put(root, ".claude/manifest.json", "{ not json");
  assert.match(switchedOff(root, tmp()), /project's settings file could not be read/);
});

test("(uses a test seam) a presence check that fails for any reason but 'not found' gives no picture and says why", () => {
  const home = tmp();
  put(home, ".mc/settings.json", JSON.stringify({ pictureJudge: false }));
  for (const code of ["EACCES", "EPERM", "EIO", "ENOTDIR"]) {
    const io = { ...fs, statSync: () => { throw Object.assign(new Error("cannot tell"), { code }); } };
    assert.match(switchedOff(tmp(), home, io), /your settings file could not be read, so no picture is sent/, code);
  }
});

test("a settings file that does not exist leaves the call on by default", () => {
  assert.strictEqual(switchedOff(tmp(), tmp()), "");
  const io = { ...fs, statSync: () => { throw Object.assign(new Error("none"), { code: "ENOENT" }); } };
  assert.strictEqual(switchedOff(tmp(), tmp(), io), "");
});

test("the legacy settings folder is read in place", () => {
  const home = tmp();
  const legacy = require("../hooks/lib/mc-dirs").legacySegment(".mc");
  put(home, `${legacy}/settings.json`, JSON.stringify({ pictureJudge: false }));
  assert.match(switchedOff(tmp(), home), /switched off in your settings/);
});

test("a picture goes to the OpenAI tool on a reading call only", () => {
  const { buildProviderArgv } = require("../hooks/lib/providers");
  const file = path.join(os.tmpdir(), "shot.png");
  assert.strictEqual(buildProviderArgv("antigravity", "m", [], { role: "design-lead", images: [file] }).fail, true);
  assert.strictEqual(buildProviderArgv("openai", "m", [], { role: "backend-builder", images: [file] }).fail, true);
});

test("the whole argument list with two pictures passes the allow-list", () => {
  const { buildProviderArgv } = require("../hooks/lib/providers");
  const dir = tmp();
  const files = ["a.png", "b.png"].map((n) => { put(dir, n, "png"); return fs.realpathSync.native(path.join(dir, n)); });
  const built = buildProviderArgv("openai", "gpt-6.3-astra", ["-c", "model_reasoning_effort=high"], { role: "design-lead", images: files });
  const checked = require("../dispatch/safe-spawn").assertArgs("codex", built.argv);
  assert.strictEqual(checked.ok, true, checked.violations.join("; "));
});

test("the wrapper refuses a picture for any other provider before it calls anything", () => {
  const dir = tmp();
  put(dir, "p.txt", "look");
  put(dir, "shot.png", "png");
  const wrapper = path.join(__dirname, "..", "dispatch-agent.js");
  const res = require("node:child_process").spawnSync(process.execPath, [wrapper, "design-lead", path.join(dir, "p.txt"), "--provider", "claude", "--image", path.join(dir, "shot.png")], { encoding: "utf8", windowsHide: true, timeout: 60000 });
  assert.strictEqual(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /cannot take a picture/);
});

test("no runner or no screenshot: not judged, and nothing is written", async () => {
  const root = tmp();
  const none = await judgePictures({ root, records: ".mc/first-build", shots: [], runner: async () => assert.fail("called") });
  assert.match(none.line, /^not judged: no screenshot/);
  const noRunner = await judgePictures({ root, records: ".mc/first-build", shots: ["x.png"], runner: null });
  assert.match(noRunner.line, /^not judged: no runner/);
  assert.ok(!fs.existsSync(path.join(root, ".mc")));
});

test("the prompt asks for places to look and fences the direction as data", () => {
  const root = tmp();
  put(root, "_requirements/01-design-system/DIRECTION.md", "Direction: test\n");
  const p = buildPicturePrompt(root, "abc123");
  assert.match(p, /places to look/);
  assert.match(p, /--- BEGIN DIRECTION abc123 ---\nDirection: test\n--- END DIRECTION abc123 ---/);
});
