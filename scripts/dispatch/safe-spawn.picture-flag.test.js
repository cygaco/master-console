"use strict";
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const safeSpawn = require("./safe-spawn");

const LINKS = [];
const TEMP = [];
test.after(() => {
  for (const l of LINKS) { try { fs.unlinkSync(l); } catch { } }
  for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (p) => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p))); TEMP.push(d); return d; };
const png = (dir, name) => { const f = path.join(dir, name); fs.writeFileSync(f, "png"); return f; };
const link = (target, at) => { fs.symlinkSync(target, at, "junction"); LINKS.push(at); return at; };
const pictureFolder = () => { const dir = tmp("mc-picture-"); return { dir, images: [png(dir, "1.png"), png(dir, "2.png")] }; };
const is = (dir, images) => safeSpawn.isPictureWorkFolder(dir, images);

test("a fresh temporary folder holding its one or two pictures is a picture folder", () => {
  const { dir, images } = pictureFolder();
  assert.strictEqual(is(dir, images), true, "two pictures");
  assert.strictEqual(is(dir, images.slice(0, 1)), true, "one picture");
});

test("the project folder and a folder of another name are not picture folders", () => {
  const root = safeSpawn.PROJECT_ROOT;
  assert.strictEqual(is(root, [path.join(root, "package.json")]), false, "the project");
  for (const prefix of ["mc-pictures-", "picture-", "mc-picture-x-"]) {
    const dir = tmp(prefix);
    assert.strictEqual(is(dir, [png(dir, "1.png")]), false, prefix);
  }
  const { dir, images } = pictureFolder();
  assert.strictEqual(is(path.relative(process.cwd(), dir), images), false, "a relative folder");
});

test("a folder that is a link, or stands under a link, is not a picture folder", () => {
  const real = pictureFolder();
  const at = link(real.dir, path.join(os.tmpdir(), `mc-picture-${crypto.randomBytes(3).toString("hex")}`));
  assert.strictEqual(is(at, [path.join(at, "1.png")]), false, "a link");
  const holder = tmp("holder-");
  const nested = path.join(holder, "mc-picture-abc123");
  fs.mkdirSync(nested);
  png(nested, "1.png");
  const via = link(holder, path.join(os.tmpdir(), `via-${crypto.randomBytes(6).toString("hex")}`));
  const under = path.join(via, "mc-picture-abc123");
  assert.strictEqual(is(under, [path.join(under, "1.png")]), false, "under a link");
  assert.strictEqual(is(nested, [path.join(nested, "1.png")]), false, "not directly in the temporary folder");
});

test("a picture outside the folder, three pictures, none, or a picture that is not a plain file are refused", () => {
  const { dir, images } = pictureFolder();
  const other = png(tmp("other-"), "1.png");
  assert.strictEqual(is(dir, [images[0], other]), false, "outside");
  assert.strictEqual(is(dir, [...images, png(dir, "3.png")]), false, "three");
  assert.strictEqual(is(dir, []), false, "none");
  assert.strictEqual(is(dir, [path.join(dir, "missing.png")]), false, "missing");
  fs.mkdirSync(path.join(dir, "d.png"));
  assert.strictEqual(is(dir, [path.join(dir, "d.png")]), false, "a folder");
});

function throughLinkedTemp(t, fn) {
  const real = tmp("realtemp-");
  const outside = png(tmp("outside-"), "1.png");
  const at = path.join(os.tmpdir(), `templink-${crypto.randomBytes(6).toString("hex")}`);
  try { link(real, at); } catch (e) { t.skip(`no link can be made here: ${e.code || e.message}`); return; }
  const names = ["TEMP", "TMP", "TMPDIR"];
  const saved = names.map((n) => process.env[n]);
  for (const n of names) process.env[n] = at;
  try {
    assert.strictEqual(os.tmpdir(), at, "the temporary folder is named through the link");
    const dir = path.join(real, "mc-picture-abc123");
    fs.mkdirSync(dir);
    fn({ real, at, dir, image: png(dir, "1.png"), outside });
  } finally {
    names.forEach((n, i) => { if (saved[i] === undefined) delete process.env[n]; else process.env[n] = saved[i]; });
  }
}

const passes = (image) => safeSpawn.assertArgs("codex", ["exec", "--sandbox", "read-only", "-i", image, "-"]);

test("a picture reached by the real path of a linked temporary folder is accepted", (t) => {
  throughLinkedTemp(t, ({ at, dir, image }) => {
    assert.strictEqual(is(dir, [image]), true, "the picture folder");
    assert.deepStrictEqual(passes(image).violations, [], "by the real path");
    assert.deepStrictEqual(passes(path.join(at, "mc-picture-abc123", "1.png")).violations, [], "by the linked name");
  });
});

test("with a linked temporary folder, a picture through a link below it or outside it is still refused", (t) => {
  throughLinkedTemp(t, ({ real, at, dir, outside }) => {
    const held = tmp("held-");
    png(held, "x.png");
    link(held, path.join(dir, "sub"));
    for (const base of [real, at]) {
      assert.strictEqual(passes(path.join(base, "mc-picture-abc123", "sub", "x.png")).ok, false, `a link below ${base}`);
    }
    fs.mkdirSync(path.join(real, "kept"));
    png(path.join(real, "kept"), "y.png");
    link(path.join(real, "kept"), path.join(real, "alias"));
    assert.strictEqual(passes(path.join(real, "alias", "y.png")).ok, false, "a link that stays inside");
    assert.strictEqual(passes(outside).ok, false, "outside the project and the temporary folder");
  });
});

const NOWHERE = () => ({ path: path.join(tmp("nowhere-"), "no-such-tool"), npmPrefix: null });
const FLAG = "--skip-git-repo-check";
const argvFor = (images) => ["exec", "--sandbox", "read-only", FLAG, ...images.flatMap((i) => ["-i", i]), "-"];

function bothSpawns(args, cwd) {
  const out = path.join(tmp("spawn-out-"), "out.txt");
  const opts = { resolve: NOWHERE(), ...(cwd ? { cwd } : {}) };
  const results = [safeSpawn.safeSpawnSync("codex", args, opts), safeSpawn.safeSpawnFile("codex", args, { ...opts, outFile: out })];
  assert.ok(!fs.existsSync(out), "nothing was started");
  return results;
}

test("the flag with pictures from their own picture folder passes the check", () => {
  const { dir, images } = pictureFolder();
  for (const r of bothSpawns(argvFor(images), dir)) assert.strictEqual(r.reason, "tool_resolution_refused", `${r.reason} ${r.violations || r.detail}`);
});

test("the flag with no picture is refused before anything starts", () => {
  const { dir } = pictureFolder();
  for (const r of bothSpawns(argvFor([]), dir)) assert.strictEqual(r.reason, "picture_flag_refused", `${r.reason} ${r.violations || r.detail}`);
});

test("the flag with pictures but the project as the working folder, or none given, is refused", () => {
  const { images } = pictureFolder();
  for (const cwd of [safeSpawn.PROJECT_ROOT, null]) {
    for (const r of bothSpawns(argvFor(images), cwd)) assert.strictEqual(r.reason, "picture_flag_refused", `${r.reason} ${r.violations || r.detail}`);
  }
});

test("the argument list carries the flag only with a picture", () => {
  const { buildProviderArgv } = require("../hooks/lib/providers");
  const { images } = pictureFolder();
  const withPictures = buildProviderArgv("openai", "gpt-6.3-astra", [], { role: "design-lead", images }).argv;
  assert.ok(withPictures.includes(FLAG), withPictures.join(" "));
  assert.ok(withPictures.indexOf(FLAG) < withPictures.indexOf("-i"), "not among the picture values");
  const without = buildProviderArgv("openai", "gpt-6.3-astra", [], { role: "design-lead" }).argv;
  assert.ok(!without.includes(FLAG), without.join(" "));
});

const briefFolder = (prefix = "mc-design-") => {
  const dir = tmp(prefix);
  fs.writeFileSync(path.join(dir, "prompt.txt"), "brief");
  return dir;
};

function refusedFrom(cwd, what, images = []) {
  for (const r of bothSpawns(argvFor(images), cwd)) assert.strictEqual(r.reason, "picture_flag_refused", `${what}: ${r.reason} ${r.violations || r.detail}`);
}

test("the flag with no picture from a fresh folder holding only its brief passes the check", () => {
  const dir = briefFolder();
  assert.strictEqual(safeSpawn.isOwnWorkFolder(dir), true);
  for (const r of bothSpawns(argvFor([]), dir)) assert.strictEqual(r.reason, "tool_resolution_refused", `${r.reason} ${r.violations || r.detail}`);
});

test("the flag with no picture is refused from the project, the temporary folder or a folder of another name", () => {
  refusedFrom(safeSpawn.PROJECT_ROOT, "the project");
  refusedFrom(os.tmpdir(), "the temporary folder");
  refusedFrom(null, "no folder given");
  for (const prefix of ["mc-picture-", "mc-designs-", "design-", "mc-design-x-"]) refusedFrom(briefFolder(prefix), prefix);
  assert.strictEqual(safeSpawn.isOwnWorkFolder(path.relative(process.cwd(), briefFolder())), false, "a relative folder");
});

test("the flag with no picture is refused when the folder holds anything but a plain brief", () => {
  const second = briefFolder();
  fs.writeFileSync(path.join(second, "AGENTS.md"), "x");
  refusedFrom(second, "a second file");
  refusedFrom(tmp("mc-design-"), "no brief");
  const other = tmp("mc-design-");
  fs.writeFileSync(path.join(other, "brief.txt"), "brief");
  refusedFrom(other, "another file name");
  const folder = tmp("mc-design-");
  fs.mkdirSync(path.join(folder, "prompt.txt"));
  refusedFrom(folder, "the brief is a folder");
});

test("the flag with no picture is refused from a folder nested deeper or reached through a link", () => {
  const nested = path.join(tmp("holder-"), "mc-design-abc123");
  fs.mkdirSync(nested);
  fs.writeFileSync(path.join(nested, "prompt.txt"), "brief");
  refusedFrom(nested, "one level deeper");
  const at = link(briefFolder(), path.join(os.tmpdir(), `mc-design-${crypto.randomBytes(3).toString("hex")}`));
  refusedFrom(at, "a link");
});

test("the flag with no picture is refused when the brief is a link", (t) => {
  const outside = path.join(tmp("outside-"), "brief.txt");
  fs.writeFileSync(outside, "brief");
  const dir = tmp("mc-design-");
  try { fs.symlinkSync(outside, path.join(dir, "prompt.txt"), "file"); } catch (e) { return t.skip(`no file link can be made here: ${e.code || e.message}`); }
  refusedFrom(dir, "a linked brief");
});

test("the flag with pictures from a brief's own folder is refused", () => {
  const dir = briefFolder();
  refusedFrom(dir, "pictures beside the brief", [png(dir, "1.png")]);
});

test("a call from its own folder carries the flag only on a reading call", () => {
  const { buildProviderArgv } = require("../hooks/lib/providers");
  const built = buildProviderArgv("openai", "gpt-6.3-astra", [], { role: "design-lead", ownFolder: true });
  assert.ok(built.argv && built.argv.includes(FLAG), JSON.stringify(built));
  assert.ok(!built.argv.includes("-i"), built.argv.join(" "));
  const writing = buildProviderArgv("openai", "gpt-6.3-astra", [], { role: "backend-builder", ownFolder: true });
  assert.strictEqual(writing.fail, true, JSON.stringify(writing));
  assert.match(writing.error, /only on a reading call/);
  const not = buildProviderArgv("openai", "gpt-6.3-astra", [], { role: "design-lead", ownFolder: false });
  assert.ok(!not.argv.includes(FLAG), not.argv.join(" "));
});
