"use strict";

const SETTING = "mc.securityClaudeOnlyFallback";
const MANIFEST = ".claude/manifest.json";
const LABEL = "reviewed by Claude only — no second lab";

const has = (o, k) => o !== null && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);

const LAB_NAMES = Object.freeze({ openai: "Codex", antigravity: "Gemini (agy)" });

function labName(provider) {
  return has(LAB_NAMES, provider) ? LAB_NAMES[provider] : String(provider);
}

const NOT_FOUND_RE = /^tool '[^']+' not found on PATH$/;
function isNotFoundOnPath(reason) {
  return NOT_FOUND_RE.test(String(reason));
}

function cleanReason(reason) {
  if (reason === null || reason === undefined) return "";
  return String(reason).replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").replace(/\s+/g, " ").trim();
}

const SETTING_OFF_HEAD =
  `A review by Claude alone does not count here because the Claude-only setting is off. If Codex and Gemini (agy) are both ` +
  `signed out or not installed, set ${SETTING} to true in ${MANIFEST} so a review by Claude alone counts.`;
const SETTING_OFF =
  `${SETTING_OFF_HEAD} Otherwise the second lab the full review needs is Codex: sign in with codex login, then run the review again.`;

const AGY_UNKNOWN =
  "Gemini (agy) is installed but its sign-in could not be read, so a review by Claude alone cannot count: " +
  "open agy and sign in, or take agy off PATH.";

function codexUnknown(reason) {
  const r = cleanReason(reason);
  const why = r ? ` (${r})` : "";
  return (
    `Codex is installed but its sign-in could not be read${why}, so a review by Claude alone cannot count: ` +
    "run codex login, or take codex off PATH."
  );
}

function labSignedIn(provider) {
  return `${labName(provider)} is signed in, so a review by Claude alone does not count while it is.`;
}

const ON_NOTICE =
  `Security reviews: when Codex and Gemini (agy) are both signed out or not installed, a review by Claude alone counts and is labelled ` +
  `"${LABEL}". The full security review needs Codex as its second lab; ` +
  `Gemini (agy) is what the one-pass review uses. To turn this off, set ${SETTING} to false in ${MANIFEST}.`;

const OFF_NOTICE =
  `Security reviews: the Claude-only setting is off, so a review by Claude alone does not count and a security review with no second ` +
  `lab stays held. To let it count when Codex and Gemini (agy) are both signed out or not installed (labelled "${LABEL}"), ` +
  `set ${SETTING} to true in ${MANIFEST}.`;

const TOOL_OF = Object.freeze({ openai: "codex", antigravity: "agy" });
function labPresence(provider, opts = {}) {
  const id = has(TOOL_OF, provider) ? TOOL_OF[provider] : null;
  if (!id) return { presence: "unreadable", reason: "unknown lab" };
  const none = "it could not be looked up";
  try {
    const resolve = typeof opts.resolveTool === "function" ? opts.resolveTool : (t) => require("./safe-spawn").resolveTool(t);
    const t = resolve(id);
    if (t && t.ok === true) return { presence: "installed", reason: null };
    if (isNotFoundOnPath(t && t.reason)) return { presence: "not installed", reason: null };
    return { presence: "unreadable", reason: cleanReason(t && t.reason) || none };
  } catch (e) {
    return { presence: "unreadable", reason: cleanReason(e && e.message ? e.message : e) || none };
  }
}

const INSTALL_HINT = Object.freeze({
  openai: "install it (npm i -g @openai/codex), then run codex login",
  antigravity: "install the Antigravity agy tool, then open agy and sign in",
});
const SIGNIN_HINT = Object.freeze({ openai: "run codex login", antigravity: "open agy and sign in" });
const hint = (table, provider, fallback) => (has(table, provider) ? table[provider] : fallback);

const ROLE_NOTE = Object.freeze({
  openai: "the full security review needs Codex as its second lab",
  antigravity: "the one-pass review uses Gemini (agy); in the full review it is optional",
});

function labStatusLine(provider, signedIn, presence) {
  const name = labName(provider);
  const pr = presence && typeof presence === "object" ? presence : {};
  const note = hint(ROLE_NOTE, provider, "its review adds a second lab");
  if (signedIn === true) return `${name}: signed in — its review is part of the security review.`;
  if (signedIn === false) {
    if (pr.presence === "not installed") {
      return `${name}: not installed — ${note}; to add it, ${hint(INSTALL_HINT, provider, "install it and sign in")}.`;
    }
    return `${name}: signed out — ${note}; to add it, ${hint(SIGNIN_HINT, provider, "sign in")}.`;
  }
  return provider === "antigravity" ? AGY_UNKNOWN : codexUnknown(pr.reason);
}

function noResultFix(provider, signedIn, presence) {
  const name = labName(provider);
  const pr = presence && typeof presence === "object" ? presence : {};
  if (signedIn === true) return `${name} is signed in but gave no result: run the review again.`;
  if (pr.presence === "not installed") return `${name} gave no result: it is not installed, so ${hint(INSTALL_HINT, provider, "install it and sign in")}.`;
  return `${name} gave no result: ${hint(SIGNIN_HINT, provider, "sign in")}, then run the review again.`;
}

function claudeOnlyNextStep({ optIn, signedIn, reasons, missing, presence } = {}) {
  const miss = (Array.isArray(missing) ? missing : []).filter((p) => has(LAB_NAMES, p));
  const pres = presence && typeof presence === "object" ? presence : {};
  const s = signedIn && typeof signedIn === "object" ? signedIn : {};
  const val = (p) => (has(s, p) && (s[p] === true || s[p] === false) ? s[p] : null);
  const pr = (p) => (has(pres, p) ? pres[p] : null);
  if (optIn !== true) {
    return miss.length ? `${SETTING_OFF_HEAD} Otherwise: ${miss.map((p) => noResultFix(p, val(p), pr(p))).join(" ")}` : SETTING_OFF;
  }
  const r = reasons && typeof reasons === "object" ? reasons : {};
  for (const p of ["antigravity", "openai"]) {
    if (val(p) === null) return p === "antigravity" ? AGY_UNKNOWN : codexUnknown(has(r, p) ? r[p] : null);
  }
  const blocking = ["antigravity", "openai"].filter((p) => val(p) === true);
  if (!blocking.length) return null;
  if (!miss.length) return labSignedIn(blocking[0]);
  const parts = miss.map((p) => noResultFix(p, val(p), pr(p)));
  return parts.join(" ");
}

module.exports = {
  SETTING,
  MANIFEST,
  LABEL,
  LAB_NAMES,
  labName,
  isNotFoundOnPath,
  cleanReason,
  SETTING_OFF,
  AGY_UNKNOWN,
  codexUnknown,
  labSignedIn,
  ON_NOTICE,
  OFF_NOTICE,
  claudeOnlyNextStep,
  labPresence,
  labStatusLine,
};
