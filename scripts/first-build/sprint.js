"use strict";
const path = require("node:path");
const safefs = require("../hooks/lib/plain/safefs");
const { PROJECT, PATHS } = require("../hooks/lib/paths.generated.js");
const { readYamlMaybe } = require("../sprint/fs");

const RECORDS = ".mc/sprint";
const CLOSED = new Set(["closed", "done", "retrospected", "released", "superseded", "abandoned"]);
const SPRINT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function readTracker(root, rel) {
  try {
    const file = safefs.assertInside(root, rel);
    if (safefs.readCapped(file, 2 * 1024 * 1024) === null) return null;
    return readYamlMaybe(file);
  } catch {
    return null;
  }
}

const text = (v) => (typeof v === "string" ? v.trim() : "");

const REQUEST_CAP = 3000;

function openSprint(root, id) {
  if (typeof id !== "string" || !SPRINT_ID.test(id)) return { why: "no sprint id was given in the expected form" };
  const reg = readTracker(root, path.relative(PROJECT, PATHS.sprintActiveRegistry));
  const entry = reg && Array.isArray(reg.sprints) ? reg.sprints.find((s) => s && s.id === id) : null;
  if (!entry) return { why: `the sprint registry holds no sprint ${id}` };
  const status = text(entry.status).toLowerCase();
  if (!status || CLOSED.has(status)) return { why: `sprint ${id} is not open (status: ${status || "none"})` };
  const own = readTracker(root, path.join(path.relative(PROJECT, PATHS.sprintSprints), id, "current.yaml")) || {};
  const request = text(own.request).slice(0, REQUEST_CAP);
  const brief = [
    ["Sprint", text(own.title) || text(entry.title)],
    ["Request", request],
  ].filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n");
  return { brief: brief || "(the sprint's record names no title or request)", request: Boolean(request) };
}

function sprintArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--sprint") return argv[i + 1] || "";
    if (argv[i].startsWith("--sprint=")) return argv[i].slice("--sprint=".length);
  }
  return undefined;
}

module.exports = { RECORDS, openSprint, sprintArg };
