"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const CHECKER = path.join(__dirname, "transformation-map-check.js");
const SCHEMA = require("./transformation-map.schema.json");
const MAP = "transformation-map.json";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tmap2-"));
function gitEnv() {
  const home = tmp();
  const config = path.join(home, "gitconfig");
  fs.writeFileSync(config, "");
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("GIT_")));
  return { ...inherited, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" };
}
const GIT = gitEnv();
function ignoredRun() {
  const repo = tmp();
  assert.equal(spawnSync("git", ["-C", repo, "init", "-q"], { cwd: path.dirname(process.execPath), env: GIT }).status, 0, "git init");
  fs.writeFileSync(path.join(repo, ".gitignore"), "runs/\n");
  const dir = path.join(repo, "runs", "r1");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const RUN = ignoredRun();
const put = (data, dir = RUN) => (fs.writeFileSync(path.join(dir, MAP), JSON.stringify(data)), dir);
const run = (args) => spawnSync(process.execPath, [CHECKER, ...args], { encoding: "utf8", env: GIT });

const source = (id, channel, extra) => ({
  id, channel, url: `https://example.com/URLMARK/${id}`, retrieved: "2026-02-28",
  excerpt: "EXCERPTMARK every Friday I rebuild the whole list by hand again.",
  rating_bucket: "unrated", sampling_group: "general", verification_status: "original_read",
  mom_test_tier: "2_workaround", yielded_quote: false, ...extra,
});
const tally = (channel, read, unread, withQuotes, t1, t2, t3) => ({
  channel, attempted: read + unread, read, unread, with_quotes: withQuotes, no_quote: read - withQuotes,
  mom_test_t3_count: t3, mom_test_t2_count: t2, mom_test_t1_count: t1,
});
const row = (extra) => ({
  id: "R1", before: { situation: "Rebuilds the list by hand", feeling: "worn down" },
  after: { outcome: "The list stays current", feeling: "at ease" },
  quotes: [{ text: "QUOTEMARK by hand again", source: "S1" }], sources: ["S1", "S2"],
  avatar: "solo-builder", who_role: "self_user", trigger: "A release slipped", villain: "A shared spreadsheet",
  second_feeling: "trusted by the team", objections: [{ objection: "Setup looks long", blocks_belief: "That it saves time" }],
  habit_inertia: "Keeps a private text file", mechanism: "Reads the list from the build output",
  copy_hook: "If you're tired of rebuilding the list, this is for you.", same_account: true, ...extra,
});
const profile = (extra) => ({
  slug: "solo-builder", who_role: "self_user", identity_terms: ["maker"], turnoff_words: ["synergy"], witnesses: ["a teammate"],
  facts_they_wont_tell_you: [{ fact: "The file is often stale", source: "S2", what_it_changes: "Show the date first" }],
  ux_ergonomic_callouts: ["Large labelled buttons"], ...extra,
});

function devTool() {
  const first = source("S1", "hn", { excerpt: "EXCERPTMARK honestly I do QUOTEMARK by hand again each week.", yielded_quote: true });
  const second = source("S2", "github", { mom_test_tier: "3_paid_churn" });
  return {
    type: "transformation_map", version: 2, product: "PRODUCTMARK", run_id: "20260228T101500123Z-0a1b", project_type: "dev_ai_tool",
    sources: [first, second], rows: [row()], avatar_profiles: [profile()],
    ranked_substitutes: [{ substitute: "A shared spreadsheet", their_weakness: "Goes stale quickly", our_polar_opposite: "Stays current", sources: ["S1"] }],
    surprises_and_contradictions: [{ surprise_type: "prefers_workaround", note: "Some like the text file", sources: ["S2"] }],
    source_tallies: [tally("hn", 1, 2, 1, 0, 1, 0), tally("github", 1, 0, 0, 0, 0, 1)],
  };
}
function physical() {
  const map = devTool();
  map.project_type = "physical_ecom";
  map.sources = [
    source("S1", "trustpilot", { rating_bucket: "low_1_3", excerpt: "EXCERPTMARK the lid does QUOTEMARK by hand again and again.", yielded_quote: true }),
    source("S2", "trustpilot", { rating_bucket: "high_4_5", mom_test_tier: "1_opinion", sampling_group: "targeted" }),
    source("S3", "inbox", { rating_bucket: "low_1_3", url: "", verification_status: "screenshot_read", mom_test_tier: "3_paid_churn" }),
  ];
  map.rows = [row({ sources: ["S1", "S2"], same_account: null })];
  map.source_tallies = [tally("trustpilot", 2, 1, 1, 1, 1, 0), tally("inbox", 1, 0, 0, 0, 0, 1)];
  return map;
}
const check = (change, base = devTool) => { const map = base(); change(map); return run([put(map)]); };
function red(r, re) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.stdout.trim().split("\n").every((l) => l.startsWith("RED ")), r.stdout);
  if (re) assert.match(r.stdout, re);
}
const passes = (r) => assert.equal(r.status, 0, r.stdout + r.stderr);

test("a valid dev_ai_tool map and a valid physical_ecom map pass, and the PASS line says what is computed and declared", () => {
  for (const base of [devTool, physical]) {
    const r = run([put(base())]);
    passes(r);
    assert.match(r.stdout, /^PASS transformation map .*map version 2\. .*Computed from the map and matched: .*Declared by the run and not checked: project_type, verification_status \(declared by the run, not checked\), mom_test_tier, rating_bucket, same_account, who_role, sampling_group\.\n$/);
    assert.doesNotMatch(r.stdout, /verified/i);
  }
});

test("any other version is refused", () => {
  for (const version of [0, 3, "2", null]) red(check((m) => (m.version = version)), /version/);
  red(check((m) => delete m.version), /missing required "version"/);
});

const objects = (m) => [
  ["map_v2", m], ["source_v2", m.sources[0]], ["row_v2", m.rows[0]], ["before", m.rows[0].before], ["after", m.rows[0].after],
  ["quote", m.rows[0].quotes[0]], ["objection", m.rows[0].objections[0]], ["avatar_profile", m.avatar_profiles[0]],
  ["untold_fact", m.avatar_profiles[0].facts_they_wont_tell_you[0]], ["substitute", m.ranked_substitutes[0]],
  ["surprise", m.surprises_and_contradictions[0]], ["source_tally", m.source_tallies[0]],
];

test("every required field missing is refused", () => {
  for (const [index, [name]] of objects(devTool()).entries()) {
    for (const key of SCHEMA.definitions[name].required) {
      red(check((m) => delete objects(m)[index][1][key]), new RegExp(`missing required "${key}"`));
    }
  }
});

test("an extra field anywhere is refused", () => {
  for (const [index, [name]] of objects(devTool()).entries()) {
    assert.equal(SCHEMA.definitions[name].additionalProperties, false, name);
    for (const key of ["approved", "__proto__"]) {
      red(check((m) => Object.defineProperty(objects(m)[index][1], key, { value: "x", enumerable: true })), new RegExp(`unexpected property "${key}"`));
    }
  }
});

test("each enum and type refuses a wrong value", () => {
  const cases = [
    (m) => (m.project_type = "software"), (m) => (m.sources[0].rating_bucket = "mid"), (m) => (m.sources[0].sampling_group = "all"),
    (m) => (m.sources[0].verification_status = "checked"), (m) => (m.sources[0].mom_test_tier = "4_love"), (m) => (m.sources[0].mom_test_tier = 2),
    (m) => (m.sources[0].yielded_quote = "true"), (m) => (m.rows[0].who_role = "owner"), (m) => (m.avatar_profiles[0].who_role = "owner"),
    (m) => (m.rows[0].lenses = ["other"]), (m) => (m.rows[0].lenses = ["price_value", "price_value"]),
    (m) => (m.surprises_and_contradictions[0].surprise_type = "surprise"), (m) => (m.surprises_and_contradictions = {}),
    (m) => (m.source_tallies[0].unread = -1), (m) => (m.source_tallies[0].unread = 1.5),
    (m) => (m.sources[0].channel = "Hacker News"), (m) => (m.avatar_profiles[0].slug = "Solo_Builder"),
  ];
  for (const change of cases) red(check(change));
  passes(check((m) => (m.rows[0].lenses = ["competitor_failure", "defect_return", "price_value", "use_context", "unmet_need", "multiple_purchase"])));
});

test("mom_test_tier takes its three values and the tallies follow it", () => {
  for (const [tier, counts] of [["1_opinion", [1, 0, 0]], ["2_workaround", [0, 1, 0]], ["3_paid_churn", [0, 0, 1]]]) {
    passes(check((m) => { m.sources[0].mom_test_tier = tier; m.source_tallies[0] = tally("hn", 1, 2, 1, ...counts); }));
  }
});

test("habit_inertia is required, bounded and screened", () => {
  red(check((m) => delete m.rows[0].habit_inertia), /missing required "habit_inertia"/);
  red(check((m) => (m.rows[0].habit_inertia = " ")), /habit_inertia: must be 1 to 160/);
  red(check((m) => (m.rows[0].habit_inertia = 7)), /habit_inertia: expected string/);
});

test("same_account takes true, false and null and nothing else", () => {
  for (const value of [true, false, null]) passes(check((m) => (m.rows[0].same_account = value)));
  for (const value of ["true", 0, 1, {}]) red(check((m) => (m.rows[0].same_account = value)), /same_account: expected boolean or null/);
});

test("avatar profiles: unknown avatar, duplicate slug, who_role mismatch and a fact citing a missing source", () => {
  red(check((m) => (m.rows[0].avatar = "nobody")), /\/rows\/0 avatar: no avatar profile has the slug nobody/);
  red(check((m) => m.avatar_profiles.push(profile())), /duplicate avatar slug solo-builder/);
  red(check((m) => (m.rows[0].who_role = "observer")), /\/rows\/0 who_role: the row declares observer, the profile solo-builder declares self_user/);
  red(check((m) => (m.avatar_profiles[0].facts_they_wont_tell_you[0].source = "S9")), /no source has the id S9/);
  red(check((m) => (m.ranked_substitutes[0].sources = ["S9"])), /ranked_substitutes\/0: no source has the id S9/);
  red(check((m) => (m.surprises_and_contradictions[0].sources = ["S9"])), /surprises_and_contradictions\/0: no source has the id S9/);
  red(check((m) => (m.ranked_substitutes[0].sources = [])), /at least 1/);
  red(check((m) => (m.avatar_profiles = [])), /at least 1/);
});

test("surprises and substitutes may be empty, and the brief says none was recorded", () => {
  const map = devTool();
  map.surprises_and_contradictions = [];
  map.ranked_substitutes = [];
  const r = run([put(map), "--brief"]);
  passes(r);
  assert.match(r.stdout, /- none was recorded/);
  assert.match(r.stdout, /None recorded\./);
});

test("each tally mismatch is refused with the place and both numbers", () => {
  const bump = (key) => check((m) => (m.source_tallies[0][key] += 1));
  for (const key of ["read", "with_quotes", "no_quote", "mom_test_t1_count", "mom_test_t2_count", "mom_test_t3_count"]) {
    red(bump(key), new RegExp(`^RED /source_tallies/0 ${key}: declares \\d+, the sources of hn give \\d+$`, "m"));
  }
  red(bump("attempted"), /^RED \/source_tallies\/0: read 1 plus unread 2 is 3, attempted declares 4$/m);
  red(check((m) => m.source_tallies.pop()), /channel github has 1 sources and no tally row/);
  red(check((m) => m.source_tallies.push(tally("rss", 1, 0, 0, 0, 0, 0))), /read: declares 1, the sources of rss give 0/);
  red(check((m) => m.source_tallies.push(tally("hn", 1, 0, 1, 0, 1, 0))), /duplicate tally row for channel hn/);
  passes(check((m) => m.source_tallies.push(tally("rss", 0, 4, 0, 0, 0, 0))));
});

test("yielded_quote must say whether any row quotes the source", () => {
  red(check((m) => (m.sources[1].yielded_quote = true)), /\/sources\/1 yielded_quote: declares true, the rows give false/);
  red(check((m) => (m.sources[0].yielded_quote = false)), /\/sources\/0 yielded_quote: declares false, the rows give true/);
});

test("a url may be empty only for a screenshot or an operator note", () => {
  for (const status of ["screenshot_read", "operator_note"]) passes(check((m) => { m.sources[1].url = ""; m.sources[1].verification_status = status; }));
  for (const status of ["original_read", "archive_read", "search_snippet"]) {
    red(check((m) => { m.sources[1].url = ""; m.sources[1].verification_status = status; }), /\/sources\/1 url/);
  }
  red(check((m) => { m.sources[1].url = "ftp://example.com"; m.sources[1].verification_status = "operator_note"; }), /must start with/);
});

const FIELDS = [
  ["situation", (m, t) => (m.rows[0].before.situation = t), 160],
  ["before feeling", (m, t) => (m.rows[0].before.feeling = t), 160],
  ["outcome", (m, t) => (m.rows[0].after.outcome = t), 160],
  ["after feeling", (m, t) => (m.rows[0].after.feeling = t), 160],
  ["trigger", (m, t) => (m.rows[0].trigger = t), 160],
  ["villain", (m, t) => (m.rows[0].villain = t), 160],
  ["second_feeling", (m, t) => (m.rows[0].second_feeling = t), 160],
  ["objection", (m, t) => (m.rows[0].objections[0].objection = t), 160],
  ["blocks_belief", (m, t) => (m.rows[0].objections[0].blocks_belief = t), 160],
  ["habit_inertia", (m, t) => (m.rows[0].habit_inertia = t), 160],
  ["mechanism", (m, t) => (m.rows[0].mechanism = t), 300],
  ["copy_hook", (m, t) => (m.rows[0].copy_hook = `If you're tired of ${t}, this is for you.`), 160],
  ["identity_terms", (m, t) => (m.avatar_profiles[0].identity_terms = [t]), 60],
  ["turnoff_words", (m, t) => (m.avatar_profiles[0].turnoff_words = [t]), 60],
  ["witnesses", (m, t) => (m.avatar_profiles[0].witnesses = [t]), 60],
  ["ux_ergonomic_callouts", (m, t) => (m.avatar_profiles[0].ux_ergonomic_callouts = [t]), 160],
  ["fact", (m, t) => (m.avatar_profiles[0].facts_they_wont_tell_you[0].fact = t), 160],
  ["what_it_changes", (m, t) => (m.avatar_profiles[0].facts_they_wont_tell_you[0].what_it_changes = t), 160],
  ["substitute", (m, t) => (m.ranked_substitutes[0].substitute = t), 160],
  ["their_weakness", (m, t) => (m.ranked_substitutes[0].their_weakness = t), 160],
  ["our_polar_opposite", (m, t) => (m.ranked_substitutes[0].our_polar_opposite = t), 160],
  ["note", (m, t) => (m.surprises_and_contradictions[0].note = t), 160],
];

test("the screen applies to every own-words field", async (t) => {
  const cases = [
    ["ask @example_user", /@handle/], ["a@example.com", /@handle|email/], ["see www.example.com", /a link/], ["555 010 0199", /phone-shaped/],
    ["notes.example", /domain-shaped/], ["a <b> step", /markup/], ["one | two", /may use only/],
    ["I rebuild the whole list", /repeats five or more words/], ["it is verified", /claims a check/],
  ];
  for (const [name, plant, max] of FIELDS) {
    await t.test(name, () => {
      for (const [text, why] of cases) red(check((m) => plant(m, text)), why);
      red(check((m) => plant(m, "a".repeat(max + 1))), /must be 1 to/);
    });
  }
});

test("slugs, channels and the run id cannot carry an excerpt or a link", () => {
  red(check((m) => { m.avatar_profiles[0].slug = m.rows[0].avatar = "i-rebuild-the-whole-list"; }), /slug: repeats five/);
  red(check((m) => { m.sources[1].channel = m.source_tallies[1].channel = "i-rebuild-the-whole-list"; }), /channel: repeats five/);
  red(check((m) => (m.run_id = "www.example.com")), /run_id: must not contain/);
});

test("array caps are enforced", () => {
  const many = (n, value) => Array.from({ length: n }, () => structuredClone(value));
  red(check((m) => (m.rows[0].objections = many(6, m.rows[0].objections[0]))), /objections: at most 5/);
  red(check((m) => (m.avatar_profiles[0].witnesses = many(11, "a peer"))), /witnesses: at most 10/);
  red(check((m) => (m.ranked_substitutes = many(21, m.ranked_substitutes[0]))), /ranked_substitutes: at most 20/);
  red(check((m) => (m.surprises_and_contradictions = many(21, m.surprises_and_contradictions[0]))), /surprises_and_contradictions: at most 20/);
  red(check((m) => (m.avatar_profiles = many(21, m.avatar_profiles[0]))), /avatar_profiles: at most 20/);
  red(check((m) => (m.source_tallies = many(51, m.source_tallies[0]))), /source_tallies: at most 50/);
});

test("copy_hook keeps the template and refuses a second you-are and tired of being", () => {
  const hook = (text) => check((m) => (m.rows[0].copy_hook = text));
  for (const text of ["If you're tired of slow builds, this is for you.", "If you’re tired of slow builds, this is for you.", "If you are tired of slow builds, this is for you."]) passes(hook(text));
  for (const text of ["Tired of slow builds? This is for you.", "If you're tired of , this is for you.", "If you're tired of slow builds, this is for you"]) red(hook(text), /copy_hook: must read/);
  for (const text of ["If you're tired of how you are stuck, this is for you.", "If you're tired of what you’re doing, this is for you.", "If you are tired of hearing YOU ARE late, this is for you."]) {
    red(hook(text), /must not say "you are" or "you're" again/);
  }
  red(hook("If you're tired of being behind, this is for you."), /must not say "tired of being"/);
});

test("--brief prints the limits first, then both sections in order, and no excerpt, quote, URL or product text", () => {
  for (const base of [devTool, physical]) {
    const r = run([put(base()), "--brief"]);
    passes(r);
    const out = r.stdout;
    const at = (text) => { const i = out.indexOf(text); assert.ok(i >= 0, text); return i; };
    const order = ["PASS ", "Limits of this brief", "name written in plain words is not caught", "not checked against any fact", "not of a market",
      "never testimonials", "surprise_type, the order of substitutes", "## For copy", "### solo-builder (self_user, declared)", "## Internal cautions [INTERNAL]"].map(at);
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    for (const text of ["maker", "synergy", "A release slipped", "A shared spreadsheet", "Setup looks long", "Keeps a private text file",
      "If you're tired of rebuilding the list, this is for you.", "Large labelled buttons", "S2: The file is often stale", "Mom-Test tiers (declared)"]) at(text);
    for (const mark of ["EXCERPTMARK", "QUOTEMARK", "URLMARK", "PRODUCTMARK", "example.com", "http"]) assert.ok(!out.includes(mark), mark);
    assert.doesNotMatch(out, /verified|PII/i);
  }
  const out = run([put(physical()), "--brief"]).stdout;
  assert.match(out, /- trustpilot: 1 unread of 3 attempted/);
  assert.match(out, /- R1: same_account null/);
  assert.match(out, /- inbox: low_1_3 only/);
  assert.doesNotMatch(out, /- trustpilot: \w+ only/);
  assert.match(out, /- operator_note \(declared by the run, not checked\): 0 of 3 sources/);
});

test("--pull --avatar prints research-only for every retrieved row, blanks for proposed and approved, and ids only", () => {
  const map = devTool();
  map.rows.push(row({ id: "R2", quotes: [], sources: ["S2"] }));
  const r = run([put(map), "--pull", "--avatar", "solo-builder"]);
  passes(r);
  const rows = r.stdout.split("\n").filter((l) => /^\| (R\d|profile )/.test(l));
  assert.equal(rows.length, 3);
  assert.ok(rows.every((l) => l.includes("| research-only | ______ | ______ |")), r.stdout);
  assert.match(r.stdout, /^proposed: ______$/m);
  assert.match(r.stdout, /^approved: ______$/m);
  for (const text of ["EXCERPTMARK", "QUOTEMARK", "URLMARK", "PRODUCTMARK", "http", "maker", "A release slipped", "rebuilding", "The file is often stale"]) {
    assert.ok(!r.stdout.includes(text), text);
  }
  assert.doesNotMatch(r.stdout, /verified/i);
  const unknown = run([put(map), "--pull", "--avatar", "nobody"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /no avatar profile has the slug nobody/);
  assert.ok(!unknown.stdout.includes("Planning Pull"));
});

test("--export-hook-seed puts one JSON document on stdout, with no excerpt, quote, URL or product", () => {
  const r = run([put(physical()), "--export-hook-seed"]);
  passes(r);
  assert.match(r.stderr, /^PASS transformation map /);
  const seed = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(seed), ["type", "version", "run_id", "label", "declared_not_checked", "avatars", "substitutes"]);
  assert.deepEqual([seed.type, seed.version, seed.label], ["hook_seed", 1, "research-only"]);
  assert.ok(seed.declared_not_checked.includes("mom_test_tier"));
  assert.deepEqual(Object.keys(seed.avatars[0]), ["slug", "who_role", "identity_terms", "turnoff_words", "rows"]);
  assert.deepEqual(Object.keys(seed.avatars[0].rows[0]), ["id", "trigger", "villain", "before", "after", "second_feeling", "objections",
    "habit_inertia", "mechanism", "copy_hook", "same_account", "sources", "tiers"]);
  assert.deepEqual(seed.avatars[0].rows[0].tiers, { "1_opinion": 1, "2_workaround": 1, "3_paid_churn": 0 });
  assert.equal(seed.substitutes.length, 1);
  for (const mark of ["EXCERPTMARK", "QUOTEMARK", "URLMARK", "PRODUCTMARK", "http", "verified"]) assert.ok(!r.stdout.includes(mark), mark);
});

const MODES = [["--table"], ["--brief"], ["--pull", "--avatar", "solo-builder"], ["--export-hook-seed"]];

test("a RED map prints only RED lines in every mode", () => {
  const map = devTool();
  map.source_tallies[0].read = 9;
  for (const mode of MODES) {
    const r = run([put(map), ...mode]);
    red(r);
    assert.equal(r.stderr, "");
  }
});

test("every output line that names verification_status or a value of it says it is declared by the run, not checked", () => {
  const bad = devTool();
  bad.sources[0].verification_status = "checked";
  const outputs = [...[[], ...MODES].map((mode) => run([put(physical()), ...mode]).stdout), run([put(bad)]).stdout];
  const named = outputs.join("\n").split("\n").filter((l) => /verification_status|original_read|archive_read|screenshot_read|search_snippet|operator_note/.test(l));
  assert.ok(named.length >= 8 && named.every((l) => l.includes("declared by the run, not checked")), named.join("\n"));
});

test("--table keeps its columns for a version 2 map", () => {
  const r = run([put(devTool()), "--table"]);
  passes(r);
  assert.match(r.stdout, /\| row \| situation \| outcome \| sources \|\n\| --- \| --- \| --- \| --- \|\n\| R1 \| Rebuilds the list by hand \| The list stays current \| 2 \|/);
});

const V1 = {
  type: "transformation_map", version: 1, product: "Example Notes", run_id: "run-1",
  sources: [{ id: "S1", url: "https://example.com/a", retrieved: "2026-02-28", excerpt: "Honestly, I export everything by hand every Friday and it takes ages." }],
  rows: [{ id: "R1", before: { situation: "Copies notes out by hand", feeling: "tired" }, after: { outcome: "Exports run on their own", feeling: "calm" },
    quotes: [{ text: "I export everything by hand every Friday", source: "S1" }], sources: ["S1"] }],
};
const V1_PASS = "PASS transformation map run-1: 1 rows, 1 sources. Checked: shape, references, and that each quote is found in the excerpt stored in this map, ignoring differences in spacing (excerpts are not re-fetched, so this shows the map agrees with itself, not what a source said); the map file is ignored by git.\n";

test("a version 1 map passes with the exact version 1 line, and its feelings stay unscreened", () => {
  assert.equal(run([put(V1)]).stdout, V1_PASS);
  const loose = structuredClone(V1);
  loose.rows[0].before.feeling = "verified @someone";
  passes(run([put(loose)]));
});

test("a version 1 map with a version 2 flag exits 2 after the PASS line", () => {
  for (const mode of MODES.slice(1)) {
    const r = run([put(V1), ...mode]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    const seed = mode[0] === "--export-hook-seed";
    assert.equal(r.stdout, seed ? "" : V1_PASS);
    assert.ok(r.stderr.startsWith(`${seed ? V1_PASS : ""}${mode[0]} needs a version 2 map`), r.stderr);
  }
});

test("flag usage errors exit 2 and print nothing on stdout", () => {
  const dir = put(devTool());
  const bad = [["--brief", "--table"], ["--brief", "--brief"], ["--pull"], ["--avatar", "solo-builder"], ["--brief", "--avatar", "solo-builder"],
    ["--pull", "--avatar"], ["--pull", "--avatar", "Bad Slug"], ["--pull", "--avatar", "--brief"],
    ["--pull", "--avatar", "solo-builder", "--avatar", "solo-builder"], ["--unknown"], ["second-folder"]];
  for (const args of bad) {
    const r = run([dir, ...args]);
    assert.equal(r.status, 2, args.join(" "));
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^usage: /);
  }
});

test("the checker changes nothing on disk in any mode", () => {
  const snapshot = (dir) => fs.readdirSync(dir).sort().map((name) => [name, crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, name))).digest("hex")]);
  for (const read of [1, 9]) {
    const dir = ignoredRun();
    const map = devTool();
    map.source_tallies[0].read = read;
    put(map, dir);
    const before = [snapshot(dir), fs.readdirSync(path.join(dir, "..")).sort()];
    for (const mode of [[], ...MODES]) assert.equal(run([dir, ...mode]).status, read === 1 ? 0 : 1);
    assert.deepEqual([snapshot(dir), fs.readdirSync(path.join(dir, ".."))], before);
  }
});
