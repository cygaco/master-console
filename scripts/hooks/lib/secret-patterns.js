"use strict";

const SECRET_PATTERNS = Object.freeze(
  [
    {
      pattern: /(?:sk|pk)-[a-zA-Z0-9_-]{20,}/,
      name: "API key (sk-/pk- prefix)",
    },
    {
      pattern: /ANTHROPIC_API_KEY\s*=\s*['"]?sk-/,
      name: "Anthropic API key assignment",
    },
    {
      pattern: /BRIGHTDATA_API_KEY\s*=\s*['"]?\w{10,}/,
      name: "Bright Data API key assignment",
    },
    {
      pattern: /UPSTASH_REDIS_REST_TOKEN\s*=\s*['"]?\w{10,}/,
      name: "Upstash token assignment",
    },
    {
      pattern: /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/,
      name: "Private key",
    },
    {
      pattern: /(?:password|passwd|secret)\s*[:=]\s*['"][^'"]{8,}['"]/i,
      name: "Hardcoded password",
    },
    {
      pattern: /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/,
      name: "JWT token",
    },
    {
      pattern: /ghp_[a-zA-Z0-9_]{36}/,
      name: "GitHub personal access token",
    },
    {
      pattern: /gho_[a-zA-Z0-9_]{36}/,
      name: "GitHub OAuth token",
    },
    {
      pattern: /ghu_[a-zA-Z0-9_]{36}/,
      name: "GitHub user-to-server token",
    },
    {
      pattern: /STRIPE_SECRET_KEY\s*=\s*['"]?sk_/,
      name: "Stripe secret key assignment",
    },
    {
      pattern: /STRIPE_WEBHOOK_SECRET\s*=\s*['"]?whsec_/,
      name: "Stripe webhook secret assignment",
    },
    {
      pattern: /JWT_SECRET\s*=\s*['"]?[^'"]{10,}/,
      name: "JWT secret assignment",
    },
    {
      pattern: /GOOGLE_CLIENT_SECRET\s*=\s*['"]?[^'"]{10,}/,
      name: "Google OAuth client secret",
    },
    {
      pattern: /LINKEDIN_CLIENT_SECRET\s*=\s*['"]?[^'"]{10,}/,
      name: "LinkedIn OAuth client secret",
    },
  ].map((entry) => Object.freeze(entry)),
);

const MARKER = "[redacted]";
const SPACE = /\s/;
const NEWLINE = /[\r\n]/;
const QUOTE = /['"]/;
const MAX_LENGTH = 262144;
const ASSIGNMENT = /\w+\s*[:=]\s*/y;

const LOCATORS = SECRET_PATTERNS.map(({ pattern, name }) => ({
  privateKey: name === "Private key",
  assigns: /\\s\*(?:=|\[:=\])/.test(pattern.source),
  find: new RegExp(pattern.source.replace(/\{(\d+),\}$/, "{$1}"), `${pattern.flags}g`),
}));

function runFinder(text) {
  let from = 0;
  let to = 0;
  return (at) => {
    if (at < from || at >= to) {
      from = at;
      to = at;
      while (from > 0 && !SPACE.test(text[from - 1])) from--;
      while (to < text.length && !SPACE.test(text[to])) to++;
    }
    return [from, to];
  };
}

function quotedEnd(text, at) {
  let i = at + 1;
  for (; i < text.length && !NEWLINE.test(text[i]); i++) {
    if (text[i] === text[at]) return i + 1;
    if (text[i] === "\\" && i + 1 < text.length && !NEWLINE.test(text[i + 1])) i++;
  }
  return i;
}

function redact(text) {
  const run = runFinder(text);
  const spans = [];
  const add = (start, end) => {
    const last = spans[spans.length - 1];
    if (!last || start < last[0] || end > last[1]) spans.push([start, end]);
  };
  for (const { find, assigns, privateKey } of LOCATORS) {
    const blockEnds = new Map();
    find.lastIndex = 0;
    for (let match = find.exec(text); match; match = find.exec(text)) {
      const { index } = match;
      const matchEnd = index + match[0].length;
      find.lastIndex = index + 1;
      if (privateKey) {
        const closing = match[0].replace("BEGIN", "END");
        if (index < blockEnds.get(closing)) continue;
        const line = new RegExp(`\\n${closing}(?=\\r?\\n|$)`, "g");
        line.lastIndex = matchEnd;
        const found = line.exec(text);
        const end = found ? line.lastIndex : text.length;
        blockEnds.set(closing, end);
        add(run(index)[0], end);
      } else if (assigns) {
        ASSIGNMENT.lastIndex = index;
        const value = index + ASSIGNMENT.exec(text)[0].length;
        if (value >= text.length) continue;
        const end = QUOTE.test(text[value]) ? quotedEnd(text, value) : run(value)[1];
        const start = NEWLINE.test(text.slice(index, value)) ? value : index;
        add(run(start)[0], end);
      } else {
        const end = matchEnd < text.length && !SPACE.test(text[matchEnd]) ? run(matchEnd)[1] : matchEnd;
        add(run(index)[0], end);
      }
    }
  }
  if (spans.length === 0) return { text, count: 0 };

  spans.sort((a, b) => a[0] - b[0]);
  const merged = [spans[0]];
  for (const [start, end] of spans.slice(1)) {
    const current = merged[merged.length - 1];
    if (start <= current[1]) current[1] = Math.max(current[1], end);
    else merged.push([start, end]);
  }

  let out = "";
  let from = 0;
  for (const [start, end] of merged) {
    out += text.slice(from, start) + MARKER;
    from = end;
  }
  return { text: out + text.slice(from), count: merged.length };
}

function redactSecrets(text) {
  if (typeof text !== "string") throw new TypeError("redactSecrets needs a string");
  if (text.length <= MAX_LENGTH) return redact(text);
  let cut = MAX_LENGTH;
  while (cut >= 0 && !SPACE.test(text[cut])) cut--;
  if (cut < 0) return { text: MARKER, count: 1, truncated: true };
  return { ...redact(text.slice(0, cut)), truncated: true };
}

function matchesAny(text) {
  if (typeof text !== "string") throw new TypeError("matchesAny needs a string");
  return SECRET_PATTERNS.some(({ pattern }) => new RegExp(pattern).test(text));
}

function countMatches(text) {
  if (typeof text !== "string") throw new TypeError("countMatches needs a string");
  const spans = [];
  for (const { pattern } of SECRET_PATTERNS) {
    for (const match of text.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
      spans.push([match.index, match.index + match[0].length]);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  let count = 0;
  let end = 0;
  for (const [from, to] of spans) {
    if (from >= end) count++;
    end = Math.max(end, to);
  }
  return count;
}

module.exports = { SECRET_PATTERNS, redactSecrets, matchesAny, countMatches };
