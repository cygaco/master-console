"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { validate, UnsupportedKeywordError } = require("../lib/schema-check");

const CHECKER = path.join(__dirname, "transformation-map-check.js");
const ROOT = path.resolve(__dirname, "..", "..");
const MAP = "transformation-map.json";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tmap-"));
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
  assert.equal(spawnSync("git", ["-C", repo, "init", "-q"], { env: GIT }).status, 0, "git init");
  fs.writeFileSync(path.join(repo, ".gitignore"), "runs/\n");
  const dir = path.join(repo, "runs", "r1");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const good = () => ({
  type: "transformation_map", version: 1, product: "Example Notes", run_id: "run-1",
  sources: [{ id: "S1", url: "https://example.com/a", retrieved: "2026-02-28", excerpt: "Honestly, I export everything by hand every Friday and it takes ages." }],
  rows: [{ id: "R1", before: { situation: "Copies notes out by hand", feeling: "tired" }, after: { outcome: "Exports run on their own", feeling: "calm" },
    quotes: [{ text: "I export everything by hand every Friday", source: "S1" }], sources: ["S1"] }],
});
const put = (data, dir = ignoredRun()) => (fs.writeFileSync(path.join(dir, MAP), typeof data === "string" ? data : JSON.stringify(data)), dir);
const run = (args, env) => spawnSync(process.execPath, [CHECKER, ...args], { encoding: "utf8", env: env || GIT });
const check = (change) => { const m = good(); change(m); return run([put(m)]); };
function red(r, re) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.stdout.trim().split("\n").every((l) => l.startsWith("RED ")), r.stdout);
  if (re) assert.match(r.stdout, re);
}
const passes = (r) => assert.equal(r.status, 0, r.stdout + r.stderr);
const PASS = "PASS transformation map run-1: 1 rows, 1 sources. Checked: shape, references, and that each quote is found in the excerpt stored in this map, ignoring differences in spacing (excerpts are not re-fetched, so this shows the map agrees with itself, not what a source said); the map file is ignored by git.\n";

test("a valid map that git ignores passes with the exact line", () => {
  const r = run([put(good())]);
  passes(r);
  assert.equal(r.stdout, PASS);
});

const NO_TREE = "RED the checker cannot tell whether the map could be committed\n";

test("a valid map in a folder inside no git repository is refused", () => {
  const r = run([put(good(), tmp())]);
  red(r);
  assert.equal(r.stdout, NO_TREE);
  assert.doesNotMatch(r.stdout, /not inside a git work\s+tree/);
});

test("a broken .git pointer whose path reads like git's no-repository message is refused", () => {
  const dir = put(good(), tmp());
  const target = path.join(tmp(), "x not a git repository (or any parent) y").split(path.sep).join("/");
  assert.equal(spawnSync("git", ["init", "-q", "--bare", target], { env: GIT }).status, 0, "git init");
  fs.writeFileSync(path.join(target, "config"), "[broken\n");
  fs.writeFileSync(path.join(dir, ".git"), `gitdir: ${target}\n`);
  const git = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { env: GIT, encoding: "utf8" });
  assert.ok(git.status === 128 && git.stderr.includes("not a git repository (or any"), git.stderr);
  const r = run([dir]);
  red(r);
  assert.equal(r.stdout, NO_TREE);
});

test("the checker's source never reads git's error output", () => {
  assert.doesNotMatch(fs.readFileSync(CHECKER, "utf8"), /\.stderr/);
});

test("a declared conclusion anywhere is refused and named", () => {
  const keys = "band verdict evidence_status gap_known use_in apply_fixes claim_kind testimonial presented_as role kind operator_confirmed decision_ref status approved resolved_by blocks_next_stage recheck_id challenges __proto__".split(" ");
  const places = [(m) => m, (m) => m.rows[0], (m) => m.rows[0].quotes[0], (m) => m.sources[0]];
  const dir = tmp();
  for (const key of keys) for (const place of places) {
    const m = good();
    Object.defineProperty(place(m), key, { value: "x", enumerable: true });
    red(run([put(m, dir)]), new RegExp(`unexpected property "${key}"`));
  }
});

test("only id, situation, outcome and the source count reach the table", () => {
  const m = good();
  const row = m.rows[0];
  m.sources[0].excerpt = "MARKQ7 inside the excerpt MARKQ7";
  row.quotes[0].text = "MARKQ7 inside the excerpt";
  row.before.feeling = row.after.feeling = "MARKQ7";
  row.before.situation = "Sorts the notes by hand";
  row.sources = ["S1", "S1"];
  const r = run([put(m), "--table"]);
  passes(r);
  assert.ok(!r.stdout.includes("MARKQ7") && !r.stdout.includes("example.com"), r.stdout);
  assert.deepEqual(r.stdout.split("\n").filter(Boolean).slice(1), ["internal planning input; not cleared for public copy",
    "| row | situation | outcome | sources |", "| --- | --- | --- | --- |", "| R1 | Sorts the notes by hand | Exports run on their own | 1 |"]);
  m.rows[0].sources = ["S9"];
  const bad = run([put(m), "--table"]);
  red(bad);
  assert.ok(!bad.stdout.includes("| row |"));
});

test("a quote must be part of the excerpt of a source its row cites", () => {
  red(check((m) => (m.rows[0].quotes[0].text = "I export everything by hand every Monday")), /quote not found in the excerpt stored for S1/);
  passes(check((m) => (m.rows[0].quotes[0].text = "  I export   everything by hand every Friday ")));
  red(check((m) => { m.sources.push({ ...m.sources[0], id: "S2" }); m.rows[0].quotes[0].source = "S2"; }), /not one of its row's sources/);
  red(check((m) => (m.rows[0].quotes[0].text = "   ")), /quote text/);
});

test("dangling, duplicate and empty references are refused", () => {
  red(check((m) => m.rows[0].sources.push("S7")), /no source has the id S7/);
  red(check((m) => m.sources.push({ ...m.sources[0] })), /duplicate source id S1/);
  red(check((m) => m.rows.push(structuredClone(m.rows[0]))), /duplicate row id R1/);
  red(check((m) => (m.rows[0].sources = [])), /at least 1/);
});

test("hidden characters are refused and path-like text is plain data", () => {
  for (const c of ["\u00ad", "\u200b", "\u200f", "\u0007"]) {
    red(check((m) => (m.sources[0].excerpt += c)), /control or format character/);
    red(check((m) => (m.product = `Example${c}Notes`)), /control or format character/);
  }
  const m = good();
  m.product = m.rows[0].before.feeling = "..\\..\\x";
  const parent = ignoredRun();
  const dir = path.join(parent, "a", "b");
  fs.mkdirSync(dir, { recursive: true });
  passes(run([put(m, dir)]));
  assert.deepEqual(fs.readdirSync(parent), ["a"]);
  assert.deepEqual(fs.readdirSync(dir), [MAP]);
});

test("over-cap fields, bad dates, bad ids and contact details in table fields are refused", () => {
  const long = (n) => "a".repeat(n);
  const cases = [
    (m) => (m.product = long(81)), (m) => (m.run_id = "a b"), (m) => (m.run_id = long(65)), (m) => (m.sources[0].excerpt += long(2000)),
    (m) => (m.rows[0].before.situation = long(161)), (m) => (m.rows[0].after.outcome = ""), (m) => (m.rows[0].before.feeling = long(161)), (m) => (m.rows[0].after.feeling = " "),
    (m) => { m.sources[0].excerpt = m.rows[0].quotes[0].text = long(301); }, (m) => { m.sources[0].excerpt = m.rows[0].quotes[0].text = "w ".repeat(16).trim(); },
    (m) => (m.sources[0].url = "ftp://example.com"), (m) => (m.sources[0].url += long(500)), (m) => (m.sources[0].retrieved = "2026-02-30"), (m) => (m.sources[0].retrieved = "26-02-01"),
    (m) => { m.sources[0].id = m.rows[0].quotes[0].source = m.rows[0].sources[0] = "X1"; }, (m) => (m.rows[0].id = "R12345"),
    (m) => (m.rows[0].quotes = Array(6).fill(m.rows[0].quotes[0])),
    (m) => (m.sources = Array.from({ length: 201 }, (_, i) => ({ ...m.sources[0], id: `S${i + 1}` }))),
    (m) => (m.rows = Array.from({ length: 101 }, (_, i) => ({ ...m.rows[0], id: `R${i + 1}` }))),
  ];
  for (const text of ["ask @example_user", "mail a@example.com", "see http://x", "see HTTPS://x", "see www.example.com", "call (555) 010-9999", "call 555.01.09"]) {
    cases.push((m) => (m.rows[0].before.situation = text), (m) => (m.rows[0].after.outcome = text));
  }
  for (const c of cases) red(check(c));
  red(check((m) => { m.rows = [null, { quotes: 5, sources: "S1" }]; m.sources = {}; }));
});

test("the map must be one ordinary file; missing inputs exit 2", (t) => {
  const asDir = tmp();
  fs.mkdirSync(path.join(asDir, MAP));
  red(run([asDir]), /not a regular file/);
  const junction = tmp();
  fs.symlinkSync(tmp(), path.join(junction, MAP), "junction");
  red(run([junction]), /not a regular file/);
  const hard = put(good());
  fs.linkSync(path.join(hard, MAP), path.join(tmp(), "other"));
  red(run([hard]), /other hard links/);
  for (const [args, re] of [[[], /usage/], [[path.join(tmp(), "none")], /run folder/], [[tmp()], /map file/]]) {
    const r = run(args);
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stderr, re);
  }
  passes(run([put("\ufeff" + JSON.stringify(good()))]));
  red(run([put("{nope")]), /not valid JSON/);
  const linked = tmp();
  try {
    fs.symlinkSync(path.join(put(good()), MAP), path.join(linked, MAP), "file");
  } catch (e) {
    if (e.code !== "EPERM") throw e;
    return t.diagnostic("file symlink case skipped: the OS refused to create a symlink (EPERM)");
  }
  red(run([linked]), /not a regular file/);
});

function snapshot(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).map((e) => {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) return [e.name, fs.readlinkSync(p)];
    if (e.isDirectory()) return [e.name, snapshot(p)];
    return [e.name, fs.statSync(p).size, crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")];
  });
}

test("the checker changes nothing on disk, passing or failing", () => {
  for (const [product, status] of [["Example Notes", 0], ["x".repeat(81), 1]]) {
    const dir = put({ ...good(), product });
    const outside = tmp();
    fs.writeFileSync(path.join(outside, "keep.txt"), "keep");
    fs.writeFileSync(path.join(dir, "notes.txt"), "other");
    fs.symlinkSync(outside, path.join(dir, "gate-receipt.json"), "junction");
    const before = [snapshot(dir), snapshot(outside)];
    for (const args of [[dir], [dir, "--table"]]) assert.equal(run(args).status, status);
    assert.deepEqual([snapshot(dir), snapshot(outside)], before);
  }
});

test("the checker's source uses only the allowed modules and calls", () => {
  const src = fs.readFileSync(CHECKER, "utf8");
  const required = [...src.matchAll(/\brequire\b\s*(\([^)]*\))?/g)].map((m) => m[1]).sort();
  assert.deepEqual(required, ['("../lib/schema-check")', '("./transformation-map.schema.json")', '("child_process")', '("fs")', '("path")']);
  const declaration = 'const fs = require("fs");';
  assert.ok(src.includes(declaration));
  for (const m of src.replace(declaration, "").matchAll(/\bfs\b(\.\w+)?/g)) assert.match(String(m[1]), /^\.(lstatSync|realpathSync|readFileSync)$/);
  assert.equal(src.match(/readFileSync/g).length, 1);
  assert.match(src, /const \{ execFileSync \} = require\("child_process"\);/);
  const uses = src.match(/execFileSync\b[^;\n]{0,8}/g).slice(1);
  assert.ok(uses.length > 0 && uses.every((u) => u.startsWith('execFileSync("git",')), uses.join());
  assert.doesNotMatch(src, /\bimport\b|\beval\b|process\.binding/);
});

test("in a git repo the map must be ignored and untracked, and doubt is refused", () => {
  const env = GIT;
  const repo = tmp();
  const git = (...a) => assert.equal(spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { env }).status, 0, a.join(" "));
  git("init", "-q");
  const dir = path.join(repo, "runs", "r1");
  fs.mkdirSync(dir, { recursive: true });
  put(good(), dir);
  const unignored = /not ignored by git/;
  red(run([dir], env), unignored);
  red(run([dir], { ...env, GIT_DIR: path.join(repo, "nowhere") }), unignored);
  fs.writeFileSync(path.join(repo, ".gitignore"), "runs/\n");
  passes(run([dir], env));
  const noGit = { ...env };
  for (const k of Object.keys(noGit)) if (k.toUpperCase() === "PATH") delete noGit[k];
  const gitless = run([dir], { ...noGit, PATH: tmp() });
  red(gitless);
  assert.equal(gitless.stdout, NO_TREE);
  git("add", "-f", "runs/r1/" + MAP);
  git("commit", "-q", "-m", "x");
  red(run([dir], env), unignored);
  const broken = put(good(), tmp());
  fs.writeFileSync(path.join(broken, ".git"), "gitdir: ./missing\n");
  const pointed = run([broken], env);
  red(pointed);
  assert.equal(pointed.stdout, NO_TREE);
});

test("every schema keyword is one the checker enforces", () => {
  const schema = require("./transformation-map.schema.json");
  assert.doesNotThrow(() => validate(schema, {}));
  const planted = structuredClone(schema);
  planted.definitions.quote.properties.text.pattern = "x";
  assert.throws(() => validate(planted, {}), UnsupportedKeywordError);
});

function offenders(dirs) {
  return dirs.flatMap((d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : offenders([p]);
    if (!e.isFile()) return [];
    const text = fs.readFileSync(p, "utf8");
    return text.includes(MAP) && !text.includes("transformation-map-check.js") ? [p] : [];
  }));
}

test("every file that names the map file also names the checker (file name match only)", () => {
  assert.deepEqual(offenders([".claude/commands", ".claude/agents", "scripts"].map((d) => path.join(ROOT, d))), []);
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "reader.md"), `read ${MAP}`);
  assert.deepEqual(offenders([dir]), [path.join(dir, "reader.md")]);
});

test("both git calls start git from the folder of the running Node, never from a project folder", () => {
  const src = fs.readFileSync(CHECKER, "utf8");
  const calls = src.match(/execFileSync\("git",[^;]*;/g);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.endsWith(", options);")), calls.join("\n"));
  assert.equal(src.match(/\bconst options\b/g).length, 1);
  assert.match(src, /const options = \{[^;]*\bcwd: path\.dirname\(process\.execPath\)[,\s][^;]*;/);
});

test("a map file over 4 MiB is refused by its size and one of exactly 4 MiB is read", () => {
  const padded = (size) => run([put(JSON.stringify(good()).padEnd(size, " "))]);
  passes(padded(4 * 1024 * 1024));
  red(padded(4 * 1024 * 1024 + 1), /^RED the map file is larger than 4 MiB$/m);
});

test("line and paragraph separators are refused like other hidden characters", () => {
  for (const c of ["\u2028", "\u2029"]) {
    red(check((m) => (m.rows[0].before.feeling += c + "x")), /before\/feeling: contains a .*line separator/);
    red(check((m) => (m.sources[0].excerpt += c + "x")), /excerpt: contains a .*line separator/);
    red(check((m) => (m[`a${c}b`] = "x")), /a key contains a .*line separator/);
  }
});

test("markup and protocol-relative links are refused in table fields and ordinary punctuation passes", () => {
  const refused = [
    ["see [x](y)", "markup"], ["see ![x](y)", "markup"], ["a <b>bold</b> step", "markup"], ["run `x` now", "markup"],
    ["a \uff3bfull width\uff3d step", "markup"], ["see //host/path", "a link"],
  ];
  for (const [text, name] of refused) {
    red(check((m) => (m.rows[0].before.situation = text)), new RegExp(`situation: must not contain ${name}`));
    red(check((m) => (m.rows[0].after.outcome = text)), new RegExp(`outcome: must not contain ${name}`));
  }
  const plain = "Re-types the team's \"export and import\" list (by hand), twice";
  passes(check((m) => (m.rows[0].before.situation = m.rows[0].after.outcome = plain)));
});

function refusedInBoth(text, why = "") {
  for (const [side, field] of [["before", "situation"], ["after", "outcome"]]) {
    red(check((m) => (m.rows[0][side][field] = text)), new RegExp(`^RED /rows/0 ${field}: ${why}`, "m"));
  }
}

test("a table field that could render as markup, a link, a reference or a phone number is refused", async (t) => {
  const cases = ["*bold*", "_under_", "~~gone~~", "a | b", "# head", "\\*x", "&#64;team", "&amp;", "notes.example", "Node.js", "10.0.0.1",
    "555/010/0199", "+1 555 0100 99", "555 -- 010 -- 0199", "555, 010, 0199", "＊x", "done \u{1F600}", "=SUM(1)"];
  for (const text of cases) await t.test(JSON.stringify(text), () => refusedInBoth(text));
  await t.test("each new refusal says why", () => {
    refusedInBoth("a | b", "may use only letters, digits, spaces and the punctuation ");
    refusedInBoth("notes．example", "must not contain a dot between letters or digits");
    refusedInBoth("x́.example", "must not contain a dot between letters or digits");
    refusedInBoth("555, 010, 0199", "must not contain a phone-shaped number");
  });
});

test("a table field that repeats five words in a row from an excerpt is refused, and four are allowed", () => {
  const excerpt = "Honestly we can’t find any of the older meeting notes afterwards.";
  const second = { id: "S2", url: "https://example.com/b", retrieved: "2026-02-28", excerpt: "Every single week the shared list drifts apart again." };
  const planted = (side, field, text) => check((m) => {
    m.sources.push(second);
    m.sources[0].excerpt += " " + excerpt;
    m.rows[0][side][field] = text;
  });
  for (const [side, field] of [["before", "situation"], ["after", "outcome"]]) {
    const why = new RegExp(`^RED /rows/0 ${field}: repeats five or more words in a row from a stored excerpt$`, "m");
    red(planted(side, field, "Says WE  CAN'T, find any"), why);
    red(planted(side, field, "find any of the older"), why);
    red(planted(side, field, "The shared-list drifts apart, AGAIN"), why);
    passes(planted(side, field, "Says WE  CAN'T, find"));
    passes(planted(side, field, "find any of the"));
    passes(planted(side, field, "shared list drifts apart"));
  }
});

test("ordinary sentences with allowed punctuation pass the table screen", () => {
  for (const text of ["Notes pile up in folders, and they can't find them (often)!", "They want 3 to 5 tools — not 20; “fewer” is better.",
    "Is 100% of the team’s work ‘done’ – really?", "Résumé files: café notes"]) {
    passes(check((m) => (m.rows[0].before.situation = m.rows[0].after.outcome = text)));
  }
});
