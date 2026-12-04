#!/usr/bin/env node
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const os = require("os");
const path = require("path");

const ACCOUNT = "zorblatq";
const HOMEDIR = "quenneville";
const win = process.platform === "win32";
const home = win ? "C:\\Users\\" + HOMEDIR : "/home/" + HOMEDIR;
os.homedir = () => home;
os.userInfo = () => ({ username: ACCOUNT });

const { toRepoRelative } = require("./paths");

const root = path.join(home, "work", "proj");
const leaks = new RegExp(`${ACCOUNT}|${HOMEDIR}`, "i");
const outside = (input) => {
  const out = toRepoRelative(input, root);
  assert.ok(!leaks.test(out), `${input} -> ${out}`);
  assert.ok(out.startsWith("<outside-project>"), `${input} -> ${out}`);
  return out;
};

test("the home folder, and a folder named like the account, give no name", () => {
  assert.strictEqual(outside(home), "<outside-project>");
  assert.strictEqual(outside(home + path.sep), "<outside-project>");
  assert.strictEqual(outside(path.join(path.dirname(home), ACCOUNT.toUpperCase())), "<outside-project>");
  assert.strictEqual(outside(path.join(home, `${ACCOUNT}-notes.txt`)), "<outside-project>");
});

test("an ordinary file outside the project keeps its own name only", () => {
  assert.strictEqual(outside(path.join(home, "notes.txt")), "<outside-project>/notes.txt");
});

test("relative input that leaves the project is treated as outside", () => {
  assert.strictEqual(outside(`../../../${HOMEDIR}/x.md`), "<outside-project>/x.md");
  assert.strictEqual(outside("../../.."), "<outside-project>");
  assert.strictEqual(outside(`a/../../../../${HOMEDIR}`), "<outside-project>");
});

test("drive-relative, quoted, padded, home-short and file address forms do not carry the names", () => {
  outside(`C:Users\\${HOMEDIR}\\x`);
  outside(`C:${ACCOUNT}`);
  outside(` ${path.join(home, "x")}`);
  outside(`"${path.join(home, "x")}"`);
  outside(`~/x`);
  outside(`~${ACCOUNT}`);
  outside(`file:///C:/Users/${HOMEDIR}/x`);
  outside("file:///home/" + HOMEDIR);
});

test("a Windows path is read as one on every host", () => {
  assert.strictEqual(outside(`D:\\Users\\${HOMEDIR}\\f.txt`), "<outside-project>/f.txt");
  assert.strictEqual(outside(`\\\\host\\share\\${ACCOUNT}`), "<outside-project>");
});

test("paths inside the project stay project-relative", () => {
  assert.strictEqual(toRepoRelative(path.join(root, "a", "b.md"), root), "a/b.md");
  assert.strictEqual(toRepoRelative(root, root), ".");
  assert.strictEqual(toRepoRelative("a\\b.md", root), "a/b.md");
  assert.strictEqual(toRepoRelative("./a/b.md", root), "./a/b.md");
  assert.strictEqual(toRepoRelative("../proj/a.md", root), "a.md");
  assert.strictEqual(toRepoRelative("", root), "");
});
