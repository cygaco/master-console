const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const SHIP_LIST = process.env.SHIP_LIST_UNDER_TEST || path.join(ROOT, ".claude", "framework-manifest.json");
const SKIP = fs.existsSync(path.join(ROOT, "scripts", "mc-setup.js")) ? false : "scripts/mc-setup.js is not here (the installer is not part of a product)";

const DEFAULTS = "_mc/settings/defaults.json";
const INSTALLER = "scripts/mc/scaffold-core.js";

function scriptOf(handler) {
  let target;
  if (Array.isArray(handler.args)) {
    if (handler.command !== "node") return null;
    target = handler.args[0];
  } else {
    const m = /^node\s+(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(String(handler.command || ""));
    target = m && (m[1] || m[2] || m[3]);
  }
  if (typeof target !== "string") return null;
  return target.replace(/^"?(\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR|%CLAUDE_PROJECT_DIR%)"?[\\/]/, "").replace(/\\/g, "/");
}

function fromDefaults() {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(ROOT, DEFAULTS), "utf8"));
  return Object.entries(hooks).flatMap(([event, blocks]) =>
    blocks.flatMap((b) => b.hooks.map((h) => ({ where: event, script: scriptOf(h), text: JSON.stringify(h) }))),
  );
}

function fromInstaller() {
  const source = fs.readFileSync(path.join(ROOT, INSTALLER), "utf8");
  const start = source.indexOf("const cmd = (script) => execHookEntry(\"scripts/hooks/\" + script);");
  const end = source.indexOf("function mcScriptPath", start);
  assert.ok(start !== -1 && end !== -1, `${INSTALLER} no longer builds its hook list the way this test reads it`);
  const block = source.slice(start, end).replace(/^\s*\/\/.*$/gm, "");
  const calls = [...block.matchAll(/(?<![\w.])cmd\(([^()]*)\)/g)].map((m) => m[1]);
  return calls.map((arg) => {
    const literal = /^\s*"([^"]+)"\s*$/.exec(arg);
    return { where: "hookConfig", script: literal ? `scripts/hooks/${literal[1]}` : null, text: `cmd(${arg})` };
  });
}

test("every hook command an install can register starts a shipped script", { skip: SKIP }, (t) => {
  const list = JSON.parse(fs.readFileSync(SHIP_LIST, "utf8"));
  const shipped = new Set(Object.values(list.assets).flat().map((e) => e.dest));
  const misses = new Set();
  for (const [file, commands] of [[DEFAULTS, fromDefaults()], [INSTALLER, fromInstaller()]]) {
    assert.ok(commands.length > 0, `no hook command found in ${file}`);
    let missing = 0;
    for (const c of commands) {
      if (c.script && shipped.has(c.script)) continue;
      missing++;
      misses.add(c.script ? `${file} starts ${c.script} (not shipped)` : `${file} has a hook command whose script cannot be told: ${c.text}`);
    }
    const scripts = new Set(commands.map((c) => c.script));
    t.diagnostic(`${file}: hook commands ${commands.length}, scripts ${scripts.size}, commands not shipped ${missing}`);
  }
  assert.strictEqual(misses.size, 0, `\n${[...misses].join("\n")}\n`);
});
