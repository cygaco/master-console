"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { locateCanonical } = require("./release-canonical");

function makeLayout(dir) {
  for (const sub of [".claude", "framework"]) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  fs.writeFileSync(path.join(dir, "version.json"), JSON.stringify({ version: "1.0.0" }));
}

test("a checkout named master-console does not find itself as the canonical folder", (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "release-locate-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const self = path.join(base, "master-console");
  makeLayout(self);
  assert.strictEqual(locateCanonical(null, self), null);
});

test("a different sibling is still found when the checkout is named master-console", (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "release-locate-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const self = path.join(base, "master-console");
  const other = path.join(base, "MC");
  makeLayout(self);
  makeLayout(other);
  const found = locateCanonical(null, self);
  assert.ok(found && fs.realpathSync(found) === fs.realpathSync(other));
});

test("a candidate spelled in other letter case is still the checkout itself", { skip: process.platform !== "win32" && "folder names are case-sensitive here" }, (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "release-locate-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const self = path.join(base, "MC");
  makeLayout(self);
  assert.strictEqual(locateCanonical(null, self), null);
});

test("an explicit folder is honoured even when it is the checkout itself", (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "release-locate-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const self = path.join(base, "master-console");
  makeLayout(self);
  assert.strictEqual(locateCanonical(self, self), path.resolve(self));
});
