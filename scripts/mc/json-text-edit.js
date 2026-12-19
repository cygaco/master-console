"use strict";

function scan(text) {
  let i = 0;
  const ws = () => { while (i < text.length && /[ \t\r\n]/.test(text[i])) i++; };
  const str = () => {
    const s = i; i++;
    while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    i++;
    return { start: s, end: i, value: JSON.parse(text.slice(s, i)) };
  };
  function value() {
    ws();
    const start = i;
    if (text[i] === "{") {
      i++; const members = []; ws();
      if (text[i] === "}") { i++; return { type: "object", start, end: i, members }; }
      for (;;) {
        ws(); const k = str(); ws(); i++;
        const v = value(); members.push({ key: k.value, keyStart: k.start, value: v }); ws();
        if (text[i] === ",") { i++; continue; }
        i++; return { type: "object", start, end: i, members };
      }
    }
    if (text[i] === "[") {
      i++; ws();
      if (text[i] === "]") { i++; return { type: "array", start, end: i }; }
      for (;;) { value(); ws(); if (text[i] === ",") { i++; continue; } i++; return { type: "array", start, end: i }; }
    }
    if (text[i] === '"') { const s = str(); return { type: "string", start: s.start, end: s.end }; }
    while (i < text.length && !/[,\]}\s]/.test(text[i])) i++;
    return { type: "scalar", start, end: i };
  }
  return value();
}

function lineIndent(text, pos) {
  const ls = text.lastIndexOf("\n", pos - 1) + 1;
  const m = text.slice(ls, pos).match(/^[ \t]*/);
  return m[0];
}

function insertMember(text, node, key, literal, eol, unit) {
  const member = `${JSON.stringify(key)}: ${literal}`;
  if (node.members.length === 0) {
    const base = lineIndent(text, node.start);
    return text.slice(0, node.start) + `{${eol}${base}${unit}${member}${eol}${base}}` + text.slice(node.end);
  }
  const last = node.members[node.members.length - 1];
  const between = text.slice(node.start + 1, last.keyStart);
  const sep = between.includes("\n") ? eol + lineIndent(text, last.keyStart) : (/^\s/.test(between) ? " " : "");
  return text.slice(0, last.value.end) + "," + sep + member + text.slice(last.value.end);
}

function removeMember(text, node, index) {
  const { members } = node;
  if (members.length === 1) return text.slice(0, node.start) + "{}" + text.slice(node.end);
  if (index === 0) return text.slice(0, members[0].keyStart) + text.slice(members[1].keyStart);
  return text.slice(0, members[index - 1].value.end) + text.slice(members[index].value.end);
}

function setMcLiteral(text, key, literal) {
  JSON.parse(text.replace(/^﻿/, ""));
  const bom = text.startsWith("﻿") ? "﻿" : "";
  const body = text.slice(bom.length);
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const m = body.match(/^[ \t]+(?=")/m);
  const unit = m ? m[0] : "  ";
  const root = scan(body);
  if (root.type !== "object") return null;
  if (root.members.filter((x) => x.key === "mc").length > 1) throw new Error("the setting 'mc' appears more than once, so nothing was changed");
  const mc = root.members.find((x) => x.key === "mc");
  let out;
  if (!mc) {
    if (literal === null) return text;
    out = insertMember(body, root, "mc", `{${eol}${lineIndent(body, root.start)}${unit}${unit}${JSON.stringify(key)}: ${literal}${eol}${lineIndent(body, root.start)}${unit}}`, eol, unit);
  } else if (mc.value.type !== "object") {
    return null;
  } else {
    if (mc.value.members.filter((x) => x.key === key).length > 1) throw new Error(`the setting '${key}' appears more than once, so nothing was changed`);
    const at = mc.value.members.findIndex((x) => x.key === key);
    const hit = mc.value.members[at];
    if (literal === null) out = hit ? removeMember(body, mc.value, at) : body;
    else {
      out = hit
        ? body.slice(0, hit.value.start) + literal + body.slice(hit.value.end)
        : insertMember(body, mc.value, key, literal, eol, unit);
    }
  }
  return bom + out;
}

const setMcBoolean = (text, key, value) => setMcLiteral(text, key, value ? "true" : "false");
const setMcString = (text, key, value) => setMcLiteral(text, key, JSON.stringify(String(value)));
const removeMcKey = (text, key) => setMcLiteral(text, key, null);

module.exports = { setMcBoolean, setMcString, removeMcKey };
