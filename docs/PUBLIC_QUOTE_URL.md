# Customer quote links: address, expiry and the routing the website must provide

**Status (18 Dec 2026).** The CRM side is implemented and tested. `PUBLIC_QUOTE_BASE_URL` is **deliberately unset in production**: the website does not serve `/quote/*` yet, so setting it today would
send customers a link that does not open. Nothing about routing has been changed anywhere (no Cloudflare, DNS, tunnel or website change; the website repository is untouched).
Until the setting is used, every quote e-mail and every "Copy Quote Link" uses the CRM's own address, exactly as before.

## 1. The address

The customer-facing link is **`https://businessflights.travel/quote/<token>`** (singular `/quote/`; the same path the CRM already serves). It is never `compass-tools.com`, `www.compass-tools.com` or the plural `/quotes/`
(that path is the staff page and stays on the CRM host).

* The one builder is `buildPublicQuoteUrl` in `src/lib/company-config.ts`. Sending a quote, "Copy Quote Link" and the cancellation e-mail all call it, and
  `src/lib/__tests__/public-quote-url.test.ts` fails if any other file assembles a `/quote/<token>` link from a host name. The token is the quote's existing secure token, unchanged and URL-encoded.
* `PUBLIC_QUOTE_BASE_URL="https://businessflights.travel/quote"` selects it. It must be `https://` in production, with no credentials, query or fragment; anything else is ignored **with a logged error** and the
  CRM's own address is used, so a typing mistake never produces a broken or insecure link.
* The "opened" pixel in the quote e-mail (`buildQuoteOpenPixelUrl`) is on the **same origin as the link** (`https://businessflights.travel/api/track/quote-open/<token>`), so the e-mail loads nothing from a second,
  unrelated company domain. That origin must therefore also forward `/api/track/*` (below). With the setting unset it is on the CRM's own origin, as before.
* Existing links (`https://compass-tools.com/quote/<token>`) keep working for as long as they are unexpired: the CRM route is unchanged and the token is identical under both addresses.
* Staff-facing links (CRM pages, sign-in, the Gmail callback, notification e-mails to staff) never use the public address.

## 2. What the website / edge must provide before the setting is switched on

The quote pages are rendered by the CRM. Serving them under the website's host means requests for that host must reach the CRM and everything those pages load must come back from the CRM. Documented only;
nothing is applied.

1. **Forward only these exact shapes** (an allow-list, never a bare prefix), `GET` and `POST` where the page is a form:
   `^/quote/[A-Za-z0-9_-]{32}(/book|/confirmation)?$`, `^/api/track/quote-open/[A-Za-z0-9_-]{32}$` (GET) and `^/crm-static/_next/static/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$` (GET). That last pattern is deliberately written so that it cannot match a dot-segment on its own: every `.` must sit between two
   name characters, so `..`, `/./`, a leading dot, an empty segment (`//`), a trailing `/` and any `%` are all rejected by the pattern itself (a looser `[A-Za-z0-9_./-]+` would still accept `/crm-static/_next/static/../../api/health`
   and only a separate "no `..`" rule would stop it). It matches every file of a real production build (111 of 111 checked on 18 Dec 2026). A query string is not part of the path; the edge may keep it or drop it. **Why strict:** a web server resolves `/crm-static/%2e%2e/api/health` to `/api/health` before routing (standard URL dot-segment handling; measured on a production build of the
   CRM, 18 Dec 2026), so a rule written as "forward `/crm-static/*`" would also reach every public CRM route through a dot-segment path. Keep Cloudflare's "Normalize incoming URLs" on as a second layer.
   The CRM itself answers 404 for every other path under the prefix (`/crm-static/api/...`, `/crm-static/quote/...`, uploads, `/_next/data`, a missing file). Everything
   else under `/quote` stays the website's own 404. The website must not publish a `/quote` page of its own and must not list `/quote/*` in its sitemap.
2. **The `/_next` collision (fixed on the CRM side with a build setting).** The quote page loads its scripts and styles from `/_next/static/...` on the host that served it; on the website host those paths belong to
   the *website's* build. Build the CRM with **`ASSET_PREFIX=/crm-static`** (a short lower-case path; docker build argument, see `.env.example`). The CRM's own files are then requested under `/crm-static/_next/...`,
   and the CRM serves them from that path itself (a rewrite to `/_next`, `src/lib/canonical-host.ts`). The website additionally forwards **`/crm-static/*`** to the CRM. Everything stays on one origin, so the
   Content-Security-Policy and cookies are untouched. Verified on a real production build: the page references only `/crm-static/_next/...` and those files answer 200 with the right content types.
3. **The booking form is a Next.js Server Action.** Next refuses a submission whose `Origin` differs from the host it sees. Either forward the public host in `X-Forwarded-Host` (a normal reverse-proxy or
   Cloudflare Worker `fetch` does this when asked to keep the original host), **or** build the CRM with `PUBLIC_QUOTE_BASE_URL` set as well: its host (`businessflights.travel`) is then listed as an allowed Server
   Action origin (`experimental.serverActions.allowedOrigins`). The check itself is never disabled. Both settings are baked in at **build** time (`docker build --build-arg`, `compose.yaml` passes them), and
   `PUBLIC_QUOTE_BASE_URL` is also read at run time for the links.
4. **Pass the CRM's response headers through unchanged:** `Cache-Control: private, no-cache, no-store`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer` and its per-request-nonce CSP. No "cache
   everything" rule, no wildcard CORS (none is needed: the page calls its own origin).
5. **Canonical host.** On 18 Dec 2026 `https://businessflights.travel/...` answered **308 to `https://www.businessflights.travel/...`** (the website's canonical host is `www`). The approved apex link therefore
   costs the customer one redirect and the quote page is then served from the `www` host: the forwarding rule, the `Host`/`Origin` handling and the asset path must be set up for
   `www.businessflights.travel`. Decision for the owner: keep the approved apex link (one redirect) or e-mail `https://www.businessflights.travel/quote/<token>` (none). The CRM accepts either value.

## 3. Live read-only check (18 Dec 2026, plain HTTPS GETs, nothing changed)

`https://www.businessflights.travel/quote/<token>` answers **404**: the website has no `/quote` route today. That is why the setting is off.

## 4. Activation order and rollback

1. Build the CRM image with `ASSET_PREFIX=/crm-static` and `PUBLIC_QUOTE_BASE_URL=https://businessflights.travel/quote` (and `APP_BASE_URL` as usual). Do not deploy it until step 3 passes on staging.
2. The website owner adds the forwarding rules in section 2 (`/quote/*`, `/api/track/*`, `/crm-static/*`).
3. Rehearse on a **staging host** with a test quote: open the link, View Deal, the booking form with test data (the form submits and the confirmation page opens), the assets load from `/crm-static/...`, the
   headers in section 2.4 are present, a staff URL such as `/quotes` is not reachable through the website host, and the e-mail's pixel answers.
4. Set `PUBLIC_QUOTE_BASE_URL` at run time, then send one real test quote to yourself.
5. **Rollback:** unset `PUBLIC_QUOTE_BASE_URL` and restart: new links use the CRM address again. Keep the website route in place until links already sent with the new address have expired.

## 5. Expiry (owner decision, 18 Dec 2026): 20 days

* A link is valid for **20 days** from its last **successful** send (`QUOTE_LINK_TTL_DAYS`, default 20; the supported range is **15 to 365**, or **0** for no expiry; any other value is refused with a logged
  warning and the default is used, so a typo can neither shorten a link below the 15 days the customer's expired page states nor stretch it to years). If a production `.env` still sets `QUOTE_LINK_TTL_DAYS=30`,
  that value overrides the default: remove it.
* The expiry is one instant (UTC milliseconds, exactly N x 24 hours), never a local calendar date, so server, database and reader time zones cannot disagree. Staff see it as an exact date and time with the
  business time zone's abbreviation (PST or PDT) on the quote page, with the whole days left and a warning in the last 3 days.
* A **failed** send never stamps or extends the expiry (and records nothing). A routine **resend** never shortens a link that already has a later expiry (a link stamped under the old 30-day rule keeps its date);
  a link that was never stamped (sent before expiry existed) has no expiry until it is next sent successfully.
* **Replace Link** gives the quote a new token and the old address stops working at once; that is its purpose and it is an explicit staff action. Every send, resend, cancellation-form send and replacement is
  written to the audit log with the new (and, for a replacement, the replaced) expiry.
* A customer who opens an expired link sees a notice and the agent's contact details, never the quote, and cannot submit it. If the quote already has a booking, the notice says the booking-details link has
  expired and to contact the travel agent. An unknown, replaced or malformed link gets the same plain "not available" page as before, so nothing is revealed about tokens that never existed.
* Decision for the owner: a booked customer's confirmation and cancellation pages use the same expiry, so a booking-confirmation link stops opening 20 days after the last send. Keeping them open longer would
  expose passenger details through a possibly leaked link for longer; the CRM keeps the shorter exposure unless you decide otherwise.

## 6. Facts verified in the code

* `/quote/:path*` sends `X-Robots-Tag: noindex, nofollow`, `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate` and `Referrer-Policy: no-referrer` (`next.config.ts`); static assets stay cacheable.
* `getQuoteByToken` accepts only plausible tokens, answers the same for unknown, expired, replaced or malformed tokens, and refuses an address that keeps presenting bad tokens for a while.
* "Viewed" means a deliberate click on View Deal (`src/components/customer/view-deal-button.tsx`); page loads, refreshes, mail scanners and link previews do not mark a quote Viewed. The pixel only moves SENT to READ (opened).
