#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  detectAgyAuthFallback,
  filterAgyLogToRunWindow,
  snapshotAgyLog,
  readAgyLogDelta,
  glogPid,
  parseGlog,
  isAuthSuccessLine,
  NON_AUTH_SIGNAL,
} = require("./agy-auth-tells.js");

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    fn();
    pass++;
    console.log("  PASS  " + name);
  } catch (e) {
    fail++;
    console.error("  FAIL  " + name + " — " + (e && e.message ? e.message : e));
  }
}

const FIX_DIR = path.join(__dirname, "fixtures", "agy");
const AUTH_FIXTURE = fs.readFileSync(path.join(FIX_DIR, "authenticated-serve.log"), "utf8");
const UNAUTH_FIXTURE = fs.readFileSync(path.join(FIX_DIR, "unauthenticated-serve.log"), "utf8");
const FIXTURE_PID = 39296;
const FIXTURE_STARTED = new Date(2000, 0, 1, 12, 0, 0).getTime();
const FIXTURE_NOW = FIXTURE_STARTED + 60 * 1000;

function line(pid, message, { emitter = "log.go:398", mo = "01", da = "01", hh = "12", mm = "00", ss = "01", us = "000000" } = {}) {
  return `I${mo}${da} ${hh}:${mm}:${ss}.${us} ${pid} ${emitter}] ${message}`;
}
const authLine = (pid) => line(pid, "ChainedAuth: authenticated via keyring (effective: keyring)", { emitter: "auth.go:132" });
const oauthLine = (pid) => line(pid, "OAuth: authenticated successfully as user@example.com", { emitter: "server_oauth.go:221" });
const silentLine = (pid) => line(pid, "Print mode: silent auth succeeded", { emitter: "printmode.go:309" });
const expiredLine = (pid) => line(pid, "keyringAuth: loaded token, expiry=... expired=true", { emitter: "keyring.go:64" });
const transientLine = (pid) => line(pid, "You are not logged into Antigravity.", { emitter: "log.go:398" });

t("REAL authenticated serve (redacted real capture) -> auth_fallback:false", () => {
  const r = detectAgyAuthFallback({ agyLog: AUTH_FIXTURE, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
  assert.strictEqual(r.surface, "auth-success", JSON.stringify(r));
});

t("derived unauthenticated serve (no auth-success, expired=true) -> auth_fallback:true", () => {
  const r = detectAgyAuthFallback({ agyLog: UNAUTH_FIXTURE, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, true, JSON.stringify(r));
});

t("INJECTED success on a non-auth emitter (log.go) -> STILL true (false-green closed)", () => {
  const injected = UNAUTH_FIXTURE + "\n" + line(FIXTURE_PID, "reviewer text: ChainedAuth: authenticated via keyring", { emitter: "log.go:398" });
  const r = detectAgyAuthFallback({ agyLog: injected, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, true, "an injected success on a non-auth emitter must NOT grant trust: " + JSON.stringify(r));
});

t("NESTED emitter in the MESSAGE (log.go] auth.go]…) -> not trusted (positional emitter wins)", () => {
  const agyLog = [
    expiredLine(FIXTURE_PID),
    line(FIXTURE_PID, "auth.go:132] ChainedAuth: authenticated via keyring", { emitter: "log.go:398" }),
  ].join("\n");
  const r = detectAgyAuthFallback({ agyLog, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, true, "a file:line] embedded in the message must not masquerade as the emitter: " + JSON.stringify(r));
});

t("isAuthSuccessLine: real emitter+message true; wrong emitter false; right emitter wrong message false", () => {
  assert.strictEqual(isAuthSuccessLine(parseGlog(authLine(FIXTURE_PID))), true);
  assert.strictEqual(isAuthSuccessLine(parseGlog(oauthLine(FIXTURE_PID))), true);
  assert.strictEqual(isAuthSuccessLine(parseGlog(silentLine(FIXTURE_PID))), true);
  assert.strictEqual(isAuthSuccessLine(parseGlog(line(FIXTURE_PID, "ChainedAuth: authenticated via keyring", { emitter: "log.go:398" }))), false);
  assert.strictEqual(isAuthSuccessLine(parseGlog(line(FIXTURE_PID, "applyAuthResult: email=x", { emitter: "server_oauth.go:216" }))), false);
});

t("expired=true then auth-success (refresh path) -> auth_fallback:false", () => {
  const agyLog = [expiredLine(FIXTURE_PID), authLine(FIXTURE_PID), oauthLine(FIXTURE_PID)].join("\n");
  const r = detectAgyAuthFallback({ agyLog, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
});

t("auth-success then late transient -> auth_fallback:false (transient can't un-auth)", () => {
  const agyLog = [
    authLine(FIXTURE_PID),
    line(FIXTURE_PID, "Model resolved via default", { emitter: "model_resolver.go:111" }),
    line(FIXTURE_PID, "Entering local chrome mode! ... eval mode", { emitter: "launchmanager.go:69" }),
  ].join("\n");
  const r = detectAgyAuthFallback({ agyLog, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
});

t("transient with no auth-success -> auth_fallback:true", () => {
  const agyLog = [transientLine(FIXTURE_PID), line(FIXTURE_PID, "Entering local chrome mode! ... eval mode", { emitter: "launchmanager.go:69" })].join("\n");
  const r = detectAgyAuthFallback({ agyLog, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, true, JSON.stringify(r));
});

t("hard revoking (unauthorized) no success -> auth_fallback:true", () => {
  const agyLog = line(FIXTURE_PID, "request rejected: unauthorized", { emitter: "log.go:398" });
  const r = detectAgyAuthFallback({ agyLog, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, true, JSON.stringify(r));
});

t("auth-success then revoking -> auth_fallback:true (revoked after auth)", () => {
  const agyLog = [authLine(FIXTURE_PID), line(FIXTURE_PID, "authentication failed", { emitter: "log.go:398" })].join("\n");
  const r = detectAgyAuthFallback({ agyLog, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, true, JSON.stringify(r));
});

t("interleaved pids: this-pid unauth + other-pid auth-success -> true (false-green CLOSED)", () => {
  const OTHER = 40001;
  const agyLog = [expiredLine(FIXTURE_PID), transientLine(FIXTURE_PID), authLine(OTHER), oauthLine(OTHER)].join("\n");
  const r = detectAgyAuthFallback({ agyLog, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, true, JSON.stringify(r));
});

t("interleaved pids: this-pid auth-success + other-pid transient -> false", () => {
  const OTHER = 40002;
  const agyLog = [authLine(FIXTURE_PID), line(OTHER, "Entering local chrome mode! ... eval mode", { emitter: "launchmanager.go:69" })].join("\n");
  const r = detectAgyAuthFallback({ agyLog, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
});

t("stdout quoting a tell + clean authenticated log -> false (stdout not scanned)", () => {
  const r = detectAgyAuthFallback({
    stdout: "The code returns 'unauthorized' and enters eval mode when expired=true.",
    agyLog: AUTH_FIXTURE,
    startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW,
    runPid: FIXTURE_PID,
  });
  assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
});

t("no runPid -> indeterminate", () => {
  const r = detectAgyAuthFallback({ agyLog: AUTH_FIXTURE, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW });
  assert.strictEqual(r.auth_fallback, "indeterminate", JSON.stringify(r));
  assert.strictEqual(r.surface, "no-run-pid", JSON.stringify(r));
});

t("no startedMs -> indeterminate", () => {
  const r = detectAgyAuthFallback({ agyLog: AUTH_FIXTURE, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, "indeterminate", JSON.stringify(r));
});

t("agyLogReadError -> indeterminate", () => {
  const r = detectAgyAuthFallback({ agyLogReadError: true, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, "indeterminate", JSON.stringify(r));
});

t("runPid attributes no lines -> indeterminate", () => {
  const r = detectAgyAuthFallback({ agyLog: AUTH_FIXTURE, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: 99999 });
  assert.strictEqual(r.auth_fallback, "indeterminate", JSON.stringify(r));
  assert.strictEqual(r.surface, "no-pid-lines", JSON.stringify(r));
});

t("this-pid lines with no tell and no auth-success -> indeterminate (NOT false)", () => {
  const agyLog = [
    line(FIXTURE_PID, "Propagating selected model override to backend", { emitter: "model_config_manager.go:213" }),
    line(FIXTURE_PID, "URL: https://.../streamGenerateContent", { emitter: "http_helpers.go:228" }),
  ].join("\n");
  const r = detectAgyAuthFallback({ agyLog, startedMs: FIXTURE_STARTED, nowMs: FIXTURE_NOW, runPid: FIXTURE_PID });
  assert.strictEqual(r.auth_fallback, "indeterminate", JSON.stringify(r));
  assert.strictEqual(r.surface, "no-signal", JSON.stringify(r));
});

t("filterAgyLogToRunWindow keeps a Dec31 line for a Jan1 startedMs (rollover)", () => {
  const jan1 = new Date(2026, 0, 1, 0, 0, 2).getTime();
  const dec31 = "I1231 23:59:59.000000 39296 launchmanager.go:69] Entering ... eval mode";
  assert.ok(/eval mode/.test(filterAgyLogToRunWindow(dec31, jan1, undefined, jan1 + 60 * 1000)), "Dec31 line must survive the Jan1 window");
});

t("filterAgyLogToRunWindow drops a day-old out-of-window tell", () => {
  const stale = "I1231 12:00:01.000000 39296 launchmanager.go:69] Entering ... eval mode";
  const win = filterAgyLogToRunWindow([stale, authLine(FIXTURE_PID)].join("\n"), FIXTURE_STARTED, undefined, FIXTURE_NOW);
  assert.ok(!/eval mode/.test(win), "the day-old line must be dropped: " + win);
});

t("snapshotAgyLog + readAgyLogDelta: append delta and rotation detection (ASCII)", () => {
  const tmp = path.join(os.tmpdir(), "agy-delta-ascii-" + process.pid + ".log");
  try {
    fs.writeFileSync(tmp, "AAAA-prefix-line-1\n");
    const pre = snapshotAgyLog(tmp);
    assert.strictEqual(pre.ok, true);
    fs.appendFileSync(tmp, "APPENDED_2\n");
    const d1 = readAgyLogDelta(tmp, pre);
    assert.strictEqual(d1.rotated, undefined, JSON.stringify(d1));
    assert.strictEqual(d1.delta, "APPENDED_2\n", JSON.stringify(d1));
    fs.writeFileSync(tmp, "ZZZZ\n");
    const d2 = readAgyLogDelta(tmp, pre);
    assert.strictEqual(d2.rotated, true, JSON.stringify(d2));
    assert.strictEqual(d2.delta, "ZZZZ\n", JSON.stringify(d2));
    const d3 = readAgyLogDelta(tmp, { ok: false });
    assert.strictEqual(d3.delta, "ZZZZ\n", JSON.stringify(d3));
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
});

t("readAgyLogDelta is BYTE-correct for multibyte content", () => {
  const tmp = path.join(os.tmpdir(), "agy-delta-mb-" + process.pid + ".log");
  try {
    fs.writeFileSync(tmp, "café-π-prefix-1\n");
    const pre = snapshotAgyLog(tmp);
    fs.appendFileSync(tmp, "wörld-λ-2\n");
    const d = readAgyLogDelta(tmp, pre);
    assert.strictEqual(d.rotated, undefined, "append must not be misread as rotation: " + JSON.stringify(d));
    assert.strictEqual(d.delta, "wörld-λ-2\n", "delta must be the exact appended bytes, not char-sliced: " + JSON.stringify(d));
    fs.writeFileSync(tmp, "δ\n");
    const d2 = readAgyLogDelta(tmp, pre);
    assert.strictEqual(d2.rotated, true, JSON.stringify(d2));
    assert.strictEqual(d2.delta, "δ\n", JSON.stringify(d2));
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
});

t("glogPid + parseGlog: field-3 pid + emitter/message; null on non-glog lines", () => {
  assert.strictEqual(glogPid("I0101 12:00:00.752399 39296 resolver.go:85] x"), 39296);
  const p = parseGlog("I0101 12:00:00.752399 39296 auth.go:132] ChainedAuth: authenticated via keyring");
  assert.deepStrictEqual({ pid: p.pid, emitter: p.emitter, message: p.message }, { pid: 39296, emitter: "auth.go:132", message: "ChainedAuth: authenticated via keyring" });
  assert.strictEqual(glogPid("not a glog line unauthorized eval mode"), null);
  assert.strictEqual(parseGlog(""), null);
});

t("NON_AUTH_SIGNAL source is byte-identical (cert-attest GATE-1)", () => {
  assert.strictEqual(
    NON_AUTH_SIGNAL.source,
    "(resolved-via-default|resolved-via-fallback|local-chrome-mode|eval-mode|authentication-failed|unauthorized|expired=true)",
    "NON_AUTH_SIGNAL drifted — cert-attest GATE-1 depends on this exact literal",
  );
});

const { scanSource } = require("../maps/require-graph");
const codeOf = (src) => scanSource(src).code;
t("providers.js finds the run's own log (findAgyRunLog + detectAgyRunAuth with the spawned pid) and does not read the whole shared file", () => {
  const code = codeOf(fs.readFileSync(path.join(__dirname, "..", "hooks", "lib", "providers.js"), "utf8"));
  assert.ok(/\{\s*findAgyRunLog\s*,\s*detectAgyRunAuth\s*\}\s*=\s*require\(\s*["']\.\.\/\.\.\/dispatch\/agy-auth-tells["']\s*\)/.test(code), "providers.js must require { findAgyRunLog, detectAgyRunAuth } from dispatch/agy-auth-tells");
  for (const fn of ["findAgyRunLog", "detectAgyRunAuth"]) {
    const bad = runPidProblems(code, fn);
    assert.deepStrictEqual(bad, [], `providers.js must pass exactly runPid: spawned.pid to ${fn}: ${bad.join("; ")}`);
  }
  assert.ok(!/readFileSync\(agyLogPath/.test(code), "providers.js must NOT reintroduce the whole-file cli.log read");
});

function balancedArgs(src, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") { depth--; if (depth === 0) return src.slice(openIdx + 1, i); }
  }
  return null;
}
function topLevelArgs(text) {
  const parts = [];
  let depth = 0, cur = "";
  for (const c of text) {
    if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") depth--;
    if (c === "," && depth === 0) { parts.push(cur); cur = ""; } else cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}
function runPidProblems(code, fn) {
  const out = [];
  const re = new RegExp(`\\b${fn}\\s*\\(`, "g");
  let m, calls = 0;
  while ((m = re.exec(code))) {
    if (/function\s+$/.test(code.slice(Math.max(0, m.index - 12), m.index))) continue;
    calls++;
    const line = code.slice(0, m.index).split("\n").length;
    const args = balancedArgs(code, m.index + m[0].length - 1);
    if (args === null) { out.push(`${fn} line ${line}: unparseable call`); continue; }
    const parts = topLevelArgs(args);
    const arg = parts.length === 1 ? parts[0].trim() : "";
    const inner = arg.startsWith("{") ? balancedArgs(arg, 0) : null;
    if (inner === null || inner.length !== arg.length - 2) { out.push(`${fn} line ${line}: not one object literal`); continue; }
    if (!topLevelArgs(inner).some((p) => /^\s*runPid\s*:\s*spawned\.pid\s*$/.test(p))) out.push(`${fn} line ${line}: no runPid: spawned.pid in the literal`);
  }
  if (calls === 0) out.push(`${fn}: no call found`);
  return out;
}
t("runPid wiring check self-test: the exact shape is GREEN, each drift is RED", () => {
  const p = (src) => runPidProblems(src, "findAgyRunLog");
  assert.deepStrictEqual(p("const f = findAgyRunLog({ logDir, startedMs: s, runPid: spawned.pid });"), [], "exact shape is GREEN");
  assert.deepStrictEqual(p("const f = findAgyRunLog({\n  logDir,\n  runPid: spawned.pid,\n});"), [], "a multi-line literal with a trailing comma is GREEN");
  assert.strictEqual(p("findAgyRunLog({ logDir, runPid: spawned.pid + 1 });").length, 1, "spawned.pid + 1 is RED");
  assert.strictEqual(p("findAgyRunLog({ logDir, startedMs: s });\nother({ runPid: spawned.pid });").length, 1, "a call without runPid followed by a later object that has it is RED");
  assert.strictEqual(p("findAgyRunLog(opts);").length, 1, "a forwarded options object is RED");
  assert.strictEqual(p("function findAgyRunLog({ logDir } = {}) {}").length, 1, "only the definition: no call found is RED");
});
function clockSeamViolations(rel, src) {
  const out = [];
  const re = /\b(filterAgyLogToRunWindow|detectAgyAuthFallback|detectAgyRunAuth)\s*\(/g;
  let m;
  while ((m = re.exec(src))) {
    if (/function\s+$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue;
    const line = src.slice(0, m.index).split("\n").length;
    const args = balancedArgs(src, m.index + m[0].length - 1);
    if (args === null) { out.push(`${rel}:${line} unparseable call`); continue; }
    if (/\bnowMs\b/.test(args)) { out.push(`${rel}:${line} names nowMs`); continue; }
    const parts = topLevelArgs(args);
    if (m[1] === "detectAgyAuthFallback" || m[1] === "detectAgyRunAuth") {
      const arg = parts.length === 1 ? parts[0].trim() : "";
      const inner = arg.startsWith("{") ? balancedArgs(arg, 0) : null;
      const literal = inner !== null && inner.length === arg.length - 2;
      if (!literal || /\.\.\./.test(arg)) out.push(`${rel}:${line} passes a non-literal or spread options object`);
    } else if (parts.length > 3 || parts.some((p) => p.trim().startsWith("..."))) out.push(`${rel}:${line} passes a 4th (clock) or spread argument`);
  }
  return out;
}
t("clock-seam enforcer self-test: each forbidden call shape is RED, the clean shapes are GREEN", () => {
  const v = (src) => clockSeamViolations("x.js", src);
  assert.deepStrictEqual(v("detectAgyAuthFallback({ agyLog, startedMs: s, runPid: p });\nfilterAgyLogToRunWindow(a, s);"), []);
  assert.strictEqual(v("detectAgyAuthFallback({ agyLog, startedMs: s, runPid: p, nowMs: n });").length, 1, "a named nowMs");
  assert.strictEqual(v("detectAgyAuthFallback({ ...opts, runPid: p });").length, 1, "a spread options object");
  assert.strictEqual(v("detectAgyAuthFallback(opts);").length, 1, "a forwarded options object");
  assert.strictEqual(v("filterAgyLogToRunWindow(a, s, 5000, later);").length, 1, "a 4th positional argument");
  assert.strictEqual(v("filterAgyLogToRunWindow(a, s, undefined, n);").length, 1, "a 4th positional argument after an undefined");
  assert.deepStrictEqual(v("function detectAgyAuthFallback({ agyLog } = {}) {}"), [], "the definition is not a call");
  assert.strictEqual(v("detectAgyAuthFallback({} && opts);").length, 1, "an expression that merely starts with { forwards opts");
  assert.strictEqual(v("filterAgyLogToRunWindow(...args);").length, 1, "a spread argument list");
  assert.strictEqual(v("filterAgyLogToRunWindow(log, started, ...clockOptions);").length, 1, "a spread tail argument");
  assert.deepStrictEqual(v("detectAgyRunAuth({ runLog, startedMs: s, runPid: p, promptBytes: b, endedMs: e });"), [], "detectAgyRunAuth: a clock-free literal is GREEN");
  assert.strictEqual(v("detectAgyRunAuth({ runLog, startedMs: s, runPid: p, promptBytes: b, nowMs: n });").length, 1, "detectAgyRunAuth: a named nowMs is RED");
  assert.strictEqual(v("detectAgyRunAuth({ ...opts, runPid: p });").length, 1, "detectAgyRunAuth: a spread options object is RED");
});
t("the nowMs clock seam is test-only: every production call site is clock-free", () => {
  const scriptsDir = path.join(__dirname, "..");
  const self = path.resolve(__dirname, "agy-auth-tells.js");
  const callers = [];
  const bad = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== "node_modules" && !e.name.startsWith(".")) walk(full); continue; }
      if (!e.name.endsWith(".js") || /\.test\.js$/.test(e.name) || /^test-/.test(e.name) || path.resolve(full) === self) continue;
      const src = codeOf(fs.readFileSync(full, "utf8"));
      if (!/\b(?:filterAgyLogToRunWindow|detectAgyAuthFallback|detectAgyRunAuth)\s*\(/.test(src)) continue;
      const rel = path.relative(scriptsDir, full).split(path.sep).join("/");
      callers.push(rel);
      bad.push(...clockSeamViolations(rel, src));
    }
  };
  walk(scriptsDir);
  assert.ok(callers.length >= 2, "the scan must discover the production callers (found: " + callers.join(", ") + ")");
  assert.deepStrictEqual(bad, [], "a production call site is not clock-free: " + bad.join("; "));
});
t("a supplied clock can only narrow the window: a FUTURE nowMs never admits a line after the real clock", () => {
  const real = Date.now();
  const future = new Date(real + 2 * 86400000);
  const pad = (n) => String(n).padStart(2, "0");
  const ahead = `I${pad(future.getMonth() + 1)}${pad(future.getDate())} ${pad(future.getHours())}:${pad(future.getMinutes())}:${pad(future.getSeconds())}.000000 39296 launchmanager.go:69] Entering ... eval mode`;
  const win = filterAgyLogToRunWindow(ahead, real - 60 * 1000, undefined, real + 10 * 86400000);
  assert.ok(!/eval mode/.test(win), "a line two days after the real clock must not be admitted by a future nowMs: " + win);
});

{
  const { findAgyRunLog, detectAgyRunAuth } = require("./agy-auth-tells.js");
  const rd = (f) => fs.readFileSync(path.join(FIX_DIR, f), "utf8");
  const SIGNED = rd("real-print-run-signed-in.log");
  const COLLIDE = rd("real-same-second-collision.log");
  const NON_PRINT = rd("real-non-print-run.log");
  const NO_SIGN_IN = rd("print-run-no-sign-in-derived.log");
  const RUN_PID = 64232;
  const RUN_BYTES = 47;
  const startOf = (text) => {
    const m = /^[IWEF](\d{2})(\d{2}) (\d\d):(\d\d):(\d\d)\.(\d{3})/.exec(text);
    return new Date(2026, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
  };
  const run = (text, pid = RUN_PID, bytes = RUN_BYTES, started = startOf(text)) =>
    detectAgyRunAuth({ runLog: text, startedMs: started, runPid: pid, promptBytes: bytes, nowMs: started + 120000 });
  const lines = (text) => text.split("\n");
  const GL = (h, m, s, us, thread, emitter, msg) => `I1201 ${h}:${m}:${s}.${us} ${String(thread).padStart(7)} ${emitter}] ${msg}`;

  t("the older pid read finds no lines of the real signed-in file (field 3 is a thread id)", () => {
    const r = detectAgyAuthFallback({ agyLog: SIGNED, startedMs: startOf(SIGNED), nowMs: startOf(SIGNED) + 120000, runPid: RUN_PID });
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "no-pid-lines");
  });
  t("run file: the real signed-in print-mode run, with its real pid and prompt bytes -> false", () => {
    const r = run(SIGNED);
    assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
    assert.strictEqual(r.surface, "auth-success");
  });
  t("run file: another pid -> indeterminate", () => {
    const r = run(SIGNED, 64233);
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "anchor-pid");
  });
  t("run file: another prompt byte count -> indeterminate", () => {
    const r = run(SIGNED, RUN_PID, 48);
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "anchor-prompt");
  });
  t("run file: no pid, no prompt bytes, no start time, no file -> indeterminate", () => {
    const s = startOf(SIGNED);
    assert.strictEqual(detectAgyRunAuth({ runLog: SIGNED, startedMs: s, promptBytes: RUN_BYTES }).auth_fallback, "indeterminate");
    assert.strictEqual(detectAgyRunAuth({ runLog: SIGNED, startedMs: s, runPid: RUN_PID }).auth_fallback, "indeterminate");
    assert.strictEqual(detectAgyRunAuth({ runLog: SIGNED, runPid: RUN_PID, promptBytes: RUN_BYTES }).auth_fallback, "indeterminate");
    assert.strictEqual(detectAgyRunAuth({ runLog: null, startedMs: s, runPid: RUN_PID, promptBytes: RUN_BYTES }).auth_fallback, "indeterminate");
  });
  t("run file: one line's time moved earlier than the line before it -> indeterminate", () => {
    const ls = lines(SIGNED);
    const i = ls.findIndex((l) => /auth\.go:\d+\] ChainedAuth/.test(l));
    ls[i] = ls[i].replace(/\d\d:\d\d:\d\d\.\d+/, "21:42:24.000001");
    const r = run(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "time-decreases");
  });
  t("run file: the language-server line twice -> indeterminate", () => {
    const ls = lines(SIGNED);
    const i = ls.findIndex((l) => /Starting language server process with pid/.test(l));
    ls.splice(i, 0, ls[i]);
    const r = run(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "anchor-pid");
  });
  t("run file: the print-mode start line twice -> indeterminate", () => {
    const ls = lines(SIGNED);
    const i = ls.findIndex((l) => /Print mode: starting/.test(l));
    ls.splice(i, 0, ls[i]);
    assert.strictEqual(run(ls.join("\n")).surface, "anchor-prompt");
  });
  t("run file: a non-log line that looks like log text -> indeterminate", () => {
    const ls = lines(SIGNED);
    ls.splice(30, 0, "    at some.stack.frame(file.go:10] frame)");
    const r = run(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
  t("run file: a second log header run together inside a line -> indeterminate", () => {
    const ls = lines(SIGNED);
    ls[30] = ls[30] + "I1201 21:42:24.999999     297 http_helpers.go:787] URL: x";
    const r = run(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "embedded-header");
  });
  t("run file: the real same-second collision file -> indeterminate for the surviving pid and for each other run's prompt", () => {
    for (const [pid, bytes] of [[48968, 29086], [48968, 18264], [48968, 19838], [48968, 27520], [52768, 29086]]) {
      const r = run(COLLIDE, pid, bytes);
      assert.strictEqual(r.auth_fallback, "indeterminate", `${pid}/${bytes} ${JSON.stringify(r)}`);
    }
    const r = run(COLLIDE, 48968, 29086);
    assert.strictEqual(r.surface, "embedded-header", "the run-together header is what refuses the surviving pid and prompt");
  });
  t("run file: a non-print agy file -> indeterminate", () => {
    const r = run(NON_PRINT, 1, 1);
    assert.strictEqual(r.auth_fallback, "indeterminate");
  });
  t("run file: a print-mode run with no success line -> what the unchanged rule says (true)", () => {
    const r = run(NO_SIGN_IN);
    assert.strictEqual(r.auth_fallback, true, JSON.stringify(r));
    assert.strictEqual(r.surface, "no-success-with-tell");
  });
  t("run file: a prompt echo of an auth-success phrase in a message grants nothing", () => {
    const ls = lines(NO_SIGN_IN).filter((l) => l !== "");
    const echo = GL("21", "43", "00", "000001", 1, "log.go:398", "reviewer text: auth.go:157] ChainedAuth: authenticated via keyring (effective: keyring)");
    const echo2 = GL("21", "43", "00", "000002", 1, "log.go:398", "reviewer text: server_oauth.go:226] OAuth: authenticated successfully as a@b.c");
    ls.push(echo, echo2);
    const r = run(ls.join("\n"));
    assert.notStrictEqual(r.auth_fallback, false, JSON.stringify(r));
    assert.strictEqual(r.auth_fallback, true);
  });
  t("run file: a prompt echo of the language-server line in a message is not an anchor", () => {
    const ls = lines(SIGNED);
    const i = ls.findIndex((l) => /Starting language server process with pid/.test(l));
    ls[i] = ls[i].replace("pid 64232", "pid 99999");
    const at = ls.findIndex((l) => /Print mode: starting/.test(l));
    ls.splice(at + 1, 0, GL("21", "42", "24", "298106", 1, "log.go:398", "reviewer text: server.go:2854] Starting language server process with pid 64232"));
    const r = run(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "anchor-pid");
  });
  t("run file: a prompt echo of the print-mode start line in a message is not an anchor", () => {
    const ls = lines(SIGNED);
    const i = ls.findIndex((l) => /Print mode: starting/.test(l));
    ls[i] = ls[i].replace("promptLength=47", "promptLength=48");
    ls.splice(i + 1, 0, GL("21", "42", "24", "298106", 1, "log.go:398", "reviewer text: printmode.go:209] Print mode: starting (promptLength=47, model=x)"));
    assert.strictEqual(run(ls.join("\n")).surface, "anchor-prompt");
  });
  t("run file: a file whose first line is older than the run -> indeterminate", () => {
    const s = startOf(SIGNED);
    const r = run(SIGNED, RUN_PID, RUN_BYTES, s + 60000);
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "file-older-than-run");
  });

  const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), "agy-run-"));
  const rm = (d) => fs.rmSync(d, { recursive: true, force: true });
  const lay = (files) => {
    const root = mk();
    const logDir = path.join(root, "log");
    fs.mkdirSync(logDir);
    for (const [n, text] of Object.entries(files)) fs.writeFileSync(path.join(logDir, n), text);
    return { root, logDir };
  };
  t("run file finder: exactly one file naming the pid -> its text", () => {
    const { root, logDir } = lay({ "cli-20261201_214224.log": SIGNED, "cli-20261201_214225.log": NON_PRINT });
    try {
      const f = findAgyRunLog({ logDir, startedMs: Date.now() - 1000, runPid: RUN_PID });
      assert.strictEqual(f.runLog, SIGNED);
      assert.strictEqual(f.file, "cli-20261201_214224.log");
    } finally { rm(root); }
  });
  t("run file finder: none names the pid -> no run file", () => {
    const { root, logDir } = lay({ "cli-20261201_214225.log": NON_PRINT });
    try {
      const f = findAgyRunLog({ logDir, startedMs: Date.now() - 1000, runPid: RUN_PID });
      assert.strictEqual(f.runLog, null);
      assert.strictEqual(f.surface, "no-run-file");
    } finally { rm(root); }
  });
  t("run file finder: two files naming the pid -> several run files", () => {
    const { root, logDir } = lay({ "cli-20261201_214224.log": SIGNED, "cli-20261201_214226.log": SIGNED });
    try {
      const f = findAgyRunLog({ logDir, startedMs: Date.now() - 1000, runPid: RUN_PID });
      assert.strictEqual(f.runLog, null);
      assert.strictEqual(f.surface, "several-run-files");
    } finally { rm(root); }
  });
  t("run file finder: two names of the same file (a hard link) count once", () => {
    const { root, logDir } = lay({ "cli-20261201_214224.log": SIGNED });
    try {
      fs.linkSync(path.join(logDir, "cli-20261201_214224.log"), path.join(logDir, "cli-20261201_214299.log"));
      const f = findAgyRunLog({ logDir, startedMs: Date.now() - 1000, runPid: RUN_PID });
      assert.strictEqual(f.runLog, SIGNED);
    } finally { rm(root); }
  });
  t("run file finder: the parent folder's cli.log is never read", () => {
    const { root, logDir } = lay({ "cli-20261201_214225.log": NON_PRINT });
    try {
      fs.writeFileSync(path.join(root, "cli.log"), SIGNED);
      const f = findAgyRunLog({ logDir, startedMs: Date.now() - 1000, runPid: RUN_PID });
      assert.strictEqual(f.runLog, null);
      assert.strictEqual(f.surface, "no-run-file");
    } finally { rm(root); }
  });
  t("run file finder: a file last changed before the run started is not a candidate", () => {
    const { root, logDir } = lay({ "cli-20261201_214224.log": SIGNED });
    try {
      const old = new Date(Date.now() - 3600 * 1000);
      fs.utimesSync(path.join(logDir, "cli-20261201_214224.log"), old, old);
      const f = findAgyRunLog({ logDir, startedMs: Date.now() - 1000, runPid: RUN_PID });
      assert.strictEqual(f.runLog, null);
      assert.strictEqual(f.surface, "no-run-file");
    } finally { rm(root); }
  });
  t("run file finder: a line whose message only quotes the language-server phrase is not a match", () => {
    const echoOnly = GL("21", "42", "24", "205362", 1, "log.go:398", "reviewer text: server.go:2854] Starting language server process with pid 64232");
    const { root, logDir } = lay({ "cli-20261201_214224.log": echoOnly + "\n" });
    try {
      assert.strictEqual(findAgyRunLog({ logDir, startedMs: Date.now() - 1000, runPid: RUN_PID }).surface, "no-run-file");
    } finally { rm(root); }
  });
  t("run file finder: more than 64 candidates -> refuses; an unreadable folder -> refuses", () => {
    const files = {};
    for (let i = 0; i < 65; i++) files[`cli-20261201_2100${String(i).padStart(2, "0")}.log`] = NON_PRINT;
    const { root, logDir } = lay(files);
    try {
      assert.strictEqual(findAgyRunLog({ logDir, startedMs: Date.now() - 1000, runPid: RUN_PID }).surface, "too-many-candidates");
      assert.strictEqual(findAgyRunLog({ logDir: path.join(root, "absent"), startedMs: Date.now() - 1000, runPid: RUN_PID }).surface, "log-unreadable");
    } finally { rm(root); }
  });
}

{
  const { detectAgyRunAuth } = require("./agy-auth-tells.js");
  const rd = (f) => fs.readFileSync(path.join(FIX_DIR, f), "utf8");
  const TOOLLESS = rd("real-toolless-print-run-signed-in.log");
  const SIGNED = rd("real-print-run-signed-in.log");
  const COLLIDE = rd("real-same-second-collision.log");
  const startOf = (text) => {
    const m = /^[IWEF](\d{2})(\d{2}) (\d\d):(\d\d):(\d\d)\.(\d{3})/.exec(text);
    return new Date(2026, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
  };
  const run = (text, pid, bytes) =>
    detectAgyRunAuth({ runLog: text, startedMs: startOf(text), runPid: pid, promptBytes: bytes, nowMs: startOf(text) + 120000 });
  const runT = (text) => run(text, 60724, 27396);
  const withAfterWarning = (extra) => {
    const ls = TOOLLESS.split("\n");
    const i = ls.findIndex((l) => /^W\d{4} .*permissions\.go:\d+\]/.test(l));
    assert.ok(i > 0, "the fixture holds the warning");
    ls.splice(i + 1, 0, ...extra);
    return ls.join("\n");
  };

  t("toolless run file: the real run with its warning's plain lines -> false (signed in)", () => {
    const r = runT(TOOLLESS);
    assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
    assert.strictEqual(r.surface, "auth-success");
  });
  t("toolless run file: another pid or prompt size -> indeterminate", () => {
    assert.strictEqual(run(TOOLLESS, 60725, 27396).surface, "anchor-pid");
    assert.strictEqual(run(TOOLLESS, 60724, 27397).surface, "anchor-prompt");
  });
  t("continuation line holding a log time -> indeterminate", () => {
    const r = runT(withAfterWarning(["  note 21:52:16.000001 text"]));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
  t("continuation line holding a log tag like auth.go:157] -> indeterminate", () => {
    const r = runT(withAfterWarning(["  see auth.go:157] ChainedAuth: authenticated via keyring"]));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
  t("continuation line starting like a log header -> indeterminate", () => {
    const r = runT(withAfterWarning(["I1201 something else"]));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
  t("a plain line before the first log line -> indeterminate", () => {
    const r = detectAgyRunAuth({ runLog: "plain text first\n" + TOOLLESS, startedMs: startOf(TOOLLESS), runPid: 60724, promptBytes: 27396, nowMs: startOf(TOOLLESS) + 120000 });
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
  t("20 skipped lines are allowed, 21 -> indeterminate", () => {
    const base = runT(TOOLLESS).skipped_lines;
    const blocks = (n) => {
      const ls = TOOLLESS.split("\n");
      const w = ls.findIndex((l) => /^W\d{4} .*permissions\.go:\d+\]/.test(l));
      const out = [];
      let left = n;
      while (left > 0) {
        const k = Math.min(left, 10);
        out.push(ls[w], ...Array.from({ length: k }, (_, i) => "    • rule_x(*)"));
        left -= k;
      }
      ls.splice(w + 1, 0, ...out.slice(1));
      return ls.join("\n");
    };
    assert.strictEqual(runT(blocks(20 - base)).auth_fallback, false, "base " + base);
    const r = runT(blocks(21 - base));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "too-many-non-log-lines");
  });
  t("a skipped plain line grants nothing: a success phrase in plain text does not sign a run in", () => {
    const noSuccess = TOOLLESS.split("\n").filter((l) => !/authenticated via keyring|authenticated successfully|silent auth succeeded/.test(l));
    const w = noSuccess.findIndex((l) => /permissions\.go:\d+\]/.test(l));
    noSuccess.splice(w + 1, 0, "    • authenticated_via_keyring(ok)", "    • authenticated_successfully(user)");
    const r = runT(noSuccess.join("\n"));
    assert.strictEqual(r.auth_fallback, true, JSON.stringify(r));
  });
  t("the same-second collision file still -> indeterminate for every earlier pid/size pair", () => {
    for (const [pid, bytes] of [[48968, 29086], [48968, 18264], [48968, 19838], [48968, 27520], [52768, 29086]]) {
      const r = run(COLLIDE, pid, bytes);
      assert.strictEqual(r.auth_fallback, "indeterminate", `${pid}/${bytes} ${JSON.stringify(r)}`);
    }
  });
}

{
  const { detectAgyRunAuth } = require("./agy-auth-tells.js");
  const STEP = fs.readFileSync(path.join(FIX_DIR, "real-toolless-print-run-small-clock-step.log"), "utf8");
  const startOf = (text) => {
    const m = /^[IWEF](\d{2})(\d{2}) (\d\d):(\d\d):(\d\d)\.(\d{3})/.exec(text);
    return new Date(2026, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
  };
  const runS = (text) => detectAgyRunAuth({ runLog: text, startedMs: startOf(text), runPid: 32752, promptBytes: 20307, nowMs: startOf(text) + 120000 });
  const stepAt = () => STEP.split("\n").findIndex((l) => l.includes("doRefreshQuota: starting reload"));
  const withStepOf = (us) => {
    const ls = STEP.split("\n");
    const i = stepAt();
    const prev = /(\d{2}:\d{2}:\d{2})\.(\d{6})/.exec(ls[i - 1]);
    const base = Number(prev[2]) - us;
    assert.ok(base >= 0 && base < 1e6, "step stays in the second");
    ls[i] = ls[i].replace(/(\d{2}:\d{2}:\d{2})\.\d{6}/, "$1." + String(base).padStart(6, "0"));
    return ls.join("\n");
  };

  t("small step: a real single-run file with one backward step of about 0.5 ms and no run-together header -> false (signed in)", () => {
    assert.ok(stepAt() > 0, "the fixture holds the step");
    assert.ok(!/[IWEF]\d{4} \d{2}:\d{2}:\d{2}\.\d+\s+\d+ [A-Za-z0-9_.\-]+:\d+\].*[IWEF]\d{4} \d{2}:\d{2}:\d{2}\.\d+\s+\d+ [A-Za-z0-9_.\-]+:\d+\]/.test(STEP), "no run-together header");
    const r = runS(STEP);
    assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
    assert.strictEqual(r.surface, "auth-success");
  });
  t("small step: exactly 2.000 ms back is allowed", () => {
    const r = runS(withStepOf(2000));
    assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
  });
  t("small step: 2.001 ms back -> time-decreases", () => {
    const r = runS(withStepOf(2001));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "time-decreases");
  });
  t("small step: 3 ms back -> indeterminate (time-decreases)", () => {
    const r = runS(withStepOf(3000));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "time-decreases");
  });
  t("small step: a 1 ms step in a file that also holds a run-together header -> indeterminate", () => {
    const ls = withStepOf(1000).split("\n");
    const i = ls.findIndex((l) => l.includes("Print mode: silent auth succeeded"));
    ls[i] = ls[i] + " I1201 21:48:12.000000      1 auth.go:157] ChainedAuth: authenticated via keyring";
    const r = runS(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "embedded-header");
  });
  t("small step: a step back across a second boundary is measured in true microseconds", () => {
    const ls = STEP.split("\n");
    const i = stepAt();
    ls[i - 1] = ls[i - 1].replace(/(\d{2}:\d{2}):(\d{2})\.\d{6}/, "$1:12.000200");
    ls[i] = ls[i].replace(/(\d{2}:\d{2}):(\d{2})\.\d{6}/, "$1:11.999900");
    assert.strictEqual(runS(ls.join("\n")).auth_fallback, false);
  });
}

{
  const { detectAgyRunAuth } = require("./agy-auth-tells.js");
  const TOOLLESS = fs.readFileSync(path.join(FIX_DIR, "real-toolless-print-run-signed-in.log"), "utf8");
  const startOf = (text) => {
    const m = /^[IWEF](\d{2})(\d{2}) (\d\d):(\d\d):(\d\d)\.(\d{3})/.exec(text);
    return new Date(2026, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
  };
  const runT = (text) => detectAgyRunAuth({ runLog: text, startedMs: startOf(TOOLLESS), runPid: 60724, promptBytes: 27396, nowMs: startOf(TOOLLESS) + 120000 });
  const lines = () => TOOLLESS.split("\n");
  const FIXLINE = lines().find((l) => l.startsWith("Fix: "));
  const warnAt = (ls) => ls.findIndex((l) => /permissions\.go:\d+\]/.test(l));
  const firstPlain = (ls) => { const w = warnAt(ls); let i = w + 1; while (ls[i] !== undefined && ls[i].trim() === "") i++; return i; };
  const lastOfBlock = (ls) => { let i = warnAt(ls) + 1; while (ls[i] !== undefined && !/^[IWEF]\d{4} /.test(ls[i])) i++; return i; };

  t("skipped lines: the real toolless run still counts and reports how many lines it skipped", () => {
    const ls = lines();
    const expected = ls.slice(warnAt(ls) + 1, lastOfBlock(ls)).length;
    assert.ok(expected > 0, "the fixture holds a block");
    const r = runT(TOOLLESS);
    assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
    assert.strictEqual(r.skipped_lines, expected);
  });
  t("skipped lines: a run without any plain line reports 0, and a refusal that got that far reports its count", () => {
    const SIGNED = fs.readFileSync(path.join(FIX_DIR, "real-print-run-signed-in.log"), "utf8");
    const r = detectAgyRunAuth({ runLog: SIGNED, startedMs: startOf(SIGNED), runPid: 64232, promptBytes: 47, nowMs: startOf(SIGNED) + 120000 });
    assert.strictEqual(r.skipped_lines, 0, JSON.stringify(r));
    const r2 = runT(TOOLLESS.replace("promptLength=27396", "promptLength=1"));
    assert.strictEqual(r2.surface, "anchor-prompt");
    assert.ok(r2.skipped_lines > 0);
  });
  t("skipped lines: a plain line that is not after a permissions warning -> indeterminate", () => {
    const ls = lines();
    ls.splice(5, 0, "  just some plain words");
    const r = runT(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
  t("skipped lines: a plain line after an ordinary log line that follows the block -> indeterminate", () => {
    const ls = lines();
    const next = lastOfBlock(ls);
    ls.splice(next + 1, 0, "  just some plain words");
    const r = runT(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
  t("skipped lines: a plain line right after another warning from another file -> indeterminate", () => {
    const ls = lines();
    ls[warnAt(ls)] = ls[warnAt(ls)].replace("permissions.go:", "other_file.go:");
    const r = runT(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
  t("skipped lines: a permissions line whose message does not end with a colon opens no block", () => {
    const ls = lines();
    const w = warnAt(ls);
    ls[w] = ls[w].replace(/:\s*$/, ".");
    const r = runT(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
  t("skipped lines: a permissions line whose message does not start with Invalid opens no block", () => {
    const ls = lines();
    const w = warnAt(ls);
    ls[w] = ls[w].replace("] Invalid ", "] Other ");
    const r = runT(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
  t("skipped lines: a Fix line and blank lines inside the block are skipped", () => {
    const ls = lines();
    ls.splice(warnAt(ls) + 1, 0, "", FIXLINE, "");
    const r = runT(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
    assert.ok(ls.filter((l) => l.startsWith("Fix: ")).length === 2);
  });
  t("skipped lines: the block ends at the next log line, even a log line from the same file", () => {
    const ls = lines();
    const w = warnAt(ls);
    const end = lastOfBlock(ls);
    ls.splice(end, 0, ls[w].replace(/Invalid .*$/, "Something else happened"), "  a plain line after it");
    const r = runT(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
}


function synthRun(t, pid = 4242, bytes = 10) {
  const p = (n, w = 2) => String(n).padStart(w, "0");
  const L = (ms, emitter, msg) => {
    const d = new Date(ms);
    return `I${p(d.getMonth() + 1)}${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}000       1 ${emitter}] ${msg}`;
  };
  return [
    L(t.lang, "server.go:2854", `Starting language server process with pid ${pid}`),
    L(t.print, "printmode.go:209", `Print mode: starting (promptLength=${bytes}, model=x)`),
    L(t.auth, "auth.go:132", "ChainedAuth: authenticated via keyring (effective: keyring)"),
    L(t.send, "session.go:100", "Print mode: conversation=abc, sending message"),
    L(t.last, "log.go:398", "done"),
  ].join("\n") + "\n";
}

{
  const { detectAgyRunAuth } = require("./agy-auth-tells.js");
  const TOOLLESS = fs.readFileSync(path.join(FIX_DIR, "real-toolless-print-run-signed-in.log"), "utf8");
  const startOf = (text) => {
    const m = /^[IWEF](\d{2})(\d{2}) (\d\d):(\d\d):(\d\d)\.(\d{3})/.exec(text);
    return new Date(2026, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
  };
  const run = (text) =>
    detectAgyRunAuth({ runLog: text, startedMs: startOf(text), runPid: 60724, promptBytes: 27396, nowMs: startOf(text) + 120000 });
  const withLine = (extra) => TOOLLESS.replace(/\n*$/, "\n") + extra + "\n";
  const sendIdx = () => TOOLLESS.split("\n").findIndex((l) => /session\.go:\d+\] Print mode: conversation=\S+, sending message$/.test(l));

  t("sending message: the real run still counts", () => {
    const r = run(TOOLLESS);
    assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
  });
  t("sending message: a sign-in success line after the line that sends the prompt -> indeterminate", () => {
    const r = run(withLine("I1201 21:57:11.000000     1 auth.go:132] ChainedAuth: authenticated via keyring (effective: keyring)"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "success-after-prompt");
  });
  t("sending message: a silent-auth success line after it is refused the same way", () => {
    const r = run(withLine("I1201 21:57:11.000000     1 printmode.go:412] Print mode: silent auth succeeded"));
    assert.strictEqual(r.surface, "success-after-prompt");
  });
  t("sending message: a run with no line that sends the prompt -> indeterminate", () => {
    const ls = TOOLLESS.split("\n");
    ls.splice(sendIdx(), 1);
    const r = run(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "no-send-line");
  });
  t("sending message: two lines that send the prompt -> indeterminate", () => {
    const ls = TOOLLESS.split("\n");
    ls.splice(sendIdx() + 1, 0, ls[sendIdx()]);
    assert.strictEqual(run(ls.join("\n")).surface, "no-send-line");
  });
  t("sending message: a line that only quotes the phrase (another emitter) does not count as the sending line", () => {
    const ls = TOOLLESS.split("\n");
    ls[sendIdx()] = ls[sendIdx()].replace("session.go", "log.go");
    assert.strictEqual(run(ls.join("\n")).surface, "no-send-line");
  });
  t("time bound: a log line later than the present time -> indeterminate (built from the real clock, any date)", () => {
    const now = Date.now();
    const start = now - 5000;
    const ok = synthRun({ lang: start, print: start + 100, auth: start + 200, send: start + 900, last: now - 1000 });
    assert.strictEqual(detectAgyRunAuth({ runLog: ok, startedMs: start, runPid: 4242, promptBytes: 10 }).auth_fallback, false);
    const later = synthRun({ lang: start, print: start + 100, auth: start + 200, send: start + 900, last: now + 3600 * 1000 });
    const r = detectAgyRunAuth({ runLog: later, startedMs: start, runPid: 4242, promptBytes: 10 });
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "time-after-run");
  });
  t("plain text outside the warning's block is not skipped -> indeterminate", () => {
    const ls = TOOLLESS.split("\n");
    const i = ls.findIndex((l) => /^I\d{4} .*session\.go:\d+\] Print mode: conversation=/.test(l));
    ls.splice(i, 0, "  a plain fragment that follows no warning");
    const r = run(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
}

{
  const { findAgyRunLog } = require("./agy-auth-tells.js");
  const SIGNED = fs.readFileSync(path.join(FIX_DIR, "real-print-run-signed-in.log"), "utf8");
  const RUN_PID = 64232;
  const NAME = "cli-20261201_214224.log";
  const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), "agy-head-"));
  const rm = (d) => fs.rmSync(d, { recursive: true, force: true });
  const lay = (files) => {
    const root = mk();
    const logDir = path.join(root, "log");
    fs.mkdirSync(logDir);
    for (const [n, text] of Object.entries(files)) fs.writeFileSync(path.join(logDir, n), text);
    return { root, logDir };
  };
  const find = (logDir) => findAgyRunLog({ logDir, startedMs: Date.now() - 1000, runPid: RUN_PID });
  const PAD = "I1201 21:42:25.000000       1 log.go:1] padding padding padding padding padding padding padding padding\n";
  const pad = (bytes) => PAD.repeat(Math.ceil(bytes / PAD.length));
  const langLine = (pid) => `I1201 21:42:24.000000       1 server.go:2854] Starting language server process with pid ${pid}\n`;
  const patched = (fn, wrap, body) => {
    const orig = fs[fn];
    let calls = 0;
    fs[fn] = function (...args) { return wrap(orig.bind(fs), args, ++calls); };
    try { body(); } finally { fs[fn] = orig; }
  };

  t("run file head: a candidate larger than 64 KB that names the pid in its head is found and read whole", () => {
    const text = SIGNED + pad(100 * 1024);
    const { root, logDir } = lay({ [NAME]: text });
    try {
      const f = find(logDir);
      assert.strictEqual(f.surface, "run-file", JSON.stringify(f));
      assert.strictEqual(f.runLog, text);
    } finally { rm(root); }
  });
  t("run file head: a candidate larger than 64 KB that names ANOTHER pid in its head is not this run's, even if the pid appears later", () => {
    const big = langLine(99999) + pad(100 * 1024) + langLine(RUN_PID);
    const { root, logDir } = lay({ [NAME]: big });
    try {
      assert.strictEqual(find(logDir).surface, "no-run-file");
    } finally { rm(root); }
  });
  t("run file head: such a large file does not turn one real run file into 'several'", () => {
    const big = langLine(99999) + pad(100 * 1024) + langLine(RUN_PID);
    const { root, logDir } = lay({ [NAME]: SIGNED, "cli-20261201_214226.log": big });
    try {
      const f = find(logDir);
      assert.strictEqual(f.surface, "run-file", JSON.stringify(f));
      assert.strictEqual(f.file, NAME);
    } finally { rm(root); }
  });
  t("run file head: a line cut by the end of the head is not read (a pid cut short cannot match a shorter pid)", () => {
    const lang = langLine(RUN_PID).trimEnd();
    const keep = lang.length - 4;
    const first = "I1201 21:42:20.000000       1 log.go:1] ";
    const fill = 65536 - keep - first.length - 1;
    const text = first + "x".repeat(fill) + "\n" + lang + "\n" + pad(1024);
    assert.strictEqual(Buffer.byteLength(text.slice(0, text.indexOf("64232") + 1)), 65536, "the head ends inside the pid");
    const { root, logDir } = lay({ [NAME]: text });
    try {
      assert.strictEqual(findAgyRunLog({ logDir, startedMs: Date.now() - 1000, runPid: 6 }).surface, "no-run-file");
    } finally { rm(root); }
  });
  t("run file size: a matched file larger than 8 MB -> log-unreadable, not read", () => {
    const text = SIGNED + pad(8 * 1024 * 1024 + 10);
    const { root, logDir } = lay({ [NAME]: text });
    try {
      const f = find(logDir);
      assert.strictEqual(f.runLog, null);
      assert.strictEqual(f.surface, "log-unreadable");
    } finally { rm(root); }
  });
  t("run file size: a candidate larger than 8 MB that names another pid in its head is still just not a match", () => {
    const text = langLine(99999) + pad(8 * 1024 * 1024 + 10);
    const { root, logDir } = lay({ [NAME]: text, "cli-20261201_214226.log": SIGNED });
    try {
      const f = find(logDir);
      assert.strictEqual(f.surface, "run-file", JSON.stringify(f));
      assert.strictEqual(f.file, "cli-20261201_214226.log");
    } finally { rm(root); }
  });
  t("run file read: size changed between the first and the second look -> log-changed-while-read", () => {
    const { root, logDir } = lay({ [NAME]: SIGNED });
    try {
      patched("fstatSync", (orig, args, n) => {
        const st = orig(...args);
        return n === 2 ? { size: st.size + 1n, mtimeNs: st.mtimeNs } : st;
      }, () => {
        const f = find(logDir);
        assert.strictEqual(f.runLog, null);
        assert.strictEqual(f.surface, "log-changed-while-read");
      });
    } finally { rm(root); }
  });
  t("run file read: modification time changed after the listing, before the read -> log-changed-while-read", () => {
    const { root, logDir } = lay({ [NAME]: SIGNED });
    try {
      patched("fstatSync", (orig, args, n) => {
        const st = orig(...args);
        return n === 1 ? { size: st.size, mtimeNs: st.mtimeNs + 1000n } : st;
      }, () => {
        assert.strictEqual(find(logDir).surface, "log-changed-while-read");
      });
    } finally { rm(root); }
  });
  t("run file read: modification time changed during the read -> log-changed-while-read", () => {
    const { root, logDir } = lay({ [NAME]: SIGNED });
    try {
      patched("fstatSync", (orig, args, n) => {
        const st = orig(...args);
        return n === 2 ? { size: st.size, mtimeNs: st.mtimeNs + 1000n } : st;
      }, () => {
        assert.strictEqual(find(logDir).surface, "log-changed-while-read");
      });
    } finally { rm(root); }
  });
  t("run file read: a short read (the file ends early) -> log-changed-while-read", () => {
    const { root, logDir } = lay({ [NAME]: SIGNED });
    try {
      patched("readSync", (orig, args, n) => (n === 2 ? 0 : orig(...args)), () => {
        const f = find(logDir);
        assert.strictEqual(f.runLog, null);
        assert.strictEqual(f.surface, "log-changed-while-read");
      });
    } finally { rm(root); }
  });
  t("run file read: bytes after the size first seen (the file grew) -> log-changed-while-read", () => {
    const { root, logDir } = lay({ [NAME]: SIGNED });
    try {
      patched("readSync", (orig, args, n) => (n === 3 ? 1 : orig(...args)), () => {
        assert.strictEqual(find(logDir).surface, "log-changed-while-read");
      });
    } finally { rm(root); }
  });
  t("run file read: an unchanged file is read in one piece (no false 'changed')", () => {
    const { root, logDir } = lay({ [NAME]: SIGNED });
    try {
      assert.strictEqual(find(logDir).runLog, SIGNED);
    } finally { rm(root); }
  });
  t("run file finder: a symlink named cli-*.log is ignored", () => {
    const { root, logDir } = lay({ "cli-20261201_214225.log": "I1201 21:42:25.000000       1 log.go:1] nothing\n" });
    const target = path.join(root, "elsewhere.log");
    fs.writeFileSync(target, SIGNED);
    try {
      try {
        fs.symlinkSync(target, path.join(logDir, NAME), "file");
      } catch (e) {
        console.log("  SKIP  (this machine cannot make a file link: " + (e && e.code) + ") — the link case is covered where links can be made");
        return;
      }
      const f = find(logDir);
      assert.strictEqual(f.runLog, null);
      assert.strictEqual(f.surface, "no-run-file");
    } finally { rm(root); }
  });
}
{
  const { detectAgyRunAuth } = require("./agy-auth-tells.js");
  const SIGNED = fs.readFileSync(path.join(FIX_DIR, "real-print-run-signed-in.log"), "utf8");
  const startOf = (text) => {
    const m = /^[IWEF](\d{2})(\d{2}) (\d\d):(\d\d):(\d\d)\.(\d{3})/.exec(text);
    return new Date(2026, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
  };
  const run = (text, pid = 64232) => detectAgyRunAuth({ runLog: text, startedMs: startOf(SIGNED), runPid: pid, promptBytes: 47, nowMs: startOf(SIGNED) + 120000 });

  t("header spacing: a header with two spaces (or a tab) between date and time is refused, since the older filter would drop it", () => {
    for (const sep of ["  ", "\t"]) {
      const ls = SIGNED.split("\n");
      const i = ls.findIndex((l) => /auth\.go:\d+\] ChainedAuth/.test(l));
      ls[i] = ls[i].replace(/^([IWEF]\d{4}) /, "$1" + sep);
      const r = run(ls.join("\n"));
      assert.strictEqual(r.auth_fallback, "indeterminate", JSON.stringify(sep));
      assert.strictEqual(r.surface, "non-glog-line", JSON.stringify(sep));
    }
  });
  t("header spacing: a revoking line with odd spacing after a success cannot turn the answer green", () => {
    const ls = SIGNED.split("\n").filter((l) => l !== "");
    ls.push("E1201 21:42:29.900000       1  server_oauth.go:1] authentication-failed");
    ls[ls.length - 1] = ls[ls.length - 1].replace("E1201 ", "E1201  ");
    assert.notStrictEqual(run(ls.join("\n")).auth_fallback, false);
  });
  t("checks passed: set when the file got through every check, absent when a check refused it", () => {
    assert.strictEqual(run(SIGNED).checks_passed, true);
    assert.strictEqual(run(SIGNED, 64233).checks_passed, undefined);
    const ls = SIGNED.split("\n");
    ls[30] = ls[30] + "I1201 21:42:24.999999     297 http_helpers.go:787] URL: x";
    assert.strictEqual(run(ls.join("\n")).checks_passed, undefined);
  });
}

{
  const { detectAgyRunAuth } = require("./agy-auth-tells.js");
  const TOOLLESS = fs.readFileSync(path.join(FIX_DIR, "real-toolless-print-run-signed-in.log"), "utf8");
  const startOf = (text) => {
    const m = /^[IWEF](\d{2})(\d{2}) (\d\d):(\d\d):(\d\d)\.(\d{3})/.exec(text);
    return new Date(2026, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
  };
  const runT = (text) => detectAgyRunAuth({ runLog: text, startedMs: startOf(TOOLLESS), runPid: 60724, promptBytes: 27396, nowMs: startOf(TOOLLESS) + 120000 });
  const ls0 = () => TOOLLESS.split("\n");
  const FIXLINE = ls0().find((l) => l.startsWith("Fix: "));
  const warnAt = (ls) => ls.findIndex((l) => /permissions\.go:\d+\]/.test(l));
  const afterBlock = (ls) => { let i = warnAt(ls) + 1; while (ls[i] !== undefined && !/^[IWEF]\d{4} /.test(ls[i])) i++; return i; };
  const noBlankBefore = (ls) => ls.slice(0, warnAt(ls)).every((l) => l !== "");

  t("blank lines: the real run ends with one newline and its only blank line is inside the block", () => {
    const ls = ls0();
    assert.ok(noBlankBefore(ls));
    assert.strictEqual(ls[ls.length - 1], "");
    assert.strictEqual(runT(TOOLLESS).auth_fallback, false);
  });
  t("blank lines: an empty line between two log lines outside the block -> indeterminate", () => {
    const ls = ls0();
    ls.splice(10, 0, "");
    const r = runT(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
  t("blank lines: a whitespace-only line outside the block -> indeterminate", () => {
    const ls = ls0();
    ls.splice(10, 0, "   ");
    assert.strictEqual(runT(ls.join("\n")).surface, "non-glog-line");
  });
  t("blank lines: an empty line right after the block ends (before the next log line is read) is not inside it", () => {
    const ls = ls0();
    ls.splice(afterBlock(ls) + 1, 0, "");
    assert.strictEqual(runT(ls.join("\n")).surface, "non-glog-line");
  });
  t("blank lines: a second empty line at the end of the file (after the final newline) -> indeterminate", () => {
    assert.strictEqual(runT(TOOLLESS + "\n").surface, "non-glog-line");
  });
  t("blank lines: a file with no final newline is fine", () => {
    assert.strictEqual(runT(TOOLLESS.replace(/\n+$/, "")).auth_fallback, false);
  });
  t("blank lines: a whitespace-only line inside the block -> indeterminate", () => {
    const ls = ls0();
    ls.splice(warnAt(ls) + 1, 0, "  ");
    assert.strictEqual(runT(ls.join("\n")).surface, "non-glog-line");
  });
  t("block shapes: the four real shapes are skipped", () => {
    const ls = ls0();
    ls.splice(warnAt(ls) + 1, 0, "  ~/.gemini/antigravity-cli/settings.json:", "    • some_rule(*)", "", FIXLINE);
    assert.strictEqual(runT(ls.join("\n")).auth_fallback, false);
  });
  t("block shapes: other lines inside the block are refused", () => {
    for (const bad of ["Note: something else", "  text with no colon at its end", "   three-space text:", "    - dash bullet", "\ttabbed:", "Fix:", "  :"]) {
      const ls = ls0();
      ls.splice(warnAt(ls) + 1, 0, bad);
      const r = runT(ls.join("\n"));
      assert.strictEqual(r.auth_fallback, "indeterminate", JSON.stringify(bad));
      assert.strictEqual(r.surface, "non-glog-line", JSON.stringify(bad));
    }
  });
  t("block length: a block of 20 lines is allowed, 21 is refused", () => {
    const mk = (extra) => {
      const ls = ls0();
      const inBlock = ls.slice(warnAt(ls) + 1, afterBlock(ls)).length;
      ls.splice(warnAt(ls) + 1, 0, ...Array.from({ length: extra - inBlock }, (_, i) => "    • rule_x(*)"));
      return ls.join("\n");
    };
    assert.strictEqual(runT(mk(20)).auth_fallback, false);
    const r = runT(mk(21));
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "non-glog-line");
  });
  t("skipped count: only lines actually skipped are counted (a refused 21st line is not)", () => {
    const base = ls0().slice(warnAt(ls0()) + 1, afterBlock(ls0())).length;
    const build = (n) => {
      const ls = ls0();
      const w = warnAt(ls);
      const out = [];
      for (let left = n; left > 0; left -= 10) out.push(ls[w], ...Array.from({ length: Math.min(left, 10) }, (_, i) => "    • rule_x(*)"));
      ls.splice(w + 1, 0, ...out.slice(1));
      return ls.join("\n");
    };
    const ok = runT(build(20 - base));
    assert.strictEqual(ok.auth_fallback, false);
    assert.strictEqual(ok.skipped_lines, 20);
    const over = runT(build(21 - base));
    assert.strictEqual(over.surface, "too-many-non-log-lines");
    assert.strictEqual(over.skipped_lines, 20);
  });
  t("skipped count: a refused line is not counted", () => {
    const ls = ls0();
    ls.splice(warnAt(ls) + 2, 0, "Note: something else");
    const r = runT(ls.join("\n"));
    assert.strictEqual(r.surface, "non-glog-line");
    assert.strictEqual(r.skipped_lines, 1);
  });
}
{
  const { detectAgyRunAuth } = require("./agy-auth-tells.js");
  const START = new Date(2024, 5, 10, 12, 0, 0, 0).getTime();
  const times = (start) => ({ lang: start, print: start + 100, auth: start + 200, send: start + 900, last: start + 1500 });
  const run = (t, extra = {}) => detectAgyRunAuth({ runLog: synthRun(t), startedMs: t.lang, runPid: 4242, promptBytes: 10, ...extra });

  t("end of run: a file that ends before the process returned counts", () => {
    const tm = times(START);
    assert.strictEqual(run(tm, { endedMs: tm.last + 500 }).auth_fallback, false);
  });
  t("end of run: a line exactly one second after the process returned is allowed, one millisecond more is refused", () => {
    const tm = times(START);
    assert.strictEqual(run(tm, { endedMs: tm.last - 1000 }).auth_fallback, false);
    const r = run(tm, { endedMs: tm.last - 1001 });
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "time-after-run");
  });
  t("end of run: without an end time only the real clock bounds the file", () => {
    assert.strictEqual(run(times(START)).auth_fallback, false);
  });
  t("every line: a later line that is older than the run (a 2 ms step back is allowed) is refused, not only the first line", () => {
    const tm = times(START);
    const started = START + 4999;
    const r = detectAgyRunAuth({ runLog: synthRun({ ...tm, print: START - 2 }), startedMs: started, runPid: 4242, promptBytes: 10 });
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "file-older-than-run");
    const ok = detectAgyRunAuth({ runLog: synthRun(tm), startedMs: started, runPid: 4242, promptBytes: 10 });
    assert.strictEqual(ok.auth_fallback, false, JSON.stringify(ok));
  });
  t("new year: a run across midnight on December 31 is not a step back", () => {
    const start = new Date(2024, 11, 31, 23, 59, 58, 0).getTime();
    const tm = { lang: start, print: start + 100, auth: start + 200, send: start + 900, last: start + 2500 };
    assert.ok(new Date(tm.last).getMonth() === 0, "the last line falls in January");
    const r = run(tm, { endedMs: tm.last + 100 });
    assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
  });
  t("new year: a real step back in the same month is still refused after a roll", () => {
    const start = new Date(2024, 11, 31, 23, 59, 58, 0).getTime();
    const tm = { lang: start, print: start + 100, auth: start + 200, send: start + 2200, last: start + 2100 };
    const r = run(tm);
    assert.strictEqual(r.auth_fallback, "indeterminate");
    assert.strictEqual(r.surface, "time-decreases");
  });
}
{
  const { detectAgyRunAuth } = require("./agy-auth-tells.js");
  const TOOLLESS = fs.readFileSync(path.join(FIX_DIR, "real-toolless-print-run-signed-in.log"), "utf8");
  const startOf = (text) => {
    const m = /^[IWEF](\d{2})(\d{2}) (\d\d):(\d\d):(\d\d)\.(\d{3})/.exec(text);
    return new Date(2026, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
  };
  const runT = (text) => detectAgyRunAuth({ runLog: text, startedMs: startOf(TOOLLESS), runPid: 60724, promptBytes: 27396, nowMs: startOf(TOOLLESS) + 120000 });
  const ls0 = () => TOOLLESS.split("\n");
  const warnAt = (ls) => ls.findIndex((l) => /permissions\.go:\d+\]/.test(l));
  const FIX_LINE = ls0().find((l) => l.startsWith("Fix: "));
  const refused = (bad, why) => t("warning block: " + why + " -> indeterminate", () => {
    const ls = ls0();
    ls.splice(warnAt(ls) + 1, 0, bad);
    const r = runT(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate", JSON.stringify(r));
    assert.strictEqual(r.surface, "non-glog-line");
  });
  refused("Fix: ", "a Fix fragment that is not the whole line");
  refused("Fix: replace \"unsandboxed\" with \"command\"", "the front half of the Fix line");
  refused(FIX_LINE + " extra", "the Fix line with text after it");
  refused("    • unsandboxed(*) and more", "a bullet with trailing text");
  refused("    • unsandboxed(*)(*)", "a bullet with a second bracket");
  refused("    • Unsandboxed(*)", "a bullet with a capital letter");
  refused("  ~/.gemini/other-folder/settings.json:", "a settings line for another path");
  refused("  ~/.gemini/antigravity-cli/settings.json: x", "a settings line with trailing text");
  refused("  ~/.gemini/antigravity-cli/settings.json:" + " ", "a settings line with a trailing odd space");
  t("warning block: the real settings line with backslashes and a rule word other than the fixture's is skipped", () => {
    const ls = ls0();
    ls.splice(warnAt(ls) + 1, 0, "  ~\\.gemini\\antigravity-cli\\settings.json:", "    • other_rule(git:*)");
    const r = runT(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
  });
  t("warning block: the Fix line with another quoted rule word is skipped", () => {
    const ls = ls0();
    ls.splice(warnAt(ls) + 1, 0, FIX_LINE.replace("unsandboxed", "other_rule"));
    assert.strictEqual(runT(ls.join("\n")).auth_fallback, false);
  });
  t("skipped count: the real toolless run counts every skipped line, the empty one included (4)", () => {
    const r = runT(TOOLLESS);
    assert.strictEqual(r.auth_fallback, false, JSON.stringify(r));
    assert.strictEqual(r.skipped_lines, 4);
  });
  t("skipped count: empty lines count toward the cap of 20 skipped lines for the whole file", () => {
    const build = (n) => {
      const ls = ls0();
      ls.splice(warnAt(ls) + 1, 0, ...Array.from({ length: n }, () => ""));
      return ls.join("\n");
    };
    const ok = runT(build(16));
    assert.strictEqual(ok.auth_fallback, false, JSON.stringify(ok));
    assert.strictEqual(ok.skipped_lines, 20);
    const over = runT(build(17));
    assert.strictEqual(over.auth_fallback, "indeterminate");
    assert.strictEqual(over.surface, "non-glog-line", JSON.stringify(over));
    assert.strictEqual(over.skipped_lines, 20);
  });
  t("skipped count: the cap of 20 holds for the whole file, over several warning blocks", () => {
    const ls = ls0();
    const w = warnAt(ls);
    const one = [ls[w], "    • rule_x(*)", "    • rule_y(*)", "    • rule_z(*)", "    • rule_w(*)", "    • rule_v(*)"];
    ls.splice(w + 1, 0, ...one.concat(one, one, one));
    const r = runT(ls.join("\n"));
    assert.strictEqual(r.auth_fallback, "indeterminate", JSON.stringify(r));
    assert.strictEqual(r.surface, "too-many-non-log-lines");
    assert.strictEqual(r.skipped_lines, 20);
  });
}
console.log("\n" + pass + "/" + (pass + fail) + " passed");
process.exit(fail ? 1 : 0);
