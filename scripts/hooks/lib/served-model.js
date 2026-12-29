"use strict";
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const UNKNOWN = "unknown";
const NOT_VERIFIED = "served model not verified";
const NOT_DEFINITIONS = new Set(["frontmatter-guide.md"]);
const MODEL_TEXT = new RegExp(
  "^(opus|sonnet|haiku|fable|best|default|inherit|opusplan|" +
    "([a-z]{2,6}\\.)?(anthropic\\.)?claude(-(\\d{1,8}|v\\d|opus|sonnet|haiku|fable|mythos|instant|latest|preview|fast))+(:\\d)?(@\\d{8})?" +
    ")(\\[[A-Za-z0-9]{1,8}\\])?$",
);
const HEX_ID = /^a?[0-9a-f]{6,64}$/;
const NAMED_ID = /^a.*-([0-9a-f]{16})$/;

const SAFE = /^[A-Za-z0-9_.:@-]{1,128}$/;
const safe = (v) => (typeof v === "string" && SAFE.test(v) ? v : null);
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const isoTime = (v) => (typeof v === "string" && ISO_TIME.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);

const modelText = (v) => (typeof v === "string" && v.length <= 100 && MODEL_TEXT.test(v) ? v : null);

const modelList = (values) => (values.every(modelText) ? [...new Set(values)] : []);

const bare = (m) => String(m).toLowerCase().replace(/\[[^\]]*\]$/, "");

function helperKey(id) {
  if (typeof id !== "string" || !id) return null;
  if (HEX_ID.test(id)) return id;
  const named = NAMED_ID.exec(id);
  if (named) return `a${named[1]}`;
  return `h${crypto.createHash("sha256").update(id).digest("hex").slice(0, 16)}`;
}

const catalog = () => require("../../dispatch/catalog");

function catalogModel(model) {
  if (!modelText(model)) return null;
  const id = bare(model);
  return catalog().PROVIDERS.claude.models.find((m) => m.id === id && !m.retired && !m.deprecated) || null;
}

function definitionModel(root, type) {
  if (typeof type !== "string" || !type) return null;
  const fm = require("../../dispatch/frontmatter");
  const found = new Set();
  let unread = false;
  const failed = (e) => {
    if (e.code !== "ENOENT") unread = true;
  };
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      failed(e);
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.endsWith(".md") && !NOT_DEFINITIONS.has(e.name)) {
        try {
          const parsed = fm.parse(fs.readFileSync(full, "utf8").replace(/^\uFEFF/, ""));
          if (fm.getValue(parsed, "name") !== type) continue;
          const model = modelText(String(fm.getValue(parsed, "model") || "").replace(/\s+#.*$/, "").trim());
          if (model && model !== "inherit") found.add(model);
        } catch (err) {
          failed(err);
        }
      }
    }
  };
  walk(path.join(root, ".claude", "agents"));
  if (unread) return undefined;
  return found.size === 1 ? [...found][0] : null;
}

function compare({ served, named, asked }) {
  const ran = (served || []).filter((m) => m && m !== UNKNOWN);
  const wanted = named && named !== "inherit" ? named : asked && asked !== "inherit" ? asked : null;
  if (!ran.length || !wanted) return null;
  let expected = wanted;
  let short = null;
  if (!/^claude-/.test(bare(wanted))) {
    short = bare(wanted);
    expected = catalog().resolveModelAlias(short);
    if (!/^claude-/.test(expected)) return null;
  }
  return {
    differs: ran.some((m) => bare(m) !== bare(expected)),
    expected,
    short,
    from: wanted === named ? "definition" : "asked",
  };
}

function logFile(root) {
  const { PATHS, PROJECT } = require("./paths");
  const file = PATHS.servedModelsLog || path.join(PATHS.runtime, "served-models.jsonl");
  return path.join(root, path.relative(PROJECT, file));
}

const MAX_LOG_BYTES = 8 * 1024 * 1024;
const NO_WAIT = (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0);

function appendLog(root, row) {
  const file = logFile(root);
  const refuse = () => {
    throw new Error("the served-models log is not a plain file inside the project");
  };
  let dir = root;
  for (const part of path.relative(root, path.dirname(file)).split(path.sep).filter(Boolean)) {
    if (part === "..") refuse();
    dir = path.join(dir, part);
    try {
      fs.mkdirSync(dir);
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    if (!fs.lstatSync(dir).isDirectory()) refuse();
  }
  const plain = (st) => st.isFile() && st.nlink === 1;
  try {
    if (!plain(fs.lstatSync(file))) refuse();
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const { O_WRONLY, O_APPEND, O_CREAT } = fs.constants;
  const fd = fs.openSync(file, O_WRONLY | O_APPEND | O_CREAT | NO_WAIT);
  try {
    if (!plain(fs.fstatSync(fd))) refuse();
    fs.writeFileSync(fd, JSON.stringify(row) + "\n");
  } finally {
    fs.closeSync(fd);
  }
}

const checkedRow = (row) => ({
  time: isoTime(row.time),
  session_id: safe(row.session_id),
  helper_id: safe(row.helper_id),
  type: safe(row.type),
  asked: modelText(row.asked),
  named: modelText(row.named),
  served: servedList(row.served).join(", ") || null,
  source: row.source === "agent result" || row.source === "none" ? row.source : null,
});

function readLog(file) {
  let raw;
  try {
    if (!fs.lstatSync(file).isFile()) return [];
    const fd = fs.openSync(file, fs.constants.O_RDONLY | NO_WAIT);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > MAX_LOG_BYTES) return [];
      raw = fs.readFileSync(fd, "utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const rows = [];
  for (const line of raw.split("\n")) {
    try {
      const row = JSON.parse(line);
      if (row && typeof row === "object") rows.push(checkedRow(row));
    } catch {
    }
  }
  return rows;
}

const servedList = (value) => (typeof value === "string" ? modelList(value.split(", ")) : []);

function replies(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split("\n")) {
    if (!line.includes('"assistant"')) continue;
    try {
      const row = JSON.parse(line);
      if (!row || row.type !== "assistant") continue;
      const { id, model, content } = row.message || {};
      if (model !== "<synthetic>") out.push({ id, model: modelText(model) || UNKNOWN, content: Array.isArray(content) ? content.filter(Boolean) : [] });
    } catch {
    }
  }
  return out;
}

function transcriptModels(file) {
  const counts = new Map();
  for (const { model } of replies(file)) counts.set(model, (counts.get(model) || 0) + 1);
  return [...counts].map(([model, n]) => ({ model, replies: n }));
}

function resolved(dir) {
  let at = path.resolve(dir);
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(at), ...rest);
    } catch {
      const up = path.dirname(at);
      if (up === at) return path.join(at, ...rest);
      rest.unshift(path.basename(at));
      at = up;
    }
  }
}

const holds = (folder, dir) => {
  const rel = path.relative(folder, dir);
  return !(rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
};

function gitTop(from) {
  for (let at = from; ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, ".git"))) return at;
    if (path.dirname(at) === at) return null;
  }
}

function projectsDir() {
  const usual = path.join(os.homedir(), ".claude");
  const given = process.env.CLAUDE_CONFIG_DIR;
  if (!given) return path.join(usual, "projects");
  const home = resolved(os.homedir());
  const project = [process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, "..", "..", ".."), gitTop(process.cwd())]
    .filter(Boolean)
    .map(resolved)
    .filter((folder) => !holds(folder, home));
  const inside = [given, path.join(given, "projects")].some((d) => project.some((folder) => holds(folder, resolved(d))));
  return path.join(inside ? usual : given, "projects");
}

const dirs = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
};

function transcriptsIn(folder) {
  let names = [];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return [];
  }
  return names
    .map((n) => /^agent-(.+)\.jsonl$/.exec(n))
    .filter(Boolean)
    .map((m) => ({ id: m[1], file: path.join(folder, m[0]) }));
}

const sessionFolders = (sessionId) =>
  /^[A-Za-z0-9-]{1,80}$/.test(String(sessionId || ""))
    ? dirs(projectsDir()).map((p) => path.join(p, sessionId)).filter((s) => fs.existsSync(path.join(s, "subagents")))
    : [];

function findTranscript(agentId) {
  const key = helperKey(agentId);
  if (!key) return null;
  const found = [];
  for (const project of dirs(projectsDir())) {
    for (const session of dirs(project)) {
      for (const t of transcriptsIn(path.join(session, "subagents"))) {
        if (helperKey(t.id) !== key) continue;
        try {
          found.push({ file: t.file, at: fs.statSync(t.file).mtimeMs });
        } catch {
        }
      }
    }
  }
  found.sort((a, b) => b.at - a.at);
  return found.length ? found[0].file : null;
}

const ID_PLACEHOLDER = "HELPER_ID";
const LOG_ROWS = 50;

function delivered(said) {
  const handback = said.flatMap((r) => r.content).filter((b) => b.type === "tool_use" && b.name === "SubagentHandback").pop();
  if (handback) return String((handback.input && handback.input.message) || "");
  const textOf = (r) => r.content.map((b) => (b.type === "text" ? String(b.text || "") : "")).join("");
  const last = said[said.length - 1];
  if (!last) return "";
  const reply = last.id ? said.filter((r) => r.id === last.id) : [last];
  return reply.some((r) => r.content.some((b) => b.type === "tool_use")) ? "" : reply.map(textOf).join("");
}
const squeeze = (text) => String(text || "").replace(/\s+/g, "");

function servedFor(agentId, review, { role, log } = {}) {
  const wanted = squeeze(review);
  const modelsOf = (transcript) => {
    const said = replies(transcript);
    return squeeze(delivered(said)).includes(wanted) ? modelList(said.map((r) => r.model)) : null;
  };
  const given = agentId && agentId !== ID_PLACEHOLDER;
  const ids = given ? [agentId] : readLog(log).filter((r) => r.type === role && r.helper_id).map((r) => r.helper_id).slice(-LOG_ROWS);
  const own = [...new Set(ids)].map(findTranscript).filter(Boolean);
  const holding = wanted ? own.filter((file) => modelsOf(file)) : [];
  const near = holding.flatMap((file) => transcriptsIn(path.dirname(file)).map((t) => t.file));
  const answers = [...new Set([...holding, ...near])].map(modelsOf).filter(Boolean);
  const served = answers.length && answers.every((models) => models.join() === answers[0].join()) ? answers[0] : [];
  return { served, source: served.length ? "transcript" : "none" };
}

const hasServedFields = (record) => !!record && record.served_model !== undefined;

const TIERS = ["haiku", "sonnet", "opus", "fable"];
const tierOf = (model) => TIERS.indexOf((/^claude-([a-z]+)-/.exec(bare(model)) || [])[1]);

function servedProblem(record) {
  if (!hasServedFields(record)) return null;
  const served = servedList(record.served_model);
  const pinned = tierOf(record.requested_model);
  if (!served.length || pinned < 0 || !served.every((m) => !!catalogModel(m))) return NOT_VERIFIED;
  const other = served.filter((m) => tierOf(m) !== pinned);
  if (!other.length) return null;
  return `${other.some((m) => tierOf(m) < pinned) ? "a lighter model than pinned" : "another tier than pinned"}: ${other.join(", ")}`;
}
const servedVerified = (record) => servedProblem(record) === null;

function modelNote(record) {
  const pinned = (record && (record.requested_model || record.model)) || UNKNOWN;
  const served = hasServedFields(record) ? servedList(record.served_model) : [];
  if (!served.length) return `pinned ${pinned}; served model unknown`;
  return served.every((m) => bare(m) === bare(pinned))
    ? `ran on ${served.join(", ")}`
    : `ran on ${served.join(", ")}, not the pinned ${pinned}`;
}

module.exports = {
  UNKNOWN,
  NOT_VERIFIED,
  ID_PLACEHOLDER,
  safe,
  modelText,
  modelList,
  bare,
  helperKey,
  catalogModel,
  definitionModel,
  compare,
  logFile,
  appendLog,
  readLog,
  servedList,
  transcriptModels,
  transcriptsIn,
  sessionFolders,
  projectsDir,
  findTranscript,
  servedFor,
  hasServedFields,
  servedProblem,
  servedVerified,
  modelNote,
};
