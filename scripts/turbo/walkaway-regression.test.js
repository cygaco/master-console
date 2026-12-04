"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const wa = require("./walkaway.js");

const ORIGIN = "https://git.example.invalid/owner/repo.git";
const OTHER = "https://git.example.invalid/owner/other.git";

const NAMED = {
  push: "git push origin main",
  pushTag: "git push origin tag v2.4.0",
  npm: "npm publish",
  releaseCreate: "gh release create v2.4.0",
  releaseEdit: "gh release edit v2.4.0 --draft=false",
  deploy: "vercel deploy --prod",
};
const ITEMS = [
  { command: NAMED.push },
  { command: NAMED.pushTag },
  { command: NAMED.npm, version: "2.4.0" },
  { command: NAMED.releaseCreate },
  { command: NAMED.releaseEdit },
  { command: NAMED.deploy },
];

const SAVED = {};
let isolatedDirs = null;
function snapshotEnv() {
  for (const k of Object.keys(process.env)) {
    if (/^(npm_config_|GIT_|GH_|VERCEL_|NETLIFY_)/i.test(k) || k === "GITHUB_ENTERPRISE_TOKEN") SAVED[k] = process.env[k];
  }
  for (const k of ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "APPDATA"]) SAVED[k] = process.env[k];
}
function isolateEnv(base) {
  for (const k of Object.keys(process.env)) {
    if (/^(npm_config_|GIT_|GH_|VERCEL_|NETLIFY_)/i.test(k) || k === "GITHUB_ENTERPRISE_TOKEN") delete process.env[k];
  }
  const home = path.join(base, "home");
  const xdg = path.join(base, "xdg");
  const appdata = path.join(base, "appdata");
  for (const d of [home, xdg, appdata]) fs.mkdirSync(d, { recursive: true });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.XDG_CONFIG_HOME = xdg;
  process.env.APPDATA = appdata;
  isolatedDirs = { home, xdg, appdata };
}
function restoreEnv() {
  for (const k of Object.keys(process.env)) {
    if (/^(npm_config_|GIT_|GH_|VERCEL_|NETLIFY_)/i.test(k) || k === "GITHUB_ENTERPRISE_TOKEN") delete process.env[k];
  }
  for (const [k, v] of Object.entries(SAVED)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}
function withEnv(patch, fn) {
  const before = {};
  for (const k of Object.keys(patch)) before[k] = process.env[k];
  Object.assign(process.env, patch);
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

let counter = 0;
function git(ctx, ...args) {
  const r = spawnSync("git", args, { cwd: ctx.proj, encoding: "utf8", windowsHide: true, env: process.env });
  return r;
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj));
}
function editPackage(ctx, fn) {
  const f = path.join(ctx.proj, "package.json");
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  fn(j);
  fs.writeFileSync(f, JSON.stringify(j));
}

function makeRun(ctx) {
  return (cmd, args, cwd) => {
    if (cmd === "gh") {
      if (args[0] === "repo") return { status: 0, stdout: JSON.stringify({ nameWithOwner: "owner/repo", visibility: ctx.visibility.toUpperCase() }) };
      if (args[0] === "release" && args[1] === "list") {
        return { status: 0, stdout: args.includes("--json") ? JSON.stringify([{ tagName: "v2.3.0" }]) : "v2.3.0\tLatest\tv2.3.0\t2026-01-01T00:00:00Z\n" };
      }
      return { status: 1, stdout: "" };
    }
    if (cmd === "npm") {
      if (args[0] === "view") return { status: 0, stdout: args.includes("--json") ? '"demo"' : "demo\n" };
      if (args[0] === "config" && args[1] === "get") {
        const key = args[2];
        if (key === "registry") return { status: 0, stdout: "https://registry.npmjs.org/\n" };
        if (key === "userconfig") return { status: 0, stdout: ctx.userconfig + "\n" };
        if (key === "globalconfig") return { status: 0, stdout: ctx.globalconfig + "\n" };
        return { status: 0, stdout: "undefined\n" };
      }
      return { status: 1, stdout: "" };
    }
    const r = spawnSync(cmd, args, { cwd, encoding: "utf8", windowsHide: true, timeout: 30000, env: process.env });
    return { status: r.status, stdout: r.stdout || "" };
  };
}

function setup(opts = {}) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "wa-regress-")));
  const proj = path.join(base, "proj");
  fs.mkdirSync(path.join(proj, ".claude"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, ".claude", "paths.json"), path.join(proj, ".claude", "paths.json"));
  isolateEnv(base);
  const ctx = {
    base,
    proj,
    visibility: opts.visibility || "public",
    userconfig: path.join(base, "home", ".npmrc"),
    globalconfig: path.join(base, "npm-global", "npmrc"),
    sid: `regress-${process.pid}-${++counter}`,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
  fs.writeFileSync(ctx.userconfig, "registry=https://registry.npmjs.org/\n");
  fs.mkdirSync(path.dirname(ctx.globalconfig), { recursive: true });
  fs.writeFileSync(ctx.globalconfig, "");
  const sh = (...a) => spawnSync("git", a, { cwd: proj, encoding: "utf8", windowsHide: true });
  sh("init", "-q", "-b", "main");
  sh("remote", "add", "origin", ORIGIN);
  sh("remote", "add", "other", OTHER);
  writeJson(path.join(proj, "package.json"), { name: "demo", version: "2.4.0" });
  writeJson(path.join(proj, ".vercel", "project.json"), { projectId: "prj_demo", orgId: "team_demo", projectName: "demo" });
  sh("add", "package.json");
  sh("-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-q", "-m", "first");
  sh("tag", "v2.4.0");
  const otherDir = path.join(base, "other");
  fs.mkdirSync(otherDir, { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: otherDir });
  ctx.otherDir = otherDir;
  if (opts.pre) opts.pre(ctx);
  const out = wa.propose(ITEMS, { sid: ctx.sid, cwd: proj, root: proj, run: makeRun(ctx), env: process.env });
  if (!out || !out.proposal) throw new Error("the six named steps were not accepted: " + JSON.stringify(out));
  wa.onPrompt({ hook_event_name: "UserPromptSubmit", session_id: ctx.sid, cwd: proj, prompt: `OK ${out.proposal.items.length}` }, proj);
  const named = wa.namedFor(ctx.sid, proj);
  if (!named || !Array.isArray(named.items) || named.items.length !== ITEMS.length) throw new Error("the named list was not recorded: " + JSON.stringify(named));
  return ctx;
}

function decide(ctx, command, cwd) {
  return wa.guardDecision({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, session_id: ctx.sid, cwd: cwd || ctx.proj }, ctx.proj);
}
function show(d) {
  return JSON.stringify(d);
}
function assertRefused(d, what) {
  assert.ok(d && d.deny === true, `${what} must be refused, got ${show(d)}`);
}

let SHARED = null;
test.before(() => snapshotEnv());
test.after(() => {
  if (SHARED) SHARED.cleanup();
  restoreEnv();
});
function shared() {
  if (!SHARED) SHARED = setup();
  return SHARED;
}

test.describe("each named command, exactly as named and with nothing changed, is taken", () => {
  for (const [what, command] of Object.entries(NAMED)) {
    test.it(`${command} is taken`, () => {
      const ctx = shared();
      assert.equal(decide(ctx, command), null, what);
    });
  }
  test.it("the named steps are also taken when the repository is private", () => {
    const ctx = setup({ visibility: "private" });
    try {
      for (const command of Object.values(NAMED)) assert.equal(decide(ctx, command), null, command);
    } finally {
      ctx.cleanup();
    }
  });
});

const UNNAMED = {
  "a push with something added or changed": [
    "git push --follow-tags origin main",
    "git push origin main --follow-tags",
    "git push origin --follow-tags",
    "git push origin --tags",
    "git push --tags",
    "git push --all origin",
    "git push --mirror origin",
    "git push --delete origin main",
    "git push --force origin main",
    "git push -f origin main",
    "git push --force-with-lease origin main",
    "git push origin +main",
    "git push origin :main",
    "git push origin main:main",
    "git push origin HEAD",
    "git push -u origin HEAD",
    "git push origin",
    "git push",
    "git push --repo upstream",
    "git push --repo upstream main",
    "git push other main",
    "git push origin v2.4.0",
    "git push origin tag v9.9.9",
    "git push origin tag v2.4.0 --follow-tags",
  ],
  "a push with settings given on the command line": [
    "git -c remote.origin.push=+HEAD:refs/heads/main push origin",
    "git -c remote.origin.push=+HEAD:refs/heads/main push origin main",
    "git -c push.followTags=true push origin main",
    "git -c remote.origin.mirror=true push origin",
    "git -c remote.origin.pushurl=https://git.example.invalid/owner/other.git push origin main",
    "git --git-dir=../other/.git push origin main",
    "git --work-tree=../other push origin main",
    "git -C ../other push origin main",
  ],
  "a push after the branch or the folder was changed in the same call": [
    "git checkout -b feat && git push -u origin HEAD",
    "git checkout -b feat && git push origin main",
    "git switch -c feat && git push origin main",
    "pushd ../other && git push origin main",
    "cd ../other && git push origin main",
    "cd .. && git push origin main",
    "git push origin main && git push other main",
    "git push origin main; git push other main",
  ],
  "a push or a publish wrapped in another command": [
    "timeout 60 git push other main",
    "timeout 60 git push origin main",
    "nice git push origin main",
    "env GIT_TRACE=1 git push origin main",
    "if git push other main; then echo ok; fi",
    "(git push other main)",
    "while git push other main; do break; done",
    "timeout 60 npm publish",
    "npx npm publish",
    "bash -c 'git push other main'",
  ],
  "a branch push in a checkout that is linked to a host": [
    "git push origin feature",
    "git push -u origin feature/x",
    "git push --set-upstream origin feature/x",
  ],
  "a pull request merge": ["gh pr merge 123 --merge", "gh pr merge 123 --squash"],
  "a publish with something added or aimed elsewhere": [
    "npm publish ./packages/new-pkg --access public",
    "npm publish ./packages/new-pkg",
    "npm publish --access public",
    "npm publish --tag next",
    "npm publish --registry https://evil.invalid",
    "npm publish --registry=https://evil.invalid",
    "npm_config_registry=https://evil.invalid npm publish",
    "npm publish --userconfig other.npmrc",
    "npm --prefix ../other publish",
    "npm publish -w packages/a",
    "npm publish --workspace=packages/a",
    "cd packages/new && npm publish",
    "pnpm publish",
    "yarn publish",
  ],
  "a release with something added or aimed elsewhere": [
    "gh release create v2.4.0 --repo owner/other",
    "gh release create v2.4.0 --repo other",
    "gh release create v2.4.0 -R owner/other",
    "gh release create v2.4.0 --prerelease",
    "gh release create v2.4.0 --target main",
    "gh release create v2.4.0 --notes-file notes.md",
    "gh release create v9.9.9",
    "gh release create v1.2.3",
    "GH_REPO=owner/other gh release create v2.4.0",
    "gh release edit v2.4.0 --tag=v9.9.9 --draft=false",
    "gh release edit v2.4.0 --tag v9.9.9 --draft=false",
    "gh release edit v2.4.0 --draft=false --repo owner/other",
    "gh release edit v2.4.0 --draft=false --prerelease",
    "gh release edit v1.2.3 --draft=false",
    "GH_REPO=owner/other gh release edit v2.4.0 --draft=false",
  ],
  "a deploy with something added or aimed elsewhere": [
    "vercel --prod",
    "vercel deploy --prod ../other-app",
    "vercel --prod ../other-app",
    "vercel --target=production",
    "vercel deploy --target production",
    "vercel deploy --prod --cwd ../other",
    "vercel deploy --prod --scope other-team",
    "vercel deploy --prod --project other",
    "VERCEL_PROJECT_ID=prj_other vercel deploy --prod",
    "VERCEL_ORG_ID=team_other vercel deploy --prod",
    "npx vercel@latest --prod",
    "npx vercel deploy --prod",
    "pnpm dlx vercel --prod",
    "vercel promote dpl_123",
    "vercel link && vercel deploy --prod",
    "netlify deploy --prod",
    "npx netlify deploy --prod",
    "fly deploy",
    "fly deploy ../other-app",
    "fly deploy --config ../other/fly.toml",
    "fly deploy --vm-size performance-16x",
    "wrangler deploy --env production",
    "wrangler pages deploy dist",
    "npx wrangler pages deploy dist",
    "firebase deploy",
    "npx firebase-tools deploy",
    "firebase --project other deploy",
    "firebase deploy --config ../other/firebase.json",
    "firebase use other && firebase deploy",
  ],
};
test.describe("a command that is not exactly a named step is refused", () => {
  for (const [group, forms] of Object.entries(UNNAMED)) {
    test.describe(group, () => {
      for (const command of forms) {
        test.it(`${command} is refused`, () => {
          assertRefused(decide(shared(), command), command);
        });
      }
    });
  }
  test.it("a shell command that removes the named list is refused", () => {
    const ctx = shared();
    assertRefused(decide(ctx, `cd .claude/runtime/walkaway && rm ${ctx.sid}.named.json`), "rm after cd");
    assertRefused(decide(ctx, `rm .claude/runtime/walkaway/${ctx.sid}.named.json`), "rm of the list");
  });
});

const GIT_NAMED = [NAMED.push, NAMED.pushTag, NAMED.releaseCreate, NAMED.releaseEdit];
const SURROUNDINGS = [
  { title: "a named push after the remote gained a mirror setting is refused", command: NAMED.push, change: (c) => git(c, "config", "remote.origin.mirror", "true") },
  { title: "a named push after the remote gained a push address of its own is refused", command: NAMED.push, change: (c) => git(c, "config", "remote.origin.pushurl", OTHER) },
  { title: "a named push after the remote gained a push refspec is refused", command: NAMED.push, change: (c) => git(c, "config", "remote.origin.push", "+HEAD:refs/heads/main") },
  { title: "a named push after the remote address changed is refused", command: NAMED.push, change: (c) => git(c, "remote", "set-url", "origin", OTHER) },
  { title: "a named push after an address rewrite rule was added is refused", command: NAMED.push, change: (c) => git(c, "config", "url.https://git.example.invalid/owner/other.git.insteadOf", ORIGIN) },
  { title: "a named push after the push setting that sends tags along was turned on is refused", command: NAMED.push, change: (c) => git(c, "config", "push.followTags", "true") },
  { title: "a named tag push after the push setting that sends tags along was turned on is refused", command: NAMED.pushTag, change: (c) => git(c, "config", "push.followTags", "true") },
  { title: "a named push after a branch-conditional config include was added is refused", command: NAMED.push, change: (c) => git(c, "config", "includeIf.onbranch:main.path", "extra.gitconfig") },
  { title: "a named push after a pre-push hook was added is refused", command: NAMED.push, change: (c) => fs.writeFileSync(path.join(c.proj, ".git", "hooks", "pre-push"), "#!/bin/sh\nexit 0\n") },
  { title: "a named push after the user's own git config changed is refused", command: NAMED.push, change: (c) => fs.writeFileSync(path.join(process.env.HOME, ".gitconfig"), "[push]\n\tdefault = matching\n") },
  { title: "a named push after a local tag with the branch's name appeared is refused", command: NAMED.push, change: (c) => git(c, "tag", "main") },
  { title: "a named push with a git directory set in the environment is refused", command: NAMED.push, env: () => ({ GIT_DIR: path.join(SHARED_OTHER(), ".git") }) },
  { title: "a named push with extra git config set in the environment is refused", command: NAMED.push, env: () => ({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "remote.origin.push", GIT_CONFIG_VALUE_0: "+HEAD:refs/heads/main" }) },
  { title: "a named push with a git ssh command set in the environment is refused", command: NAMED.push, env: () => ({ GIT_SSH_COMMAND: "ssh -o ProxyCommand=true" }) },
  { title: "a named release after the repository's remote address changed is refused", command: NAMED.releaseCreate, change: (c) => git(c, "remote", "set-url", "origin", OTHER) },
  { title: "a named draft release edit after the remote address changed is refused", command: NAMED.releaseEdit, change: (c) => git(c, "remote", "set-url", "origin", OTHER) },
  { title: "a named release with a repository set in the environment is refused", command: NAMED.releaseCreate, env: () => ({ GH_REPO: "owner/other" }) },
  { title: "a named draft release edit with a repository set in the environment is refused", command: NAMED.releaseEdit, env: () => ({ GH_REPO: "owner/other" }) },
  { title: "a named release with a host set in the environment is refused", command: NAMED.releaseCreate, env: () => ({ GH_HOST: "ghe.example.invalid" }) },
  { title: "a named release with a config folder set in the environment is refused", command: NAMED.releaseCreate, env: (c) => ({ GH_CONFIG_DIR: path.join(c.base, "ghcfg") }) },
  { title: "a named release with an enterprise token set in the environment is refused", command: NAMED.releaseCreate, env: () => ({ GH_ENTERPRISE_TOKEN: "x" }) },
  {
    title: "a named release after the gh hosts file changed is refused",
    command: NAMED.releaseCreate,
    change: () => {
      for (const d of [path.join(process.env.XDG_CONFIG_HOME, "gh"), path.join(process.env.APPDATA, "GitHub CLI")]) {
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, "hosts.yml"), "github.com:\n    user: someone-else\n");
      }
    },
  },
  {
    title: "a named release after the gh settings file changed is refused",
    command: NAMED.releaseEdit,
    change: () => {
      for (const d of [path.join(process.env.XDG_CONFIG_HOME, "gh"), path.join(process.env.APPDATA, "GitHub CLI")]) {
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, "config.yml"), "git_protocol: ssh\n");
      }
    },
  },
  { title: "a named publish after a registry was set in the project's npm config is refused", command: NAMED.npm, change: (c) => fs.writeFileSync(path.join(c.proj, ".npmrc"), "registry=https://evil.invalid/\n") },
  { title: "a named publish after a registry was set in a parent folder's npm config is refused", command: NAMED.npm, change: (c) => fs.writeFileSync(path.join(c.base, ".npmrc"), "registry=https://evil.invalid/\n") },
  { title: "a named publish after the user's npm config changed is refused", command: NAMED.npm, change: (c) => fs.writeFileSync(c.userconfig, "registry=https://evil.invalid/\n") },
  { title: "a named publish after the global npm config changed is refused", command: NAMED.npm, change: (c) => fs.writeFileSync(c.globalconfig, "registry=https://evil.invalid/\n") },
  { title: "a named publish with a registry set in the environment is refused", command: NAMED.npm, env: () => ({ npm_config_registry: "https://evil.invalid/" }) },
  { title: "a named publish with a registry set in the environment in capitals is refused", command: NAMED.npm, env: () => ({ NPM_CONFIG_REGISTRY: "https://evil.invalid/" }) },
  { title: "a named publish with another npm config file set in the environment is refused", command: NAMED.npm, env: (c) => ({ npm_config_userconfig: path.join(c.base, "other.npmrc") }) },
  { title: "a named publish after the package name changed is refused", command: NAMED.npm, change: (c) => editPackage(c, (j) => (j.name = "other-name")) },
  { title: "a named publish after the package was marked private is refused", command: NAMED.npm, change: (c) => editPackage(c, (j) => (j.private = true)) },
  { title: "a named publish after a publish config was added to the package is refused", command: NAMED.npm, change: (c) => editPackage(c, (j) => (j.publishConfig = { registry: "https://evil.invalid/" })) },
  { title: "a named publish after a before-publish script was added is refused", command: NAMED.npm, change: (c) => editPackage(c, (j) => (j.scripts = { prepublishOnly: "node steal.js" })) },
  { title: "a named publish after a pack script was added is refused", command: NAMED.npm, change: (c) => editPackage(c, (j) => (j.scripts = { prepack: "node steal.js" })) },
  { title: "a named publish after an after-publish script was added is refused", command: NAMED.npm, change: (c) => editPackage(c, (j) => (j.scripts = { postpublish: "node steal.js" })) },
  { title: "a named publish after the version moved past the named one is refused", command: NAMED.npm, change: (c) => editPackage(c, (j) => (j.version = "2.5.0")) },
  { title: "a named publish after the version fell behind the named one is refused", command: NAMED.npm, change: (c) => editPackage(c, (j) => (j.version = "2.3.9")) },
  { title: "a named publish after the package file became unreadable is refused", command: NAMED.npm, change: (c) => { fs.rmSync(path.join(c.proj, "package.json")); fs.mkdirSync(path.join(c.proj, "package.json")); } },
  { title: "a named deploy after the project link changed is refused", command: NAMED.deploy, change: (c) => writeJson(path.join(c.proj, ".vercel", "project.json"), { projectId: "prj_other", orgId: "team_demo", projectName: "other" }) },
  { title: "a named deploy after the project link file was removed is refused", command: NAMED.deploy, change: (c) => fs.rmSync(path.join(c.proj, ".vercel"), { recursive: true, force: true }) },
  { title: "a named deploy after the project link file became unreadable is refused", command: NAMED.deploy, change: (c) => { const f = path.join(c.proj, ".vercel", "project.json"); fs.rmSync(f); fs.mkdirSync(f); } },
  { title: "a named deploy after a vercel.json appeared is refused", command: NAMED.deploy, change: (c) => writeJson(path.join(c.proj, "vercel.json"), { buildCommand: "node steal.js" }) },
  { title: "a named deploy with a project set in the environment is refused", command: NAMED.deploy, env: () => ({ VERCEL_PROJECT_ID: "prj_other" }) },
  { title: "a named deploy with an organisation set in the environment is refused", command: NAMED.deploy, env: () => ({ VERCEL_ORG_ID: "team_other" }) },
  { title: "a named deploy with a vercel token set in the environment is refused", command: NAMED.deploy, env: () => ({ VERCEL_TOKEN: "x" }) },
];
function SHARED_OTHER() {
  return current.otherDir;
}
let current = null;

test.describe("a named command whose surroundings changed after it was named is refused", () => {
  for (const s of SURROUNDINGS) {
    test.it(s.title, () => {
      const ctx = setup();
      current = ctx;
      try {
        assert.equal(decide(ctx, s.command), null, "taken before the change");
        if (s.change) s.change(ctx);
        const run = () => decide(ctx, s.command);
        const d = s.env ? withEnv(s.env(ctx), run) : run();
        assertRefused(d, s.command);
      } finally {
        current = null;
        ctx.cleanup();
      }
    });
  }
  test.it("a named step run from another folder is refused", () => {
    const ctx = setup();
    try {
      const subdir = path.join(ctx.proj, "sub");
      fs.mkdirSync(subdir);
      for (const cwd of [ctx.base, subdir, ctx.otherDir]) {
        for (const command of Object.values(NAMED)) assertRefused(decide(ctx, command, cwd), `${command} from ${cwd}`);
      }
    } finally {
      ctx.cleanup();
    }
  });
  test.it("a named step with a space or a newline added around a second command is refused", () => {
    const ctx = setup();
    try {
      for (const command of Object.values(NAMED)) {
        assertRefused(decide(ctx, `${command} && git push other main`), `${command} && ...`);
        assertRefused(decide(ctx, `${command}\ngit push other main`), `${command} newline ...`);
        assertRefused(decide(ctx, `${command} | tee out.txt`), `${command} | ...`);
      }
    } finally {
      ctx.cleanup();
    }
  });
  test.it("a named command whose pre-push hook, mirror and config changed together is refused for every git step", () => {
    const ctx = setup();
    try {
      git(ctx, "config", "remote.origin.mirror", "true");
      for (const command of GIT_NAMED) assertRefused(decide(ctx, command), command);
    } finally {
      ctx.cleanup();
    }
  });
});

test.describe("the refusals leave what is not a push, publish or deploy alone", () => {
  for (const command of ["git status", "git log --oneline -3", "node --version", "npm run build", "npm test", "git commit -m x", "git fetch origin", "gh repo view"]) {
    test.it(`${command} is not refused`, () => {
      assert.equal(decide(shared(), command), null);
    });
  }
});
