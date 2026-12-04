"use strict";
const fs = require("fs");
const path = require("path");

const recordFile = (root) => path.join(root, ".claude", "runtime", "permissions-choice.jsonl");

function appendChoice(root, entry) {
  const file = recordFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(entry) + "\n");
}

function readAdded(root) {
  let text;
  try {
    text = fs.readFileSync(recordFile(root), "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  const added = new Set();
  for (const line of text.split("\n")) {
    try {
      const list = JSON.parse(line).added;
      if (Array.isArray(list)) for (const rule of list) if (typeof rule === "string") added.add(rule);
    } catch {
    }
  }
  return [...added];
}

module.exports = { recordFile, appendChoice, readAdded };
