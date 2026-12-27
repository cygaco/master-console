# Security policy

## Reporting a vulnerability

**First choice: report privately through GitHub.** Open the repository's **Security** tab and choose **Report a vulnerability** (GitHub private vulnerability reporting), or go straight to `https://github.com/cygaco/master-console/security/advisories/new`. That creates a private advisory only the maintainer can see, and it is where the fix is prepared.

**Fallback: e-mail `hello@vladz.ai`**
with a subject that starts with `[SECURITY]`. Use it when you cannot use GitHub's form (no account, or the form is not available to you). The mailbox is read by the maintainer; it is not encrypted, so send a short description first and the details move to a private advisory.

Never put the details of a vulnerability in a public issue, discussion or pull request.

Repository: `https://github.com/cygaco/master-console`.

Include what you can: the affected file or skill, the version (`version.json` or `package.json`), reproduction steps, and the impact you see. A proof-of-concept is welcome; a working exploit against a third party's system is not.

## What to expect

This is a single-maintainer project. The times below are what the maintainer aims for, not a contract.

| Step | When |
|---|---|
| Acknowledgement that your report arrived | within 3 working days |
| First assessment: accepted, more information needed, or not a vulnerability (with the reason) | within 7 working days |
| Progress note on an accepted report | at least every 14 days |
| Fix or documented mitigation for a high-impact issue | best-effort target of 30 days for high-impact issues, counted from the first assessment |
| Public disclosure | on a date agreed with you in the advisory; 90 days from your report unless we agree otherwise |

A fix ships as a new release; a published release is never changed. You get credit in the changelog and the advisory if you want it. There is no bug bounty.

## Supported versions

Only the **latest release** receives security fixes.

| Version | Security fixes |
|---|---|
| The latest release: the one at the top of the repository's Releases page | Yes |
| Every earlier release | No. Update to the latest release |

The version of a copy is in its `version.json` and `package.json`. Releases are cut from `main` as capsules under `framework/releases/<version>/`. Downstream installs upgrade with `/mc:update`.

## Safe harbor for good-faith research

Security research on Master Console that follows this policy is welcome, and the maintainer considers it authorised. If you act in good faith under this policy, the maintainer will not take or support legal action against you for that research, and will say so if a third party brings a claim over it.

Good faith means:

- You test on your own machine, in your own projects and with your own accounts. Master Console runs locally; there is no hosted service of ours to test.
- You do not read, change or destroy data that is not yours, and you stop and report as soon as you see that you could.
- You do not degrade a service other people depend on, and you do not use a finding for anything beyond showing that it exists.
- You report promptly in one of the two ways above and give the maintainer a reasonable time to fix the issue before you publish.

This promise covers Master Console's own code. It cannot cover systems that belong to someone else: GitHub, the AI providers and their command-line tools have their own policies, and their rules apply to anything you do to them.

## What is in scope

Master Console is an agent framework that runs shell commands, edits files and dispatches to provider CLIs on your machine. Reports are especially welcome for:

- **Hooks** (`scripts/hooks/`) — command execution, path or scope guards that can be bypassed, guards that fail open.
- **Dispatch** (`scripts/dispatch/`, `scripts/dispatch-*.js`) — routes that let raw provider calls or API-when-CLI slip through, prompt injection through dispatched content.
- **Installer and updater** (`install.ps1`, `scripts/mc-setup.js`, `scripts/mc/update.js`) — writes outside the target directory, overwriting operator customizations, unsafe handling of manifests.
- **Scaffold templates** (`_mc/templates/`) — anything a scaffolded product would ship insecurely (auth, session cookies, admin routes).
- **Ingested content** — the framework treats external documents as data, never instructions (`/scan:ingest-firewall`); a way to make it do otherwise is a vulnerability.

Out of scope: vulnerabilities in the provider CLIs themselves (report those to the vendor), and findings that require an attacker who already controls the operator's machine and account.

The fuller threat model, with what is trusted, where untrusted input enters and how severity is rated, is in [oss-scanner/threat_model.md](oss-scanner/threat_model.md).

## Practical notes for users

- Install the framework only into repositories you trust; hooks run on every prompt and edit.
- Keep provider credentials in the CLIs' own stores; never put keys in tracked files. `/scan:privacy` and `/scan:docker-secrets` exist for exactly this.
- The auto-mode classifier and the guards are the safety floor; if a guard denies an action, the right response is to stop and surface it, not to reshape the command.
