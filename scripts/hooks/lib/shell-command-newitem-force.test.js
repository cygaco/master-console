"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { readShellCommand } = require("./shell-command");

const cmd = (command) => readShellCommand({ tool_name: "PowerShell", tool_input: { command } }).command;
const writes = (c) => c.split(/;/).some((s) => /^\s*>\s*\S/.test(s));

for (const c of [
  "New-Item -Path x.txt -Force",
  "New-Item x.txt -Force",
  "ni x.txt -fo",
  "ni -Path x.txt -f",
  "New-Item -Path x.txt -ItemType File -Force",
  "New-Item -Path x.txt -Force:$true",
]) {
  test("write marker: " + c, () => assert.ok(writes(cmd(c)), cmd(c)));
}

for (const c of [
  "New-Item -ItemType Directory -Path d -Force",
  "ni d -it Directory -Force",
  "New-Item -Path d -ItemType Directory -Force",
  "New-Item -Path x.txt",
  "New-Item -Path x.txt -Force:$false",
]) {
  test("no file-write marker: " + c, () => assert.ok(!writes(cmd(c)), cmd(c)));
}

test("with-value form keeps its marker", () => {
  assert.ok(writes(cmd("New-Item x.txt -Value a -Force")));
  assert.ok(writes(cmd("ni x.txt -Value a")));
});
