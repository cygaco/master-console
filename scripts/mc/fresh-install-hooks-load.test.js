const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { nodeOnlyDir } = require("../hooks/lib/tool-path");

const ROOT = path.resolve(__dirname, "..", "..");
const SKIP = fs.existsSync(path.join(ROOT, "scripts", "mc-setup.js")) ? false : "scripts/mc-setup.js is not here (the installer is not part of a product)";
const WIN = process.platform === "win32";
const HOOK_BOUND_MS = 20000;
const LOAD_FAILURE = /Cannot find module|ERR_REQUIRE|SyntaxError|ReferenceError/;

const SYSTEM_DIR = WIN ? [path.join(process.env.SystemRoot || "C:\\Windows", "System32")] : ["/usr/bin", "/bin"];
const bare = (base) => [nodeOnlyDir(path.join(base, "bin")) || path.dirname(process.execPath), ...SYSTEM_DIR];

function gitFolder() {
  const name = WIN ? "git.exe" : "git";
  const found = String(process.env.PATH || process.env.Path || "")
    .split(path.delimiter)
    .filter(Boolean)
    .filter((dir) => fs.existsSync(path.join(dir, name)));
  return found.find((dir) => /[\\/]cmd$/i.test(dir)) || found[0] || null;
}

function assertNoAiTool(dirs) {
  const endings = WIN ? ["", ".exe", ".cmd", ".bat", ".com", ".ps1"] : [""];
  for (const dir of dirs) {
    for (const tool of ["codex", "claude", "agy"]) {
      for (const ending of endings) {
        const file = path.join(dir, tool + ending);
        assert.ok(!fs.existsSync(file), `${file} is on the test's PATH: nothing is run`);
      }
    }
  }
}

function environment(base, project, dirs) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    const up = key.toUpperCase();
    if (up === "PATH" || up === "NODE_TEST_CONTEXT" || up === "NODE_OPTIONS" || up.startsWith("GIT_") || up.startsWith("CLAUDE") || up.endsWith("_API_KEY")) continue;
    env[key] = value;
  }
  const home = path.join(base, "home");
  Object.assign(env, {
    PATH: dirs.join(path.delimiter),
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    CLAUDE_PROJECT_DIR: project,
    MC_SETUP_SIGNIN: "skip",
  });
  fs.mkdirSync(env.APPDATA, { recursive: true });
  fs.mkdirSync(env.LOCALAPPDATA, { recursive: true });
  return env;
}

function sourceTree(base, git) {
  const other = process.env.SHIP_LIST_UNDER_TEST;
  if (!other) return ROOT;
  const listed = spawnSync(git, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: ROOT, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
  assert.strictEqual(listed.status, 0, listed.stderr);
  const copy = path.join(base, "source");
  for (const rel of listed.stdout.split("\0")) {
    const from = path.join(ROOT, rel);
    if (!rel || rel.startsWith("runtime/") || !fs.existsSync(from) || !fs.statSync(from).isFile()) continue;
    fs.mkdirSync(path.dirname(path.join(copy, rel)), { recursive: true });
    fs.copyFileSync(from, path.join(copy, rel));
  }
  fs.copyFileSync(other, path.join(copy, ".claude", "framework-manifest.json"));
  return copy;
}

test("every hook a fresh install registers has its script and loads", { skip: SKIP, timeout: 1200000 }, (t) => {
  const git = gitFolder();
  assert.ok(git, "git is not on PATH, and the installer needs it");

  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-hooks-load-"));
  try {
    const BARE_PATH = bare(base);
    assertNoAiTool([...BARE_PATH, git]);
    const project = path.join(base, "project");
    fs.mkdirSync(project);
    const installEnv = environment(base, project, [...BARE_PATH, git]);
    const gitFile = path.join(git, WIN ? "git.exe" : "git");
    const init = spawnSync(gitFile, ["init", "-q"], { cwd: project, env: installEnv, encoding: "utf8", windowsHide: true });
    assert.strictEqual(init.status, 0, init.stderr);

    const setup = path.join(sourceTree(base, gitFile), "scripts", "mc-setup.js");
    const install = spawnSync(process.execPath, [setup, project, "-y"], {
      cwd: project,
      env: installEnv,
      encoding: "utf8",
      timeout: 600000,
      windowsHide: true,
      maxBuffer: 1 << 26,
    });
    assert.strictEqual(install.status, 0, (install.stdout + install.stderr).slice(-1500));

    const settings = JSON.parse(fs.readFileSync(path.join(project, ".claude", "settings.json"), "utf8"));
    const registered = Object.entries(settings.hooks).flatMap(([event, blocks]) => blocks.flatMap((b) => b.hooks.map((h) => ({ event, hook: h }))));
    assert.ok(registered.length > 0, "the install registered no hook");

    const hookEnv = environment(base, project, BARE_PATH);
    const failed = new Map();
    let present = 0;
    let loaded = 0;
    for (const { event, hook } of registered) {
      const args = (hook.args || []).map((a) => a.split("${CLAUDE_PROJECT_DIR}").join(project));
      if (hook.command !== "node" || !args.length) {
        failed.set(JSON.stringify(hook), `${event}: not a command this test can run: ${JSON.stringify(hook)}`);
        continue;
      }
      const script = path.relative(project, path.resolve(project, args[0])).split(path.sep).join("/");
      if (!fs.existsSync(path.resolve(project, args[0]))) {
        failed.set(script, `${script} (${event}): the script is not in the install`);
        continue;
      }
      present++;
      const run = spawnSync(process.execPath, args, {
        cwd: project,
        env: hookEnv,
        input: "{}",
        encoding: "utf8",
        timeout: HOOK_BOUND_MS,
        windowsHide: true,
        maxBuffer: 1 << 26,
      });
      const line = String(run.stderr || "").split(/\r?\n/).find((l) => LOAD_FAILURE.test(l));
      if (run.error) failed.set(script, `${script} (${event}): did not finish: ${run.error.code || run.error.message}`);
      else if (line) failed.set(script, `${script} (${event}): did not load: ${line.trim()}`);
      else loaded++;
    }
    const rulesRel = "scripts/path-lint.rules.generated.json";
    const record = JSON.parse(fs.readFileSync(path.join(project, ".claude", "framework-installed.json"), "utf8"));
    const listed = [...(record.installed_files || []), ...(record.assets || []).map((a) => a.dest), ...(record.generated || []).map((g) => g.dest)].includes(rulesRel);
    t.diagnostic(`${rulesRel}: in the install ${fs.existsSync(path.join(project, rulesRel))}, in the record ${listed} (written by the paths generator, left out of the record by design)`);
    t.diagnostic(`hooks registered ${registered.length}, scripts present ${present}, loaded ${loaded}`);
    assert.strictEqual(failed.size, 0, `\n${[...failed.values()].join("\n")}\n`);
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
