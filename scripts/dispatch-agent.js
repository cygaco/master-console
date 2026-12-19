#!/usr/bin/env node

const mcEnv = require("./hooks/lib/mc-env");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const {
  runProvider,
  providerForRoleStrict,
  providerAvailable,
  parseProviderJson,
} = require("./hooks/lib/providers");
const { PATHS } = require("./hooks/lib/paths");
const {
  acquireSlotSync,
  releaseSlot,
} = require("./hooks/lib/concurrency-lock");
const { record: recordProviderTrace } = require("./agents/provider-trace");
const {
  startedRow,
  quotaField,
} = require("./dispatch/dispatch-record-fields");

const PROVIDER_TOOL_ID = { openai: "codex", antigravity: "agy" };
function providerToolId(provider) {
  return PROVIDER_TOOL_ID[provider] ?? provider;
}

function observedCompletionFields(requestedProvider, result) {
  const observedProvider = result && result.provider;
  const hasObserved = typeof observedProvider === "string" && observedProvider.length > 0;
  const provider = hasObserved ? observedProvider : requestedProvider;
  const isAgy = provider === "antigravity";
  const authFallback = isAgy ? (result && result.auth_fallback) : undefined;
  const authFallbackActive = authFallback !== undefined && authFallback !== false;
  const fallback = !!(result && (result.fallback || result.quotaFallbackFrom)) || !hasObserved || authFallbackActive;
  return {
    provider,
    tool_id: providerToolId(provider),
    fallback,
    ...(authFallback !== undefined ? { auth_fallback: authFallback } : {}),
  };
}

function failureRecordFields(result) {
  if (result && result.ok) return { exit_code: 0 };
  const failure = result && result.failure && typeof result.failure === "object" ? result.failure : null;
  const real = failure ? failure.exit_code : null;
  const kind = failure && typeof failure.kind === "string" && failure.kind ? failure.kind : null;
  return {
    exit_code: Number.isInteger(real) && real !== 0 ? real : 1,
    ...(kind ? { failure_kind: kind } : {}),
  };
}

function finalMessageRecordFields(result) {
  if (!result || result.provider !== "openai") return {};
  return {
    final_message_written: typeof result.final_message_written === "boolean" ? result.final_message_written : null,
  };
}

function agyRunEvidenceFields(observedProvider, result) {
  if (observedProvider !== "antigravity" || !result || result.agy_pid === undefined) return {};
  return {
    agy_pid: Number.isInteger(result.agy_pid) && result.agy_pid > 0 ? result.agy_pid : null,
    agy_run_log: typeof result.agy_run_log === "string" && /^cli-\d{8}_\d{6}\.log$/.test(result.agy_run_log) ? result.agy_run_log : null,
    ...(result.agy_skipped_lines !== undefined
      ? { agy_skipped_lines: Number.isInteger(result.agy_skipped_lines) && result.agy_skipped_lines >= 0 ? result.agy_skipped_lines : null }
      : {}),
  };
}

function resolveModelRunOpts({ providerOverride, modelOverride, roleModel }) {
  const runOpts = {};
  if (providerOverride) {
    runOpts.provider = providerOverride;
    if (modelOverride) runOpts.model = modelOverride;
  } else if (modelOverride) {
    runOpts.model = modelOverride;
  } else if (roleModel) {
    runOpts.model = roleModel;
  }
  return runOpts;
}

const OVERRIDE_EFFORT_WORD = /^(minimal|low|medium|high|xhigh|max|ultra)$/;
function overridePassEffort(role, provider, modelOverride, seams) {
  if (!provider) return null;
  const s = seams || {};
  try {
    const providers = require("./hooks/lib/providers");
    const own = (s.getReasoningEffort || providers.getReasoningEffort)(role);
    if (own != null && own !== "") return null;
    const canonical = require("./hooks/lib/role-aliases").normalizeRole(role);
    const passes = (s.passesOf || require("./dispatch/registry-roles").passesOf)(canonical) || [];
    const usable = passes.filter(
      (p) => p && !p.blocked && p.provider === provider && typeof p.effort === "string" && OVERRIDE_EFFORT_WORD.test(p.effort),
    );
    const hit = (modelOverride && usable.find((p) => p.model === modelOverride)) || usable[0];
    return hit ? hit.effort : null;
  } catch (_) {
    return null;
  }
}

const RETIRED_ROLE_NAMES = Object.freeze({
  reviewer: "frontend-reviewer, backend-reviewer, qa-reviewer or security-reviewer",
});

function dispatchTarget({ role, providerOverride, modelOverride, prompt, needsWorkspace, seams }) {
  if (Object.prototype.hasOwnProperty.call(RETIRED_ROLE_NAMES, role)) {
    return {
      ok: false,
      code: "retired-role-name",
      error: `"${role}" is a retired role name and is not dispatched. Use ${RETIRED_ROLE_NAMES[role]}.`,
    };
  }
  providerOverride = typeof providerOverride === "string" && providerOverride.trim() ? providerOverride.trim() : null;
  modelOverride = typeof modelOverride === "string" && modelOverride.trim() ? modelOverride.trim() : null;
  const s = seams || {};
  const strict = s.providerForRoleStrict || providerForRoleStrict;
  const base = { chain_index: null, skipped: [], signin_state: "not-used" };
  if (providerOverride || modelOverride) {
    let provider = providerOverride;
    if (!provider) {
      try {
        provider = strict(role);
      } catch (e) {
        return { ok: false, error: e && e.message };
      }
    }
    const runOpts = resolveModelRunOpts({ providerOverride, modelOverride, roleModel: getRoleModel(role) });
    const passEffort = overridePassEffort(role, provider, modelOverride, s);
    if (passEffort) runOpts.effort = passEffort;
    return {
      ok: true,
      provider,
      resolution: null,
      runOpts,
      recordFields: { ...base, resolve_source: "override" },
    };
  }
  let resolution = null;
  let resolverError = null;
  try {
    const mr = s.modelResolve || require("./dispatch/model-resolve");
    resolution = mr.resolveRole(role, {
      ...(s.resolveOpts || {}),
      channel: "cli",
      signin: s.signin || mr.readSigninState(s.resolveOpts || {}),
      call: { promptChars: String(prompt || "").length, needsWorkspace: !!needsWorkspace },
    });
  } catch (e) {
    resolverError = (e && e.message) || "resolver error";
  }
  if (resolution && resolution.provider && resolution.index > 0) {
    let failsClosed = false;
    try {
      const roles = (s.loadRoles || require("./dispatch/registry-roles").loadRoles)();
      failsClosed = !!(roles && roles[resolution.role] && roles[resolution.role].fails_closed_on_diversity_loss === true);
    } catch (_) {
      failsClosed = true;
    }
    if (failsClosed) {
      return {
        ok: false,
        error: `role "${resolution.role}" fails closed on lab-diversity loss; its first lab (${resolution.chain[0].provider}/${resolution.chain[0].model}) cannot take this call (${resolution.skipped.map((x) => x.reason).join(", ")}) — run it through scripts/dispatch-review.js, which fires every declared lab, instead of walking to a later one`,
      };
    }
  }
  if (resolution && resolution.provider) {
    return {
      ok: true,
      provider: resolution.provider,
      resolution,
      runOpts: { provider: resolution.provider, model: resolution.model, effort: resolution.effort },
      recordFields: {
        chain_index: resolution.index,
        skipped: resolution.skipped,
        signin_state: resolution.signin_state,
        resolve_source: resolution.source,
        ...(resolution.diversity ? { diversity: resolution.diversity } : {}),
      },
    };
  }
  let provider;
  try {
    provider = strict(role);
  } catch (e) {
    return { ok: false, error: e && e.message, resolverError };
  }
  return {
    ok: true,
    provider,
    resolution: null,
    resolverError,
    runOpts: resolveModelRunOpts({ providerOverride: null, modelOverride: null, roleModel: getRoleModel(role) }),
    recordFields: {
      ...base,
      signin_state: resolution ? resolution.signin_state : "not-used",
      resolve_source: resolverError ? "pin-resolver-error" : "pin-unknown-role",
    },
  };
}

const AGENT_ROOT = path.resolve(__dirname, "..");
const AGENT_ROOT_NORM = path.normalize(AGENT_ROOT);
const VALID_MODES = new Set(["adhoc", "oneshot", "sprint", "solo"]);

function canonicalFile(pathsValue, relFallback) {
  if (pathsValue && path.isAbsolute(pathsValue)) {
    const norm = path.normalize(pathsValue);
    const rootPrefixMatch =
      process.platform === "win32"
        ? norm.toLowerCase().startsWith(AGENT_ROOT_NORM.toLowerCase() + path.sep) ||
          norm.toLowerCase() === AGENT_ROOT_NORM.toLowerCase()
        : norm.startsWith(AGENT_ROOT_NORM + path.sep) || norm === AGENT_ROOT_NORM;
    if (rootPrefixMatch) return pathsValue;
  }
  return path.join(AGENT_ROOT, relFallback);
}

function makeDispatchId() {
  return (
    "d-" + Date.now().toString(36) + "-" + crypto.randomBytes(4).toString("hex")
  );
}

const DISPATCH_ID_RE = /^d-[0-9a-z]+-[0-9a-f]{8}$/;

function presetDispatchId(args) {
  const list = Array.isArray(args) ? args : [];
  if (list.some((a) => typeof a === "string" && a.startsWith("--dispatch-id="))) {
    throw new Error("--dispatch-id takes its id as the next argument (--dispatch-id <id>), never --dispatch-id=<id>");
  }
  const at = list.reduce((acc, a, i) => (a === "--dispatch-id" ? [...acc, i] : acc), []);
  if (at.length === 0) return null;
  if (at.length > 1) throw new Error("--dispatch-id was given more than once");
  const value = list[at[0] + 1];
  if (typeof value !== "string" || !DISPATCH_ID_RE.test(value)) {
    throw new Error(`--dispatch-id must look like the ids this script makes (d-<base-36 time>-<8 hex>), got ${JSON.stringify(value === undefined ? null : value)}`);
  }
  return value;
}

const PANEL_PACKET_RE = /^([1-9][0-9]{0,3})\/([1-9][0-9]{0,3})$/;
function panelPacketFlag(args) {
  const list = Array.isArray(args) ? args : [];
  if (list.some((a) => typeof a === "string" && a.startsWith("--panel-packet="))) {
    throw new Error("--panel-packet takes its value as the next argument (--panel-packet <index>/<count>), never --panel-packet=<v>");
  }
  const at = list.reduce((acc, a, i) => (a === "--panel-packet" ? [...acc, i] : acc), []);
  if (at.length === 0) return null;
  if (at.length > 1) throw new Error("--panel-packet was given more than once");
  const value = list[at[0] + 1];
  const m = typeof value === "string" ? PANEL_PACKET_RE.exec(value) : null;
  const index = m ? Number(m[1]) : NaN;
  const count = m ? Number(m[2]) : NaN;
  if (!m || count < 2 || index > count) {
    throw new Error(`--panel-packet must be <index>/<count> with 1 <= index <= count and count >= 2, got ${JSON.stringify(value === undefined ? null : value)}`);
  }
  if (!list.includes("--dispatch-id")) throw new Error("--panel-packet is only given with --dispatch-id (a lane the runner start names)");
  return { index, count };
}

function cmdlineChecksum(role, provider, promptBytes) {
  return (
    "sha256:" +
    crypto
      .createHash("sha256")
      .update(`${role}|${provider}|${promptBytes}|${process.argv.join(" ")}`)
      .digest("hex")
      .slice(0, 32)
  );
}

function runContext() {
  return {
    run_id: mcEnv.readEnv("RUN_ID") || null,
    phase_id: mcEnv.readEnv("PHASE_ID") || null,
    plan_item_id: mcEnv.readEnv("PLAN_ITEM_ID") || null,
    sprint_id: mcEnv.readEnv("SPRINT_ID") || null,
  };
}

function promptDigest(promptBufOrStr) {
  try {
    const buf = Buffer.isBuffer(promptBufOrStr)
      ? promptBufOrStr
      : Buffer.from(String(promptBufOrStr), "utf8");
    return "sha256:" + crypto.createHash("sha256").update(buf).digest("hex").slice(0, 32);
  } catch {
    return null;
  }
}

function packetSha256(promptBufOrStr) {
  try {
    const buf = Buffer.isBuffer(promptBufOrStr) ? promptBufOrStr : Buffer.from(String(promptBufOrStr), "utf8");
    return crypto.createHash("sha256").update(buf).digest("hex");
  } catch {
    return null;
  }
}

function outputDigest(outBufOrStr) {
  try {
    const s = Buffer.isBuffer(outBufOrStr)
      ? outBufOrStr.toString("utf8")
      : String(outBufOrStr == null ? "" : outBufOrStr);
    if (!s.trim()) return null;
    return "sha256:" + crypto.createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex").slice(0, 32);
  } catch {
    return null;
  }
}

function topLevelKeyCount(json, name) {
  let depth = 0;
  let count = 0;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === '"') {
      let j = i + 1;
      while (j < json.length && json[j] !== '"') j += json[j] === "\\" ? 2 : 1;
      if (depth === 1) {
        let k = j + 1;
        while (k < json.length && /\s/.test(json[k])) k++;
        if (json[k] === ":") {
          let key = null;
          try { key = JSON.parse(json.slice(i, j + 1)); } catch { key = null; }
          if (key === name) count++;
        }
      }
      i = j;
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
  }
  return count;
}

const INLINE_QUOTE = /(`+)[^\n]*?\1/g;

function reviewVerdictFromOutput(outBufOrStr) {
  let text;
  try {
    text = (Buffer.isBuffer(outBufOrStr) ? outBufOrStr.toString("utf8") : String(outBufOrStr == null ? "" : outBufOrStr)).trim();
  } catch {
    return null;
  }
  if (!text) return null;
  const SIMPLE = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
  let decoded = text;
  for (let pass = 0; ; pass++) {
    const next = decoded.replace(/\\(?:u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g, (m, hex, ch) => (hex ? String.fromCharCode(parseInt(hex, 16)) : SIMPLE[ch] || ch));
    if (next === decoded) break;
    if (pass === 8) return null;
    decoded = next;
  }
  if ((decoded.match(/"verdict"/gi) || []).length > 1) return null;
  const lines = text.split("\n");
  const last = lines.length - 1;
  let start;
  let body;
  const fenced = lines[last].trim() === "```";
  if (fenced) {
    if ((text.match(/```/g) || []).length !== 2) return null;
    start = lines.findIndex((l) => l.startsWith("```"));
    if (start < 0 || start === last) return null;
    const info = lines[start].slice(3).trim().toLowerCase();
    if (info !== "" && info !== "json") return null;
    body = lines.slice(start + 1, last).join("\n").trim();
  } else {
    start = lines.findIndex((l) => l.startsWith("{"));
    if (start < 0) return null;
    body = lines.slice(start).join("\n");
  }
  const before = lines.slice(0, start).join("\n");
  if (before.includes("```")) return null;
  const ticks = (before.match(/`/g) || []).length;
  if (ticks % 2 || before.includes("~~~") || before.lastIndexOf("<!--") > before.lastIndexOf("-->")) return null;
  let top = start;
  while (top > 0 && lines[top - 1].trim()) top--;
  const lead = lines.slice(top, start).join("\n");
  if (!fenced && ((lead.includes("`") && body.includes("`")) || /^\s*(?:(?:[-*+]|\d+[.)])\s+)*>/m.test(lead))) return null;
  let obj;
  try {
    obj = JSON.parse(body);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  if (topLevelKeyCount(body, "verdict") !== 1) return null;
  const v = typeof obj.verdict === "string" ? obj.verdict.toLowerCase() : null;
  if (v !== "pass" && v !== "warn" && v !== "fail") return null;
  if (/verdict/i.test(before)) {
    if (/verdict/i.test(before.replace(INLINE_QUOTE, ""))) return null;
    return v === "fail" ? v : null;
  }
  return v;
}

function isSecurityReviewRole(role) {
  if (typeof role !== "string" || !role) return false;
  let canon = role;
  try {
    canon = require("./hooks/lib/role-aliases").normalizeRole(role);
  } catch {
  }
  return canon === require("./dispatch/provenance-verifier").PANEL_ROLE;
}

function isWriterReaderRole(role) {
  if (typeof role !== "string" || !role) return false;
  const set = require("./dispatch/reader-verdict").writerReaderRoles();
  if (set.has(role)) return true;
  try {
    return set.has(require("./hooks/lib/role-aliases").normalizeRole(role));
  } catch {
    return false;
  }
}

function argvSchemaVersion() {
  try {
    return require("./dispatch/dispatch-contract").ARGV_SCHEMA_VERSION || "1";
  } catch {
    return "1";
  }
}

function ensureDir(p) {
  try {
    fs.mkdirSync(p, { recursive: true });
  } catch {
  }
}

function appendJsonl(file, record) {
  try {
    ensureDir(path.dirname(file));
    fs.appendFileSync(file, JSON.stringify(record) + "\n");
  } catch {
  }
}

function ledgerFile(pathsValue, relFallback) {
  const testDir = process.env.DISPATCH_LEDGER_DIR;
  if (testDir) return path.join(testDir, path.basename(relFallback));
  return canonicalFile(pathsValue, relFallback);
}

let _cachedCodeSha;
function currentCodeSha() {
  if (_cachedCodeSha !== undefined) return _cachedCodeSha;
  try {
    _cachedCodeSha = require("./dispatch/git-head").readGitHead(AGENT_ROOT) || "";
  } catch {
    _cachedCodeSha = "";
  }
  return _cachedCodeSha;
}

function completionsLedgerFile() {
  return ledgerFile(
    PATHS.dispatchCompletionsFile,
    path.join(".claude", "runtime", "dispatch-completions.jsonl"),
  );
}

function recordDispatchStart(fields) {
  try {
    const row = startedRow(fields);
    appendJsonl(completionsLedgerFile(), row);
  } catch (e) {
    try {
      process.stderr.write(`[recordDispatchStart] skipped (fail-open): ${e && e.message}\n`);
    } catch {
    }
  }
}

function recordCompletion(record, opts = {}) {
  const file = completionsLedgerFile();
  const derivedRun = mcEnv.readEnv("PANEL_RUN_ID") || null;
  const derivedSha = currentCodeSha() || null;
  const callerRun = record.panel_run_id;
  const callerSha = record.code_sha;
  const runMismatch = callerRun != null && callerRun !== "" && derivedRun != null && callerRun !== derivedRun;
  const shaMismatch = callerSha != null && callerSha !== "" && derivedSha != null && callerSha !== derivedSha;
  const envGauntlet = mcEnv.readEnv("GAUNTLET_RUN_ID") || null;
  const { isValidGauntletRunId } = require("./dispatch/attest-signing");
  const envGauntletBad = envGauntlet != null && !isValidGauntletRunId(envGauntlet);
  const derivedGauntlet = envGauntletBad ? null : envGauntlet;
  const callerGauntlet = record.gauntlet_run_id;
  const gauntletMismatch = envGauntletBad || (callerGauntlet != null && callerGauntlet !== "" && callerGauntlet !== derivedGauntlet);
  const enriched = { ...record, panel_run_id: derivedRun, code_sha: derivedSha, gauntlet_run_id: derivedGauntlet };
  if (isSecurityReviewRole(enriched.role)) {
    const given = !!opts && typeof opts === "object" && Object.prototype.hasOwnProperty.call(opts, "reviewOutput");
    enriched.verdict = given ? reviewVerdictFromOutput(opts.reviewOutput) : null;
    if (given) enriched.output_digest = outputDigest(opts.reviewOutput);
  } else if (isWriterReaderRole(enriched.role)) {
    const rv = require("./dispatch/reader-verdict");
    const given = !!opts && typeof opts === "object" && Object.prototype.hasOwnProperty.call(opts, "reviewOutput");
    const j = rv.judgeReaderReply(given ? opts.reviewOutput : null, { gauntletRunId: derivedGauntlet, role: enriched.role });
    enriched.verdict = j.verdict;
    if (j.verdict === null && j.reason) enriched.verdict_reason = j.reason;
    else delete enriched.verdict_reason;
    if (j.verdict === "warn" && j.findings.length) enriched.verdict_findings = j.findings.slice(0, 20);
    else delete enriched.verdict_findings;
    if (given) enriched.output_digest = outputDigest(opts.reviewOutput);
  }
  if (!enriched.quota || typeof enriched.quota !== "object") {
    try {
      enriched.quota = quotaField(enriched.provider || null).quota;
    } catch {
    }
  }
  if (runMismatch || shaMismatch || gauntletMismatch) {
    enriched.provenance_mismatch = true;
    try { process.stderr.write(`[recordCompletion] provenance mismatch (caller panel_run_id/code_sha/gauntlet_run_id != writer-derived) — record written UNSIGNED, cannot attest\n`); } catch { }
    appendJsonl(file, enriched);
    return;
  }
  if (enriched.dispatch_id != null && typeof enriched.dispatch_id !== "string") {
    enriched.dispatch_id_type_invalid = true;
    try { process.stderr.write(`[recordCompletion] non-string dispatch_id (${typeof enriched.dispatch_id}) — record written UNSIGNED, cannot attest\n`); } catch { }
    appendJsonl(file, enriched);
    return;
  }
  try {
    const sig = require("./dispatch/attest-signing").signRecord(enriched);
    if (sig) enriched.attest_sig = sig;
  } catch { }
  appendJsonl(file, enriched);
}

function recordDeath(record) {
  const file = ledgerFile(
    PATHS.dispatchDeathsFile,
    path.join(".claude", "runtime", "dispatch-deaths.jsonl"),
  );
  appendJsonl(file, record);
}

function readModeFromProjectRoot(root) {
  try {
    const p = path.join(root, ".claude", "runtime", "mode.json");
    if (!fs.existsSync(p)) return null;
    const doc = JSON.parse(fs.readFileSync(p, "utf8"));
    const mode = String((doc && doc.mode) || "").toLowerCase();
    return VALID_MODES.has(mode) ? mode : null;
  } catch {
    return null;
  }
}

function detectMode() {
  const explicit = mcEnv.readEnv("MODE");
  if (explicit && VALID_MODES.has(String(explicit).toLowerCase()))
    return String(explicit).toLowerCase();
  const envRoot = process.env.CLAUDE_PROJECT_DIR
    ? path.resolve(process.env.CLAUDE_PROJECT_DIR)
    : null;
  const roots = [];
  if (envRoot) roots.push(envRoot);
  roots.push(AGENT_ROOT);
  for (const root of roots) {
    const mode = readModeFromProjectRoot(root);
    if (mode) return mode;
  }
  try {
    const storePaths = [
      PATHS.oneshotStore,
      path.join(AGENT_ROOT, ".claude", "agents", "president", "_system", "oneshot", "store.json"),
      path.join(AGENT_ROOT, ".claude", "agents", "president", ".system", "oneshot", "store.json"),
    ].filter(Boolean);
    for (const storePath of storePaths) {
      if (fs.existsSync(storePath)) {
        const store = JSON.parse(fs.readFileSync(storePath, "utf8"));
        if (store && store.status === "running") return "oneshot";
      }
    }
  } catch {
  }
  return "adhoc";
}

function modeSubdir() {
  return null;
}

function specMatchesRole(filePath, role) {
  try {
    const body = fs.readFileSync(filePath, "utf8");
    const fmMatch = body.match(/^---\n([\s\S]*?)\n---/);
    if (fmMatch) {
      const nameMatch = fmMatch[1].match(/^name:\s*(\S+)/m);
      if (nameMatch && nameMatch[1] === role) return true;
    }
  } catch {
  }
  return false;
}

function tryDirect(role, ...candidates) {
  for (const c of candidates) {
    if (!c) continue;
    if (fs.existsSync(c)) {
      if (specMatchesRole(c, role)) return c;
      const stem = path.basename(c).replace(/\.md$/, "");
      if (stem === role) return c;
    }
  }
  return null;
}

function findAgentSpec(role) {
  const agentsDir =
    PATHS.agents || path.join(PATHS.claudeDir || ".claude", "agents");
  if (!fs.existsSync(agentsDir)) return null;

  const face = tryDirect(role, path.join(agentsDir, "president", `${role}.md`));
  if (face) return face;

  const NEW_TREE = ["president", "engineering", "product", "growth", "_system"];
  const LEGACY_TREE = ["00-alex", "01-adhoc", "02-oneshot", "03-managers"];
  const matches = [];
  const stack = [agentsDir];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile() && ent.name.endsWith(".md")) {
        const stem = ent.name.replace(/\.md$/, "");
        const nameMatch = specMatchesRole(full, role);
        if (nameMatch || stem === role) {
          matches.push({ full, byName: nameMatch, stem });
        }
      }
    }
  }
  if (matches.length === 0) return null;
  const rel = (p) => path.relative(agentsDir, p).split(path.sep);
  const inTree = (p, roots) => roots.includes(rel(p)[0]);
  const rank = (m) =>
    (m.byName ? 0 : 2) + (inTree(m.full, NEW_TREE) ? 0 : inTree(m.full, LEGACY_TREE) ? 1 : 0.5);
  matches.sort((a, b) => rank(a) - rank(b));
  return matches[0].full;
}

function getRoleModel(role) {
  const spec = findAgentSpec(role);
  if (!spec) return null;
  try {
    const body = fs.readFileSync(spec, "utf8");
    const fmMatch = body.match(/^---\n([\s\S]*?)\n---/);
    if (!fmMatch) return null;
    const m = fmMatch[1].match(/^provider_model:\s*(\S+)/m);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

if (require.main !== module) {
  module.exports = {
    findAgentSpec,
    packetSha256,
    providerToolId,
    observedCompletionFields,
    failureRecordFields,
    finalMessageRecordFields,
    agyRunEvidenceFields,
    resolveModelRunOpts,
    dispatchTarget,
    overridePassEffort,
    getRoleModel,
    detectMode,
    readModeFromProjectRoot,
    modeSubdir,
    canonicalFile,
    AGENT_ROOT,
    recordCompletion,
    completionsLedgerFile,
    recordDeath,
    recordDispatchStart,
    makeDispatchId,
    presetDispatchId,
    panelPacketFlag,
    DISPATCH_ID_RE,
    cmdlineChecksum,
    runContext,
    promptDigest,
    outputDigest,
    reviewVerdictFromOutput,
    argvSchemaVersion,
  };
  return;
}

const [, , role, promptArg, ...restArgs] = process.argv;

function parseFlag(name) {
  const i = restArgs.indexOf(name);
  return i >= 0 && restArgs[i + 1] ? restArgs[i + 1] : null;
}
const PROVIDER_ALIAS = {
  anthropic: "claude",
  claude: "claude",
  openai: "openai",
  gpt: "openai",
  google: "antigravity",
  antigravity: "antigravity",
  agy: "antigravity",
};
const rawProviderOverride = (parseFlag("--provider") || "").trim() || null;
const providerOverride = rawProviderOverride
  ? PROVIDER_ALIAS[rawProviderOverride.toLowerCase()] ||
    rawProviderOverride.toLowerCase()
  : null;
const modelOverride = (parseFlag("--model") || "").trim() || null;
const images = [];
for (let i = 0; i < restArgs.length; i++) {
  if (restArgs[i] !== "--image") continue;
  const value = restArgs[++i];
  if (!value || value.startsWith("-")) {
    console.error(JSON.stringify({ ok: false, error: "--image needs a file" }));
    process.exit(2);
  }
  images.push(path.resolve(value));
}
const ownFolder = restArgs.includes("--own-folder");
const domainFlag = parseFlag("--domain");
let presetId = null;
try {
  presetId = presetDispatchId(restArgs);
} catch (e) {
  console.error(JSON.stringify({ ok: false, error: "dispatch_id_malformed", detail: e.message }));
  process.exit(2);
}
let panelPacket = null;
try {
  panelPacket = panelPacketFlag(restArgs);
} catch (e) {
  console.error(JSON.stringify({ ok: false, error: "panel_packet_malformed", detail: e.message }));
  process.exit(2);
}
const panelPacketField = () => (panelPacket ? { panel_packet: { index: panelPacket.index, count: panelPacket.count } } : {});
const presetStop = { written: false, provider: null, packetSha: null, startedAt: new Date().toISOString() };
if (presetId) {
  process.on("exit", (code) => {
    if (presetStop.written) return;
    presetStop.written = true;
    try {
      recordCompletion(stoppedBeforeReviewRecord(presetId, code));
    } catch {
    }
  });
}
function stoppedBeforeReviewRecord(id, code) {
  const p = presetStop.provider;
  return {
    dispatch_id: id,
    pid: process.pid,
    role: role || null,
    provider: p || null,
    started_at: presetStop.startedAt,
    completed_at: new Date().toISOString(),
    exit_code: Number.isInteger(code) && code !== 0 ? code : 1,
    failure_kind: "stopped_before_review",
    fallback: false,
    ok: false,
    ...runContext(),
    packet_sha256: presetStop.packetSha,
    ...panelPacketField(),
    shape: "subprocess-cross-provider",
    tool_id: p ? providerToolId(p) : null,
    argv_schema_version: argvSchemaVersion(),
    cwd: AGENT_ROOT,
    output_digest: null,
  };
}

if (!role || !promptArg) {
  console.error(
    JSON.stringify({
      ok: false,
      error:
        "Usage: node scripts/dispatch-agent.js <role> <prompt-file | '-' for stdin>",
    }),
  );
  process.exit(2);
}

try {
  const { deriveBinding } = require("./dispatch/role-resolver");
  const __b = deriveBinding({ channel: "dispatch-agent", role });
  mcEnv.setEnv("ACTOR_KIND", __b.actor_kind || "dispatched_worker");
  if (__b.ok && __b.boundRole) mcEnv.setEnv("BOUND_ROLE", __b.boundRole);
  if (!__b.ok && __b.failClosed) {
    console.error(
      JSON.stringify({ ok: false, error: `role-binding REFUSED (fail-closed, CORE-1): ${__b.reason}` }),
    );
    process.exit(2);
  } else if (!__b.ok) {
    process.stderr.write(`[dispatch-agent] role-binding advisory (benign, not President-leak): ${__b.reason}\n`);
  }
} catch (e) {
  console.error(JSON.stringify({ ok: false, error: `role-resolver unavailable — REFUSING dispatch (fail-closed): ${e.message}` }));
  process.exit(2);
}

let prompt = "";
if (promptArg === "-") {
  prompt = fs.readFileSync(0, "utf8");
} else {
  if (!fs.existsSync(promptArg)) {
    console.error(
      JSON.stringify({
        ok: false,
        error: `Prompt file not found: ${promptArg}`,
      }),
    );
    process.exit(2);
  }
  prompt = fs.readFileSync(promptArg, "utf8");
}

if (!prompt.trim()) {
  console.error(JSON.stringify({ ok: false, error: "Empty prompt" }));
  process.exit(2);
}
presetStop.packetSha = packetSha256(prompt);

const needsWorkspace = restArgs.includes("--needs-workspace");
const resolveOnly = restArgs.includes("--resolve-only");

const target = dispatchTarget({ role, providerOverride, modelOverride, prompt, needsWorkspace });
if (target.resolverError) {
  process.stderr.write(`[dispatch-agent] model resolver unavailable (${target.resolverError}) — using the role's pin\n`);
}
if (!target.ok) {
  console.log(JSON.stringify({
    ok: false,
    code: target.code || "provider-pin-unreadable",
    error: target.code
      ? target.error
      : `provider resolution failed for role "${role}" — REFUSING dispatch (no silent Claude substitution): ${target.error}`,
  }));
  process.exit(1);
}
let provider = target.provider;
presetStop.provider = provider;
const resolution = target.resolution;
const resolutionFields = target.recordFields;
if (resolveOnly) {
  console.log(JSON.stringify({ ok: true, resolve_only: true, role, provider, model: target.runOpts.model || null, effort: resolution ? resolution.effort : target.runOpts.effort || null, ...resolutionFields, source: resolution ? resolution.source : "pin" }));
  process.exit(0);
}
const promptBytes = Buffer.byteLength(prompt, "utf8");

if (images.length && provider !== "openai") {
  console.log(JSON.stringify({ ok: false, provider, role, error: `the ${role} role resolves to ${provider}, which cannot take a picture here` }));
  process.exit(1);
}
if (ownFolder && provider !== "openai") {
  console.log(JSON.stringify({ ok: false, provider, role, error: `the ${role} role resolves to ${provider}, which cannot be run from its own folder here` }));
  process.exit(1);
}

const dispatchId = presetId || makeDispatchId();
const dispatchStartedAt = new Date().toISOString();
const dispatchStartedMs = Date.now();
const cmdChecksum = cmdlineChecksum(role, provider, promptBytes);

if (provider === "claude") {
  console.error(
    JSON.stringify({
      ok: false,
      provider: "claude",
      role,
      ...(resolution ? { model: resolution.model, effort: resolution.effort, ...resolutionFields } : {}),
      error:
        "Provider is Claude — dispatch natively via Claude Code Agent tool or `claude -p --agent " +
        role +
        "`. This bridge handles OpenAI and Gemini only.",
    }),
  );
  process.exit(2);
}

let contractMod = null;
try {
  contractMod = require("./dispatch/dispatch-contract");
} catch (e) {
  process.stderr.write(`[dispatch-agent] dispatch-contract module unloadable — failing OPEN (advisory only; set MC_DISPATCH_CONTRACT_ENFORCE=off to silence): ${e && e.message}\n`);
}
if (contractMod) {
  const { validateDispatch, contractEnforceMode } = contractMod;
  let normalizeRole = (r) => r;
  try { normalizeRole = require("./hooks/lib/role-aliases").normalizeRole || normalizeRole; } catch { }
  const currentMode = detectMode();
  const blocking = contractEnforceMode("DISPATCH_AGENT", process.env);
  let verdict;
  try {
    verdict = validateDispatch({
      role: normalizeRole(role),
      shape: "subprocess-cross-provider",
      toolId: providerToolId(provider),
      mode: currentMode,
    });
  } catch (evalErr) {
    process.stderr.write(`[dispatch-agent] dispatch-contract EVALUATION error — ${blocking ? "failing CLOSED" : "advisory"}: ${evalErr && evalErr.message}\n`);
    if (blocking) {
      console.log(JSON.stringify({ ok: false, provider, role, error: "dispatch_contract_eval_error" }));
      process.exit(1);
    }
    verdict = { ok: true, violations: [] };
  }
  if (verdict && !verdict.ok) {
    process.stderr.write(
      `[dispatch-agent] dispatch-contract ${blocking ? "VIOLATION" : "advisory"}: ${verdict.violations.join("; ")}\n`,
    );
    if (blocking) {
      console.log(JSON.stringify({ ok: false, provider, role, error: "dispatch_contract_violation", violations: verdict.violations }));
      process.exit(1);
    }
  }
}

try {
  const { shapeDoor } = require("./dispatch/dispatch-shape");
  const killThis = /^(report|off|0)$/i.test(String(mcEnv.readEnv("SHAPE_DOOR_DISPATCH_AGENT") || ""));
  const door = shapeDoor("subprocess-cross-provider", { kind: "agent", id: role }, process.env, killThis ? { reportOnlyPin: true } : { enforceDefault: true });
  if (door.mismatch && door.mismatch.mismatch && !door.suppressed) {
    process.stderr.write(
      `[dispatch-agent] shape-resolver ${door.action === "refuse" ? `VIOLATION (${door.mode})` : "advisory"}: role '${role}' dispatched as 'subprocess-cross-provider' but the resolver picks '${door.mismatch.expected}' (${door.mismatch.expectedReason || door.mismatch.reason}; severity=${door.mismatch.severity || "medium"}).\n`,
    );
  }
  if (door.action === "refuse") {
    console.log(JSON.stringify({ ok: false, provider, role, error: "dispatch_shape_mismatch", expected: door.mismatch.expected, actual: "subprocess-cross-provider", severity: door.mismatch.severity }));
    process.exit(2);
  }
} catch {
}

if (!providerAvailable(provider)) {
  recordProviderTrace({
    role,
    expectedProvider: provider,
    actualProvider: "claude",
    fellBack: true,
    fallbackReason: `Provider ${provider} CLI not available`,
    promptBytes,
    ok: false,
  });
  console.log(
    JSON.stringify({
      ok: false,
      provider,
      role,
      fallback: true,
      error: `Provider ${provider} CLI not available. Falling back to Claude — caller should dispatch via \`claude -p --agent ${role}\`.`,
    }),
  );
  process.exit(1);
}

const propagatedBoundRaw = process.env.DISPATCH_BUILDER_TIMEOUT_MS;
const propagatedChildBaseMs =
  propagatedBoundRaw != null && propagatedBoundRaw !== ""
    ? (() => {
        const { foregroundAwareTimeout } = require("./dispatch/timeout-policy");
        const n = parseInt(propagatedBoundRaw, 10);
        return Number.isFinite(n) ? foregroundAwareTimeout(n, {}) : null;
      })()
    : null;

const slotTimeoutMs =
  propagatedChildBaseMs != null
    ? propagatedChildBaseMs
    : parseInt(process.env.DISPATCH_SLOT_TIMEOUT_MS || `${10 * 60 * 1000}`, 10);
const slot = acquireSlotSync(provider, {
  timeoutMs: slotTimeoutMs,
  meta: {
    dispatch_id: dispatchId,
    role,
    provider,
    prompt_bytes: promptBytes,
    cmdline_checksum: cmdChecksum,
  },
});
if (!slot) {
  recordProviderTrace({
    role,
    expectedProvider: provider,
    actualProvider: "claude",
    fellBack: true,
    fallbackReason: `Provider ${provider} concurrency cap full after ${slotTimeoutMs}ms`,
    promptBytes,
    ok: false,
  });
  console.log(
    JSON.stringify({
      ok: false,
      provider,
      role,
      fallback: true,
      error: `Provider ${provider} concurrency cap full after ${slotTimeoutMs}ms — falling back to Claude. Tune via ${provider.toUpperCase()}_MAX_CONCURRENCY env var.`,
    }),
  );
  process.exit(1);
}

recordDispatchStart({
  role,
  provider,
  dispatch_id: dispatchId,
  started_at: dispatchStartedAt,
  sprint_id: runContext().sprint_id,
});

let result;
try {
  const roleModel = resolution ? resolution.model : getRoleModel(role);
  const withPropagatedTimeout = (opts) =>
    propagatedChildBaseMs != null ? { ...opts, timeoutMs: propagatedChildBaseMs } : opts;
  const runOpts = { ...target.runOpts, ...(images.length ? { images } : {}), ...(ownFolder ? { ownFolder: true } : {}) };
  result = runProvider(role, prompt, withPropagatedTimeout(runOpts));

  if (
    result &&
    !result.ok &&
    result.quota &&
    !images.length && !ownFolder &&
    !providerOverride &&
    !modelOverride &&
    result.provider &&
    result.provider !== "claude"
  ) {
    const fbProvider = result.quota.suggestFallbackProvider || "openai";
    if (fbProvider !== "claude") {
      process.stderr.write(
        `[dispatch-agent] quota fallback: ${role} ${result.provider}` +
          ` (${result.quota.kind}) → retrying on ${fbProvider} for cross-family` +
          ` security coverage (1 attempt).\n`,
      );
      const retry = runProvider(role, prompt, withPropagatedTimeout({ provider: fbProvider }));
      if (retry && retry.ok) {
        retry.quotaFallbackFrom = {
          provider: result.provider,
          model: result.model || null,
          kind: result.quota.kind,
        };
        result = retry;
      }
    }
  }

  result.role = role;
  result.dispatch_id = dispatchId;
  if (roleModel) result.specModel = roleModel;
  const parsed = parseProviderJson(result.output);
  if (parsed) result.parsed = parsed;
  recordProviderTrace({
    role,
    domain: domainFlag || null,
    expectedProvider: provider,
    actualProvider: result.provider || provider,
    model: result.model || roleModel || null,
    fellBack: !!result.fallback,
    fallbackReason: result.error || null,
    promptBytes,
    ok: result.ok,
  });

  const stdoutBytes = result.output
    ? Buffer.byteLength(String(result.output), "utf8")
    : 0;
  const stderrBytes = result.stderrBytes || 0;
  const completedAt = new Date().toISOString();
  const completedMs = Date.now();
  const elapsedMs = completedMs - dispatchStartedMs;
  const observedRec = observedCompletionFields(provider, result);
  const knownQuota = result && result.quota
    ? {
        auth_mode: result.quota.auth_mode,
        note: `${result.quota.kind}${result.quota.recoverable === false ? " (unrecoverable)" : ""}`,
        source: "runProvider.result.quota",
      }
    : {};
  recordCompletion({
    dispatch_id: dispatchId,
    pid: process.pid,
    role,
    domain: domainFlag || null,
    provider: observedRec.provider,
    model: result.model || roleModel || null,
    started_at: dispatchStartedAt,
    completed_at: completedAt,
    elapsed_ms: elapsedMs,
    prompt_bytes: promptBytes,
    cmdline_checksum: cmdChecksum,
    ...failureRecordFields(result),
    ...finalMessageRecordFields(result),
    stdout_bytes: stdoutBytes,
    stderr_bytes: stderrBytes,
    fallback: observedRec.fallback,
    ...(observedRec.auth_fallback !== undefined ? { auth_fallback: observedRec.auth_fallback } : {}),
    ...agyRunEvidenceFields(observedRec.provider, result),
    ok: !!result.ok,
    ...runContext(),
    prompt_digest: promptDigest(prompt),
    packet_sha256: packetSha256(prompt),
    ...panelPacketField(),
    shape: "subprocess-cross-provider",
    tool_id: observedRec.tool_id,
    ...(result && result.tool_path
      ? {
          tool_path: result.tool_path,
          tool_version: result.tool_version ?? null,
          tool_choice: result.tool_choice ?? null,
          ...(result.tool_alternatives ? { tool_alternatives: result.tool_alternatives } : {}),
        }
      : {}),
    argv_schema_version: argvSchemaVersion(),
    cwd: AGENT_ROOT,
    output_digest: outputDigest(result.output),
    quota: quotaField(observedRec.provider, knownQuota).quota,
    ...resolutionFields,
  }, { reviewOutput: result.output });
  presetStop.written = true;

  if (!result.ok && stdoutBytes === 0 && stderrBytes === 0) {
    recordDeath({
      dispatch_id: dispatchId,
      timestamp: completedAt,
      pid: process.pid,
      role,
      domain: domainFlag || null,
      provider,
      model: result.model || roleModel || null,
      prompt_bytes: promptBytes,
      cmdline_checksum: cmdChecksum,
      exit_code: null,
      stdout_bytes: 0,
      stderr_bytes: 0,
      last_stdout_mtime: null,
      last_stderr_mtime: null,
      reason: "silent_zero_byte_death",
      hint: result.error || null,
    });
  }
} finally {
  releaseSlot(slot);
}

console.log(JSON.stringify(result));
process.exit(result.ok ? 0 : 1);
