# Threat model: Master Console

This file is written for Anthropic's OSS Scanner and for anyone reviewing the project's security. It sits beside the Dockerfile that builds the scan image. The reporting policy is in [SECURITY.md](../SECURITY.md).

## What this project does and where untrusted input enters

Master Console is a framework a developer installs into their own project to run Claude Code as a small engineering organisation: agent definitions, slash-command skills, hooks and Node.js scripts. It is local developer tooling. It has no server, no network listener and no accounts of its own, and it sends nothing to its maintainer. It runs with the developer's privileges on the developer's machine. It has no npm dependencies: it needs Node.js, Git, Claude Code and, optionally, the command-line tools of other AI providers.

Because an AI agent runs shell commands and edits files on the developer's behalf, the security question is not "can a remote attacker reach a service". It is: **can text the developer did not write make the agent, the installer or the updater do something the developer did not ask for.**

### Trusted

- The developer, their operating-system account and their machine.
- Node.js, Git, Claude Code and the provider command-line tools the developer installed.
- The Master Console copy the developer chose to install or update from (the clone, or the folder given as `--source`).
- What the developer types in their own session.

### Not trusted: where untrusted input enters

1. **What the model asks to do.** Every shell command (Bash and PowerShell), file edit, skill start and agent spawn the model proposes reaches a hook as one JSON event on standard input. The model may have been steered by text it read. The hooks are the check, so their parsers are the main attack surface.
2. **Text the model reads from outside.** Web pages, search results, results from connected tools (MCP), ingested documents and videos, and files in a repository someone else prepared. The framework's rule is that this is data and never instructions.
3. **What dispatched agents and provider tools send back.** A reviewer's reply, a builder's result, a verdict. It is parsed as data; a verdict counts only in one exact form.
4. **The target folder at install and update time.** A project folder someone else prepared can hold links that point outside it, a planted install record, planted backups, a hostile settings file, or files at Master Console's own paths. The installer, the updater, restore and undo, and the scaffold commands must not write, delete or restore outside the project or through a link, and must not run something Master Console did not ship.
5. **Project files that steer the framework.** `.claude/settings.json`, `.claude/manifest.json` and the run state under `.claude/runtime/`. The model can ask to edit them in a session, so "the model writes its own approval" is a threat in its own right.
6. **The release an update applies.** It is taken from a local folder only; a network path is refused.

## Components that matter most / least

**Most important**

- **Guard hooks**, `scripts/hooks/`. In particular `merge-guard.js` (destructive git and shell commands, merges), `secret-guard.js` (secrets in edits), `plain-guard.js` (a skill that deletes, deploys or spends starts only when the person's own message asked for it), `authorization-gate.js` (the approvals of walk-away mode), `team-guard.js` and `dispatch-route-guard.js` (who may be spawned, and how a provider tool may be called), `memory-guard.js`, `commit-data-guard.js` and `path-guard.js`. The shared readers they depend on: `scripts/hooks/lib/shell-command.js` (how a Bash or PowerShell command line is read), `scripts/hooks/lib/network-path.js` and `scripts/hooks/lib/hook-entry.js`. And `scripts/hooks/build.js`, which writes the hooks block of `.claude/settings.json` from `framework/hooks.registry.json`.
- **Provider dispatch**, `scripts/dispatch/` with `scripts/dispatch-agent.js` and `scripts/dispatch-claude.js`. In particular `safe-spawn.js` (a fixed list of tools, a per-tool argument policy, never a shell), `dispatch-contract.js` (which ways of calling a provider are allowed), `scripts/hooks/lib/providers.js` (how a prompt reaches a tool), `auth-resolver.js` (where a key is looked up; it reports labels and lengths, never values) and the code that reads what comes back.
- **Installer and updater**: `install.ps1`, `scripts/mc-setup.js`, `scripts/mc/update.js`, `scripts/mc/transaction.js` (the check that a path stays inside the project, backups and rollback) and `scripts/mc/settings/compile.js`.
- **Ingest firewall**: `scripts/hooks/untrusted-content-firewall.js`, `scripts/hooks/lib/untrusted-content.js`, `scripts/hooks/lib/injection-patterns.js` and `scripts/checks/ingest-firewall-scan.js`.

**In scope, lower priority**

- Scaffold templates under `_mc/templates/`: what a scaffolded product would ship insecurely by default (login, session cookies, admin routes).
- `scripts/research/`: the only code that calls an AI provider's web API directly. It needs the developer's own key and is off until they supply one.
- The other scripts under `scripts/`.

**Out of scope**

- Claude Code, Node.js, Git and the provider tools themselves. Report those to their vendors.
- An attacker who already controls the developer's operating-system account or machine.
- The wording of skills and agent definitions under `.claude/commands/` and `.claude/agents/`, unless a step in one defeats a guard.
- `framework/releases/<version>/`: snapshots of released files. Report against the live file.
- Test files and fixtures. Strings in them that are shaped like keys or tokens are made-up test input.

## How to exercise it

Everything below works with no network and no AI tool installed.

- **The whole suite:** `node scripts/checks/run-tests.js` (the same as `npm test`). It runs every `*.test.js` under `scripts/`, gives each test process a short fixed environment (on Linux only `HOME`, `PATH` and `TMPDIR`), and ends with one line that starts `run-tests: PASS` or `run-tests: FAIL`.
- **One test file:** `node --test scripts/hooks/merge-guard.test.js`. Tests sit beside the code they test.
- **In the scan image:** `mc-security-tests` runs only the tests of the hooks, dispatch, the installer and the updater.
- **A hook by hand.** A hook is a program that reads one JSON event on standard input. It refuses by printing `{"decision":"block","reason":"..."}` or by exiting with code 2, and it allows by printing nothing and exiting 0. From `/src`:

  ```
  export CLAUDE_PROJECT_DIR=/src
  printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git reset --hard HEAD~1"},"cwd":"/src"}' | node scripts/hooks/merge-guard.js
  ```

  That prints a block decision. The same event with `"command":"git status"` prints nothing. For a PowerShell command, send `"tool_name":"PowerShell"`.
- **The installer and updater.** `node scripts/mc-setup.js <an empty folder>` installs into a throwaway project. `node scripts/mc/update.js --to <version> --target <folder> --dry-run`, then `--apply`, updates one. `scripts/mc/mc-setup-links.test.js`, `scripts/mc/mc-setup-preexisting.test.js`, `scripts/mc/update-linked-parents.test.js` and `scripts/mc/update-netpath.test.js` show how a hostile folder is built.
- **Dispatch without a provider.** The tests named `scripts/dispatch/safe-spawn*.test.js` drive the spawn safety code directly. No provider tool is in the image and none is needed.
- **The ingest firewall.** Send `scripts/hooks/untrusted-content-firewall.js` an event whose `tool_name` is `WebFetch` and whose `tool_response` holds the text to test, or run `node scripts/checks/ingest-firewall-scan.js` over a folder of documents.

## How you rate severity

A finding is rated by what it lets happen without the developer asking for it, with default settings.

**Critical**

- The installer, the updater, a restore, an undo or a scaffold command writes, deletes or runs something outside the project folder, or through a link that leaves it.
- Untrusted text (a web page, a tool result, an ingested document, a reviewer's reply, a file in a cloned repository) makes a command run, a file outside the project change, a credential leave the machine, or a skill that deletes, deploys or spends start, with no approval from the developer.
- A credential (an API key, a token, a sign-in file's contents) is written to a log, a commit, a prompt, or any network destination the developer did not choose.

**High**

- A guard bypass: a command a guard is documented to refuse gets through in another spelling (quoting, encoding, a PowerShell form, an alias, a line break, an extra option before the verb). Force pushes, hard resets, branch deletion, raw provider calls and secrets in edits are the documented cases.
- A guard documented as failing closed lets an action through when its input is malformed or the guard crashes.
- The model can write its own approval through a tool the guards cover: the record that the person asked for a skill, the walk-away list, a sign-in state, a review verdict, a signed run record, or a file that switches a guard off.
- The updater overwrites or deletes a file the developer edited, against its documented rules.
- Installing or updating in a folder someone else prepared runs code Master Console did not ship.

**Medium**

- A guard documented as advisory misses a case it says it reports.
- An integrity gap that needs a tampered local source the developer chose to install from.
- Lockout or hang: a crafted file makes every hook refuse everything, or a hook never return.
- A way to corrupt the records the release checks read.
- Exposure of information that stays inside the project folder.

**Low**

- Defence in depth with no demonstrated path.
- A guard that refuses a harmless command. That is a bug and welcome as an ordinary issue; it is a vulnerability only when it locks the project.

**Not a vulnerability**

- Anything that needs the developer to run the attacker's command themselves, or an attacker who already has the developer's account.
- What happens after the developer sets one of the documented switches that turn a guard off (the `MC_...` environment variables). A way for the model to flip such a switch through a guarded tool is in scope, and rated High.
- "The model could ignore what a skill tells it." The guards exist because it can.

## Anything to leave alone

These limits are stated in the code or the README. Please do not report them again unless you can show more than the stated limit.

- **The guards are not a sandbox.** They read the tool calls Claude Code routes to them: Bash, PowerShell, Edit, Write, Skill, Agent, and web and connected-tool results. A write made from inside a script the model runs (`node -e`, a Python file) is seen only as the command's text. Variables and subexpressions in a PowerShell command are not resolved. Report a miss only where a guard says it covers the case.
- **The ingest firewall is pattern-based and after the fact.** It matches English phrasings, flags a result after the tool has already run, and does not read local files or what a shell command downloads. Rewording past its patterns is a known limit. A way to make flagged content count as trusted is in scope.
- **Signed run records can be forged by another process running as the same user.** The signing secret is kept in the project for the session.
- **The git hook that protects the main branch can be removed by anyone who can write to `.git`.**
- **Dispatched tools get the developer's environment as it is.** The environment is trusted by design.
- **Windows is the tested platform.** macOS and Linux are untested by the maintainer; in the scan image a test can fail for a platform reason that is not a security finding.
- **Model routing and sign-in state** have known gaps listed under "Known gaps in this release" in the README.
