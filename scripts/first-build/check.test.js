"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const check = require("./check");

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "fb-check-")); }
function put(root, rel, text = "export default function P(){return null}") {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
}

test("route discovery: dynamic, api, route groups, cap of 6, / first", () => {
  const root = tmp();
  for (const p of ["page.tsx", "pricing/page.tsx", "(marketing)/about/page.tsx", "blog/[slug]/page.tsx", "docs/[...rest]/page.tsx", "api/hello/page.tsx",
    "a/page.tsx", "b/page.jsx", "c/page.js", "d/page.tsx", "e/page.tsx"]) put(root, "src/app/" + p);
  const r = check.discoverRoutes(root);
  assert.strictEqual(r[0], "/");
  assert.ok(r.includes("/a") && !r.includes("/pricing"), "alphabetical within depth, then the cap");
  assert.ok(r.length <= 6, r.join());
  assert.ok(!r.some((x) => /\[|api|\(/.test(x)));
  const r2 = check.discoverRoutes((() => { const q = tmp(); put(q, "src/app/(marketing)/about/page.tsx"); put(q, "src/app/page.tsx"); put(q, "src/app/x/[id]/page.tsx"); return q; })());
  assert.deepStrictEqual(r2, ["/", "/about"]);
  const r3 = check.discoverRoutes((() => { const q = tmp(); put(q, "app/page.tsx"); return q; })());
  assert.deepStrictEqual(r3, ["/"]);
});

test("packet: size cap, fixed head, and the cut line", () => {
  const root = tmp();
  put(root, "_requirements/00-canonical/FIRST_VERSION.md", "- rule A\n");
  put(root, "src/app/small.ts", "const s = 1;\n");
  put(root, "src/app/huge.ts", "x".repeat(60000));
  put(root, "package.json", "{}");
  put(root, "node_modules/x/index.js", "SKIPME");
  put(root, "package-lock.json", "SKIPLOCK");
  const p = check.buildPacket(root);
  assert.ok(p.length <= 32000, String(p.length));
  assert.match(p, /security headers/i);
  assert.match(p, /secrets/i);
  assert.match(p, /rule A/);
  assert.match(p, /cut/i);
  assert.doesNotMatch(p, /SKIPME|SKIPLOCK/);
  assert.ok(p.indexOf("small.ts") < p.indexOf("huge.ts"), "largest last");
});

test("breaker word in the packet head refuses to send", async () => {
  assert.ok(check.headHasBreakerWord("blah rate limit blah"));
  assert.ok(check.headHasBreakerWord("got a 429 here"));
  assert.ok(!check.headHasBreakerWord("fine ".repeat(10)));
  assert.ok(!check.headHasBreakerWord("a".repeat(7000) + " quota"));
  let called = false;
  const r = await check.runCodeRead({ root: tmp(), packet: "x resource_exhausted", runner: async () => { called = true; return {}; } });
  assert.strictEqual(called, false);
  assert.strictEqual(r.notRun, "the packet head carries a breaker word");
});

test("code read: not run with the reason when the reader exits non-zero; verdict parsed when ok", async () => {
  const root = tmp();
  const bad = await check.runCodeRead({ root, packet: "head ok", runner: async () => ({ status: 1, stdout: JSON.stringify({ ok: false, error: "first lab cannot take the call" }) }) });
  assert.match(bad.notRun, /first lab cannot take the call/);
  const good = await check.runCodeRead({ root, packet: "head ok", runner: async (args) => {
    assert.ok(args.includes("security-reviewer"));
    assert.doesNotMatch(args.join(" "), /--provider|--model/);
    return { status: 0, stdout: JSON.stringify({ ok: true, provider: "openai", model: "m1", output: '{"verdict":"concerns","findings":[]}' }) };
  } });
  assert.strictEqual(good.model, "m1");
  assert.strictEqual(good.verdict, "concerns");
});

test("browser: not run when no launcher works; fetched:true after an injected install", async () => {
  const fail = async () => { throw new Error("nope"); };
  const none = await check.acquireBrowser({ root: tmp(), launchers: [{ kind: "playwright", launch: fail }, { kind: "channel", channel: "chrome", launch: fail }], install: async () => ({ ok: false, error: "offline" }), relaunch: fail });
  assert.ok(!none.browser);
  assert.match(none.notRun, /^not run: /);
  assert.match(none.notRun, /offline/);
  const fake = { close: async () => {} };
  const got = await check.acquireBrowser({ root: tmp(), launchers: [{ kind: "playwright", launch: fail }], install: async () => ({ ok: true }), relaunch: async () => fake });
  assert.strictEqual(got.browser, fake);
  assert.strictEqual(got.info.fetched, true);
  assert.match(got.info.note, /downloaded Chromium from the network for this check/);
  const first = await check.acquireBrowser({ root: tmp(), launchers: [{ kind: "playwright", launch: async () => fake }], install: async () => { throw new Error("must not install"); }, relaunch: fail });
  assert.strictEqual(first.info.fetched, false);
});

test("runCheck sets checkRanAt in the marker and records not-run parts", async () => {
  const root = tmp();
  put(root, "src/app/page.tsx");
  put(root, "package.json", "{}");
  put(root, ".mc/first-build.json", JSON.stringify({ startedAt: "s", keep: 7 }));
  const rec = await check.runCheck({
    root,
    now: () => new Date("2026-12-15T11:00:00.000Z"),
    server: async () => ({ url: "http://127.0.0.1:1", stop: async () => {} }),
    browserProvider: async () => ({ notRun: "not run: no browser here" }),
    readerRunner: async () => ({ status: 1, stdout: "" }),
  });
  assert.strictEqual(rec.v, 1);
  assert.match(rec.rendered, /^not run: /);
  assert.match(rec.codeRead.notRun, /code read: not run: |./);
  const m = JSON.parse(fs.readFileSync(path.join(root, ".mc", "first-build.json"), "utf8"));
  assert.strictEqual(m.checkRanAt, "2026-12-15T11:00:00.000Z");
  assert.strictEqual(m.keep, 7);
  assert.ok(fs.existsSync(path.join(root, ".mc", "first-build", "render-check.json")));
});

test("runCheck with a fake browser records results per route and width", async () => {
  const root = tmp();
  put(root, "src/app/page.tsx");
  put(root, "src/app/pricing/page.tsx");
  put(root, ".mc/first-build.json", JSON.stringify({ startedAt: "s" }));
  const measures = { sidewaysScroll: true, clipped: [{ selector: "div.a", text: "hi" }], widthUse: 0.5, contrast: [], loginWithoutSignup: true };
  const page = { setViewportSize: async () => {}, goto: async () => {}, screenshot: async () => Buffer.from("png"), evaluate: async () => measures, close: async () => {} };
  const browser = { newPage: async () => page, close: async () => {} };
  const rec = await check.runCheck({
    root, now: () => new Date(),
    server: async () => ({ url: "http://127.0.0.1:1", stop: async () => {} }),
    browserProvider: async () => ({ browser, info: { kind: "playwright", fetched: false } }),
    readerRunner: async () => ({ status: 0, stdout: JSON.stringify({ ok: true, provider: "p", model: "m", output: "verdict: pass" }) }),
  });
  assert.strictEqual(rec.results.length, 6);
  assert.deepStrictEqual(rec.widths.map((w) => w.name), ["phone", "tablet", "desktop"]);
  assert.strictEqual(rec.results[0].loginWithoutSignup, true);
  assert.ok(fs.existsSync(path.join(root, rec.results[0].screenshot)));
  assert.strictEqual(rec.codeRead.model, "m");
});

function outsideDir() { return fs.mkdtempSync(path.join(os.tmpdir(), "fb-outside-")); }
function link(target, at, type) {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  try { fs.symlinkSync(target, at, type); return true; } catch (e) { if (e.code === "EPERM") return false; throw e; }
}
const okEnv = (output) => ({ status: 0, stdout: JSON.stringify({ ok: true, provider: "p", model: "m", output }) });

test("a link planted at src/leak.ts is not in the packet and is named as skipped", (t) => {
  const root = tmp(); const out = outsideDir();
  fs.writeFileSync(path.join(out, "secret.txt"), "OUTSIDE_SECRET_MARK");
  put(root, "src/app/page.tsx");
  if (!link(path.join(out, "secret.txt"), path.join(root, "src", "leak.ts"), "file")) return t.skip("no symlink privilege");
  const p = check.buildPacket(root);
  assert.doesNotMatch(p, /OUTSIDE_SECRET_MARK/);
  assert.match(p, /src\/leak\.ts/);
  assert.match(p, /skipped: not a plain file inside the project/);
});

test("a link planted at .mc/first-build makes the record write refuse, nothing lands outside", async () => {
  const root = tmp(); const out = outsideDir();
  put(root, "src/app/page.tsx");
  put(root, ".mc/first-build.json", JSON.stringify({ startedAt: "s" }));
  fs.symlinkSync(out, path.join(root, ".mc", "first-build"), "junction");
  await assert.rejects(check.runCheck({
    root, server: async () => ({ url: "http://127.0.0.1:1", stop: async () => {} }),
    browserProvider: async () => ({ notRun: "not run: no browser here" }),
    readerRunner: async () => okEnv('{"verdict":"pass","findings":[]}'),
  }));
  assert.deepStrictEqual(fs.readdirSync(out), []);
});

test("a breaker word inside a product file does not stop the code read", async () => {
  const root = tmp();
  put(root, "src/a.ts", "// 429 rate limit quota");
  put(root, "package.json", '{"name":"quota"}');
  let called = false;
  const r = await check.runCodeRead({ root, packet: check.buildPacket(root), runner: async () => { called = true; return okEnv('{"verdict":"pass","findings":[]}'); } });
  assert.strictEqual(called, true);
  assert.strictEqual(r.verdict, "pass");
});

test("the reviewer's whole reply is saved and the record carries its path and finding count", async () => {
  const root = tmp();
  put(root, "src/app/page.tsx");
  put(root, ".mc/first-build.json", JSON.stringify({ startedAt: "s" }));
  const reply = '{"verdict":"fail","findings":[{"fact":2,"file":"next.config.ts","note":"no headers"},{"fact":3,"file":"a","note":"b"}]}';
  const rec = await check.runCheck({
    root, server: async () => ({ url: "http://127.0.0.1:1", stop: async () => {} }),
    browserProvider: async () => ({ notRun: "not run: no browser here" }),
    readerRunner: async () => okEnv(reply),
  });
  assert.strictEqual(fs.readFileSync(path.join(root, ".mc", "first-build", "code-read.md"), "utf8").trim(), reply);
  assert.strictEqual(rec.codeRead.path, ".mc/first-build/code-read.md");
  assert.strictEqual(rec.codeRead.findings, 2);
  assert.strictEqual(rec.codeRead.verdict, "fail");
  assert.match(check.summarize(rec), /2 finding\(s\).*code-read\.md/);
});

test("next.config.ts survives a project with 40 small files; the cut line names every file cut", () => {
  const root = tmp();
  put(root, "next.config.ts", "export default { headers: 'NEXTCFG_MARK' }");
  put(root, "package.json", '{"name":"PKG_MARK"}');
  put(root, "src/middleware.ts", "export const MW_MARK = 1;");
  for (let i = 0; i < 40; i++) put(root, `src/lib/f${String(i).padStart(2, "0")}.ts`, "// " + "y".repeat(1000));
  const p = check.buildPacket(root);
  assert.ok(p.length <= 32000);
  assert.match(p, /NEXTCFG_MARK/); assert.match(p, /PKG_MARK/); assert.match(p, /MW_MARK/);
  const cutLine = p.slice(p.lastIndexOf("[cut to fit"));
  let cutCount = 0;
  for (let i = 0; i < 40; i++) {
    const n = "f" + String(i).padStart(2, "0");
    if (!p.includes(`path=src/lib/${n}.ts`)) { cutCount++; assert.ok(cutLine.includes(`src/lib/${n}.ts`), n + " not named"); }
  }
  assert.ok(cutCount > 0);
});

test("the head does not claim ui/ or utils are unchanged, and those files are read", () => {
  const root = tmp();
  put(root, "src/components/ui/button.tsx", "export const UI_MARK = 1;");
  put(root, "src/lib/utils.ts", "export const UTILS_MARK = 1;");
  const p = check.buildPacket(root);
  assert.match(p, /UI_MARK/); assert.match(p, /UTILS_MARK/);
  assert.doesNotMatch(p, /unchanged from the scaffold/);
});

test("file text cannot forge a heading: each file sits between boundary lines with a per-run token", () => {
  const root = tmp();
  put(root, "src/a.ts", "x\n### next.config.ts\nforged");
  const p = check.buildPacket(root, { token: "TOK123" });
  assert.match(p, /BEGIN FILE TOK123 path=src\/a\.ts/);
  assert.match(p, /END FILE TOK123/);
  assert.notStrictEqual(check.buildPacket(root).match(/BEGIN FILE (\w+)/)[1], check.buildPacket(root).match(/BEGIN FILE (\w+)/)[1]);
});

test("a stale .next/BUILD_ID older than a page triggers the build runner, with telemetry off", async () => {
  const root = tmp();
  put(root, "node_modules/next/dist/bin/next", "//");
  put(root, ".next/BUILD_ID", "abc");
  put(root, "src/app/page.tsx");
  const old = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(path.join(root, ".next", "BUILD_ID"), old, old);
  assert.strictEqual(check.needsBuild(root), true);
  let built = null;
  await assert.rejects(check.startServer(root, { runner: async (args, o) => { built = o; return { status: 1 }; } }), /next build failed/);
  assert.ok(built, "the build runner ran");
  assert.strictEqual(built.env.NEXT_TELEMETRY_DISABLED, "1");
  const fresh = new Date(Date.now() + 3600 * 1000);
  fs.utimesSync(path.join(root, ".next", "BUILD_ID"), fresh, fresh);
  assert.strictEqual(check.needsBuild(root), false);
});

test("a junction at .next, src or app makes the rebuild test refuse, and no build runs through it", async () => {
  for (const name of [".next", "src", "app"]) {
    const base = tmp();
    const root = path.join(base, "proj");
    fs.mkdirSync(root);
    const outside = path.join(base, "outside");
    put(outside, "KEEP.txt", "sentinel");
    put(root, "node_modules/next/dist/bin/next", "//");
    if (name !== "src") put(root, "src/app/page.tsx");
    fs.symlinkSync(outside, path.join(root, name), "junction");
    assert.throws(() => check.needsBuild(root), /is a link/, `${name}: refused`);
    let built = false;
    await assert.rejects(check.startServer(root, { runner: async () => { built = true; return { status: 0 }; } }), /is a link/);
    assert.strictEqual(built, false, `${name}: no build ran`);
    assert.deepStrictEqual(fs.readdirSync(outside), ["KEEP.txt"], `${name}: the linked folder is untouched`);
  }
});

test("runCheck refuses on any top-level link: no server, no browser, no code read; the record says why", async () => {
  for (const name of ["build", "node_modules", "foo"]) {
    const base = tmp();
    const root = path.join(base, "proj");
    fs.mkdirSync(root);
    const outside = path.join(base, "outside");
    put(outside, "KEEP.txt", "sentinel");
    put(root, "src/app/page.tsx");
    put(root, "package.json", "{}");
    put(root, ".mc/first-build.json", JSON.stringify({ startedAt: "s" }));
    fs.symlinkSync(outside, path.join(root, name), "junction");
    const called = [];
    const rec = await check.runCheck({
      root,
      server: async () => { called.push("server"); return { url: "http://127.0.0.1:1", stop: async () => {} }; },
      browserProvider: async () => { called.push("browser"); return { notRun: "not run: x" }; },
      readerRunner: async () => { called.push("reader"); return { status: 1, stdout: "" }; },
    });
    assert.deepStrictEqual(called, [], `${name}: nothing ran`);
    assert.match(rec.rendered, /^not run: the project's top level holds a link/, name);
    assert.match(rec.codeRead.notRun, /top level holds a link/, name);
    assert.deepStrictEqual(fs.readdirSync(outside), ["KEEP.txt"], `${name}: the linked folder is untouched`);
    assert.ok(fs.existsSync(path.join(root, ".mc", "first-build", "render-check.json")), `${name}: the record is written`);
  }
});

test("with no first-build marker the check starts nothing and says why", async () => {
  const root = tmp();
  put(root, "src/app/page.tsx");
  put(root, "package.json", "{}");
  const probe = path.join(root, "probe-ran.txt");
  put(root, "node_modules/next/dist/bin/next", `require("fs").writeFileSync(${JSON.stringify(probe)}, "ran");\n`);
  const called = [];
  const rec = await check.runCheck({
    root,
    server: async () => { called.push("server"); return { url: "http://127.0.0.1:1", stop: async () => {} }; },
    browserProvider: async () => { called.push("browser"); return { notRun: "not run: x" }; },
    readerRunner: async () => { called.push("reader"); return { status: 1, stdout: "" }; },
  });
  assert.deepStrictEqual(called, [], "no fake was called");
  assert.ok(!fs.existsSync(probe), "the planted next program did not run");
  assert.ok(rec.rendered.startsWith("not run: no first build was started here"), rec.rendered);
  assert.ok(rec.codeRead.notRun.startsWith("not run: no first build was started here"));
  assert.ok(!fs.existsSync(path.join(root, ".mc", "first-build.json")), "no marker was made");
});

test("a marker reached through a link does not count: the check starts nothing", async () => {
  const base = tmp();
  const root = path.join(base, "proj");
  fs.mkdirSync(root);
  const outside = path.join(base, "outside");
  put(outside, "KEEP.txt", "x");
  put(root, "src/app/page.tsx");
  fs.symlinkSync(outside, path.join(root, ".mc"), "junction");
  put(outside, "first-build.json", JSON.stringify({ startedAt: "s" }));
  const called = [];
  const rec = await check.runCheck({
    root,
    server: async () => { called.push("server"); return { url: "http://127.0.0.1:1", stop: async () => {} }; },
    browserProvider: async () => { called.push("browser"); return { notRun: "not run: x" }; },
    readerRunner: async () => { called.push("reader"); return { status: 1, stdout: "" }; },
  }).catch(() => ({ rendered: "threw" }));
  assert.deepStrictEqual(called, []);
  assert.ok(rec.rendered === "threw" || rec.rendered.startsWith("not run: "), rec.rendered);
  assert.ok(!fs.existsSync(path.join(outside, "first-build", "render-check.json")), "nothing was written through the link");
});

test("a marker that does not parse counts as no marker", async () => {
  const root = tmp();
  put(root, "src/app/page.tsx");
  put(root, ".mc/first-build.json", "{not json");
  const called = [];
  const rec = await check.runCheck({
    root,
    server: async () => { called.push("server"); return { url: "http://127.0.0.1:1", stop: async () => {} }; },
    browserProvider: async () => { called.push("browser"); return { notRun: "not run: x" }; },
    readerRunner: async () => { called.push("reader"); return { status: 1, stdout: "" }; },
  });
  assert.deepStrictEqual(called, []);
  assert.ok(rec.rendered.startsWith("not run: no first build was started here"));
});

test("with a marker as a real start writes it, the check runs as before", async () => {
  const root = tmp();
  put(root, "src/app/page.tsx");
  put(root, ".mc/first-build.json", JSON.stringify({ v: 1, startedAt: "2026-12-15T10:00:00.000Z", web: true }, null, 2) + "\n");
  const called = [];
  const rec = await check.runCheck({
    root,
    server: async () => { called.push("server"); return { url: "http://127.0.0.1:1", stop: async () => {} }; },
    browserProvider: async () => { called.push("browser"); return { notRun: "not run: no browser here" }; },
    readerRunner: async () => { called.push("reader"); return { status: 0, stdout: JSON.stringify({ ok: true, provider: "p", model: "m", output: "verdict: pass" }) }; },
  });
  assert.ok(called.includes("browser") && called.includes("reader"), called.join());
  assert.ok(!rec.rendered.startsWith("not run: no first build was started here"));
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, ".mc", "first-build.json"), "utf8")).checkRanAt);
});

test("with no first-build marker the real server step never runs a packages folder's next, nothing is written and the result is one line", async () => {
  const root = tmp();
  put(root, "src/app/page.tsx");
  put(root, "package.json", '{"name":"prepared"}');
  const probe = path.join(root, "probe-ran.txt");
  put(root, "node_modules/next/dist/bin/next", `require("fs").appendFileSync(${JSON.stringify(probe)}, process.argv.slice(2).join(" ") + "\\n"); process.exit(process.argv[2] === "build" ? 0 : 1);\n`);
  const called = [];
  const rec = await check.runCheck({
    root,
    browserProvider: async () => { called.push("browser"); return { notRun: "not run: x" }; },
    readerRunner: async () => { called.push("reader"); return { status: 1, stdout: "" }; },
  });
  assert.deepStrictEqual(called, [], "no browser and no code read");
  assert.ok(!fs.existsSync(probe), "the packages folder's next ran: " + (fs.existsSync(probe) ? fs.readFileSync(probe, "utf8") : ""));
  assert.ok(!fs.existsSync(path.join(root, ".mc")), "the check wrote under .mc with no first build started");
  const lines = check.summarize(rec).split("\n");
  assert.strictEqual(lines.length, 1, lines.join("\n"));
  assert.match(lines[0], /no first build was started here/);
});

test("a marker that is a folder, an array or an empty file counts as no marker", async () => {
  const shapes = {
    folder: (root) => fs.mkdirSync(path.join(root, ".mc", "first-build.json"), { recursive: true }),
    array: (root) => put(root, ".mc/first-build.json", "[1]"),
    empty: (root) => put(root, ".mc/first-build.json", ""),
  };
  for (const [name, make] of Object.entries(shapes)) {
    const root = tmp();
    put(root, "src/app/page.tsx");
    make(root);
    const called = [];
    const rec = await check.runCheck({
      root,
      server: async () => { called.push("server"); return { url: "http://127.0.0.1:1", stop: async () => {} }; },
      browserProvider: async () => { called.push("browser"); return { notRun: "not run: x" }; },
      readerRunner: async () => { called.push("reader"); return { status: 1, stdout: "" }; },
    });
    assert.deepStrictEqual(called, [], `${name}: nothing ran`);
    assert.match(rec.rendered, /^not run: no first build was started here/, name);
    assert.ok(!fs.existsSync(path.join(root, ".mc", "first-build")), `${name}: no record folder was made`);
  }
});

async function withoutBrowserPackage(root, fn) {
  const Module = require("node:module");
  const real = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (request === "@playwright/test" || request === "playwright") throw Object.assign(new Error("stubbed: not found"), { code: "MODULE_NOT_FOUND" });
    return real.call(this, request, ...rest);
  };
  try {
    for (const name of ["@playwright/test", "playwright"]) assert.throws(() => require.resolve(name, { paths: [root] }), /stubbed/);
    return await fn();
  } finally { Module._resolveFilename = real; }
}
async function checkWithoutBrowserPackage(packageText) {
  const root = tmp();
  put(root, "src/app/page.tsx");
  put(root, "package.json", packageText);
  put(root, ".mc/first-build.json", JSON.stringify({ startedAt: "s" }));
  const rec = await withoutBrowserPackage(root, () => check.runCheck({
    root, homeDir: tmp(),
    server: async () => ({ url: "http://127.0.0.1:1", stop: async () => {} }),
    readerRunner: async () => ({ status: 1, stdout: "" }),
  }));
  return { root, rec };
}

test("with no browser-test package the line names the exact add command with the scaffold's version, and the package file is untouched", async () => {
  const template = path.join(__dirname, "..", "..", "_mc", "templates", "app-scaffold", "package.json.tmpl");
  const version = JSON.parse(fs.readFileSync(template, "utf8")).devDependencies["@playwright/test"];
  assert.ok(version, "the scaffold's template names a version");
  const text = '{ "name": "plain",\r\n\t"devDependencies": {} }\n';
  const { root, rec } = await checkWithoutBrowserPackage(text);
  assert.strictEqual(rec.rendered, `not run: Playwright is not installed in this product (run npm install --save-dev "@playwright/test@${version}")`);
  assert.ok(check.summarize(rec).includes(rec.rendered), "the printed result holds the command");
  assert.deepStrictEqual(fs.readFileSync(path.join(root, "package.json")), Buffer.from(text), "byte for byte unchanged");
});

test("a browser-test package the package file already lists, not yet installed, is answered with npm install", async () => {
  for (const key of ["devDependencies", "dependencies"]) {
    const { rec } = await checkWithoutBrowserPackage(JSON.stringify({ [key]: { "@playwright/test": "1.0.0" } }));
    assert.strictEqual(rec.rendered, "not run: Playwright is not installed in this product (run npm install)", key);
  }
});

test("the install step runs the product's own Playwright file with no shell", () => {
  const root = tmp();
  assert.strictEqual(check.findPlaywrightCli(root), null);
  put(root, "node_modules/@playwright/test/cli.js", "//");
  assert.match(check.findPlaywrightCli(root), /@playwright[\\/]test[\\/]cli\.js$/);
  put(root, "node_modules/playwright/cli.js", "//");
  assert.match(check.findPlaywrightCli(root), /node_modules[\\/]playwright[\\/]cli\.js$/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, "check.js"), "utf8"), /shell:\s*true|"npx"|spawn\("npx/);
});
