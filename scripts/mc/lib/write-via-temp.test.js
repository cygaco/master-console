"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { writeViaTemp, assertUnchanged } = require("./write-via-temp");
const { sha256File } = require("../transaction");

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wvt-"));
  const f = { dir, file: path.join(dir, "live.md"), release: async () => {} };
  t.after(async () => {
    await f.release();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.writeFileSync(f.file, "old\n");
  return f;
}

function failRename(t, code, times = Infinity) {
  const real = fs.renameSync;
  const calls = { renames: 0 };
  t.mock.method(fs, "renameSync", (from, to) => {
    calls.renames += 1;
    if (calls.renames <= times) throw Object.assign(new Error(`${code}: injected`), { code });
    return real(from, to);
  });
  return calls;
}

const onlyTheFile = (f) => assert.deepStrictEqual(fs.readdirSync(f.dir), ["live.md"], "no temp file left");

for (const code of ["EPERM", "EBUSY", "EACCES"]) {
  test(`a rename that fails twice with ${code} is retried and then succeeds, re-checking before every try`, (t) => {
    const f = fixture(t);
    const calls = failRename(t, code, 2);
    let checks = 0;
    writeViaTemp(f.file, Buffer.from("new\n"), () => (checks += 1));
    assert.strictEqual(fs.readFileSync(f.file, "utf8"), "new\n");
    assert.strictEqual(checks, 3);
    assert.strictEqual(calls.renames, 3);
    onlyTheFile(f);
  });
}

test("a rename that keeps failing is tried 6 times, then throws, leaving the bytes and no temp file", (t) => {
  const f = fixture(t);
  const calls = failRename(t, "EPERM");
  const started = Date.now();
  assert.throws(() => writeViaTemp(f.file, Buffer.from("new\n")), { code: "EPERM" });
  const took = Date.now() - started;
  assert.strictEqual(calls.renames, 6);
  assert.ok(took >= 3000 && took < 5000, `took ${took} ms`);
  assert.strictEqual(fs.readFileSync(f.file, "utf8"), "old\n");
  onlyTheFile(f);
});

test("a file that changes between tries stops the write at once and keeps the change", (t) => {
  const f = fixture(t);
  const calls = failRename(t, "EPERM");
  const seen = sha256File(f.file);
  let checks = 0;
  assert.throws(
    () =>
      writeViaTemp(f.file, Buffer.from("new\n"), () => {
        checks += 1;
        if (checks === 2) fs.writeFileSync(f.file, "edited\n");
        assertUnchanged(f.file, "live.md", seen);
      }),
    { code: "ECHANGED" },
  );
  assert.strictEqual(checks, 2);
  assert.strictEqual(calls.renames, 1);
  assert.strictEqual(fs.readFileSync(f.file, "utf8"), "edited\n");
  onlyTheFile(f);
});

test("a rename that fails with another error code is not retried", (t) => {
  const f = fixture(t);
  const calls = failRename(t, "EXDEV");
  assert.throws(() => writeViaTemp(f.file, Buffer.from("new\n")), { code: "EXDEV" });
  assert.strictEqual(calls.renames, 1);
  assert.strictEqual(fs.readFileSync(f.file, "utf8"), "old\n");
  onlyTheFile(f);
});

const powershell =
  process.platform === "win32" &&
  spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], { windowsHide: true }).status === 0;
const heldSkip =
  process.platform !== "win32"
    ? "only Windows refuses a rename over a held-open file"
    : powershell
      ? false
      : "powershell.exe is not available here";

const HOLDER = [
  "$s = [System.IO.File]::Open($env:HOLD_FILE, 'Open', 'Read', 'Read')",
  "[System.IO.File]::WriteAllText($env:HOLD_MARKER, 'held')",
  "$end = [DateTime]::UtcNow.AddMilliseconds([int]$env:HOLD_MS)",
  "while ([DateTime]::UtcNow -lt $end -and -not [System.IO.File]::Exists($env:HOLD_RELEASE)) { Start-Sleep -Milliseconds 20 }",
  "$s.Close()",
].join("; ");

function hold(f, ms) {
  const side = fs.mkdtempSync(path.join(os.tmpdir(), "wvt-hold-"));
  const marker = path.join(side, "held");
  const release = path.join(side, "release");
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", HOLDER], {
    env: { ...process.env, HOLD_FILE: f.file,HOLD_MARKER: marker, HOLD_RELEASE: release, HOLD_MS: String(ms) },
    stdio: "ignore",
    windowsHide: true,
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  f.release = async () => {
    fs.writeFileSync(release, "");
    await exited;
    fs.rmSync(side, { recursive: true, force: true });
  };
  const deadline = Date.now() + 30_000;
  while (!fs.existsSync(marker)) {
    assert.ok(Date.now() < deadline, "the holder never opened the file");
    sleepSync(10);
  }
}

function countRenames(t) {
  const real = fs.renameSync;
  const calls = { renames: 0 };
  t.mock.method(fs, "renameSync", (from, to) => {
    calls.renames += 1;
    return real(from, to);
  });
  return calls;
}

test("a file held open for a moment is written once the holder lets go", { skip: heldSkip }, (t) => {
  const f = fixture(t);
  const seen = sha256File(f.file);
  const calls = countRenames(t);
  hold(f, 700);
  writeViaTemp(f.file, Buffer.from("new\n"), () => assertUnchanged(f.file, "live.md", seen));
  assert.strictEqual(fs.readFileSync(f.file, "utf8"), "new\n");
  assert.ok(calls.renames > 1, "the first try was refused by the holder");
  onlyTheFile(f);
});

test("a file held open past the last try keeps its bytes and no temp file is left", { skip: heldSkip }, (t) => {
  const f = fixture(t);
  const calls = countRenames(t);
  hold(f, 30_000);
  assert.throws(() => writeViaTemp(f.file, Buffer.from("new\n")), (e) => ["EPERM", "EBUSY", "EACCES"].includes(e.code));
  assert.strictEqual(calls.renames, 6);
  assert.strictEqual(fs.readFileSync(f.file, "utf8"), "old\n");
  onlyTheFile(f);
});
