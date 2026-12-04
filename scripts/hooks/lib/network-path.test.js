"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { isNetworkPath, REFUSAL_MESSAGE } = require("./network-path");

test("network forms are true", () => {
  for (const v of ["\\\\host\\s\\x", "//host/s/x", "\\\\?\\UNC\\host\\s", "\\\\.\\pipe\\x", "/\\host", "\\/host", "//", "\\\\"]) {
    assert.strictEqual(isNetworkPath(v), true, JSON.stringify(v));
  }
});

test("local forms are false", () => {
  for (const v of ["C:\\x", "C:/x", "/usr/x", "./x", "x", "", "/", "\\", "/x//y", ".\\\\x"]) {
    assert.strictEqual(isNetworkPath(v), false, JSON.stringify(v));
  }
});

test("a value that is not a string is false", () => {
  for (const v of [undefined, null, 0, {}, [], ["//host/x"], { toString: () => "//host/x" }]) {
    assert.strictEqual(isNetworkPath(v), false);
  }
});

test("the refusal line names the place and carries no path", () => {
  assert.strictEqual(REFUSAL_MESSAGE("Edit file_path"), "a network path is refused: Edit file_path");
});
