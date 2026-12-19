"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const TABLE = "framework/state-table.json";
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));

const registry = readJson("framework/paths.registry.json").paths;
const table = readJson(TABLE);
const rowKeys = new Set(table.rows.map((r) => r.registryKey).filter((k) => k !== null));
const leftKeys = table.leftOut.map((e) => e.key);

const namesState = (entry) => entry.mutable === true || entry.owner === "runtime" || entry.owner === "generated";

const texts = new Map();
function textOf(rel) {
  if (!texts.has(rel)) {
    let text = null;
    try {
      text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    } catch {
    }
    texts.set(rel, text);
  }
  return texts.get(rel);
}

const none = (lines) => assert.ok(lines.length === 0, `\n${lines.join("\n")}`);

test("every registry key that names state is a row or is left out with a reason", () => {
  const excused = new Set(table.leftOut.filter((e) => typeof e.reason === "string" && e.reason.trim()).map((e) => e.key));
  none(
    Object.entries(registry)
      .filter(([k, v]) => namesState(v) && !rowKeys.has(k) && !excused.has(k))
      .map(([k, v]) => `registry key ${k} (${v.path}) names state: add a row for it to ${TABLE}, or list it under leftOut with its reason`),
  );
});

test("the table names no key the paths registry lacks", () => {
  none(
    [...rowKeys, ...leftKeys]
      .filter((k) => !Object.prototype.hasOwnProperty.call(registry, k))
      .map((k) => `${TABLE} names the key ${k}, which framework/paths.registry.json lacks: correct the key or remove the entry`),
  );
});

test("no key is both in a row and left out", () => {
  none(
    leftKeys
      .filter((k) => rowKeys.has(k))
      .map((k) => `${TABLE} has ${k} both in a row and under leftOut: remove it from leftOut`),
  );
});

test("every reader, writer and guard file exists and contains its symbol", () => {
  const lines = [];
  for (const row of table.rows) {
    for (const part of ["readers", "writer", "guard"]) {
      for (const { file, symbol } of row[part]) {
        const text = textOf(file);
        if (text === null) lines.push(`${row.path}: ${part} file ${file} does not exist: point the row in ${TABLE} at the file that does this now`);
        else if (!symbol || !text.includes(symbol)) lines.push(`${row.path}: ${part} file ${file} does not contain "${symbol}": put the current name in the row in ${TABLE}`);
      }
    }
  }
  none(lines);
});

const PUBLISHING_TREE = fs.existsSync(path.join(ROOT, "scripts", "public-repo"));

test("every pinning test file exists and contains its title", (t) => {
  const lines = [];
  for (const row of table.rows) {
    for (const { file, title } of row.pinnedBy) {
      const text = textOf(file);
      if (text === null && !PUBLISHING_TREE) t.diagnostic(`${row.path}: test file ${file} is not in this copy: not read`);
      else if (text === null) lines.push(`${row.path}: test file ${file} does not exist: point pinnedBy in ${TABLE} at the file that contains the test`);
      else if (!title || !text.includes(title)) lines.push(`${row.path}: ${file} has no test titled "${title}": put the exact current title in ${TABLE}`);
    }
  }
  none(lines);
});
