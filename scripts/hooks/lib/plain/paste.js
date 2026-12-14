'use strict';
const MARK = /<(\/?)pasted_content id="([A-Za-z0-9_-]{1,64})">/g;
const WORD = /pasted_content/gi;
const NOT_ONE_LINE = /[^\S \t]|\x85/;
const LEADING_NAME = /^\/[A-Za-z0-9][A-Za-z0-9_.:-]*(?![A-Za-z0-9_.:/-])/;

function pairsOf(text) {
  const marks = [...text.matchAll(MARK)];
  if (marks.length !== (text.match(WORD) || []).length || marks.length % 2) return null;
  const used = new Set();
  const pairs = [];
  for (let i = 0; i < marks.length; i += 2) {
    const open = marks[i];
    const close = marks[i + 1];
    if (open[1] || !close[1] || open[2] !== close[2] || used.has(open[2])) return null;
    used.add(open[2]);
    pairs.push({ start: open.index, end: close.index + close[0].length, inner: text.slice(open.index + open[0].length, close.index) });
  }
  return pairs;
}

function split(prompt) {
  const text = typeof prompt === 'string' ? prompt : '';
  const found = pairsOf(text);
  if (!found) return { clean: false, pairs: 0, outside: '', commands: [], short: [] };
  if (!found.length) return { clean: true, pairs: 0, outside: text, commands: [], short: [] };
  const { HINT_MAX_WORDS } = require('./core');
  let outside = '';
  let at = 0;
  const short = [];
  const commands = [];
  for (const p of found) {
    outside += `${text.slice(at, p.start)}\n`;
    at = p.end;
    const line = p.inner.trim();
    if (!line || NOT_ONE_LINE.test(line) || line.split(/\s+/).length > HINT_MAX_WORDS) continue;
    short.push(line);
    const lead = LEADING_NAME.exec(line);
    if (lead) commands.push(lead[0]);
  }
  outside += text.slice(at);
  return { clean: true, pairs: found.length, outside, commands, short };
}

const typedText = (s) => [s.outside, ...s.commands].join('\n');

module.exports = { split, typedText };
