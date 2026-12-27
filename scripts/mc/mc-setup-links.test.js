const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const SETUP = path.join(ROOT, "scripts", "mc-setup.js");
const SKIP = fs.existsSync(SETUP) ? false : "scripts/mc-setup.js is not here (the installer is not part of a product)";

const STUB = String.raw`const fs = require("fs");
const path = require("path");
const [name, ...args] = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, "..", "stub-calls.log"), name + " " + args.join(" ") + "\n");
if (args[0] === "--version") console.log("999.0.0");
else if (name === "claude") console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }));
else if (name === "codex") console.log("Logged in using a stand-in");
else console.log("stand-in-model\tStand-in model");
`;

function stubTools(base) {
  const bin = path.join(base, "bin");
  fs.mkdirSync(bin);
  const entry = path.join(bin, "stub.js");
  fs.writeFileSync(entry, STUB);
  for (const name of ["claude", "codex", "agy"]) {
    if (process.platform === "win32") {
      fs.writeFileSync(path.join(bin, name + ".cmd"), `@"${process.execPath}" "%~dp0stub.js" ${name} %*
`);
    } else {
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh
exec "${process.execPath}" "${entry}" ${name} "$@"
`, { mode: 0o755 });
    }
  }
  return bin;
}

function scratch(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-links-test-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const home = path.join(base, "home");
  fs.mkdirSync(path.join(home, "AppData", "Roaming"), { recursive: true });
  fs.mkdirSync(path.join(home, "AppData", "Local"), { recursive: true });
  const dir = path.join(base, "project");
  const outside = path.join(base, "outside");
  fs.mkdirSync(dir);
  fs.mkdirSync(outside);
  const bin = stubTools(base);
  const tmp = path.join(base, "tmp");
  fs.mkdirSync(tmp);
  spawnSync("git", ["init", "-q"], { cwd: dir, windowsHide: true });
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    CLAUDE_PROJECT_DIR: dir,
    TEMP: tmp,
    TMP: tmp,
    TMPDIR: tmp,
  };
  for (const k of Object.keys(env)) if (/_(TOOL_(CLAUDE|CODEX|AGY)_PATH|APPROVED_TOOL_ROOTS)$/i.test(k)) delete env[k];
  const pathKeys = Object.keys(env).filter((k) => k.toUpperCase() === "PATH");
  const rest = pathKeys.length ? env[pathKeys[0]] : "";
  for (const k of pathKeys) delete env[k];
  env.PATH = bin + path.delimiter + rest;
  return { base, dir, env, outside };
}

function install({ dir, env }, ...flags) {
  return spawnSync(process.execPath, [SETUP, dir, "-y", "--skip-manifest-check", ...flags], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: 300000,
    windowsHide: true,
    maxBuffer: 1 << 26,
  });
}

function stoppedAtLinkedClaude(r) {
  const out = r.stdout + r.stderr;
  assert.strictEqual(r.status, 2, out.slice(-1500));
  assert.match(out, /^\s*\.claude: is a link\r?$/m);
}

function answeredByStandIns({ base, dir }, t) {
  const calls = fs.readFileSync(path.join(base, "stub-calls.log"), "utf8").trim().split(/[\r\n]+/);
  for (const call of ["claude auth status", "codex login status", "agy models"]) assert.ok(calls.includes(call), `${call} not in: ${calls.join(" | ")}`);
  const record = JSON.parse(fs.readFileSync(path.join(dir, ".claude", "runtime", "model-signin.json"), "utf8"));
  assert.deepStrictEqual(record.providers.antigravity.served, ["stand-in-model"]);
  t.diagnostic(`STAND_IN_CALLS ${JSON.stringify(calls)}`);
}

function link(target, at, t) {
  try {
    fs.symlinkSync(target, at, fs.statSync(target).isDirectory() ? "junction" : "file");
    return true;
  } catch {
    t.skip("cannot create a link here");
    return false;
  }
}

test("a backup folder that is a link out of the project: nothing is written outside, nothing is installed", { skip: SKIP, timeout: 600000 }, (t) => {
  const { dir, env, outside } = scratch(t);
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# Mine\nMy own rule.\n");
  if (!link(outside, path.join(dir, ".mc-backup"), t)) return;
  const r = install({ dir, env });
  assert.notStrictEqual(r.status, 0);
  assert.deepStrictEqual(fs.readdirSync(outside), []);
  assert.strictEqual(fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8"), "# Mine\nMy own rule.\n");
});

test("a CLAUDE.md that is a link out of the project: the file outside is not written", { skip: SKIP, timeout: 600000 }, (t) => {
  const { base, dir, env, outside } = scratch(t);
  const file = path.join(outside, "elsewhere.md");
  fs.writeFileSync(file, "outside text\n");
  if (!link(file, path.join(dir, "CLAUDE.md"), t)) return;
  env.MC_SETUP_SIGNIN = "live";
  const r = install({ dir, env });
  assert.strictEqual(r.status, 0, (r.stdout + r.stderr).slice(-1500));
  assert.strictEqual(fs.readFileSync(file, "utf8"), "outside text\n");
  assert.deepStrictEqual(fs.readdirSync(outside), ["elsewhere.md"]);
  answeredByStandIns({ base, dir }, t);
});

test("a .claude folder that is a link out of the project: the install stops, nothing is written outside", { skip: SKIP, timeout: 600000 }, (t) => {
  const { dir, env, outside } = scratch(t);
  if (!link(outside, path.join(dir, ".claude"), t)) return;
  stoppedAtLinkedClaude(install({ dir, env }, "--verbose"));
  const walk = (d, p = "") =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), p + e.name + "/") : [p + e.name]));
  assert.deepStrictEqual(walk(outside), []);
});

test("a .claude folder that is a link out of the project: the install stops, its settings.json is not copied into a backup", { skip: SKIP, timeout: 600000 }, (t) => {
  const { dir, env, outside } = scratch(t);
  const marker = "OUTSIDE-SETTINGS-MARKER-7f3a";
  fs.writeFileSync(path.join(outside, "settings.json"), JSON.stringify({ note: marker }) + "\n");
  const hash = () => {
    const h = require("crypto").createHash("sha256");
    h.update(fs.readFileSync(path.join(outside, "settings.json")));
    return h.digest("hex");
  };
  const before = hash();
  if (!link(outside, path.join(dir, ".claude"), t)) return;
  stoppedAtLinkedClaude(install({ dir, env }, "--verbose"));
  const walk = (d) =>
    fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : [];
  const leaked = walk(path.join(dir, ".mc-backup")).filter((f) => fs.readFileSync(f, "utf8").includes(marker));
  assert.deepStrictEqual(leaked, []);
  assert.strictEqual(fs.readFileSync(path.join(outside, "settings.json"), "utf8").includes(marker), true);
  assert.strictEqual(hash(), before);
  assert.deepStrictEqual(fs.readdirSync(outside), ["settings.json"]);
});
