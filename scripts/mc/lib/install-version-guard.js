const fs = require("fs");
const path = require("path");

function readJson(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) };
  } catch (e) {
    return { ok: false, missing: e.code === "ENOENT" };
  }
}

function parse(v) {
  if (typeof v !== "string") return null;
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function isOlderVersion(installed, copy) {
  const a = parse(installed);
  const b = parse(copy);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

function recordedVersion(target) {
  const sources = [
    [".claude/framework-installed.json", (j) => j && j.installedVersion],
    [".claude/manifest.json", (j) => j && j.mc && j.mc.version],
  ];
  for (const [file, pick] of sources) {
    const rec = readJson(path.join(target, ...file.split("/")));
    const nums = rec.ok ? parse(pick(rec.value)) : null;
    if (nums) return { version: nums.join("."), file };
  }
  return null;
}

function refusalLine(recorded) {
  return `This folder's install record (${recorded.file}) says Master Console ${recorded.version}. Updating an existing install with the installer is not supported yet; install into a fresh folder instead. Nothing was changed.`;
}

function olderInstallRefusal(target, copyVersion) {
  const recorded = recordedVersion(target);
  return recorded && isOlderVersion(recorded.version, copyVersion) ? refusalLine(recorded) : null;
}

module.exports = { parse, isOlderVersion, recordedVersion, refusalLine, olderInstallRefusal };
