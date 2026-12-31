#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const { spawnTool } = require("../hooks/lib/tool-path");

const MAX_BYTES = 2 * 1024 * 1024;
const PRIVATE_KEY = "a private key block";

const START = "(?<![A-Za-z0-9])";
const TELLING = "(?:secret|password|passwd|passphrase|credential|token|api[_-]?key|access[_-]?key|private[_-]?key|pwd)";
const SEPARATOR = "[\"'`]?\\]?\\s{0,4}(?:=>|:=|\\|\\||\\?\\?|[:=])\\s{0,4}";
const COMMA = "[\"'`]?\\s{0,4},\\s{0,4}";
const NO_NAME = "(?![a-z]+(?:_[a-z]+)+[\"'`])";
const NO_REFERENCE = "(?![a-z_]\\w*(?:\\.[a-z_]\\w*)+[\"'`])";
const VALUE = "(?![$<{%/.]|https?:)[^\\s\"'`]{8,}(?=[\"'`])";
const DIGIT_SOON = "(?=[^\\s\"'`]{0,200}\\d)";

const startsWith = (what) => (m, prefix) => `${what} that starts with ${prefix}`;
function tokenKind(token) {
  try {
    const { role } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    if (typeof role === "string" && /^[a-z_]{1,30}$/.test(role)) return `a signed web token with the role ${role}`;
  } catch {
  }
  return "a signed web token";
}

const SHAPES = [
  [new RegExp(`${START}((?:sk|rk|pk)[-_](?:(?:live|test|ant|proj|or|svcacct|admin)[-_])?)(?=[\\w-]{0,200}\\d)[\\w-]{16,}`, "g"), startsWith("an API key")],
  [new RegExp(`${START}(sk-)[A-Za-z0-9]{20,}`, "g"), startsWith("an API key")],
  [new RegExp(`${START}(AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])`, "g"), startsWith("a cloud access key id")],
  [new RegExp(`${START}(ya29\\.)[\\w.-]{16,}`, "g"), startsWith("an access token")],
  [new RegExp(`${START}(gh[pousr]_|github_pat_|glpat-|xox[abeoprs]-|AIza|npm_|hf_|whsec_|sbp_|sb_secret_)[\\w+/=-]{16,}`, "g"), startsWith("an access token")],
  [new RegExp(`${START}(SG\\.)[\\w-]{16,}\\.[\\w-]{16,}`, "g"), startsWith("an access token")],
  [/(?<!\w)(?<!\w-)eyJ[\w-]{10,3000}\.[\w-]{10,6000}(?:\.[\w-]{0,3000})?/g, tokenKind],
  [new RegExp(`${START}LS0tLS1CRUdJTi[A-Za-z0-9+/]*={0,2}`, "g"), () => "a key or certificate in base64"],
  [/(?<=:\/\/[^\s:/@'"`]{0,80}:)(?![$<{%])[^\s@/'"`]{3,}(?=@)/g, () => "a password in an address"],
  [new RegExp(`(?<=${TELLING}${SEPARATOR}["'\`])${NO_REFERENCE}${VALUE}`, "gi"), () => "a value with a telling name"],
  [new RegExp(`(?<=${TELLING}${COMMA}["'\`])${NO_NAME}${NO_REFERENCE}${VALUE}`, "gi"), () => "a value with a telling name"],
  [new RegExp(`(?<=\\bpassword\\s{1,4}["'])${VALUE}`, "gi"), () => "a value with a telling name"],
  [new RegExp(`(?<=${TELLING}[\\w-]{0,30}${SEPARATOR}["'\`])${DIGIT_SOON}${VALUE}`, "gi"), () => "a value with a telling name"],
];
const BEFORE = "\\s*(?:(?://|--|[#>*+-])\\s{0,8})?";
const BARE_NAME = `${BEFORE}(?:(?:export|ENV|ARG|set|-)\\s+)?[\\w.-]{0,60}(?:${TELLING}|_pass)`;
const BARE_VALUE = "[\\w+/=!@#%^&*~-]{8,400}(?=\\s*(?:#.*)?$)";
const BARE_LINES = [
  new RegExp(`^(${BARE_NAME}[\\w.-]{0,30}\\s{0,4}[:=]\\s{0,4})(?=\\S{0,200}\\d)${BARE_VALUE}`, "i"),
  new RegExp(`^(${BARE_NAME}(?:=|\\s{0,4}:\\s{0,4}))(?!(?:undefined|required|optional|disabled)\\b)${BARE_VALUE}`, "i"),
];
const LONG_VALUE = /(?<=[:=]\s{0,4}["'`]?)[A-Za-z0-9+/]{60,}={0,2}(?=["'`]?[,;]?\s*$)/;
const KEY_HEADER = /-{4,5}BEGIN [A-Z0-9 -]{0,40}PRIVATE KEY(?: BLOCK)?-----(?:\\{1,8}[nrt]|[A-Za-z0-9+/]{16,}={0,2}|[A-Za-z0-9+/]{1,15}={0,2}(?=\s{0,4}(?:\\{1,8}[nr]|-----END))|\s{1,4}(?=[A-Za-z0-9+/]{16}|[A-Za-z0-9+/]{1,15}={0,2}\s{0,4}-----END|-----END)|(?:Proc-Type|DEK-Info): [\w,-]{1,80}(?=\\{1,8}[nr]))*(?:-----END [A-Z0-9 -]{0,40}PRIVATE KEY(?: BLOCK)?-----)?/g;
const QUOTED_LONG = /(?<=["'`])[A-Za-z0-9+/]{60,}={0,2}(?=["'`\\])/g;
const QUOTED_PART = /(?<=["'`])[A-Za-z0-9+/]{16,}={0,2}(?=["'`\\])/g;
const LINE_END = "((?:\\\\{1,8}[nr]){0,4}[\"'`]?,?(?:\\s?\\+)?[;\\\\]?)$";
const KEY_BODY = new RegExp(`^(${BEFORE}["'\`]?)[A-Za-z0-9+/]{60,}={0,2}${LINE_END}`);
const KEY_INSIDE = new RegExp(`^(${BEFORE}["'\`]?)(?:[A-Za-z0-9+/]{16,}={0,2}|=[A-Za-z0-9+/]{4})${LINE_END}`);
const KEY_LAST = new RegExp(`^(${BEFORE}["'\`]?)[A-Za-z0-9+/]{1,59}={0,2}${LINE_END}`);
const mixed = (s) => /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s);

function maskKeys(text, { diff = false } = {}) {
  const lines = text.split("\n");
  const finds = [];
  let inKey = false;
  const out = lines.map((whole, i) => {
    const hit = (what) => {
      if (!(what === PRIVATE_KEY && inKey)) finds.push({ line: i + 1, what });
      if (what === PRIVATE_KEY) inKey = true;
      return `[masked: ${what}]`;
    };
    const first = diff && /^[ +-]/.test(whole) ? whole[0] : "";
    const rest = whole.slice(first.length);
    const line = rest.trimEnd();
    const tail = rest.slice(line.length);

    const body = KEY_BODY.exec(line);
    if (body && mixed(line)) return first + body[1] + hit(PRIVATE_KEY) + body[2] + tail;
    const last = inKey && (KEY_INSIDE.exec(line) || ((lines[i + 1] || "").includes("-----END ") && KEY_LAST.exec(line)));
    if (last) return first + last[1] + hit(PRIVATE_KEY) + last[2] + tail;
    inKey = false;

    let l = line.replace(KEY_HEADER, () => hit(PRIVATE_KEY));
    if (inKey) l = l.replace(QUOTED_PART, () => hit(PRIVATE_KEY));
    for (const [shape, what] of SHAPES) l = l.replace(shape, (...m) => hit(what(...m)));
    for (const bare of BARE_LINES) l = l.replace(bare, (m, name) => name + hit("a value with a telling name"));
    for (const long of [LONG_VALUE, QUOTED_LONG]) l = l.replace(long, (m) => (mixed(m) ? hit("a long value in base64") : m));
    return first + l + tail;
  });
  return { text: out.join("\n"), finds };
}

const oneLine = (name) => String(name).replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, "?");

const NO_TEXT = Symbol("no text");

function readText(file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) return NO_TEXT;
    if (st.size > MAX_BYTES) return null;
    const bytes = fs.readFileSync(file);
    const mark = bytes.length % 2 === 0 ? bytes.toString("latin1", 0, 2) : "";
    const text = mark === "\xff\xfe" ? bytes.toString("utf16le", 2) : mark === "\xfe\xff" ? bytes.swap16().toString("utf16le", 2) : bytes.toString("utf8");
    return text.includes("\0") ? NO_TEXT : text;
  } catch {
    return null;
  }
}

function main(argv) {
  const root = path.resolve(argv[1] || ".");
  if (!(argv.length === 0 || (argv.length === 2 && argv[0] === "--root")) || !fs.existsSync(root)) {
    process.stderr.write("usage: key-shapes.js [--root <an existing folder>]\n");
    return 2;
  }
  const { isSecretFile } = require("./review-diff");
  const r = spawnTool("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
  if (r.error || r.status !== 0) {
    process.stderr.write("key-shapes: git could not list the files; nothing was looked at\n");
    return 1;
  }
  const files = [...new Set(r.stdout.split("\0").filter(Boolean))].filter((f) => fs.existsSync(path.join(root, f)));
  const closed = files.filter(isSecretFile);
  const open = files.filter((f) => !isSecretFile(f));
  const unread = [];
  const found = [];
  let noText = 0;
  for (const f of open) {
    const text = readText(path.join(root, f));
    if (text === null) unread.push(f);
    else if (text === NO_TEXT) noText++;
    else for (const { line, what } of maskKeys(text).finds) found.push(`  ${maskKeys(oneLine(f)).text}:${line} ${what}`);
  }
  const out = [`Strings that look like a key, by file and line (the strings are not shown): ${found.length}`, ...found];
  out.push(`files looked at: ${open.length - unread.length - noText}; not text, so not looked at: ${noText}; not opened because the name says they hold secrets: ${closed.length}`);
  if (unread.length) out.push(`NOT read (larger than 2 MB, or not readable), so a key in them is not listed: ${unread.length}`, ...unread.map((f) => `  ${maskKeys(oneLine(f)).text}`));
  process.stdout.write(`${out.join("\n")}\n`);
  return unread.length ? 1 : 0;
}

module.exports = { maskKeys, oneLine };

if (require.main === module) {
  process.stdout.on("error", () => {});
  process.exitCode = main(process.argv.slice(2));
}
