"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { isDeepStrictEqual } = require("util");
const swapLib = require("./swap");

const CATALOG_JS = "scripts/dispatch/catalog.js";
const SCHEMA = "mc/catalog-models/v1";
const DATA_ROW_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const DATA_ROW_DISPLAY = /^[A-Za-z0-9][A-Za-z0-9 .()\-]{0,63}$/;
const DATA_ROW_EFFORT = /^(low|medium|high|xhigh|max|ultra)$/i;

const abs = (root, rel) => path.join(root, ...rel.split("/"));
const stripBom = (s) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

function scan(text) {
  let i = 0;
  const ws = () => {
    while (/\s/.test(text[i])) i++;
  };
  const str = () => {
    const start = i++;
    while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    i++;
    return JSON.parse(text.slice(start, i));
  };
  const value = () => {
    ws();
    const node = { start: i, children: [] };
    const open = text[i];
    if (open === "{" || open === "[") {
      node.type = open === "{" ? "object" : "array";
      const close = open === "{" ? "}" : "]";
      i++;
      ws();
      while (text[i] !== close) {
        const start = i;
        let key = null;
        if (node.type === "object") {
          key = str();
          ws();
          i++;
          if (node.children.some((c) => c.key === key)) throw new Error(`duplicate key "${key}" in the data file`);
        }
        const v = value();
        node.children.push({ key, start, end: v.end, value: v });
        ws();
        if (text[i] === ",") i++;
        ws();
      }
      i++;
    } else if (open === '"') {
      str();
    } else {
      while (i < text.length && !/[\s,\]}]/.test(text[i])) i++;
    }
    node.end = i;
    return node;
  };
  return value();
}

function format(v, indent, unit, eol) {
  if (Array.isArray(v) && v.every((x) => x === null || typeof x !== "object")) {
    return `[${v.map((x) => JSON.stringify(x)).join(", ")}]`;
  }
  if (v && typeof v === "object") {
    const inner = indent + unit;
    const isList = Array.isArray(v);
    const parts = isList
      ? v.map((x) => format(x, inner, unit, eol))
      : Object.keys(v).map((k) => `${JSON.stringify(k)}: ${format(v[k], inner, unit, eol)}`);
    const [a, b] = isList ? ["[", "]"] : ["{", "}"];
    return parts.length ? `${a}${eol}${inner}${parts.join(`,${eol}${inner}`)}${eol}${indent}${b}` : a + b;
  }
  return JSON.stringify(v);
}

function styleOf(text) {
  const m = text.match(/\n([ \t]+)\S/);
  return { eol: text.includes("\r\n") ? "\r\n" : "\n", unit: m ? m[1] : "  " };
}
const lineIndent = (text, pos) => text.slice(text.lastIndexOf("\n", pos - 1) + 1).match(/^[ \t]*/)[0];

function appendChild(text, node, key, v) {
  const { eol, unit } = styleOf(text);
  const prefix = key === null ? "" : `${JSON.stringify(key)}: `;
  const last = node.children[node.children.length - 1];
  if (last) {
    const ownLine = /\n[ \t]*$/.test(text.slice(0, last.start));
    const indent = lineIndent(text, last.start);
    const gap = ownLine ? eol + indent : " ";
    return text.slice(0, last.end) + "," + gap + prefix + format(v, indent, unit, eol) + text.slice(last.end);
  }
  const outer = lineIndent(text, node.start);
  const inner = outer + unit;
  return text.slice(0, node.start + 1) + eol + inner + prefix + format(v, inner, unit, eol) + eol + outer + text.slice(node.end - 1);
}

function removeChild(text, node, index) {
  const kids = node.children;
  if (kids.length === 1) return text.slice(0, node.start + 1) + text.slice(node.end - 1);
  if (index < kids.length - 1) return text.slice(0, kids[index].start) + text.slice(kids[index + 1].start);
  return text.slice(0, kids[index - 1].end) + text.slice(kids[index].end);
}

const member = (node, key) => node.children.find((c) => c.key === key);

function pushTo(text, listKey, item) {
  const top = scan(text);
  const m = member(top, listKey);
  if (!m) return appendChild(text, top, listKey, [item]);
  if (m.value.type !== "array") throw new Error(`"${listKey}" in the data file is not a list`);
  return appendChild(text, m.value, null, item);
}

function dropRows(text, match) {
  for (;;) {
    const m = member(scan(text), "models");
    if (!m) return text;
    const at = JSON.parse(text.slice(m.value.start, m.value.end)).findIndex(match);
    if (at < 0) return text;
    text = removeChild(text, m.value, at);
  }
}

function setDefault(text, provider, id) {
  const top = scan(text);
  const m = member(top, "defaults");
  if (!m) return appendChild(text, top, "defaults", { [provider]: id });
  if (m.value.type !== "object") throw new Error('"defaults" in the data file is not an object');
  const cur = member(m.value, provider);
  if (!cur) return appendChild(text, m.value, provider, id);
  return text.slice(0, cur.value.start) + JSON.stringify(id) + text.slice(cur.value.end);
}

function setDisplayName(text, index, name) {
  const row = member(scan(text), "models").value.children[index].value;
  const cur = member(row, "displayName").value;
  return text.slice(0, cur.start) + JSON.stringify(name) + text.slice(cur.end);
}

function readBytes(file) {
  try {
    return fs.readFileSync(file);
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
const sameBytes = (a, b) => (a === null || b === null ? a === b : a.equals(b));

function readData(root) {
  const file = abs(root, swapLib.CATALOG_ROWS);
  const bytes = readBytes(file);
  const text = bytes === null ? `{\n  "schema": "${SCHEMA}",\n  "models": []\n}\n` : bytes.toString("utf8");
  if (stripBom(text) !== text) {
    throw new Error(`${swapLib.CATALOG_ROWS} starts with a byte-order mark, so the catalog ignores all of it; save it without one first`);
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error(`${swapLib.CATALOG_ROWS} is not valid JSON (${e.message}); fix it first`);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error(`${swapLib.CATALOG_ROWS} is not a JSON object`);
  return { file, bytes, text, doc };
}

function writeReplacing(file, text) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { encoding: "utf8", flag: "wx" });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

const PLANNED_DATA_TEXT = Symbol.for("mc.catalog-edit.planned-data-text");

function loadCatalog(root, plannedText) {
  const file = path.resolve(abs(root, CATALOG_JS));
  if (!fs.existsSync(file)) throw new Error(`no ${CATALOG_JS} here; run from the repository root`);
  delete require.cache[require.resolve(file)];
  if (typeof plannedText === "string") globalThis[PLANNED_DATA_TEXT] = plannedText;
  try {
    return require(file);
  } finally {
    delete globalThis[PLANNED_DATA_TEXT];
  }
}

const BAD_ROLES = new Set(["__proto__", "constructor", "prototype"]);
const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function presetContexts(root, o) {
  let ids = [];
  try {
    ids = fs.readdirSync(o.presetsDir).filter((n) => /^[a-z0-9-]+\.json$/.test(n)).map((n) => n.slice(0, -5)).sort();
  } catch (_) {
  }
  return [
    { key: "", name: "the selected preset", o },
    ...ids.map((id) => ({ key: `preset ${id}, `, name: `preset ${id}`, o: { ...o, presetId: id } })),
    { key: "no preset, ", name: "no preset", o: { ...o, presetsDir: path.join(root, ".claude", "__no-presets__") } },
  ];
}

function resolveEveryRole(root, cat) {
  const req = (rel) => require(path.resolve(abs(root, rel)));
  const mr = req("scripts/dispatch/model-resolve.js");
  const ep = req("scripts/dispatch/effective-pin.js");
  const rr = req("scripts/dispatch/registry-roles.js");
  const { normalizeRole } = req("scripts/hooks/lib/role-aliases.js");
  const { dispatchTarget } = req("scripts/dispatch-agent.js");
  const o = mr.rootOpts({ projectRoot: root });
  let reg;
  try {
    reg = rr.loadRegistry(o.registryPath);
  } catch (e) {
    throw new Error(`cannot read the role registry (${e.message}), so it is not known where roles would run; fix it first`);
  }
  if (!reg || !isPlain(reg.roles)) throw new Error("the role registry has no roles object, so it is not known where roles would run; fix it first");
  const roles = reg.roles;
  const ids = Object.keys(roles).filter((r) => !r.startsWith("_") && !BAD_ROLES.has(r) && isPlain(roles[r]));
  const states = [
    ...mr.COMBOS.map((c) => [`cli, ${c.name} signed in`, mr.comboSignin(c), false]),
    ["cli, sign-in unknown", { state: "unknown", reason: "not recorded" }, false],
    ["cli, sign-in unknown, a call Gemini cannot take", { state: "unknown", reason: "not recorded" }, true],
  ];
  const strict = (role) => ep.effectiveProviderForRole(normalizeRole(role) || role, o);
  const routes = {};
  const choices = [];
  const accepted = (t) => isPlain(t) && typeof t.provider === "string" && typeof t.model === "string" && cat.validateTuple(t.provider, t.model, t.effort || null) === null;
  const contexts = presetContexts(root, o);
  const names = {};
  for (const role of ids) {
    routes[role] = {};
    for (const ctx of contexts) {
      names[ctx.key] = ctx.name;
      const at = {};
      for (const [name, signin, needsWorkspace] of states) {
        let t;
        try {
          t = dispatchTarget({ role, prompt: "", needsWorkspace, seams: { resolveOpts: ctx.o, signin, providerForRoleStrict: strict, loadRoles: () => roles } });
        } catch (_) {
          t = { ok: false };
        }
        at[name] = t.ok ? t.provider : "refused";
      }
      try {
        at["in-process"] = mr.resolveRole(role, { ...ctx.o, channel: "in-process" }).provider || "unresolved";
      } catch (_) {
        at["in-process"] = "unresolved";
      }
      let passes;
      try {
        passes = rr.passesOf(role, roles, ctx.o);
      } catch (_) {
        passes = [{ key: "all", blocked: true }];
      }
      for (const p of passes) {
        at[`review pass ${p.key}`] = p.blocked ? "blocked" : p.provider;
        if (ctx.key === "" && accepted(p)) choices.push({ where: `${role} review pass ${p.key}: ${p.provider}/${p.model}`, t: p });
      }
      routes[role][ctx.key] = at;
    }
    let pin = null;
    try {
      pin = ep.effectivePin(role, o);
    } catch (_) {
    }
    if (accepted(pin)) choices.push({ where: `${role} ${pin.source} pin: ${pin.provider}/${pin.model}`, t: pin });
  }
  let presetFiles = [];
  try {
    presetFiles = fs.readdirSync(o.presetsDir).filter((n) => n.endsWith(".json")).sort();
  } catch (_) {
  }
  for (const name of presetFiles) {
    let preset;
    try {
      preset = JSON.parse(fs.readFileSync(path.join(o.presetsDir, name), "utf8").replace(/^\uFEFF/, ""));
    } catch (_) {
      continue;
    }
    const chains = isPlain(preset) && isPlain(preset.chains) ? preset.chains : {};
    for (const role of Object.keys(chains)) {
      (Array.isArray(chains[role]) ? chains[role] : []).forEach((e, i) => {
        if (accepted(e)) choices.push({ where: `preset ${name.slice(0, -5)}: ${role}[${i}] ${e.provider}/${e.model}`, t: e });
      });
    }
  }
  return { routes, choices, names };
}

const claudeOnly = (at) => Object.values(at).every((v) => v === "claude");

function routingRefusal(root, data, p, o) {
  const label = o.id === undefined ? `${o.action} ${p.provider}` : `${o.action} ${p.provider}/${o.id}`;
  let now;
  let next;
  try {
    const before = loadCatalog(root, data.text);
    now = resolveEveryRole(root, before);
    const after = loadCatalog(root, p.text);
    next = { cat: after, ...resolveEveryRole(root, after) };
  } finally {
    delete require.cache[require.resolve(path.resolve(abs(root, CATALOG_JS)))];
  }
  const broken = now.choices.filter((c) => next.cat.validateTuple(c.t.provider, c.t.model, c.t.effort || null) !== null);
  if (broken.length) {
    const more = broken.length > 12 ? [`  ... and ${broken.length - 12} more`] : [];
    return refused(
      `cannot ${label}: ${broken.length} preset entr${broken.length === 1 ? "y or pin names" : "ies or pins name"} it, and the catalog would stop accepting ${broken.length === 1 ? "it" : "them"}; nothing written`,
      ...broken.slice(0, 12).map((c) => `  ${c.where}`),
      ...more,
      `first run: node scripts/models/models.js swap ${o.id} <new>, then change any place swap does not edit by hand`,
    );
  }
  const moved = [];
  const names = { ...now.names, ...next.names };
  for (const role of Object.keys({ ...now.routes, ...next.routes })) {
    const diffs = [];
    const under = [];
    let leavesClaude = false;
    for (const ctx of Object.keys({ ...(now.routes[role] || {}), ...(next.routes[role] || {}) })) {
      const a = (now.routes[role] || {})[ctx] || {};
      const b = (next.routes[role] || {})[ctx] || {};
      const here = Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]).map((k) => `${ctx}${k}: ${a[k] || "none"} -> ${b[k] || "none"}`);
      if (!here.length) continue;
      diffs.push(...here);
      under.push(names[ctx] || ctx);
      if (Object.keys(a).length && claudeOnly(a) && !claudeOnly(b)) leavesClaude = true;
    }
    if (!diffs.length) continue;
    const head = leavesClaude ? `${role} runs only on Claude now and would leave it` : role;
    moved.push(`  ${head}: ${diffs.slice(0, 3).join("; ")}${diffs.length > 3 ? `; and ${diffs.length - 3} more` : ""} (under ${under.join(", ")})`);
  }
  if (!moved.length) return null;
  const r = refused(
    `cannot ${label}: it would change which lab ${moved.length} role(s) run on; nothing written`,
    ...moved.slice(0, 12),
    ...(moved.length > 12 ? [`  ... and ${moved.length - 12} more`] : []),
    "a catalog edit never moves a role; change the role's pin or preset on purpose first (node scripts/dispatch.js set <role> ...)",
  );
  r.roles = moved.map((m) => m.trim().split(/[ :]/)[0]);
  return r;
}

const refused = (...lines) => ({ ok: false, refused: true, changed: false, lines });

const NUMBER_FIELDS = [
  ["context", "--context", true],
  ["maxOutput", "--max-output", true],
  ["inputPrice", "--input-price", false],
  ["outputPrice", "--output-price", false],
];

function buildRow(provider, id, fields) {
  const num = {};
  for (const [key, flag, whole] of NUMBER_FIELDS) {
    if (fields[key] === undefined) continue;
    const s = String(fields[key]).replace(/_/g, "");
    const n = Number(s);
    if (!/^\d+(\.\d+)?$/.test(s) || !Number.isFinite(n) || (whole && !Number.isInteger(n))) {
      return { error: `${flag} must be a non-negative ${whole ? "whole number" : "number"}: ${fields[key]}` };
    }
    num[key] = n;
  }
  if (provider === "antigravity" && fields.display === undefined) {
    return { error: "antigravity needs --display: the exact name `agy --model` accepts" };
  }
  const displayName = fields.display === undefined ? id : String(fields.display);
  if (!DATA_ROW_DISPLAY.test(displayName)) return { error: `bad display name (letters, digits, space, . ( ) - ; up to 64): ${displayName}` };
  const row = { provider, id, displayName };
  if (fields.effort !== undefined) {
    const efforts = String(fields.effort).split(",").map((e) => e.trim());
    const bad = efforts.find((e) => !DATA_ROW_EFFORT.test(e));
    if (bad !== undefined) return { error: `bad effort level "${bad}"; allowed: low, medium, high, xhigh, max, ultra` };
    row.effortLevels = efforts;
  }
  if (fields.apiId !== undefined) {
    if (!DATA_ROW_ID.test(String(fields.apiId))) return { error: `bad --api-id: ${fields.apiId}` };
    row.apiId = String(fields.apiId);
  }
  if (num.context !== undefined) row.contextTokens = num.context;
  if (num.maxOutput !== undefined) row.maxOutputTokens = num.maxOutput;
  const pricing = {};
  if (num.inputPrice !== undefined) pricing.inPerMTok = num.inputPrice;
  if (num.outputPrice !== undefined) pricing.outPerMTok = num.outputPrice;
  if (Object.keys(pricing).length) row.pricing = pricing;
  return { row };
}

function planNames(o, catalog, data, provider) {
  if (provider !== "antigravity") {
    return refused(`catalog names works only for antigravity, the one lab whose tool is sent a model's display name; nothing written`);
  }
  const find = require("./find");
  const served = (o.listServed || find.listServed)(provider, { root: o.root });
  if (!served || served.source !== "cli:agy models" || served.live !== true || served.partial !== false) {
    const got = served ? `source ${served.source}${served.note ? `: ${served.note}` : ""}` : "no answer";
    return refused(`\`agy models\` gave no complete live listing (${got}); nothing written`);
  }
  const spec = catalog.PROVIDERS[provider];
  const rows = Array.isArray(data.doc.models) ? data.doc.models : [];
  const changes = [];
  const kept = [];
  for (const m of find.renamedModels(served, spec, catalog)) {
    if (m.servedNames) {
      const both = m.servedNames.map((n) => JSON.stringify(n)).join(" and ");
      kept.push(`  ${m.id}: not applied: listed under more than one name (${both}); this needs a judgment, not this command`);
    } else if (!DATA_ROW_DISPLAY.test(m.servedName)) {
      kept.push(`  ${m.id}: not edited: the served name has characters or a length the catalog does not accept`);
    } else if (!m.versionOnly) {
      kept.push(`  ${m.id}: not applied: listed as ${JSON.stringify(m.servedName)}, which is not the catalog name without version numbers; this needs a judgment, not this command`);
    } else if (!spec.models.find((x) => x.id === m.id).fromDataFile) {
      kept.push(`  ${m.id}: not edited: hand-written in catalog.js`);
    } else {
      const index = rows.findIndex((r) => !!r && r.provider === provider && r.id === m.id && DATA_ROW_DISPLAY.test(r.displayName));
      changes.push({ ...m, index });
    }
  }
  if (!changes.length) {
    const said = `nothing to rename in ${swapLib.CATALOG_ROWS}; nothing written`;
    return { ok: true, unchanged: true, changed: false, lines: [...kept, said] };
  }
  let text = data.text;
  const models = [...rows];
  for (const c of changes) {
    text = setDisplayName(text, c.index, c.servedName);
    models[c.index] = { ...models[c.index], displayName: c.servedName };
  }
  return {
    ok: true,
    provider,
    text,
    expected: { ...data.doc, models },
    what: `rename ${changes.length} ${provider} display name(s) to the ones \`agy models\` lists`,
    details: [...changes.map((c) => `  ${c.id}: ${JSON.stringify(c.catalogName)} -> ${JSON.stringify(c.servedName)}`), ...kept],
    proof: (cat) => changes.every((c) => (cat.getModel(provider, c.id) || {}).agyModelName === c.servedName),
  };
}

function plan(o, catalog, data) {
  const { action, id } = o;
  const provider = catalog.normalizeProviderId(o.provider);
  if (!Object.prototype.hasOwnProperty.call(catalog.PROVIDERS, provider)) {
    return refused(`unknown provider: ${o.provider} (one of ${Object.keys(catalog.PROVIDERS).join(", ")})`);
  }
  if (action === "names") return planNames(o, catalog, data, provider);
  if (!DATA_ROW_ID.test(id)) return refused(`malformed model id: ${id} (lowercase letters, digits, . _ - ; up to 64)`);
  const spec = catalog.PROVIDERS[provider];
  const doc = data.doc;
  const rows = Array.isArray(doc.models) ? doc.models : [];
  const retired = Array.isArray(doc.retired) ? doc.retired : [];
  const mine = (r) => !!r && r.provider === provider && r.id === id;
  const entry = spec.models.find((m) => m.id === id);
  const has = (p) => catalog.PROVIDERS[p].models.find((m) => m.id === id || (m.aliases || []).includes(id));

  if (action === "add") {
    if (retired.some(mine)) return refused(`${provider}/${id} is marked retired; undo that retire to bring it back`);
    const taken = Object.keys(catalog.PROVIDERS).find(has);
    if (taken) return refused(`${id} is already in the catalog under ${taken}`);
    if (rows.some(mine)) return refused(`${swapLib.CATALOG_ROWS} already has a row for ${provider}/${id} that the catalog rejects; fix it by hand`);
    const built = buildRow(provider, id, o.fields || {});
    if (built.error) return refused(built.error);
    return {
      ok: true,
      provider,
      text: pushTo(data.text, "models", built.row),
      expected: { ...doc, models: [...rows, built.row] },
      what: `add ${provider}/${id}: ${JSON.stringify(built.row)}`,
      proof: (c) => !!c.getModel(provider, id),
    };
  }

  if (!entry) {
    const viaAlias = has(provider);
    if (viaAlias) return refused(`${id} is an alias of ${viaAlias.id}; name the model by that id`);
    return refused(`${id} is not in the ${provider} catalog${retired.some(mine) ? " (already retired)" : ""}`);
  }

  if (action === "default") {
    if (spec.defaultModel === id) return refused(`${id} is already the ${provider} default`);
    const defaults = doc.defaults && typeof doc.defaults === "object" ? doc.defaults : {};
    return {
      ok: true,
      provider,
      text: setDefault(data.text, provider, id),
      expected: { ...doc, defaults: { ...defaults, [provider]: id } },
      what: `move the ${provider} default: ${spec.defaultModel} -> ${id}`,
      note: "role pins and the other default_model settings do not move with it",
      proof: (c) => c.PROVIDERS[provider].defaultModel === id,
    };
  }

  const pins = swapLib.namedBy(o.root, provider, [id, ...(entry.aliases || [])]);
  const isDefault = spec.defaultModel === id;
  if (pins.length || isDefault) {
    const places = pins.map((p) => `  ${p.where}${p.swap ? "" : " (swap does not edit this file)"}`);
    if (isDefault) places.unshift(`  the ${provider} provider default in the catalog`);
    const next = [];
    if (pins.length) next.push(`first run: node scripts/models/models.js swap ${id} <new>`);
    if (pins.some((p) => !p.swap)) next.push("then change the places swap does not edit by hand");
    if (isDefault) next.push(`first run: node scripts/models/models.js catalog default ${provider} <other> --apply`);
    const more = places.length > 12 ? [`  ... and ${places.length - 12} more`] : [];
    const r = refused(`cannot retire ${id}: ${places.length} place(s) still name it`, ...places.slice(0, 12), ...more, ...next);
    r.where = places.map((p) => p.trim());
    return r;
  }
  let text = dropRows(data.text, mine);
  const expected = { ...doc };
  if (Array.isArray(doc.models)) expected.models = rows.filter((r) => !mine(r));
  const handWritten = !entry.fromDataFile;
  if (handWritten) {
    const mark = { provider, id };
    text = pushTo(text, "retired", mark);
    expected.retired = [...retired, mark];
  }
  return {
    ok: true,
    provider,
    text,
    expected,
    what: `retire ${provider}/${id}: ${handWritten ? "mark the built-in entry retired" : "remove its data row"}`,
    proof: (c) => !c.PROVIDERS[provider].models.some((m) => m.id === id),
  };
}

const LOCK = `${swapLib.CATALOG_ROWS}.lock`;

function ageText(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 120) return `${s} s`;
  if (s < 7200) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} days`;
}

function lockHeld(file) {
  let who = "";
  let since = null;
  try {
    const held = JSON.parse(fs.readFileSync(file, "utf8"));
    if (held && Number.isInteger(held.pid)) who = `pid ${held.pid}, `;
    if (held && typeof held.at === "string" && !Number.isNaN(Date.parse(held.at))) since = Date.parse(held.at);
  } catch (_) {
  }
  if (since === null) {
    try {
      since = fs.statSync(file).mtimeMs;
    } catch (_) {
      since = Date.now();
    }
  }
  return (
    `another catalog edit holds the lock ${LOCK} (${who}${ageText(Date.now() - since)} old); nothing written. ` +
    `Run the command again when it has finished; if no edit is running, delete ${LOCK} first`
  );
}

function takeLock(root) {
  const file = abs(root, LOCK);
  let fd;
  try {
    fd = fs.openSync(file, "wx");
  } catch (e) {
    return { error: e.code === "EEXIST" ? lockHeld(file) : `cannot create the lock ${LOCK} (${e.code || e.message}); nothing written` };
  }
  const stamp = `${JSON.stringify({ pid: process.pid, at: new Date().toISOString() })}\n`;
  try {
    fs.writeSync(fd, stamp);
  } catch (e) {
    fs.closeSync(fd);
    fs.rmSync(file, { force: true });
    return { error: `cannot write the lock ${LOCK} (${e.code || e.message}); nothing written` };
  }
  fs.closeSync(fd);
  return { file, stamp };
}

function releaseLock(held) {
  try {
    if (fs.readFileSync(held.file, "utf8") === held.stamp) fs.rmSync(held.file, { force: true });
  } catch (_) {
  }
}

function catalogEdit(o) {
  const root = path.resolve(o.root || process.cwd());
  if (!o.apply) return edit(o, root);
  const held = takeLock(root);
  if (held.error) return refused(held.error);
  try {
    return edit(o, root);
  } finally {
    releaseLock(held);
  }
}

function edit(o, root) {
  let data;
  let p;
  try {
    data = readData(root);
    p = plan({ ...o, root }, loadCatalog(root), data);
    if (!p.ok || p.unchanged) return p;
    if (!isDeepStrictEqual(JSON.parse(p.text), p.expected)) {
      return refused("the patched data file would not read back as intended; nothing written");
    }
    const moves = routingRefusal(root, data, p, o);
    if (moves) return moves;
  } catch (e) {
    return refused(e.message);
  }
  if (!o.apply) {
    const lines = [`plan: ${p.what}`, ...(p.details || [])];
    if (p.note) lines.push(`note: ${p.note}`);
    lines.push(`would patch ${swapLib.CATALOG_ROWS}; nothing written (add --apply)`);
    return { ok: true, dryRun: true, changed: false, lines };
  }

  const api = o.backup || require("../dispatch/backup");
  const target = o.id === undefined ? p.provider : `${p.provider}/${o.id}`;
  const taken = swapLib.takeBackup(root, api, [data.file], { summary: `${swapLib.KIND}: catalog ${o.action} ${target}` });
  if (taken.error) return refused(taken.error);
  const entry = taken.entry;
  let current;
  try {
    current = readBytes(data.file);
  } catch (e) {
    current = e;
  }
  if (current instanceof Error || !sameBytes(current, data.bytes)) {
    swapLib.closeBackup(api, entry.id, "rolled-back");
    return refused(
      current instanceof Error
        ? `cannot read ${swapLib.CATALOG_ROWS} again before writing (${current.message}); nothing written`
        : `${swapLib.CATALOG_ROWS} changed while this edit was being planned; nothing written, the other change is kept. Run the command again.`,
    );
  }
  try {
    fs.mkdirSync(path.dirname(data.file), { recursive: true });
    writeReplacing(data.file, p.text);
    if (!p.proof(loadCatalog(root))) throw new Error("the reloaded catalog does not show the change");
  } catch (e) {
    const back = swapLib.restoreFrom(root, api, entry.id);
    const notRestored = swapLib.refusedLines(back);
    if (!back.stopped) swapLib.closeBackup(api, entry.id, "rolled-back");
    const whole = notRestored.length === 0;
    const said = whole ? "undone" : back.stopped ? "not undone" : "only partly undone";
    return { ok: false, changed: !whole, undone: whole, backup: entry.id, lines: [`${said}: ${e.message}`, ...notRestored] };
  }
  const lines = [`done: ${p.what}`, ...(p.details || [])];
  if (p.note) lines.push(`note: ${p.note}`);
  lines.push(`backup ${entry.id}`, `undo: node scripts/models/models.js undo ${entry.id} --no-regen`);
  return { ok: true, changed: true, backup: entry.id, lines };
}

module.exports = { catalogEdit, loadCatalog, scan, DATA_ROW_ID, DATA_ROW_DISPLAY, DATA_ROW_EFFORT };
