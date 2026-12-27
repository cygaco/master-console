"use strict";
const test = require("node:test");
const assert = require("node:assert");
const WIN = { skip: process.platform !== "win32" && "the move is proven on Windows only" };
const fs = require("fs");
const path = require("path");
const os = require("os");
const tp = require("./test-places");
const P = require("./paths");

const guard = tp.leakGuard();
const iso = tp.isolate();
test.after(() => { iso.restore(); guard.check(); });

test("MoveRefusal carries a plain text and a code", () => {
  const e = new P.MoveRefusal("no", 3);
  assert.ok(e instanceof Error);
  assert.strictEqual(e.message, "no");
  assert.strictEqual(e.code, 3);
  assert.strictEqual(new P.MoveRefusal("x").code, 1);
});

test("platformGate: allows win32, refuses every other platform with one plain line", () => {
  assert.strictEqual(P.platformGate("win32"), null);
  for (const plat of ["linux", "darwin", "freebsd"]) {
    const t = P.platformGate(plat);
    assert.match(t, /Windows only/);
    assert.ok(!t.includes("\n"));
  }
});

test("key is case-insensitive and slash-insensitive; isInside is segment-bounded", () => {
  assert.strictEqual(P.key("C:\\Work\\App"), P.key("c:/work/app/"));
  assert.ok(P.isInside("C:/work/app/sub/x", "C:/Work/App"));
  assert.ok(P.isInside("C:/work/app", "C:/work/app"));
  assert.ok(!P.isInside("C:/work/app-two", "C:/work/app"));
  assert.ok(!P.isInside("C:/work", "C:/work/app"));
});

test("spellings gives the JSON, backslash, forward and Git Bash forms", WIN, () => {
  const s = P.spellings("C:/Work/App");
  assert.deepStrictEqual(s, ["C:\\\\Work\\\\App", "C:\\Work\\App", "C:/Work/App", "/c/Work/App"]);
});

test("dataName turns every non-alphanumeric of the backslash path into a dash", WIN, () => {
  assert.strictEqual(P.dataName("C:/Work/My App_1"), "C--Work-My-App-1");
});

test("driveOf lowercases the drive root", () => {
  assert.strictEqual(P.driveOf("D:/x/y"), path.parse(path.resolve("D:/x/y")).root.toLowerCase());
});

test("aliasProblem: null for a missing path and a real folder; text for a link", (t) => {
  const real = fs.mkdtempSync(path.join(fs.realpathSync.native(iso.root), "al-"));
  assert.strictEqual(P.aliasProblem(path.join(real, "nope")), null);
  assert.strictEqual(P.aliasProblem(real), null);
  const link = path.join(path.dirname(real), "lnk-" + path.basename(real));
  try {
    fs.symlinkSync(real, link, "junction");
  } catch (e) {
    return t.skip("cannot create a link here: " + e.code);
  }
  assert.match(P.aliasProblem(link), /not its own real name/);
});

test("makeRewriter rewrites all four spellings and counts them", WIN, () => {
  const rw = P.makeRewriter("C:/Work/App", "C:/Work/New");
  const text = [
    "C:\\\\Work\\\\App\\\\x",
    "C:\\Work\\App\\y",
    "C:/Work/App/z",
    "/c/Work/App/w",
  ].join(" ");
  const r = rw(text);
  assert.strictEqual(r.count, 4);
  assert.strictEqual(r.text, ["C:\\\\Work\\\\New\\\\x", "C:\\Work\\New\\y", "C:/Work/New/z", "/c/Work/New/w"].join(" "));
});

test("makeRewriter leaves other folders alone: longer names, copies, backups, prefixes in a word", () => {
  const rw = P.makeRewriter("C:/Work/App", "C:/Work/New");
  for (const same of ["C:/Work/App-old", "C:/Work/App_backup", "C:/Work/App~1", "C:/Work/App copy", "C:/Work/App backup/x", "xC:/Work/App", "C:/Work/Apple"]) {
    const r = rw(same);
    assert.strictEqual(r.count, 0, same);
    assert.strictEqual(r.text, same);
  }
});

test("makeRewriter leaves a sibling folder whose name starts the same alone, in every spelling", () => {
  const rw = P.makeRewriter("C:/work/app", "C:/work/new");
  const siblings = [
    "C:/work/app staging", "C:/work/app v2", "C:/work/app-old", "C:/work/app.bak", "C:/work/app staging/x",
    "C:/work/app. staging", "C:/work/app.v2", "see C:/work/app. staging", "C:\\work\\app. staging", "/c/work/app. staging", "C:/work/app: staging",
    "C:\\work\\app staging", "C:\\\\work\\\\app v2\\\\x", "/c/work/app staging", "/c/work/app-old",
    '"C:/work/app staging"', "/my-dir/c/work/app", "/my-dir/c/work/app/x", "--x-C:/work/app", "name.C:/work/app/y",
  ];
  for (const same of siblings) {
    const r = rw(same);
    assert.strictEqual(r.count, 0, same);
    assert.strictEqual(r.text, same);
  }
});

test("makeRewriter rewrites the whole value, a prefix ending at a separator, and the quoted forms", WIN, () => {
  const rw = P.makeRewriter("C:/work/app", "C:/work/new");
  const cases = [
    ["C:/work/app", "C:/work/new"],
    ["C:/work/app/sub", "C:/work/new/sub"],
    ["C:\\work\\app\\sub", "C:\\work\\new\\sub"],
    ["C:\\work\\app", "C:\\work\\new"],
    ["c:/WORK/app/sub", "C:/work/new/sub"],
    ['"C:/work/app"', '"C:/work/new"'],
    ["'C:/work/app'", "'C:/work/new'"],
    ['{"a":"C:\\\\work\\\\app"}', '{"a":"C:\\\\work\\\\new"}'],
    ["file:///C:/work/app/x", "file:///C:/work/new/x"],
    ["/c/work/app", "/c/work/new"],
    ["/c/other:/c/work/app/bin", "/c/other:/c/work/new/bin"],
    ["x=C:/work/app\nnext", "x=C:/work/new\nnext"],
    ["node C:/work/app/run.js", "node C:/work/new/run.js"],
  ];
  for (const [input, want] of cases) {
    const r = rw(input);
    assert.strictEqual(r.count, 1, input);
    assert.strictEqual(r.text.toLowerCase(), want.toLowerCase(), input);
  }
});

test("makeRewriter leaves a path that ends in a dot alone and counts one inside quotes", WIN, () => {
  const rw = P.makeRewriter("C:/Work/App", "C:/Work/New");
  const dotted = rw("see C:/Work/App.");
  assert.strictEqual(dotted.count, 0);
  assert.strictEqual(dotted.text, "see C:/Work/App.");
  assert.strictEqual(rw('"C:/Work/App"').count, 1);
  assert.strictEqual(rw("C:/Work/App.old").count, 0);
  assert.strictEqual(rw("is it C:/Work/App? ").count, 0);
});

test("makeRewriter leaves a sibling whose name ends in a dot or colon byte-identical, in every spelling", () => {
  const rw = P.makeRewriter("C:/work/app", "C:/work/new");
  const spell = { json: "C:\\\\work\\\\app", back: "C:\\work\\app", fwd: "C:/work/app", bash: "/c/work/app" };
  for (const [style, sp] of Object.entries(spell)) {
    for (const end of [".", ":"]) {
      const cases = [sp + end, "x " + sp + end + "\nnext", '"' + sp + end + '"', "x " + sp + end];
      for (const text of cases) {
        const r = rw(text);
        assert.strictEqual(r.count, 0, style + " " + JSON.stringify(text));
        assert.strictEqual(r.text, text, style + " " + JSON.stringify(text));
      }
    }
  }
});

test("makeRewriter is case-insensitive and repeatable (no shared regex state)", WIN, () => {
  const rw = P.makeRewriter("C:/Work/App", "C:/Work/New");
  assert.strictEqual(rw("c:/work/app/x c:/work/app/y").count, 2);
  assert.strictEqual(rw("c:/work/app/x c:/work/app/y").count, 2);
});

test("os import kept honest: the helper records the real home before isolation", () => {
  assert.ok(typeof tp.REAL_HOME === "string" && tp.REAL_HOME.length > 0);
  assert.notStrictEqual(path.resolve(os.homedir()).toLowerCase(), path.resolve(tp.REAL_HOME).toLowerCase());
});
