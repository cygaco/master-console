"use strict";
const fs = require("fs");
const path = require("path");

const FILES = ["settings.json", "settings.local.json"];
const KEYS = ["allow", "deny", "ask"];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function readConfirmed(root) {
  const found = { allow: new Set(), deny: new Set(), ask: new Set() };
  for (const name of FILES) {
    let settings;
    try {
      const text = fs.readFileSync(path.join(root, ".claude", name), "utf8");
      settings = JSON.parse(text.replace(/^﻿/, ""));
    } catch (e) {
      if (e && e.code === "ENOENT") continue;
      return null;
    }
    if (!isObject(settings)) return null;
    if (settings.permissions === undefined) continue;
    if (!isObject(settings.permissions)) return null;
    for (const key of KEYS) {
      const rules = settings.permissions[key];
      if (rules === undefined) continue;
      if (!Array.isArray(rules) || !rules.every((r) => typeof r === "string")) return null;
      for (const rule of rules) found[key].add(rule);
    }
  }
  return { allow: [...found.allow], deny: [...found.deny], ask: [...found.ask] };
}

function rulesToAsk(committedTexts, confirmedAllow) {
  const held = new Set(confirmedAllow);
  const extra = new Set();
  for (const text of committedTexts) {
    let rules;
    try {
      rules = JSON.parse(text.replace(/^﻿/, "")).permissions.allow;
    } catch {
      continue;
    }
    if (!Array.isArray(rules)) continue;
    for (const rule of rules) if (typeof rule === "string" && !held.has(rule)) extra.add(rule);
  }
  return [...extra];
}

module.exports = { readConfirmed, rulesToAsk };
