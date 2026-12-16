"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const gate = require("./lib/install-preexisting");

const ROOT = path.resolve(__dirname, "..", "..");
const SETUP = path.join(ROOT, "scripts", "mc-setup.js");
const SKIP = fs.existsSync(SETUP) ? false : "scripts/mc-setup.js is not here (the installer is not part of a product)";
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const LINK_REFUSING_WRITER_FOLDERS = [
  ".claude/agents/president/_system/oneshot/retros",
  ".claude/content",
  ".claude/dreams",
  ".claude/plans",
  ".claude/portfolio",
  "_docs",
  "_reports",
  "_requirements",
  "patterns",
  "runtime",
  "tests/regression",
];

const WRITTEN_FILE_KEYS = [
  "eventsFile",
  "learningsFile",
  "manifest",
  "modelSigninCache",
  "providerTierConfig",
  "roadmap",
  "settings",
  "settingsLocal",
  "store",
  "systemsFile",
  "tracesFile",
];
const READ_ONLY_FILE_KEYS = [];

function sources() {
  const lib = fs
    .readdirSync(path.join(ROOT, "scripts", "mc", "lib"))
    .filter((f) => f.endsWith(".js") && !/\.(test|fixture)\.js$/.test(f))
    .map((f) => `scripts/mc/lib/${f}`);
  return [
    "scripts/mc-setup.js",
    "scripts/dispatch/signin.js",
    "scripts/dispatch/backup.js",
    "scripts/mc/scaffold-core.js",
    "scripts/mc/update.js",
    ...lib,
  ];
}

function namedFileKeys(registry) {
  const named = new Set();
  for (const rel of sources()) {
    const text = read(rel);
    const literals = new Set();
    for (const run of text.matchAll(/(["'`])[^"'`\n]*\1(?:\s*,\s*(["'`])[^"'`\n]*\2)*/g)) {
      const parts = [...run[0].matchAll(/(["'`])([^"'`\n]*)\1/g)].map((m) => m[2]);
      for (const p of [parts.join("/"), ...parts]) literals.add(p);
    }
    for (const [key, entry] of Object.entries(registry)) {
      if (entry.kind === "dir") continue;
      if (literals.has(entry.path) || new RegExp(`\\b(PATHS|pj|raw)\\.${key}\\b`).test(text)) named.add(key);
    }
  }
  return [...named].sort();
}

function lookedAt() {
  const out = new Set();
  const manifest = gate.readShipManifest(ROOT);
  for (const rel of gate.gateRels(ROOT, manifest)) {
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) out.add(parts.slice(0, i).join("/"));
  }
  return out;
}

const BASE_FOLDERS = [
  ".claude/runtime",
  ".claude/runtime/dispatch-backups",
  ".claude/agents/.system/dispatch-backups",
  ".mc",
  ".mc/transactions",
  ".claude/project",
];

test("the folders Master Console keeps its state in are looked at themselves", { skip: SKIP }, () => {
  const looked = lookedAt();
  const missing = [...new Set([...BASE_FOLDERS, ...(gate.OWN_WRITE_FOLDERS || [])])].filter((f) => !looked.has(f));
  assert.deepStrictEqual(missing, []);
});

test("every folder a registry key has them write into is listed, or holds installed files", { skip: SKIP }, () => {
  const registry = JSON.parse(read("framework/paths.registry.json")).paths;
  const own = gate.OWN_WRITE_FOLDERS || [];
  const looked = lookedAt();
  const covered = (folder) =>
    folder === "." ||
    looked.has(folder) ||
    [...own, ...LINK_REFUSING_WRITER_FOLDERS].some((o) => folder === o || folder.startsWith(`${o}/`));

  const unsorted = namedFileKeys(registry).filter((k) => !WRITTEN_FILE_KEYS.includes(k) && !READ_ONLY_FILE_KEYS.includes(k));
  assert.deepStrictEqual(unsorted, [], "say whether each of these is written or only read");

  const unlisted = [];
  for (const [key, entry] of Object.entries(registry)) {
    const isDir = entry.kind === "dir";
    if (!isDir && !WRITTEN_FILE_KEYS.includes(key)) continue;
    const folder = isDir ? entry.path : path.posix.dirname(entry.path);
    if (!covered(folder)) unlisted.push(`${key}: ${entry.path}`);
  }
  assert.deepStrictEqual(unlisted, [], "add the folder to OWN_WRITE_FOLDERS in scripts/mc/lib/install-preexisting.js");
});

test("the person's own document and test folders are not on the stop list", { skip: SKIP }, () => {
  assert.deepStrictEqual(LINK_REFUSING_WRITER_FOLDERS.filter((f) => (gate.OWN_WRITE_FOLDERS || []).includes(f)), []);
});

const NOTES_NAME_THE_FOLDERS_SINCE = "2.7.3";
const RECORDS_SENTENCE =
  /stops when a link sits at or inside one of the folders where Master Console keeps its own records: ([^\n]*?)\. That includes a link you made there yourself\./;
const olderThan = (a, b) => {
  const [x, y] = [a, b].map((v) => String(v).split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};
const namedIn = (list) => [...list.matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort();

test("the release notes name the same folders as the stop list", { skip: SKIP }, (t) => {
  const version = JSON.parse(read("package.json")).version;
  if (olderThan(version, NOTES_NAME_THE_FOLDERS_SINCE)) {
    t.skip(`the notes that name these folders are written at release; this tree is ${version}, before ${NOTES_NAME_THE_FOLDERS_SINCE}`);
    return;
  }
  const own = gate.OWN_WRITE_FOLDERS || [];
  const outer = own.filter((f) => !own.some((o) => f.startsWith(`${o}/`))).sort();
  t.diagnostic(`stop list, outer folders: ${JSON.stringify(outer)}`);

  const changelog = read("CHANGELOG.md").replace(/\r\n/g, "\n");
  const newest = RECORDS_SENTENCE.exec(changelog);
  assert.ok(newest, "CHANGELOG.md does not say which folders stop an install or an update when a link sits in them");
  t.diagnostic(`CHANGELOG.md, newest sentence: ${JSON.stringify(namedIn(newest[1]))}`);
  assert.deepStrictEqual(namedIn(newest[1]), outer, "CHANGELOG.md names other folders than the stop list: name them again in this release's notes");

  const capsule = `framework/releases/${version}/changelog.md`;
  if (fs.existsSync(path.join(ROOT, capsule))) {
    const all = [...read(capsule).replace(/\r\n/g, "\n").matchAll(new RegExp(RECORDS_SENTENCE.source, "g"))];
    for (const m of all) {
      t.diagnostic(`${capsule}: ${JSON.stringify(namedIn(m[1]))}`);
      assert.deepStrictEqual(namedIn(m[1]), outer, `${capsule} names other folders than the stop list`);
    }
  }
});

const JUNCTION_SKIP = SKIP || (process.platform === "win32" ? false : "needs Windows junctions");

for (const rel of LINK_REFUSING_WRITER_FOLDERS) {
  test(`${rel} as a junction to an outside folder: the install exits 0 and writes nothing there`, { skip: JUNCTION_SKIP, timeout: 600000 }, (t) => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mc-own-")));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const home = path.join(base, "home");
    const roaming = path.join(home, "AppData", "Roaming");
    const local = path.join(home, "AppData", "Local");
    const proj = path.join(base, "proj");
    const outside = path.join(base, "outside");
    for (const d of [roaming, local, proj, outside]) fs.mkdirSync(d, { recursive: true });
    const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: roaming, LOCALAPPDATA: local, TMP: base, TEMP: base, TMPDIR: base, NO_COLOR: "1" };
    delete env.CLAUDE_PROJECT_DIR;
    spawnSync("git", ["init", "-q"], { cwd: proj, env, windowsHide: true });
    const at = path.join(proj, ...rel.split("/"));
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(outside, at, "junction");

    const r = spawnSync(process.execPath, [SETUP, proj, "--yes"], { cwd: base, env, encoding: "utf8", timeout: 300000, windowsHide: true, maxBuffer: 1 << 26 });
    const listing = fs.readdirSync(outside, { recursive: true }).map(String).sort();
    t.diagnostic(`${rel}: exit ${r.status}, outside folder: ${JSON.stringify(listing)}`);
    assert.strictEqual(r.status, 0, `exit ${r.status}\n${(r.stdout + r.stderr).slice(-800)}`);
    assert.deepStrictEqual(listing, [], "written through the link");
  });
}
