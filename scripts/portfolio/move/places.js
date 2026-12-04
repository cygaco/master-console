"use strict";
const fs = require("fs");
const path = require("path");
const { MoveRefusal, fwd, key } = require("./paths");

function codexHomes(env, homedir) {
  const homes = [env.CODEX_HOME || path.join(homedir, ".codex")];
  try {
    const { resolveCodexHome } = require("../../dispatch/safe-spawn");
    const r = resolveCodexHome(homedir);
    if (r && r.path) homes.push(r.path);
  } catch (e) { }
  return homes;
}

function resolvePlaces({ flags = {}, env = process.env, homedir } = {}) {
  const home = homedir || require("os").homedir();
  const registryPath = flags.registryPath || env.MC_PORTFOLIO_REGISTRY
    ? path.resolve(flags.registryPath || env.MC_PORTFOLIO_REGISTRY)
    : require("../registry").registryPath();
  const claudeDir = path.resolve(flags.claudeDir || env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"));
  const claudeJson = path.resolve(
    flags.claudeJson || (env.CLAUDE_CONFIG_DIR ? path.join(env.CLAUDE_CONFIG_DIR, ".claude.json") : path.join(home, ".claude.json"))
  );
  const seen = new Set();
  const codexConfigs = [];
  const extra = flags.codexConfig ? [].concat(flags.codexConfig).map((f) => path.resolve(f)) : null;
  for (const f of extra || codexHomes(env, home).map((h) => path.join(path.resolve(h), "config.toml"))) {
    if (seen.has(key(f))) continue;
    seen.add(key(f));
    codexConfigs.push(f);
  }
  const recordsDir = path.resolve(flags.records || path.join(path.dirname(registryPath), "move-records"));
  return { registryPath, recordsDir, claudeDir, claudeJson, codexConfigs };
}

function registryEntries(registry) {
  if (!registry) return [];
  try {
    const doc = registry.load({ log: false });
    return Object.entries((doc && doc.products) || {}).map(([slug, entry]) => ({ slug, entry }));
  } catch (e) {
    return [];
  }
}

function resolveProject(arg, { registry } = {}) {
  if (!arg || typeof arg !== "string") throw new MoveRefusal("Say which project to move: a registered name or a folder.");
  const entries = registryEntries(registry);
  const bySlug = entries.find((e) => e.slug === arg);
  if (bySlug) {
    const from = fwd(bySlug.entry.repo_path);
    return { from, slug: bySlug.slug };
  }
  const looksLikePath = /[\\/]/.test(arg) || /^[A-Za-z]:/.test(arg) || arg.startsWith(".");
  if (!looksLikePath) throw new MoveRefusal(`"${arg}" is not a registered project and not a folder.`);
  const from = fwd(arg);
  let isDir = false;
  try { isDir = fs.statSync(from).isDirectory(); } catch (e) { }
  if (!isDir) throw new MoveRefusal("That folder does not exist.");
  const hit = entries.find((e) => key(e.entry.repo_path) === key(from));
  return { from, slug: hit ? hit.slug : null };
}

module.exports = { resolvePlaces, resolveProject, registryEntries };
