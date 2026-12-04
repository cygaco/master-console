"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const load = () => require("./project-path.js").refuseArg;

function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-project-path-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "proj");
  fs.mkdirSync(path.join(root, "sub"), { recursive: true });
  fs.mkdirSync(path.join(base, "proj2"));
  return { base, root };
}
function check(root, kind, value, phrase) {
  const got = load()(value, { kind, root, flag: "--x" });
  if (phrase === null) assert.equal(got, null, `${value}: ${got}`);
  else assert.ok(got && got.includes(phrase), `${value}: ${got}`);
}

test("a path inside the project passes, existing or not", (t) => {
  const { root } = setup(t);
  for (const v of ["sub", "sub/new/file.json", path.join(root, "a.json"), "."]) check(root, "path", v, null);
});

test("a network path is refused, the long-path prefix included", (t) => {
  const { root } = setup(t);
  for (const v of ["\\\\host\\share\\x", "//host/share/x", "\\\\?\\C:\\x", "\\/host/x"]) check(root, "path", v, "a network path is refused");
  check(root, "name", "\\\\host\\s", "a network path is refused");
});

test("a path outside the project is refused", (t) => {
  const { base, root } = setup(t);
  const outside = ["../x", "sub/../../x", path.join(base, "proj2", "x"), path.join(base, "proj2"), base, ""];
  if (process.platform === "win32") outside.push("..\\x", "sub\\..\\..\\x");
  for (const v of outside) check(root, "path", v, "a path outside the project is refused");
});

test("a link that leads out of the project is refused", (t) => {
  const { base, root } = setup(t);
  fs.symlinkSync(path.join(base, "proj2"), path.join(root, "out"), "junction");
  check(root, "path", "out/x", "a path outside the project is refused");
});

test("a protected file is refused", (t) => {
  const { root } = setup(t);
  const values = [
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".claude/hooks",
    ".claude/hooks/x.js",
    "scripts/hooks/lib/x.js",
    ".git/hooks/pre-commit",
    path.join(root, "sub", "..", ".claude", "settings.json"),
  ];
  if (process.platform === "win32") values.push(".CLAUDE\\Settings.JSON", ".claude/settings.json.", ".claude/settings.json::$DATA");
  for (const v of values) check(root, "path", v, "a protected file is refused");
  for (const v of [".claude/manifest.json", "scripts/hooks-notes.md", ".claude/hooks2/x"]) check(root, "path", v, null);
});

test("a name is one plain part", (t) => {
  const { root } = setup(t);
  for (const v of ["a/b", "a\\b", "..", ".", "", "../x", "a:b"]) check(root, "name", v, "not a plain name, refused");
  for (const v of ["T-001", "my.sprint-2", "a..b"]) check(root, "name", v, null);
});
