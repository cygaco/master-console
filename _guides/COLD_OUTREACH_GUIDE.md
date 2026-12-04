---
guide: COLD_OUTREACH
anchor: none
shape: walkthrough
timing: project-start
lead_time: "Set up a separate mail subdomain with its DNS entries, then warm it up ahead of real sending"
---

# COLD_OUTREACH_GUIDE.md — Cold Email Your AI Runs and You Sign (for Total Newbies)

> **Who this is for:** You have a product, or an early version of one, and no audience. You want first conversations with businesses that might use it. Your AI assistant does the legwork. You sign every batch before anything is sent, and you answer every real person yourself.
>
> New here? Read `_guides/README.md` once for the shared preamble. This guide builds on [`EMAIL_GUIDE.md`](./EMAIL_GUIDE.md) and does not repeat it.

> ## ⚠️ READ THIS FIRST — this is NOT legal advice
> This guide is a cautious working routine for writing to businesses that never signed up. **It is written for the UNITED STATES. It is not legal advice, it is not written by a lawyer, and it does not make you compliant by itself.** Read section 2 and the official pages before you send anything. If anyone on your list is outside the United States, stop and check the rules where they are first.

**🔴 YOU MUST DO THIS** = only you, a human. **🤖 AI CAN DO THIS** = hand it to your assistant. **🧒 *Newbie note:*** = a plain-language aside.

The example product in this guide is invented: an invoicing app for freelance translators, at `yourapp.example`.

---

## 1. ELI5 - what is cold outreach?

Cold outreach is writing to a business that did not ask to hear from you. It is a small, careful, hand-checked activity. It is a different thing from a newsletter, which goes to people who opted in ([`EMAIL_GUIDE.md`](./EMAIL_GUIDE.md) section 6).

The routine in one line: the AI finds and drafts, you read and sign, the AI sends exactly what you signed, and every reply from a real person comes to you.

**Hard lines. Write them into your plan now, while you are calm:**

- Nothing is sent without a batch you signed.
- No bought lists and no scraped lists.
- No cold text messages. [`COMPLIANCE_TRIGGERS_GUIDE.md`](./COMPLIANCE_TRIGGERS_GUIDE.md) explains why in its text-message item.
- Any complaint stops all sending until you have looked at it.

---

## 2. The rules before you write (United States)

Every sentence in quotation marks below is the source page's own wording. Lines that start with "In plain words:" are our reading, not the law. Read the full pages; these are short extracts.

### US commercial email (the FTC's CAN-SPAM guide)

All quotes in this block are from https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business (accessed 2026-12-03).

**What it covers**

- "the CAN-SPAM Act doesn’t apply just to bulk email. It covers all commercial messages"
- On what counts as a commercial message: "the primary purpose of which is the commercial advertisement or promotion of a commercial product or service"
- "The law makes no exception for business-to-business email."

In plain words: our reading is that a cold email offering your product is likely a commercial message, even if you send only a few to other businesses. This guide treats it as one.

**Who is writing**

- "Don’t use false or misleading header information."
- On the From, To, Reply-To and routing information: "must be accurate and identify the person or business who initiated the message."

**Subject line**

- "Don’t use deceptive subject lines. The subject line must accurately reflect the content of the message."

**Saying it is an ad**

- "Identify the message as an ad."
- "you must disclose clearly and conspicuously that your message is an advertisement."

**Your postal address**

- "Tell recipients where you’re located. Your message must include your valid physical postal address."

In plain words: sort out which address you will print before your first batch. The page lists the kinds that count, including some alternatives to a street address. If you work alone from home, use a box instead of your home address: "a post office box you’ve registered with the U.S. Postal Service" or "a private mailbox you’ve registered with a commercial mail receiving agency established under Postal Service regulations".

**Opting out**

- "Tell recipients how to opt out of receiving future marketing email from you."
- On the explanation inside the message: "a clear and conspicuous explanation of how the recipient can opt out of getting marketing email from you in the future"
- "Give a return email address or another easy Internet-based way to allow people to communicate their choice to you."
- "Make sure your spam filter doesn’t block these opt-out requests."

**Honoring an opt-out**

- "Honor opt-out requests promptly."
- "Any opt-out mechanism you offer must be able to process opt-out requests for at least 30 days after you send your message."
- "You must honor a recipient’s opt-out request within 10 business days."
- "You can’t charge a fee, require the recipient to give you any personally identifying information beyond an email address"
- On addresses after an opt-out: "you can’t sell or transfer their email addresses, even in the form of a mailing list"

In plain words: this guide's own rule is stricter and simpler. Take the person off the list as soon as you see the request.

**When something or someone sends for you**

- "Monitor what others are doing on your behalf."
- "you can’t contract away your legal responsibility to comply with the law."

In plain words: our reading is that handing the work to an assistant, a script or a hired service does not hand over your responsibility. That is one reason you sign every batch.

### Gmail's sender rules (Google's rules, not law)

These are Google's rules for sending to Gmail. All quotes in this block are from https://support.google.com/a/answer/81126 (accessed 2026-12-03).

For every sender:

- "Starting February 1, 2024, all email senders who send email to Gmail accounts must meet the requirements in this section."
- "Set up SPF or DKIM email authentication for your sending domains."
- "Ensure that sending domains or IPs have valid forward and reverse DNS records, also referred to as PTR records."
- "Use a TLS connection for transmitting email."
- "Keep spam rates reported in Postmaster Tools below 0.3%."
- "Format messages according to the Internet Message Format standard, RFC 5322."
- "Don’t impersonate Gmail From: headers."

The page has further requirements for large senders, introduced like this: "email senders who send more than 5,000 messages per day to Gmail accounts must meet the requirements in this section". Read the page to see what applies to you.

### Outside the United States

In plain words: rules elsewhere differ, and some places are stricter about contacting people unasked, so check before writing to anyone outside the US.

- UK, the ICO's guidance on electronic mail marketing: "You must not send marketing emails or texts to individuals without specific consent." https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guide-to-pecr/electronic-and-telephone-marketing/electronic-mail-marketing/ (accessed 2026-12-03). That line is about individuals, while this guide is about writing to businesses, so check how the rules treat the business address you have. The page carries a notice that the guidance is under review and may change.
- EU, the ePrivacy Directive: https://eur-lex.europa.eu/eli/dir/2002/58/oj (no text from it is quoted here; open it and read it)

### The list itself is personal information

This guide's own rule: hold only the details you need, in one place, and remove a person's details when they ask, but leave their address on the suppression (do-not-contact) list so they are never written to again. For the privacy rules, see [`PRIVACY_GDPR_GUIDE.md`](./PRIVACY_GDPR_GUIDE.md).

---

## 3. Keep your sending identities apart

Each identity builds its own reputation. Keeping them separate makes it less likely that trouble with cold mail spills into the mail your users depend on.

| Mail | Sends from | Example |
|---|---|---|
| **Cold outreach** | A dedicated mailbox on a subdomain of its own. **Never send it from your main domain itself.** | `hello@outreach.yourapp.example` |
| **Product mail** (receipts, notices) | Its own subdomain or provider | `receipts@mail.yourapp.example` |
| **Sign-in codes** | The sign-in provider's own sending stream | See [`AUTH_GUIDE.md`](./AUTH_GUIDE.md) |

**Use a real hosted mailbox for outreach**, one you can log into on your phone, and not only a sending API. Replies then reach you, and your assistant can read the threads and stop writing to someone who has answered. Check the provider's current price before you sign up.

### 🔴 Set up authentication - YOU MUST DO THIS

1. Create the outreach subdomain and its mailbox.
2. Add SPF, DKIM and DMARC records for the sending subdomain. The how is in [`EMAIL_GUIDE.md`](./EMAIL_GUIDE.md) section 4.
3. Add a DMARC policy on the root domain as well.
4. Start DMARC in monitoring mode (`p=none`). Tighten it after the reports come back clean.

> **🤖 AI CAN DO THIS:** read the records your mailbox provider asks for, check that the published DNS matches them, and summarize the DMARC reports for you.

### Warm up honestly

A new mailbox has no history. Warm it up with real, low-stakes, honest messages to low-priority contacts, for example an honest request for feedback on an early version. Start small, at the daily cap you wrote in your plan. **Never use a warm-up service that fakes opens or replies.**

These messages still offer or mention your product, so treat them under section 2 like any other outreach.

---

## 4. Build the list

**First, describe who you want to reach in a single line**, clear enough that a stranger could apply it. Invented example: *a small translation agency that bills clients in more than one currency and sends its invoices by hand.*

**Name your public sources** for finding such businesses before you search, and write them down.

**Score each business on a few parts.** One part must be: *it has exactly the problem the product solves.*

- Every point needs a link to where you saw the evidence.
- Anything unknown scores zero. Never guess.

**One row per business:**

| Field | What goes in it |
|---|---|
| id | A short stable identifier |
| business | Its name |
| role | The role of the person you would write to |
| region | Where they are |
| segment | Which kind of customer |
| contact route | The public business route |
| source links | Where you saw each fact |
| hook | Why them |
| unknowns | What you still do not know |

**List rules:**

- Use only contact points a business publishes for work. Leave private email addresses out.
- Stay out of gated directories (behind a login, payment or approval); do not scrape or buy lists.
- Remove duplicates before a row enters.
- Hold any row where you cannot tell who decides.
- Enrichment (adding detail later) is a separate pass.
- One store holds every contact. Batches, send records and notes refer to rows by id.

**Write down what the list proves and what it does not.** It shows that this kind of business exists. It does not show that the problem is common.

### Check every address before it enters a batch

- It has a valid form.
- Its domain accepts mail.
- Role addresses and throwaway addresses get a warning for you to look at.
- The exact address appears on the business's own website.

> **🤖 AI CAN DO THIS:** search the named sources, fill the rows with links, flag duplicates and unknowns, and run the address checks.

---

## 5. Send the least valuable messages first

Spend your weakest message on the contacts you would least mind losing.

| Wave | Who | What you send | When |
|---|---|---|---|
| **First** | The contacts you would least mind losing | An honest request for feedback. It doubles as warm-up. | Once the mailbox and authentication are ready |
| **Next** | The middle group | A message improved by what you learned | After you have read the replies and the major product changes have landed |
| **Last** | Your best contacts | Your best offer, a single time | Only when everything they would need is live |

---

## 6. Write the email

- Short and plain.
- A single link. No images.
- **No tracking pixel and no per-person links.**
- To measure a batch, add link parameters to that one link, the same for everyone in the batch.
- Run a word check before approval: keep a list of hype words you never want to send, and have the assistant flag them.
- Before approval, check the draft against each quote in section 2.

An invented template:

```
Subject: Invoicing tool for translation agencies - may I ask your view?

Hello,

I saw on your website that you bill clients in several currencies.
I am building an invoicing app for freelance translators and small
agencies, and I would value your honest view of the early version:

https://yourapp.example/early?batch=first

This message is an advertisement for my product.
If you would rather not hear from me, reply "no thanks" and I will
not write again.

[Your name]
[Your business name]
[Your valid physical postal address]
```

---

## 7. The per-batch routine

This is the heart of the guide. Run every step, for every batch.

1. **🤖 The AI picks the batch**, warmest contacts first within the current wave, inside the day's cap.
2. **🤖 The AI writes an approval sheet**: one row per person with who, why them (with the source link) and the exact email text.
3. **🔴 You read the sheet and sign it.** The signed sheet is the record of what you approved.
4. **🤖 The AI generates the send files from the signed sheet.** Nobody edits them by hand. A change means a new sheet and a new signature.
5. **🤖 The AI proves the send files match the signed sheet** word for word, and shows you the result.
6. **🤖 A self-test goes to your own inbox.** 🔴 Open it and click the link.
7. **The gate.** Before each batch, all of these must be true:
   - Every email of the previous batch shows in Sent.
   - The Inbox **and** the Spam folder were read. A reply can land in Spam.
   - Bounces and complaints were checked against the stop rules in section 8.

   A gate note that does not say both folders were read is not a pass. A typed "pass" is not proof that someone looked, so the note says what was seen.
8. **🤖 Send with fixed spacing** between emails.
9. **🤖 Write the send record:** which rows, which text, when.
10. **🤖 Log each touch** against the contact's row.
11. **Handle replies by type** (section 9).

For the first batch there is no previous batch; say so in the gate note and still read both folders.

---

## 8. Stop rules and the ramp

Apply these in order.

1. **Any complaint stops everything.**
2. **If an email bounces, stop raising volume** and check that address.
3. **Bounces that cluster** mean: go through your list, remove the bad rows, then return to the previous, lower volume.
4. **Any reply takes that person out of every further automatic send.** You answer by hand.

**The ramp:** raise the daily cap by a small step only after several clean days in a row. Write your own numbers for the cap, the step and the clean stretch into your plan before the first batch, so they are not decided in the moment.

**After the last batch**, keep the outreach mailbox open and read it, Inbox and Spam, for at least 30 days, the opt-out period quoted in section 2. Take anyone who asks to stop off the list as soon as you see it.

---

## 9. Replies by type

| Reply | What happens |
|---|---|
| **Interested** | 🔴 You answer personally, soon |
| **"No thanks"** | Thank them and take them off the list |
| **Bounce** | Mark it, take it off, check the quality of the list |
| **Auto-reply or out-of-office** | No automatic resend |
| **Angry reply or complaint** | A short apology, off the list at once, stop the batch, look at what went wrong |

Keep a suppression list: everyone who must not be written to again, by row id and by address.

---

## 10. If your assistant builds a small sending script

Put the refusals in the script, not in anyone's memory.

- No credential, no send. It fails closed.
- A row's gate field must literally say `pass`, and the fields that record what was seen (Inbox read, Spam read, who looked, when) must be filled in. If any is empty, the script refuses to send that row.
- A cap on how many it sends per run.
- It checks the suppression list by row id **and** by address.
- It writes each send to the send record as it goes, and never resends a row already in the record. If it stops between a send and its record, check that row by hand before you run the script again.
- There is one complete sending route, and no side door around these checks.

Send through the mailbox's standard connection with an app password kept as a secret. Do not have the assistant click through webmail to send; that is fragile. The assistant may still read the mailbox.

> **🧒 *Newbie note:*** An "app password" is a separate password your mailbox provider issues for a program. Never paste it into a chat or commit it to your code.

---

## 11. What only YOU can do vs your AI assistant

| The step | Who |
|---|---|
| Create the outreach mailbox and add the DNS records | **🔴 YOU** |
| Decide the target profile, the offer and your caps | **🔴 YOU** |
| Choose the postal address you will print | **🔴 YOU** |
| Find businesses, fill rows, check addresses | **🤖 AI** |
| Draft the approval sheet | **🤖 AI** |
| Read and sign every batch | **🔴 YOU** |
| Generate send files, prove they match, send, record | **🤖 AI** |
| Confirm what the gate saw in Inbox and Spam | **🔴 YOU** check the note |
| Answer every real person | **🔴 YOU** |
| Decide to restart after a complaint | **🔴 YOU** |

---

## 12. Top newbie mistakes (and the fix)

1. **Sending cold mail from the root domain.** → Use a dedicated mailbox on its own subdomain.
2. **Using a warm-up service that fakes engagement.** → Send real, honest messages to real people.
3. **Writing to your best contacts first.** → Start with the ones you would least mind losing.
4. **Filling unknown facts with guesses.** → Unknown scores zero; every point has a link.
5. **Approving "a campaign" instead of the exact text.** → Sign a sheet with each person and each email.
6. **Fixing a typo directly in the send file.** → Change the sheet, sign again, generate again.
7. **Reading only the Inbox.** → Read Spam too, every time.
8. **Letting an automatic follow-up reach someone who replied.** → A reply removes them from automatic sends.
9. **Raising the cap because a day felt fine.** → Follow the ramp you wrote down.
10. **Adding a tracking pixel.** → Use parameters on the single link.

---

## 13. What this guide does not cover

No sending tool, no paid tests, and no results of any kind. It does not tell you what response to expect.

---

## 14. Cross-references

- [`_knowledge/growth-mechanics/COLD_OUTREACH_RAILS.md`](../_knowledge/growth-mechanics/COLD_OUTREACH_RAILS.md) - the same routine as checkable rules.
- [`EMAIL_GUIDE.md`](./EMAIL_GUIDE.md) - SPF, DKIM, DMARC, subdomains, warm-up, and mail to people who opted in.
- [`PRIVACY_GDPR_GUIDE.md`](./PRIVACY_GDPR_GUIDE.md) - handling the personal information in your list.
- [`COMPLIANCE_TRIGGERS_GUIDE.md`](./COMPLIANCE_TRIGGERS_GUIDE.md) - why text messages are a separate matter.
- [`COMMUNITY_DISTRIBUTION_GUIDE.md`](./COMMUNITY_DISTRIBUTION_GUIDE.md) - reaching people through communities.

---

## 15. Official sources (the source of truth — rules change, always re-check)

- **FTC, CAN-SPAM Act: A Compliance Guide for Business** (US): https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business (accessed 2026-12-03)
- **Google, Email sender guidelines** (the provider's rules, not law): https://support.google.com/a/answer/81126 (accessed 2026-12-03)
- **ICO, Electronic mail marketing** (UK): https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guide-to-pecr/electronic-and-telephone-marketing/electronic-mail-marketing/ (accessed 2026-12-03)
- **EU ePrivacy Directive** on EUR-Lex: https://eur-lex.europa.eu/eli/dir/2002/58/oj (pointer only; open it and read it)

---

*Part of the MC launch-guide library (`_guides/`). Last reviewed: 2026-12. Email rules and provider requirements change; the official sources above are the source of truth, and this guide is not legal advice.*
