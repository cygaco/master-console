"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const reader = () => require("./install-record");
const GOOD = { installId: "0123456789abcdef0123456789abcdef", assets: [], source: "somewhere" };

function project(t, content) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mc-record-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, ".claude", "framework-installed.json");
  fs.mkdirSync(path.dirname(file));
  if (content === "folder") fs.mkdirSync(file);
  else if (content === "junction") {
    const to = path.join(root, "elsewhere");
    fs.mkdirSync(to);
    fs.symlinkSync(to, file, "junction");
  } else if (typeof content === "string") fs.writeFileSync(file, content);
  else if (content !== undefined) fs.writeFileSync(file, JSON.stringify(content));
  return root;
}

const NOT_TRUSTED = {
  "no record": undefined,
  "a folder at the record's path": "folder",
  "a junction at the record's path": "junction",
  "text that is not JSON": "{not json",
  "JSON that is not an object": "[1]",
  "the in-progress mark, even beside an id and assets": { ...GOOD, installInProgress: true },
  "no install id": { assets: [] },
  "an empty install id": { ...GOOD, installId: "" },
  "an install id that is not a string": { ...GOOD, installId: 7 },
  "no asset list": { installId: GOOD.installId },
  "an asset list that is not an array": { ...GOOD, assets: {} },
};

for (const [name, content] of Object.entries(NOT_TRUSTED)) {
  test(`not trusted: ${name}`, (t) => {
    assert.strictEqual(reader().readTrustedRecord(project(t, content)), null);
  });
}

test("a finished record with an id and an asset list is returned, with a byte-order mark too", (t) => {
  assert.deepStrictEqual(reader().readTrustedRecord(project(t, GOOD)), GOOD);
  assert.deepStrictEqual(reader().readTrustedRecord(project(t, "﻿" + JSON.stringify(GOOD))), GOOD);
});

test("the read before an update takes a record of an earlier release, which holds no id, but never one in progress", (t) => {
  const earlier = { installedVersion: "2.7.1", assets: [] };
  assert.deepStrictEqual(reader().readPriorRecord(project(t, earlier)), earlier);
  assert.strictEqual(reader().readPriorRecord(project(t, { ...earlier, installInProgress: true })), null);
  for (const content of [undefined, "folder", "junction", "{not json", "[1]"]) {
    assert.strictEqual(reader().readPriorRecord(project(t, content)), null, String(content));
  }
});

const ROUTED = {
  "scripts/dispatch/backup.js": "readTrustedRecord",
  "scripts/scaffold/app.js": "readTrustedRecord",
  "scripts/first-build/start.js": "readTrustedRecord",
  "scripts/mc/snapshot-installed.js": "readTrustedRecord",
  "scripts/mc/update.js": "readPriorRecord",
  "scripts/mc/lf-normalize-target.js": "readPriorRecord",
  "scripts/mc/prune-installed-assets.js": "readPriorRecord",
  "scripts/mc/views/populate-source.js": "readPriorRecord",
};

test("every file that trusts the record's fields reads it through this module", () => {
  for (const [rel, fn] of Object.entries(ROUTED)) {
    const text = fs.readFileSync(path.join(ROOT, ...rel.split("/")), "utf8");
    assert.match(text, /require\([^)]*install-record["']?\)/, `${rel} does not load the record reader`);
    assert.ok(text.includes(`${fn}(`), `${rel} does not call ${fn}`);
  }
});
