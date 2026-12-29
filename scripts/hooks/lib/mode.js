
const fs = require("fs");
const path = require("path");
const { PROJECT } = require("./paths");
const {
  MODE,
  resolveName,
  nameOf,
  defaultId,
  unknownRunsAs,
} = require("./mode-lifecycle");

function modeFileOf(projectDir = PROJECT) {
  return path.join(projectDir, ".claude", "runtime", "mode.json");
}

const MAX_SAVED_BYTES = 64 * 1024;

const READ_FLAGS =
  fs.constants.O_RDONLY |
  (fs.constants.O_NONBLOCK || 0) |
  (fs.constants.O_NOFOLLOW || 0);

const notPlain = () =>
  new Error("the saved mode file is not a plain file of at most 64 KB");

function readModeMarker(projectDir = PROJECT) {
  const file = modeFileOf(projectDir);
  const runtime = path.dirname(file);
  for (const folder of [path.dirname(runtime), runtime]) {
    if (fs.lstatSync(folder).isSymbolicLink()) throw notPlain();
  }
  if (!fs.lstatSync(file).isFile()) throw notPlain();
  const fd = fs.openSync(file, READ_FLAGS);
  try {
    if (!fs.fstatSync(fd).isFile()) throw notPlain();
    const buf = Buffer.alloc(MAX_SAVED_BYTES + 1);
    let size = 0;
    let got;
    do {
      got = fs.readSync(fd, buf, size, buf.length - size, null);
      size += got;
    } while (got > 0 && size < buf.length);
    if (size > MAX_SAVED_BYTES) throw notPlain();
    return JSON.parse(buf.toString("utf8", 0, size));
  } finally {
    fs.closeSync(fd);
  }
}

const FIRST_BUILD = "first-build";

function isFirstBuildLegacy(doc) {
  return doc?.mode === MODE.SOLO && doc?.enteredBy === FIRST_BUILD;
}

const MODE_FILE = modeFileOf();
const SESSION_FILE = path.join(PROJECT, ".claude", "runtime", ".session-id");

function readModeFile() {
  try {
    if (!fs.existsSync(MODE_FILE)) return null;
    const doc = readModeMarker();
    if (typeof doc?.mode === "string") return doc.mode.toLowerCase();
    return null;
  } catch {
    return null;
  }
}

function getCurrentSessionId() {
  try {
    if (fs.existsSync(SESSION_FILE)) {
      return fs.readFileSync(SESSION_FILE, "utf8").trim();
    }
  } catch {
  }
  return "";
}

function adhocHeartbeatMatches() {
  try {
    const home = process.env.HOME || process.env.USERPROFILE || "";
    const hb = path.join(home, ".claude", "teams", "adhoc", "heartbeat.json");
    if (!fs.existsSync(hb)) return false;
    const doc = JSON.parse(fs.readFileSync(hb, "utf8"));
    const sid = getCurrentSessionId();
    return Boolean(sid) && doc.sessionId === sid;
  } catch {
    return false;
  }
}

function readSavedMode(projectDir) {
  try {
    const doc = readModeMarker(projectDir);
    const raw = doc?.mode;
    if (typeof raw !== "string" || !raw) return { state: "damaged" };
    return isFirstBuildLegacy(doc)
      ? { state: "saved", raw, firstBuildLegacy: true }
      : { state: "saved", raw };
  } catch (e) {
    return { state: e.code === "ENOENT" ? "unset" : "damaged" };
  }
}

const PLAIN_WORD = /^[a-z0-9]{1,24}$/;
const RUNS_AS_SOLO =
  "so this session runs as solo and starts nothing on its own. Choose one with /mode:vibe, /mode:agile or /mode:solo.";

function resolveSavedMode(projectDir) {
  const saved = readSavedMode(projectDir);
  const result = (id, source, notice = null) => ({
    id,
    name: nameOf(id),
    source,
    notice,
  });
  if (saved.state === "unset") return result(defaultId(), "unset");
  if (saved.state === "damaged") {
    return result(
      unknownRunsAs(),
      "damaged",
      `The saved mode file could not be read, ${RUNS_AS_SOLO}`,
    );
  }
  if (saved.firstBuildLegacy) return result(MODE.VIBE, "saved");
  const exact = saved.raw === saved.raw.trim();
  const known = exact ? resolveName(saved.raw) : null;
  if (known) return result(known.id, "saved");
  const word = saved.raw.toLowerCase();
  const what = PLAIN_WORD.test(word)
    ? `"${word}" is not a mode`
    : "is not one";
  return result(
    unknownRunsAs(),
    "unknown",
    `The saved mode ${what} this version knows, ${RUNS_AS_SOLO}`,
  );
}

function getMode() {
  return resolveSavedMode().id;
}

const isAdhoc = () => getMode() === MODE.VIBE;
const isOneshot = () => getMode() === MODE.ONESHOT;
const isSprint = () => getMode() === MODE.AGILE;
const isSolo = () => getMode() === MODE.SOLO;
const isVibe = isAdhoc;
const isAgile = isSprint;

module.exports = {
  FIRST_BUILD,
  isFirstBuildLegacy,
  getMode,
  modeFileOf,
  readModeMarker,
  readSavedMode,
  resolveSavedMode,
  isVibe,
  isAgile,
  isAdhoc,
  isOneshot,
  isSprint,
  isSolo,
  readModeFile,
  getCurrentSessionId,
  adhocHeartbeatMatches,
};
