# Customer quote links: address, setting and routing plan

Status: the **setting is implemented and off by default**. Nothing about routing has been changed anywhere (no Cloudflare, DNS, tunnel or website change). Until the
setting is used, every quote e-mail and every "Copy Quote Link" uses the CRM's own address, exactly as before.

## Update 2026-12-18 - the approved address is `https://businessflights.travel/quote/<token>` (singular), expiry is 20 days

This update **supersedes** the plural `/quotes/` address and the 30-day statements further down, which are kept below as history.

* **Address.** `https://businessflights.travel/quote/<token>`. The path is the same `/quote/<token>` the CRM already serves, so the website needs **no path rewrite**: it forwards `/quote/*` to the CRM unchanged.
  `quotes.businessflights.travel` and `/quotes/` are not used anywhere.
* **CRM side (done, still OFF by default).** `PUBLIC_QUOTE_BASE_URL="https://businessflights.travel/quote"` makes every customer link use that address: the quote e-mail, Copy Quote Link, and the cancellation e-mail all
  call the one builder `buildPublicQuoteUrl` (`src/lib/company-config.ts`; `src/lib/__tests__/public-quote-url.test.ts` fails if any other file assembles a `/quote/<token>` link from a host name). The
  link is HTTPS only: an `http://` value is refused in production. The tracking pixel in the e-mail deliberately stays on the CRM's own address (`https://compass-tools.com/api/track/quote-open/<token>`): it works whatever the website forwards,
  so **`/api/track/*` does not need forwarding**.
* **Why it is not the built-in default.** With the setting unset the CRM keeps building `https://compass-tools.com/quote/<token>`, which works today. Switching the default in code would send customers to an address that does not serve
  the quote page until the website work below exists (the page would open without its scripts, and "View Deal" would not work). Setting it is a one-line production configuration change, made only when the checklist below passes.
  If you want the code default changed instead, say so: it is a one-line change, but it should ship only after the rehearsal.
* **Live read-only check, 18 Dec 2026 (plain HTTPS GETs, nothing changed).** (1) `https://www.businessflights.travel/quote/<token>` answers **404**: the website has no `/quote` route today, so activating the setting now would send customers to a dead page. (2) `https://businessflights.travel/...` answers **308 to `https://www.businessflights.travel/...`**: the website's canonical host is `www`. A link built as `https://businessflights.travel/quote/<token>` therefore costs the customer one redirect, and the quote page would be served from the **`www`** host: the forwarding rule, the `Host`/`Origin` handling for the booking form's server action and the asset path must be set up for `www.businessflights.travel` (and for the apex if it ever answers directly). Decision for you: keep the approved apex link (one extra redirect, nothing else changes) or use `https://www.businessflights.travel/quote/<token>` as the e-mailed address (no redirect). The CRM accepts either value in `PUBLIC_QUOTE_BASE_URL`.
* **Existing links.** Links already sent (`https://compass-tools.com/quote/<token>`) keep working: the CRM route is unchanged and the token is the same under both addresses. Setting the new address never changes a token or an expiry.
* **What the website / edge must do (documented only; nothing applied, the website repository is untouched).**
  1. Forward `GET` and `POST` for `/quote/<token>`, `/quote/<token>/book`, `/quote/<token>/confirmation` to the CRM origin, token shape `[A-Za-z0-9_-]{32}` only; everything else under `/quote` stays the website's 404. Forward the public `Host` (or `X-Forwarded-Host`): the booking form's server action is rejected when `Origin` and `Host` differ. Do not disable that check (a narrow `experimental.serverActions.allowedOrigins` entry for `businessflights.travel` is the fallback, to be reviewed first).
  2. **`/_next/static/*` collides.** The quote page loads its scripts and styles from `/_next/static/...` on the host that served it; on `businessflights.travel` those paths belong to the *website's* build. The supported fix is Next.js's multi-zone pattern: give the CRM an `assetPrefix` (for example `/crm-static`) and forward that prefix to the CRM (<https://nextjs.org/docs/app/guides/multi-zones>). That is a CRM build change affecting every page's asset URLs; it is **not made here** because it cannot be proven without the website's routing, and it must be rehearsed first.
  3. Pass the CRM's response headers through unchanged: `Cache-Control: no-store` (no "cache everything" rule), `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`, and its CSP.
  4. The website must not publish a `/quote` page of its own, and must not list `/quote/*` in its sitemap.
  5. Rehearse on a staging host with a test quote: open, View Deal, booking form with test data, assets load, headers present. Then set `PUBLIC_QUOTE_BASE_URL`, and send one real test quote.
* **Rollback.** Unset `PUBLIC_QUOTE_BASE_URL` and restart: new links use the CRM's address again. Keep the website route in place until links already sent with the new prefix have expired.
* **Expiry (owner decision, 18 Dec 2026): 20 days.** A link is valid for 20 days from its last **successful** send; a failed send changes nothing. A link already stamped under the old 30-day rule keeps its later date on a resend (it is never shortened); a link that was never stamped has no expiry until it is sent again. Staff see the date on the quote page; every send, resend, cancellation-form send and Replace Link is written to the audit log with the new and the replaced expiry. A customer opening an expired link sees a notice and the agent's contact details, never the quote. If your production `.env` still sets `QUOTE_LINK_TTL_DAYS=30`, that value overrides the new default.


## What was asked

Customers should receive `https://businessflights.travel/quotes/<token>` instead of `https://<crm host>/quote/<token>`. Links already sent
(`https://<crm host>/quote/<token>`) must keep working. The CRM stays on its own host. No CSP weakening, no wildcard CORS, no public caching of a private quote.

## What the code does now

* `src/lib/company-config.ts`
  * `resolvePublicQuoteBaseUrl()`: the address *prefix* a customer's link starts with.
    * `PUBLIC_QUOTE_BASE_URL` unset or blank → `<CRM base URL>/quote` (today's behaviour).
    * Set → used as the prefix (trailing slashes removed). It must be `https://` (`http://` only outside production), with no user name/password, query or fragment.
      Anything else is **ignored, with a logged error**, and the CRM's own address is used, so a typing mistake can never produce a broken or unsafe link.
  * `buildPublicQuoteUrl(token)`: prefix + `/` + the quote's existing secure token (URL-encoded). The token itself is never changed.
* Used by: sending a quote, "Copy Quote Link" on the quote page, and the cancellation form e-mail.
* `compose.yaml` passes `PUBLIC_QUOTE_BASE_URL` through (empty by default); `.env.example` documents it.
* The old route `/quote/<token>` is untouched and keeps serving every link already sent. Token expiry/replacement rules (`QUOTE_LINK_TTL_DAYS`, "Replace Link") are
  **unchanged and not decided here**: nothing in this change sets `QUOTE_LINK_TTL_DAYS` or alters the 30-day default.

**Do not set `PUBLIC_QUOTE_BASE_URL` until the route below works end to end** (otherwise customers receive links that do not open).

## Why this is routing work, not just a setting

The quote pages are rendered by the CRM application. Serving them under the website's host means a request for `businessflights.travel/quotes/<token>` must reach the
CRM, and everything that page loads must come back from the CRM too:

1. **Static assets.** The quote pages load `/_next/static/...` (scripts, CSS, fonts). On the website host those same paths belong to the *website's* build. Two Next.js
   applications cannot both own `/_next` on one host without collisions (the same file names, different builds): the quote page would load the website's scripts or 404.
2. **Absolute internal links and redirects.** The quote flow links to `/quote/<token>/book`, `/quote/<token>/confirmation` and redirects between them, and the
   confirmation and booking steps call server actions and `/api/...` routes on the same host. Those paths would need the same mapping, or the customer lands on the
   website's 404 after clicking "View Deal".
3. **Path clash on the CRM host.** The CRM already has the staff page `/quotes`. A proxy rule that maps the whole CRM under a website path, or the website path onto the
   CRM host's `/quotes`, would put staff pages and customer pages in the same space. Only a one-way, token-shaped mapping is safe.
4. **Security headers.** The quote page's CSP, cookies and `Cache-Control: no-store` must be the CRM's, not the website's. Rewriting at the edge must not drop them, and
   must not add a caching rule: a private quote must never be cached publicly.

## Options

| Option | How | Verdict |
| --- | --- | --- |
| **A. Dedicated hostname** (not chosen) | e.g. `quotes.businessflights.travel` → CRM tunnel/origin, serving only `/quote/*`, `/_next/*`, `/api/track/*` and the booking server actions. Customers get `https://quotes.businessflights.travel/quote/<token>`. | Cleanest: no asset collision, no website change, CSP/cache stay the CRM's. Does **not** give the literal `businessflights.travel/quotes/<token>` address. |
| **B. Path routing on the website host** (**chosen**) | Cloudflare Worker/Rule on `businessflights.travel` forwarding `/quotes/*` to the CRM origin, with the CRM building `/_next` URLs under a prefix. | Needs the CRM built with an `assetPrefix`/`basePath`-style prefix for these pages, a rewrite of `/quotes/<token>` → `/quote/<token>`, and the website must stop owning `/quotes`. Large, and every redirect/Link/server action in the quote flow must be re-verified. |
| **C. Redirect only** | `businessflights.travel/quotes/<token>` 301/302 → the CRM's `/quote/<token>`. | Easy and safe, but the customer's address bar still shows the CRM host. Useful as the link shown in the e-mail if the business only wants the branded address to *appear*. |

### Decision (confirmed by the owner, 6 December 2026)

The link customers receive is **`https://businessflights.travel/quotes/<token>`** (path routing on the website host, option B). It is **not** `quotes.businessflights.travel`.
Consequences:

* CRM side (done, off by default): `PUBLIC_QUOTE_BASE_URL=https://businessflights.travel/quotes` makes **Share Quote / send e-mail / Copy Quote Link / cancellation e-mail** all use
  `buildPublicQuoteUrl`, so they are consistent. The default is unchanged; **do not set it in production until the website-side routing below works end to end**.
* Existing tokens and every link already sent (`https://<crm host>/quote/<token>`, including the old `compass-tools.com/quote/<token>` form) keep working: the CRM route `/quote/<token>` is untouched
  and the token is the same under both prefixes.
* Not activated anywhere, and the website project is **not** modified by this work.

### Website-side change that will be needed later (documented only, nothing applied)

1. Forward `GET /quotes/<token>` (token = 32 URL-safe characters, `[A-Za-z0-9_-]{32}`) to the CRM as `/quote/<token>`, and **only that shape**. Anything else under `/quotes/` stays the website's 404. The CRM's staff
   page `/quotes` lives on the CRM host only and must never be reachable through the website host.
2. The quote flow after "View Deal" uses `/quote/<token>/book`, `/quote/<token>/confirmation` and the cancellation page, plus the page's own `/_next/static/*`, `/api/track/*` and server-action posts. These are
   absolute paths on the host that served the page, so on `businessflights.travel` they would hit the **website**. Either (a) forward `/quote/*`, `/api/track/*` and the CRM's asset path to the CRM at the
   edge with an allow-list (and give the CRM an `assetPrefix` so `/_next` does not collide with the website's build), or (b) make the CRM emit prefix-relative links (a CRM change not made here).
   Until one of these is rehearsed, the first page would open but "View Deal" would not. That is why activation waits.
3. Pass the response through unchanged: no caching rule, keep `Cache-Control: no-store`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`, and the CRM's CSP nonce header. Forward the public `Host` so
   server-action Origin checks pass (or list the host in `serverActions.allowedOrigins`); never disable the check. No wildcard CORS.
4. The website's own sitemap/robots must not list `/quotes/*`.
5. Rehearse on a staging hostname with a test quote first (open, View Deal, booking form with test data, assets load, headers present, a staff URL under `/quotes` is not reachable), then switch the setting.

## Prerequisites before B (and which parts A/C also need)

* The CRM must build every URL on these pages (assets, links, redirects, server action endpoints) relative to the public prefix: `assetPrefix`, a path prefix for the
  page routes, and `redirect()`/`Link` targets that do not hard-code `/quote/`.
* The website must give up `/quotes`, and its own routing/sitemap/`robots` must not index or capture `/quotes/*`. (Verified in `next.config.ts`: every `/quote/*` response already carries `X-Robots-Tag: noindex, nofollow`, `Cache-Control: private, no-cache, no-store` and `Referrer-Policy: no-referrer`. These are set by the CRM application, so they survive any proxy that forwards the response unchanged; a Cloudflare rule must not strip or override them.)
* Cloudflare: one rule forwarding only the exact patterns above (token-shaped path segment, no wildcard to the whole CRM); `Cache-Control: no-store` honoured (no
  "cache everything" rule); `Host`/`Origin` handling: Next.js rejects a server action whose `Origin` differs from the forwarded host, and `next.config.ts` sets no `serverActions.allowedOrigins`, so
  the edge must forward the matching host (or the public host must be listed in `allowedOrigins`); do **not** disable the check; TLS "Full (strict)".
* CORS: none needed. The quote page calls its own origin. No `Access-Control-Allow-Origin: *`.
* CSP: the quote pages use the CRM's per-request nonce policy (`src/proxy.ts`) and `Referrer-Policy: no-referrer`; it applies as-is under a new host. Never widen it to a wildcard.
* Link continuity: keep `/quote/<token>` answering on the CRM for as long as any sent link may still be opened.
* Verify with a staging hostname first: open a real test quote through the route, click "View Deal", complete the booking form with test data, confirm that the page
  assets load from the CRM, that the response has `Cache-Control: no-store`, and that `/quotes/<token>` on the website host never reaches a staff page.

## Rollback

Unset `PUBLIC_QUOTE_BASE_URL` (or leave it empty) and redeploy/restart: new links use the CRM's own address again. Links already sent with the new prefix would then rely on
the Cloudflare route; keep it in place until those links have expired.

## Facts verified in the code (6 December 2026)

* **Headers:** `/quote/:path*` sends `X-Robots-Tag: noindex, nofollow`, `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate` and `Referrer-Policy: no-referrer`; `/_next` static assets stay cacheable. Nothing is added by the new setting.
* **Token lookup:** `getQuoteByToken` accepts only plausible tokens, answers the same "not available" for unknown, expired, replaced or malformed tokens, and refuses an address that keeps presenting bad tokens for a while. The setting changes only the prefix of the link the CRM *builds*; it does not change how tokens are checked.
* **"Viewed" now means a deliberate click.** Rendering `/quote/<token>` no longer marks a quote Viewed. A client-side "View Deal" button (`src/components/customer/view-deal-button.tsx`) records it on click, so page loads,
  refreshes, mail scanners and link previews cannot. The pixel (`trackQuoteView`) still moves SENT to READ (opened) only.
* **Expiry:** each send, including a resend and the cancellation form, stamps a new expiry (default 30 days) through `quoteLinkExpiry()`. **Correction (6 Dec 2026, second pass):** with `QUOTE_LINK_TTL_DAYS=0` the helper returns `null` and every send *writes* that `null`, so a send **clears** any earlier expiry on that quote (the link then never expires); an earlier version of this paragraph wrongly said a link already stamped keeps its date. The new expiry is also written *before* the e-mail is handed to Gmail, so a send that then fails still extends the link. A link on a new prefix would share the same expiry as its `/quote/<token>` twin, because it is the same token.

## Quote link expiry: findings and options (investigated 6 December 2026, no policy invented, nothing changed)

**Where an expiry is set (verified in the code):** sending a quote (`src/server/actions/quotes.ts`, re-stamps on **every** send), sending the cancellation form (`src/server/actions/cancellation.ts`, re-stamps on every send),
and "Replace Link" (new token + new expiry). Erasing a contact (`anonymise-contact.ts`) expires the link at once and replaces the token. A link stamped before the setting existed has no expiry (`NULL`) and never expires.

**Findings**
* Nothing limits how often a link can be extended: each send moves the expiry to *now + `QUOTE_LINK_TTL_DAYS`* (default 30; `0` stamps nothing new). A resend therefore keeps a quote's link alive indefinitely, which may be exactly what staff want for an active deal.
* Booked and cancelled quotes rely on the same expiry for their confirmation and cancellation pages; a booking confirmation link therefore stops working 30 days after the last send unless the cancellation form is sent again.
* "Replace Link" is the only way to invalidate an old link early; old links using the previous token stop working immediately.
* Expiry applies to the token, so `https://businessflights.travel/quotes/<token>` and `/quote/<token>` expire together. The new URL prefix changes nothing about expiry.

**Options (a business decision; none applied)**
1. Keep as is: rolling 30 days from the last send. No change, no migration.
2. Rolling window plus an absolute ceiling counted from the quote's creation (the number of days is yours to choose; this document does not propose one). Needs no migration if computed from `createdAt`.
3. Different rules by status: for example a longer or non-expiring link only for booked quotes' confirmation/cancellation pages. Needs a rule per status.
4. Warn staff before sending when the existing link has only a few days left. UI only.

Existing links are not invalidated by any of these unless you ask for it explicitly.
