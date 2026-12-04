"use strict";

const ALLOWED = { finish: ["ok", "applied", "outcome"], validatePlan: ["ok"] };
const KEYS = /^(ok|applied|outcome)$/;

const TOKEN =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|(?<=(?:[(,=:[!&|?{};]|\breturn)\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/g;

function codeOnly(src) {
  return src.replace(TOKEN, (m, offset) => {
    if (/^["']/.test(m) && KEYS.test(m.slice(1, -1)) && /^\s*:/.test(src.slice(offset + m.length))) {
      return ` ${m.slice(1, -1)} `;
    }
    return m.replace(/[^\n]/g, " ");
  });
}

function functionSpan(code, name) {
  const head = new RegExp(`\\bfunction\\s+${name}\\s*\\(`).exec(code);
  if (!head) return null;
  let i = head.index + head[0].length;
  for (let depth = 1; i < code.length && depth; i++) depth += code[i] === "(" ? 1 : code[i] === ")" ? -1 : 0;
  i = code.indexOf("{", i);
  for (let depth = 0; i >= 0 && i < code.length; i++) {
    depth += code[i] === "{" ? 1 : code[i] === "}" ? -1 : 0;
    if (!depth) return [head.index, i + 1];
  }
  return null;
}

const RESULT_KEY =
  /(?<=[{,]\s*)(?:ok|applied|outcome)(?=\s*:)|(?<=\{\s*)(?:ok|applied|outcome)(?=\s*[,}])|(?<=,\s*)(?:ok|applied|outcome)(?=\s*\})|(?<=\.)(?:ok|applied|outcome)(?=\s*=(?!=))/g;

function strayResultLiterals(src) {
  const code = codeOnly(src);
  const spans = Object.entries(ALLOWED).map(([name, keys]) => ({ keys, span: functionSpan(code, name) }));
  const found = [];
  for (const m of code.matchAll(RESULT_KEY)) {
    const allowed = spans.some((a) => a.span && m.index >= a.span[0] && m.index < a.span[1] && a.keys.includes(m[0]));
    if (!allowed) found.push(`line ${code.slice(0, m.index).split("\n").length}: ${m[0]}`);
  }
  return found;
}

module.exports = { strayResultLiterals };
