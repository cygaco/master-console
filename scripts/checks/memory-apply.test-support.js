"use strict";

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const MODULE_PATH = path.join(__dirname, "memory-apply.js");
const mod = require("./memory-apply.js");

function api(name) {
  const fn = mod.__testonly__ && mod.__testonly__[name];
  assert.strictEqual(typeof fn, "function", `memory-apply.js __testonly__.${name} is not a function yet`);
  return fn;
}

function memoryFile(name, body, extra = {}) {
  const f = { name, description: `about ${name}`, type: "project", ...extra };
  const lines = ["---"];
  if (f.name !== null) lines.push(`name: ${f.name}`);
  if (f.description !== null) lines.push(`description: ${f.description}`);
  lines.push("metadata:");
  if (f.type !== null) lines.push(`  type: ${f.type}`);
  lines.push("---", "", body, "");
  return lines.join("\n");
}

const indexLine = (file) => `- [${file}](${file}) — hook`;

function scratch(files, indexLines) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "memory-apply-"));
  const store = path.join(base, "parent", "store");
  const holdingRoot = path.join(base, "holding");
  fs.mkdirSync(store, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(store, name), text);
  const lines = indexLines || Object.keys(files).map(indexLine);
  fs.writeFileSync(path.join(store, "MEMORY.md"), lines.join("\n") + "\n");
  return { base, store, holdingRoot, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

const standardStore = () =>
  scratch({
    "keep.md": memoryFile("keep", "stays"),
    "fix.md": memoryFile("fix", "old claim"),
    "drop.md": memoryFile("drop", "false claim"),
  });

const change = (file, action, extra) => ({ file, classification: "contradicted", action, evidence: "read the source", ...extra });
const correct = (file, newBody) => change(file, "correct", { newBody });
const remove = (file) => change(file, "delete");
const standardChanges = () => [correct("fix.md", memoryFile("fix", "new claim")), remove("drop.md")];

function manifest(dir) {
  if (!fs.existsSync(dir)) return null;
  const out = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const abs = path.join(dir, name);
    out[name] = fs.lstatSync(abs).isFile()
      ? crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex")
      : "(not a file)";
  }
  return out;
}

function findUnder(root, re) {
  const hits = [];
  if (!fs.existsSync(root)) return hits;
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    const abs = path.join(root, e.name);
    if (re.test(e.name)) hits.push(abs);
    if (e.isDirectory()) hits.push(...findUnder(abs, re));
  }
  return hits;
}

const IN_FLIGHT = /\.journal\.json$/;
const OLD_DIR = /\.old$/;

function only(list, what) {
  assert.strictEqual(list.length, 1, `expected exactly one ${what}, found ${list.length}`);
  return list[0];
}

const archivedJournal = (root) =>
  only(findUnder(root, /\.json$/).filter((p) => !IN_FLIGHT.test(p)), "archived journal");

function crashedApply(s, crashAt) {
  api("applyPlan");
  const plan = { store: s.store, changes: standardChanges() };
  const opts = { apply: true, holdingRoot: s.holdingRoot, crashAt };
  const code =
    "const [m, p, o] = process.argv.slice(1);" +
    "require(m).__testonly__.applyPlan(JSON.parse(p), JSON.parse(o));" +
    "process.stdout.write('RETURNED');";
  const r = spawnSync(process.execPath, ["-e", code, MODULE_PATH, JSON.stringify(plan), JSON.stringify(opts)], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.ok(!r.error, `child did not run: ${r.error && r.error.message}`);
  assert.ok(!r.stdout.includes("RETURNED"), `the run returned instead of dying at ${crashAt}`);
  assert.notStrictEqual(r.status, 0, `the child exited 0 instead of dying at ${crashAt}`);
}

function runner() {
  let pass = 0;
  let fail = 0;
  return {
    test(name, fn) {
      try {
        fn();
        pass++;
        console.log(`  ok  ${name}`);
      } catch (e) {
        fail++;
        console.log(`FAIL  ${name}\n      ${String(e.message).split("\n")[0]}`);
      }
    },
    done() {
      console.log(`${pass} passed, ${fail} failed`);
      process.exitCode = fail || !pass ? 1 : 0;
    },
  };
}

module.exports = {
  MODULE_PATH,
  IN_FLIGHT,
  OLD_DIR,
  api,
  memoryFile,
  indexLine,
  scratch,
  standardStore,
  standardChanges,
  correct,
  remove,
  manifest,
  findUnder,
  only,
  archivedJournal,
  crashedApply,
  runner,
};
