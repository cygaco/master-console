---
guide: DEPLOYMENT_INFRA
anchor: lastmile:module/deployment
shape: checklist
timing: at-module
lead_time: "domain/DNS, provider verification, production smoke tests, rollback setup, and app-store or mobile build pipelines can take hours-days; start before launch week"
---

# DEPLOYMENT_INFRA_GUIDE.md - Put Your App Online Without Drama (for Total Newbies)

> Deployment is the step where your app leaves your laptop and becomes a real thing people can visit. Infrastructure is the boring machinery that keeps it there.
>
> The goal for a first launch is not clever infrastructure. The goal is **boring, reliable, reversible** deployment.

---

## 1. ELI5 - what is deployment?

Your code is a recipe. Deployment is putting that recipe in a kitchen that is open to the public.

For a web app, that usually means a hosting platform like Vercel, Netlify, Render, Railway, Fly, or Cloudflare. For a mobile app, it means a build/submission pipeline like Expo EAS plus Apple/Google review. For a backend/API, it means a server or function host with environment variables, logs, and rollback.

---

## 2. Pick the boring host first

| App type | Simple default | Why |
|---|---|---|
| Next.js / React web app | Vercel or Netlify | Fast setup, previews, env vars, rollback |
| Plain backend/API | Render, Railway, Fly, or existing platform | Clear logs and managed deploys |
| Cloudflare-style edge app | Cloudflare Pages/Workers | Good when the app is already built for edge |
| Expo mobile app | Expo EAS | Build and submit pipeline for iOS/Android |
| Desktop app | Existing app-builder release flow | Signing/updates matter more than hosting |

Do not choose Kubernetes, multi-region databases, custom servers, or a microservice fleet for a first pre-PMF launch unless the product has a named reason.

---

## 3. The pieces you need

| Piece | Plain-English meaning |
|---|---|
| Build command | The command that turns code into something deployable |
| Environment variables | Secrets and settings your app reads at runtime |
| Preview deploy | A temporary URL for testing a branch before production |
| Production deploy | The real public version |
| Domain/DNS | Your custom URL and the records that point it at the host |
| Logs | Where you see crashes and errors after launch |
| Rollback | A button/procedure to return to the last known-good version |
| Smoke test | A tiny checklist proving the live app actually works |

---

## 4. What YOU must do

| Task | Why AI cannot own it |
|---|---|
| Create the hosting account | It uses your identity/billing |
| Add or verify a domain | It lives in your registrar/DNS dashboard |
| Paste production secrets into the host's secret manager | They are your real credentials |
| Approve a production migration or live deploy gate | It can affect real users/data |
| Decide when to roll back | It is a business/user-impact call |

Your assistant can produce exact instructions and checklists, but you control the dashboards.

---

## 5. What AI can build

Ask your assistant for the boring deployment surface:

```
Add production deployment readiness: document the build command, required environment variables, preview/production deploy steps, production smoke test, rollback steps, and safe log locations. Make the app fail clearly when required env vars are missing, without printing secret values.
```

Good AI-built deployment work includes:

- a `.env.example` with names only, never secret values
- build command documentation
- health check or simple smoke route when appropriate
- startup checks for required env vars
- production-safe error messages
- rollback instructions in release notes
- tests that do not require real production credentials

---

## 6. Environment variables and secrets

Environment variables are the safe place for secrets in a deployed app.

| Do | Do not |
|---|---|
| Put real keys in the host dashboard secret manager | Commit real keys to git |
| Keep `.env.local` untracked | Paste secrets into public chats/screenshots |
| Use `.env.example` with placeholder names | Put a real key in `.env.example` |
| Rotate a key if it leaks | Pretend a leaked key is harmless |

If a value starts with `sk_`, `sk-`, includes a password, or grants API access, treat it as a secret.

---

## 7. Production smoke test

Before you tell users to use the app, run the smallest real test that proves the important path works.

```
PRODUCTION SMOKE TEST
[ ] Production URL loads
[ ] Login/signup works
[ ] Main page/action works
[ ] Database write/read works if the app saves data
[ ] Payment test or live penny-path is verified only when approved
[ ] Email sends to a real inbox if email is part of the product
[ ] Logs show no repeated server errors
[ ] Analytics receives expected events, if analytics is installed
[ ] Rollback target is known
```

The smoke test is not the full QA suite. It is the "is the live kitchen open and serving food?" check.

---

## 8. Is it really live?

Pushed is not live. A host can quietly reject every new deploy (for example, because of a setting your hosting plan does not allow) while the old build keeps serving. Every smoke check can still pass, because the old build still works. So the smoke test alone cannot tell you the release is out.

**Check the build id after each release.**

- Stamp every build with the commit it was built from. Serve it somewhere small: a version address (recommended), a response header, or a meta tag.
- After each release, compare what the live site serves with the commit you pushed.
- If you cannot read the served id, treat the release as **not live**. Never read it as "probably fine".

**Installable web apps (apps with a service worker).** A service worker is a small script that keeps a copy of your app on the visitor's device.

- Stamp a build id into the service worker before the build, so each release changes the file. Otherwise installed users may never get the update.
- Tell your host or CDN (the network that serves copies of your files) not to cache the service worker file.

**Test shortcuts must be dead in production.** Test backdoors and mock sign-in are handy while building. Check each one on the live site with a request that cannot change any data, and see it refuse. Never call a seed, reset or delete shortcut on the live site. Searching the code is not proof.

**Users must not see each other's data.** On the live app and its live database, create throwaway accounts with `@example.com` addresses and write down their ids. Save something with one and try to read it from another, including by asking for it directly by its id. The attempt must fail. Then delete only those accounts, by those ids, and the test records they made.

**Settings can drift.**

- Keep a list of the environment variable **names** your app expects. Names only, never values.
- Compare that list with your local files and with the host.
- Flag any value changed after the live build was made. Redeploy so the change takes effect.

> 🤖 **AI CAN DO THIS:** add the build stamp, write the live-versus-pushed check, compare the variable names, and write a short "before I deploy, I need from you" page that lists each thing only you can do and why.

> 🔴 **YOU MUST DO THIS:** do the items on that page in your own dashboards.

---

## 9. Rollback plan

Every launch needs a way back.

Write down:

- last known-good commit or deployment
- where the rollback button/command is
- what database migrations were applied
- whether the migration is reversible
- who decides to roll back
- how to tell users if the issue was visible

If the deploy includes a production database migration, rollback is harder. See `_guides/DATABASE_GUIDE.md` and require explicit approval before applying it.

---

## 10. Rolling back safely

A rollback puts older code back. It does not turn back time for everything else.

**Database changes go forward only.**

- Add, do not destroy, in the same release. Add the new column or table, let the app use it, and remove the old one in a later release if you still want to.
- Before a release, run a check that flags destructive statements: dropping tables or columns, or narrowing a column's type.
- Each flagged statement needs your explicit yes or no.

**Code, database, and settings are separate.** Returning to older code leaves the database **as it is**, and the environment variables may or may not be restored, depending on your host. For each release, write down the plan for each of them on its own. Check that the older code still works with the newer database.

> 🧒 *Newbie note:* some hosts bring old settings back along with an old deployment and some do not. Check what yours does before you need it.

**Keep sleeping features asleep.** During a rollback, keep every dormant capability switched off, for example:

- scheduled deletions
- live-mode payment keys you are not using yet
- automatic clawbacks or refunds

Older code or old settings can switch one of these on by surprise, so check each one. Do not rotate payment keys in the middle of a rollback. A leaked key is a separate emergency: see `_guides/INCIDENT_RESPONSE_GUIDE.md`.

**Then check again.** After rolling back, run "Is it really live?" on the old build: the served id must match the commit you rolled back to.

---

## 11. Launch checklist

```
DEPLOYMENT / INFRA
[ ] Host account created
[ ] Build command documented and tested
[ ] Required env vars listed in .env.example with placeholders only
[ ] Production secrets entered into host secret manager
[ ] Preview deploy works
[ ] Production deploy works
[ ] Custom domain/DNS verified if used
[ ] Logs are easy to find
[ ] Smoke test checklist exists and has been run
[ ] Rollback target and rollback steps are written down
[ ] No production migration or live-mode switch runs without explicit approval
[ ] Live build id matches the pushed commit (an unreadable id counts as not live)
[ ] Service worker is stamped with the build id and not cached by the CDN, if the app has one
[ ] Test backdoors and mock sign-in refuse requests on the live site
[ ] Throwaway accounts cannot see each other's data on the live app, and are then deleted
[ ] Expected env var names match the host, and values changed since the live build are redeployed
[ ] Database changes only add, and destructive statements are flagged for your decision
[ ] Rollback plan covers code, database, and env vars separately
[ ] Dormant capabilities stay off, and payment keys are not rotated, during a rollback
```

---

## 12. Cross-references

- `_guides/DATABASE_GUIDE.md` - migrations, backups, and production database care.
- `_guides/SECURITY_GUIDE.md` - secrets, headers, rate limits, and hardening.
- `_guides/EMAIL_GUIDE.md` - DNS records can block email deliverability.
- `_guides/ANALYTICS_TELEMETRY_GUIDE.md` - verify live events after deploy.
- `_guides/STAGING_GUIDE.md` - a safe place to try a release before production.

---

## 13. Official sources

- Vercel deployment docs: https://vercel.com/docs/deployments
- Netlify deployment docs: https://docs.netlify.com/site-deploys/overview/
- Cloudflare Pages docs: https://developers.cloudflare.com/pages/
- Render docs: https://render.com/docs
- Railway docs: https://docs.railway.com
- Fly.io docs: https://fly.io/docs/
- Expo EAS docs: https://docs.expo.dev/eas/

---

*Part of the MC launch-guide library (`_guides/`). Last reviewed: 2026-06. Hosting dashboards, limits, and DNS behavior change; verify current provider docs before launch.*
