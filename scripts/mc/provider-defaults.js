"use strict";
const fs = require("fs");
const path = require("path");
const { outsideRoot, sha256Buffer } = require("./transaction");
const { decodeUtf8Strict } = require("./lib/merge-local");
const { writeViaTemp, assertUnchanged } = require("./lib/write-via-temp");
const { SHIPPED_PROVIDER_DEFAULTS } = require("./scaffold-core");

const EARLIER_DEFAULT_MODELS = Object.freeze({
  claude: Object.freeze([]),
  openai: Object.freeze(["gpt-5.4", "gpt-5.5", "gpt-5.6-sol", "gpt-6.1-sol"]),
  antigravity: Object.freeze(["gemini-3.1-pro-high", "gemini-4-argon-high"]),
});
const EARLIER_GOOGLE_LINES = Object.freeze(["agy --model {model} --print-timeout 90s -p"]);

const NOT_IN_FORM = "not moved: the file is not in the form this step writes";
const SHIPPED_NOTE = "a default an earlier Master Console shipped";
const KEPT_BY_SETTING = "mc.keepProviderDefaults is true";

function safeValue(v) {
  const str = String(v);
  if (/^[\x21-\x7e]{1,100}$/.test(str)) return str;
  const chars = Array.from(str);
  const cut = chars.length > 100;
  const esc = chars
    .slice(0, 100)
    .map((c) => (/^[\x20-\x7e]$/.test(c) && c !== '"' && c !== "\\" ? c : "\\u{" + c.codePointAt(0).toString(16) + "}"))
    .join("");
  return '"' + esc + (cut ? "..." : "") + '"' + (cut ? " (cut at 100 characters)" : "");
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function moveDefaults(parsed, keep) {
  const lines = [];
  let changed = false;
  const providers = isObject(parsed) ? parsed.providers : null;
  if (!isObject(providers)) return { lines, changed };
  for (const key of ["claude", "openai", "antigravity"]) {
    const block = providers[key];
    if (!isObject(block) || typeof block.default_model !== "string") continue;
    const now = SHIPPED_PROVIDER_DEFAULTS[key].default_model;
    const have = safeValue(block.default_model);
    const raw = block.default_model;
    if (keep) {
      lines.push(`${key} default model ${have} kept: ${KEPT_BY_SETTING}`);
    } else if (raw === now) {
      lines.push(`${key} default model ${have} already current`);
    } else if (EARLIER_DEFAULT_MODELS[key].includes(raw)) {
      block.default_model = now;
      changed = true;
      lines.push(`${key} default model: ${have} -> ${now} (${SHIPPED_NOTE})`);
    } else {
      lines.push(`${key} default model ${have} kept: set in this project`);
    }
  }
  const google = isObject(providers.antigravity) ? providers.antigravity : null;
  if (google && typeof google.syntax === "string") {
    const now = SHIPPED_PROVIDER_DEFAULTS.antigravity.syntax;
    if (keep) {
      lines.push(`Google call line kept: ${KEPT_BY_SETTING}`);
    } else if (google.syntax === now) {
      lines.push("Google call line already current");
    } else if (EARLIER_GOOGLE_LINES.includes(google.syntax)) {
      google.syntax = now;
      changed = true;
      lines.push("Google call line: moved to match (not used by calls; updated to match)");
    } else {
      lines.push("Google call line kept: set in this project");
    }
  }
  return { lines, changed };
}

function applyProviderDefaults(targetRoot, apply) {
  const root = path.resolve(targetRoot || process.cwd());
  const file = path.join(root, ".claude", "manifest.json");

  const outside = outsideRoot(root, file);
  if (outside) return { moved: false, report: [`not moved: ${outside} — not written through the link`] };
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return { moved: false, report: [] };
    return { moved: false, report: [`not moved: .claude/manifest.json cannot be read (${e.code})`] };
  }
  const text = decodeUtf8Strict(buf);
  let parsed;
  try {
    parsed = text === null ? null : JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (!isObject(parsed)) return { moved: false, report: [NOT_IN_FORM] };

  const keep = isObject(parsed.mc) && parsed.mc.keepProviderDefaults === true;
  const { lines, changed } = moveDefaults(parsed, keep);
  if (!changed) return { moved: false, report: lines };

  if (JSON.stringify(JSON.parse(text), null, 2) + "\n" !== text) return { moved: false, report: [NOT_IN_FORM] };
  if (!apply) return { moved: false, report: lines };
  const readSha = sha256Buffer(buf);
  try {
    writeViaTemp(file, Buffer.from(JSON.stringify(parsed, null, 2) + "\n", "utf8"), () =>
      assertUnchanged(file, ".claude/manifest.json", readSha),
    );
  } catch (e) {
    if (e && e.code === "ECHANGED") {
      return { moved: false, report: ["not moved: .claude/manifest.json changed while the update ran; nothing written"] };
    }
    throw e;
  }
  return { moved: true, report: lines };
}

module.exports = { applyProviderDefaults, safeValue, EARLIER_DEFAULT_MODELS, EARLIER_GOOGLE_LINES };
