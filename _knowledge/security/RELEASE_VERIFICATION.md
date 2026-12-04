---
guide: RELEASE_VERIFICATION
anchor: none
shape: walkthrough
timing: reference
lead_time: "none"
tier: core
trains: [security-builder, security-fixer, security-reviewer]
maps_to: [detect-respond, authz, auth-session, secrets]
sources:
  - "https://owasp.org/Top10/2025/"
  - "https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers"
  - "https://supabase.com/docs/guides/deployment/database-migrations"
  - "https://vercel.com/docs/deployments"
---

# Release Verification & Safe Rollback

**A release is only out when the live site proves it. The single invariant: claims about production (the new build is serving, test shortcuts are dead, tenants are isolated, settings are current) are verified against production itself, and an answer that cannot be read counts as a failure.**

This guide trains the security agents to distinguish "pushed" from "live", to probe the running app instead of reading only its code, and to treat a rollback as a change to code alone. The founder-facing companion is `_guides/DEPLOYMENT_INFRA_GUIDE.md`.

---

## 1. What this is

Release verification is the set of checks made after a deploy and around a rollback. It covers which build is serving, which test-only paths respond, whether one account can reach another's data, whether the host's settings match what the app expects, and what a rollback does and does not undo.

Backups, restore drills, logging and alerting belong to `LOGGING_BACKUP_IR.md`; secret storage and environment separation belong to `SECRETS_AND_CONFIG.md`. This ref does not repeat them.

---

## 2. Why it matters

A host can reject new deploys while the old build keeps serving, so a security fix can look shipped while the hole stays open. Smoke checks pass in that state because the old build still works. A test backdoor or mock sign-in left active is an authentication bypass. An isolation rule that passes locally can be missing from the live database. A rollback made in a hurry can restore code that no longer fits the data, or wake a feature that deletes records or moves money.

---

## 3. Core principles / techniques

### 3.1 Ask the live site what it is serving

Stamp each build with its source commit and serve it (version address, header or meta tag). Compare it with the pushed commit. Fail closed when it is missing or unreadable.

### 3.2 Installed apps need a changed service worker

A service worker keeps a cached copy of the app on the device. Stamp a build id into it before the build and keep the CDN from caching the file.

### 3.3 Probe behaviour, not source

Check test-only seams on the live site with a request that cannot change data, and see a refusal; never call a seed, reset or delete shortcut live. Prove tenant isolation against the live database with throwaway `@example.com` accounts, then delete only those accounts, by their recorded ids.

### 3.4 Compare setting names, not values

Keep the expected environment variable names in a list. Compare it with local files and the host, and flag values changed after the live build.

### 3.5 Roll forward the data, roll back the code

Database changes add rather than destroy within a release. A code rollback leaves the database and environment variables to be planned separately, with dormant capabilities kept off.

---

## 4. Concrete examples (build terms)

**Release check: DON'T / DO**
- DON'T: call the release done because the push succeeded and the home page loads.
- DO: read the served commit id and compare it with the pushed commit; stop on a mismatch or an unreadable answer.

**Test seam: DON'T / DO**
- DON'T: search the code for the mock sign-in guard and call it safe.
- DO: send the mock sign-in request to the live site and confirm it is refused and no session is created.

**Isolation: DON'T / DO**
- DON'T: rely on a local test of the access policies.
- DO: on the live app, create a record with a throwaway `@example.com` account, request it by id from another, confirm the refusal, then delete only those accounts, by their recorded ids, and the test records they made.

**Migration: DON'T / DO**
- DON'T: rename or drop a column in the same release that starts using its replacement.
- DO: add the new column, move the app to it, and remove the old one in a later release after an explicit decision.

---

## 5. Common failure modes

| Failure | How it bites | How to detect |
|---|---|---|
| Deploys rejected while the old build serves | A fix is believed shipped and is not | Served commit id differs from the pushed commit, or cannot be read |
| Unchanged or cached service worker | Installed users keep the old build | No build id in the worker file; cache headers let the CDN hold it |
| Test backdoor or mock sign-in answers in production | Anyone can bypass sign-in | A live request to the seam succeeds |
| Isolation proven only outside production | One user reads another's data | No live cross-account proof for this release |
| Setting missing or changed after the build | The app runs without the intended value | Expected names differ from the host; value changed after the live build was made |
| Destructive migration slips through | Data is lost, and older code cannot run | Drop or type-narrowing statement with no recorded human decision |
| Rollback assumed to undo everything | Old code meets new data and settings | Rollback plan names only the code |
| Dormant capability wakes during rollback | Records are deleted or money moves unexpectedly | Scheduled jobs, live-mode keys or automatic refunds not checked |

---

## 6. ✅ Agent-applicable RULES (the payoff)

Each rule is a PASS/FAIL assertion the `security-builder` / `security-fixer` / `security-reviewer` can apply. Format: **[ID] severity — assertion → maps_to → detection (observed vs expected).**

**Is the release live**
- **[RELVER-01] serious — After each release, the build id served by the live site equals the pushed commit, and an unreadable id counts as not live.** → `detect-respond`. Detect: no served build id, no comparison after release, a mismatch, or an unreadable answer treated as success = FAIL.
- **[RELVER-02] serious — An app with a service worker stamps a build id into the worker before the build, and the CDN does not cache the worker file.** → `detect-respond`. Detect: a worker file that stays identical across releases, or cache headers that let the CDN hold it = FAIL.

**Prove it on production**
- **[RELVER-03] critical — Test-only seams (test backdoors, mock sign-in) are inert in production, proven by a live request that cannot change any data and receives a refusal (a seed, reset or delete shortcut is never called live).** → `auth-session`. Detect: a live call that succeeds = FAIL; proof that rests only on reading or searching the code = WARN.
- **[RELVER-04] critical — Tenant isolation is proven against the live database with throwaway `@example.com` accounts whose ids are written down, including a direct request by id; afterwards only those accounts, by those ids, and the test records they made are deleted.** → `authz`. Detect: one account can read or change the other's data = FAIL; no live proof, or throwaway accounts left behind = WARN.
- **[RELVER-05] serious — A list of expected environment variable names (never values) is compared with local files and the host, and values changed after the live build are flagged.** → `secrets`. Detect: an expected name missing on the host = FAIL; no list, or a value updated since the live build and not yet redeployed = WARN.

**Rolling back**
- **[RELVER-06] critical — Database changes go forward only, adding rather than destroying within a release, and a pre-release check flags destructive statements for an explicit human decision.** → `detect-respond`. Detect: a dropped table or column, or a narrowed type shipped with no recorded decision = FAIL.
- **[RELVER-07] serious — The rollback plan states that reverting the code leaves the database as it is, that environment variables may or may not be restored depending on the host (checked beforehand), and plans each separately.** → `detect-respond`. Detect: a plan that covers only code, or older code never checked against the newer database = FAIL/WARN.
- **[RELVER-08] serious — During a rollback, dormant capabilities (scheduled deletions, unused live-mode payment keys, automatic clawbacks or refunds) stay off and payment keys are not rotated.** → `detect-respond`. Detect: a rollback that enables a dormant capability or rotates payment keys mid-way = FAIL. A leaked key is a separate incident and still requires rotation (see SECRET-04).
- **[RELVER-09] serious — After a rollback, the served build id is checked again against the commit rolled back to.** → `detect-respond`. Detect: a rollback declared complete with no live check = FAIL.

> **Coverage note:** RELVER-01/02/03/05 can largely be checked by script or HTTP request. RELVER-04 needs a live cross-account run. RELVER-06 can be pre-screened mechanically but the decision is human. RELVER-07/08/09 require reading the rollback plan and the record of what was done.

---

## 7. Sources

- OWASP — *Top 10:2025* — https://owasp.org/Top10/2025/ (broken access control; authentication failures; misconfiguration)
- MDN — *Using Service Workers* — https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers (how a worker is installed and updated)
- Supabase — *Database Migrations* — https://supabase.com/docs/guides/deployment/database-migrations (schema changes as ordered migration files)
- Vercel — *Deployments* — https://vercel.com/docs/deployments (one host's model of deployments and their addresses)
