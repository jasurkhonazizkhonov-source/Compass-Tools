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
