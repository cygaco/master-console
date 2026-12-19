"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const check = require("./check");

const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (p = "pic-") => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); TEMP.push(d); return d; };
const put = (root, rel, body = "x\n") => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };

function app({ sprint = false } = {}) {
  const root = tmp();
  put(root, "src/app/page.tsx", "export default function P() { return <main>Hi</main>; }\n");
  put(root, "_requirements/01-design-system/DIRECTION.md", "Direction: test\n\nEND OF DIRECTION\n");
  if (sprint) put(root, ".claude/project/sprint/active-sprints.yaml", "schema: mc/sprint/active-sprints/v1\nsprints:\n  - id: SP-PIC-1\n    status: planning\n");
  else put(root, ".mc/first-build.json", JSON.stringify({ startedAt: "s" }));
  return root;
}
function stubs(home) {
  const calls = [];
  const copies = [];
  const page = { setViewportSize: async () => {}, goto: async () => {}, screenshot: async () => Buffer.from("png"), evaluate: async () => ({ sidewaysScroll: false, clipped: [], widthUse: 1, contrast: [], loginWithoutSignup: false, smallTargets: 0 }), close: async () => {} };
  return {
    calls,
    copies,
    homeDir: home,
    server: async () => ({ url: "http://127.0.0.1:1", stop: async () => {} }),
    browserProvider: async () => ({ browser: { newPage: async () => page, close: async () => {} }, info: { kind: "playwright", fetched: false } }),
    readerRunner: async () => ({ status: 1, stdout: "" }),
    pictureRunner: async (argv) => {
      calls.push(argv);
      const at = argv.indexOf("--image");
      const img = at >= 0 ? String(argv[at + 1]) : "";
      copies.push({ img, there: fs.existsSync(img) && fs.readFileSync(img, "utf8") === "png" });
      return { status: 0, stdout: JSON.stringify({ ok: true, provider: "openai", model: "gpt-6.3-astra", output: "The header crowds the logo on phones.", usage: { input_tokens: 1200, output_tokens: 40 } }) };
    },
  };
}

for (const sprint of [false, true]) {
  const where = sprint ? "the sprint path" : "the first-build path";
  test(`default ON (${where}): one call to the design role with a screenshot and the direction, recorded as a model's opinion with its tokens`, async () => {
    const root = app({ sprint });
    const s = stubs(tmp("pic-home-"));
    const rec = await check.runCheck({ root, now: () => new Date(), ...(sprint ? { sprint: "SP-PIC-1" } : {}), ...s });
    assert.strictEqual(s.calls.length, 1, "one picture call");
    const argv = s.calls[0].map(String);
    assert.ok(argv.includes("design-lead"), `the design role: ${argv.join(" ")}`);
    assert.ok(!argv.some((a) => /security/i.test(a)), "never a security role");
    assert.ok(argv.includes("--image") && s.copies[0].there, "a screenshot the check took");
    assert.ok(path.relative(path.resolve(root), path.resolve(s.copies[0].img)).startsWith(".."), "the picture is a copy outside the project");
    const line = String(rec.pictureJudge && rec.pictureJudge.line);
    assert.match(line, /places to look \(a model's opinion\)/);
    assert.match(line, /1200/);
    assert.match(line, /40/);
    assert.doesNotMatch(line, /verdict|passed|approved/i);
  });
}

test("the person's own settings switch it off; a project file can switch it off but never on", async () => {
  const cases = [
    { label: "person off", user: { pictureJudge: false }, project: null, on: false },
    { label: "project off", user: null, project: { mc: { pictureJudge: false } }, on: false },
    { label: "project on, person off", user: { pictureJudge: false }, project: { mc: { pictureJudge: true } }, on: false },
    { label: "default", user: null, project: null, on: true },
  ];
  for (const c of cases) {
    const root = app();
    const home = tmp("pic-home-");
    if (c.user) put(home, ".mc/settings.json", JSON.stringify(c.user));
    if (c.project) put(root, ".claude/manifest.json", JSON.stringify(c.project));
    const s = stubs(home);
    const rec = await check.runCheck({ root, now: () => new Date(), ...s });
    assert.strictEqual(s.calls.length, c.on ? 1 : 0, c.label);
    if (!c.on) assert.match(String(rec.pictureJudge && rec.pictureJudge.line), /not judged/i, c.label);
  }
});

test("a call that fails or reports no tokens is said plainly", async () => {
  const root = app();
  const s = stubs(tmp("pic-home-"));
  s.pictureRunner = async () => ({ status: 0, stdout: JSON.stringify({ ok: true, provider: "openai", model: "gpt-6.3-astra", output: "Spacing is uneven." }) });
  const rec = await check.runCheck({ root, now: () => new Date(), ...s });
  assert.match(String(rec.pictureJudge.line), /not reported by the tool/);
  const root2 = app();
  const s2 = stubs(tmp("pic-home-"));
  s2.pictureRunner = async () => ({ status: 1, stdout: "" });
  const rec2 = await check.runCheck({ root: root2, now: () => new Date(), ...s2 });
  assert.match(String(rec2.pictureJudge.line), /not judged/i);
});

test("the OpenAI tool takes a picture only as a file inside the project or the temporary folder", (t) => {
  const safeSpawn = require("../dispatch/safe-spawn");
  const inTmp = path.join(tmp("pic-file-"), "shot.png");
  fs.writeFileSync(inTmp, "png");
  assert.strictEqual(safeSpawn.assertArgs("codex", ["exec", "-i", inTmp, "-"]).ok, true, "a file in the temporary folder");
  for (const bad of ["C:/Windows/win.ini", "/etc/passwd", "-o", "--image", "../../outside.png"]) {
    assert.strictEqual(safeSpawn.assertArgs("codex", ["exec", "-i", bad, "-"]).ok, false, `refused: ${bad}`);
  }
  const outside = path.join(tmp("pic-out-"), "real.png");
  fs.writeFileSync(outside, "png");
  const linkAt = path.join(tmp("pic-link-"), "shot.png");
  try { fs.symlinkSync(outside, linkAt, "file"); } catch (e) { t.diagnostic(`no file link here: ${e.code}`); return; }
  assert.strictEqual(safeSpawn.assertArgs("codex", ["exec", "-i", linkAt, "-"]).ok, false, "a link is refused");
});

test("the wrapper's argument list carries the picture before the prompt", () => {
  const { buildProviderArgv } = require("../hooks/lib/providers");
  const file = path.join(os.tmpdir(), "shot.png");
  const built = buildProviderArgv("openai", "gpt-6.3-astra", [], { role: "design-lead", images: [file] });
  const argv = built.argv;
  const i = argv.indexOf("-i");
  assert.ok(i >= 0 && argv[i + 1] === file, argv.join(" "));
  assert.ok(i < argv.indexOf("-"), "before the stdin prompt");
  const none = buildProviderArgv("openai", "gpt-6.3-astra", [], { role: "design-lead" }).argv;
  assert.ok(!none.includes("-i"), "no picture, no flag");
});
