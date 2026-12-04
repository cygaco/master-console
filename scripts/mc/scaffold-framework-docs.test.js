const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const core = require("./scaffold-core");

const S = core.FRAMEWORK_BLOCK_START;
const E = core.FRAMEWORK_BLOCK_END;

function scratch(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mc-docs-test-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const mcRoot = path.join(base, "mc");
  const target = path.join(base, "project");
  fs.mkdirSync(mcRoot);
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(mcRoot, "CLAUDE.md"), "# Framework\nFramework rule.\n");
  const lines = [];
  const log = (status, msg) => lines.push(`${status}: ${msg}`);
  return { base, mcRoot, target, lines, log };
}

function run(p, bytes) {
  const file = path.join(p.target, "CLAUDE.md");
  fs.writeFileSync(file, bytes);
  const before = fs.readFileSync(file);
  core.installFrameworkDocs({ target: p.target, mcRoot: p.mcRoot, log: p.log });
  return { before, after: fs.readFileSync(file) };
}

const malformed = {
  "two start markers": `mine\n${S}\nold\n${E}\n${S}\nmore\n`,
  "two end markers": `mine\n${S}\nold\n${E}\nmy text\n${E}\n`,
  "end marker before the start marker": `mine\n${E}\nmy text\n${S}\nold\n`,
  "start marker without an end marker": `mine\n${S}\nmy own text below\n`,
  "end marker without a start marker": `mine\nmy text\n${E}\n`,
};
for (const [title, text] of Object.entries(malformed)) {
  test(`${title}: the file is left byte for byte as it is, with one line saying why`, (t) => {
    const p = scratch(t);
    const { before, after } = run(p, text);
    assert.ok(before.equals(after));
    const said = p.lines.filter((l) => l.includes("CLAUDE.md: left as it is"));
    assert.strictEqual(said.length, 1, p.lines.join("\n"));
  });
}

test("a marker quoted inside a line is not a marker", (t) => {
  const p = scratch(t);
  const { after } = run(p, `mine\n> ${S} quoted\n`);
  const text = after.toString("utf8");
  assert.ok(text.startsWith(`mine\n> ${S} quoted\n`));
  assert.ok(text.includes(`\n${S}\n# Framework`));
});

test("a UTF-16 CLAUDE.md stays byte for byte as it is", (t) => {
  const p = scratch(t);
  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("My rule: café\n", "utf16le")]);
  const { before, after } = run(p, bytes);
  assert.ok(before.equals(after));
  assert.ok(p.lines.some((l) => l.includes("not UTF-8 text")));
});

test("a cp1252 CLAUDE.md stays byte for byte as it is", (t) => {
  const p = scratch(t);
  const { before, after } = run(p, Buffer.concat([Buffer.from("My rule: caf"), Buffer.from([0xe9]), Buffer.from("\n")]));
  assert.ok(before.equals(after));
  assert.ok(p.lines.some((l) => l.includes("not UTF-8 text")));
});

test("a UTF-8 file with a byte-order mark gets the block and keeps the mark", (t) => {
  const p = scratch(t);
  const { after } = run(p, Buffer.from("﻿mine\n", "utf8"));
  assert.deepStrictEqual([...after.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.ok(after.toString("utf8").includes(S));
});

test("a CLAUDE.md that is a folder does not stop the install", (t) => {
  const p = scratch(t);
  fs.mkdirSync(path.join(p.target, "CLAUDE.md"));
  core.installFrameworkDocs({ target: p.target, mcRoot: p.mcRoot, log: p.log });
  assert.ok(fs.statSync(path.join(p.target, "CLAUDE.md")).isDirectory());
  assert.ok(p.lines.some((l) => l.includes("CLAUDE.md: left as it is")));
});

test("a well-formed block is refreshed in place and the text around it is kept", (t) => {
  const p = scratch(t);
  const { after } = run(p, `top\r\n${S}\r\nold\r\n${E}\r\nbottom\r\n`);
  assert.strictEqual(after.toString("utf8"), `top\r\n${S}\r\n# Framework\r\nFramework rule.\r\n${E}\r\nbottom\r\n`);
});

test("a CLAUDE.md that is a link out of the project is not written through", (t) => {
  const p = scratch(t);
  const outside = path.join(p.base, "outside.md");
  fs.writeFileSync(outside, "outside text\n");
  try {
    fs.symlinkSync(outside, path.join(p.target, "CLAUDE.md"), "file");
  } catch {
    t.skip("cannot create a file symlink here");
    return;
  }
  core.installFrameworkDocs({ target: p.target, mcRoot: p.mcRoot, log: p.log });
  assert.strictEqual(fs.readFileSync(outside, "utf8"), "outside text\n");
  assert.ok(p.lines.some((l) => l.includes("CLAUDE.md: left as it is")));
});

test("a project folder that is a junction out of the project is not written through", (t) => {
  const p = scratch(t);
  const outsideDir = path.join(p.base, "outside-dir");
  fs.mkdirSync(outsideDir);
  const link = path.join(p.target, "linked");
  fs.symlinkSync(outsideDir, link, "junction");
  assert.ok(core.refusedLink(p.target, path.join(link, "file.json"), p.log));
  assert.deepStrictEqual(fs.readdirSync(outsideDir), []);
});

test("the up-to-date line is not printed when another doc was left as it is", (t) => {
  const p = scratch(t);
  fs.writeFileSync(path.join(p.mcRoot, "AGENTS.md"), "# Alex Agent System\nAgents.\n");
  core.installFrameworkDocs({ target: p.target, mcRoot: p.mcRoot, log: p.log });
  fs.writeFileSync(path.join(p.target, "AGENTS.md"), Buffer.from("# mine\n", "utf16le"));
  p.lines.length = 0;
  core.installFrameworkDocs({ target: p.target, mcRoot: p.mcRoot, log: p.log });
  assert.ok(p.lines.some((l) => l.includes("AGENTS.md: left as it is")), p.lines.join("\n"));
  assert.ok(!p.lines.some((l) => l.includes("Framework docs are up to date")), p.lines.join("\n"));
});

test("the up-to-date line is printed when every doc is current", (t) => {
  const p = scratch(t);
  core.installFrameworkDocs({ target: p.target, mcRoot: p.mcRoot, log: p.log });
  p.lines.length = 0;
  core.installFrameworkDocs({ target: p.target, mcRoot: p.mcRoot, log: p.log });
  assert.ok(p.lines.some((l) => l.includes("Framework docs are up to date")), p.lines.join("\n"));
});
