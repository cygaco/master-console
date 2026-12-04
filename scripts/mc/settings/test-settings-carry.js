#!/usr/bin/env node

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { compile, findOwn } = require(path.join(__dirname, "compile.js"));
const COMPILE = path.join(__dirname, "compile.js");

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) {
    process.stdout.write(`  ok  ${name}\n`);
    pass++;
  } else {
    process.stderr.write(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}\n`);
    fail++;
  }
}
function run(title, fn) {
  process.stdout.write(`${title}\n`);
  try {
    fn();
  } catch (e) {
    process.stderr.write(`  FAIL  ${title} — threw: ${String((e && e.message) || e).split("\n")[0]}\n`);
    fail++;
  }
}

const PREFIX = "Kept from settings.json into settings.local.json: ";
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

const D = {
  env: { FW: "1", FW_B: "b" },
  permissions: {
    allow: ["Read", "Bash(git *)"],
    deny: ["Bash(rm *)"],
    ask: ["Bash(curl *)"],
  },
  hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node a.js", timeout: 30 }] }],
    Stop: [{ matcher: "", hooks: [{ type: "command", command: "node stop.js" }] }],
  },
};
const clone = (o) => JSON.parse(JSON.stringify(o));

const dirs = [];
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mc-carry-"));
  dirs.push(d);
  return d;
}
const wj = (f, o) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(o, null, 2) + "\n");
};
const rj = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

function scene({ prior = D, now = prior, local0 = null, editS = () => {}, localNow = local0 } = {}) {
  const root = tmp();
  const f = {
    root,
    now: path.join(root, "_mc", "settings", "defaults.json"),
    prior: path.join(root, "prior-defaults.json"),
    local: path.join(root, ".claude", "settings.local.json"),
    out: path.join(root, ".claude", "settings.json"),
  };
  wj(f.prior, prior);
  if (local0) wj(f.local, local0);
  const first = compile({ root, defaultsPath: f.prior, localPath: f.local, outPath: f.out, noCarry: true });
  if (!first.ok) throw new Error("scene compile failed: " + first.error);
  const s = rj(f.out);
  editS(s);
  wj(f.out, s);
  wj(f.now, now);
  if (localNow) wj(f.local, localNow);
  else if (!local0 && fs.existsSync(f.local)) fs.rmSync(f.local);
  f.go = (extra = {}) =>
    compile({ root, defaultsPath: f.now, localPath: f.local, outPath: f.out, priorDefaults: f.prior, ...extra });
  return f;
}
const lines = (r) => (r.report ? r.report.lines : []);
const has = (r, text) => lines(r).includes(text);

run("A. an env key of your own", () => {
  const f = scene({ editS: (s) => (s.env.MY_KEY = "secret-value-123") });
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  ok("settings.local.json has the key", rj(f.local).env.MY_KEY === "secret-value-123");
  ok("settings.json still has the key", rj(f.out).env.MY_KEY === "secret-value-123");
  ok("named by key", has(r, `${PREFIX}env MY_KEY`), JSON.stringify(lines(r)));
  ok("the value is never printed", !lines(r).join("\n").includes("secret-value-123"));
});

run("B. an env value you changed: named 'the default differs', no value printed", () => {
  const f = scene({ editS: (s) => (s.env.FW = "my-own-value") });
  const r = f.go();
  ok("carried", rj(f.local).env.FW === "my-own-value");
  ok(
    "line says the default differs",
    has(r, `${PREFIX}env FW (the default differs; your value is used)`),
    JSON.stringify(lines(r)),
  );
  ok("the value is never printed", !lines(r).join("\n").includes("my-own-value"));
});

run("C. a default the framework changed is not carried", () => {
  const now = clone(D);
  now.env.FW = "2";
  const f = scene({ prior: D, now });
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  ok("settings.json has the new default", rj(f.out).env.FW === "2");
  ok("nothing carried", !fs.existsSync(f.local), "settings.local.json was created");
  ok("no carried lines", r.report.carried.length === 0);
});

run("D. a default the framework removed is not carried", () => {
  const now = clone(D);
  delete now.env.FW_B;
  now.permissions.allow = ["Read"];
  const f = scene({ prior: D, now });
  const r = f.go();
  ok("not carried", !fs.existsSync(f.local));
  ok("gone from settings.json", rj(f.out).env.FW_B === undefined && !rj(f.out).permissions.allow.includes("Bash(git *)"));
  ok("nothing carried", r.report.carried.length === 0);
});

run("E. allow, deny and ask items of your own", () => {
  const f = scene({
    editS: (s) => {
      s.permissions.allow.push("Bash(make *)");
      s.permissions.deny.push("Read(./secrets/**)");
      s.permissions.ask.push("Bash(docker *)");
    },
  });
  const r = f.go();
  const l = rj(f.local).permissions;
  ok("allow kept", l.allow.includes("Bash(make *)"));
  ok("deny kept", l.deny.includes("Read(./secrets/**)"));
  ok("ask kept", l.ask.includes("Bash(docker *)"));
  ok("lines name the strings", has(r, `${PREFIX}allow "Bash(make *)"`) && has(r, `${PREFIX}deny "Read(./secrets/**)"`) && has(r, `${PREFIX}ask "Bash(docker *)"`), JSON.stringify(lines(r)));
});

run("F. a deny next to a default allow; an allow next to a default deny or ask; an ask next to a default allow", () => {
  const f = scene({
    editS: (s) => {
      s.permissions.deny.push("Read");
      s.permissions.ask.push("Bash(git *)");
      s.permissions.allow.push("Bash(rm *)");
      s.permissions.allow.push("Bash(curl *)");
    },
  });
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  ok("deny line", has(r, `${PREFIX}deny "Read" — your deny wins over the default allow`), JSON.stringify(lines(r)));
  ok("ask line", has(r, `${PREFIX}ask "Bash(git *)" — your ask applies`), JSON.stringify(lines(r)));
  ok(
    "allow vs default deny line",
    has(r, `${PREFIX}allow "Bash(rm *)" — your allow is kept; the default deny still applies`),
    JSON.stringify(lines(r)),
  );
  ok(
    "allow vs default ask line",
    has(r, `${PREFIX}allow "Bash(curl *)" — your allow is kept; the default ask still applies`),
    JSON.stringify(lines(r)),
  );
  const out = rj(f.out).permissions;
  ok("the default allow stays; your deny is not written into settings.json", out.allow.includes("Read") && !(out.deny || []).includes("Read"));
});

run("G. permissions.defaultMode is kept as a string", () => {
  const f = scene({ editS: (s) => (s.permissions.defaultMode = "plan") });
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  ok("kept in settings.local.json", rj(f.local).permissions.defaultMode === "plan");
  ok("not written into settings.json", rj(f.out).permissions.defaultMode === undefined);
  ok("named", has(r, `${PREFIX}permissions.defaultMode`), JSON.stringify(lines(r)));
});

run("H. a hook of your own", () => {
  const f = scene({
    editS: (s) => {
      s.hooks.PostToolUse = [{ matcher: "Edit", hooks: [{ type: "command", command: "node mine.js" }] }];
    },
  });
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  const l = rj(f.local);
  ok("hook in settings.local.json", l.hooks.PostToolUse[0].hooks[0].command === "node mine.js");
  ok("hook in settings.json", rj(f.out).hooks.PostToolUse[0].hooks[0].command === "node mine.js");
  ok("named by event, matcher and command", has(r, `${PREFIX}hook PostToolUse (matcher Edit): node mine.js`), JSON.stringify(lines(r)));
});

run("I. an edited default hook (timeout) is kept, exit 0", () => {
  const f = scene({
    editS: (s) => {
      s.hooks.PreToolUse[0].hooks[0].timeout = 99;
    },
  });
  const r = f.go();
  ok("compile ok, no conflict", r.ok && r.code === 0, r.error);
  ok("your timeout is in settings.json", rj(f.out).hooks.PreToolUse[0].hooks[0].timeout === 99);
  ok("kept in settings.local.json", rj(f.local).hooks.PreToolUse[0].hooks[0].timeout === 99);
  ok(
    "line says the default differs",
    has(r, `${PREFIX}hook PreToolUse (matcher Bash): node a.js (the default differs; your version is used)`),
    JSON.stringify(lines(r)),
  );
});

run("J. a default allow you removed goes to ask", () => {
  const f = scene({
    editS: (s) => {
      s.permissions.allow = s.permissions.allow.filter((x) => x !== "Read");
    },
  });
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  ok("in the ask list of settings.local.json", rj(f.local).permissions.ask.includes("Read"));
  ok(
    "line says it now asks",
    has(r, 'You removed the default allow "Read" from settings.json; it is now in the ask list of settings.local.json, so Claude Code asks before it runs.'),
    JSON.stringify(lines(r)),
  );
  const r2 = f.go();
  ok("second compile carries and adds nothing", r2.report.lines.every((x) => !x.startsWith("You removed")) && r2.report.carried.length === 0, JSON.stringify(lines(r2)));
});

run("J2. a removed allow that you also deny is not asked", () => {
  const f = scene({
    editS: (s) => {
      s.permissions.allow = s.permissions.allow.filter((x) => x !== "Read");
      s.permissions.deny.push("Read");
    },
  });
  f.go();
  const l = rj(f.local).permissions;
  ok("deny kept, no ask added", l.deny.includes("Read") && !(l.ask || []).includes("Read"));
});

run("K. a default env key or hook you removed comes back, named", () => {
  const f = scene({
    editS: (s) => {
      delete s.env.FW_B;
      delete s.hooks.Stop;
      s.permissions.deny = [];
    },
  });
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  ok("env is back", rj(f.out).env.FW_B === "b");
  ok("hook is back", rj(f.out).hooks.Stop[0].hooks[0].command === "node stop.js");
  ok("deny is back", rj(f.out).permissions.deny.includes("Bash(rm *)"));
  const back = (what) =>
    `Came back: ${what} — you had removed it from settings.json, but the framework default applies again; to change it, set it in .claude/settings.local.json`;
  ok("env named", has(r, back("env FW_B")), JSON.stringify(lines(r)));
  ok("hook named", has(r, back("hook Stop (matcher *): node stop.js")), JSON.stringify(lines(r)));
  ok("deny named", has(r, back('deny "Bash(rm *)"')), JSON.stringify(lines(r)));
  ok("nothing written to settings.local.json", !fs.existsSync(f.local));
});

run("L. unknown provenance: labelled, allow first, one closing line", () => {
  const f = scene({
    editS: (s) => {
      s.env.OLD_ENV = "x";
      s.permissions.allow.push("Bash(make *)");
      s._defaultsSha = "0".repeat(64);
    },
  });
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  ok("provenance unknown", r.report.provenance === "unknown");
  const l = r.report.carried;
  ok("allow listed first", l[0] === `${PREFIX}allow "Bash(make *)" (possibly an older default)`, JSON.stringify(l));
  ok("env labelled", l.includes(`${PREFIX}env OLD_ENV (possibly an older default)`), JSON.stringify(l));
  ok(
    "one closing line",
    r.report.notes.length === 1 &&
      r.report.notes[0] ===
        "These entries may be older framework defaults; future framework changes to them will not apply until you remove them from .claude/settings.local.json.",
    JSON.stringify(r.report.notes),
  );
  ok("no 'came back' claims without provenance", !lines(r).some((x) => x.startsWith("Came back")));
});

run("M. settings.local.json keeps its content, order, CRLF and byte-order mark", () => {
  const f = scene({ editS: (s) => (s.env.MY_KEY = "k") });
  const text = '{\r\n\t"zeta": 1,\r\n\t"env": {\r\n\t\t"B": "2",\r\n\t\t"A": "1"\r\n\t},\r\n\t"alpha": [\r\n\t\t3,\r\n\t\t1\r\n\t]\r\n}\r\n';
  fs.mkdirSync(path.dirname(f.local), { recursive: true });
  fs.writeFileSync(f.local, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]));
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  const bytes = fs.readFileSync(f.local);
  ok("byte-order mark kept", bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf);
  const t = bytes.subarray(3).toString("utf8");
  ok("every line ends CRLF", !/[^\r]\n/.test(t) && t.endsWith("\r\n"));
  ok("tab indentation kept", /\r\n\t"zeta": 1,/.test(t));
  const o = JSON.parse(t);
  ok("key order kept, new key last", Object.keys(o).join() === "zeta,env,alpha", Object.keys(o).join());
  ok("env key order kept, new key last", Object.keys(o.env).join() === "B,A,MY_KEY", Object.keys(o.env).join());
  ok("existing values kept", o.zeta === 1 && o.alpha.join() === "3,1" && o.env.B === "2");
});

run("M2. LF, two spaces, no final newline are kept", () => {
  const f = scene({ editS: (s) => (s.env.MY_KEY = "k") });
  fs.mkdirSync(path.dirname(f.local), { recursive: true });
  fs.writeFileSync(f.local, '{\n  "x": 1\n}');
  f.go();
  const t = fs.readFileSync(f.local, "utf8");
  ok("no final newline, LF, two spaces", t === '{\n  "x": 1,\n  "env": {\n    "MY_KEY": "k"\n  }\n}', JSON.stringify(t));
});

run("N. an unreadable settings.local.json is never rewritten: exit 3, nothing written", () => {
for (const [label, bytes] of [
  ["not JSON", Buffer.from("{ not json")],
  ["not UTF-8", Buffer.from([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d])],
  ["not an object", Buffer.from("[1,2]")],
]) {
  const f = scene({ editS: (s) => (s.env.MY_KEY = "k") });
  fs.mkdirSync(path.dirname(f.local), { recursive: true });
  fs.writeFileSync(f.local, bytes);
  const outBefore = fs.readFileSync(f.out);
  const r = f.go();
  ok(`${label}: exit 3`, r.code === 3 && !r.ok, JSON.stringify(r));
  ok(`${label}: names the file on one line`, typeof r.error === "string" && r.error.includes("settings.local.json") && !r.error.includes("\n"), r.error);
  ok(`${label}: settings.local.json untouched`, fs.readFileSync(f.local).equals(bytes));
  ok(`${label}: settings.json untouched`, fs.readFileSync(f.out).equals(outBefore));
  const cli = spawnSync(process.execPath, [COMPILE, "--defaults", f.now, "--local", f.local, "--out", f.out, "--prior-defaults", f.prior], { encoding: "utf8" });
  ok(`${label}: command line exits 3`, cli.status === 3, String(cli.status));
}
});

run("O. --check and --dry-run write nothing; dry-run lists what it would carry", () => {
  const f = scene({ editS: (s) => (s.env.MY_KEY = "k") });
  const outBefore = fs.readFileSync(f.out);
  const c = f.go({ check: true });
  ok("check writes nothing", !fs.existsSync(f.local) && fs.readFileSync(f.out).equals(outBefore));
  ok("check says stale", c.stale === true);
  const d = f.go({ dryRun: true });
  ok("dry-run writes nothing", !fs.existsSync(f.local) && fs.readFileSync(f.out).equals(outBefore));
  ok("dry-run lists the carry", d.report.carried.some((x) => x.includes("env MY_KEY")), JSON.stringify(d.report));
  ok("dry-run says 'would'", d.report.carried.every((x) => x.startsWith("Would keep from settings.json into settings.local.json: ")), JSON.stringify(d.report.carried));
});

run("P. a second compile carries nothing", () => {
  const f = scene({
    editS: (s) => {
      s.env.MY_KEY = "k";
      s.permissions.deny.push("Read");
      s.permissions.defaultMode = "plan";
      s.hooks.Extra = [{ matcher: "", hooks: [{ type: "command", command: "node e.js" }] }];
    },
  });
  const r1 = f.go();
  ok("first compile carries", r1.report.carried.length === 4, JSON.stringify(r1.report.carried));
  const localBytes = fs.readFileSync(f.local);
  const r2 = f.go({ priorDefaults: f.now });
  ok("second compile carries nothing", r2.report.carried.length === 0, JSON.stringify(r2.report.carried));
  ok("settings.local.json byte for byte the same", fs.readFileSync(f.local).equals(localBytes));
  const r3 = f.go({ priorDefaults: null });
  ok("third compile (no prior defaults) carries nothing", r3.report.carried.length === 0, JSON.stringify(r3.report.carried));
});

run("Q. settings.json and settings.local.json disagree: the local value stays, named", () => {
  const f = scene({
    local0: { env: { FW: "from-local" } },
    editS: (s) => (s.env.FW = "from-settings-json"),
  });
  const before = fs.readFileSync(f.local);
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  ok("settings.local.json value not overwritten", rj(f.local).env.FW === "from-local");
  ok("settings.local.json bytes unchanged", fs.readFileSync(f.local).equals(before));
  ok("settings.json uses the local value", rj(f.out).env.FW === "from-local");
  ok(
    "named",
    has(r, "env FW: settings.json had another value; settings.local.json's is used"),
    JSON.stringify(lines(r)),
  );
});

run("R. the finder is a pure function", () => {
  const found = findOwn({
    own: { env: { A: "1", B: "2" }, permissions: { allow: ["X"] }, model: "opus", ui: { theme: "dark" }, _compiledBy: "x", _localSha: "y" },
    now: { env: { A: "1" } },
    prior: null,
    local: {},
    known: false,
  });
  const ids = found.carried.map((c) => c.line);
  ok(
    "env B, allow X, model, ui.theme; never the volatile keys",
    ids.length === 4 &&
      ids.some((x) => x.includes("env B")) &&
      ids.some((x) => x.includes('allow "X"')) &&
      ids.some((x) => x.includes("setting model")) &&
      ids.some((x) => x.includes("setting ui.theme")) &&
      !ids.some((x) => x.includes("_compiled") || x.includes("_localSha")),
    JSON.stringify(ids),
  );
});

run("S. a local deny of a default allow, and an edited default hook, no longer stop the compile", () => {
  const root = tmp();
  const defaultsPath = path.join(root, "d.json");
  const localPath = path.join(root, "l.json");
  const outPath = path.join(root, "o.json");
  wj(defaultsPath, { permissions: { allow: ["x"], ask: ["y"] }, hooks: { Stop: [{ matcher: "*", hooks: [{ type: "command", command: "c", timeout: 30 }] }] } });
  wj(localPath, { permissions: { deny: ["x", "y"] }, hooks: { Stop: [{ matcher: "*", hooks: [{ type: "command", command: "c", timeout: 60 }] }] } });
  const r = compile({ root, defaultsPath, localPath, outPath, noCarry: true });
  ok("compile ok", r.ok && r.code === 0, r.error);
  const o = rj(outPath);
  ok("the local deny is not written into settings.json", o.permissions.allow.includes("x") && !(o.permissions.deny || []).includes("x"));
  ok("local hook replaces the default's", o.hooks.Stop[0].hooks.length === 1 && o.hooks.Stop[0].hooks[0].timeout === 60);
  ok("override listed for the hook", r.report.overrides.some((x) => x.includes("hook Stop (matcher *): c")), JSON.stringify(r.report.overrides));
  ok("override listed for the deny", r.report.overrides.some((x) => x.includes('deny "x" — your deny wins over the default allow')), JSON.stringify(r.report.overrides));
});

run("T. the carry can be switched off: a scratch out file never writes settings.local.json", () => {
  const f = scene({ editS: (s) => (s.env.MY_KEY = "k") });
  f.go({ noCarry: true });
  ok("no settings.local.json", !fs.existsSync(f.local));
  const cli = spawnSync(process.execPath, [COMPILE, "--defaults", f.now, "--local", f.local, "--out", f.out, "--no-carry"], { encoding: "utf8" });
  ok("--no-carry exits 0", cli.status === 0, cli.stderr);
  ok("--no-carry writes no settings.local.json", !fs.existsSync(f.local));
});

run("U. --own-from reads another file; settings.json is still the one rewritten", () => {
  const f = scene({ editS: (s) => (s.env.MY_KEY = "k") });
  const copy = path.join(f.root, "copy.json");
  fs.copyFileSync(f.out, copy);
  wj(f.out, { env: { FW: "1" } });
  const r = f.go({ ownFrom: copy });
  ok("carried from the copy", rj(f.local).env.MY_KEY === "k" && rj(f.out).env.MY_KEY === "k", JSON.stringify(r.report));
  ok("provenance known through the prior defaults", r.report.provenance === "known");
});

run("V. the command line prints the lines", () => {
  const f = scene({ editS: (s) => (s.env.MY_KEY = "k") });
  const cli = spawnSync(process.execPath, [COMPILE, "--defaults", f.now, "--local", f.local, "--out", f.out, "--prior-defaults", f.prior], { encoding: "utf8" });
  ok("exit 0", cli.status === 0, cli.stderr);
  ok("prints the line", cli.stdout.includes(`${PREFIX}env MY_KEY`), cli.stdout);
  const j = spawnSync(process.execPath, [COMPILE, "--defaults", f.now, "--local", f.local, "--out", f.out, "--json", "--dry-run"], { encoding: "utf8" });
  ok("--json carries the report", JSON.parse(j.stdout).report !== undefined);
});

run("W. an allow of your own next to a deny (or ask) already in settings.local.json", () => {
  for (const [bucket, word] of [["deny", "deny"], ["ask", "ask"]]) {
    const f = scene({ local0: { permissions: { [bucket]: ["Bash(make *)"] } }, editS: (s) => s.permissions.allow.push("Bash(make *)") });
    const r = f.go();
    ok(bucket + ": compile ok", r.ok, r.error);
    ok(
      bucket + ": the line says the " + word + " in settings.local.json still applies",
      has(r, `${PREFIX}allow "Bash(make *)" — your allow is kept; the ${word} in settings.local.json still applies`),
      JSON.stringify(lines(r)),
    );
  }
});

run("X. a deny (or ask) of your own next to an allow already in settings.local.json", () => {
  const d = scene({ local0: { permissions: { allow: ["Bash(make *)"] } }, editS: (s) => s.permissions.deny.push("Bash(make *)") });
  const rd = d.go();
  ok(
    "deny line",
    has(rd, `${PREFIX}deny "Bash(make *)" — your deny wins over the allow in settings.local.json`),
    JSON.stringify(lines(rd)),
  );
  const a = scene({ local0: { permissions: { allow: ["Bash(make *)"] } }, editS: (s) => s.permissions.ask.push("Bash(make *)") });
  const ra = a.go();
  ok(
    "ask line",
    has(ra, `${PREFIX}ask "Bash(make *)" — your ask applies over the allow in settings.local.json`),
    JSON.stringify(lines(ra)),
  );
});

run("BOM. a settings.json with a leading byte-order mark is read", () => {
  const f = scene({ editS: (s) => (s.env.MY_KEY = "v") });
  const body = fs.readFileSync(f.out);
  fs.writeFileSync(f.out, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]));
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  ok("the key is carried", r.ok && rj(f.local).env.MY_KEY === "v");
  const own = path.join(f.root, "own.json");
  fs.writeFileSync(own, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify({ env: { A: "1" } }))]));
  const r2 = f.go({ ownFrom: own });
  ok("--own-from with a mark: ok", r2.ok, r2.error);
  ok("--own-from key carried", r2.ok && rj(f.local).env.A === "1");
  const bad = path.join(f.root, "bad.json");
  fs.writeFileSync(bad, "{ nope");
  const r3 = f.go({ ownFrom: bad });
  ok("an unreadable own file gives a code, not a throw", !r3.ok && (r3.code === 2 || r3.code === 3), JSON.stringify(r3));
});

run("HOOKS. handlers without a command are told apart", () => {
  const P1 = { type: "prompt", prompt: "check one" };
  const P2 = { type: "prompt", prompt: "check two" };
  const f = scene({ editS: (s) => s.hooks.Stop[0].hooks.push(P1, P2) });
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  const inLocal = JSON.stringify(rj(f.local).hooks || {});
  ok("both prompt hooks are carried", inLocal.includes("check one") && inLocal.includes("check two"), inLocal);
  const out = JSON.stringify(rj(f.out).hooks.Stop);
  ok("both are compiled", out.includes("check one") && out.includes("check two"), out);
  ok("both are named", lines(r).filter((l) => l.includes("prompt handler")).length === 2, JSON.stringify(lines(r)));
});

run("HOOKS2. a second handler with the same command and other fields in one layer is kept", () => {
  const f = scene({ prior: { hooks: {} }, now: { hooks: {} }, local0: { hooks: { Stop: [{ hooks: [{ type: "command", command: "x.js", timeout: 5 }, { type: "command", command: "x.js", timeout: 9 }] }] } } });
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  const hs = rj(f.out).hooks.Stop[0].hooks;
  ok("both kept", hs.length === 2 && hs[0].timeout === 5 && hs[1].timeout === 9, JSON.stringify(hs));
  const e = scene({ prior: { hooks: {} }, now: { hooks: {} }, local0: { hooks: { Stop: [{ hooks: [{ type: "command", command: "x.js" }, { type: "command", command: "x.js" }] }] } } });
  e.go();
  ok("exactly equal ones collapse", rj(e.out).hooks.Stop[0].hooks.length === 1);
});


run("NUM. settings.local.json is never rewritten when a value would change", () => {
  const { localRewriteRefusal } = require(path.join(__dirname, "compile.js"));
  const d = tmp();
  const w = (name, text) => {
    const p = path.join(d, name);
    fs.writeFileSync(p, text);
    return p;
  };
  ok("absent file: null", localRewriteRefusal(path.join(d, "none.json")) === null);
  ok("plain file: null", localRewriteRefusal(w("a.json", '{"a": 1, "s": "9007199254740993", "n": 0.1}')) === null);
  ok("safe integer: null", localRewriteRefusal(w("b.json", '{"a": 9007199254740991}')) === null);
  const big = "holds a number that would change if the file were rewritten";
  ok("big integer", localRewriteRefusal(w("c.json", '{"a": 9007199254740993}')) === big);
  ok("long decimal", localRewriteRefusal(w("d.json", '{"a": 0.12345678901234567}')) === big);
  const lit = (name, text) => localRewriteRefusal(w(name + ".json", '{"a": ' + text + "}"));
  ok("2^53 survives", lit("n1", "9007199254740992") === null);
  ok("2^53+1 refused", lit("n2", "9007199254740993") === big);
  ok("1e400 refused", lit("n3", "1e400") === big);
  ok("1e-400 refused", lit("n4", "1e-400") === big);
  ok("-0 refused", lit("n5", "-0") === big);
  ok("0.10 survives", lit("n6", "0.10") === null);
  ok("1E2 survives", lit("n7", "1E2") === null);
  ok("number in string ignored", localRewriteRefusal(w("n8.json", '{"a": "1e400"}')) === null);
  ok("not json", /not valid JSON/.test(localRewriteRefusal(w("e.json", "{ nope")) || ""));
  const f = scene({ editS: (s) => (s.env.MY_KEY = "v") });
  fs.writeFileSync(f.local, '{"big": 9007199254740993}\n');
  const before = fs.readFileSync(f.local);
  const outBefore = fs.readFileSync(f.out);
  const r = f.go();
  ok("compile refuses with 3", !r.ok && r.code === 3, JSON.stringify(r));
  ok("names settings.local.json", /settings\.local\.json/.test(r.error || ""));
  ok("nothing written", fs.readFileSync(f.local).equals(before) && fs.readFileSync(f.out).equals(outBefore));
});


run("PROTO. an env key named __proto__ is carried as an ordinary key", () => {
  const f = scene({ editS: (s) => Object.defineProperty(s.env, "__proto__", { value: "pv", enumerable: true, writable: true, configurable: true }) });
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  const own = (file) => {
    const e = JSON.parse(fs.readFileSync(file, "utf8")).env;
    return Object.prototype.hasOwnProperty.call(e, "__proto__") && e["__proto__"] === "pv";
  };
  const reported = lines(r).some((l) => l.includes("env __proto__") && l.startsWith("Kept"));
  const refused = lines(r).some((l) => l.includes("env __proto__") && !l.startsWith("Kept"));
  ok("present in both files", own(f.local) && own(f.out));
  ok("reported as kept only when really written", reported === (own(f.local) && own(f.out)) && (reported || refused), JSON.stringify(lines(r)));
});


run("FINAL. permission lines follow deny, then ask, then allow over the final lists", () => {
  const a = scene({ editS: (s) => { s.permissions.deny.push("Read"); s.permissions.ask.push("Read"); } });
  const ra = a.go();
  const askLine = lines(ra).find((l) => l.includes('ask "Read"')) || "";
  ok("a deny next to the ask: the ask is not said to apply", askLine !== "" && !askLine.includes("your ask applies") && askLine.includes("deny"), askLine);
  const b = scene({ editS: (s) => { s.permissions.allow.push("Bash(zz *)"); s.permissions.deny.push("Bash(zz *)"); } });
  const rb = b.go();
  ok("a carried allow next to a carried deny", has(rb, `${PREFIX}allow "Bash(zz *)" — your allow is kept; the deny in settings.local.json still applies`), JSON.stringify(lines(rb)));
  const c = scene({ editS: (s) => { s.permissions.allow = s.permissions.allow.filter((x) => x !== "Read"); s.permissions.deny.push("Read"); } });
  const rc = c.go();
  ok("compile ok", rc.ok, rc.error);
  ok("no ask is added next to a deny", !((rj(c.local).permissions || {}).ask || []).includes("Read"));
  ok("says the deny applies", lines(rc).some((l) => l.includes('"Read"') && l.includes("a deny of it applies")), JSON.stringify(lines(rc)));
  ok("no line says an ask was added", !lines(rc).some((l) => l.includes("ask list")), JSON.stringify(lines(rc)));
});

run("DRY. a dry run says what would happen", () => {
  const f = scene({ editS: (s) => { s.permissions.allow = s.permissions.allow.filter((x) => x !== "Read"); delete s.env.FW; } });
  const r = f.go({ dryRun: true });
  const ls = lines(r);
  ok("the ask line says would", ls.some((l) => l.includes('"Read"') && l.includes("it would go in the ask list")), JSON.stringify(ls));
  ok("the removed default line says would", ls.some((l) => l.startsWith("Would come back: env FW")), JSON.stringify(ls));
  ok("no line claims it is done", !ls.some((l) => l.startsWith("Came back") || l.includes("it is now in the ask list")), JSON.stringify(ls));
  const g = scene({ editS: (s) => { s.permissions.allow = s.permissions.allow.filter((x) => x !== "Read"); } });
  fs.writeFileSync(g.local, JSON.stringify({ permissions: { ask: "nope" } }) + "\n");
  const rg = g.go();
  ok("an ask that cannot be added is not claimed", rg.ok && !lines(rg).some((l) => l.includes("it is now in the ask list")) && lines(rg).some((l) => l.includes('"Read"') && l.includes("no ask was added")), JSON.stringify(lines(rg)));
});


run("DIRS. a permissions key that is not allow, deny or ask is one value; local wins whole", () => {
  const dd = { ...D, permissions: { ...D.permissions, additionalDirectories: ["/framework"] } };
  const f = scene({ prior: dd, local0: { permissions: { additionalDirectories: ["/mine"] } } });
  const r = f.go();
  ok("compile ok", r.ok, r.error);
  ok("only the default is compiled", JSON.stringify(rj(f.out).permissions.additionalDirectories) === '["/framework"]', JSON.stringify(rj(f.out).permissions.additionalDirectories));
  ok("no 'another value' line when nothing differs", !lines(r).some((l) => l.includes("additionalDirectories")), JSON.stringify(lines(r)));
  const g = scene({ prior: dd, editS: (s) => (s.permissions.additionalDirectories = ["/mine"]), local0: { permissions: { additionalDirectories: ["/other"] } } });
  const rg = g.go();
  ok("a real difference is named", lines(rg).some((l) => l.includes("permissions.additionalDirectories") && l.includes("another value")), JSON.stringify(lines(rg)));
});


for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
void sha;
process.stdout.write(`\nResults: ${pass} passed, ${fail} failed.\n`);
if (fail > 0) process.exit(1);
