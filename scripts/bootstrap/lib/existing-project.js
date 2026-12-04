"use strict";

const fs = require("fs");
const path = require("path");
const { spawn, execFileSync } = require("child_process");

const MANIFEST_FILES = [
  "package.json", "pyproject.toml", "requirements.txt", "setup.py", "Cargo.toml", "go.mod",
  "Gemfile", "pom.xml", "build.gradle", "composer.json", "Makefile",
];

function safeList(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

function readText(file, max) {
  try {
    const t = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
    return max ? t.slice(0, max) : t;
  } catch { return null; }
}

function readJson(file) {
  const t = readText(file);
  if (t == null) return null;
  try { return JSON.parse(t); } catch { return null; }
}

function existingSignals(root) {
  const found = [];
  const entries = safeList(root);
  const names = new Map(entries.map((e) => [e.name, e]));
  for (const f of MANIFEST_FILES) {
    const e = names.get(f);
    if (e && (e.isFile() || e.isSymbolicLink())) found.push(f);
  }
  for (const e of entries) {
    const fileLike = e.isFile() || e.isSymbolicLink();
    if (fileLike && /\.csproj$/i.test(e.name)) found.push(e.name);
    else if (fileLike && /^readme(\..*)?$/i.test(e.name)) found.push(e.name);
  }
  for (const d of ["src", "app"]) {
    const e = names.get(d);
    if (e && (e.isDirectory() || e.isSymbolicLink())) found.push(`${d}/`);
  }
  return found;
}

function isExistingProject(root) {
  return existingSignals(root).length > 0;
}

function stripMarkdown(s) {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function readmeDescription(root) {
  const entry = safeList(root).find((e) => e.isFile() && /^readme(\..*)?$/i.test(e.name));
  if (!entry) return { text: null, source: null };
  const raw = readText(path.join(root, entry.name), 20000);
  if (!raw) return { text: null, source: null };
  const blocks = raw.replace(/\r\n/g, "\n").split(/\n\s*\n/);
  let inFence = false;
  for (const block of blocks) {
    const fences = (block.match(/^\s*(```|~~~)/gm) || []).length;
    if (inFence || fences) {
      if (fences % 2 === 1) inFence = !inFence;
      continue;
    }
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    if (lines.some((l) => /^(#|[-*+]\s|\d+\.\s|\||>|={3,}|-{3,}|<!--)/.test(l))) continue;
    const text = stripMarkdown(lines.join(" "));
    if (text.length < 15 || !/[a-z]{3}/i.test(text)) continue;
    return { text: text.length > 400 ? `${text.slice(0, 397)}...` : text, source: entry.name };
  }
  return { text: null, source: entry.name };
}

function tomlValue(text, section, key) {
  if (!text) return null;
  let inSection = false;
  for (const line of text.split(/\r?\n/)) {
    const h = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (h) { inSection = h[1].trim() === section; continue; }
    if (!inSection) continue;
    const m = new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`).exec(line);
    if (m) return m[1];
  }
  return null;
}

function firstLine(re, text) {
  const m = text ? re.exec(text) : null;
  return m ? m[1] : null;
}

function nodeStack(root, pkg) {
  const lines = [];
  let state = null;
  try { state = require("../lastmile/lib/detect").detectRepoState(root); } catch { state = null; }
  const out = { framework: "", database: "", auth: "", payments: "", hosting: "", analytics: "" };
  if (state) {
    const fwNames = { nextjs: "Next.js", expo: "Expo / React Native", electron: "Electron", spa: "Single-page web app", node: "Node.js" };
    if (fwNames[state.framework]) out.framework = fwNames[state.framework];
    if (state.persistence && state.persistence.provider) out.database = state.persistence.provider;
    if (state.auth && state.auth.provider) out.auth = state.auth.provider;
    if (state.payments && state.payments.provider) out.payments = state.payments.provider;
    if (state.analytics && state.analytics.provider) out.analytics = state.analytics.provider;
    if (state.deploy && state.deploy.target) out.hosting = state.deploy.target;
  }
  if (!out.framework && pkg) out.framework = "Node.js";
  lines.push(out.framework && out.framework !== "Node.js" ? `Node.js project (${out.framework})` : "Node.js project");
  return { fields: out, lines };
}

function otherStacks(root) {
  const lines = [];
  const has = (f) => fs.existsSync(path.join(root, f));
  if (has("pyproject.toml") || has("requirements.txt") || has("setup.py")) {
    const t = readText(path.join(root, "pyproject.toml"), 20000) || "";
    const req = `${readText(path.join(root, "requirements.txt"), 20000) || ""}\n${t}`;
    const fw = ["django", "flask", "fastapi"].find((n) => new RegExp(`(^|[^a-z])${n}([^a-z]|$)`, "i").test(req));
    lines.push(`Python project${fw ? ` (${fw[0].toUpperCase()}${fw.slice(1)})` : ""}`);
  }
  if (has("Cargo.toml")) lines.push("Rust project (Cargo)");
  if (has("go.mod")) lines.push("Go project");
  if (has("Gemfile")) lines.push("Ruby project (Bundler)");
  if (has("pom.xml") || has("build.gradle")) lines.push(`Java project (${has("pom.xml") ? "Maven" : "Gradle"})`);
  if (safeList(root).some((e) => e.isFile() && /\.csproj$/i.test(e.name))) lines.push(".NET project");
  if (has("composer.json")) lines.push("PHP project (Composer)");
  return lines;
}

const INSTALL_NAME = /(^|[:_.-])(pre|post)?(install|uninstall|prepare|prepack|postpack|prepublish(only)?|publish|ci)($|[:_.-])/i;
const INSTALL_BODY = /\b(npm|pnpm|yarn|bun)\s+(i|install|ci|add)\b|\bpip3?\s+install\b|\bbundle\s+install\b|\bcargo\s+(fetch|install)\b|\bgo\s+(get|install)\b|\bcomposer\s+(install|update)\b/i;

function isInstallLikeName(name) {
  return INSTALL_NAME.test(String(name));
}

function scriptsOf(pkg) {
  const s = pkg && pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
  const out = {};
  for (const [k, v] of Object.entries(s)) if (typeof v === "string") out[k] = v;
  return out;
}

function refuseReason(pkg, name) {
  const scripts = scriptsOf(pkg);
  if (typeof name !== "string" || !/^[A-Za-z0-9:_-]+$/.test(name)) return "that is not a plain script name";
  if (name.startsWith("-")) return "a script name that starts with a dash could be read as an npm option";
  if (!Object.prototype.hasOwnProperty.call(scripts, name)) return `package.json has no script called "${name}"`;
  if (isInstallLikeName(name)) return `"${name}" is an install-type step; setup never runs those`;
  for (const k of [name, `pre${name}`, `post${name}`]) {
    if (scripts[k] && INSTALL_BODY.test(scripts[k])) return `"${k}" runs an install step; setup never runs those`;
  }
  return null;
}

const PREFERRED = ["test", "build", "lint", "typecheck", "check"];

function npmCommandText(name) {
  return name === "test" || name === "start" ? `npm ${name}` : `npm run ${name}`;
}

const MAX_BODY_CHARS = 300;

function scriptBodyText(body) {
  return String(body).trim();
}

function isLongScript(pkg, name) {
  const body = scriptsOf(pkg)[name];
  if (typeof body !== "string") return false;
  const t = body.trim();
  return t.length > MAX_BODY_CHARS || /[\r\n]/.test(t);
}

function longScriptMessage(name) {
  return `Your ${name} script is long; run \`npm run ${name}\` yourself if you want to check your app.`;
}

function appCommandQuestion(name, body) {
  return `May I run your project's own scripts: \`${npmCommandText(name)}\` (it runs: \`${scriptBodyText(body)}\`) now, and its lint, type and format checks after each edit?`;
}

const PROJECT_CHECKS_QUESTION = "May I run your project's lint, type and format checks after each edit?";

function makeTargets(root) {
  const t = readText(path.join(root, "Makefile"), 50000);
  if (!t) return [];
  const found = [];
  for (const want of ["test", "build", "run"]) {
    if (new RegExp(`^${want}\\s*:`, "m").test(t)) found.push(want);
  }
  return found;
}

function detectProject(root) {
  const pkg = readJson(path.join(root, "package.json"));
  const pyproject = readText(path.join(root, "pyproject.toml"), 20000);
  const cargo = readText(path.join(root, "Cargo.toml"), 20000);

  let name = null;
  let nameSource = null;
  if (pkg && typeof pkg.name === "string" && pkg.name.trim()) { name = pkg.name.trim(); nameSource = "package.json"; }
  else {
    const py = tomlValue(pyproject, "project", "name") || tomlValue(pyproject, "tool.poetry", "name");
    if (py) { name = py; nameSource = "pyproject.toml"; }
    else {
      const rs = tomlValue(cargo, "package", "name");
      if (rs) { name = rs; nameSource = "Cargo.toml"; }
    }
  }
  if (!name) { name = path.basename(path.resolve(root)); nameSource = "folder name"; }

  const desc = readmeDescription(root);
  const stackLines = [];
  let fields = { framework: "", database: "", auth: "", payments: "", hosting: "", analytics: "" };
  if (pkg) {
    const n = nodeStack(root, pkg);
    fields = n.fields;
    stackLines.push(...n.lines);
  }
  stackLines.push(...otherStacks(root));
  if (!fields.framework && stackLines.length) fields.framework = stackLines[0];

  const scripts = scriptsOf(pkg);
  const scriptNames = Object.keys(scripts);
  const runnable = scriptNames.filter((s) => !refuseReason(pkg, s) && !isLongScript(pkg, s));
  const longScripts = scriptNames.filter((s) => !refuseReason(pkg, s) && isLongScript(pkg, s))
    .map((n) => ({ script: n, message: longScriptMessage(n) }));
  runnable.sort((a, b) => {
    const ia = PREFERRED.indexOf(a); const ib = PREFERRED.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const targets = makeTargets(root);
  const nodeModules = fs.existsSync(path.join(root, "node_modules"));

  return {
    name,
    nameSource,
    description: desc.text,
    descriptionSource: desc.text ? desc.source : null,
    stack: { fields, lines: stackLines },
    commands: {
      packageScripts: scriptNames,
      makeTargets: targets,
    },
    appCommands: runnable.map((n) => ({
      script: n,
      command: npmCommandText(n),
      body: scriptBodyText(scripts[n]),
      question: appCommandQuestion(n, scripts[n]),
    })),
    runnableScripts: runnable,
    projectChecksQuestion: PROJECT_CHECKS_QUESTION,
    longScripts,
    nodeModulesPresent: nodeModules,
    signals: existingSignals(root),
  };
}

function appCommandsSentence(d) {
  if (d.runnableScripts.length) {
    const first = d.appCommands.slice(0, 4).map((c) => `\`${c.command}\``).join(", ");
    const longer = (d.longScripts || []).map((l) => ` ${l.message}`).join("");
    return `I found these commands in your package.json: ${first}. I can run one of them to check your app if you say so.${longer}`;
  }
  if ((d.longScripts || []).length) return d.longScripts.map((l) => l.message).join(" ");
  if (d.commands.makeTargets.length) {
    const t = d.commands.makeTargets.map((x) => `\`make ${x}\``).join(", ");
    return `I saw ${t} in your Makefile, but I do not run those myself. Tell me the command you use and I will note it in the brief.`;
  }
  return "I could not find how to run your app here; tell me the command you use and I will note it in the brief.";
}

const DEFAULT_TIMEOUT_MS = 120000;

function lastLines(text, n) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-n);
}

function findNpmCli() {
  const nodeDir = path.dirname(process.execPath);
  for (const cli of [
    path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ]) {
    if (fs.existsSync(cli)) return cli;
  }
  return null;
}

function taskkillPath() {
  return path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
}

function killTree(child, o) {
  const opts = o || {};
  const platform = opts.platform || process.platform;
  const exec = opts.execFileImpl || execFileSync;
  try {
    if (child && child.pid && platform === "win32") {
      exec(taskkillPath(), ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, shell: false, timeout: 10000 });
      return;
    }
    if (child && child.pid && child.ownGroup) { process.kill(-child.pid, "SIGKILL"); return; }
  } catch { }
  try { child.kill(); } catch { }
}

function runAppScript(root, script, opts) {
  const o = opts || {};
  const pkg = readJson(path.join(root, "package.json"));
  if (!pkg) {
    return Promise.resolve({ ran: false, script, message: "I could not find how to run your app here; tell me the command you use and I will note it in the brief." });
  }
  const refused = refuseReason(pkg, script);
  if (refused) return Promise.resolve({ ran: false, script, message: `I did not run it: ${refused}.` });
  if (isLongScript(pkg, script)) return Promise.resolve({ ran: false, script, command: npmCommandText(script), message: longScriptMessage(script) });
  const command = npmCommandText(script);
  if (!fs.existsSync(path.join(root, "node_modules"))) {
    return Promise.resolve({ ran: false, script, command, message: `Run \`npm install\` first, then I can run \`${command}\` for you.` });
  }
  const cli = (o.findNpmCli || findNpmCli)();
  if (!cli) {
    return Promise.resolve({ ran: false, script, command, message: `I could not find npm next to Node here; run \`${command}\` yourself to check your app.` });
  }
  const args = [cli, "run", "--ignore-scripts", script];
  const timeoutMs = o.timeoutMs || DEFAULT_TIMEOUT_MS;
  const spawnFn = o.spawnImpl || spawn;
  return new Promise((resolve) => {
    let out = "";
    let timedOut = false;
    let settled = false;
    let child;
    let graceTimer = null;
    const graceMs = o.graceMs == null ? 2000 : o.graceMs;
    const finish = (r) => { if (!settled) { settled = true; clearTimeout(timer); if (graceTimer) clearTimeout(graceTimer); resolve(r); } };
    try {
      const ownGroup = process.platform !== "win32";
      child = spawnFn(process.execPath, args, { cwd: root, shell: false, detached: ownGroup, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      if (child && ownGroup) child.ownGroup = true;
    } catch (e) {
      return resolve({ ran: false, script, command, message: `I could not start \`${command}\`: ${e.message}` });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child, o);
      const secs = Math.round((timeoutMs / 1000) * 10) / 10;
      finish({ ran: true, script, command, exit: null, timedOut: true, tail: lastLines(out, 20), message: `\`${command}\` stopped after ${secs} s (the time limit).` });
    }, timeoutMs);
    const keep = (b) => { out += b.toString(); if (out.length > 200000) out = out.slice(-100000); };
    if (child.stdout) child.stdout.on("data", keep);
    if (child.stderr) child.stderr.on("data", keep);
    child.on("error", (e) => finish({ ran: false, script, command, message: `I could not start \`${command}\`: ${e.message}` }));
    const done = (code, leftBehind) => {
      const tail = lastLines(out, 20);
      const exit = timedOut ? null : (code == null ? 1 : code);
      let message = exit === 0 ? `\`${command}\` finished fine (exit 0).` : `\`${command}\` stopped with exit ${exit}; the last lines of its output are in the result.`;
      if (leftBehind) message += " A process your script started may still be running.";
      finish({ ran: true, script, command, exit, timedOut, tail, message });
    };
    child.on("exit", (code) => {
      if (settled || graceTimer) return;
      graceTimer = setTimeout(() => {
        try { if (child.stdout) child.stdout.destroy(); } catch { }
        try { if (child.stderr) child.stderr.destroy(); } catch { }
        done(code, true);
      }, graceMs);
    });
    child.on("close", (code) => done(code, false));
  });
}

module.exports = {
  MANIFEST_FILES, existingSignals, isExistingProject, readmeDescription, detectProject, appCommandsSentence,
  refuseReason, isInstallLikeName, runAppScript, killTree, npmCommandText, makeTargets, appCommandQuestion, PROJECT_CHECKS_QUESTION,
};
