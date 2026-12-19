"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const http = require("node:http");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const check = require("./check");

const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "mech-")); TEMP.push(d); return d; };
const put = (root, rel, body) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
const MARK = "zz-content-mark-93";

function fixture() {
  const root = tmp();
  spawnSync("git", ["init", "-q", root]);
  put(root, ".mc/first-build.json", JSON.stringify({ startedAt: "s" }));
  put(root, "_requirements/01-design-system/DIRECTION.md", "Direction: test\n\nTokens: `--brand` for actions, `--accent` for highlights, `--quiet` for muted text.\n\nEND OF DIRECTION\n");
  put(root, "src/app/globals.css", ":root { --brand: #224466; --quiet: #777777; }\n");
  put(root, "src/app/layout.tsx", "export default function L({ children }) { return <html><body>{children}</body></html>; }\n");
  put(root, "src/app/page.tsx", [
    "export default function Page() {",
    "  return (<main style={{ color: 'var(--brand)' }}>",
    "    <p>Paste a .env file here.</p>",
    "    <p>Invite an user to the board.</p>",
    "    <button>Import</button>",
    "  </main>);",
    "}",
    "",
  ].join("\n"));
  put(root, "src/lib/store.ts", `import fs from "node:fs";\nexport function save(d: string) { fs.mkdirSync(".vaultbox", { recursive: true }); fs.writeFileSync(".vaultbox/v.json", "${MARK}"); }\n`);
  put(root, ".gitignore", "node_modules/\n");
  return root;
}

function serveBare() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.url === "/") { res.setHeader("x-powered-by", "Next.js"); res.setHeader("content-type", "text/html"); res.end("<html><head><title>T</title></head><body><main>Hello words</main></body></html>"); }
      else { res.statusCode = 404; res.end("no"); }
    });
    srv.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${srv.address().port}`, stop: () => new Promise((r) => srv.close(() => r())) }));
  });
}

async function run(root) {
  const page = { setViewportSize: async () => {}, goto: async () => {}, screenshot: async () => Buffer.from("png"), evaluate: async () => ({ sidewaysScroll: false, clipped: [], widthUse: 1, contrast: [], loginWithoutSignup: false, smallTargets: 3 }), close: async () => {} };
  return check.runCheck({
    root, now: () => new Date(),
    server: serveBare,
    browserProvider: async () => ({ browser: { newPage: async () => page, close: async () => {} }, info: { kind: "playwright", fetched: false } }),
    readerRunner: async () => ({ status: 1, stdout: "" }),
  });
}

test("the record holds the mechanical lines, each saying what it measured", async () => {
  const root = fixture();
  const rec = await run(root);
  assert.ok(rec.mechanical && Array.isArray(rec.mechanical.lines), "rec.mechanical.lines");
  const text = rec.mechanical.lines.join("\n");
  assert.match(text, /tokens defined[^\n]*--accent/, "a token named in the direction but not defined");
  assert.match(text, /tokens used[^\n]*--quiet/, "a token defined but never used outside globals.css");
  assert.match(text, /SVG mark[^\n]*(not found|none)/i);
  assert.match(text, /tap targets[^\n]*44[^\n]*\b3\b/, "small tap targets at phone width, counted");
  assert.doesNotMatch(text, /design was followed|follows the design/i);
  assert.ok(!text.includes(MARK), "no file content in the record");
});

test("the first-version page items are reported on a product missing them", async () => {
  const rec = await run(fixture());
  const text = rec.mechanical.lines.join("\n");
  for (const re of [/server-rendered words at \/[^\n]*(yes|found|present)/i, /\/pricing[^\n]*(no|not|missing|404)/i, /robots\.txt[^\n]*(no|not|missing|404)/i, /sitemap\.xml[^\n]*(no|not|missing|404)/i, /og[^\n]*(no|not|missing|none)/i, /canonical[^\n]*(no|not|missing|none)/i, /x-powered-by[^\n]*(present|sent|yes)/i]) assert.match(text, re);
  assert.match(text, /not checked mechanically: the strength meter, the honest upgrade path/);
});

test("the copy check counts by letters, with file and line, and never holds anything", async () => {
  const rec = await run(fixture());
  const text = rec.mechanical.lines.join("\n");
  assert.match(text, /article \(letters only\): 2/);
  assert.match(text, /src\/app\/page\.tsx:3/, "Paste a .env");
  assert.match(text, /src\/app\/page\.tsx:4/, "an user");
  assert.match(text, /button names no object: 1/);
  assert.match(text, /src\/app\/page\.tsx:5/, "a bare Import button");
});

test("the ignore-file line names what it does not cover, from the files it read, with no content", async () => {
  const rec = await run(fixture());
  const lines = rec.mechanical.lines.filter((l) => /ignore file does not cover/.test(l));
  assert.ok(lines.length >= 1, "an ignore-file line");
  const text = lines.join("\n");
  for (const want of [".vaultbox", ".env", "*.db", "*.sqlite"]) assert.ok(text.includes(want), `names ${want}: ${text}`);
  assert.match(text, /\(not found in the files I read\)/);
  assert.ok(!text.includes(MARK));
});

test("the summary prints the lines under 'mechanical checks:'", async () => {
  const rec = await run(fixture());
  const out = check.summarize(rec);
  assert.match(out, /^\s*mechanical checks:/m);
});

test("a covered ignore file and a complete product report nothing missing", async () => {
  const root = fixture();
  put(root, ".gitignore", "node_modules/\n.env\n.env.*\n!.env*.example\n*.db\n*.db-*\n*.sqlite*\n/.vaultbox/\n");
  const rec = await run(root);
  assert.ok(!rec.mechanical.lines.some((l) => /ignore file does not cover/.test(l)), rec.mechanical.lines.join("\n"));
});
