"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const cat = require("./catalog");

const MEMBERS = [
  "session/turbo", "turbo", "permissions/authorized", "scan/turbo-spend",
  "mode/adhoc", "mode/oneshot", "mode/solo", "mode/sprint", "session/resume",
  "hooks/add", "hooks/disable", "karpathy/run", "mc/uninstall", "mc/permissions",
];

const EXCEPTIONS = {
  "mc/setup": "The guided setup may be started by the model by decision; its one permission route is the /mc:permissions procedure.",
};

function denyOf(text, slug) {
  const r = cat.readFrontmatter(text);
  return cat.denyClassOf([slug], r.fm, r.body, r.flagged, r.values);
}

test("every permission-writing skill that ships is deny-class through its flag", () => {
  let checked = 0;
  for (const m of MEMBERS) {
    const f = path.join(ROOT, ".claude", "commands", ...m.split("/")) + ".md";
    if (!fs.existsSync(f)) continue;
    const d = denyOf(fs.readFileSync(f, "utf8"), m.replace(/\//g, ":"));
    assert.ok(d && d.kind === "flag" && d.flag === "disable-model-invocation", `${m} must carry disable-model-invocation: true (got ${JSON.stringify(d)})`);
    checked++;
  }
  assert.ok(checked > 0, "no member found");
});

test("removing the flag from a member makes it startable again (the check has teeth)", () => {
  const f = path.join(ROOT, ".claude", "commands", "session", "turbo.md");
  if (!fs.existsSync(f)) return;
  const stripped = fs.readFileSync(f, "utf8").replace(/^disable-model-invocation:\s*true\s*\r?\n/m, "");
  assert.strictEqual(denyOf(stripped, "session:turbo"), null, "without the flag /session:turbo has no deny word, so the model could start it");
});

const ROUTE_WORDS = /permissions\/grant\.js|permissions\/ask-first\.js|turbo\/apply\.js|permissions\.allow|permissions\.deny|\bautoMode\b|trust-my-repos|authorized\.js|authorization store/i;
const SETTINGS_WRITE = /\b(?:updat\w*|writ\w*|edit\w*|strip\w*|rewrit\w*|overwrit\w*|restor\w*|patch\w*|mov(?:e|es|ed|ing)|remov\w*|modif\w*|append\w*)\b[^\n]{0,80}settings(?:\.local)?\.json/i;
const directRoutes = (text) => [ROUTE_WORDS, SETTINGS_WRITE].map((re) => re.exec(text)).filter(Boolean).map((m) => m[0]);

const targetsOf = () => [...MEMBERS, ...Object.keys(EXCEPTIONS)];
function viaListed(text) {
  const hits = [];
  for (const t of targetsOf()) {
    const [ns, name] = t.includes("/") ? t.split("/") : [null, t];
    const slash = ns ? `/${ns}:${name}` : `/${name}`;
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const asPath = new RegExp(esc(`.claude/commands/${t}.md`));
    const asCarry = new RegExp(`\\b(?:carry(?:ing)? out|follow|execute|perform)\\b[^\\n]{0,80}${esc(slash)}(?![\\w:-])`, "i");
    if (asPath.test(text) || asCarry.test(text)) hits.push(t);
  }
  return hits;
}

const mdFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const f = path.join(dir, e.name);
  return e.isDirectory() ? mdFiles(f) : e.name.endsWith(".md") ? [f] : [];
});

function unlisted(dir, listed) {
  const out = [];
  for (const f of mdFiles(dir)) {
    const slug = path.relative(dir, f).replace(/\\/g, "/").replace(/\.md$/, "");
    if (listed.includes(slug)) continue;
    const text = fs.readFileSync(f, "utf8");
    if (directRoutes(text).length || viaListed(text).length) out.push(f);
  }
  return out;
}

const shipped = (slug) => {
  const f = path.join(ROOT, ".claude", "commands", ...slug.split("/")) + ".md";
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null;
};

for (const ex of Object.keys(EXCEPTIONS)) {
  test(`exception ${ex} names none of the write routes`, () => {
    const text = shipped(ex);
    if (text === null) return;
    assert.deepStrictEqual(directRoutes(text), [], `${ex} names a write route`);
  });

  test(`exception ${ex} has one permission route: the /mc:permissions procedure`, () => {
    const text = shipped(ex);
    if (text === null) return;
    assert.ok(text.includes(".claude/commands/mc/permissions.md"), `${ex} must name .claude/commands/mc/permissions.md`);
  });

  test(`exception ${ex}: doc pin (not the control) - the step waits for the person's own answer, and with no person nothing is granted`, () => {
    const text = shipped(ex);
    if (text === null) return;
    assert.match(text, /wait for the person's own answer/i);
    assert.match(text, /no person to answer[^.]*nothing is granted/i);
  });

  test(`exception ${ex}: a planted write route makes the check fail (the check has teeth)`, () => {
    const text = shipped(ex);
    if (text === null) return;
    assert.ok(directRoutes(text + "\nnode scripts/mc/permissions/grant.js default\n").length > 0, "grant.js line not caught");
    assert.ok(directRoutes(text + "\nnode scripts/mc/permissions/ask-first.js\n").length > 0, "ask-first.js line not caught");
  });
}

test("no command file names a write route unless it is a member or a named exception", () => {
  const bad = unlisted(path.join(ROOT, ".claude", "commands"), targetsOf());
  assert.deepStrictEqual(bad.map((f) => path.relative(ROOT, f)), [], "add each to MEMBERS (with the flag) or to EXCEPTIONS with its reason");
});

test("the completeness scan has teeth: a planted route and a planted route through setup both fail with their path", () => {
  const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "perm-scan-"));
  try {
    fs.mkdirSync(path.join(tmp, "x"));
    fs.writeFileSync(path.join(tmp, "x", "route.md"), "---\ndescription: planted\n---\nRun `node scripts/mc/permissions/grant.js default`.\n");
    fs.writeFileSync(path.join(tmp, "x", "via.md"), "---\ndescription: planted\n---\nCarry out the procedure of /mc:setup (`.claude/commands/mc/setup.md`).\n");
    fs.writeFileSync(path.join(tmp, "x", "carry.md"), "---\ndescription: planted\n---\nCarry out /mc:setup for the person.\n");
    fs.writeFileSync(path.join(tmp, "x", "read.md"), "---\ndescription: planted\n---\nRead .claude/commands/mc/permissions.md and do what it says.\n");
    fs.writeFileSync(path.join(tmp, "x", "clean.md"), "---\ndescription: planted\n---\nPrints a greeting.\n");
    const bad = unlisted(tmp, targetsOf()).map((f) => path.basename(f)).sort();
    assert.deepStrictEqual(bad, ["carry.md", "read.md", "route.md", "via.md"]);
    const named = unlisted(tmp, targetsOf()).map((f) => /(route|via|carry|read)\.md$/.test(f));
    assert.ok(named.every(Boolean));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
