"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const cHash = require("../mc/lib/content-hash");

const REPO = path.resolve(__dirname, "..", "..");
const APP_TEMPLATES = "_mc/templates/app-scaffold";

function tempRoot(tag) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `mc-${tag}-`)));
  process.on("exit", () => {
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch {
    }
  });
  return base;
}

function shippedTemplates(prefix) {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, ".claude", "framework-manifest.json"), "utf8"));
  return Object.values(manifest.assets)
    .flat()
    .map((a) => a.dest)
    .filter((dest) => dest.startsWith(`${prefix}/`));
}

function writeRecord(root, dests) {
  const assets = dests.map((dest) => {
    const hash = cHash.contentHash(path.join(root, ...dest.split("/")), { text: cHash.isTextAsset(dest) });
    return { id: dest, kind: "template", dest, owner: "framework", installedHash: hash, currentHashAtInstall: hash };
  });
  const installed_files = [...dests].sort();
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude", "framework-installed.json"), JSON.stringify({ installId: "scaffold-test-install", installed_files, generated: [], assets }, null, 2) + "\n");
}

let source = null;
function templateSource() {
  if (source) return source;
  const root = tempRoot("template-source");
  const dests = shippedTemplates(APP_TEMPLATES);
  for (const dest of dests) {
    const to = path.join(root, ...dest.split("/"));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(REPO, ...dest.split("/")), to);
  }
  writeRecord(root, dests);
  source = { root, recordRoot: root, srcDir: path.join(root, ...APP_TEMPLATES.split("/")) };
  return source;
}

let copy = null;
function checkout() {
  if (copy) return copy;
  const root = path.join(tempRoot("checkout-copy"), "master-console");
  const notTests = (from) => !/\.test\.js$/.test(from);
  for (const dir of ["scripts", "_mc"]) fs.cpSync(path.join(REPO, dir), path.join(root, dir), { recursive: true, filter: notTests });
  for (const file of [".claude/paths.json", ".claude/framework-manifest.json", "version.json"]) {
    const from = path.join(REPO, ...file.split("/"));
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(path.dirname(path.join(root, ...file.split("/"))), { recursive: true });
    fs.copyFileSync(from, path.join(root, ...file.split("/")));
  }
  writeRecord(root, shippedTemplates("_mc/templates"));
  copy = root;
  return copy;
}

module.exports = { templateSource, checkout };
