
const fs = require("fs");
const path = require("path");
const { PROJECT } = require("./paths");

const REGISTRY_FILE = path.join(
  PROJECT,
  ".claude",
  "agents",
  "_org",
  "mode-lifecycle.json",
);

const FALLBACK = {
  solo: {
    name: "solo",
    answers_to: ["solo"],
    shown: true,
    can_default: false,
    roster: [],
    requires_team: false,
  },
  adhoc: {
    name: "vibe",
    answers_to: ["vibe", "adhoc"],
    shown: true,
    can_default: true,
    session_brief: ".claude/commands/mode/vibe.md",
    roster: ["alpha", "beta", "gamma"],
    requires_team: false,
  },
  oneshot: {
    name: "oneshot",
    answers_to: ["oneshot"],
    shown: false,
    can_default: false,
    roster: ["delta"],
    requires_team: false,
  },
  sprint: {
    name: "agile",
    answers_to: ["agile", "sprint"],
    shown: true,
    can_default: false,
    roster: ["alpha", "epsilon", "beta"],
    requires_team: true,
  },
};
const FALLBACK_UNKNOWN_RUNS_AS = "solo";

const MODE = Object.freeze({
  SOLO: "solo",
  VIBE: "adhoc",
  AGILE: "sprint",
  ONESHOT: "oneshot",
});

function ids() {
  return Object.keys(FALLBACK);
}

const MAX_BYTES = 64 * 1024;

const READ_FLAGS =
  fs.constants.O_RDONLY |
  (fs.constants.O_NONBLOCK || 0) |
  (fs.constants.O_NOFOLLOW || 0);

function readOpened(fd) {
  if (!fs.fstatSync(fd).isFile()) return null;
  const buf = Buffer.alloc(MAX_BYTES + 1);
  let size = 0;
  let got;
  do {
    got = fs.readSync(fd, buf, size, buf.length - size, null);
    size += got;
  } while (got > 0 && size < buf.length);
  return size > MAX_BYTES ? null : buf.toString("utf8", 0, size);
}

function loadDoc(registryPath) {
  let fd;
  try {
    if (!fs.lstatSync(registryPath).isFile()) return null;
    fd = fs.openSync(registryPath, READ_FLAGS);
    return JSON.parse(readOpened(fd));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function loadModes(registryPath = REGISTRY_FILE) {
  const doc = loadDoc(registryPath);
  if (doc && doc.modes && typeof doc.modes === "object") return doc.modes;
  return null;
}

function isWellFormedEntry(e) {
  return (
    !!e &&
    typeof e === "object" &&
    !Array.isArray(e) &&
    Array.isArray(e.roster) &&
    e.roster.every((r) => typeof r === "string") &&
    typeof e.requires_team === "boolean"
  );
}

const NAME_FIELDS = {
  name: (v) => typeof v === "string" && v.length > 0,
  answers_to: (v) =>
    Array.isArray(v) && v.length > 0 && v.every((w) => typeof w === "string"),
  shown: (v) => typeof v === "boolean",
  can_default: (v) => typeof v === "boolean",
};

function nameField(modes, id, key) {
  const e = modes && modes[id];
  return isWellFormedEntry(e) && NAME_FIELDS[key](e[key])
    ? e[key]
    : FALLBACK[id][key];
}

const normalizeWord = (word) => String(word || "").trim().toLowerCase();

function resolveId(word, registryPath) {
  if (typeof word !== "string") return null;
  const w = normalizeWord(word);
  if (ids().includes(w)) return w;
  const modes = loadModes(registryPath);
  const claims = (list) => list.some((x) => normalizeWord(x) === w);
  const claimants = ids().filter((id) => claims(nameField(modes, id, "answers_to")));
  if (claimants.length === 1) return claimants[0];
  if (claimants.length === 0) return null;
  return ids().find((id) => claims(FALLBACK[id].answers_to)) || null;
}

function nameOf(id, registryPath = REGISTRY_FILE) {
  if (!ids().includes(id)) return null;
  return nameField(loadModes(registryPath), id, "name");
}

function resolveName(word, registryPath = REGISTRY_FILE) {
  const id = resolveId(word, registryPath);
  return id ? { id, name: nameOf(id, registryPath) } : null;
}

function shownIds(registryPath = REGISTRY_FILE) {
  const modes = loadModes(registryPath);
  return ids().filter((id) => nameField(modes, id, "shown"));
}

function defaultId(registryPath = REGISTRY_FILE) {
  const modes = loadModes(registryPath);
  const found = ids().filter((id) => nameField(modes, id, "can_default"));
  return found.length === 1 ? found[0] : MODE.VIBE;
}

function unknownRunsAs(registryPath = REGISTRY_FILE) {
  const doc = loadDoc(registryPath);
  const id = doc && doc.unknown_runs_as;
  return ids().includes(id) && id !== defaultId(registryPath)
    ? id
    : FALLBACK_UNKNOWN_RUNS_AS;
}

const BRIEF_PAGE = /^\.claude\/commands\/mode\/[A-Za-z0-9_-]+\.md$/;
const isBriefPage = (v) => typeof v === "string" && BRIEF_PAGE.test(v);

function sessionBriefPage(id, registryPath = REGISTRY_FILE) {
  if (id !== defaultId(registryPath)) return null;
  const e = loadModes(registryPath)?.[id];
  if (isWellFormedEntry(e) && isBriefPage(e.session_brief)) return e.session_brief;
  return FALLBACK[id].session_brief || null;
}

const SHIPPED_BRIEF_PAGE = FALLBACK[MODE.VIBE].session_brief;

function readBriefPage(root, page) {
  if (page !== SHIPPED_BRIEF_PAGE) return null;
  let fd;
  try {
    const { assertInside } = require("./plain/safefs");
    fd = fs.openSync(assertInside(root, page, "file"), READ_FLAGS);
    return readOpened(fd);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function modeEntry(mode, registryPath = REGISTRY_FILE) {
  const m = resolveId(mode, registryPath);
  if (!m) return null;
  const modes = loadModes(registryPath);
  if (modes && isWellFormedEntry(modes[m])) return modes[m];
  return FALLBACK[m];
}

function roster(mode, registryPath = REGISTRY_FILE) {
  const e = modeEntry(mode, registryPath);
  return e && Array.isArray(e.roster) ? e.roster.slice() : [];
}

function faces(mode, registryPath = REGISTRY_FILE) {
  return roster(mode, registryPath).filter(
    (r) => String(r).toLowerCase() !== "alpha",
  );
}

function requiresTeam(mode, registryPath = REGISTRY_FILE) {
  const e = modeEntry(mode, registryPath);
  return !!(e && e.requires_team);
}

function allFaces(registryPath = REGISTRY_FILE) {
  const modeKeys = ids();
  const set = new Set();
  for (const m of modeKeys) {
    for (const r of roster(m, registryPath)) {
      const id = String(r).toLowerCase();
      if (id !== "alpha") set.add(id);
    }
  }
  return set;
}

module.exports = {
  REGISTRY_FILE,
  FALLBACK,
  FALLBACK_UNKNOWN_RUNS_AS,
  MODE,
  ids,
  resolveName,
  nameOf,
  shownIds,
  defaultId,
  unknownRunsAs,
  isBriefPage,
  SHIPPED_BRIEF_PAGE,
  sessionBriefPage,
  readBriefPage,
  loadModes,
  modeEntry,
  roster,
  faces,
  requiresTeam,
  allFaces,
};
