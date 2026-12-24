# Owner decisions and external actions (19 December 2026)

Everything here is something **Claude cannot or must not do from the repository**: it needs a decision, a provider account, the production server, or a real mail client. Nothing in this file has been done. Each item says what to do, in what order, what the result should look like and what to bring back.

Deployment is **not** approved by any of this, and none of it changes production by itself.

| # | Item | Kind | Blocks a production deployment? |
|---|---|---|---|
| 1 | Regular / sequence / marketing e-mail design | **Done in code** (approved 19 Dec 2026), needs real-client check (item 14) | no |
| 2 | Header logo size | **Done**: 161×68 header, 110×46 signature (as in the approved screenshot) | no |
| 3 | Per-company accent colour | Decision | no |
| 4 | Marketing consent counts | Production read-only query + decision | **yes, before any marketing send** |
| 5 | Quote-link host (apex or www) | Decision | **yes, before the quote link is switched** |
| 6 | Booked-customer link expiry | Decision | no |
| 7 | Privacy wording | Decision (legal) | no, but before public launch |
| 8 | Website forwarding | Website-project work | **yes, before the quote link is switched** |
| 9 | Signing-secret equality | Production check | **yes** |
| 10 | Cloudflare settings | Provider access | **yes** (HTTP is still served) |
| 11 | Docker rehearsal | A machine with Docker | recommended |
| 12 | VPS backup and restore checks | Server access | **yes** |
| 13 | Google OAuth path | Decision + Google review | yes for anyone beyond test users |
| 14 | Real e-mail clients | Real mailboxes | **yes** (the new designs) |
| 15 | Reply-detection real check | Real Gmail account | no |
| 16 | Terser advisory | **Resolved** (override to the patched 5.51.4; audit shows 0) | no |
| 17 | Deployment approval | Owner | n/a |
| 18 | Google Search Console follow-up (section 18) | Deployment + Cloudflare setting | **yes** (the www / http duplicates only disappear after a deploy and Always Use HTTPS) |
| 19 | New public wording to read (section 19) | Review | no |
| 20 | VPS `.env`: rename `TUNNEL_TOKEN` to `CLOUDFLARE_TUNNEL_TOKEN` if it was made from the old example (section 20) | Server access | **yes** (compose will not start without it) |
| 21 | Look at one real e-mail in Gmail, Outlook and Apple Mail after the size change (section 21) | Real mailboxes | **yes** (with item 14) |

---

## 3. Per-company accent colour

The approved design is one fixed navy palette (`CORPORATE` in `src/server/email/itinerary-design.ts`), the same for every company. `ResolvedCompanyBranding.brandColor` already exists and is used only for the author's own buttons and links in sequence / marketing content.
To support a company-specific accent later: (1) derive the header/bar colour from `brandColor` and compute the light band and border tints from it; (2) require a contrast check (the test `the palette keeps its text readable` is the template: white text on the header, 4.5:1 for small text); (3) fall back to the navy when a company's colour is missing or too light; (4) re-render every e-mail type for each colour. Estimated at about a day including tests. **Decision needed: keep one navy, or per-company colours.**

## 4. Marketing consent: read-only counts for you to review

The safe default is in force: a subscriber whose `consentBasis` is `LEGACY_UNVERIFIED` is **excluded** from marketing unless `MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS=false` is set explicitly (`src/lib/subscriber-opt-in.ts`). `STAFF_ENTERED` is never sent. Unsubscribed and suppressed addresses are never sent.

Run these **read-only** queries on the production database yourself (for example with `psql` from the VPS, or any read-only client). They select only counts, no addresses:

```sql
-- how many subscribers by how they arrived and their current status
SELECT "consentBasis", "status", COUNT(*) AS subscribers
FROM "Subscriber"
GROUP BY "consentBasis", "status"
ORDER BY "consentBasis", "status";

-- the same, per company
SELECT "companyId", "consentBasis",
       COUNT(*) FILTER (WHERE "status" = 'SUBSCRIBED')   AS subscribed,
       COUNT(*) FILTER (WHERE "status" = 'UNSUBSCRIBED') AS unsubscribed,
       COUNT(*) FILTER (WHERE "status" = 'SUPPRESSED')   AS suppressed
FROM "Subscriber"
GROUP BY "companyId", "consentBasis"
ORDER BY "companyId", "consentBasis";

-- who would receive a campaign today under the safe default (counts only)
SELECT "companyId", COUNT(*) AS would_receive
FROM "Subscriber"
WHERE "status" = 'SUBSCRIBED' AND "consentBasis" IN ('CUSTOMER_OPT_IN', 'STAFF_ATTESTED')
GROUP BY "companyId";
```

**Bring back:** the three result tables. **Decide:** whether the `LEGACY_UNVERIFIED` group should be asked to confirm (requalification), left excluded, or (only on your explicit decision, and with legal advice) included. Do not set `MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS=false` without that decision.

## 5. Quote-link host

The link is built in one place (`buildPublicQuoteUrl` in `src/lib/company-config.ts`). The required public form is `https://businessflights.travel/quote/<token>`; it is produced when `PUBLIC_QUOTE_BASE_URL=https://businessflights.travel/quote` is set. That variable is **deliberately unset in production** until the website forwards the pages (item 8). Whether the host is `businessflights.travel` or `www.businessflights.travel` is your decision; the code accepts either and never guesses.
After deciding: set `PUBLIC_QUOTE_BASE_URL` (and `ASSET_PREFIX=/crm-static`) as **build** arguments, rebuild the image, deploy it to staging, and only then to production (`docs/PUBLIC_QUOTE_URL.md` section 4, "Activation order and rollback", has the order and the checks).

## 6. Booked-customer link expiry: what the code does today

Every quote link carries `linkExpiresAt`, set to 20 days after a send that really went out (`QUOTE_LINK_TTL_DAYS`, 15–365, or 0 for never). The check (`activeQuoteLinkWhere` in `src/lib/quote-link.ts`) does not look at the quote's status, so **a customer who has already booked reaches the same expiry**: after it, they see the expired page, which for a booked customer offers a "Booking confirmation request" contact instead of an updated-quote request (`src/components/customer/expired-quote-notice.tsx`). Resending the quote or using Replace Link gives a new 20-day link.
**Decision:** keep this (links to booked customers expire too), or make a booked quote's link not expire (set `linkExpiresAt = null` when a booking is recorded). Making a link permanent means anyone holding the old e-mail can open the confirmation page indefinitely; that is the trade-off.

## 7. Privacy wording

The passage is in `src/app/(marketing)/privacy/page.tsx`, section "Service providers": it names Google and Cloudflare and refers to "a hosting provider that runs the application and its PostgreSQL database" without naming it. Naming the provider (for example OVHcloud) is more transparent and lets a reader find that provider's own terms; leaving it generic needs no update if you change hosts. Whether either is required for your customers' jurisdictions is a **legal question for you or counsel**; nothing here is legal advice. No change was made.

## 8. Website forwarding (separate website project)

Forward only these exact shapes to the CRM (full reasoning in `docs/PUBLIC_QUOTE_URL.md`); `GET` and `POST` where the page is a form:

* `^/quote/[A-Za-z0-9_-]{32}(/book|/confirmation)?$`
* `^/api/track/quote-open/[A-Za-z0-9_-]{32}$` (GET)
* `^/crm-static/_next/static/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$` (GET)

Never forward a bare `/crm-static/*`: a dot-segment such as `/crm-static/%2e%2e/api/health` is normalised before routing and would reach other CRM routes. The test `src/lib/__tests__/crm-static-allow-list.test.ts` reads these patterns from `docs/PUBLIC_QUOTE_URL.md` and tries hostile paths. Pass the CRM's response headers through unchanged. Build the CRM image with `ASSET_PREFIX=/crm-static` and `PUBLIC_QUOTE_BASE_URL`. **Verify:** open a real quote link on the website host, confirm the page renders with styles, the booking form submits, and `https://<website>/crm-static/%2e%2e/api/health` returns 404 (not 200).

## 9. Signing-secret equality (without showing the secret)

The website and the CRM must hold the same `LEAD_INGEST_SECRET`. Compare a short derived tag instead of the secret. On each side run (the output is 8 hex characters; the secret is never printed):

```bash
# CRM: inside the app container (service name "app" in compose.yaml)
docker compose exec app node -e "const c=require('crypto');console.log(c.createHmac('sha256',process.env.LEAD_INGEST_SECRET||'').update('compare-v1').digest('hex').slice(0,8))"
# Website: the same one-liner in an environment that has the website's secret under the name it uses
node -e "const c=require('crypto');console.log(c.createHmac('sha256',process.env.LEAD_INGEST_SECRET||'').update('compare-v1').digest('hex').slice(0,8))"
```

The two tags must be identical. If the secret is empty the tag is that of an empty key: check the variable is set first (`test -n "$LEAD_INGEST_SECRET" && echo set`). Do not paste either secret anywhere. During a rotation the CRM also accepts `LEAD_INGEST_SECRET_PREVIOUS`.

## 10. Cloudflare

In the Cloudflare dashboard for `compass-tools.com`: **SSL/TLS → Edge Certificates → Always Use HTTPS = On** and **Minimum TLS Version = TLS 1.2**. For the website zone, add the strict forwarding rules of item 8 (never a bare prefix) and keep **Normalize incoming URLs** on. **Verify** from any machine: `curl -sI http://compass-tools.com/` shows `301` and a `https://` `Location`; `curl -sI https://compass-tools.com/api/health` shows `200` with `strict-transport-security`. (On 18 Dec 2026 at 19:39 PST `http://compass-tools.com/` still answered `200` over plain HTTP.)

## 11. Docker rehearsal

Docker is not installed on the development machine, so no real container run has happened here. What has been rehearsed locally **without** Docker is the script logic: `deploy/rehearsal/restore-rehearsal.sh` (142 checks passed against a real PostgreSQL 17 on 18 Dec 2026), `backup-retention-test.sh` and `uploads-restore-test.sh`, all against throw-away databases. What still needs Docker is the image, Compose, the container's database user, networking and `cloudflared`: run `bash deploy/ci-smoke.sh` on a machine with Docker (CI does this on every push), and follow the spare-VPS rehearsal described in `docs/DEPLOYMENT_OVHCLOUD_CLOUDFLARE.md` (section on the restore rehearsal) before depending on a new server. Never run any of it against production.

## 12. VPS backups: staged verification (nothing destructive)

1. **Read-only first:** `bash deploy/backup-check.sh` (changes nothing; exit 0 = a recent, non-empty database and uploads backup exists and the last scheduled run did not fail, **not** proof that it restores) and `bash deploy/uploads-usage.sh` (disk and uploads usage report).
2. **Clock:** `timedatectl` must show `System clock synchronized: yes` (backup naming and retention depend on it).
3. **Versions:** confirm the scripts on the VPS match the repository (`git -C <deploy dir> rev-parse HEAD`).
4. **Failure notice:** after your approval, install `deploy/systemd/compass-tools-backup-failure.service` and trigger it once on purpose (`systemctl start compass-tools-backup-failure.service`) to see the alert arrive.
5. **Restore proof:** `bash deploy/restore-db.sh <the latest .dump>` **without** `--replace`. That default is a test restore: it reads the whole file, loads it into a throw-away database `compass_restore_check` next to the live one, prints row counts for core tables, and drops it; the live database and site are untouched. Compare the counts with the live system. **Never add `--replace` without a separate go-ahead:** that replaces the live database.
6. **Keys and off-site copy:** confirm where the recovery key is kept (not on the VPS) and that a copy of the backups exists off the server.

## 13. Google OAuth: the two options

| | Keep `gmail.metadata` (today) | Send-only (`gmail.send` only) |
|---|---|---|
| Scopes | `gmail.send` (sensitive) + `gmail.metadata` (restricted) | `gmail.send` only |
| Reply detection | Works: automatic follow-ups stop when a customer replies | Lost: sequences keep sending after a reply unless staff stop them |
| Google review for use beyond test users | Verification **and** a restricted-scope security assessment (annual) | Verification of a sensitive scope only |
| Code change | none | remove `gmail.metadata` from `GMAIL_CONNECT_SCOPES` and the permission copy, and disable the reply check |

The scopes are listed in one place (`src/lib/gmail-permission-copy.ts`) and compared by a test. **Decision:** which option. No scope or Google setting was changed.

## 14. Real e-mail-client test matrix

Send each message from a staging/test mailbox to **your own** test inboxes only (never customers). For each cell record: the logo is white on navy (not a white box), the header, boxes and signature look like the approved screenshot, nothing overflows, links and the unsubscribe link work, and the plain-text view reads correctly.

| Message to send | Gmail web | Gmail iOS | Gmail Android | Outlook desktop | Outlook mobile | Apple Mail Mac | Apple Mail iOS |
|---|---|---|---|---|---|---|---|
| New quote (round trip, connections) | | | | | | | |
| Exchange quote | | | | | | | |
| Cancellation notice and confirmation | | | | | | | |
| Booking / airline confirmation | | | | | | | |
| Manual e-mail, short | | | | | | | |
| Manual e-mail, long with list and link | | | | | | | |
| Sequence step (with unsubscribe) | | | | | | | |
| Marketing campaign (test send) | | | | | | | |

Repeat each in **light and dark mode**, with **images blocked** and **images on**. Dark mode: the e-mails declare light colours only; some apps (Gmail mobile, Outlook) invert colours anyway: check the navy header and the white logo remain legible. Classic Outlook desktop (Word engine) ignores rounded corners and `max-width`; the e-mail has a fixed-width wrapper for it, so expect square corners, not a broken layout.

## 15. Reply detection: a real check

In **System Health** the reply-detection check should show every connected mailbox with a recent "last checked" time. Steps: (1) connect a test Gmail account that has granted `gmail.metadata`; (2) send a sequence step to a second test address you control; (3) reply from that address; (4) the enrollment shows as replied (allow up to the 30-minute check window) and System Health lists the mailbox as checked within the last 30 minutes. A mailbox that has the permission but has **never** completed a check, or has not for over 30 minutes, shows a warning. **Bring back:** the System Health row and the time of the reply.

## 16. Terser advisory (build tooling only): resolved

**Resolved on 19 Dec 2026.** `npm audit` (including dev dependencies) reported four moderate findings in one chain: `@opennextjs/cloudflare@1.20.18` → `@opennextjs/aws@4.2.0` → `@node-minify/terser@10.5.0` → `terser@5.46.0`, advisory GHSA-6jpm-p5cq-9q44 (an input sourcemap's `sourcesContent` can leak original source into minified output; fixed in terser 5.51.3). Earlier reports said no safe fix existed. That was wrong: a patched release exists in the same major version, but `@node-minify/terser` pins `terser` to an exact version, so only an npm `overrides` entry can take it. `package.json` now overrides `terser` to `5.51.4` (the latest 5.x). Checked: the real `@node-minify/terser` wrapper still minifies and its output parses, and an input sourcemap's source text no longer reaches the output map. `npm audit` now reports 0 vulnerabilities, with and without dev dependencies. The chain is build tooling for the unused Cloudflare Workers path and never enters the production image (the Docker runner stage copies only the traced standalone output). Nothing for you to do. The Workers build itself still cannot be run on the development machine, so that path has not been exercised with the new terser.

## 17. Deployment

Not approved. Suggested order when you are ready: items 4, 5, 8, 9, 10, 12 decided/verified → build image with the quote variables → staging → real-client matrix (14) → production.

## 18. Google Search Console: what each report means and what to do

Measured on 18 Dec 2026 (23:40 PST, plain public GET requests; the live site then served the older deployment). Google's indexing decisions are external and take days to weeks: fixing the code does not index anything by itself.

| Search Console report | What is happening | Intentional? | Code change | Your action |
|---|---|---|---|---|
| **Alternate page with proper canonical tag** (the `www` and `http` versions of the home, feature, privacy, about … pages) | The live server answers `http://…`, `www.…` and `https://…` with **200** and the same page, each carrying `<link rel="canonical" href="https://compass-tools.com/…">`. Google correctly treats the non-canonical copies as alternates. "Validation failed" means Google still finds them served as pages. | No: they should redirect | The code already redirects `www` → apex (308, one hop, query kept) and, behind Cloudflare, `http` → `https` (one hop, also from `www`); verified on a production build. The live server does not run that build yet. | Deploy a build that contains it (build with `APP_BASE_URL=https://compass-tools.com`), switch on Cloudflare **Always Use HTTPS** (item 10), check `curl -sI https://www.compass-tools.com/features/leads` shows **308** to the apex and `curl -sI http://compass-tools.com/` redirects to https; then press **Validate fix** on that report. The URLs become "Page with redirect". |
| **Discovered – currently not indexed** (`/features`, analytics, customer-management, email, quotes, sequences) | Google knows the URLs (they are in the sitemap) and has not fetched them yet: a scheduling decision, common for a young domain, not an error. Every page returns 200, has a unique title and description, a self-referencing canonical, one H1, a server-rendered 330 to 400 words, and 13 internal links from the other public pages. | Not a defect | Each feature page now has its own meta description (140 to 156 characters); the overview page now explains how the stages fit together with a link to each (it was the thinnest hub at 177 words). | After the next deploy, request indexing for `/features` only (URL Inspection → Request indexing), keep the sitemap submitted, and wait. Do not resubmit repeatedly. |
| **Crawled – currently not indexed** (`/_next/static/media/….woff2`, `/icon?…`, `/apple-icon?…` on `www` and `http`) | These are font files and generated icons that Google found through the pages' preload and icon tags. They are resources, not pages, and cannot rank. | Yes | None. Blocking them in robots.txt would stop Google rendering pages correctly, and redirecting them would break the pages that use them. | None. The `www` and `http` copies disappear from crawling once item 1 is done. |
| **Excluded by 'noindex'** (`http://www.compass-tools.com/login`) | The sign-in page deliberately carries `noindex, follow`, a self-referencing canonical, and is not in the sitemap or robots.txt (a crawler must be able to fetch it to read the directive). | Yes | None | None. Do not remove the noindex. |
| **Not found (404)**: `/cdn-cgi/l/email-protection` | That path is Cloudflare's own e-mail-obfuscation endpoint; it needs a hash and answers 404 without one. Google found it when an older version of a page contained an e-mail address that Cloudflare rewrote. No current public page contains one (a test enforces it; the live pages reference `cdn-cgi` nowhere). | Harmless | None. Do not imitate Cloudflare's route. | Optional: Cloudflare → Scrape Shield → Email Address Obfuscation = Off. Otherwise ignore; it ages out. |
| **Not found (404)**: `https://www.compass-tools.com/login` | Answered 404 when Google crawled it; on 18 Dec 2026 23:40 PST it answered **200** (noindex). A past crawl result, not a current fault. | Resolved | None | None. It will update at the next crawl. |

Everything else checked and found correct: `robots.txt` (allows public pages, blocks private CRM prefixes and `/quote/`, lists the sitemap), `sitemap.xml` (14 canonical https URLs, no login, no duplicates), unique titles and descriptions on all public pages, no images without alt text, no internal links to `http` or `www` addresses, breadcrumb and site structured data with no invented ratings, prices or awards.

## 19. Public website: Concept C is implemented (review the new wording)

On 19 Dec 2026 the approved **Concept C (Enterprise Confidence)** design was applied to every public page: `/`, `/features`, the seven `/features/<slug>` pages, `/about`, `/security`, `/contact`, `/privacy`, `/terms`. The login page, the CRM, the customer quote and booking pages and the shared 404 page were deliberately not changed. How it is built and kept separate from the CRM: `docs/PUBLIC_SITE_DESIGN_SYSTEM.md`.

**Legal wording is unchanged.** The Privacy and Terms pages only moved into a reading layout with a table of contents; a text comparison against the previous build found every sentence still present, the same sections in the same order. One thing to know, unchanged from before: the Terms page prints "Last updated: <the month it was built>" (it is generated from the build date, not from a revision date), so it shows the month of each rebuild. Whether that is the right way to date a legal document is yours to decide.

**New wording written for the redesign, for you to read.** It uses only facts already stated elsewhere on the site, and invents no figure, customer, certification or guarantee:

* Home: the "Built for everyone who touches a booking" section (agents, booking staff, managers and administrators, taken from the About page); the closing line "Talk to the Compass Tools team"; the four short Security-at-a-glance statements under the hero (each is a shorter form of a sentence on the Security page).
* Each feature page: a one-sentence **"The problem it addresses"** (general, with no product claim in it) and a **"Where it fits in the workflow"** line built from the existing workflow text.
* Security: the page heading is now "How Compass Tools protects access and customer information" (it was "Security"); the sentence that the page claims no third-party certification is now a highlighted note.

**Measured (19 Dec 2026, production build, this development machine, which was under memory pressure so single runs vary a lot):** layout shift 0 everywhere; accessibility, best-practices and SEO scores 100 in every Lighthouse run; desktop performance 96 to 100; mobile performance (simulated slow phone) 95 to 99 on a feature page but only 67 to 88 on the home page, where the cost is main-thread JavaScript (hydration of the shared app providers plus the header menu), not loading (largest content 1.4 s). axe-core found no violations on any of the 14 pages in light and dark at phone and desktop width. One thing to do later for a faster phone score, deliberately **not** done here because it touches the shared root layout used by the CRM: load the toast and tooltip providers only inside the CRM instead of on every page.

**Not verified here:** real-device and real-browser testing beyond Chromium (Safari and Firefox were not run), and the Docker image build (Docker is not installed on this machine; the CI Docker smoke test is the build evidence).

## 20. Docker / VPS preparation notes (found while checking deployment readiness)

* **Fixed in the repository:** `compose.yaml` requires `CLOUDFLARE_TUNNEL_TOKEN` in `.env`, but `.env.example` and the deployment guide said `TUNNEL_TOKEN`, so following the guide would have stopped `compose up` with a "Set CLOUDFLARE_TUNNEL_TOKEN" error (the CI smoke test sets the variable itself, so it could not notice). `.env.example` and the guide now use the name compose requires, and a test checks that every variable compose requires appears in `.env.example`. **If the VPS `.env` was written from the old example, rename the line before the next `deploy.sh`.** The container itself still receives it as `TUNNEL_TOKEN`; nothing about the tunnel changes.
* The image build needs outbound HTTPS (npm registry, the PostgreSQL apt repository, Google Fonts for the self-hosted typefaces); now stated in the guide.
* Nothing in this release changes the database schema, the Dockerfile, `compose.yaml`, the deploy scripts or any dependency.

## 21. Leads columns, e-mail sizes and phone layout (20 Dec 2026)

* **Leads list.** `Lead.tripType` and `Lead.cabinClass` already existed in the database (both indexed), were filled by the website intake and were filterable, but the list showed neither. The table now has **Trip type** and **Cabin class** columns after Route, and each phone card shows both. No schema change and no migration: every historical lead keeps exactly the values it already had (a lead made before these fields existed carries the database default, ROUND_TRIP / ECONOMY, as it always did; nothing was assigned). The labels come from one module (`src/lib/flight-labels.ts`), tested against the database enums and the form option lists. The website's request is classified correctly: it sends `tripType` explicitly and the legs only for a multi-city trip. A client that sent several legs with a non-multi-city type is still stored as multi-city with every leg kept (dropping legs or refusing the request would lose a lead); this is pinned by tests.
* **E-mail size.** The logo is now one shared set of sizes (`CORPORATE_LOGO` in `itinerary-design.ts`): header 128×54 (was 161×68), signature 92×39 (was 110×46), staff-notification mark 82×35 (was 98×41 or 86×36), the same proportions, about 20% smaller. Greeting, paragraph, headline and button sizes came down a little (body 14.5 px, nothing under 10 px). The flight leg uses the same sizes for departure and arrival. On a phone the new-quote e-mail is about 17% shorter (3,424 to 2,825 px), the staff new-sale e-mail about 19% shorter (2,770 to 2,230 px), and a flight leg is 101 px for both departure and arrival. The staff-notification page had **no phone rules for a leg at all** (its three columns were squeezed side by side, which is why the departure side looked taller than the arrival side); it now shares the same rules as the customer page. These are local renders only: nothing was sent and no real e-mail client was used. **You still need to look at one real e-mail in Gmail, Outlook and Apple Mail** (section 14).
* **Phones, CRM.** Verified against the production build with a seeded test company at 320, 360, 375, 390, 414, 768, 1024 and 1440 px for Admin, Manager and Travel Agent. Fixed: the fare quick-pick chips on the new-quote page ran off the card, a filter select on Failed Sign-ins overflowed 22 px at 320, "Back to…" links and the header queue button and the status dropdown were 16 to 28 px tall (now at least 40 px on a phone), bulk-select checkboxes have a 40 px tap area, and the Leads card is shorter. Still smaller than 32 px on a phone, left as they were: the pencil (edit) icons beside contact fields (28 px), some small toolbar icons, and the user-management toggles; none overflow or hide anything.
* **Backups.** `backup-db.sh` now prints a plain warning when `BACKUP_AGE_RECIPIENT` is not set ("this backup is NOT encrypted"). It is only a message: whether to encrypt is still your decision (D-5).

## 22. Salesboard rules, newsletter duplicates, one company per installation (21 Dec 2026)

### Salesboard: the current rules (checked against a real database; not changed)

* A sale is a booking saved as **Confirmed** with a profit (price the customer pays minus ticket nett cost, taxes and issuing fee). **"Notify team of new sale" records nothing**: it only sends the e-mail, so a sale is counted whether or not it is pressed, and pressing it twice changes nothing.
* One booking per quote (database rule), so nothing is counted twice. An exchange is its own booking and adds only its own profit; the original sale stays.
* The sale counts on the day it was last set to Confirmed. Moving it away from Confirmed and back moves it to the later day.
* Hidden accounts are left off the board and off its total.

**Decisions for you** (nothing was changed here):

1. **Who gets the sale.** It goes to the agent recorded on the quote when it first reached the customer: the agent who made the quote, or the lead's owner if the lead was reassigned before that first send. It is **not** re-assigned when the lead changes hands later. If an Administrator or Manager makes a quote for an agent's lead, the sale is credited to the Administrator or Manager. Should it go to the lead's owner instead? Changing this would also change commissions already shown.
2. **Formal (customer-signed) cancellation** keeps the original profit on the board; the commissions page labels it "Cancellation". Since 24 Dec a ticketed or confirmed booking can no longer be set to Canceled by editing it (see section 23); an un-ticketed one still can. Should a formal cancellation reverse the profit, reverse part of it, or stay as it is?
3. **Exchange bookings:** "Ticket Nett Cost" on the exchange booking must be the *extra* cost of the exchange, not the price of the whole new ticket, or its profit is wrong. Confirm that staff enter it that way. Since 24 Dec the exchange booking's form says so next to the field (section 23); the CRM cannot check it, and no existing booking was recalculated.

Fixed: a quote's first send that failed still recorded the sender, so after a reassignment the wrong agent could be credited. Changing the cost of an already confirmed sale now writes the old and new profit to the audit log (`BOOKING_PROFIT_CHANGED`).

### Newsletter: one entry per address

* Signing up again, on the website or through staff, never changes the stored entry: not its status, consent basis, unsubscribe or suppression. Campaigns send once even if older rows differ only in letter case.
* **Behaviour change:** the website form no longer re-subscribes an address that had unsubscribed. There is now no way for that person to come back on their own; double opt-in (still undecided) would give one.
* An address staff typed in (no recorded agreement) is **no longer** upgraded to "customer opted in" when its owner signs up on the website; it stays excluded from marketing until an Administrator attests it (Subscriptions > Add subscribers).
* The database rule is on the address as stored; every writer stores it in lower case. A case-insensitive unique index was not added, because creating it would fail if production already holds two rows that differ only in case.
* The website shows "already registered" only after **both** releases: the CRM, and the website commit "Say when a newsletter address is already registered". Either order is safe.

### One company per installation (finding A-01)

A new release is the same company, not a new one. Upgrades create no company. The one accidental route found was `prisma/bootstrap-company.ts` adding a second company to a fresh database (which already has the placeholder row); it now fills that row in. The wider decision (A-01: platform-wide pages behind a company-level role) is still yours.

## 23. Duplicate flight requests, exchange cost, cancellation, marketing footer (24 Dec 2026)

### Before you deploy this release (nothing here has been run on the server)

1. **A new secret:** `LEAD_IDENTITY_KEY` in the VPS `.env` (`openssl rand -base64 32`; compose.yaml already forwards it). It is the key of the fingerprint that recognises a repeated flight request. **Without it the release still works, but duplicate detection is OFF** and System Health shows a warning. Recreate the app container after setting it (`docker compose up -d app`; a plain restart does not re-read `.env`). Keep it out of Git; changing it later only affects the 30-minute comparison window.
2. **One additive migration:** `20261224000100_lead_possible_duplicate` (two nullable columns on `Lead`, a self-reference, two indexes). `deploy/deploy.sh` stops while migrations are pending, as always. Nothing is backfilled or rewritten. Rollback: the previous release simply ignores the columns.
3. **Company record:** the marketing footer prints the company's phone and website from Settings > Company. Check that it says `+1 (415) 570-9267` and `https://www.businessflights.travel`. The street address (350 Sansome St, San Francisco, CA 94104, United States), the Privacy Policy (`/privacy-policy`) and Terms (`/terms-of-service`) links are built in for Business Flights Travel and were read from the website; another company gets none of them rather than a guess.

### What changed

* **Possible duplicates.** A flight request that repeats an earlier one's trip, passengers and contact details less than 30 minutes after it (notes, budget, airline and flexibility may differ) is saved as its own lead marked "Possible duplicate", linked to the original, and is not handed to another agent: it follows the original's agent. Details: `docs/WEBSITE_LEAD_API.md`, "Possible duplicates". Older leads are never matched.
* **Exchange bookings:** the form now says, beside Ticket Nett Cost, to enter only the additional cost of the exchange. Historical bookings were not touched, and from this checkout I **cannot** tell whether staff have so far entered the additional cost or the full ticket. A read-only check you can ask your developer to run on the production database: list every booking on an exchange quote (`Quote.originalQuoteId` set) with its `fareAmount`, `profitAmount` and the original booking's `fareAmount`; a negative profit, or a cost close to the original's, points to a full ticket price.
* **Cancellation:** a ticketed or confirmed booking cannot be set to Canceled by editing it, from the page or by a hand-made call; the message points to Request Cancellation on its quote. Moving it back (for example fixing a premature "Confirmed") is still allowed and recorded. What a formal cancellation does to profit is unchanged and is still your decision (section 22, point 2).
* **Marketing e-mail footer** (automated sequence steps and newsletter campaigns): company name, address, website and phone, Privacy Policy and Terms of Use links, why the person received it with its own unsubscribe link, and "Fares vary by route, travel dates, and availability." No personal signature, name or direct line. A campaign's reason reads "because you subscribed to updates from…" instead of "following your travel enquiry…", because campaign readers subscribed and did not all make an enquiry; a sequence keeps your wording. A one-to-one message from an agent is unchanged (signature, no unsubscribe line). The legal pages are linked as "Terms of Use" as you asked; the page itself is titled "Terms of Service".
* **Administrator consent** (Subscriptions > Add subscribers) is now also written to the audit log, counts only.
* **Accessibility:** form labels on the quote and exchange builders, contrast of two small labels, a visible focus ring on tab panels and on the e-mail preview frames.

### Decisions still yours (nothing was decided for you)

1. Credit a sale to the quote's sender (today) or to the current lead owner (changes commissions).
2. Whether a formal cancellation reverses profit.
3. Whether existing exchange bookings hold the additional cost or the full ticket (the check above).
4. Double opt-in, so an unsubscribed person can come back on their own; until then they cannot, and staff-typed addresses stay out of marketing until an Administrator attests them.
5. Whether a staff member should be able to reactivate an unsubscribed address with the person's recorded consent. There is no such action today.
