"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { compile } = require("./settings/compile.js");
const cHash = require("./lib/content-hash");

const SETTINGS = ".claude/settings.json";
const UPDATE_JS = path.join(__dirname, "update.js");
const DEFAULTS = {
  env: { FRAMEWORK_KEY: "1" },
  permissions: { allow: ["Read"], deny: [], ask: [] },
  hooks: { Stop: [{ matcher: "", hooks: [{ type: "command", command: "node stop.js" }] }] },
};
const hashText = (t) => cHash.contentHash(Buffer.from(t), { text: true });
function write(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-stat-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const target = path.join(base, "t");
  const source = path.join(base, "s");
  const capsule = "framework/releases/2.0.1";
  write(source, "version.json", JSON.stringify({ version: "2.0.1" }));
  write(source, "docs/a.md", "a from 2.0.1\n");
  write(source, ".claude/commands/c.md", "c\n");
  write(source, "scripts/mc/views/populate-source.js", `module.exports = require(${JSON.stringify(path.join(__dirname, "views/populate-source.js"))});\n`);
  write(source, `${capsule}/release.json`, JSON.stringify({ version: "2.0.1", migrations: [], postUpdateChecks: [] }));
  write(
    source,
    `${capsule}/framework-manifest.json`,
    JSON.stringify({
      version: "2.0.1",
      assets: { doc: [{ id: "a", dest: "docs/a.md", src: "docs/a.md", owner: "framework", sha256: hashText("a from 2.0.1\n") }] },
    }),
  );
  write(source, `${capsule}/checksums.json`, JSON.stringify({ entries: {} }));
  write(target, "docs/a.md", "a from 2.0.0\n");
  write(
    target,
    ".claude/framework-installed.json",
    JSON.stringify({
      installedVersion: "2.0.0",
      assets: [{ id: "a", kind: "doc", dest: "docs/a.md", owner: "framework", installedHash: hashText("a from 2.0.0\n") }],
    }) + "\n",
  );
  write(target, "_mc/settings/defaults.json", JSON.stringify(DEFAULTS, null, 2) + "\n");
  const first = compile({
    root: target,
    defaultsPath: path.join(target, "_mc/settings/defaults.json"),
    localPath: path.join(target, ".claude/settings.local.json"),
    outPath: path.join(target, SETTINGS),
    noCarry: true,
  });
  assert.ok(first.ok, first.error);
  const s = JSON.parse(fs.readFileSync(path.join(target, SETTINGS), "utf8"));
  s.env.MY_KEY = "mine";
  write(target, SETTINGS, JSON.stringify(s, null, 2) + "\n");
  return { target, source };
}

function statStub(t, code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-stat-stub-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "stub.js");
  fs.writeFileSync(
    file,
    [
      'const fs = require("fs");',
      "const real = fs.statSync;",
      "fs.statSync = function (p, ...rest) {",
      '  if (String(p).replace(/\\\\/g, "/").endsWith(".claude/settings.json") && new Error().stack.includes("captureSettingsBefore")) {',
      `    const e = new Error(${JSON.stringify(code)} + ": resource busy or locked, stat '" + p + "'");`,
      `    e.code = ${JSON.stringify(code)};`,
      "    throw e;",
      "  }",
      "  return real.call(fs, p, ...rest);",
      "};",
      "",
    ].join("\n"),
  );
  return file;
}

function update(fx, stub) {
  const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-stat-claude-"));
  fs.writeFileSync(path.join(claudeDir, "claude.cmd"), "@echo 2.1.200 (Claude Code)\r\n");
  fs.writeFileSync(path.join(claudeDir, "claude"), "#!/bin/sh\necho '2.1.200 (Claude Code)'\n", { mode: 0o755 });
  const env = { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(stub)}` };
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
  env[pathKey] = claudeDir + path.delimiter + (env[pathKey] || "");
  delete env.CLAUDE_PROJECT_DIR;
  for (const k of Object.keys(env)) if (/EVENTS_FILE/.test(k)) delete env[k];
  try {
    return spawnSync(
      process.execPath,
      [UPDATE_JS, "--to", "2.0.1", "--source", fx.source, "--target", fx.target, "--no-handoff", "--no-discover",
        "--skip-preflight", "--skip-postflight", "--apply"],
      { cwd: fx.target, env, encoding: "utf8", timeout: 180000 },
    );
  } finally {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
}

for (const code of ["EBUSY", "EPERM"]) {
  test(`a ${code} when looking at settings.json stops the update before settings.json is rebuilt`, (t) => {
    const fx = fixture(t);
    const before = fs.readFileSync(path.join(fx.target, SETTINGS));
    const r = update(fx, statStub(t, code));
    const out = r.stdout + r.stderr;
    assert.notStrictEqual(r.status, 0, out);
    assert.ok(fs.readFileSync(path.join(fx.target, SETTINGS)).equals(before), "settings.json changed");
    assert.match(out, /\.claude\/settings\.json/);
    assert.match(out, new RegExp(code));
    assert.strictEqual(fs.readFileSync(path.join(fx.target, "docs/a.md"), "utf8"), "a from 2.0.0\n");
  });
}

function copyStub(t, code, only) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-copy-stub-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "stub.js");
  fs.writeFileSync(
    file,
    [
      'const fs = require("fs");',
      "const real = fs.copyFileSync;",
      "fs.copyFileSync = function (src, dst, ...rest) {",
      `  if (String(src).split(String.fromCharCode(92)).join("/").endsWith(${JSON.stringify(only)}) && new Error().stack.includes("captureSettingsBefore")) {`,
      `    const e = new Error(${JSON.stringify(code)} + ": resource busy or locked, copyfile '" + src + "'");`,
      `    e.code = ${JSON.stringify(code)};`,
      "    throw e;",
      "  }",
      "  return real.call(fs, src, dst, ...rest);",
      "};",
      "",
    ].join("\n"),
  );
  return file;
}

for (const code of ["EBUSY", "EACCES", "EPERM", "ENOSPC"]) {
  test(`a ${code} when copying settings.json stops the update before settings.json is rebuilt`, (t) => {
    const fx = fixture(t);
    const before = fs.readFileSync(path.join(fx.target, SETTINGS));
    const r = update(fx, copyStub(t, code, ".claude/settings.json"));
    const out = r.stdout + r.stderr;
    assert.notStrictEqual(r.status, 0, out);
    assert.ok(fs.readFileSync(path.join(fx.target, SETTINGS)).equals(before), "settings.json changed");
    assert.match(out, /\.claude\/settings\.json/);
    assert.match(out, new RegExp(code));
    assert.strictEqual(fs.readFileSync(path.join(fx.target, "docs/a.md"), "utf8"), "a from 2.0.0\n");
  });
}
