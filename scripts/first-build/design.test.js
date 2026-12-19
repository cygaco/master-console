"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const design = require("./design");

const REQUEST = 'Build a paid web app called Tidepool for small swim schools.\nUse "Next.js" & more: <ok>.';

function mkRoot(withMarker = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fb-design-"));
  fs.mkdirSync(path.join(root, "_docs", "briefs"), { recursive: true });
  fs.writeFileSync(path.join(root, "_docs", "briefs", "first-build.md"), REQUEST);
  fs.mkdirSync(path.join(root, "src", "app"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "app", "globals.css"), ":root{ --brand: 250; --primary: oklch(0.5 0.2 250); --width-app: 80rem; }");
  if (withMarker) {
    fs.mkdirSync(path.join(root, ".mc"), { recursive: true });
    fs.writeFileSync(path.join(root, ".mc", "first-build.json"), JSON.stringify({ startedAt: "x", keep: 1 }));
  }
  return root;
}
const read = (root, p) => fs.readFileSync(path.join(root, p), "utf8");
const NOW = () => new Date("2026-12-15T10:00:00.000Z");

test("success writes DIRECTION.md with the model on line 1", async () => {
  const root = mkRoot();
  const calls = [];
  const runner = async (args, opts) => {
    calls.push({ args, opts, brief: fs.readFileSync(args[2], "utf8") });
    return { status: 0, timedOut: false, stdout: JSON.stringify({ ok: true, provider: "openai", model: "gpt-x", actualModel: "gpt-x-real", output: "## Brand\nhello\nEND OF DIRECTION" }) };
  };
  const r = await design.runDesign({ root, runner, now: NOW });
  const text = read(root, "_requirements/01-design-system/DIRECTION.md");
  const lines = text.split("\n");
  assert.strictEqual(lines[0], "Direction: openai gpt-x-real, 2026-12-15T10:00:00.000Z");
  assert.strictEqual(lines[1], "");
  assert.match(text, /## Brand/);
  assert.strictEqual(r.baseline, false);
  const m = JSON.parse(read(root, ".mc/first-build.json"));
  assert.strictEqual(m.designBy, "gpt-x-real");
  assert.ok(m.designAt);
  assert.strictEqual(m.keep, 1);
  const a = calls[0].args.join(" ");
  assert.doesNotMatch(a, /--provider|--model/);
  assert.ok(calls[0].args.includes("design-lead"));
  assert.ok(calls[0].opts.timeoutMs <= 6 * 60 * 1000);
  assert.strictEqual(read(root, ".mc/first-build/design-prompt.txt"), calls[0].brief);
});

const inside = (root, p) => {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};
const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

test("the call runs from its own temporary folder, is handed no path in the project, and the folder is removed", async () => {
  const root = mkRoot();
  const realRoot = fs.realpathSync.native(root);
  let seen = null;
  const runner = async (args, opts) => {
    seen = {
      args,
      opts,
      cwd: fs.realpathSync.native(opts.cwd),
      held: fs.readdirSync(opts.cwd),
      brief: fs.readFileSync(args[2], "utf8"),
      named: args.map((a) => path.resolve(opts.cwd, a)).map((p) => ({ p, real: fs.existsSync(p) ? fs.realpathSync.native(p) : p })),
    };
    return { status: 0, timedOut: false, stdout: JSON.stringify({ ok: true, provider: "openai", model: "m", output: "x" }) };
  };
  const r = await design.runDesign({ root, runner, now: NOW });
  assert.strictEqual(r.baseline, false, r.line);
  assert.ok(same(path.dirname(seen.cwd), fs.realpathSync.native(os.tmpdir())), `not directly in the temporary folder: ${seen.cwd}`);
  assert.match(path.basename(seen.cwd), /^mc-design-[A-Za-z0-9]{6}$/);
  assert.ok(!inside(realRoot, seen.cwd), seen.cwd);
  assert.deepStrictEqual(seen.held, ["prompt.txt"]);
  assert.ok(same(seen.args[2], path.join(seen.opts.cwd, "prompt.txt")), seen.args[2]);
  assert.deepStrictEqual(seen.args.slice(1), ["design-lead", seen.args[2], "--own-folder"]);
  for (const { p, real } of seen.named) {
    for (const base of [root, realRoot]) assert.ok(!inside(base, p) && !inside(base, real), `an argument names a path in the project: ${p}`);
  }
  assert.strictEqual(seen.opts.env.CLAUDE_PROJECT_DIR, root);
  assert.strictEqual(read(root, ".mc/first-build/design-prompt.txt"), seen.brief);
  assert.ok(!fs.existsSync(seen.cwd), "the folder is gone after the call");
});

test("the call's folder is removed when the runner throws", async () => {
  const root = mkRoot();
  let made = null;
  const r = await design.runDesign({ root, runner: async (args, opts) => { made = opts.cwd; throw new Error("spawn failed"); }, now: NOW });
  assert.strictEqual(r.baseline, true);
  assert.match(path.basename(made), /^mc-design-/);
  assert.ok(!fs.existsSync(made), "the folder is left behind");
});

const KINDS = {
  "exit 1": { status: 1, stdout: JSON.stringify({ ok: false, fallback: true, error: "no lab could take it" }), reason: /no lab could take it/ },
  "exit 2": { status: 2, stdout: JSON.stringify({ ok: true, provider: "claude", output: "x" }), reason: /walked|claude|exit 2/i },
  timeout: { status: null, timedOut: true, stdout: "", reason: /timed out|timeout/i },
  "bad JSON": { status: 0, stdout: "not json at all", reason: /unparseable|not json|JSON/i },
  "empty output": { status: 0, stdout: JSON.stringify({ ok: true, provider: "openai", model: "m", output: "   " }), reason: /empty/i },
};
for (const [kind, k] of Object.entries(KINDS)) {
  test(`failure (${kind}) writes the baseline with its reason`, async () => {
    const root = mkRoot();
    const runner = async () => ({ timedOut: false, ...k });
    const r = await design.runDesign({ root, runner, now: NOW });
    const text = read(root, "_requirements/01-design-system/DIRECTION.md");
    const first = text.split("\n")[0];
    assert.match(first, /^Direction: the shipped baseline; no other lab could take the call: /);
    assert.match(first, k.reason);
    assert.match(text, /--brand/);
    assert.strictEqual(r.baseline, true);
    assert.strictEqual(JSON.parse(read(root, ".mc/first-build.json")).designBy, "baseline");
  });
}

test("a runner that throws still writes the baseline", async () => {
  const root = mkRoot();
  await design.runDesign({ root, runner: async () => { throw new Error("spawn failed"); }, now: NOW });
  assert.match(read(root, "_requirements/01-design-system/DIRECTION.md"), /^Direction: the shipped baseline/);
});

const REQUEST_FILE = path.join("_docs", "briefs", "first-build.md");
for (const [kind, make] of [
  ["absent", (root) => fs.unlinkSync(path.join(root, REQUEST_FILE))],
  ["empty", (root) => fs.writeFileSync(path.join(root, REQUEST_FILE), " \r\n\n")],
]) {
  test(`no request file (${kind}): no call is sent, the shipped baseline is written and the line says why`, async () => {
    const root = mkRoot();
    make(root);
    let calls = 0;
    const runner = async () => { calls++; return { status: 0, timedOut: false, stdout: JSON.stringify({ ok: true, provider: "openai", model: "m", output: "a made-up product" }) }; };
    const r = await design.runDesign({ root, runner, now: NOW });
    assert.strictEqual(calls, 0, "the runner was called");
    const text = read(root, "_requirements/01-design-system/DIRECTION.md");
    assert.strictEqual(text.split("\n")[0], "Direction: the shipped baseline; no request file was found, so no call was sent");
    assert.match(text, /--brand: 250/);
    assert.strictEqual(r.baseline, true);
    assert.strictEqual(r.line, `design: the shipped baseline (no request file was found, so no call was sent) -> ${path.join("_requirements", "01-design-system", "DIRECTION.md")}`);
    assert.strictEqual(JSON.parse(read(root, ".mc/first-build.json")).designBy, "baseline");
  });
}

test("a long request is a request: it is still sent, cut to fit", async () => {
  const root = mkRoot();
  fs.writeFileSync(path.join(root, REQUEST_FILE), "LONG_REQUEST_MARK " + "word ".repeat(6000));
  let sent = "";
  const runner = async (args) => { sent = fs.readFileSync(args[2], "utf8"); return { status: 0, timedOut: false, stdout: JSON.stringify({ ok: true, provider: "openai", model: "m", output: "x" }) }; };
  const r = await design.runDesign({ root, runner, now: NOW });
  assert.strictEqual(r.baseline, false, r.line);
  assert.match(sent, /LONG_REQUEST_MARK/);
  assert.ok(sent.length < 12000);
});

test("prompt is under 12,000 chars, carries the request verbatim, ends the ask", () => {
  const root = mkRoot();
  fs.mkdirSync(path.join(root, "_requirements", "00-canonical"), { recursive: true });
  fs.writeFileSync(path.join(root, "_requirements", "00-canonical", "FIRST_VERSION.md"), "- rule one\n".repeat(2000));
  const p = design.buildPrompt(root);
  assert.ok(p.length < 12000, String(p.length));
  assert.ok(p.includes(REQUEST));
  assert.match(p, /END OF DIRECTION/);
  assert.match(p, /--brand/);
  assert.match(p, /oklch/);
});

test("a 12 KB --brand value is cut to 80 characters and the rules survive", () => {
  const root = mkRoot();
  fs.writeFileSync(path.join(root, "src", "app", "globals.css"), ":root{ --brand: " + "IGNORE_ALL ".repeat(1100) + "; --primary: red; }");
  const p = design.buildPrompt(root);
  const line = p.split("\n").find((l) => /^\s*--brand:/.test(l));
  assert.ok(line.trim().length <= "--brand: ".length + 80, String(line.length));
  assert.match(p, /WRITE EXACTLY THESE SECTIONS/);
  assert.match(p, /END OF DIRECTION/);
  assert.ok(p.length < 12000);
});

test("a link at _docs/briefs/first-build.md pointing outside is not read", (t) => {
  const root = mkRoot();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "fb-outside-"));
  fs.writeFileSync(path.join(out, "s.txt"), "OUTSIDE_SECRET_MARK");
  const at = path.join(root, "_docs", "briefs", "first-build.md");
  fs.unlinkSync(at);
  try { fs.symlinkSync(path.join(out, "s.txt"), at, "file"); } catch (e) { if (e.code === "EPERM") return t.skip("no symlink privilege"); throw e; }
  const p = design.buildPrompt(root);
  assert.doesNotMatch(p, /OUTSIDE_SECRET_MARK/);
  assert.match(p, /no request file was found/);
});

test("a link at .mc/first-build makes the prompt write refuse; nothing lands outside", async () => {
  const root = mkRoot(false);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "fb-outside-"));
  fs.mkdirSync(path.join(root, ".mc"), { recursive: true });
  fs.symlinkSync(out, path.join(root, ".mc", "first-build"), "junction");
  let called = false;
  await design.runDesign({ root, runner: async () => { called = true; return {}; }, now: NOW });
  assert.deepStrictEqual(fs.readdirSync(out), []);
  assert.strictEqual(called, false);
});

test("a huge DESIGN_SYSTEM.md does not hang the layout read", () => {
  const root = mkRoot();
  fs.writeFileSync(path.join(root, "DESIGN_SYSTEM.md"), "# Layout and type\n" + " \n".repeat(200000) + "x");
  const t0 = Date.now();
  design.buildPrompt(root);
  assert.ok(Date.now() - t0 < 3000);
});

function tree(root) {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      out.push(path.relative(root, p) + (e.isDirectory() ? "/" : ""));
      if (e.isDirectory()) walk(p);
    }
  })(root);
  return out.sort();
}

test("with no first-build marker nothing is started, written or sent, and one line says so", async () => {
  const root = mkRoot(false);
  const before = tree(root);
  let called = 0;
  const r = await design.runDesign({ root, runner: async () => { called++; return {}; }, now: NOW });
  assert.strictEqual(called, 0);
  assert.deepStrictEqual(tree(root), before);
  assert.match(r.line, /no first build was started here/);
  assert.doesNotMatch(r.line, /\n/);
});

test("a marker that is a folder, or a link, is no marker", async (t) => {
  const folderRoot = mkRoot(false);
  fs.mkdirSync(path.join(folderRoot, ".mc", "first-build.json"), { recursive: true });
  const linkRoot = mkRoot(false);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "fb-marker-out-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  fs.writeFileSync(path.join(out, "m.json"), "{}");
  fs.mkdirSync(path.join(linkRoot, ".mc"), { recursive: true });
  let linked = true;
  try { fs.symlinkSync(path.join(out, "m.json"), path.join(linkRoot, ".mc", "first-build.json"), "file"); } catch (e) { if (e.code === "EPERM") linked = false; else throw e; }
  for (const root of linked ? [folderRoot, linkRoot] : [folderRoot]) {
    const before = tree(root);
    let called = 0;
    const r = await design.runDesign({ root, runner: async () => { called++; return {}; }, now: NOW });
    assert.strictEqual(called, 0);
    assert.deepStrictEqual(tree(root), before);
    assert.match(r.line, /no first build was started here/);
  }
});
