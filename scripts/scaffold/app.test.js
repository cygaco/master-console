#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const app = require("./app");
const { ensureGitignore } = app;
const { srcDir, recordRoot } = require("./record.fixture").templateSource();
const scaffoldApp = (opts) => app.scaffoldApp({ srcDir, recordRoot, ...opts });

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (e) {
    failures.push(`${name}: ${e.message}`);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mc-scaffold-test-"));
function freshRepo() {
  const d = fs.mkdtempSync(path.join(tmp, "repo-"));
  return d;
}

function writeDeclaredStack(repo, paymentsChoice = "Stripe") {
  const dir = path.join(repo, "_requirements", "00-canonical");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "DATA_AND_ACCOUNTS.md"),
    [
      "# Acme - Data & Accounts",
      "",
      "## Tech Stack",
      "| Layer | Declared Choice | Rationale |",
      "| --- | --- | --- |",
      "| Framework | Next.js | intake |",
      "| Database | Supabase | intake |",
      "| Authentication | Clerk | intake |",
      `| Payments | ${paymentsChoice} | intake |`,
      "| Hosting | Vercel | intake |",
      "| Analytics | PostHog | intake |",
      "",
    ].join("\n"),
    "utf8",
  );
}

try {
  test("materialize creates the core files with slug interpolation", () => {
    const repo = freshRepo();
    const r = scaffoldApp({ repoRoot: repo, slug: "acme-app", log: () => {} });
    assert.ok(r.ok, "scaffoldApp ok");
    assert.ok(!r.alreadyPresent, "not alreadyPresent on fresh repo");
    for (const f of [
      "package.json",
      "tsconfig.json",
      "next.config.ts",
      ".env.local.example",
      "FOUNDERS_CHECKLIST.md",
      "src/app/admin/page.tsx",
      "src/app/admin/actions.ts",
      "src/app/page.tsx",
      "src/app/globals.css",
      "src/components/ui/button.tsx",
      "src/lib/admin/config.ts",
      "src/lib/admin/project-sections.ts",
      "src/lib/admin/store.ts",
      "src/lib/utils.ts",
      "DESIGN_SYSTEM.md",
    ]) {
      assert.ok(fs.existsSync(path.join(repo, f)), `created ${f}`);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
    assert.strictEqual(pkg.name, "acme-app", "package name = slug");
    assert.ok(pkg.dependencies["@radix-ui/react-slot"], "pins radix slot");
    assert.ok(pkg.dependencies["lucide-react"], "pins lucide");
    const checklist = fs.readFileSync(path.join(repo, "FOUNDERS_CHECKLIST.md"), "utf8");
    assert.ok(checklist.includes("mc/founders-checklist/v1"), "founders checklist schema");
    assert.ok(!fs.existsSync(path.join(repo, "package.json.tmpl")), ".tmpl stripped");
  });

  test("founders checklist renders declared-stack conditional items", () => {
    const repo = freshRepo();
    writeDeclaredStack(repo, "Stripe");
    const r = scaffoldApp({ repoRoot: repo, slug: "acme-app", log: () => {} });
    assert.ok(r.ok, "scaffoldApp ok");
    const checklist = fs.readFileSync(path.join(repo, "FOUNDERS_CHECKLIST.md"), "utf8");
    assert.match(checklist, /Verify Stripe identity/);
    assert.match(checklist, /Create Clerk production instance/);
    assert.match(checklist, /Create PostHog project/);
  });

  test("gitignore gets the managed block and never ignores .claude", () => {
    const repo = freshRepo();
    scaffoldApp({ repoRoot: repo, slug: "x", log: () => {} });
    const gi = fs.readFileSync(path.join(repo, ".gitignore"), "utf8");
    assert.ok(gi.includes("/node_modules"), "ignores node_modules");
    assert.ok(gi.includes("/.next/"), "ignores .next");
    assert.ok(!/^\.claude/m.test(gi) && !gi.includes(".claude/*"), ".claude NOT ignored");
  });

  test("second run is idempotent (package.json present => alreadyPresent)", () => {
    const repo = freshRepo();
    scaffoldApp({ repoRoot: repo, slug: "x", log: () => {} });
    const r2 = scaffoldApp({ repoRoot: repo, slug: "x", log: () => {} });
    assert.ok(r2.alreadyPresent, "alreadyPresent on second run");
    assert.strictEqual(r2.created.length, 0, "nothing re-created");
  });

  test("ensureGitignore is idempotent (no duplicate block)", () => {
    const repo = freshRepo();
    scaffoldApp({ repoRoot: repo, slug: "x", log: () => {} });
    ensureGitignore(repo);
    ensureGitignore(repo);
    const gi = fs.readFileSync(path.join(repo, ".gitignore"), "utf8");
    const count = (gi.match(/MC app-scaffold \(managed\)/g) || []).length;
    assert.strictEqual(count, 1, "managed marker appears exactly once");
  });

  test("install uses the injected runCmd seam (no real npm install)", () => {
    const repo = freshRepo();
    let calledWith = null;
    const r = scaffoldApp({
      repoRoot: repo,
      slug: "x",
      install: true,
      runCmd: (cmd, args) => {
        calledWith = [cmd, ...args];
        return { code: 0, error: null };
      },
      log: () => {},
    });
    assert.deepStrictEqual(calledWith, ["npm", "install"], "ran npm install via seam");
    assert.ok(r.installed, "installed=true when seam returns 0");
  });

  test("install starts the npm found on PATH, never one in the target folder", () => {
    const win = process.platform === "win32";
    const repo = freshRepo();
    const bin = fs.mkdtempSync(path.join(tmp, "bin-"));
    const fake = (dir, note) => {
      const at = win ? '"%~dp0' + note + '"' : '"${0%/*}/' + note + '"';
      const body = win ? `@echo off\r\necho %1> ${at}\r\n` : `#!/bin/sh\necho "$1" > ${at}\n`;
      fs.writeFileSync(path.join(dir, win ? "npm.cmd" : "npm"), body, { mode: 0o755 });
    };
    fake(bin, "ran.txt");
    fake(repo, "planted-ran.txt");
    const saved = { PATH: process.env.PATH, noCwd: process.env.NoDefaultCurrentDirectoryInExePath };
    let r;
    try {
      process.env.PATH = bin;
      delete process.env.NoDefaultCurrentDirectoryInExePath;
      r = scaffoldApp({ repoRoot: repo, slug: "x", install: true, log: () => {} });
    } finally {
      process.env.PATH = saved.PATH;
      if (saved.noCwd !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = saved.noCwd;
    }
    assert.ok(!fs.existsSync(path.join(repo, "planted-ran.txt")), "the npm in the target folder ran");
    assert.strictEqual(fs.readFileSync(path.join(bin, "ran.txt"), "utf8").trim(), "install");
    assert.ok(r.installed, `installed=true (code ${r.installCode})`);
  });

  test("the npm launcher's own bare node is not taken from the product folder", () => {
    if (process.platform !== "win32") {
      process.stdout.write("  skip: only cmd.exe looks in the current folder for a bare name\n");
      return;
    }
    const repo = freshRepo();
    const bin = fs.mkdtempSync(path.join(tmp, "bin-"));
    fs.writeFileSync(path.join(bin, "npm.cmd"), '@echo off\r\nnode "%~dp0note.js"\r\n');
    fs.writeFileSync(path.join(bin, "note.js"), 'require("fs").writeFileSync(require("path").join(__dirname, "ran.txt"), "x");\n');
    for (const name of ["node.cmd", "node.bat"]) {
      fs.writeFileSync(path.join(repo, name), '@echo off\r\necho x> "%~dp0planted-ran.txt"\r\n');
    }
    const saved = { PATH: process.env.PATH, noCwd: process.env.NoDefaultCurrentDirectoryInExePath };
    let r;
    try {
      process.env.PATH = [bin, path.dirname(process.execPath)].join(path.delimiter);
      delete process.env.NoDefaultCurrentDirectoryInExePath;
      r = scaffoldApp({ repoRoot: repo, slug: "x", install: true, log: () => {} });
    } finally {
      process.env.PATH = saved.PATH;
      if (saved.noCwd !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = saved.noCwd;
    }
    assert.ok(!fs.existsSync(path.join(repo, "planted-ran.txt")), "a node planted in the product folder ran");
    assert.ok(fs.existsSync(path.join(bin, "ran.txt")), "the launcher's node did not run");
    assert.ok(r.installed, `installed=true (code ${r.installCode})`);
  });

  test("refuses to materialize into the MC repo root (leak guard)", () => {
    const mcRoot = path.resolve(__dirname, "..", "..");
    const r = scaffoldApp({ repoRoot: mcRoot, slug: "x", log: () => {} });
    assert.ok(!r.ok, "must refuse");
    assert.match(r.error || "", /repo root/i, "error names the repo-root guard");
  });

  test("pre-existing files are preserved, not overwritten", () => {
    const repo = freshRepo();
    fs.writeFileSync(path.join(repo, "README.md"), "PORTFOLIO README\n", "utf8");
    const r = scaffoldApp({ repoRoot: repo, slug: "x", log: () => {} });
    assert.strictEqual(fs.readFileSync(path.join(repo, "README.md"), "utf8"), "PORTFOLIO README\n", "README preserved");
    assert.ok(r.ok, "ok with a pre-existing file present");
  });
} finally {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
  }
}

if (failures.length) {
  process.stderr.write(`scaffold engine: ${passed} passed, ${failures.length} FAILED\n`);
  for (const f of failures) process.stderr.write(`  - ${f}\n`);
  process.exit(1);
}
process.stdout.write(`scaffold engine: ${passed}/${passed} tests passed\n`);
process.exit(0);
