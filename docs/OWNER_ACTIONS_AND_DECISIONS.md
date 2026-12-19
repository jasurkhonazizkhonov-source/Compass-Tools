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
| 16 | Terser advisory | Decision | no |
| 17 | Deployment approval | Owner | n/a |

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

## 16. Terser advisory (build tooling only)

`npm audit` (including dev dependencies) reports four moderate findings in one chain: `terser` (source-map content can leak into minified output) ← `@node-minify/terser` ← `@opennextjs/aws` ← `@opennextjs/cloudflare`. The production audit (`npm audit --omit=dev`) reports **0**. The chain is used only by the Cloudflare Workers build (`npm run cf:build`); the Docker/VPS image does not run it. `@opennextjs/aws` 4.3.1 (the newest) still pins the older `@node-minify/terser`; the patched `@node-minify/terser` 11.1.0 exists but nothing depends on it yet, so there is no non-breaking upgrade. Options: **wait** for upstream (recommended while Workers is not in use); **remove** the unused Workers tooling (`@opennextjs/cloudflare`, `wrangler`, the `cf:*` scripts, `open-next.config.ts`, `wrangler.jsonc`) after confirming you will not deploy to Workers; or add an `overrides` entry (not recommended: unsupported combination).

## 17. Deployment

Not approved. Suggested order when you are ready: items 4, 5, 8, 9, 10, 12 decided/verified → build image with the quote variables → staging → real-client matrix (14) → production.
