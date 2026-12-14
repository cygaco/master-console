#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { validate } = require("../lib/schema-check");
const SCHEMA = require("./transformation-map.schema.json");
const SCHEMA_V2 = { $ref: "#/definitions/map_v2", definitions: SCHEMA.definitions };

const MAP = "transformation-map.json";
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const MAX_BYTES = 4 * 1024 * 1024;
const CONTACT = [
  [/@[\p{L}\p{N}_]/u, "an @handle"],
  [/[^\s@]+@[^\s@]+\.[^\s@]+/u, "an email address"],
  [/\/\/|www\./i, "a link"],
  [/[\[\]<>`]/u, "markup"],
  [/\p{Nd}(?:[^\p{L}\p{Nd}]*\p{Nd}){6}/u, "a phone-shaped number"],
];
const ALLOWED = /^[\p{L}\p{M}\p{Nd} .,;:'"\-()?!%’‘“”–—]*$/u;
const DOMAIN = /[\p{L}\p{M}\p{N}]\.[\p{L}\p{M}\p{N}]/u;
const fiveWordRuns = (s) => {
  const words = s.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{Nd}]+/gu) || [];
  return words.slice(4).map((_, i) => words.slice(i, i + 5).join(" "));
};
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const obj = (v) => (isObject(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : []);
const SLUG = /^[a-z0-9-]{1,40}$/;
const CHANNEL = /^[a-z0-9_-]{1,40}$/;
const CLAIMS_A_CHECK = /(?<![\p{L}\p{N}])verified(?![\p{L}\p{N}])/iu;
const HOOK = /^If (?:you['’‘]re|you are) tired of (?=\S)(.+), this is for you\.$/u;
const SECOND_YOU = /\byou\s*['’‘]\s*re\b|\byou\s+are\b/i;
const TIERS = ["1_opinion", "2_workaround", "3_paid_churn"];
const TIER_FIELD = new Map([["1_opinion", "mom_test_t1_count"], ["2_workaround", "mom_test_t2_count"], ["3_paid_churn", "mom_test_t3_count"]]);
const COMPUTED = ["read", "with_quotes", "no_quote", "mom_test_t3_count", "mom_test_t2_count", "mom_test_t1_count"];
const DECLARED = ["project_type", "verification_status", "mom_test_tier", "rating_bucket", "same_account", "who_role", "sampling_group"];
const STATUS_LABEL = "declared by the run, not checked";
const STATUS_PRINTED = /verification_status|original_read|archive_read|screenshot_read|search_snippet|operator_note/;
const DECLARED_SHOWN = DECLARED.map((field) => (field === "verification_status" ? `${field} (${STATUS_LABEL})` : field));
const URL_OPTIONAL = ["screenshot_read", "operator_note"];
const BLANK = "______";
const squash = (s) => s.replace(/\s+/g, " ").trim();
const printable = (s) => s.replace(new RegExp(HIDDEN, "gu"), "?").slice(0, 300);

function readMap(folder) {
  const file = path.join(folder, MAP);
  let buffer;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) return { problem: "the map file is not a regular file" };
    if (stat.size > MAX_BYTES) return { problem: "the map file is larger than 4 MiB" };
    if (stat.nlink > 1) return { problem: "the map file has other hard links" };
    if (path.dirname(fs.realpathSync(file)) !== folder) return { problem: "the map file is not directly inside the run folder" };
    buffer = fs.readFileSync(file);
  } catch (e) {
    return { missing: `cannot read the map file ${MAP} (${e.code || e.message})` };
  }
  try {
    return { data: JSON.parse(buffer.toString("utf8").replace(/^\ufeff/, "")) };
  } catch {
    return { problem: "the map file is not valid JSON" };
  }
}

function hiddenCharacters(data, red) {
  const stack = [[data, ""]];
  while (stack.length) {
    const [value, where] = stack.pop();
    if (typeof value === "string" && HIDDEN.test(value)) red(`${where || "/"}: contains a control or format character or a line separator`);
    else if (value !== null && typeof value === "object") {
      for (const [key, sub] of Object.entries(value)) {
        if (HIDDEN.test(key)) red(`${where || "/"}: a key contains a control or format character or a line separator`);
        stack.push([sub, `${where}/${key}`]);
      }
    }
  }
}

function contents(data, red) {
  const map = obj(data);
  const v2 = map.version === 2;
  const sources = arr(map.sources).map(obj);
  const rows = arr(map.rows).map(obj);
  const length = (value, max, what, min = 1) => {
    if (typeof value !== "string") return;
    const size = [...value].length;
    if (size > max || (min && [...value.trim()].length < min)) red(`${what}: must be ${min} to ${max} characters`);
  };
  const count = (list, max, what) => list.length > max && red(`${what}: at most ${max}, has ${list.length}`);
  count(sources, 200, "sources");
  count(rows, 100, "rows");
  length(map.product, 80, "product", 0);
  if (typeof map.run_id === "string" && !/^[A-Za-z0-9._-]{1,64}$/.test(map.run_id)) red("run_id: must be 1 to 64 characters from A-Z a-z 0-9 . _ -");

  const excerpts = new Map();
  let copied;
  const repeats = (value) => fiveWordRuns(value).some((run) => copied.has(run));
  const screen = (value, what) => {
    const plain = value.normalize("NFKC");
    for (const [shape, name] of CONTACT) if (shape.test(plain)) red(`${what}: must not contain ${name}`);
    if (!ALLOWED.test(value) || !ALLOWED.test(plain)) red(`${what}: may use only letters, digits, spaces and the punctuation . , ; : ' " - ( ) ? ! %`);
    if (DOMAIN.test(plain)) red(`${what}: must not contain a dot between letters or digits (a domain-shaped word)`);
    if (repeats(value)) red(`${what}: repeats five or more words in a row from a stored excerpt`);
    if (v2 && CLAIMS_A_CHECK.test(plain)) red(`${what}: uses a word that claims a check this tool does not make`);
  };
  sources.forEach((source, i) => {
    const at = `/sources/${i}`;
    const { id, url, retrieved, excerpt } = source;
    if (typeof id === "string") {
      if (!/^S[0-9]{1,4}$/.test(id)) red(`${at}: bad source id`);
      if (excerpts.has(id)) red(`duplicate source id ${id}`);
      else excerpts.set(id, typeof excerpt === "string" ? squash(excerpt) : "");
    }
    length(excerpt, 2000, `${at} excerpt`, 0);
    const noUrl = v2 && url === "" && URL_OPTIONAL.includes(source.verification_status);
    if (!noUrl) {
      length(url, 500, `${at} url`);
      if (typeof url === "string" && !/^https?:\/\//.test(url)) red(`${at} url: must start with https:// or http://`);
    }
    if (typeof retrieved === "string") {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(retrieved) ? new Date(`${retrieved}T00:00:00Z`) : null;
      if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== retrieved) red(`${at} retrieved: must be a real date, YYYY-MM-DD`);
    }
  });

  copied = new Set([...excerpts.values()].flatMap(fiveWordRuns));
  const rowIds = new Set();
  rows.forEach((row, i) => {
    const at = `/rows/${i}`;
    if (typeof row.id === "string") {
      if (!/^R[0-9]{1,4}$/.test(row.id)) red(`${at}: bad row id`);
      if (rowIds.has(row.id)) red(`duplicate row id ${row.id}`);
      rowIds.add(row.id);
    }
    for (const [side, field] of [["before", "situation"], ["after", "outcome"]]) {
      const value = obj(row[side])[field];
      length(value, 160, `${at} ${field}`);
      length(obj(row[side]).feeling, 160, `${at} ${side} feeling`);
      if (typeof value === "string") screen(value, `${at} ${field}`);
      const { feeling } = obj(row[side]);
      if (v2 && typeof feeling === "string") screen(feeling, `${at} ${side} feeling`);
    }
    const cited = new Set(arr(row.sources).filter((s) => typeof s === "string"));
    for (const id of cited) if (!excerpts.has(id)) red(`${at}: no source has the id ${id}`);
    count(arr(row.quotes), 5, `${at} quotes`);
    arr(row.quotes).map(obj).forEach(({ text, source }, j) => {
      const here = `${at}/quotes/${j}`;
      if (typeof source === "string" && !cited.has(source)) red(`${here}: its source is not one of its row's sources`);
      if (typeof text !== "string") return;
      length(text, 300, `${here} quote text`);
      const quote = squash(text);
      if (quote.split(" ").length > 15) red(`${here} quote text: at most 15 words`);
      if (typeof source === "string" && excerpts.has(source) && !excerpts.get(source).includes(quote)) red(`${here}: quote not found in the excerpt stored for ${source}`);
    });
  });
  if (v2) version2(map, red, { sources, rows, excerpts, length, count, screen, repeats });
}

function version2(map, red, { sources, rows, excerpts, length, count, screen, repeats }) {
  const words = (value, max, what) => {
    length(value, max, what);
    if (typeof value === "string") screen(value, what);
  };
  const wordList = (list, max, what) => {
    count(arr(list), 10, what);
    arr(list).forEach((value, i) => words(value, max, `${what}/${i}`));
  };
  const known = (id, what) => typeof id === "string" && !excerpts.has(id) && red(`${what}: no source has the id ${id}`);
  const name = (value, shape, what) => {
    if (typeof value !== "string") return;
    if (shape && !shape.test(value)) red(`${what}: must be a slug of 1 to 40 characters`);
    if (repeats(value)) red(`${what}: repeats five or more words in a row from a stored excerpt`);
    if (CLAIMS_A_CHECK.test(value)) red(`${what}: uses a word that claims a check this tool does not make`);
  };
  name(map.run_id, null, "/run_id");
  if (typeof map.run_id === "string" && (DOMAIN.test(map.run_id) || /www\./i.test(map.run_id))) red("/run_id: must not contain a dot between letters or digits (a domain-shaped word)");

  const profiles = new Map();
  count(arr(map.avatar_profiles), 20, "avatar_profiles");
  arr(map.avatar_profiles).map(obj).forEach((profile, i) => {
    const at = `/avatar_profiles/${i}`;
    name(profile.slug, SLUG, `${at} slug`);
    if (typeof profile.slug === "string") {
      if (profiles.has(profile.slug)) red(`duplicate avatar slug ${profile.slug}`);
      else profiles.set(profile.slug, profile.who_role);
    }
    for (const field of ["identity_terms", "turnoff_words", "witnesses"]) wordList(profile[field], 60, `${at} ${field}`);
    wordList(profile.ux_ergonomic_callouts, 160, `${at} ux_ergonomic_callouts`);
    count(arr(profile.facts_they_wont_tell_you), 10, `${at} facts_they_wont_tell_you`);
    arr(profile.facts_they_wont_tell_you).map(obj).forEach((item, j) => {
      const here = `${at}/facts_they_wont_tell_you/${j}`;
      words(item.fact, 160, `${here} fact`);
      words(item.what_it_changes, 160, `${here} what_it_changes`);
      known(item.source, here);
    });
  });

  rows.forEach((row, i) => {
    const at = `/rows/${i}`;
    for (const field of ["trigger", "villain", "second_feeling", "habit_inertia"]) words(row[field], 160, `${at} ${field}`);
    words(row.mechanism, 300, `${at} mechanism`);
    words(row.copy_hook, 160, `${at} copy_hook`);
    if (typeof row.copy_hook === "string") {
      const hook = row.copy_hook.normalize("NFKC");
      const template = HOOK.exec(hook);
      if (!template) red(`${at} copy_hook: must read "If you're tired of <problem>, this is for you."`);
      else if (SECOND_YOU.test(template[1])) red(`${at} copy_hook: must not say "you are" or "you're" again after the opener`);
      if (/\btired\s+of\s+being\b/i.test(hook)) red(`${at} copy_hook: must not say "tired of being"`);
    }
    count(arr(row.objections), 5, `${at} objections`);
    arr(row.objections).map(obj).forEach((item, j) => {
      words(item.objection, 160, `${at}/objections/${j} objection`);
      words(item.blocks_belief, 160, `${at}/objections/${j} blocks_belief`);
    });
    if (typeof row.avatar !== "string") return;
    if (!profiles.has(row.avatar)) red(`${at} avatar: no avatar profile has the slug ${row.avatar}`);
    else if (row.who_role !== profiles.get(row.avatar)) red(`${at} who_role: the row declares ${row.who_role}, the profile ${row.avatar} declares ${profiles.get(row.avatar)}`);
  });

  for (const [key, fields] of [["ranked_substitutes", ["substitute", "their_weakness", "our_polar_opposite"]], ["surprises_and_contradictions", ["note"]]]) {
    count(arr(map[key]), 20, key);
    arr(map[key]).map(obj).forEach((item, i) => {
      for (const field of fields) words(item[field], 160, `/${key}/${i} ${field}`);
      for (const id of arr(item.sources)) known(id, `/${key}/${i}`);
    });
  }

  const quoted = new Set(rows.flatMap((row) => arr(row.quotes).map((q) => obj(q).source)));
  const zero = () => Object.fromEntries(COMPUTED.map((key) => [key, 0]));
  const channels = new Map();
  sources.forEach((source, i) => {
    name(source.channel, CHANNEL, `/sources/${i} channel`);
    const has = quoted.has(source.id);
    if (typeof source.yielded_quote === "boolean" && source.yielded_quote !== has) red(`/sources/${i} yielded_quote: declares ${source.yielded_quote}, the rows give ${has}`);
    if (typeof source.channel !== "string") return;
    if (!channels.has(source.channel)) channels.set(source.channel, zero());
    const totals = channels.get(source.channel);
    totals.read += 1;
    totals[has ? "with_quotes" : "no_quote"] += 1;
    if (TIER_FIELD.has(source.mom_test_tier)) totals[TIER_FIELD.get(source.mom_test_tier)] += 1;
  });
  const tallied = new Set();
  count(arr(map.source_tallies), 50, "source_tallies");
  arr(map.source_tallies).map(obj).forEach((tally, i) => {
    const at = `/source_tallies/${i}`;
    const { channel, read, unread, attempted } = tally;
    name(channel, CHANNEL, `${at} channel`);
    if (typeof channel !== "string") return;
    if (tallied.has(channel)) red(`duplicate tally row for channel ${channel}`);
    tallied.add(channel);
    const totals = channels.get(channel) || zero();
    for (const key of COMPUTED) {
      if (typeof tally[key] === "number" && tally[key] !== totals[key]) red(`${at} ${key}: declares ${tally[key]}, the sources of ${channel} give ${totals[key]}`);
    }
    if ([read, unread, attempted].every((n) => typeof n === "number") && read + unread !== attempted) {
      red(`${at}: read ${read} plus unread ${unread} is ${read + unread}, attempted declares ${attempted}`);
    }
  });
  for (const [channel, totals] of channels) {
    if (!tallied.has(channel)) red(`/source_tallies: channel ${channel} has ${totals.read} sources and no tally row`);
  }
}

function gitExposure(folder, red) {
  const env = { ...process.env, LC_ALL: "C" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_CEILING_DIRECTORIES"]) delete env[key];
  const options = { cwd: path.dirname(process.execPath), env, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" };
  const unknown = (e) => red(`git could not answer whether the run folder is ignored (${e.code || `exit ${e.status}`})`);
  try {
    execFileSync("git", ["-C", folder, "rev-parse", "--show-toplevel"], options);
  } catch {
    return red("the checker cannot tell whether the map could be committed");
  }
  try {
    execFileSync("git", ["-C", folder, "-c", "core.fsmonitor=false", "check-ignore", "-q", "--", MAP], options);
  } catch (e) {
    if (e.status === 1) red("the run folder is not ignored by git, so its excerpts could be committed");
    else unknown(e);
  }
}

function table(map) {
  const cell = (s) => s.replace(/[\\|]/g, "\\$&");
  const lines = map.rows.map((r) => `| ${r.id} | ${cell(r.before.situation)} | ${cell(r.after.outcome)} | ${new Set(r.sources).size} |`);
  return ["internal planning input; not cleared for public copy", "", "| row | situation | outcome | sources |", "| --- | --- | --- | --- |", ...lines];
}

const unique = (list) => [...new Set(list)];
const listed = (list) => (list.length ? list.join("; ") : "none recorded");
const tierCounts = (ids, sources) => {
  const found = ids.map((id) => sources.find((s) => s.id === id).mom_test_tier);
  return Object.fromEntries(TIERS.map((tier) => [tier, found.filter((t) => t === tier).length]));
};
const tierText = (counts) => TIERS.map((tier) => `${tier} ${counts[tier]}`).join(", ");

function brief(map) {
  const out = [
    "",
    "Limits of this brief, read first:",
    "- A name written in plain words is not caught. Neither is an excerpt reworded, or fewer than five words in a row from one.",
    "- Claims in mechanisms and hooks are not checked against any fact, and neither are the facts listed here.",
    "- Counts are counts of sources this run read, not of a market.",
    "- Quotes are never testimonials.",
    '- The hook check refuses only the template break, a second "you are" or "you\'re", and "tired of being"; it does not catch a personal attribute named another way.',
    "- A draft input for a person to check, not copy cleared for publication.",
    "",
    `Declared by the run and not checked: ${DECLARED_SHOWN.join(", ")}, surprise_type, the order of substitutes, and the unread and attempted counts (only their sum with read is checked).`,
    "",
    "## For copy",
  ];
  for (const profile of map.avatar_profiles) {
    out.push("", `### ${profile.slug} (${profile.who_role}, declared)`,
      `- Calls themselves: ${listed(profile.identity_terms)}`,
      `- Turned off by: ${listed(profile.turnoff_words)}`,
      `- Witnesses: ${listed(profile.witnesses)}`);
    const rows = map.rows.filter((row) => row.avatar === profile.slug);
    if (!rows.length) out.push("- No rows for this avatar.");
    for (const row of rows) {
      const ids = unique(row.sources);
      out.push("", `#### ${row.id}`,
        `- Before: ${row.before.situation} (feeling: ${row.before.feeling})`,
        `- Trigger: ${row.trigger}`,
        `- Villain: ${row.villain}`,
        `- After: ${row.after.outcome} (feeling: ${row.after.feeling})`,
        `- Second feeling: ${row.second_feeling}`,
        `- Objections: ${row.objections.length ? "" : "none recorded"}`.trimEnd(),
        ...row.objections.map((o) => `  - ${o.objection} (blocks belief: ${o.blocks_belief})`),
        `- Habit: ${row.habit_inertia}`,
        `- Mechanism: ${row.mechanism}`,
        `- Hook: ${row.copy_hook}`,
        `- Sources: ${ids.join(", ")}`,
        `- Mom-Test tiers (declared): ${tierText(tierCounts(ids, map.sources))}`);
    }
    out.push("", "UX callouts:", ...(profile.ux_ergonomic_callouts.length ? profile.ux_ergonomic_callouts.map((c) => `- ${c}`) : ["- none recorded"]));
    out.push("", "Facts they will not tell you:", ...(profile.facts_they_wont_tell_you.length
      ? profile.facts_they_wont_tell_you.map((f) => `- ${f.source}: ${f.fact} (changes: ${f.what_it_changes})`)
      : ["- none recorded"]));
  }
  out.push("", "### Substitutes, most to least common (order declared by the run)", "");
  if (!map.ranked_substitutes.length) out.push("None recorded.");
  else {
    out.push("| # | substitute | their weakness | our polar opposite | sources |", "| --- | --- | --- | --- | --- |",
      ...map.ranked_substitutes.map((s, i) => `| ${i + 1} | ${s.substitute} | ${s.their_weakness} | ${s.our_polar_opposite} | ${unique(s.sources).join(", ")} |`));
  }
  out.push("", "### Sources read, by channel (tiers declared; channels are not added together)", "",
    `| channel | read | with quotes | no quote | ${TIERS.join(" | ")} |`, "| --- | --- | --- | --- | --- | --- | --- |",
    ...map.source_tallies.map((t) => `| ${t.channel} | ${t.read} | ${t.with_quotes} | ${t.no_quote} | ${t.mom_test_t1_count} | ${t.mom_test_t2_count} | ${t.mom_test_t3_count} |`));

  out.push("", "## Internal cautions [INTERNAL]", "", "Unread, by channel (declared by the run; unread is not zero):");
  const unread = map.source_tallies.filter((t) => t.unread > 0);
  out.push(...(unread.length ? unread.map((t) => `- ${t.channel}: ${t.unread} unread of ${t.attempted} attempted`) : ["- none recorded"]));
  out.push("", "Rows that may join two people's accounts (same_account, declared):");
  const spliced = map.rows.filter((row) => row.same_account !== true);
  out.push(...(spliced.length ? spliced.map((row) => `- ${row.id}: same_account ${row.same_account}`) : ["- none declared"]));
  out.push("", "Surprises and contradictions (surprise_type declared):");
  out.push(...(map.surprises_and_contradictions.length
    ? map.surprises_and_contradictions.map((s) => `- ${s.surprise_type}: ${s.note} (sources ${unique(s.sources).join(", ")})`)
    : ["- none was recorded"]));
  out.push("", "Channels with rated sources in one rating bucket only (rating_bucket declared):");
  const oneSided = unique(map.sources.map((s) => s.channel)).flatMap((channel) => {
    const buckets = unique(map.sources.filter((s) => s.channel === channel && s.rating_bucket !== "unrated").map((s) => s.rating_bucket));
    return buckets.length === 1 ? [`- ${channel}: ${buckets[0]} only`] : [];
  });
  out.push(...(oneSided.length ? oneSided : ["- none"]));
  out.push("", `Weaker reads (verification_status: ${STATUS_LABEL}):`);
  for (const status of ["search_snippet", "operator_note"]) {
    out.push(`- ${status} (${STATUS_LABEL}): ${map.sources.filter((s) => s.verification_status === status).length} of ${map.sources.length} sources`);
  }
  out.push("", "Quotes are never testimonials.");
  return out;
}

function pull(map, profile) {
  const rows = map.rows.filter((row) => row.avatar === profile.slug);
  const facts = unique(profile.facts_they_wont_tell_you.map((f) => f.source));
  const sources = unique(rows.flatMap((row) => row.sources));
  return [
    "",
    "# Planning Pull",
    "",
    "internal planning input; not cleared for public copy",
    "",
    `Selected avatar: ${profile.slug} (who_role ${profile.who_role}, declared by the run and not checked)`,
    `Run: ${map.run_id}`,
    `Scope: ${BLANK}`,
    `Retrieved: ${rows.length} rows citing ${sources.length} sources`,
    "",
    "| retrieved | source ids | sources | label | use now / no / later | why |",
    "| --- | --- | --- | --- | --- | --- |",
    `| profile ${profile.slug} | ${facts.length ? facts.join(", ") : "none"} | ${facts.length} | research-only | ${BLANK} | ${BLANK} |`,
    ...rows.map((row) => `| ${row.id} | ${unique(row.sources).join(", ")} | ${unique(row.sources).length} | research-only | ${BLANK} | ${BLANK} |`),
    "",
    "A person fills these; the map has no label field.",
    `proposed: ${BLANK}`,
    `approved: ${BLANK}`,
  ];
}

function hookSeed(map) {
  return {
    type: "hook_seed",
    version: 1,
    run_id: map.run_id,
    label: "research-only",
    declared_not_checked: DECLARED_SHOWN,
    avatars: map.avatar_profiles.map((p) => ({
      slug: p.slug,
      who_role: p.who_role,
      identity_terms: p.identity_terms,
      turnoff_words: p.turnoff_words,
      rows: map.rows.filter((row) => row.avatar === p.slug).map((row) => ({
        id: row.id,
        trigger: row.trigger,
        villain: row.villain,
        before: { situation: row.before.situation, feeling: row.before.feeling },
        after: { outcome: row.after.outcome, feeling: row.after.feeling },
        second_feeling: row.second_feeling,
        objections: row.objections.map((o) => ({ objection: o.objection, blocks_belief: o.blocks_belief })),
        habit_inertia: row.habit_inertia,
        mechanism: row.mechanism,
        copy_hook: row.copy_hook,
        same_account: row.same_account,
        sources: unique(row.sources),
        tiers: tierCounts(unique(row.sources), map.sources),
      })),
    })),
    substitutes: map.ranked_substitutes.map((s) => ({
      substitute: s.substitute,
      their_weakness: s.their_weakness,
      our_polar_opposite: s.our_polar_opposite,
      sources: unique(s.sources),
    })),
  };
}

function passLine(map) {
  const v2 = map.version === 2;
  const head = `PASS transformation map ${map.run_id}: ${map.rows.length} rows, ${map.sources.length} sources${v2 ? ", map version 2" : ""}. Checked: shape, references, and that each quote is found in the excerpt stored in this map, ignoring differences in spacing (excerpts are not re-fetched, so this shows the map agrees with itself, not what a source said); the map file is ignored by git.`;
  if (!v2) return head;
  return `${head} Also checked: the text screen on own-words fields and the hook template. Computed from the map and matched: per-channel read, with-quote, no-quote and tier counts, read plus unread against attempted, yielded_quote, and each row's who_role against its avatar profile. Declared by the run and not checked: ${DECLARED_SHOWN.join(", ")}.`;
}

function parse(args) {
  const paths = [];
  const modes = [];
  let avatar;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (["--table", "--brief", "--pull", "--export-hook-seed"].includes(arg)) modes.push(arg);
    else if (arg === "--avatar") {
      const value = args[(i += 1)];
      if (avatar !== undefined || value === undefined || value.startsWith("--") || !SLUG.test(value)) return null;
      avatar = value;
    } else if (arg.startsWith("--")) return null;
    else paths.push(arg);
  }
  if (paths.length !== 1 || modes.length > 1 || (modes[0] === "--pull") !== (avatar !== undefined)) return null;
  return { folder: paths[0], mode: modes[0], avatar };
}

function main(args) {
  const stop = (message) => {
    console.error(printable(message));
    return 2;
  };
  const asked = parse(args);
  if (!asked) return stop("usage: node scripts/checks/transformation-map-check.js <run-folder> [--table | --brief | --pull --avatar <slug> | --export-hook-seed]");
  const { mode, avatar } = asked;
  let folder;
  try {
    folder = fs.realpathSync(path.resolve(asked.folder));
  } catch (e) {
    return stop(`cannot open the run folder (${e.code || e.message})`);
  }
  const read = readMap(folder);
  if (read.missing) return stop(read.missing);
  const problems = [];
  const red = (line) => problems.push(line);
  if (read.problem) red(read.problem);
  else {
    validate(obj(read.data).version === 2 ? SCHEMA_V2 : SCHEMA, read.data).errors.forEach(red);
    hiddenCharacters(read.data, red);
    contents(read.data, red);
  }
  gitExposure(folder, red);
  if (problems.length) {
    for (const problem of problems) console.log(`RED ${printable(problem)}${STATUS_PRINTED.test(problem) ? ` (verification_status is ${STATUS_LABEL})` : ""}`);
    return 1;
  }
  const map = read.data;
  if (mode === "--export-hook-seed") console.error(passLine(map));
  else console.log(passLine(map));
  if (mode === "--table") console.log(table(map).join("\n"));
  if (!mode || mode === "--table") return 0;
  if (map.version !== 2) return stop(`${mode} needs a version 2 map; this one is version 1`);
  if (mode === "--brief") console.log(brief(map).join("\n"));
  if (mode === "--export-hook-seed") console.log(JSON.stringify(hookSeed(map), null, 2));
  if (mode === "--pull") {
    const profile = map.avatar_profiles.find((p) => p.slug === avatar);
    if (!profile) return stop(`no avatar profile has the slug ${avatar}`);
    console.log(pull(map, profile).join("\n"));
  }
  return 0;
}

process.exitCode = main(process.argv.slice(2));
