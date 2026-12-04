---
guide: STAGING
anchor: none
shape: walkthrough
timing: reference
lead_time: "a separate test database project and its environment rows, set up before the first preview deploy"
---

# STAGING_GUIDE.md — A Test Copy of Your App That Leaves Real Data Alone (for Total Newbies)

> **Who this is for:** You have a web app with a hosted database, and you want to try changes online before real customers see them. You have little or no technical background.
>
> New here? Read `_guides/README.md` once for what 🔴, 🤖 and 🧒 mean.

---

## 1. ELI5 — what is staging?

**Staging** is a dress rehearsal. It is a test copy of your app that runs online, looks like the real thing, and talks to a **separate test database** full of made-up data.

It usually comes in these forms:

- **Preview deploys:** a temporary address your host builds for a branch (see `_guides/DEPLOYMENT_INFRA_GUIDE.md`).
- **A fixed staging address (optional):** for example `staging.yourapp.example`, built from a branch you call `staging`.

The rule for all of them: **a test copy must never be able to touch real customers' data.**

Our running example is a made-up invoicing app for freelance translators. On the real site, a translator's invoices live in the **production database**. On the test site, you see invented translators and invented invoices from the **test database**.

> 🧒 *Newbie note:* **Production** means the real thing your customers use. A **branch** is a separate line of changes in your code, so you can try something without altering the real version.

---

## 2. The biggest pitfall: previews that hold the real keys

Your host stores settings and secrets as **environment variables**: named values your app reads when it builds or runs. Each one is a row in the host's dashboard, and each row says which environments get it.

Many hosts let **one row apply to preview and production at once**. It is easy to set up that way without noticing. Then every preview deploy silently receives the **production database keys**.

Nothing looks wrong. The preview loads, logins work, the data looks realistic (because it is real). You find out when a test deletes, edits or emails something that belongs to a real customer.

So check this first, even if you never plan to have a fixed staging address:

> 🔴 **YOU MUST DO THIS:** open your host's environment variable page and look at every row that holds a database address or key. If a row covers preview as well as production, follow the walkthrough below.

---

## 3. The walkthrough (the order matters)

Examples use placeholder names: `DATABASE_URL` (the connection string), `DATABASE_SERVICE_KEY` (the admin key that skips your access rules) and `TEST_DATABASE_URL` (the test database, for scripts on your computer). Yours may differ. A Supabase project, the default in `_guides/DATABASE_GUIDE.md`, also has a project address and a public key. Treat every one of them the same way.

### Step 1 — 🔴 Create a separate database project for testing

In your database provider's dashboard, create a new project. Name it so you cannot confuse it with the real one, for example `invoices-test` beside `invoices-production`. Check what an extra project costs on your plan before you create it.

Give it the same structure as production by running your migrations against it (🤖 your assistant can do that once you hand over the test connection details). Do not copy the rows.

> 🔴 **Never copy production data into staging.** Not a sample, not "just for this bug". Use invented data.

### Step 2 — 🔴 Narrow the shared rows to production only

In the host's **dashboard**, edit every row that covers both preview and production so it applies to **production only**. Include the rows for the address and every key. Narrow shared payment and email rows to production too, and do it before you delete old previews below.

Use the dashboard for this. A command-line tool may remove the **whole variable, production included**, when you meant to remove it only from preview. Check what your host's tool does before you rely on it.

Then **re-check that production still has every value**. Compare against the list of variable names your app needs. Do this before anything else deploys.

Changing a row usually affects only builds made afterwards. Previews you built earlier may still hold the production values, so delete those old preview deployments in the dashboard. If someone you do not trust could have reached them, rotate the keys as well (`_guides/SECURITY_GUIDE.md`).

### Step 3 — 🔴 Add preview rows that point at the test project

Add rows with the same variable names, scoped to preview, holding the **test project's** values.

Your host may let you scope them to all previews or to the staging branch alone. **Recommended: all previews**, so a new branch works without extra setup.

Check your other services too. Payments, email and similar should use test keys or be switched off on previews, never the live keys.

### Step 4 — 🤖 Verify, without writing anything

Push a harmless throwaway branch so the host builds a fresh preview. The assistant reads the preview's settings from the host's settings page or from that build's output, never from files on your computer and never from a temporary public page on the site. Ask your assistant:

```
Check, read-only, which database project this preview build resolves to. Look at the database address and every database key. Print the project identifier and whether it matches the test project. Never print a key or a password. Do not write to any database.
```

Continue only when every value points at the test project. If any points elsewhere, go back to step 2.

### Step 5 — 🤖 Only now, turn on the build guard

Section 4 explains what it checks. Turning it on earlier means red builds while your rows are still wrong. Have your assistant try it on a preview first, then add it to the production branch when you approve.

### Step 6 — Only now, push the staging branch (optional)

**Recommended: previews only, until you need a fixed address.** If previews are enough, skip this step.

Create `staging` from code that already contains the guard, then push it. A branch cut before the guard existed does not run it until you bring it up to date.

If you want the fixed address, 🔴 add `staging.yourapp.example` in your host's domain settings, point it at the `staging` branch, and add the record your host asks for at your domain provider.

> ⚠️ **If you chose staging-branch-only rows:** once the guard is on, every **new preview branch** needs its own test rows, or its build goes red. Either add them per branch or switch to a rule that covers all previews. Also, step 4 must then use a branch that has those rows.

---

## 4. The build guard (🤖 your assistant writes it)

The guard is a small check that runs as the **first step of the build**. If this deployment points at the wrong database, the build stops.

How it decides:

1. **Which environment is this?** It reads the host's own setting that says production or preview.
2. **Which project is required?** Production requires the **production project**. **Everything else** requires the **test project**, including your own computer if the build runs there.
3. **Which project does this deployment actually use?** It works that out from the database address **and from every credential**, because keys often carry the project they belong to. A test address with a production admin key is still a production key on a test site.
4. **Are they equal?** Every value must **equal** the required project.

A credential that is **missing or cannot be read fails the build**, with a named reason such as `DATABASE_SERVICE_KEY: cannot tell which project this belongs to`. A guard that skips what it cannot read lets the mistake through.

**Why "equals", not "is not production":**

| Mistake | "Must equal the required project" | "Must not be production" |
|---|---|---|
| Preview points at production | Stops it | Stops it, if the check reads that value |
| Production points at the test project | Stops it | Misses it |
| Preview points at some unknown other project | Stops it | Misses it |
| Production points at some unknown other project | Stops it | Misses it |

A prompt you can paste:

```
Add a build guard that runs as the first step of the build. Work out which database project this deployment points at from the database URL and from every database credential. Require each one to equal the production project when the host says this is production, and the test project in every other case. If a value is missing or its project cannot be determined, fail the build and name the variable and the reason. Never print secret values. Add tests with invented values for each failure case.
```

Some keys are random strings that say nothing about their project. Ask your assistant how it will prove where such a key belongs, and do not accept "skip it" as the answer.

> ⚠️ **What the guard is not.** It catches **misconfiguration**. It is **not a security boundary**: anyone who can edit the host's variables or the build settings can defeat it. Keep the list of people with that access short.

---

## 5. Make the test site obviously a test site (🤖)

On every address that is not production:

- **A `noindex` response header on every path** (`X-Robots-Tag: noindex`). It asks search engines not to list the test site. It does not stop anyone who has the address from visiting, so use your host's access protection if the site should be private.
- **A visible "test site" marker on every page**, so you never mistake it for the real one.
- **Seed and reset scripts** that fill the test database with invented data and put it back to a clean state. For the invoicing example: pretend translators, pretend clients with `@example.com` addresses, pretend invoices.

The reset script deletes data, so it needs the same equality check: it runs only when the target **equals** the test project, and refuses otherwise.

```
Add seed and reset scripts that use TEST_DATABASE_URL and invented data only. Before changing anything, confirm the target equals the test project and refuse otherwise. Add a noindex response header on every path and a visible "test site" marker on every page, for every non-production address. Confirm production has neither.
```

Check the production site afterwards too. A `noindex` header that leaks onto production asks search engines to drop your real site.

---

## 6. What only YOU can do vs your AI assistant

| Task | Who |
|---|---|
| Create the test database project | 🔴 You |
| Change the host's variable rows in the dashboard | 🔴 You |
| Confirm production still has every value and still works | 🔴 You |
| Delete old preview deployments; rotate keys if needed | 🔴 You |
| Add the staging domain, if you want one | 🔴 You |
| Write the build guard and its tests | 🤖 Assistant |
| Write the seed and reset scripts | 🤖 Assistant |
| Add the `noindex` header and the "test site" marker | 🤖 Assistant |
| Check read-only which project a preview uses | 🤖 Assistant |

---

## 7. Top newbie mistakes (and the fix)

| Mistake | Fix |
|---|---|
| A single row covers preview and production | Narrow it to production, then add a separate preview row for the test project |
| Removing a variable "from preview" with a command-line tool and possibly losing it in production | Edit in the dashboard, then re-check production |
| Changing rows and assuming old previews changed too | Delete old previews; build fresh ones |
| Changing the address but not the keys | Change every database value; let the guard check each one |
| A guard that only says "not production" | Require equality with the one expected project |
| Copying real data "to test properly" | Never; seed invented data |
| Pushing `staging` first and fixing the rows later | Follow the order in section 3 |
| Thinking the guard keeps attackers out | It catches mistakes only; control who can edit the host settings |

---

## 8. Cross-references

- `_guides/DEPLOYMENT_INFRA_GUIDE.md` — preview deploys, environment variables, going live.
- `_guides/DATABASE_GUIDE.md` — database projects, connection strings, migrations.
- `_guides/SECURITY_GUIDE.md` — keeping production secrets out of previews, rotating a key.
- `_knowledge/security/SECRETS_AND_CONFIG.md` — rule SECRET-16, the build-time check a reviewer applies.

---

*Part of the MC launch-guide library (`_guides/`). Last reviewed: 2026-12. Host and database dashboards change; verify current provider docs before you edit production settings.*
