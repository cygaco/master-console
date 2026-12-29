"use strict";

const fs = require("fs");
const path = require("path");
const { readTrustedRecord, INSTALL_RECORD_REL } = require("../lib/install-record");
const { contentHash } = require("../lib/content-hash");
const { hookEntryParts } = require("../../hooks/lib/hook-entry");

const MAX_LIST_BYTES = 32 * 1024 * 1024;
const MAX_LIST_ENTRIES = 200000;
const MAX_RETIRED_BYTES = 4 * 1024 * 1024;

const FRAMEWORK_PLACES = [".claude/agents/", ".claude/commands/", ".claude/hooks/", ".claude/project/"];

const SOURCE_COPY = /^_mc\/(?=(commands|agents)\/)/;

const isFrameworkPlace = (rel) => FRAMEWORK_PLACES.some((place) => rel.startsWith(place));

function readJson(file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > MAX_LIST_BYTES) return null;
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (err) {
    return err.code === "ENOENT" || err.code === "ENOTDIR" ? undefined : null;
  }
}

function relDest(dest) {
  if (typeof dest !== "string") return null;
  const rel = path.posix.normalize(dest.replace(/\\/g, "/"));
  return /^(\/|[A-Za-z]:|\.\.?$|\.\.\/)|\/$/.test(rel) ? null : rel;
}

const entries = (value) => (Array.isArray(value) ? value : []);
const isObject = (value) => Object.prototype.toString.call(value) === "[object Object]";
const isCollection = (value) => Array.isArray(value) || isObject(value);

const gathered = (arrays) =>
  arrays.reduce((count, array) => count + array.length, 0) > MAX_LIST_ENTRIES ? null : arrays.flat();

function inReleaseList(list) {
  const assets = list.assets ?? {};
  if (!isCollection(assets) || (Array.isArray(assets) && assets.length > MAX_LIST_ENTRIES)) return null;
  const arrays = [...Object.values(assets), list.generated_files ?? []];
  return arrays.every(Array.isArray) ? gathered(arrays) : null;
}
function inRecord(record) {
  if (record.installInProgress === true) return undefined;
  const found = [record.assets ?? [], record.generated ?? []];
  return found.every(isCollection) ? gathered(found.map(entries)) : null;
}

function destsIn(file, collect) {
  const list = readJson(file);
  if (list === undefined) return undefined;
  const named = list ? collect(list) : [];
  if (named === undefined) return undefined;
  if (named === null) return null;
  const dests = new Set(named.map((e) => relDest(typeof e === "string" ? e : e?.dest)).filter(Boolean));
  return dests.size ? dests : null;
}

function retiredIn(file) {
  const list = readJson(file);
  if (list === undefined) return undefined;
  if (list?.$schema !== "mc/retired-files/v1") return null;
  if (Object.prototype.toString.call(list.files) !== "[object Object]") return null;
  const all = Object.entries(list.files);
  const usable = ([rel, entry]) =>
    relDest(rel) === rel &&
    asVersion(entry?.last) &&
    Array.isArray(entry.sha256) &&
    entry.sha256.length &&
    entry.sha256.every((hash) => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash));
  return all.length && all.length <= MAX_LIST_ENTRIES && all.every(usable) ? new Map(all.map(([rel, entry]) => [rel, entry.sha256])) : null;
}

function hasContent(file, hashes) {
  try {
    return fs.statSync(file).size <= MAX_RETIRED_BYTES && hashes.includes(contentHash(file));
  } catch {
    return false;
  }
}

const retiredList = (root) => retiredIn(path.join(root, "framework", "retired-files.json"));
const listOf = (root, version) => path.join(root, "framework", "releases", version, "framework-manifest.json");

function withOwn(dests, release) {
  for (const name of ["framework-manifest.json", "checksums.json"]) dests?.add(`framework/releases/${release}/${name}`);
  return dests;
}

const asVersion = (value) => (typeof value === "string" && /^\d[0-9A-Za-z.+-]*$/.test(value) ? value : null);

const installedRelease = (root) => asVersion(readTrustedRecord(root)?.installedVersion);

const NAMED = 20;
function namedLines(leftovers = [], changed = []) {
  const line = (what, paths) => {
    const names = paths.filter((rel) => !rel.startsWith("framework/releases/"));
    const more = names.length > NAMED ? ` and ${names.length - NAMED} more` : "";
    return names.length ? [`  ${what}: ${names.slice(0, NAMED).join(", ")}${more}`] : [];
  };
  return [
    ...line("left over", leftovers),
    ...line("at a path an earlier release used (changed by you, or your own)", changed),
  ];
}

function installedList(root, release) {
  const version = release === undefined || release === null ? installedRelease(root) : asVersion(release);
  const dests = version ? destsIn(listOf(root, version), inReleaseList) : null;
  return dests?.has("version.json") ? { version, dests: withOwn(dests, version) } : null;
}

const LOADED = [
  [/^\.claude\/(commands\/.+|skills\/[^/]+\/SKILL)\.md$/, "a skill"],
  [/^\.claude\/agents\/.+\.md$/, "an agent"],
];
const SCRIPT_FILE = /\.(c?js|mjs|ts|sh|ps1|py)$/;
const INSTRUCTION_FILES = ["CLAUDE.md", "AGENTS.md", "GEMINI.md"];
const SETTINGS_FILES = [".claude/settings.json", ".claude/settings.local.json"];
const PROJECT_DIR = /^(\$\{CLAUDE_PROJECT_DIR\}|\$env:CLAUDE_PROJECT_DIR|\$CLAUDE_PROJECT_DIR|%CLAUDE_PROJECT_DIR%)\//;

function hookPaths(root) {
  const rootDir = `${path.resolve(root).replace(/\\/g, "/")}/`;
  const slashed = (text) => (typeof text === "string" ? text.replace(/\\/g, "/") : "");
  const words = (command) =>
    (slashed(command).match(/(?:"[^"]*"|'[^']*'|[^\s"';&|()=]+)+/g) || []).map((word) => word.replace(/["']/g, ""));
  const hooksIn = (file) => {
    const hooks = readJson(path.join(root, file))?.hooks;
    return isCollection(hooks) ? Object.values(hooks) : [];
  };
  const named = SETTINGS_FILES.flatMap(hooksIn)
    .flatMap(entries)
    .flatMap((block) => entries(block?.hooks))
    .flatMap((handler) => {
      const [commandText, argList] = hookEntryParts(handler);
      return [...argList.map(slashed), ...words(commandText)];
    });
  const inProject = (word) => (word.startsWith(rootDir) ? word.slice(rootDir.length) : word.replace(PROJECT_DIR, ""));
  return new Set(named.map((word) => relDest(inProject(word))));
}

function isPlainFile(root, rel) {
  const parts = rel.split("/");
  try {
    return parts.every((_, i) => {
      const st = fs.lstatSync(path.join(root, ...parts.slice(0, i + 1)));
      return i === parts.length - 1 ? st.isFile() : st.isDirectory();
    });
  } catch {
    return false;
  }
}

function leftoverLine(rel, hooked) {
  if (INSTRUCTION_FILES.includes(rel))
    return `an instruction file that a past release retired is still installed, and an AI tool may still read it: ${rel}; delete it by hand`;
  const what = LOADED.find(([pattern]) => pattern.test(rel))?.[1] || (SCRIPT_FILE.test(rel) && hooked.has(rel) && "a hook");
  return what && `${what} that a past release retired is still installed, and Claude Code still loads it: ${rel}; delete it by hand`;
}

function loadedLeftovers(root, release) {
  try {
    const installed = installedList(root, release);
    const retired = installed && retiredList(root);
    if (!retired) return [];
    const hooked = hookPaths(root);
    const lines = [...retired.keys()].sort().flatMap((rel) => {
      if (installed.dests.has(rel) || rel === INSTALL_RECORD_REL) return [];
      const line = leftoverLine(rel, hooked);
      return line && isPlainFile(root, rel) && hasContent(path.join(root, rel), retired.get(rel)) ? [line] : [];
    });
    return lines.length > NAMED ? [...lines.slice(0, NAMED), `and ${lines.length - NAMED} more`] : lines;
  } catch {
    return [];
  }
}

function publishedRetired(root) {
  const retired = retiredList(root);
  return (rel) => {
    const hashes = retired?.get(rel.replace(SOURCE_COPY, ".claude/"));
    return Boolean(hashes) && hasContent(path.join(root, rel), hashes);
  };
}

function releaseFiles(root, release) {
  const releases = path.join(root, "framework", "releases");
  const installed = installedList(root, release);
  const sourceOf = (rel) => rel.replace(SOURCE_COPY, ".claude/");
  if (!installed) {
    const retired = retiredList(root);
    const judge = () => "cannot-tell";
    const leftOut = (rel) => Boolean(retired?.has(sourceOf(rel)));
    return Object.assign(judge, { fromLists: judge, changedAtRetiredPath: () => false, leftOut });
  }
  const { version, dests: current } = installed;

  let earlier = null;
  const readEarlier = () => {
    const all = new Set();
    const retired = retiredList(root);
    let unread = retired === null;
    const add = (dests) => {
      if (dests === null) unread = true;
      else for (const dest of dests || []) all.add(dest);
    };
    add(destsIn(path.join(root, ".claude", "framework-installed.json"), inRecord));
    try {
      for (const name of fs.readdirSync(releases)) {
        if (name !== version) add(withOwn(destsIn(listOf(root, name), inReleaseList), name));
      }
    } catch {
      unread = true;
    }
    return { all, unread, retired: retired || new Map() };
  };

  const fromLists = (rel) => {
    if (current.has(rel) || rel === INSTALL_RECORD_REL) return "shipped";
    earlier = earlier || readEarlier();
    if (earlier.all.has(rel)) return "leftover";
    return earlier.unread ? "cannot-tell" : "own";
  };
  const contents = new Map();
  const retiredContent = (rel) => {
    const source = sourceOf(rel);
    if (source !== rel && fromLists(source) === "shipped") return undefined;
    const hashes = earlier.retired.get(source);
    if (hashes && !contents.has(rel)) contents.set(rel, hasContent(path.join(root, rel), hashes));
    return contents.get(rel);
  };
  const unnamed = (answer) => answer === "own" || answer === "cannot-tell";

  const judge = (rel) => {
    const answer = fromLists(rel);
    return unnamed(answer) && retiredContent(rel) ? "leftover" : answer;
  };
  judge.fromLists = fromLists;
  judge.changedAtRetiredPath = (rel) => unnamed(fromLists(rel)) && retiredContent(rel) === false;
  judge.leftOut = (rel) => judge(rel) === "leftover" || judge.changedAtRetiredPath(rel);
  return judge;
}

module.exports = { releaseFiles, publishedRetired, installedRelease, isFrameworkPlace, namedLines, loadedLeftovers, FRAMEWORK_PLACES };
