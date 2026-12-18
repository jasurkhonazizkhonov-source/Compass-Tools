# SEO, discoverability and structured data

Scope: the **public marketing site** only (`src/app/(marketing)`). The authenticated CRM, token-gated customer pages and the API are never
indexable and are never described in metadata, structured data or the sitemap.

## Where things live

| Concern | Location |
| --- | --- |
| Page metadata (title, description, canonical, robots, Open Graph, Twitter) | `marketingMetadata()` in `src/lib/marketing/seo.ts` — every public page calls it; nobody hand-writes `metadata` for a public page |
| Non-indexable public-adjacent page (sign-in) | `noIndexMetadata()` in the same file |
| JSON-LD builders | `siteJsonLd`, `softwareJsonLd`, `pageJsonLd`, `breadcrumbJsonLd`, `serializeJsonLd` in `seo.ts`; rendered with `src/components/marketing/json-ld.tsx` |
| Sitemap | `src/app/sitemap.ts` → `/sitemap.xml` |
| robots.txt | `src/app/robots.ts` → `/robots.txt`; private prefixes in `src/lib/marketing/crawl-rules.ts` |
| Origin used in canonicals / sitemap / JSON-LD | `resolveBaseUrl()` in `src/lib/company-config.ts` (`APP_BASE_URL` → `http://localhost:3000` with a production warning; a plain `http://` public host is upgraded to https) |
| Regression tests | `src/app/__tests__/seo.test.ts`, `src/app/__tests__/sitemap.test.ts`, `src/app/__tests__/feature-pages.test.ts`, `src/lib/__tests__/canonical-host.test.ts` |

## Canonical / indexability strategy

* Canonical URLs are **relative paths** (`/about`) resolved by Next.js against `metadataBase` (= `resolveBaseUrl()`), so production canonicalises
  to the production HTTPS origin while preview and local builds canonicalise to their own origin — nothing is hardcoded.
* No trailing slash on any canonical; the home page is the bare origin (`https://host`), and the sitemap uses exactly that form. No query-string
  variants are ever canonical.
* Statically rendered pages bake the origin in **at build time**, so a build must run with `APP_BASE_URL`
  set; a local build without it canonicalises to `http://localhost:3000`.
* Open Graph / Twitter: every public page uses the product's own 1200×630 brand card, served at `/brand-card.png` (generated from the compass mark
  and brand colours by `src/lib/marketing/og-card.tsx`). **Never use `public/logo.png` for public SEO**: that file is the default travel agency's
  own logo (it brands that agency's customer emails and quote pages), a different business from the product. The Organization logo in JSON-LD
  is the generated `/apple-icon`. A page-level `openGraph` **replaces** (does not merge with) the root layout's, which is why the builder always
  sets `url`, `siteName`, `locale`, `type` and the image itself; `/login` declares text-only Open Graph so it never inherits the root default.
* Public pages: `index, follow`. `/login`: `noindex, follow` — it stays crawlable (not in robots.txt) so crawlers can read the directive, and
  it is absent from the sitemap.
* `robots.txt` always advertises the configured https origin's sitemap; non-public hosts (localhost, `*.workers.dev`, `.test`) are never given a canonical/redirect rule (`src/lib/canonical-host.ts`).

## One preferred host (and why Search Console lists the other spellings)

The preferred address is the origin the pages announce in their canonical tag, i.e. `APP_BASE_URL` at build time (today `https://compass-tools.com`, no `www`). Every
other spelling (`http://`, `www.`) used to answer `200` with the same page, so Search Console reported them as "Alternate page with proper canonical". That
status is **expected and harmless** when the canonical tag is right; it is not an error, but a redirect is cleaner:

* `src/lib/canonical-host.ts` + `next.config.ts` `redirects()`: the other `www` spelling of the host is sent to the canonical origin with a **permanent redirect**, for the public
  marketing pages, `robots.txt` and `sitemap.xml` only. Never `/login`, the CRM, `/api`, `/quote/` or server actions. It is a no-op unless `APP_BASE_URL` is a real
  `https://` host name (not localhost, an IP address or a preview URL) and it can never loop (the destination is the canonical host, which the rule never matches).
  It is listed before the HTTPS upgrade so `http://www.…` is one hop. The origin is read at **build** time, like the canonical tags: build with the real `APP_BASE_URL`.
* `http://` → `https://` for the bare host is `src/lib/https-redirect.ts` (driven by Cloudflare's `CF-Visitor` header) plus the Cloudflare **Always Use HTTPS** setting
  (dashboard, not changed by this code).
* Verified on a production build (7 Dec 2026, Host header set to the public names): `https://www.…/features/leads` → one `308` to `https://compass-tools.com/features/leads`; query strings
  are kept (`?utm_source=x&a=1`); `/login` and `/api/health` on the `www` host are untouched (200). **Known limitation:** `https://www.…/features/leads/` (with a trailing slash) takes two hops
  (Next.js removes the slash first, then the host rule applies), because Next.js runs its own trailing-slash redirect before `redirects()`. No such URL is in the sitemap or linked from the site, and the
  bare-host form (`https://compass-tools.com/features/leads/`) is a single hop. Removing it would need `skipTrailingSlashRedirect` plus custom handling, which was judged more risky than the cosmetic gain.
* If the preferred host is ever changed (for example to `www`), change `APP_BASE_URL` and rebuild: the redirect direction, canonicals, sitemap, Open Graph and JSON-LD all follow.

## Technical URLs that Search Console may list (all expected)

| URL | What it is | Why it is not a page to index |
| --- | --- | --- |
| `/_next/static/media/*.woff2` | self-hosted font files, `font/woff2`, `Cache-Control: public, max-age=31536000, immutable` | a resource, not a document. "Crawled — currently not indexed" is normal. Not in the sitemap and not linked as pages. robots.txt must **not** block `/_next/` (Google needs it to render) |
| `/icon?<hash>`, `/apple-icon?<hash>` | generated PNG favicon / touch icon (`src/app/icon.tsx`, `apple-icon.tsx`); the query string is Next.js's content hash for cache busting | image resources linked from `<head>`; not pages. Removing them would break the tab icon and the Organization logo in JSON-LD |
| `/cdn-cgi/l/email-protection` | **Cloudflare's** e-mail obfuscation endpoint, not an application route | Cloudflare rewrites any e-mail-shaped text in a page into `<a href="/cdn-cgi/l/email-protection#…">`; fetched without the `#…` it answers 404. The cause was the sample "sent mail" panel on `/features/email` printing fake `…@example.com` addresses. The panel now shows names, and a test (`src/app/__tests__/feature-pages.test.ts`) fails if public markup contains e-mail-shaped text. Do **not** create a page for this path and do not switch obfuscation off to hide the report |
| `/login` | the sign-in page: `noindex, follow` in the HTML metadata, canonical to itself, not in the sitemap, **not** in robots.txt (a crawler must be able to fetch it to read the `noindex`) | "Excluded by noindex" is the intended result. A `404` on it in the report is stale: the route exists and answers `200` on every host spelling |

## Sitemap

Contains only the public, indexable, canonical HTTPS URLs: `/`, `/features`, `/features/<slug>` (one per entry in
`src/lib/marketing/features-data.ts`), `/about`, `/security`, `/contact`, `/privacy`, `/terms`. It deliberately excludes `/login`, every CRM
route, `/quote/…` and `/booking…` customer links, `/api/*`, cron, health and any debug endpoint. There is no `lastModified`: the pages have no
real modification date, and "now" on every request would be misleading.

A new public page needs: an entry in `staticRoutes` in `sitemap.ts`, a `marketingMetadata()` call, and a row in `PUBLIC_PAGES` in `seo.test.ts`.

## robots.txt

Allows the public site, disallows the private prefixes in `crawl-rules.ts`, and references `<origin>/sitemap.xml`. A test fails if a new
top-level directory is added under `src/app/(crm)` without being added to that list. **robots.txt is not a security control** — it asks
well-behaved crawlers to stay away; access to those routes is enforced by the session gate (`src/proxy.ts`) and per-action authorization.

## Structured data (JSON-LD)

Only facts the public site itself states: product name, origin, the product's own icon, one-line description, page type and breadcrumbs.

* every public page (marketing layout): `WebSite` + `Organization` (`@graph`, referenced by `@id`)
* home: `SoftwareApplication` (`applicationCategory: BusinessApplication`; no price, rating, review or platform claim)
* `/about`: `AboutPage`; `/contact`: `ContactPage`
* `/features`, `/features/<slug>`: `BreadcrumbList`

Do **not** add ratings, reviews, prices, awards, addresses, phone numbers, staff, certifications or `sameAs` links unless they are real and
stated on the site. Nothing about customers, bookings, payments, cards or internal systems may appear in structured data; the tests scan for
that. `serializeJsonLd` escapes `<` so a value can never close the script element.

## Copy conventions (GEO)

Public pages state plainly what Compass Tools is, who it is for, what it provides and how to contact it (the About page answers those four
questions under their own headings and links to each feature page). Claims must be supported by `features-data.ts` or by the implemented
product. Compass Tools and the separate travel-agency website are different businesses and systems: **no public page, metadata or structured
data may mention the other one** (tests enforce this on the source). The site makes **no PCI DSS compliance or certification claim**; the
Security and Privacy pages describe the application-level controls only.

## Not covered / manual

* Submitting the sitemap in Google Search Console / Bing Webmaster Tools and verifying the property.
* The Terms page's "Last updated" line is still computed from the current date — a business decision (a legal document's date should be
  the date it was actually revised).
