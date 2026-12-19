const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { scanScript } = require("../checks/config-path-resolves");

const ROOT = path.resolve(__dirname, "..", "..");
const SHIP_LIST = process.env.SHIP_LIST_UNDER_TEST || path.join(ROOT, ".claude", "framework-manifest.json");
const SKIP = fs.existsSync(path.join(ROOT, "scripts", "mc-setup.js")) ? false : "scripts/mc-setup.js is not here (the installer is not part of a product)";

const ALLOWED = [
  {
    target: "scripts/open-source/partition-loader.js",
    reason:
      "Only the publishing repository carries the rename-map loader, and an install runs without it because each require is in a try (config-path-resolves.js:97-98, doc-ref-integrity.js:98-99) or follows an existence check of the loader (cutover-completeness.js:87 before 91, framework-purity.js:102 before 104).",
    from: ["scripts/checks/config-path-resolves.js", "scripts/checks/cutover-completeness.js", "scripts/checks/doc-ref-integrity.js", "scripts/checks/framework-purity.js"],
  },
  {
    target: "scripts/open-source/rename-mc.js",
    reason: "Only the publishing repository carries the rename tool, and an install runs without it because the one require is in a try (doc-ref-integrity.js:98-100).",
    from: ["scripts/checks/doc-ref-integrity.js"],
  },
  {
    target: "migrations/2.3.1-to-2.3.2/001-untrack-transients.js",
    reason:
      "Migrations run from the source checkout and are not installed, and nothing breaks without this one because each require follows an existence check of it (update.js:1550 before 1553, update.js:1561 before 1566) or is in a test file that checks first (untrack-force-matrix.test.js:19-20).",
    from: ["scripts/mc/update.js", "scripts/mc/untrack-force-matrix.test.js"],
    testFiles: ["scripts/mc/untrack-force-matrix.test.js"],
  },
  {
    target: "scripts/testsuite/enforce.js",
    reason: "The framework's own regression enforcer is kept out of installs, and a sprint release still closes there because an existence check of it returns first (sprint/release.js:120-122 before 125).",
    from: ["scripts/sprint/release.js"],
  },
  {
    target: "scripts/path-lint.rules.generated.json",
    reason: "These rules are generated from the paths registry rather than shipped, and path-lint uses its built-in rules without them because the require is in a try (path-lint.js:61-65).",
    from: ["scripts/path-lint.js"],
  },
  {
    target: "tests/public-repo/generator-r2.test.js",
    reason: "Only the publishing repository carries this test helper, and the one test case that needs it skips because the require follows an existence check of it (update-public-capsule.test.js:25 before 27).",
    from: ["scripts/mc/update-public-capsule.test.js"],
    testFiles: ["scripts/mc/update-public-capsule.test.js"],
  },
  {
    target: ".claude/paths.json",
    reason: "The installer generates this file, so an install has it, and its one requiring file is a test (test-sprint-full.js:39, not guarded).",
    from: ["scripts/sprint/test-sprint-full.js"],
    testFiles: ["scripts/sprint/test-sprint-full.js"],
  },
  {
    target: "scripts/watch/startup-lines.js",
    reason: "The public copy leaves the session watcher out, and session start runs without it because the require is in a try (session-start.js:797-798).",
    from: ["scripts/hooks/session-start.js"],
    leftOutOfPublicCopy: true,
  },
];

const KEYWORDS_BEFORE_PATTERN = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

function tokens(source) {
  const out = [];
  const braces = [];
  let i = source.startsWith("#!") ? source.indexOf("\n") + 1 : 0;
  const n = source.length;

  const template = () => {
    while (i < n) {
      if (source[i] === "\\") i += 2;
      else if (source[i] === "`") {
        i++;
        out.push({ type: "template" });
        return;
      } else if (source[i] === "$" && source[i + 1] === "{") {
        i += 2;
        braces.push(true);
        out.push({ type: "punct", value: "{" });
        return;
      } else i++;
    }
    throw new Error("a template is not closed");
  };

  while (i < n) {
    const c = source[i];
    const prev = out[out.length - 1];
    if (/\s/.test(c)) i++;
    else if (c === "/" && source[i + 1] === "/") {
      while (i < n && source[i] !== "\n") i++;
    } else if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) throw new Error("a comment is not closed");
      i = end + 2;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && source[j] !== c && source[j] !== "\n") j += source[j] === "\\" ? 2 : 1;
      out.push({ type: "string", value: source.slice(i + 1, j) });
      i = j + 1;
    } else if (c === "`") {
      i++;
      template();
    } else if (
      c === "/" &&
      (!prev || (prev.type === "punct" && prev.value !== ")" && prev.value !== "]") || (prev.type === "word" && KEYWORDS_BEFORE_PATTERN.has(prev.value)))
    ) {
      let j = i + 1;
      let inClass = false;
      while (j < n && source[j] !== "\n" && (inClass || source[j] !== "/")) {
        if (source[j] === "\\") j++;
        else if (source[j] === "[") inClass = true;
        else if (source[j] === "]") inClass = false;
        j++;
      }
      out.push({ type: "pattern" });
      i = j + 1;
    } else if (/[A-Za-z0-9_$\u0080-\uffff]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$\u0080-\uffff]/.test(source[j])) j++;
      out.push({ type: "word", value: source.slice(i, j) });
      i = j;
    } else if (c === "}" && braces.length && braces[braces.length - 1]) {
      braces.pop();
      out.push({ type: "punct", value: "}" });
      i++;
      template();
    } else {
      if (c === "{") braces.push(false);
      if (c === "}") braces.pop();
      out.push({ type: "punct", value: c });
      i++;
    }
  }
  if (braces.includes(true)) throw new Error("a template is not closed");
  return out;
}

function requiresOf(source) {
  const t = tokens(source);
  const is = (k, value) => t[k] && t[k].type === "punct" && t[k].value === value;
  const literals = [];
  let computed = 0;
  for (let k = 0; k < t.length; k++) {
    if (t[k].type !== "word" || t[k].value !== "require" || !is(k + 1, "(")) continue;
    if (is(k - 1, ".") && !is(k - 2, ".")) continue;
    if (t[k + 2] && t[k + 2].type === "string" && is(k + 3, ")")) literals.push(t[k + 2].value);
    else computed++;
  }
  return { literals, computed };
}

const isFile = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

const nameForms = (target) =>
  /\.(js|cjs|mjs|json)$/.test(target)
    ? [target]
    : [target, `${target}.js`, `${target}.json`, `${target}.node`, `${target}/index.js`, `${target}/index.json`, `${target}/index.node`];

function resolveFrom(from, literal, root = ROOT) {
  const base = path.resolve(root, path.dirname(from), literal);
  const found = nameForms(base).find(isFile);
  return found ? path.relative(root, found).split(path.sep).join("/") : null;
}

test("the require reader reads code, not comments, strings or patterns", () => {
  const source = [
    "// require('./in-a-comment')",
    "/* require('./in-a-block') */",
    "const s = \"require('./in-a-string')\";",
    "const p = /require\\('\\.\\/in-a-pattern'\\)/;",
    "const t = `require('./in-a-template') ${require('./inside-a-template')}`;",
    "const a = require('./plain'), b = require(name), c = x.require('./a-method');",
    "const d = { ...require('../spread') }, e = 4 / 2; require(`./quoted`);",
  ].join("\n");
  assert.deepStrictEqual(requiresOf(source), { literals: ["./inside-a-template", "./plain", "../spread"], computed: 2 });
});

function unguardedRequires(source, from, target) {
  const found = scanScript(source).requires.filter((r) => {
    if (!r.spec.startsWith("./") && !r.spec.startsWith("../")) return false;
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), r.spec));
    return nameForms(base).includes(target);
  });
  if (!found.length) return [`no require of ${target} is left in the file`];
  return found.filter((r) => !r.guard).map((r) => `line ${r.line}: require("${r.spec}") is not in a try block and no existsSync() check comes before it`);
}

test("the guard reader tells a guarded require of a target from a bare one", () => {
  const from = "scripts/a.js";
  const target = "scripts/gen.json";
  const inTry = 'let r = null;\ntry {\n  r = require("./gen.json");\n} catch {\n  r = null;\n}\n';
  const afterCheck = 'const fs = require("fs");\nif (!fs.existsSync(path.join(__dirname, "gen.json"))) {\n  return;\n}\nconst r = require("./gen.json");\n';
  const bare = 'const r = require("./gen.json");\n';
  const tryRemoved = 'let r = null;\n{\n  r = require("./gen.json");\n}\n';
  const otherTarget = 'try {\n  require("./other.json");\n} catch {}\nconst r = require("./gen.json");\n';
  assert.deepStrictEqual(unguardedRequires(inTry, from, target), []);
  assert.deepStrictEqual(unguardedRequires(afterCheck, from, target), []);
  assert.strictEqual(unguardedRequires(bare, from, target).length, 1);
  assert.strictEqual(unguardedRequires(tryRemoved, from, target).length, 1);
  assert.strictEqual(unguardedRequires(otherTarget, from, target).length, 1, "a try around another require guards nothing here");
  assert.strictEqual(unguardedRequires("const x = 1;\n", from, target).length, 1, "a file that no longer requires the target is not guarded");
});

function guardReport(root, allowed) {
  const problems = [];
  let read = 0;
  for (const a of allowed) {
    for (const from of a.from) {
      if ((a.testFiles || []).includes(from)) continue;
      read++;
      problems.push(...unguardedRequires(fs.readFileSync(path.join(root, from), "utf8"), from, a.target).map((p) => `${from} -> ${a.target}: ${p}`));
    }
  }
  return { read, problems };
}

test("a listed exception whose require is not inside a try is reported by the guard check", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shipped-requires-guard-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "a.js"), "const m = require(\"./optional\");\nmodule.exports = m;\n");
  fs.writeFileSync(path.join(root, "b.js"), "let m = null;\ntry {\n  m = require(\"./optional\");\n} catch {\n  m = null;\n}\nmodule.exports = m;\n");
  const bare = guardReport(root, [{ target: "optional.js", reason: "r", from: ["a.js"] }]);
  assert.strictEqual(bare.read, 1);
  assert.strictEqual(bare.problems.length, 1);
  assert.match(bare.problems[0], /a\.js -> optional\.js: line 1: require\("\.\/optional"\) is not in a try block/);
  assert.deepStrictEqual(guardReport(root, [{ target: "optional.js", reason: "r", from: ["b.js"] }]).problems, []);
});

test("every listed exception that ships is read again: each of its requires of the target is guarded", () => {
  const { read, problems } = guardReport(ROOT, ALLOWED);
  assert.ok(read > 0, "nothing was read");
  assert.deepStrictEqual(problems, []);
  for (const a of ALLOWED) for (const f of a.testFiles || []) assert.ok(a.from.includes(f), `${f} is named as a test file but is not listed in from`);
});


function checkShipped(root, entries, allowed) {
  const shipped = new Set(entries.map((e) => e.dest));
  const misses = [];
  const computed = [];
  const absent = [];
  const allowedLines = [];
  const used = new Set();
  const read = new Set();
  let files = 0;
  let checked = 0;
  for (const entry of entries) {
    if (!/\.c?js$/.test(entry.dest)) continue;
    const from = path.join(root, entry.src);
    if (!isFile(from)) {
      absent.push(entry.dest);
      continue;
    }
    files++;
    read.add(entry.dest);
    let found;
    try {
      found = requiresOf(fs.readFileSync(from, "utf8"));
    } catch (err) {
      misses.push(`${entry.dest} could not be read for requires: ${err.message}`);
      continue;
    }
    if (found.computed) computed.push(`${entry.dest} (${found.computed})`);
    for (const literal of found.literals) {
      if (!literal.startsWith("./") && !literal.startsWith("../")) continue;
      checked++;
      const resolved = resolveFrom(entry.dest, literal, root);
      if (resolved && shipped.has(resolved)) continue;
      const named = path.posix.join(path.posix.dirname(entry.dest), literal);
      const names = resolved ? [resolved] : nameForms(named);
      const exception = allowed.find((a) => names.includes(a.target) && a.from.includes(entry.dest));
      if (exception) {
        used.add(`${exception.target} <- ${entry.dest}`);
        allowedLines.push(`allowed: ${exception.target} (${exception.reason})`);
        continue;
      }
      misses.push(`${entry.dest} requires ${literal} -> ${resolved || "nothing"} (not shipped)`);
    }
  }
  const stale = allowed.flatMap((a) => a.from.map((from) => ({ pair: `${a.target} <- ${from}`, from, shipsHere: a.leftOutOfPublicCopy === true && shipped.has(a.target) })))
    .filter(({ pair, from, shipsHere }) => read.has(from) && !used.has(pair) && !shipsHere)
    .map(({ pair }) => `a listed exception is no longer needed: remove it: ${pair}`);
  return { misses, stale, computed, absent, allowed: allowedLines, files, checked };
}

test("an absent, named, guarded optional target is allowed by its listed exception, and a miss without it", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shipped-requires-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "a.js"), "let m = null;\ntry {\n  m = require(\"./missing\");\n} catch {\n  m = null;\n}\nmodule.exports = m;\n");
  const entries = [{ src: "a.js", dest: "a.js" }];
  const listed = [{ target: "missing.js", reason: "the copy leaves it out", from: ["a.js"] }];
  const withList = checkShipped(root, entries, listed);
  assert.deepStrictEqual(withList.misses, []);
  assert.deepStrictEqual(withList.stale, []);
  const without = checkShipped(root, entries, []);
  assert.strictEqual(without.misses.length, 1);
  assert.match(without.misses[0], /a\.js requires \.\/missing/);
  assert.deepStrictEqual(checkShipped(root, entries, [{ target: "other.js", reason: "r", from: ["not-here.js"] }]).stale, []);
  assert.strictEqual(checkShipped(root, entries, [...listed, { target: "other.js", reason: "r", from: ["a.js"] }]).stale.length, 1);
});

function optionalFixture(t, listedTarget) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shipped-requires-forms-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "a.js"), "let m = null;\ntry {\n  m = require(\"./optional\");\n} catch {\n  m = null;\n}\nmodule.exports = m;\n");
  return checkShipped(root, [{ src: "a.js", dest: "a.js" }], [{ target: listedTarget, reason: "left out of this copy", from: ["a.js"] }]);
}

test("an extensionless guarded require is allowed by a listed optional/index.json, which Node tries", (t) => {
  const r = optionalFixture(t, "optional/index.json");
  assert.deepStrictEqual(r.misses, []);
  assert.deepStrictEqual(r.stale, []);
});

test("an extensionless guarded require is a miss when only optional.cjs is listed, which Node does not try", (t) => {
  const r = optionalFixture(t, "optional.cjs");
  assert.strictEqual(r.misses.length, 1);
  assert.match(r.misses[0], /a\.js requires \.\/optional/);
});

test("an exception marked as left out of the public copy is not stale where its target ships, and covers the guarded miss where it does not", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shipped-requires-copy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "a.js"), "let m = null;\ntry {\n  m = require(\"./optional\");\n} catch {\n  m = null;\n}\nmodule.exports = m;\n");
  fs.writeFileSync(path.join(root, "optional.js"), "module.exports = 1;\n");
  const marked = [{ target: "optional.js", reason: "the public copy leaves it out", from: ["a.js"], leftOutOfPublicCopy: true }];
  const unmarked = [{ target: "optional.js", reason: "the public copy leaves it out", from: ["a.js"] }];
  const both = [{ src: "a.js", dest: "a.js" }, { src: "optional.js", dest: "optional.js" }];
  const here = checkShipped(root, both, marked);
  assert.deepStrictEqual(here.misses, []);
  assert.deepStrictEqual(here.stale, []);
  assert.strictEqual(checkShipped(root, both, unmarked).stale.length, 1);
  fs.rmSync(path.join(root, "optional.js"));
  const only = [{ src: "a.js", dest: "a.js" }];
  const there = checkShipped(root, only, marked);
  assert.deepStrictEqual(there.misses, []);
  assert.deepStrictEqual(there.stale, []);
  assert.strictEqual(there.allowed.length, 1);
  assert.strictEqual(checkShipped(root, only, []).misses.length, 1);
  fs.writeFileSync(path.join(root, "a.js"), "module.exports = 1;\n");
  assert.strictEqual(checkShipped(root, only, marked).stale.length, 1);
  assert.strictEqual(guardReport(root, marked).problems.length, 1);
});

test("every relative require of a shipped script points at a shipped file", { skip: SKIP }, (t) => {
  const list = JSON.parse(fs.readFileSync(SHIP_LIST, "utf8"));
  const entries = Object.values(list.assets).flat();
  const r = checkShipped(ROOT, entries, ALLOWED);
  for (const line of new Set(r.allowed)) t.diagnostic(line);
  t.diagnostic(`files read ${r.files}, requires checked ${r.checked}, misses ${r.misses.length}, allowed ${r.allowed.length}`);
  t.diagnostic(`computed requires, not checked: ${r.computed.join(", ") || "none"}`);
  if (r.absent.length) t.diagnostic(`listed but not in this tree, not read: ${r.absent.join(", ")}`);
  assert.ok(r.files > 0 && r.checked > 0, "nothing was checked");
  const failures = [...r.misses, ...r.stale];
  assert.strictEqual(failures.length, 0, `\n${failures.join("\n")}\n`);
});
