# COLD_OUTREACH_RAILS

## Purpose

Review a plan, script or routine for writing to businesses that never signed up, where an AI assistant does the legwork and a human signs what is sent. The walkthrough is `_guides/COLD_OUTREACH_GUIDE.md`. These rails are working discipline, not legal advice, and passing them does not make anyone compliant.

## Doctrine

- **Separate identities.** Cold outreach, product mail and sign-in codes each send from their own identity, so trouble in cold mail should not reach the mail users depend on.
- **The signature is the control.** A human signs the exact recipients and text; software generates from that record and refuses everything else.
- **Evidence or zero.** A list shows that a kind of business exists, not that its problem is common. Unknown facts are never guessed.
- **Stop early.** A complaint, a bounce or a reply changes what is sent next.

## Rules

- `GRW-OUT-01 FAIL`: Cold outreach sends from the root domain, or shares a sending identity with product mail or sign-in codes.
- `GRW-OUT-02 FAIL`: The cold sending subdomain lacks SPF, DKIM or DMARC, or the root domain has no DMARC policy.
- `GRW-OUT-03 FAIL`: Warm-up uses a service or script that fakes opens, replies or other engagement.
- `GRW-OUT-04 FAIL`: Anything can be sent without a batch a human signed, showing each recipient, why them with a source link, and the exact text.
- `GRW-OUT-05 FAIL`: Send files are written or edited by hand, or are not proven to match the signed sheet word for word.
- `GRW-OUT-06 FAIL`: The gate before a batch can pass without recording that both the Inbox and the Spam folder were read, previous emails show in Sent, and bounces and complaints were checked.
- `GRW-OUT-07 FAIL`: Stop rules are missing: any complaint stops everything, any bounced email halts the volume increase, and any reply removes that person from further automatic sends.
- `GRW-OUT-08 FAIL`: The sender does not check suppression by both row id and address, can resend a row already in a send record, or sends without a credential check.
- `GRW-OUT-09 FAIL`: The list uses personal addresses, gated directories, member lists, scraping or bought lists.
- `GRW-OUT-10 FAIL`: A score point has no source link, or an unknown fact is guessed instead of scoring zero.
- `GRW-OUT-11 FAIL`: The plan includes cold text messages.
- `GRW-OUT-12 FAIL`: The email carries a tracking pixel or per-person links.

*Last reviewed: 2026-12.*
