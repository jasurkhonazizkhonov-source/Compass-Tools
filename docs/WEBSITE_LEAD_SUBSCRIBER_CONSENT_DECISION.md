# Website-originated leads and the subscribers list: decision required

Status: **not implemented, on purpose.** This note explains why, and what is needed to implement it correctly.

## What was asked

Leads that arrive from the website should have their e-mail address handled for the subscribers list "only according to the consent model". If the existing data
cannot tell a marketing opt-in from a plain flight request, stop and ask for a decision.

## What the code and data say today

* The website's flight request form and the signed API the CRM exposes for it (`POST /api/v1/website/flight-inquiries`, see `docs/WEBSITE_LEAD_API.md`) carry the
  traveller's contact details, trip, passengers and notes. **They carry no marketing-consent field**: no checkbox value, no wording shown, no timestamp.
* The CRM stores nothing that records "this person agreed to marketing e-mail when they sent the request". The subscribers list has its own, separate public
  sign-up (`/api/public/subscribe`) and unsubscribe flows, which *are* an explicit opt-in/opt-out record.
* Therefore a website lead cannot be distinguished into "asked for flights only" and "also agreed to marketing". Putting every website requester on the list would add
  people who never asked for marketing e-mail. Whether that is lawful depends on the countries of the customers and the wording shown (for example opt-in is
  required in many jurisdictions; consent must be demonstrable), which is a business/legal decision, not a technical one.

## What the CRM does meanwhile

* A website lead is created exactly as before. Its address is **not** offered to the subscribers list.
* The staff tick boxes (New Lead dialog, bulk contacts) are a different case: a staff member makes the choice, the choice is logged (counts only), and an address that
  unsubscribed or is suppressed is never re-added. See `src/server/subscriber-opt-in.ts`.

## What is needed to implement it correctly (needs your decision)

1. **Decide the policy** (with your adviser): opt-in checkbox on the website form, unticked by default, with clear wording; or no marketing from request forms at all.
2. **Website** (separate repository and writer): add the checkbox and send `marketingConsent: true|false` plus the **exact wording version** shown and the time, in
   the signed request body. A missing field must mean "no".
3. **CRM**: accept the field in the lead-capture contract (validate as a strict boolean; ignore anything else), and when it is `true` call the same
   `offerAddressesToSubscribers` helper with source `website_lead_consent`, which already never overrides an unsubscribe or suppression and never duplicates. Store
   the consent evidence (wording version, time) with the subscriber row or the lead's submission record. No new IP storage.
4. **Existing leads**: do not back-fill. Past requests have no consent evidence.
5. **Tests**: signed request with and without the field, with an unsubscribed address, duplicate request (idempotency key), and a failure of the subscribers step not
   losing the lead.

Until you answer step 1, the safe state is the current one.

## Update 2026-12-18 - staff-entered and customer-entered subscribers are now kept apart, with evidence

**Implemented (additive migration `20261218000100_subscriber_consent_evidence`, tested over existing rows on a disposable database; not applied anywhere else):**

* `Subscriber.consentBasis`: `CUSTOMER_OPT_IN` (the person signed up themselves), `STAFF_ATTESTED` (a staff member stated the person agreed, with their name, the time and the exact wording they confirmed in `consentRecordedById`, `consentRecordedAt`, `consentWording`), `STAFF_ENTERED` (a staff member only typed the address), `LEGACY_UNVERIFIED` (older record, origin not recorded). The database default is the non-sendable `STAFF_ENTERED`, so a future code path must say how an address arrived.
* The staff tick boxes (New Lead, bulk contacts) now start **unticked**, and their wording is the staff member's statement ("This customer has agreed to receive marketing emails: ..."). Ticking it records `STAFF_ATTESTED`. The Administrator's pasted list needs the same statement (the server refuses it without).
* Marketing campaigns are sent only to active subscribers whose basis is `CUSTOMER_OPT_IN` or `STAFF_ATTESTED`, and **not** `LEGACY_UNVERIFIED` by default (changed 18 Dec 2026, second pass: the safe default; `MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS=false` is the explicit business decision to keep sending to them, and System Health then warns). `STAFF_ENTERED` is never sent to. Unsubscribe and suppression still win and are still re-checked at send time. Sequence follow-ups (one-to-one e-mail) are not marketing campaigns and are unaffected.
* How existing rows were classified: added by the old pre-ticked boxes (`crm_new_lead`, `crm_bulk_contacts`) -> `STAFF_ENTERED` (they will no longer receive campaigns); the Administrator's old pasted lists, rows with no source and the records created by an opt-out -> `LEGACY_UNVERIFIED`; every other source (the public sign-up form) -> `CUSTOMER_OPT_IN`. **No existing status changed.**
* ~~A person who signs up on the website themselves becomes `CUSTOMER_OPT_IN` even when a staff member had typed the address first.~~ **Changed 21 Dec 2026:** signing up again never changes a stored subscriber. A staff-typed address (`STAFF_ENTERED`) keeps its basis and stays out of marketing until an Administrator attests it (Subscriptions > Add subscribers, which is also audited since 24 Dec); an unsubscribed or suppressed address is never re-subscribed by the website form (the attempt is audited as `SUBSCRIBER_RESUBSCRIBE_BLOCKED`); every address is on the list once, whatever its letter case, and a campaign mails an address once. The website answers "already registered" only for an active subscriber. Double opt-in remains undecided (`docs/OWNER_ACTIONS_AND_DECISIONS.md` sections 22-23).

**Still your decision (not a technical question):**

1. Whether a staff member's statement is enough in law for your customers and countries. The record is evidence, not proof; ask your adviser. The website's flight-request form still carries no consent field (see above), so website leads are still never offered to the list.
2. What to do with the `LEGACY_UNVERIFIED` records: **by default they are no longer sent to after this release** (nobody is unsubscribed; they wait). To keep sending to them set `MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS=false`, which is your decision and your adviser's, not a technical one. Check how many there are in System Health ("Marketing consent records") and in the Subscriptions page header before deploying, because campaigns reach fewer people from the first send.
3. The `STAFF_ENTERED` records from the old pre-ticked boxes: they stop receiving campaigns after deployment. A staff member who knows the person agreed re-qualifies one by adding the address again with the "agreed" box ticked (a lead, the bulk contacts dialog or the Administrator's pasted list): that records their name, the time and the exact wording on the existing row (`STAFF_ATTESTED`) and changes nothing else; an unsubscribed or suppressed row is never touched. An "ask them to confirm" e-mail would be a separate follow-up.
4. Wording for the public sign-up form is set on the website, which records no wording today (`consentWording` is empty for those rows).
