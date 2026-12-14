# Review crawl — hearing the market in reviews

Method for reading public reviews and turning them into sourced evidence. Obeys the contract in `README.md`.

## Sources

The review sources the router prints for the project type: for example G2, Capterra and TrustRadius for business software; Amazon, Trustpilot and retailer reviews for physical goods; app store reviews for a mobile app; local review listings for a local service. The collector has no adapter for these review sites or app stores: they are reached through its search adapter, which may be refused, or its inbox, or read in the session. Reddit only as Internet Archive copies or search snippets (no old.reddit.com, no browser login). No sign-in anywhere; if a page needs one, list it as unread in the run summary, or the person reads it and drops the text into the collector's inbox.

## Balanced sampling

Where star ratings exist, read 1-3 stars and 4-5 stars separately, newest first, and record which bucket each source came from. One bucket alone shows one side.

## Reading lenses

Each review is read through six lenses. Each item's source keeps the date it was read and the page URL; an item from the inbox may have no URL.

1. **Pains** — what hurt, sourced.
2. **Triggers** — the event that made the reviewer look for or switch products.
3. **Reliefs** — what got better after adopting.
4. **Objections** — what almost stopped adoption, or what they still dislike.
5. **Defects** — concrete broken or missing behaviour.
6. **Reasons to expand** — why they bought again, more, or for another use.

## Bounded crawl

- Fix a cap on items before starting and record it in the run summary; a map holds at most 200 sources. Stop at the cap.
- One request per second per site; robots.txt read first.
- Tally per source: never merge G2 and Capterra counts.
- A page that could not be read is unread, never zero.
- A review with nothing worth quoting is still stored as a source, so the counts keep their denominators.
- Compare product types, not brands.

## Output

The run's map is `transformation-map.json` in the run folder (beside it, the collector's `collected-sources.json`), checked by `node scripts/checks/transformation-map-check.js <run-folder>`. The run summary (scope, cap, per-source tallies, unread pages) is said in the session, not written to a file.

Quotes are 15 words or fewer; reviewers appear by initials or role only. Reviews are evidence, never testimonials or ad copy.
