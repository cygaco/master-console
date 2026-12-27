
const mcEnv = require("./mc-env");
const { execTool } = require("./tool-path");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { PROJECT, PATHS } = require("./paths");
let safeSpawn = null;
let authResolver = null;
try {
  safeSpawn = require("../../dispatch/safe-spawn");
} catch {
}
try {
  authResolver = require("../../dispatch/auth-resolver");
} catch {
}
let providerBreaker = null;
try {
  providerBreaker = require("../../dispatch/provider-breaker");
} catch {
}

const os_mod = require("os");
function readFileSafeLocal(p) {
  try { return fs.readFileSync(p, "utf8"); } catch { return null; }
}
function detectAuthModeLabel(provider) {
  try {
    if (provider === "claude") return "harness";
    if (provider === "openai") {
      const authFiles = [
        path.join(os_mod.homedir(), ".codex", "auth.json"),
        path.join(os_mod.homedir(), ".config", "codex", "auth.json"),
      ];
      for (const f of authFiles) {
        const raw = readFileSafeLocal(f);
        if (raw === null) continue;
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { }
        if (parsed !== null && typeof parsed === "object") {
          if (
            Object.prototype.hasOwnProperty.call(parsed, "auth_mode") ||
            Object.prototype.hasOwnProperty.call(parsed, "OPENAI_API_KEY")
          ) return "key (metered)";
          if (
            Object.prototype.hasOwnProperty.call(parsed, "access_token") ||
            Object.prototype.hasOwnProperty.call(parsed, "refresh_token") ||
            Object.prototype.hasOwnProperty.call(parsed, "tokens") ||
            Object.prototype.hasOwnProperty.call(parsed, "id_token")
          ) return "oauth (plan)";
          return "key (unknown posture)";
        }
        return "key (unknown posture)";
      }
      if (process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY) return "key (env)";
      return "none";
    }
    if (provider === "antigravity") {
      const credsPath = path.join(os_mod.homedir(), ".gemini", "oauth_creds.json");
      const raw = readFileSafeLocal(credsPath);
      if (raw && /(refresh|access)_token/.test(raw)) return "oauth (plan)";
      return "none";
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

function loadManifest() {
  try {
    return JSON.parse(fs.readFileSync(PATHS.manifest, "utf8"));
  } catch {
    return {};
  }
}

function loadStore() {
  try {
    return JSON.parse(fs.readFileSync(PATHS.store, "utf8"));
  } catch {
    return {};
  }
}

function classifyQuotaFailure(text) {
  const s = String(text || "").toLowerCase();
  if (!s) return null;
  if (
    (s.includes("free") && /limit:\s*0|limit\s*=\s*0|per[\s-]?day.*0/.test(s)) ||
    s.includes("free_tier_limit")
  ) {
    return { kind: "free_tier_limit_zero", recoverable: false };
  }
  if (
    s.includes("resource_exhausted") ||
    s.includes("quota") ||
    s.includes("rate limit") ||
    s.includes("ratelimit") ||
    s.includes("rate_limit") ||
    /\b429\b/.test(s) ||
    s.includes("too many requests")
  ) {
    return { kind: "quota_exhausted", recoverable: true };
  }
  return null;
}

function classifyAgyError(stderr) {
  try {
    const text = String(stderr || "");
    if (!text.includes("AGY_ERROR:")) return null;
    const lines = text.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = /^\s*AGY_ERROR:\s*(\{.*\})\s*$/.exec(lines[i]);
      if (!m) continue;
      let parsed;
      try {
        parsed = JSON.parse(m[1]);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const str = (v) => (typeof v === "string" ? v : null);
      return {
        status: str(parsed.status),
        reason: str(parsed.reason),
        retryable: typeof parsed.retryable === "boolean" ? parsed.retryable : null,
        short_error: str(parsed.short_error),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function finalMessageField(providerName, written = null) {
  return providerName === "openai" ? { final_message_written: typeof written === "boolean" ? written : null } : {};
}

function handleProviderFailure(err, { providerName, model, cfg } = {}) {
  const errText = String(
    (err && (err.stderr || err.message)) || err || "",
  );
  const exitCode = err && typeof err.status === "number" ? err.status : null;
  const agyError = providerName === "antigravity" ? classifyAgyError(errText) : null;
  const timeoutSource =
    err && err.reason === "timeout_reap"
      ? "wrapper_reap"
      : agyError && (agyError.reason === "print_timeout" || agyError.status === "DEADLINE_EXCEEDED")
        ? "agy_error"
        : null;
  const quota = timeoutSource ? null : classifyQuotaFailure(errText);
  if (quota) {
    if (quota.kind === "quota_exhausted" && providerBreaker) {
      try {
        providerBreaker.markDown(providerName, {
          kind: quota.kind,
          untilMs: providerBreaker.computeUntil(
            providerName,
            errText,
            Date.now(),
          ),
          evidence: `${quota.kind} on model=${model}`.slice(0, 200),
        });
      } catch {
      }
    }
    try {
      process.stderr.write(
        `[providers.js] QUOTA: ${providerName} (${model}) hit ${quota.kind}` +
          `${quota.recoverable ? "" : " — UNRECOVERABLE (free-tier daily=0)"}.` +
          ` Falling back to ${(cfg && cfg.fallback) || "claude"}. For a 2nd security pass` +
          ` on a different family use runProvider(role, prompt, {provider:'openai'}).\n`,
      );
    } catch {
    }
  }
  return {
    ok: false,
    provider: providerName,
    model,
    output: "",
    fallback: true,
    error: String((err && err.message) || err).slice(0, 500),
    stderrBytes: err && typeof err.stderrBytes === "number" ? err.stderrBytes : 0,
    ...finalMessageField(providerName, err && err.finalMessageWritten),
    ...((err && err.agyName) || {}),
    failure: {
      kind: timeoutSource ? "timeout" : quota ? "quota" : "unknown",
      exit_code: exitCode,
      ...(timeoutSource ? { source: timeoutSource } : {}),
    },
    ...(quota
      ? {
          quota: {
            kind: quota.kind,
            recoverable: quota.recoverable,
            suggestFallbackProvider: suggestFallbackProvider(providerName, cfg),
            auth_mode: detectAuthModeLabel(providerName),
          },
        }
      : {}),
  };
}

const PROVIDER_FAMILY = { claude: "anthropic", openai: "openai", antigravity: "google" };
function suggestFallbackProvider(failedProvider, cfg) {
  const family = PROVIDER_FAMILY[failedProvider] || failedProvider;
  const differentFamily = (p) => p && PROVIDER_FAMILY[p] && PROVIDER_FAMILY[p] !== family;
  let target;
  if (family === "google") target = "openai";
  else if (family === "openai") target = differentFamily(cfg && cfg.fallback) ? cfg.fallback : "claude";
  else if (family === "anthropic") target = "openai";
  else target = differentFamily(cfg && cfg.fallback) ? cfg.fallback : "claude";
  if (!differentFamily(target)) target = family === "anthropic" ? "openai" : "claude";
  return target;
}

const OPENAI_DEFAULT = process.env.OPENAI_FLAGSHIP_MODEL || "gpt-6.2-sol";
const OPENAI_MINI = process.env.OPENAI_MINI_MODEL || "gpt-5.6-luna";

function readReasoningEnv(canonical, legacy, fallback) {
  const newVal = process.env[`REASONING_${canonical.toUpperCase()}`];
  if (newVal) return newVal;
  if (legacy) {
    const oldVal = process.env[`REASONING_${legacy.toUpperCase()}`];
    if (oldVal) {
      if (!global.__reasoningDeprecationWarned)
        global.__reasoningDeprecationWarned = {};
      if (!global.__reasoningDeprecationWarned[legacy]) {
        global.__reasoningDeprecationWarned[legacy] = true;
        try {
          process.stderr.write(
            `[providers.js] DEPRECATED: REASONING_${legacy.toUpperCase()} is set but REASONING_${canonical.toUpperCase()} is not. Old name still works for now; switch to the new name. (${legacy} → ${canonical} renamed)\n`,
          );
        } catch {
        }
      }
      return oldVal;
    }
  }
  return fallback;
}

const DEFAULT_REASONING_EFFORT = {
  reviewer: readReasoningEnv("reviewer", "evaluator", "xhigh"),
  compliance: readReasoningEnv("compliance", null, "xhigh"),
  "ops-analyst": readReasoningEnv("ops-analyst", "learner", "xhigh"),
  qa: readReasoningEnv("qa", null, "medium"),
  redteam: readReasoningEnv("redteam", null, "high"),
  builder: readReasoningEnv("builder", null, "high"),
  fixer: readReasoningEnv("fixer", null, "high"),
  alpha: null,
  beta: null,
  gamma: null,
  delta: null,
};

const { normalizeRole } = require("./role-aliases");

function getReasoningEffort(role) {
  const canonical = normalizeRole(role);
  if (DEFAULT_REASONING_EFFORT[canonical] != null)
    return DEFAULT_REASONING_EFFORT[canonical];
  try {
    const cat = require("../../dispatch/catalog");
    const e = cat && cat.DEFAULT_EFFORT_PER_ROLE && cat.DEFAULT_EFFORT_PER_ROLE[canonical];
    if (e != null) return e;
  } catch {
  }
  return null;
}

const LEGACY_OPENAI_ALIAS_PIN = Object.freeze({
  reviewer: () => OPENAI_DEFAULT,
  compliance: () => OPENAI_DEFAULT,
  qa: () => OPENAI_MINI,
});
function legacyAliasPin(role, providerName) {
  if (providerName !== "openai") return null;
  const f = LEGACY_OPENAI_ALIAS_PIN[String(role || "").toLowerCase()];
  return f ? f() : null;
}

const DEFAULT_PROVIDERS = {
  claude: {
    cli: "claude",
    default_model: "sonnet",
    invocation: "native",
  },
  openai: {
    cli: "codex",
    default_model: OPENAI_DEFAULT,
    flagship: OPENAI_DEFAULT,
    mini: OPENAI_MINI,
    fallback: "claude",
    syntax: `codex exec --sandbox workspace-write {reasoning} -m {model} -`,
  },
  antigravity: {
    cli: "agy",
    default_model: process.env.ANTIGRAVITY_MODEL || "gemini-4-neon-high",
    fallback: "openai",
    syntax: `agy {reasoning} --model {model} --print-timeout 600s -p`,
  },
};

let registryRoles = null;
try {
  registryRoles = require("../../dispatch/registry-roles");
} catch {
}
const LITERAL_DEFAULT_AGENT_PROVIDERS = {
  alpha: "claude",
  beta: "claude",
  gamma: "claude",
  delta: "claude",
  builder: "claude",
  "frontend-builder": "claude",
  "backend-builder": "claude",
  "design-quality": "claude",
  fixer: "claude",
  reviewer: "openai",
  compliance: "openai",
  "ops-analyst": "openai",
  qa: "openai",
  redteam: "openai",
  epsilon: "claude",
  "design-lead": "openai",
  "frontend-reviewer": "openai",
  "frontend-fixer": "claude",
  "backend-reviewer": "openai",
  "backend-fixer": "claude",
  "security-builder": "claude",
  "security-reviewer": "openai",
  "security-fixer": "claude",
  "qa-reviewer": "openai",
  "visual-review": "claude",
  "test-runner": "claude",
  cabinet: "openai",
};

const DEFAULT_AGENT_PROVIDERS = registryRoles
  ? registryRoles.deriveOrFallback(
      () => ({
        ...registryRoles.providerMap(),
        ...registryRoles.SCRAPPED_PROVIDER_ALIASES,
      }),
      LITERAL_DEFAULT_AGENT_PROVIDERS,
      "providers.DEFAULT_AGENT_PROVIDERS",
    )
  : LITERAL_DEFAULT_AGENT_PROVIDERS;

function buildReasoningFlag(providerName, role, effortOverride) {
  const level = effortOverride !== undefined ? effortOverride : getReasoningEffort(role);
  if (!level) return "";
  if (providerName === "openai") return `-c model_reasoning_effort=${level}`;
  if (providerName === "claude") return `--effort ${level}`;
  return "";
}

function providerForRoleStrict(role) {
  const canonical = normalizeRole(role);
  return require("../../dispatch/effective-pin").effectiveProviderForRole(canonical);
}

function getProviderForRole(role) {
  const canonical = normalizeRole(role);
  try {
    return require("../../dispatch/effective-pin").effectiveProviderForRole(canonical);
  } catch {
    return "claude";
  }
}

function getProviderConfig(providerName) {
  const manifest = loadManifest();
  const providers = manifest.providers || DEFAULT_PROVIDERS;
  return providers[providerName] || DEFAULT_PROVIDERS[providerName] || null;
}

function cliAvailable(cmd) {
  try {
    execTool(cmd, ["--version"], {
      shims: true,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 30000,
    });
    return true;
  } catch {
    return false;
  }
}

function providerAvailable(providerName) {
  if (providerName === "claude") return true;
  if (providerBreaker) {
    try {
      if (providerBreaker.isDown(providerName)) return false;
    } catch {
    }
  }
  const cfg = getProviderConfig(providerName);
  if (!cfg) return false;
  return cliAvailable(cfg.cli);
}

function tempFilePath(role) {
  const runtimeDir = PATHS.runtime;
  const tmpDir = path.join(runtimeDir, ".provider-tmp");
  fs.mkdirSync(tmpDir, { recursive: true });
  const id = crypto.randomBytes(4).toString("hex");
  return path.join(tmpDir, `${role}-${Date.now()}-${id}.txt`);
}

const _availabilityCache = new Map();
function modelAvailable(providerName, model) {
  const key = `${providerName}:${model}`;
  const cached = _availabilityCache.get(key);
  if (cached && Date.now() - cached.ts < 12 * 60_000) return cached.value;

  let available = true;
  try {
    if (providerName === "openai") {
      available = true;
    }
  } catch {
    available = true;
  }

  _availabilityCache.set(key, { ts: Date.now(), value: available });
  return available;
}

function extractReportedModel(output) {
  if (!output) return null;
  try {
    const parsed = typeof output === "string" ? JSON.parse(output) : output;
    if (parsed && parsed.model) return String(parsed.model).toLowerCase();
  } catch {
  }
  const fence = output.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) {
    try {
      const parsed = JSON.parse(fence[1]);
      if (parsed && parsed.model) return String(parsed.model).toLowerCase();
    } catch {
    }
  }
  const m1 = output.match(/model[:\s]+["']?([a-z0-9.\-]+)["']?/i);
  if (m1) return m1[1].toLowerCase();
  return null;
}

function modelsMatch(requested, reported) {
  if (!reported) return true;
  const a = requested.toLowerCase();
  const b = reported.toLowerCase();
  if (a === b) return true;
  if (a.startsWith(b) || b.startsWith(a)) return true;
  if (a.startsWith("gpt-5") && b === "gpt-5") return true;
  return false;
}

function roleWritesFiles(role, opts) {
  try {
    const { roleSpecFrontmatter } = require("../../dispatch/effective-pin");
    const tools = String(roleSpecFrontmatter(normalizeRole(role), opts).tools || "");
    return tools
      .replace(/^\[|\]$/g, "")
      .split(",")
      .some((t) => ["Write", "Edit"].includes(t.trim().replace(/["']/g, "")));
  } catch {
    return false;
  }
}

function codexSandboxArgs(opts) {
  const writes = (!opts.sandbox || opts.sandbox === "workspace-write") && roleWritesFiles(opts.role, opts);
  return writes ? ["--sandbox", "workspace-write"] : ["--disable", "code_mode_host", "--sandbox", "read-only"];
}

function buildProviderArgv(providerName, model, reasoningArgs = [], opts = {}) {
  const images = Array.isArray(opts.images) ? opts.images : [];
  if (images.length && providerName !== "openai") {
    return { fail: true, error: `Provider "${providerName}" cannot take a picture.` };
  }
  if (providerName === "openai") {
    const sandboxArgs = codexSandboxArgs(opts);
    if (images.length && !sandboxArgs.includes("read-only")) {
      return { fail: true, error: "A picture is sent only on a reading call." };
    }
    if (opts.ownFolder && !sandboxArgs.includes("read-only")) {
      return { fail: true, error: "A call from its own folder is sent only on a reading call." };
    }
    const imageArgs = images.flatMap((file) => ["-i", file]);
    const folderArgs = images.length || opts.ownFolder ? ["--skip-git-repo-check"] : [];
    const lastMessageArgs = opts.lastMessageFile && sandboxArgs.includes("read-only") ? ["-o", opts.lastMessageFile] : [];
    return { toolId: "codex", argv: ["exec", ...sandboxArgs, ...folderArgs, ...reasoningArgs, ...imageArgs, "-m", model, ...lastMessageArgs, "-"], usesStdin: true };
  }
  if (providerName === "antigravity") {
    const agyModel = require("../../dispatch/catalog").agyModelName(model, { served: opts.agyServed });
    const agyTimeoutRaw = mcEnv.readEnv("AGY_PRINT_TIMEOUT");
    const grammar = /^[0-9]+(ms|s|m|h)?$/;
    let agyTimeout;
    let printTimeoutNote = null;
    if (agyTimeoutRaw && grammar.test(agyTimeoutRaw)) {
      agyTimeout = agyTimeoutRaw;
    } else {
      const { foregroundAwareTimeout, WRAPPER_DEFAULTS } = require("../../dispatch/timeout-policy");
      const wrapperMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
        ? opts.timeoutMs
        : foregroundAwareTimeout(WRAPPER_DEFAULTS["run-provider"], opts);
      const wantSeconds = 600;
      const wantMs = wantSeconds * 1000;
      const ceilingMs = Math.max(30 * 1000, wrapperMs - 30 * 1000);
      const useMs = Math.min(wantMs, ceilingMs);
      agyTimeout = `${Math.floor(useMs / 1000)}s`;
      if (useMs < wantMs) printTimeoutNote = `print timeout clamped to ${agyTimeout} (wrapper bound ${Math.floor(wrapperMs / 1000)}s minus a 30s margin; set MC_DISPATCH_BACKGROUND=1 for the full ${wantSeconds}s)`;
    }
    const writes = (!opts.sandbox || opts.sandbox === "workspace-write") && roleWritesFiles(opts.role, opts);
    const toolArgs = writes ? [] : require("../../dispatch/safe-spawn").AGY_NO_TOOLS_ARGS;
    return { toolId: "agy", argv: ["--model", agyModel, "--print-timeout", agyTimeout, ...toolArgs, "-p", opts.prompt || ""], usesStdin: false, printTimeout: agyTimeout, ...(printTimeoutNote ? { printTimeoutNote } : {}) };
  }
  return {
    fail: true,
    error: `Provider "${providerName}" uses a custom cfg.syntax not covered by the dispatch safety kernel (safe-spawn ARG_POLICY). Add a tool-ID + arg-policy before dispatching — refusing an unvetted shell spawn.`,
  };
}

function runProvider(role, prompt, opts = {}) {
  const { foregroundAwareTimeout, WRAPPER_DEFAULTS } = require("../../dispatch/timeout-policy");
  const timeoutMs = foregroundAwareTimeout(
    opts.timeoutMs || WRAPPER_DEFAULTS["run-provider"],
    opts,
  );
  const strict = opts.strict !== false;
  const providerName = opts.provider || getProviderForRole(role);

  if (providerName === "claude") {
    return {
      ok: false,
      provider: "claude",
      output: "",
      fallback: false,
      error:
        "Provider is Claude — dispatch via Claude Code Agent tool, not this bridge.",
    };
  }

  const cfg = getProviderConfig(providerName);
  if (!cfg) {
    return {
      ok: false,
      provider: providerName,
      output: "",
      fallback: true,
      error: `Unknown provider: ${providerName}`,
      ...finalMessageField(providerName),
    };
  }

  const images = Array.isArray(opts.images) ? opts.images : [];
  const ownFolder = opts.ownFolder === true;
  const refusedFolder = (error) => ({ ok: false, provider: providerName, output: "", fallback: true, error, ...finalMessageField(providerName) });
  if (images.length && !(safeSpawn && safeSpawn.isPictureWorkFolder(process.cwd(), images))) {
    return refusedFolder("a picture is sent only from its own empty temporary folder");
  }
  if (ownFolder && !images.length && !(safeSpawn && safeSpawn.isOwnWorkFolder(process.cwd()))) {
    return refusedFolder("the call is sent only from its own empty temporary folder");
  }

  const probeCliAvailable = opts.cliAvailable || cliAvailable;
  if (!probeCliAvailable(cfg.cli)) {
    return {
      ok: false,
      provider: providerName,
      output: "",
      fallback: true,
      error: `CLI "${cfg.cli}" not found — install it or switch provider to ${cfg.fallback || "claude"}`,
      ...finalMessageField(providerName),
    };
  }

  const model = opts.model || legacyAliasPin(role, providerName) || cfg.default_model;

  if (strict && !modelAvailable(providerName, model)) {
    return {
      ok: false,
      provider: providerName,
      model,
      output: "",
      fallback: false,
      strictFailure: true,
      ...finalMessageField(providerName),
      error: `Model ${model} is not available on your ${providerName} account. Upgrade your tier, or edit manifest.providers.${providerName}.default_model to a model you have access to. Refusing to silently downgrade.`,
    };
  }

  const promptFile = tempFilePath(role);
  fs.writeFileSync(promptFile, prompt, "utf8");

  const reading = providerName === "openai" && codexSandboxArgs({ role, sandbox: opts.sandbox }).includes("read-only");
  const lastMessage = reading ? makeLastMessagePath() : null;
  let lastMessageFile = null;
  let agyName = null;

  try {
    const promptContent = fs.readFileSync(promptFile, "utf8");

    const reasoningFlag = buildReasoningFlag(
      providerName,
      role,
      Object.prototype.hasOwnProperty.call(opts, "effort") ? opts.effort : undefined,
    );

    const reasoningArgs = reasoningFlag
      ? reasoningFlag.split(/\s+/).filter(Boolean)
      : [];
    lastMessageFile =
      lastMessage && safeSpawn && safeSpawn.assertArgs("codex", ["exec", "-o", lastMessage.file, "-"]).ok
        ? lastMessage.file
        : null;
    let agyServed;
    if (providerName === "antigravity") {
      const listed = (opts.agyServedList || require("../../dispatch/agy-names").servedList)({ wantId: model });
      agyServed = listed.rows;
      const pick = require("../../dispatch/catalog").pickAgyName(model, agyServed);
      agyName = {
        agy_model_name: pick.name,
        agy_name_source: pick.source === "catalog" ? "catalog" : listed.source === "stale" ? "stale-list" : "list",
      };
    }
    const built = buildProviderArgv(providerName, model, reasoningArgs, {
      prompt: promptContent,
      agyServed,
      role,
      sandbox: opts.sandbox,
      timeoutMs,
      lastMessageFile,
      images: opts.images,
      ownFolder,
    });
    if (built.fail) {
      return { ok: false, provider: providerName, model, output: "", fallback: true, error: built.error, ...finalMessageField(providerName) };
    }
    const { toolId, argv, usesStdin } = built;

    const gitCfgIdx = parseInt(process.env.GIT_CONFIG_COUNT, 10) || 0;
    const childEnv = {
      ...process.env,
      GIT_CONFIG_COUNT: String(gitCfgIdx + 1),
      [`GIT_CONFIG_KEY_${gitCfgIdx}`]: "safe.directory",
      [`GIT_CONFIG_VALUE_${gitCfgIdx}`]: "*",
    };

    if (!safeSpawn) {
      const e = new Error(
        "dispatch safety kernel (scripts/dispatch/safe-spawn.js) unavailable — refusing the legacy shell:true spawn. Restore the module.",
      );
      e.kernelMissing = true;
      throw e;
    }
    let antigravityStartMs = null;
    let agyPromptBytes = null;
    if (providerName === "antigravity") {
      const pi = argv.indexOf("-p");
      agyPromptBytes = pi >= 0 && typeof argv[pi + 1] === "string" ? Buffer.byteLength(argv[pi + 1], "utf8") : null;
      require("../../dispatch/agy-start-slot").takeAgyStartSlot();
      antigravityStartMs = Date.now();
    }
    const spawned = safeSpawn.safeSpawnSync(toolId, argv, {
      cwd: images.length || ownFolder ? process.cwd() : PROJECT,
      env: childEnv,
      input: usesStdin ? promptContent : undefined,
      timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
    });
    const agyEndedMs = Date.now();
    const stderrText = spawned.stderr || "";
    const stderrBytes = Buffer.byteLength(stderrText, "utf8");
    if (!spawned.ok) {
      const detail = spawned.violations
        ? `arg-policy: ${spawned.violations.join("; ")}`
        : spawned.detail
          ? spawned.detail
          : stderrText.trim() || spawned.reason || `exit ${spawned.exitCode}`;
      const e = new Error(detail);
      e.stderr = stderrText;
      e.status = spawned.exitCode;
      e.stderrBytes = stderrBytes;
      e.reaped = spawned.reaped;
      e.reason = spawned.reason;
      throw e;
    }
    const rawOutput = (spawned.stdout || "").trim();

    const output = rawOutput;
    const actualModel = null;

    let authFallback;
    let agyRunLogName = null;
    let agySkippedLines = null;
    if (providerName === "antigravity") {
      const { findAgyRunLog, detectAgyRunAuth } = require("../../dispatch/agy-auth-tells");
      const logDir = require("path").join(require("os").homedir(), ".gemini", "antigravity-cli", "log");
      const found = findAgyRunLog({ logDir, startedMs: antigravityStartMs, runPid: spawned.pid });
      const runAuth =
        found.runLog === null
          ? null
          : detectAgyRunAuth({
              runLog: found.runLog,
              startedMs: antigravityStartMs,
              runPid: spawned.pid,
              promptBytes: agyPromptBytes,
              endedMs: agyEndedMs,
            });
      authFallback = runAuth === null ? "indeterminate" : runAuth.auth_fallback;
      agyRunLogName = runAuth && runAuth.checks_passed === true ? found.file : null;
      agySkippedLines = runAuth && Number.isInteger(runAuth.skipped_lines) ? runAuth.skipped_lines : null;
    }

    if (strict && !modelsMatch(model, actualModel)) {
      return {
        ok: false,
        provider: providerName,
        model,
        actualModel,
        output,
        fallback: false,
        strictFailure: true,
        ...finalMessageField(providerName, lastMessageFile ? hasFinalMessage(lastMessageFile) : null),
        error: `Silent downgrade: requested ${model}, CLI served ${actualModel}. Refusing to accept — the whole point of cross-provider is model-specific review. Options: (1) upgrade provider tier, (2) edit manifest.providers.${providerName}.default_model to "${actualModel}", (3) pass opts.strict=false to accept any model returned.`,
      };
    }

    return {
      ok: true,
      provider: providerName,
      model,
      actualModel,
      output,
      stderrBytes,
      cmd: [toolId, ...argv].join(" ").slice(0, 200),
      ...(spawned.tool && spawned.tool.path
        ? {
            tool_path: spawned.tool.path,
            tool_version: (spawned.tool.resolution && spawned.tool.resolution.chosen_version) || null,
            tool_choice: (spawned.tool.resolution && spawned.tool.resolution.reason) || null,
            ...(spawned.tool.resolution && Array.isArray(spawned.tool.resolution.alternatives) && spawned.tool.resolution.alternatives.length
              ? { tool_alternatives: spawned.tool.resolution.alternatives }
              : {}),
          }
        : {}),
      ...(authFallback !== undefined ? { auth_fallback: authFallback } : {}),
      ...(providerName === "antigravity" ? { agy_pid: spawned.pid, agy_run_log: agyRunLogName, agy_skipped_lines: agySkippedLines } : {}),
      ...(built.printTimeout ? { agy_print_timeout: built.printTimeout } : {}),
      ...(built.printTimeoutNote ? { agy_print_timeout_note: built.printTimeoutNote } : {}),
      ...(agyName || {}),
      ...finalMessageField(providerName),
    };
  } catch (err) {
    if (lastMessageFile && err && typeof err === "object") err.finalMessageWritten = hasFinalMessage(lastMessageFile);
    if (agyName && err && typeof err === "object") {
      err.agyName = agyName;
      if (/invalid model selection|is not recognized/i.test(`${err.stderr || ""}\n${err.message || ""}`)) {
        try {
          (opts.agyMarkStale || require("../../dispatch/agy-names").markStale)();
        } catch {
        }
      }
    }
    return handleProviderFailure(err, { providerName, model, cfg });
  } finally {
    if (!mcEnv.readEnv("PROVIDER_DEBUG")) {
      try {
        fs.unlinkSync(promptFile);
      } catch {
      }
    }
    if (lastMessage) {
      try {
        fs.rmSync(lastMessage.dir, { recursive: true, force: true, maxRetries: 3 });
      } catch {
      }
    }
  }
}

const MAX_FINAL_MESSAGE_BYTES = 4 * 1024 * 1024;

function hasFinalMessage(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_FINAL_MESSAGE_BYTES) return false;
    return fs.readFileSync(file, "utf8").trim().length > 0;
  } catch {
    return false;
  }
}

function makeLastMessagePath() {
  try {
    const dir = fs.mkdtempSync(path.join(os_mod.tmpdir(), "mc-codex-"));
    return { dir, file: path.join(dir, "last-message.txt") };
  } catch {
    return null;
  }
}

function parseProviderJson(output) {
  if (!output) return null;
  try {
    return JSON.parse(output);
  } catch {
  }
  const match = output.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (match) {
    const preFence = output.slice(0, match.index ?? 0);
    const preLen = preFence.trim().length;
    if (preLen > 500) {
      process.stderr.write(
        `[parseProviderJson] prose-leak: ${preLen} chars of narrative before JSON fence (reviewer ignored JSON-only constraint)\n`,
      );
    }
    try {
      return JSON.parse(match[1].trim());
    } catch {
    }
  }
  return null;
}

function assertStrictModel(envelope, expectedModel) {
  if (!envelope || typeof envelope !== "object") return true;
  const stats = envelope.stats || envelope._stats;
  if (!stats || typeof stats !== "object") return true;
  const actualMode = stats.mode || stats.model;
  if (!actualMode || typeof actualMode !== "string") return true;
  if (actualMode.includes(expectedModel)) return true;
  process.stderr.write(
    `[strict-model-assertion] FAIL: expected ${expectedModel}, got ${actualMode} (silent fallback detected)\n`,
  );
  return false;
}

module.exports = {
  runProvider,
  legacyAliasPin,
  buildProviderArgv,
  getProviderForRole,
  providerForRoleStrict,
  getProviderConfig,
  getReasoningEffort,
  buildReasoningFlag,
  providerAvailable,
  parseProviderJson,
  assertStrictModel,
  classifyQuotaFailure,
  classifyAgyError,
  handleProviderFailure,
  suggestFallbackProvider,
  PROVIDER_FAMILY,
  DEFAULT_PROVIDERS,
  DEFAULT_AGENT_PROVIDERS,
  LITERAL_DEFAULT_AGENT_PROVIDERS,
  DEFAULT_REASONING_EFFORT,
};
