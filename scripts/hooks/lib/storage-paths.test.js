"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
function app(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "storage-paths-"));
  TEMP.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return dir;
}
const lib = () => require("./storage-paths");
const MARK = "zz-content-mark-77";

test("a folder create and a file write with literals name the storage folder", () => {
  const root = app({ "src/lib/store.ts": `import fs from "node:fs";\nfs.mkdirSync(".vaultbox", { recursive: true });\nfs.writeFileSync(".vaultbox/vault.json", "${MARK}");\n` });
  const out = lib().storagePaths(root);
  assert.ok(Array.isArray(out));
  assert.ok(out.includes(".vaultbox"), JSON.stringify(out));
  assert.ok(!JSON.stringify(out).includes(MARK), "no value the code writes leaves the detector");
});

test("path.join from the working folder with literal segments is read", () => {
  const root = app({ "src/server/save.js": `const fs = require("fs"); const path = require("path");\nconst DIR = path.join(process.cwd(), ".appdata", "notes");\nfs.mkdirSync(path.join(process.cwd(), ".appdata", "notes"), { recursive: true });\nfs.writeFileSync(path.join(process.cwd(), ".appdata", "notes", "n.json"), "{}");\n` });
  const out = lib().storagePaths(root);
  assert.ok(out.includes(".appdata/notes"), JSON.stringify(out));
});

test("a database open names its file", () => {
  const root = app({ "src/lib/db.ts": `import Database from "better-sqlite3";\nexport const db = new Database("data/app.store");\n` });
  const out = lib().storagePaths(root);
  assert.ok(out.includes("data/app.store"), JSON.stringify(out));
});

test("absolute paths, paths outside the project, and code outside the product's own folders are not returned", () => {
  const root = app({
    "src/lib/x.ts": `import fs from "node:fs";\nfs.writeFileSync("/tmp/outside.json", "{}");\nfs.mkdirSync("../sibling", { recursive: true });\n`,
    "node_modules/pkg/index.js": `require("fs").mkdirSync(".pkgcache");\n`,
    ".next/server/chunk.js": `require("fs").mkdirSync(".nextcache");\n`,
  });
  const out = lib().storagePaths(root);
  for (const bad of ["/tmp/outside.json", "/tmp", "../sibling", ".pkgcache", ".nextcache"]) assert.ok(!out.includes(bad), `${bad} not returned: ${JSON.stringify(out)}`);
});

test("a product with no such calls has none", () => {
  const root = app({ "src/app/page.tsx": "export default function Page() { return <main>Hello</main>; }\n" });
  assert.deepStrictEqual(lib().storagePaths(root), []);
});
