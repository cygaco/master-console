"use strict";

const fs = require("fs");
const path = require("path");
const cp = require("child_process");

const MIN_CLAUDE_CODE_VERSION = "2.1.139";
const PROJECT_DIR_TOKEN = "$" + "{CLAUDE_PROJECT_DIR}";

const _list = JSON.parse(fs.readFileSync(path.join(__dirname, "legacy-hook-commands.json"), "utf8"));
const _scriptByCommand = new Map(_list.commands.map((c) => [c.command, c.script]));
const LEGACY_FRAMEWORK_COMMANDS = Object.freeze(_list.commands.map((c) => c.command));

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPlain = (o) => o !== null && typeof o === "object" && !Array.isArray(o);

function execHookEntry(scriptRel, extra = {}) {
  if (typeof scriptRel !== "string" || scriptRel === "") throw new Error("scriptRel must be a non-empty string");
  if (scriptRel.includes("\\")) throw new Error("scriptRel must use forward slashes");
  if (scriptRel.startsWith("/") || /^[A-Za-z]:/.test(scriptRel)) throw new Error("scriptRel must be relative");
  if (scriptRel.split("/").includes("..")) throw new Error("scriptRel must not contain ..");
  if (!isPlain(extra)) throw new Error("extra must be an object");
  for (const k of ["type", "command", "args"]) {
    if (has(extra, k)) throw new Error("extra may not set " + k);
  }
  return { type: "command", command: "node", args: [PROJECT_DIR_TOKEN + "/" + scriptRel], ...extra };
}

function hookEntryText(h) {
  if (!isPlain(h)) return "";
  const parts = [];
  if (typeof h.command === "string") parts.push(h.command);
  if (Array.isArray(h.args)) for (const a of h.args) if (typeof a === "string") parts.push(a);
  return parts.join(" ");
}

function hookEntryParts(h) {
  if (!isPlain(h)) return ["", []];
  return [typeof h.command === "string" ? h.command : "", Array.isArray(h.args) ? h.args.filter((x) => typeof x === "string") : []];
}

function hookEntryIdentity(h) {
  return JSON.stringify(Array.isArray(h.args) ? [h.type, h.command, h.args] : [h.type, h.command]);
}

function isLegacyFrameworkEntry(h) {
  if (!isPlain(h)) return false;
  if (!has(h, "type") || h.type !== "command") return false;
  if (has(h, "args")) return false;
  if (!has(h, "command") || typeof h.command !== "string") return false;
  return _scriptByCommand.has(h.command);
}

function toExecEntry(h) {
  if (!isLegacyFrameworkEntry(h)) throw new Error("not a legacy framework hook entry");
  const script = _scriptByCommand.get(h.command);
  const out = {};
  for (const k of Object.keys(h)) {
    if (k === "command") {
      out.command = "node";
      out.args = [PROJECT_DIR_TOKEN + "/" + script];
    } else {
      out[k] = h[k];
    }
  }
  return out;
}

const BARE = /\$CLAUDE_PROJECT_DIR(?!\w)/;

function projectDirWarning(h) {
  if (!isPlain(h)) return null;
  if (Array.isArray(h.args)) {
    const texts = [h.command, ...h.args].filter((s) => typeof s === "string");
    if (texts.some((s) => BARE.test(s))) {
      if (typeof h.command === "string" && /^(?:.*[\\/])?(?:ba)?sh(?:\.exe)?$/i.test(h.command)) {
        const i = h.args.indexOf("-c");
        if (i >= 0 && typeof h.args[i + 1] === "string" && BARE.test(h.args[i + 1])) return null;
      }
      return "will not run: the exec form does not expand $CLAUDE_PROJECT_DIR";
    }
    return null;
  }
  if (typeof h.command === "string" && BARE.test(h.command)) return "will not run on Windows without Git Bash";
  return null;
}

function defaultRun() {
  return require("./tool-path").spawnTool("claude", ["--version"], { shims: true, encoding: "utf8", timeout: 15000 });
}

function cmpVersion(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

function checkClaudeCodeVersion({ run } = {}) {
  const unread = {
    found: false, version: null, ok: null,
    message: "Could not read the Claude Code version. Hooks will not run on Claude Code older than " + MIN_CLAUDE_CODE_VERSION + ".",
  };
  let r;
  try { r = (run || defaultRun)(); } catch (e) { return unread; }
  if (!r || r.error || r.status !== 0 || typeof r.stdout !== "string") return unread;
  const first = r.stdout.split(/\r?\n/).find((l) => l.trim() !== "");
  const m = first && first.match(/^\s*(\d+)\.(\d+)\.(\d+)(?!\d)/);
  if (!m) return unread;
  const version = m[1] + "." + m[2] + "." + m[3];
  const cur = [Number(m[1]), Number(m[2]), Number(m[3])];
  const min = MIN_CLAUDE_CODE_VERSION.split(".").map(Number);
  if (cmpVersion(cur, min) < 0) {
    return {
      found: true, version, ok: false,
      message: "Claude Code " + version + " is installed. Hooks need " + MIN_CLAUDE_CODE_VERSION + " or later. Update it with: claude update",
    };
  }
  return { found: true, version, ok: true, message: "Claude Code " + version + " is new enough for hooks." };
}

module.exports = {
  MIN_CLAUDE_CODE_VERSION,
  execHookEntry,
  hookEntryText,
  hookEntryParts,
  hookEntryIdentity,
  LEGACY_FRAMEWORK_COMMANDS,
  isLegacyFrameworkEntry,
  toExecEntry,
  projectDirWarning,
  checkClaudeCodeVersion,
};
