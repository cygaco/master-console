"use strict";
const fs = require("fs");
const path = require("path");

const ALIAS_FILE = path.join(__dirname, "powershell-aliases.json");
const ALIAS_TABLE = (() => {
  const out = {};
  try {
    const j = JSON.parse(fs.readFileSync(ALIAS_FILE, "utf8"));
    for (const [k, v] of Object.entries(j.aliases || {})) out[k.toLowerCase()] = String(v).toLowerCase();
  } catch { }
  return out;
})();

const MAX_DEPTH = 4;
const SQ = "'\u2018\u2019\u201A\u201B";
const DQ = '"\u201C\u201D\u201E';
const DASHES = "-\u2013\u2014\u2015";
const ESC = { n: "\n", t: "\t", r: "\r", 0: "\0", a: "\x07", b: "\b", f: "\f", v: "\v" };
const REASON_IEX = "Invoke-Expression of text that is not written out";
const REASON_ENC = "an encoded command";
const REASON_PROG = "a program the text does not name";
const REASON_SB = "[ScriptBlock]::Create";
const REASON_DEEP = "commands nested too deeply";

function scan(text, dialect) {
  const ps = dialect !== "cmd";
  const stmts = [];
  let toks = [];
  let pendingSep = "";
  let cur = null;
  const n = text.length;
  const word = () => cur || (cur = { v: "", q: false, interp: false, parts: [] });
  const add = (s, q) => { const w = word(); w.v += s; if (q) w.q = true; const last = w.parts[w.parts.length - 1]; if (last && last.q === !!q) last.t += s; else w.parts.push({ t: s, q: !!q }); };
  const end = () => { if (cur) { toks.push(cur); cur = null; } };
  const flush = (sepText) => {
    end();
    if (toks.length) { stmts.push({ sep: pendingSep, tokens: toks }); toks = []; pendingSep = sepText; }
  };
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === "`" && ps) {
      if (text[i + 1] === "\n") { end(); i += 2; continue; }
      if (text[i + 1] === "\r" && text[i + 2] === "\n") { end(); i += 3; continue; }
      if (i + 1 < n) { add(text[i + 1], false); i += 2; } else i++;
      continue;
    }
    if (c === "^" && !ps) { if (i + 1 < n) { add(text[i + 1], false); i += 2; } else i++; continue; }
    if (c === "\r") { i++; continue; }
    if (c === "\n") { flush(";"); i++; continue; }
    if (c === " " || c === "\t" || c === "\f" || c === "\v") { end(); i++; continue; }
    if (c === "<" && text[i + 1] === "#" && ps && !cur) { const e = text.indexOf("#>", i + 2); end(); i = e < 0 ? n : e + 2; continue; }
    if (c === "#" && ps && !cur) { while (i < n && text[i] !== "\n") i++; continue; }
    if (c === "." && ps && !cur && !toks.length && (SQ.includes(text[i + 1]) || DQ.includes(text[i + 1]))) {
      toks.push({ v: ".", q: false, interp: false, op: true, parts: [{ t: ".", q: false }] }); i++; continue;
    }
    if (ps && !cur && c === "@" && (text[i + 1] === "'" || text[i + 1] === '"')) {
      const q = text[i + 1];
      const m = /^[ \t]*\r?\n/.exec(text.slice(i + 2));
      if (m) {
        const from = i + 2 + m[0].length;
        const close = new RegExp("\\r?\\n" + q + "@").exec(text.slice(from - 1));
        const stop = close ? from - 1 + close.index : n;
        const body = text.slice(from, Math.max(from, stop));
        add(body, true);
        if (q === '"' && /\$/.test(body)) cur.interp = true;
        i = close ? from - 1 + close.index + close[0].length : n;
        continue;
      }
    }
    if (ps && SQ.includes(c)) {
      let j = i + 1;
      let v = "";
      while (j < n) {
        if (SQ.includes(text[j])) { if (SQ.includes(text[j + 1])) { v += "'"; j += 2; continue; } break; }
        v += text[j++];
      }
      add(v, true);
      i = j + 1;
      continue;
    }
    if (DQ.includes(c)) {
      let j = i + 1;
      let v = "";
      let interp = false;
      while (j < n) {
        const ch = text[j];
        if (DQ.includes(ch)) { if (ps && DQ.includes(text[j + 1])) { v += '"'; j += 2; continue; } break; }
        if (ps && ch === "`" && j + 1 < n) { const e = text[j + 1]; v += Object.prototype.hasOwnProperty.call(ESC, e) ? ESC[e] : e; j += 2; continue; }
        if (ps && ch === "$") interp = true;
        v += ch;
        j++;
      }
      add(v, true);
      if (interp) cur.interp = true;
      i = j + 1;
      continue;
    }
    if (c === ";") { flush(";"); i++; continue; }
    if (c === "|") { if (text[i + 1] === "|") { flush("||"); i += 2; } else { flush("|"); i++; } continue; }
    if (c === "&") {
      if (text[i + 1] === "&") { flush("&&"); i += 2; continue; }
      if (cur && (text[i - 1] === ">" || text[i - 1] === "<")) { add("&", false); i++; continue; }
      if (ps && !cur && !toks.length) { toks.push({ v: "&", q: false, interp: false, op: true, parts: [{ t: "&", q: false }] }); i++; continue; }
      flush(";"); i++; continue;
    }
    if (c === "(" && ps && !cur && toks.length === 1 && toks[0].op) {
      let depthP = 0;
      let j = i;
      let qc = "";
      for (; j < n; j++) {
        const ch = text[j];
        if (qc) { if (ch === qc) qc = ""; continue; }
        if (ch === "'" || ch === '"') qc = ch;
        else if (ch === "(") depthP++;
        else if (ch === ")") { depthP--; if (depthP === 0) break; }
      }
      const inner = text.slice(i + 1, Math.min(j, n));
      toks.push({ v: "$(" + inner + ")", q: false, interp: false, sub: true, inner, parts: [{ t: "$(subexpression)", q: false }] });
      i = j + 1;
      continue;
    }
    if ((c === "(" || c === ")") && ps) { if (cur || toks.length) end(); else flush(";"); i++; continue; }
    if (c === "(" || c === ")" || c === "{" || c === "}") { flush(";"); i++; continue; }
    add(c, false);
    i++;
  }
  end();
  if (toks.length) stmts.push({ sep: pendingSep, tokens: toks });
  return stmts;
}

const slash = (s) => s.replace(/\\/g, "/");
function bashQuote(v) { return v.split("'").map((p) => "'" + p + "'").join('"\'"'); }
function emit(tok) {
  const v = slash(tok.v);
  if (!tok.q) return v === "" ? "''" : v;
  if (v !== "" && /^[A-Za-z0-9_@%+=:,./~^-]+$/.test(v)) return v;
  return bashQuote(v);
}
const T = (v, q) => ({ v, q: !!q, interp: false, parts: [{ t: v, q: !!q }] });
function joinArgs(toks) { return toks.map((t) => (t.q && /\s/.test(t.v) ? '"' + t.v.replace(/"/g, '""') + '"' : t.v)).join(" "); }

const COMMON_VALUED = ["erroraction", "warningaction", "informationaction", "errorvariable", "warningvariable", "informationvariable", "outvariable", "outbuffer", "pipelinevariable"];
const COMMON_SWITCH = ["verbose", "debug", "whatif", "confirm"];
const COMMON_ALIAS = { ea: "erroraction", wa: "warningaction", infa: "informationaction", ia: "informationaction", ev: "errorvariable", wv: "warningvariable", iv: "informationvariable", ov: "outvariable", ob: "outbuffer", pv: "pipelinevariable", vb: "verbose", db: "debug", wi: "whatif", cf: "confirm" };
const dashOf = (s) => (s.length > 1 && DASHES.includes(s[0]) ? "-" + s.slice(1) : s);
const isParam = (t) => t.v.length > 1 && DASHES.includes(t.v[0]) && /^[A-Za-z]/.test(t.v[1]) && !(t.parts && t.parts.length && t.parts[0].q);
const isFlag = (t) => t.v.length > 1 && (DASHES.includes(t.v[0]) || t.v[0] === "/") && /^[A-Za-z]/.test(t.v[1]);

function mergeCommas(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    let t = args[i];
    while (i + 1 < args.length) {
      const lastPart = t.parts && t.parts[t.parts.length - 1];
      const nextFirst = args[i + 1].parts && args[i + 1].parts[0];
      if (!((lastPart && !lastPart.q && lastPart.t.endsWith(",")) || (nextFirst && !nextFirst.q && nextFirst.t.startsWith(",")))) break;
      const nx = args[++i];
      t = { v: t.v + nx.v, q: t.q || nx.q, interp: t.interp || nx.interp, parts: t.parts.concat(nx.parts) };
    }
    out.push(t);
  }
  return out;
}
function splitList(tok) {
  const items = [];
  let curItem = [];
  for (const part of tok.parts || [{ t: tok.v, q: tok.q }]) {
    if (!part.q && part.t.includes(",")) {
      part.t.split(",").forEach((pc, k) => { if (k) { items.push(curItem); curItem = []; } if (pc) curItem.push({ t: pc, q: false }); });
    } else curItem.push(part);
  }
  items.push(curItem);
  return items.filter((it) => it.length).map((it) => ({ v: it.map((x) => x.t).join(""), q: it.some((x) => x.q), interp: !!tok.interp, parts: it }));
}

function parseParams(rawArgs, spec) {
  const args = mergeCommas(rawArgs);
  const valued = spec.valued.concat(COMMON_VALUED);
  const switches = spec.switches.concat(COMMON_SWITCH);
  const all = valued.concat(switches);
  const named = {};
  const sw = {};
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!isParam(a)) { pos.push(a); continue; }
    const first = a.parts[0].t;
    const body = dashOf(first).slice(1);
    const colon = body.indexOf(":");
    const p = (colon >= 0 ? body.slice(0, colon) : body).toLowerCase();
    let attached = null;
    if (colon >= 0) {
      const rest = (body.slice(colon + 1) ? [{ t: body.slice(colon + 1), q: false }] : []).concat(a.parts.slice(1));
      attached = { v: rest.map((x) => x.t).join(""), q: rest.some((x) => x.q), interp: !!a.interp, parts: rest };
    }
    const canon = Object.prototype.hasOwnProperty.call(COMMON_ALIAS, p) && !all.includes(p) ? COMMON_ALIAS[p] : p;
    const hits = all.includes(canon) ? [canon] : all.filter((x) => x.startsWith(canon));
    if (hits.length !== 1) continue;
    const name = hits[0];
    if (valued.includes(name)) {
      if (attached !== null && attached.v !== "") (named[name] = named[name] || []).push(attached);
      else if (i + 1 < args.length) (named[name] = named[name] || []).push(args[++i]);
    } else {
      sw[name] = attached === null || !/^(\$false|0)$/i.test(attached.v);
    }
  }
  return { named, sw, pos };
}
function values(toks) {
  const out = [];
  for (const t of toks || []) for (const x of splitList(t)) out.push(x);
  return out;
}
function operands(pr, names) {
  let out = [];
  let any = false;
  for (const n of names) if (pr.named[n]) { out = out.concat(values(pr.named[n])); any = true; }
  return { list: any ? out.concat(values(pr.pos)) : values(pr.pos), named: any };
}

const SPEC = {
  remove: { valued: ["path", "literalpath", "filter", "include", "exclude", "stream", "credential"], switches: ["recurse", "force", "whatif", "confirm", "usetransaction"] },
  copy: { valued: ["path", "literalpath", "destination", "filter", "include", "exclude", "credential", "fromsession", "tosession"], switches: ["recurse", "force", "container", "passthru", "whatif", "confirm", "usetransaction"] },
  rename: { valued: ["path", "literalpath", "newname", "credential"], switches: ["force", "passthru", "whatif", "confirm", "usetransaction"] },
  content: { valued: ["path", "literalpath", "value", "filter", "include", "exclude", "encoding", "credential", "stream", "totalcount", "head", "tail", "readcount", "delimiter"], switches: ["force", "nonewline", "passthru", "wait", "raw", "whatif", "confirm", "usetransaction"] },
  outfile: { valued: ["filepath", "literalpath", "path", "encoding", "width", "inputobject"], switches: ["append", "force", "noclobber", "nonewline", "whatif", "confirm"] },
  tee: { valued: ["filepath", "literalpath", "variable", "inputobject"], switches: ["append"] },
  location: { valued: ["path", "literalpath", "stackname"], switches: ["passthru", "usetransaction"] },
  start: { valued: ["filepath", "argumentlist", "workingdirectory", "credential", "redirectstandardinput", "redirectstandardoutput", "redirectstandarderror", "verb", "windowstyle", "environment"], switches: ["wait", "nonewwindow", "passthru", "loaduserprofile", "usenewenvironment"] },
};

const EXT = /\.(exe|cmd|bat|com)$/i;
const MODULE_QUAL = /^[A-Za-z_][\w]*(?:\.[\w]+)+\/(?=[A-Za-z][\w-]*$)/;
const NATIVE_PS = ["cmd", "powershell", "pwsh"];
function programName(tok, called) {
  let v = slash(tok.v);
  if (MODULE_QUAL.test(v)) v = v.replace(MODULE_QUAL, "");
  const hasDir = v.includes("/");
  if (hasDir && /^([A-Za-z]:)?\//.test(v) && !v.includes("$") && NATIVE_PS.includes(v.slice(v.lastIndexOf("/") + 1).toLowerCase())) return v.slice(v.lastIndexOf("/") + 1).toLowerCase();
  if (v.startsWith("$")) {
    const last = hasDir ? v.slice(v.lastIndexOf("/") + 1) : "";
    if (!last || last.includes("$")) return v;
  }
  if (!(called || tok.q || EXT.test(v)) && hasDir) return v;
  const baseName = hasDir ? v.slice(v.lastIndexOf("/") + 1) : v;
  return baseName.replace(EXT, "").toLowerCase();
}
const resolveName = (name) => ALIAS_TABLE[name] || name;
const encodedFlag = (p) => { const s = dashOf(p).slice(1).toLowerCase(); return s.length > 0 && ("encodedcommand".startsWith(s) || s === "ec"); };
const commandFlag = (p) => { const s = dashOf(p).slice(1).toLowerCase(); return s.length > 0 && "command".startsWith(s); };
const VALUED_FLAGS = ["executionpolicy", "windowstyle", "workingdirectory", "inputformat", "outputformat", "version", "configurationname", "custompipename", "settingsfile"];
const SBCREATE =/\[(?:system\.management\.automation\.)?scriptblock\]::create/i;

function readInner(text, dialect, ctx, depth) { return viewItems(text, dialect, ctx, depth + 1); }

function normalize(tokens, ctx, depth) {
  let t = tokens.slice();
  for (const tk of t) if (SBCREATE.test(tk.v) && (!tk.q || tk.parts.some((p) => !p.q && /scriptblock\]::/i.test(p.t)))) { ctx.mark(REASON_SB, false); break; }
  let called = false;
  while (t.length > 1 && (t[0].op || (!t[0].q && t[0].v === "."))) { t.shift(); called = true; }
  if (t.length === 1 && t[0].op) return [];
  const head = t[0];
  if (head.sub) {
    ctx.mark(REASON_PROG, false);
    const innerItems = depth >= MAX_DEPTH ? [] : readInner(head.inner, "ps", ctx, depth);
    return innerItems.concat([{ sep: ";", words: ["$(subexpression)"].concat(t.slice(1).map(emit)) }]);
  }
  const name = programName(head, called);
  if (called && name.startsWith("$")) ctx.mark(REASON_PROG, false);
  const resolved = resolveName(name);
  const args = t.slice(1);
  const one = (words) => [{ sep: "", words }];
  const plain = () => one([name.startsWith("$") || name.includes("/") || /\s/.test(name) ? emit(head) : name].concat(args.map(emit)));

  switch (resolved) {
    case "invoke-expression": {
      const pr = parseParams(args, { valued: ["command"], switches: [] });
      let src = (pr.named.command || []).concat(pr.pos);
      if (!src.length && ctx.pipe && ctx.pipe.literal) src = [ctx.pipe.literal];
      if (src.length === 1 && src[0].q && !src[0].interp) return depth >= MAX_DEPTH ? (ctx.mark(REASON_DEEP, false), plain()) : readInner(src[0].v, "ps", ctx, depth);
      ctx.mark(REASON_IEX, false);
      return plain();
    }
    case "remove-item": {
      const pr = parseParams(args, SPEC.remove);
      let ops = operands(pr, ["path", "literalpath"]).list;
      if (!ops.length && ctx.pipe) ops = ctx.pipe.paths;
      const rec = pr.sw.recurse || pr.pos.some((x) => /^\/s$/i.test(x.v));
      return one(["rm"].concat(rec ? ["-r"] : [], pr.sw.force ? ["-f"] : [], ops.filter((x) => !/^\/[sq]$/i.test(x.v)).map(emit)));
    }
    case "copy-item":
    case "move-item":
    case "rename-item": {
      const dest = resolved === "rename-item" ? "newname" : "destination";
      const pr = parseParams(args, resolved === "copy-item" ? SPEC.copy : resolved === "move-item" ? SPEC.copy : SPEC.rename);
      const pos = values(pr.pos);
      const srcNamed = (pr.named.path || pr.named.literalpath) ? values((pr.named.path || []).concat(pr.named.literalpath || [])) : null;
      const src = srcNamed || (pos.length ? [pos.shift()] : []);
      const dst = pr.named[dest] ? values(pr.named[dest]) : (pos.length ? [pos.shift()] : []);
      const words = [resolved === "copy-item" ? "cp" : "mv"];
      if (resolved === "copy-item" && pr.sw.recurse) words.push("-r");
      if (pr.sw.force) words.push("-f");
      return one(words.concat(src.concat(pos, dst).map(emit)));
    }
    case "set-content":
    case "add-content":
    case "clear-content":
    case "get-content": {
      const pr = parseParams(args, SPEC.content);
      const hasNamed = !!(pr.named.path || pr.named.literalpath);
      let ops = hasNamed ? values((pr.named.path || []).concat(pr.named.literalpath || [])) : values(pr.pos);
      if (!hasNamed && (resolved === "set-content" || resolved === "add-content")) ops = ops.slice(0, 1);
      if (resolved === "get-content") return one(["cat"].concat(ops.map(emit)));
      if (!ops.length && resolved === "clear-content" && ctx.pipe) ops = ctx.pipe.paths;
      if (!ops.length) return [];
      if (resolved === "clear-content") return one(["truncate", "-s", "0"].concat(ops.map(emit)));
      return ops.map((p, k) => ({ sep: k ? ";" : "", words: [resolved === "set-content" ? ">" : ">>", emit(p)] }));
    }
    case "new-item": {
      const pr = parseParams(args, { valued: ["path", "name", "itemtype", "value", "credential"], switches: ["force", "whatif", "confirm", "usetransaction"] });
      const dirType = (pr.named.itemtype || []).some((t) => /^d/i.test(t.v));
      if (!pr.named.value && !(pr.sw.force && !dirType)) return plain();
      const p = (pr.named.path || [])[0] || pr.pos[0];
      const nm = (pr.named.name || [])[0];
      if (!p && !nm) return plain();
      const target = p && nm ? T(slash(p.v).replace(/\/+$/, "") + "/" + nm.v, p.q || nm.q) : (p || nm);
      return one([">", emit(target)]);
    }
    case "out-file": {
      const pr = parseParams(args, SPEC.outfile);
      const ops = operands(pr, ["filepath", "literalpath", "path"]).list.slice(0, 1);
      if (!ops.length) return [];
      return one([pr.sw.append ? ">>" : ">", emit(ops[0])]);
    }
    case "tee-object": {
      const pr = parseParams(args, SPEC.tee);
      const ops = operands(pr, ["filepath", "literalpath"]).list;
      if (!ops.length) return [];
      return one(["tee"].concat(pr.sw.append ? ["-a"] : [], ops.map(emit)));
    }
    case "set-location":
    case "push-location": {
      const pr = parseParams(args, SPEC.location);
      const ops = operands(pr, ["path", "literalpath"]).list.filter((x) => !/^\/d$/i.test(x.v));
      return one(["cd"].concat(ops.map(emit)));
    }
    case "start-process": {
      const pr = parseParams(args, SPEC.start);
      const pos = pr.pos.slice();
      const file = (pr.named.filepath || [])[0] || pos.shift();
      if (!file) return plain();
      const list = (pr.named.argumentlist || [])[0] || pos.shift();
      const argToks = [];
      if (list) {
        for (const it of splitList(list)) {
          if (it.q && /\s/.test(it.v)) { for (const s of scan(it.v, "ps")) for (const x of s.tokens) argToks.push(x); } else argToks.push({ v: it.v, q: it.q, interp: false, parts: it.parts });
        }
      }
      if (depth >= MAX_DEPTH) { ctx.mark(REASON_DEEP, false); return plain(); }
      return normalize([Object.assign({}, file, { q: true })].concat(argToks), ctx, depth + 1);
    }
    case "cmd": {
      const k = args.findIndex((x) => /^\/[ck]/i.test(slash(x.v)));
      if (k < 0) return plain();
      const tail = args[k].v.slice(2);
      const rest = (tail ? [T(tail, args[k].q)] : []).concat(args.slice(k + 1));
      if (!rest.length) return plain();
      if (depth >= MAX_DEPTH) { ctx.mark(REASON_DEEP, false); return plain(); }
      return readInner(rest.length === 1 ? rest[0].v : joinArgs(rest), "cmd", ctx, depth);
    }
    case "powershell":
    case "pwsh": {
      const runRest = (rest) => {
        if (!rest.length || (rest.length === 1 && rest[0].v === "-")) return plain();
        if (depth >= MAX_DEPTH) { ctx.mark(REASON_DEEP, false); return plain(); }
        return readInner(rest.length === 1 ? rest[0].v : rest.map((x) => x.v).join(" "), "ps", ctx, depth);
      };
      for (let k = 0; k < args.length; k++) {
        const a = args[k];
        if (!isFlag(a)) return runRest(args.slice(k));
        const p = "-" + a.v.slice(1);
        if (encodedFlag(p)) { ctx.mark(REASON_ENC, true); return plain(); }
        if (commandFlag(p)) return runRest(args.slice(k + 1));
        const name = p.slice(1).toLowerCase();
        if (/^f(i(le?)?)?$/.test(name)) break;
        if (name.length > 1 && VALUED_FLAGS.some((f) => f.startsWith(name)) || ["ep", "w", "wd", "if", "of"].includes(name)) k++;
      }
      return plain();
    }
    default:
      return plain();
  }
}

function pipeIn(tokens) {
  try {
    if (tokens.length === 1 && tokens[0].q && !tokens[0].interp && !tokens[0].op) return { literal: tokens[0], paths: values([tokens[0]]) };
    const head = tokens[0];
    if (!head || head.op || head.sub) return null;
    const r = resolveName(programName(head, false));
    if (r !== "get-item" && r !== "get-childitem") return null;
    const pr = parseParams(tokens.slice(1), { valued: ["path", "literalpath", "filter", "include", "exclude", "depth"], switches: ["recurse", "force", "name", "directory", "file"] });
    const paths = operands(pr, ["path", "literalpath"]).list;
    return paths.length ? { literal: null, paths } : null;
  } catch { return null; }
}

function viewItems(text, dialect, ctx, depth) {
  const out = [];
  let first = true;
  let prevTokens = null;
  for (const st of scan(text, dialect)) {
    ctx.pipe = st.sep === "|" && prevTokens ? pipeIn(prevTokens) : null;
    prevTokens = st.tokens;
    const items = normalize(st.tokens, ctx, depth);
    items.forEach((it, k) => {
      if (!it.words.length) return;
      out.push({ sep: k === 0 ? (first ? "" : st.sep || ";") : it.sep || ";", words: it.words });
      first = false;
    });
  }
  return out;
}
const SEP_TEXT = { ";": " ; ", "|": " | ", "&&": " && ", "||": " || " };
function render(items) {
  return items.map((it, i) => (i ? SEP_TEXT[it.sep] || " ; " : "") + it.words.join(" ")).join("");
}

function psView(raw) {
  const ctx = { unreadable: null, encoded: false, mark(reason, enc) { if (enc) { this.encoded = true; this.unreadable = reason; } else if (!this.unreadable) this.unreadable = reason; } };
  const items = viewItems(raw, "ps", ctx, 0);
  for (const it of items) if (encodedIn(it.words)) ctx.mark(REASON_ENC, true);
  const flat = flatRead(raw);
  if (flat.segs.some(encodedIn)) ctx.mark(REASON_ENC, true);
  const view = render(items);
  const command = flat.text ? (view ? view + " ; " + flat.text : flat.text) : view;
  return { command, view, unreadable: ctx.unreadable, encoded: ctx.encoded };
}

const FLAT_MAP = { "remove-item": "rm", "copy-item": "cp", "move-item": "mv", "rename-item": "mv", "set-content": ">", "add-content": ">>", "out-file": ">", "tee-object": "tee", "clear-content": "truncate", "get-content": "cat", "set-location": "cd", "push-location": "cd" };
const FLAT_EXT = /\.(exe|cmd|bat)$/i;
const FLAT_QUAL = /^[A-Za-z_]\w*(?:\.\w+)+\/(?=[A-Za-z][\w-]*$)/;
const baseOf = (w) => { const s = w.replace(/\\/g, "/"); return s.slice(s.lastIndexOf("/") + 1).replace(/\.(exe|cmd|bat|com)$/i, "").toLowerCase(); };

function encodedFlags(words) {
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (!/^[-–—―\/][A-Za-z]/.test(w)) return false;
    const p = "-" + w.slice(1).replace(/:.*$/, "");
    if (encodedFlag(p)) return true;
    const name = p.slice(1).toLowerCase();
    if (/^f(i(le?)?)?$/.test(name) || commandFlag(p)) return false;
    if ((name.length > 1 && VALUED_FLAGS.some((f) => f.startsWith(name))) || ["ep", "w", "wd", "if", "of"].includes(name)) k++;
  }
  return false;
}
function encodedIn(words) {
  for (let j = 0; j < words.length; j++) {
    const b = baseOf(words[j]);
    if ((b === "powershell" || b === "pwsh") && encodedFlags(words.slice(j + 1))) return true;
  }
  return false;
}

function flatStatements(words, depth, out) {
  while (words.length && (words[0] === "&" || words[0] === ".")) words = words.slice(1);
  if (!words.length) return;
  let head = words[0].replace(/^&+/, "").replace(/^\.(?=[A-Za-z])/, "").replace(/\\/g, "/");
  head = head.replace(FLAT_QUAL, "");
  if (head.includes("/") && (FLAT_EXT.test(head) || /^([A-Za-z]:)?\//.test(head))) head = head.slice(head.lastIndexOf("/") + 1);
  head = head.replace(/\.(exe|cmd|bat|com)$/i, "").toLowerCase();
  if (!head) { if (words.length > 1) flatStatements(words.slice(1), depth, out); return; }
  const resolved = resolveName(head);
  const rest = words.slice(1).map((w) => w.replace(FLAT_EXT, ""));
  if (resolved === "start-process") {
    flatStatements(rest.filter((w) => !/^-(?:f|fi|fil|file|filep|filepa|filepat|filepath|ar|arg|argu|argum|argume|argumen|argument|argumentl|argumentli|argumentlis|argumentlist)(?::|$)/i.test(w)).map((w) => w.replace(/^-[A-Za-z]+:/, "")), depth, out);
    return;
  }
  if (depth < 6 && (resolved === "invoke-expression" || resolved === "cmd")) {
    let from = rest;
    if (resolved === "cmd") {
      const k = rest.findIndex((w) => /^\/[ck]/i.test(w));
      if (k < 0) { out.push([head].concat(rest).join(" ")); return; }
      from = (rest[k].length > 2 ? [rest[k].slice(2)] : []).concat(rest.slice(k + 1));
    }
    out.push([head].concat(rest).join(" "));
    flatStatements(from, depth + 1, out);
    return;
  }
  if (depth < 6 && (resolved === "powershell" || resolved === "pwsh")) {
    out.push([head].concat(rest).join(" "));
    for (let k = 0; k < rest.length; k++) {
      if (!/^[-\/][A-Za-z]/.test(rest[k])) { flatStatements(rest.slice(k), depth + 1, out); break; }
      const name = rest[k].slice(1).replace(/:.*$/, "").toLowerCase();
      if (commandFlag("-" + name)) { flatStatements(rest.slice(k + 1), depth + 1, out); break; }
      if (/^f(i(le?)?)?$/.test(name)) break;
      if ((name.length > 1 && VALUED_FLAGS.some((f) => f.startsWith(name))) || ["ep", "w", "wd", "if", "of"].includes(name)) k++;
    }
    return;
  }
  let flatRest = rest;
  let mapped = resolved === "new-item" ? (rest.some((w) => /^-v/i.test(w)) ? ">" : null) : FLAT_MAP[resolved];
  if (resolved === "new-item" && !mapped && rest.some((w) => /^-f(?:o(?:r(?:ce?)?)?)?(?::(?!\$?(?:false|0)$)|$)/i.test(w))) {
    const it = rest.findIndex((w) => /^-it(?:e(?:m(?:t(?:y(?:pe?)?)?)?)?)?(?::|$)/i.test(w));
    const iv = it < 0 ? "" : rest[it].includes(":") ? rest[it].slice(rest[it].indexOf(":") + 1) : (rest[it + 1] || "");
    if (!/^d/i.test(iv)) {
      mapped = ">";
      if (it >= 0 && !rest[it].includes(":")) flatRest = rest.filter((w, k) => k !== it + 1);
    }
  }
  if (mapped === ">" || mapped === ">>") {
    const ops = flatRest.filter((w) => !/^-[A-Za-z]/.test(w) && w !== "");
    const named = rest.map((w) => /^-(?:path|literalpath|filepath|p|lp|fi|fil|file)[A-Za-z]*:(.+)$/i.exec(w)).filter(Boolean).map((m) => m[1]);
    for (const o of ops.concat(named)) out.push(mapped + " " + o);
    if (!ops.length && !named.length) out.push(mapped);
    return;
  }
  out.push([mapped || head].concat(rest).join(" "));
}

function flatRead(raw) {
  let s = String(raw).replace(/<#[\s\S]*?#>/g, " ");
  s = s.replace(/(^|[\s;|&(){,])#[^\n]*/g, "$1");
  s = s.replace(/`\r?\n/g, " ").replace(/`([\s\S])/g, "$1");
  s = s.replace(new RegExp("[" + SQ + DQ + "]", "g"), "");
  s = s.replace(/[(){},@]/g, " ").replace(/\\/g, "/");
  const out = [];
  const all = [];
  for (const seg of s.split(/\r?\n|;|&&|\|\||\|/)) {
    const words = seg.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    all.push(words);
    flatStatements(words, 0, out);
  }
  return { text: out.join(" ; "), segs: all };
}

function readShellCommand(event) {
  if (!event || (event.tool_name !== "Bash" && event.tool_name !== "PowerShell")) return null;
  if (event.tool_name === "Bash") {
    const raw = (event.tool_input || {}).command || "";
    return { tool: "Bash", raw, command: raw, unreadable: null, encoded: false };
  }
  const input = event.tool_input || {};
  const raw = typeof input.command === "string" ? input.command : "";
  try {
    const v = psView(raw);
    return { tool: "PowerShell", raw, command: v.command, unreadable: v.unreadable, encoded: v.encoded };
  } catch {
    return { tool: "PowerShell", raw, command: raw, unreadable: "the command could not be read", encoded: false };
  }
}

function unreadableLine(reason) {
  return `This PowerShell command runs text the guards cannot read (${reason}). Run the command itself, written out, so the guards can read it.`;
}

const INERT_PROGRAMS = new Set(["cat", "echo", "printf", "grep", "true", "cd", "ls", "head", "tail", "wc", "pwd", "git"]);
const INERT_GIT_VERBS = new Set(["commit", "tag", "add", "status", "log", "diff", "show", "push"]);

const isLongOption = (word, names) => {
  const name = word.startsWith("--") ? word.slice(2).split("=")[0] : "";
  return name.length > 1 && names.some((n) => n.startsWith(name));
};
const readsFile = (word) => /^-[^-mSuCc]*[Ft]/.test(word) || isLongOption(word, ["file", "template", "pathspec-from-file"]);

function withoutCarriedText(s) {
  const statements = [{ words: [], bodies: [] }];
  const pending = [];
  let word = null;
  let redirect = null;
  let doubt = false;
  const st = () => statements[statements.length - 1];
  const add = (from, to, v) => {
    if (!word) word = { from, to, v: "" };
    word.v += v;
    word.to = to;
  };
  const end = () => {
    if (!word) return;
    if (redirect === ">" && word.v !== "/dev/null") doubt = true;
    if (!redirect) st().words.push(word);
    word = null;
    redirect = null;
  };
  const next = () => {
    end();
    statements.push({ words: [], bodies: [] });
  };
  let i = 0;
  while (i < s.length && !doubt) {
    const c = s[i];
    if (c === "\\") {
      if (s[i + 1] !== "\n") add(i, i + 2, s[i + 1] || "");
      i += 2;
    } else if (c === "'") {
      const close = s.indexOf("'", i + 1);
      if (close < 0) return s;
      add(i, close + 1, s.slice(i + 1, close));
      i = close + 1;
    } else if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') {
        if (s[j] === "`" || (s[j] === "$" && s[j + 1] === "(")) return s;
        j += s[j] === "\\" ? 2 : 1;
      }
      if (j >= s.length) return s;
      add(i, j + 1, s.slice(i + 1, j));
      i = j + 1;
    } else if ("`(){}\r".includes(c) || (c === "$" && s[i + 1] === "'")) {
      return s;
    } else if (c === "#" && !word) {
      while (i < s.length && s[i] !== "\n") i++;
    } else if (c === " " || c === "\t") {
      end();
      i++;
    } else if (c === "\n") {
      next();
      i++;
      while (pending.length) {
        const h = pending.shift();
        const from = i;
        let closed = false;
        while (i < s.length && !closed) {
          const nl = s.indexOf("\n", i);
          const stop = nl < 0 ? s.length : nl;
          const line = s.slice(i, stop);
          if ((h.tabs ? line.replace(/^\t+/, "") : line) === h.delimiter) {
            closed = true;
            const body = s.slice(from, i);
            if (!h.quoted && /`|\$\(/.test(body)) return s;
            h.statement.bodies.push({ from, to: i });
          }
          i = stop + 1;
        }
        if (!closed) return s;
      }
    } else if (c === ";" || c === "|" || c === "&") {
      next();
      i++;
    } else if (c === "<" && s[i + 1] === "<" && s[i + 2] !== "<") {
      end();
      const m = /^<<(-?)[ \t]*(\\?)(['"]?)([A-Za-z_][\w.-]*)\3(?=$|[\s;|&<>])/.exec(s.slice(i));
      if (!m) return s;
      pending.push({ tabs: m[1] === "-", quoted: !!(m[2] || m[3]), delimiter: m[4], statement: st() });
      i += m[0].length;
    } else if (c === ">" || c === "<") {
      if (word && /^\d+$/.test(word.v)) word = null;
      end();
      const dup = c === ">" ? /^>&[12](?=$|[\s;|&<>])/.exec(s.slice(i)) : null;
      if (dup) i += dup[0].length;
      else {
        redirect = c;
        while (s[i] === c) i++;
      }
    } else {
      add(i, i + 1, c);
      i++;
    }
  }
  end();
  if (doubt || pending.length) return s;

  const drop = [];
  for (const { words, bodies } of statements) {
    drop.push(...bodies);
    if (!words.length) continue;
    const program = words[0].v;
    if (!INERT_PROGRAMS.has(program)) return s;
    if (program === "echo" || program === "printf") drop.push(...words.slice(1));
    if (program !== "git") continue;
    let k = 1;
    while (words[k] && words[k].v === "-C") k += 2;
    const verb = words[k] ? words[k].v : "";
    if (!INERT_GIT_VERBS.has(verb)) return s;
    if (verb !== "commit" && verb !== "tag") {
      if (words.slice(k + 1).some((w) => isLongOption(w.v, ["output"]))) return s;
      continue;
    }
    for (k += 1; k < words.length; k++) {
      const v = words[k].v;
      if (readsFile(v)) return s;
      if (/^(-[A-Za-z]*m|--message)$/.test(v)) {
        if (words[k + 1]) drop.push(words[++k]);
      } else if (/^(--message=|-m)/.test(v)) drop.push(words[k]);
    }
  }
  let out = s;
  for (const d of drop.sort((a, b) => b.from - a.from)) out = out.slice(0, d.from) + out.slice(d.to);
  return out;
}

const QUOTED_RULE_WORD = /(["'])(git(?:\.exe)?|push|reset|branch|checkout|merge|--force(?:-with-lease)?|--hard|-[fdD]|\+[\w./-]+)\1/g;
const QUOTED_GIT_PATH = /(?<=^|[\s;|&(])(["'])(?:[A-Za-z]:|[\\/.~])[^"'\n;|&]*[\\/]git(?:\.exe)?\1(?=\s)/g;

const GIT_OPTION_VALUE = `(?:"[^"]*"|'[^']*'|[^\\s"']\\S*)`;
const GIT_GLOBAL_OPTION =
  `(?:-[Cc]\\s+${GIT_OPTION_VALUE}` +
  `|--(?:git-dir|work-tree|namespace|super-prefix|config-env)(?:=|\\s+)${GIT_OPTION_VALUE}` +
  `|--exec-path(?:=${GIT_OPTION_VALUE})?` +
  `|--no-pager|--paginate|-[pP]|--no-replace-objects|--no-lazy-fetch|--no-optional-locks|--no-advice|--bare` +
  `|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs)`;
const GIT_WITH_OPTIONS = new RegExp(`\\bgit(?:\\.exe)?(?:\\s+${GIT_GLOBAL_OPTION})*(?=\\s)`, "g");

function gitRuleView(text) {
  return withoutCarriedText(String(text || ""))
    .replace(/\\\r?\n/g, " ")
    .replace(QUOTED_GIT_PATH, "git")
    .replace(QUOTED_RULE_WORD, "$2")
    .replace(GIT_WITH_OPTIONS, "git");
}

module.exports = { readShellCommand, unreadableLine, psView, gitRuleView, ALIAS_TABLE, ALIAS_FILE };
