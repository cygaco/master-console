const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { ensureManagedBlock } = require("./ensure-gitignore-line");

const SPEC = { start: "# >>> test block >>>", end: "# <<< test block <<<", lines: ["a/", "b/"] };

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-gitignore-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function failWritesPartway(t) {
  const real = fs.writeFileSync;
  fs.writeFileSync = function (target, data, ...rest) {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    real.call(fs, target, bytes.subarray(0, Math.floor(bytes.length / 2)), ...rest);
    const e = new Error("no space left on device");
    e.code = "ENOSPC";
    throw e;
  };
  t.after(() => {
    fs.writeFileSync = real;
  });
}

test("a failed write leaves the old .gitignore as it was and no temp file behind", (t) => {
  const dir = scratch(t);
  const file = path.join(dir, ".gitignore");
  const old = `my-rule/\n${SPEC.start}\nold-line/\n${SPEC.end}\nother-rule/\n`;
  fs.writeFileSync(file, old);
  failWritesPartway(t);
  const res = ensureManagedBlock(dir, SPEC);
  fs.writeFileSync = Object.getPrototypeOf(fs).writeFileSync || fs.writeFileSync;
  assert.strictEqual(res.status, "not-written");
  assert.strictEqual(fs.readFileSync(file, "utf8"), old);
  assert.deepStrictEqual(fs.readdirSync(dir), [".gitignore"]);
});

test("a stale block is replaced and the rules around it are kept", (t) => {
  const dir = scratch(t);
  const file = path.join(dir, ".gitignore");
  fs.writeFileSync(file, `my-rule/\n${SPEC.start}\nold-line/\n${SPEC.end}\nother-rule/\n`);
  assert.strictEqual(ensureManagedBlock(dir, SPEC).status, "updated");
  assert.strictEqual(fs.readFileSync(file, "utf8"), `my-rule/\n${SPEC.start}\na/\nb/\n${SPEC.end}\nother-rule/\n`);
  assert.deepStrictEqual(fs.readdirSync(dir), [".gitignore"]);
});
