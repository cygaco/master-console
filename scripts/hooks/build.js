#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execHookEntry } = require("./lib/hook-entry");

const ROOT = path.resolve(__dirname, "..", "..");
const REGISTRY_FILE = path.join(ROOT, "framework", "hooks.registry.json");
const CHECK_MODE = process.argv.includes("--check");

const OUT_HOOK_MANIFEST = path.join(
  ROOT,
  "scripts",
  "hooks",
  "hook-manifest.json",
);
const OUT_SETTINGS = path.join(ROOT, ".claude", "settings.json");
const EXIT_LEFT_AS_IS = 3;

function readRegistry() {
  const raw = fs.readFileSync(REGISTRY_FILE, "utf8");
  const reg = JSON.parse(raw);
  if (reg.$schema !== "mc/hooks-registry/v1") {
    throw new Error(`Unexpected registry $schema: ${reg.$schema}`);
  }
  return reg;
}

function buildHookManifest(registry) {
  const hooks = {};
  for (const h of registry.hooks) {
    if (
      h.enabled === false &&
      (!h.registrations || h.registrations.length === 0)
    ) {
      continue;
    }
    const basename = path.basename(h.script);
    hooks[basename] = {
      script: h.script,
      events: (h.registrations || []).map((r) => ({
        hookEvent: r.event,
        matcher: r.matcher || "",
      })),
      failMode: h.failMode,
      blocks: h.blocks || [],
      testFixtures: h.testFixtures || [],
      owner: h.owner,
      fixturesRequired: !!h.fixturesRequired,
      enabled: h.enabled !== false,
    };
    const extra = handlerFields(h);
    if (Object.keys(extra).length) hooks[basename].handler = extra;
  }
  let updatedAt = null;
  try {
    updatedAt =
      "sha256:" +
      crypto
        .createHash("sha256")
        .update(fs.readFileSync(REGISTRY_FILE))
        .digest("hex")
        .slice(0, 16);
  } catch {
  }
  return {
    $schema: "mc/hook-manifest/v1",
    generatedFrom: "framework/hooks.registry.json",
    updatedAt,
    hooks,
  };
}

const HANDLER_FIELDS = {
  timeout: (v) => Number.isInteger(v) && v > 0,
  onFailure: (v) => v === "block" || v === "allow",
};

function handlerFields(h) {
  if (h.handler === undefined) return {};
  if (!h.handler || typeof h.handler !== "object" || Array.isArray(h.handler)) {
    throw new Error(`registry hook ${h.id}: "handler" must be an object`);
  }
  const out = {};
  for (const [k, v] of Object.entries(h.handler)) {
    if (!HANDLER_FIELDS[k]) throw new Error(`registry hook ${h.id}: unknown handler field "${k}"`);
    if (!HANDLER_FIELDS[k](v)) throw new Error(`registry hook ${h.id}: bad value for handler field "${k}"`);
    out[k] = v;
  }
  return out;
}

function buildSettingsHooks(registry) {
  const byEvent = {};
  for (const h of registry.hooks) {
    if (h.enabled === false) continue;
    const extra = handlerFields(h);
    for (const reg of h.registrations || []) {
      const event = reg.event;
      const matcher = reg.matcher || "";
      byEvent[event] = byEvent[event] || {};
      byEvent[event][matcher] = byEvent[event][matcher] || [];
      byEvent[event][matcher].push(execHookEntry(h.script, extra));
    }
  }
  const out = {};
  for (const [event, byMatcher] of Object.entries(byEvent)) {
    out[event] = Object.entries(byMatcher).map(([matcher, hooks]) => {
      const block = { hooks };
      if (matcher) block.matcher = matcher;
      else block.matcher = "";
      return block;
    });
  }
  return out;
}

function leftAsIs(why) {
  const err = new Error(`.claude/settings.json ${why}; left as it is, the hooks in it were not updated`);
  err.exitCode = EXIT_LEFT_AS_IS;
  return err;
}

function parseErrorText(err) {
  return err.message
    .replace(/, (\.\.\.)?".*"(\.\.\.)? is not valid JSON$/s, "")
    .replace(/[\u0000-\u001f]+/g, " ");
}

function readSettings(file) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw err;
  }
  const { decodeUtf8Strict } = require("../mc/lib/merge-local");
  const text = decodeUtf8Strict(bytes);
  if (text === null) throw leftAsIs("is not UTF-8 text");
  let value;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (err) {
    throw leftAsIs(`is not valid JSON (${parseErrorText(err)})`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw leftAsIs("is not valid JSON (it does not hold an object)");
  }
  return value;
}

function linkRefusal(file) {
  let outsideRoot;
  try {
    ({ outsideRoot } = require("../mc/transaction"));
  } catch {
  }
  if (typeof outsideRoot !== "function") {
    return "is not known to be inside the project (the link check, scripts/mc/transaction.js, could not be loaded)";
  }
  const found = outsideRoot(ROOT, file);
  if (!found) return null;
  if (found.includes("resolves outside the project")) return "is not inside the project (it leads out through a link)";
  if (found.includes("does not resolve")) return "is not known to be inside the project (it goes through a link that does not resolve)";
  return "is not known to be inside the project (it cannot be checked)";
}

function writeIfChanged(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let prior = "";
  try {
    prior = fs.readFileSync(file, "utf8");
  } catch {
  }
  if (prior === content) return { changed: false, file };
  if (CHECK_MODE) {
    return { changed: true, file, stale: true };
  }
  fs.writeFileSync(file, content);
  return { changed: true, file };
}

function fmtJson(obj) {
  return JSON.stringify(obj, null, 2) + "\n";
}

function keysSorted(v) {
  if (Array.isArray(v)) return v.map(keysSorted);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, keysSorted(v[k])]));
  }
  return v;
}

function registeredHooks(hooks) {
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return null;
  const lines = [];
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) return null;
    for (const group of groups) {
      if (!group || typeof group !== "object" || Array.isArray(group)) return null;
      if (Object.keys(group).some((k) => k !== "hooks" && k !== "matcher")) return null;
      if (!Array.isArray(group.hooks)) return null;
      if (group.matcher !== undefined && typeof group.matcher !== "string") return null;
      const matcher = group.matcher === undefined || group.matcher === "*" ? "" : group.matcher;
      for (const handler of group.hooks) {
        if (!handler || typeof handler !== "object" || Array.isArray(handler)) return null;
        lines.push(JSON.stringify([event, matcher, keysSorted(handler)]));
      }
    }
  }
  return lines.sort();
}

function sameRegisteredHooks(a, b) {
  let x;
  let y;
  try {
    x = registeredHooks(a);
    y = registeredHooks(b);
  } catch {
    return false;
  }
  return !!x && !!y && x.length === y.length && x.every((line, i) => line === y[i]);
}

function main() {
  const registry = readRegistry();

  const settingsRefused = CHECK_MODE ? null : linkRefusal(OUT_SETTINGS);
  const manifestRefused = CHECK_MODE ? null : linkRefusal(OUT_HOOK_MANIFEST);
  if (settingsRefused && settingsRefused.includes("could not be loaded")) throw leftAsIs(settingsRefused);

  const existing = settingsRefused ? null : readSettings(OUT_SETTINGS);

  const manifest = buildHookManifest(registry);
  const manifestRes = manifestRefused ? null : writeIfChanged(OUT_HOOK_MANIFEST, fmtJson(manifest));

  if (settingsRefused) {
    const also = manifestRefused ? `; scripts/hooks/hook-manifest.json ${manifestRefused} and was not written` : "";
    const err = leftAsIs(settingsRefused);
    err.message += also;
    throw err;
  }

  const merged = { ...existing, hooks: buildSettingsHooks(registry) };
  let settingsRes = writeIfChanged(OUT_SETTINGS, fmtJson(merged));
  if (CHECK_MODE && settingsRes.stale && sameRegisteredHooks(existing.hooks, merged.hooks)) {
    settingsRes = { changed: false, file: OUT_SETTINGS, otherForm: true };
  }
  const results = [manifestRes, settingsRes].filter(Boolean);

  console.log(`\nscripts/hooks/build.js — registry v${registry.version}`);
  for (const r of results) {
    const rel = path.relative(ROOT, r.file).replace(/\\/g, "/");
    if (CHECK_MODE) {
      const note = r.otherForm ? " (the same hooks; the text is not the hook build's own)" : "";
      console.log(`  ${r.stale ? "STALE" : "ok   "}  ${rel}${note}`);
    } else if (r.changed) {
      console.log(`  wrote  ${rel}`);
    } else {
      console.log(`  ok     ${rel}`);
    }
  }

  if (manifestRefused) {
    throw new Error(`scripts/hooks/hook-manifest.json ${manifestRefused}; it was not written`);
  }

  if (CHECK_MODE && results.some((r) => r.stale)) {
    console.error(`\nHook artifacts stale. Run: node scripts/hooks/build.js`);
    process.exit(1);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error(`hooks/build: ${e.message}`);
    process.exit(e.exitCode || 2);
  }
}

module.exports = { buildHookManifest, buildSettingsHooks };
