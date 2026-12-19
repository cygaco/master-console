"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const check = require("./check");
const design = require("./design");

const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (p = "sprint-entry-") => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); TEMP.push(d); return d; };
const put = (root, rel, body = "export default function P() { return null; }\n") => {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
};
const REGISTRY = ".claude/project/sprint/active-sprints.yaml";
function registry(root, entries) {
  put(root, REGISTRY, ["schema: mc/sprint/active-sprints/v1", "sprints:", ...entries.flatMap(([id, status]) => [`  - id: ${id}`, `    status: ${status}`])].join("\n") + "\n");
}
function app(entries = [["SP-OPEN-1", "planning"]]) {
  const root = tmp();
  put(root, "src/app/page.tsx");
  put(root, ".claude/project/sprint/sprints/SP-OPEN-1/current.yaml", "id: SP-OPEN-1\ntitle: A notes app for invented testers\n");
  registry(root, entries);
  return root;
}
function stubs() {
  const seen = { server: 0, reader: 0 };
  const page = { setViewportSize: async () => {}, goto: async () => {}, screenshot: async () => Buffer.from("png"), evaluate: async () => ({ sidewaysScroll: false, clipped: [], widthUse: 1, contrast: [], loginWithoutSignup: false, smallTargets: 0 }), close: async () => {} };
  return {
    seen,
    server: async () => { seen.server++; return { url: "http://127.0.0.1:1", stop: async () => {} }; },
    browserProvider: async () => ({ browser: { newPage: async () => page, close: async () => {} }, info: { kind: "playwright", fetched: false } }),
    readerRunner: async () => { seen.reader++; return { status: 0, stdout: JSON.stringify({ ok: true, provider: "p", model: "m", output: "verdict: pass" }) }; },
  };
}
const firstBuildState = (root) => [".mc/first-build.json", ".mc/first-build"].filter((r) => fs.existsSync(path.join(root, r)));

test("an open sprint: the check renders and writes its record under .mc/sprint, with no code read and no first-build state", async () => {
  const root = app();
  const s = stubs();
  const rec = await check.runCheck({ root, sprint: "SP-OPEN-1", now: () => new Date(), ...s });
  assert.strictEqual(s.seen.server, 1, "the server started once");
  assert.strictEqual(s.seen.reader, 0, "no code read on the sprint path");
  assert.ok(rec.results.length >= 1, "rendered results");
  assert.match(String((rec.codeRead && (rec.codeRead.notRun || rec.codeRead.line)) || ""), /security read/i, "the record says the sprint's own security read covers the code");
  assert.ok(fs.existsSync(path.join(root, ".mc", "sprint", "render-check.json")), "the record is under .mc/sprint");
  assert.deepStrictEqual(firstBuildState(root), [], "nothing written to the first build's state");
});

test("no open sprint of that id (absent, closed, or only a planted .mc/sprint folder): nothing starts, nothing is written", async () => {
  for (const [label, entries, plant] of [
    ["absent", [["SP-OTHER", "planning"]], false],
    ["closed", [["SP-OPEN-1", "closed"]], false],
    ["planted folder, no registry entry", [], true],
  ]) {
    const root = app(entries);
    if (plant) put(root, ".mc/sprint/open.json", JSON.stringify({ sprint: "SP-OPEN-1", open: true }));
    const s = stubs();
    const rec = await check.runCheck({ root, sprint: "SP-OPEN-1", now: () => new Date(), ...s });
    assert.strictEqual(s.seen.server, 0, `${label}: no server`);
    assert.strictEqual(s.seen.reader, 0, `${label}: no read`);
    assert.match(String(rec.rendered), /^not run: /, label);
    assert.ok(!fs.existsSync(path.join(root, ".mc", "sprint", "render-check.json")), `${label}: no record written`);
    assert.deepStrictEqual(firstBuildState(root), [], label);
  }
});

test("the top-level link scan stays on the sprint path", async (t) => {
  const root = app();
  const outside = tmp("sprint-entry-out-");
  try { fs.symlinkSync(outside, path.join(root, "linked"), "junction"); } catch (e) { t.skip(`no link here: ${e.code}`); return; }
  const s = stubs();
  const rec = await check.runCheck({ root, sprint: "SP-OPEN-1", now: () => new Date(), ...s });
  assert.strictEqual(s.seen.server, 0);
  assert.match(String(rec.rendered), /link/);
});

test("a link at .mc/sprint (or at .mc on the way) refuses the write; nothing is written outside the project", async (t) => {
  for (const at of [".mc/sprint", ".mc"]) {
    const root = app();
    const outside = tmp("sprint-entry-out-");
    fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
    try { fs.symlinkSync(outside, path.join(root, at), "junction"); } catch (e) { t.skip(`no link here: ${e.code}`); return; }
    const s = stubs();
    await check.runCheck({ root, sprint: "SP-OPEN-1", now: () => new Date(), ...s }).catch(() => null);
    assert.deepStrictEqual(fs.readdirSync(outside), [], `${at}: nothing written through the link`);
    await design.runDesign({ root, sprint: "SP-OPEN-1", runner: async () => ({ status: 1, stdout: "" }) }).catch(() => null);
    assert.deepStrictEqual(fs.readdirSync(outside), [], `${at}: the design step wrote nothing through the link`);
  }
});

test("the design step's sprint entry reads the sprint's own record, writes DIRECTION.md and keeps its prompt under .mc/sprint", async () => {
  const root = app();
  let sent = null;
  const runner = async (argv) => { sent = fs.readFileSync(argv[2], "utf8"); return { status: 0, stdout: JSON.stringify({ ok: true, provider: "openai", model: "m", output: "Tokens: --brand\nEND OF DIRECTION" }) }; };
  const res = await design.runDesign({ root, sprint: "SP-OPEN-1", runner, now: () => new Date("2026-12-16T00:00:00Z") });
  assert.strictEqual(res.baseline, false);
  assert.ok(fs.existsSync(path.join(root, "_requirements", "01-design-system", "DIRECTION.md")));
  const kept = fs.readFileSync(path.join(root, ".mc", "sprint", "design-prompt.txt"), "utf8");
  assert.strictEqual(kept, sent, "the copy kept under .mc/sprint is what was sent");
  assert.match(sent, /A notes app for invented testers/, "the sprint's own record is the brief");
  assert.deepStrictEqual(firstBuildState(root), [], "no first-build state and no marker update");
});

test("the design step's sprint entry refuses a sprint that is not open, writing nothing", async () => {
  const root = app([["SP-OPEN-1", "done"]]);
  let called = 0;
  const res = await design.runDesign({ root, sprint: "SP-OPEN-1", runner: async () => { called++; return { status: 0, stdout: "" }; } }).catch((e) => ({ error: e }));
  assert.strictEqual(called, 0);
  assert.ok(!fs.existsSync(path.join(root, "_requirements", "01-design-system", "DIRECTION.md")));
  assert.ok(!fs.existsSync(path.join(root, ".mc", "sprint")));
  assert.ok(res && (res.error || res.refused || /not run|not open/i.test(String(res.line || ""))), "a refusal");
});

test(".mc/sprint is records only: no hook reads it, and the install gate does not stop over it", () => {
  const paths = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude", "paths.json"), "utf8"));
  const key = Object.keys(paths).find((k) => paths[k] === ".mc/sprint");
  assert.ok(key, "a paths key names .mc/sprint");
  const reg = fs.readFileSync(path.join(ROOT, "framework", "paths.registry.json"), "utf8");
  assert.ok(reg.includes(`"${key}"`), "the key is in the source registry");
  const hooks = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.js$/.test(e.name) && !/\.test\.js$/.test(e.name) && e.name !== "paths.generated.js") hooks.push(p);
    }
  })(path.join(ROOT, "scripts", "hooks"));
  for (const f of hooks) {
    const src = fs.readFileSync(f, "utf8");
    assert.ok(!src.includes(".mc/sprint") && !src.includes(`PATHS.${key}`) && !src.includes(`"${key}"`), `a hook reads the sprint records: ${path.relative(ROOT, f)}`);
  }
  const gate = require("../mc/lib/install-preexisting");
  const target = tmp();
  put(target, ".mc/sprint/render-check.json", "{}\n");
  put(target, ".mc/sprint/design-prompt.txt", "x\n");
  const refusals = gate.preexistingRefusals({ target, mcRoot: ROOT, shipManifest: gate.readShipManifest(ROOT) }) || [];
  assert.ok(!JSON.stringify(refusals).includes(".mc/sprint"), `the gate does not stop over sprint records: ${JSON.stringify(refusals).slice(0, 300)}`);
});
