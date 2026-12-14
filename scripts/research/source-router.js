#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");

const REGISTRY = path.resolve(__dirname, "..", "..", "_knowledge", "research-methods", "registry.json");
const STATUSES = ["idea", "used", "proved", "dropped"];
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const MAX_BYTES = 64 * 1024;
const USAGE = "usage: node scripts/research/source-router.js --archetype <type> [--mix <a,b>] [--yield <file>]";
const FLAGS = {
  github: "--repo <owner/name>",
  discourse: "--site <host>",
  rss: "--feed <url>",
  inbox: "--inbox <folder>",
};

class Refused extends Error {}
const refuse = (message) => {
  throw new Refused(message);
};

const loadRegistry = () => JSON.parse(fs.readFileSync(REGISTRY, "utf8"));

function typesFor(archetype, mix, registry) {
  const all = Object.keys(registry.archetypes);
  const single = all.filter((t) => t !== "hybrid");
  if (!all.includes(archetype)) refuse(`unknown project type; use one of ${all.join(", ")}`);
  if (archetype !== "hybrid") {
    if (mix !== undefined) refuse("--mix goes with --archetype hybrid only");
    return [archetype];
  }
  const names = typeof mix === "string" ? mix.split(",") : [];
  if (names.length !== 2 || names[0] === names[1] || !names.every((n) => single.includes(n))) {
    refuse(`hybrid needs --mix with two different types from ${single.join(", ")}`);
  }
  return names;
}

const closed = (value, keys, what) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) refuse(`yield file: ${what} must be an object`);
  if (Object.keys(value).sort().join() !== [...keys].sort().join()) refuse(`yield file: ${what} must have exactly the keys ${keys.join(", ")}`);
};
const text = (value, what) => {
  if (typeof value !== "string" || !value.trim() || [...value].length > 160 || HIDDEN.test(value)) {
    refuse(`yield file: ${what} must be one line of 1 to 160 characters`);
  }
};
const realDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
};

function checkYield(data, registry) {
  const known = new Set(registry.methods.map((m) => m.id));
  closed(data, ["name", "methods"], "the top level");
  text(data.name, "name");
  if (!Array.isArray(data.methods) || data.methods.length > 100) refuse("yield file: methods must be a list of at most 100");
  const seen = new Set();
  data.methods.forEach((entry, i) => {
    closed(entry, ["method", "status", "what_it_gave_us"], `method ${i + 1}`);
    if (!known.has(entry.method)) refuse(`yield file: method ${i + 1} is not a method in the registry`);
    if (seen.has(entry.method)) refuse(`yield file: method ${i + 1} is listed twice`);
    seen.add(entry.method);
    if (!STATUSES.includes(entry.status)) refuse(`yield file: method ${i + 1} status must be one of ${STATUSES.join(", ")}`);
    if (!Array.isArray(entry.what_it_gave_us) || entry.what_it_gave_us.length > 50) refuse(`yield file: method ${i + 1} what_it_gave_us must be a list of at most 50`);
    entry.what_it_gave_us.forEach((item) => {
      closed(item, ["date", "note"], `a note of method ${i + 1}`);
      if (!realDate(item.date)) refuse(`yield file: method ${i + 1} has a date that is not a real YYYY-MM-DD`);
      text(item.note, `method ${i + 1} note`);
    });
  });
  return data;
}

function readYield(file, registry) {
  let data;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) refuse("yield file: must be a regular file of at most 64 KiB");
    data = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\ufeff/, ""));
  } catch (e) {
    if (e instanceof Refused) throw e;
    refuse(`yield file: cannot be read as JSON (${e.code || "not valid JSON"})`);
  }
  return checkYield(data, registry);
}

function collectorCommand(adapters) {
  if (!adapters.length) return "";
  const extra = adapters.map((a) => FLAGS[a]).filter(Boolean);
  return [`node scripts/collect-sources.mjs --run <run-folder> --source ${adapters.join(",")} --topic "<words>" --query "<words>"`, ...extra].join(" ");
}

function route({ archetype, mix, yieldData } = {}, registry = loadRegistry()) {
  const types = typesFor(archetype, mix, registry);
  const cards = new Map(registry.methods.map((m) => [m.id, m]));
  const own = new Map(yieldData === undefined ? [] : checkYield(yieldData, registry).methods.map((e) => [e.method, e]));
  const lists = types.map((t) => registry.archetypes[t].methods);
  const picked = new Map();
  for (let rank = 0; rank < Math.max(...lists.map((l) => l.length)); rank++) {
    lists.forEach((list, i) => {
      const entry = list[rank];
      if (!entry) return;
      if (!picked.has(entry.method)) picked.set(entry.method, []);
      picked.get(entry.method).push({ type: types[i], status: entry.status, notes: entry.what_it_gave_us });
    });
  }
  for (const id of own.keys()) if (!picked.has(id)) picked.set(id, []);
  const sources = [...picked].map(([method, shipped]) => {
    const { name, collector } = cards.get(method);
    return { method, name, collector, shipped, project: own.get(method) || null, listed: shipped.length > 0 };
  });
  const adapters = [...new Set(sources.filter((s) => s.listed && s.collector !== "session" && s.project?.status !== "dropped").map((s) => s.collector))];
  return { types, sources, adapters, collectorLine: collectorCommand(adapters) };
}

function format(plan) {
  const status = (s) => {
    if (!s.listed) return "not in this type's list";
    const distinct = [...new Set(s.shipped.map((e) => e.status))];
    return distinct.length === 1 ? distinct[0] : s.shipped.map((e) => `${e.type}: ${e.status}`).join(", ");
  };
  const lines = [`Sources for ${plan.types.join(" + ")}, highest expected signal first:`, ""];
  plan.sources.forEach((s, i) => {
    const mine = s.project ? `; this project: ${s.project.status}` : "";
    lines.push(`${i + 1}. ${s.method} (${s.name}) | collector: ${s.collector} | shipped: ${status(s)}${mine}`);
    for (const e of s.shipped) for (const n of e.notes) lines.push(`   shipped note ${n.date}: ${n.note}`);
    for (const n of s.project ? s.project.what_it_gave_us : []) lines.push(`   project note ${n.date}: ${n.note}`);
  });
  const session = plan.sources.filter((s) => s.listed && s.collector === "session").map((s) => s.method);
  if (session.length) lines.push("", `Read these in the session, the collector has no adapter for them: ${session.join(", ")}`);
  if (plan.collectorLine) {
    lines.push("", "Collector command (fill in each <...>; take out a source and its flag if you have no value for it):", "", plan.collectorLine);
    if (plan.adapters.includes("search")) lines.push("", "search runs only when BRAVE_SEARCH_API_KEY is set; the search service may bill the key's owner.");
  }
  return lines;
}

function main(args) {
  const options = {};
  const names = { "--archetype": "archetype", "--mix": "mix", "--yield": "file" };
  try {
    for (let i = 0; i < args.length; i += 2) {
      const key = Object.hasOwn(names, args[i]) ? names[args[i]] : undefined;
      if (!key || options[key] !== undefined || args[i + 1] === undefined || args[i + 1].startsWith("--")) refuse(USAGE);
      options[key] = args[i + 1];
    }
    if (options.archetype === undefined) refuse(USAGE);
    const registry = loadRegistry();
    const yieldData = options.file === undefined ? undefined : readYield(options.file, registry);
    console.log(format(route({ archetype: options.archetype, mix: options.mix, yieldData }, registry)).join("\n"));
    return 0;
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    console.error(e.message);
    return 2;
  }
}

module.exports = { route };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
