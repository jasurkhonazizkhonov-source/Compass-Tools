# Website lead API — `POST /api/v1/website/flight-inquiries`

The authenticated **server-to-server** way for the BusinessFlights.travel website's *backend* to create a flight-inquiry Lead in the CRM.
The website never receives database credentials and never touches the database: it makes one private-network HTTP call to the
CRM, which applies all of the CRM's own business rules.

> **Status.** Implemented and tested in this repository; **not deployed**. Nothing here has been run against production. The website
> repository is separate and is not changed by this work — the call it must make is described below.

## Why a separate endpoint

`/api/public/lead-capture` is the **browser-facing**, unauthenticated path (anyone on the internet can POST to it, the company comes from the
payload, protection is per-IP rate limiting). It stays exactly as it was. A trusted backend integration should not share it:

| | `/api/public/lead-capture` | `/api/v1/website/flight-inquiries` |
| --- | --- | --- |
| Caller | any browser / script | the website's backend only |
| Authentication | none | dedicated bearer key (constant-time check, rotation support) |
| Company | chosen by the payload | fixed by the credential (`WEBSITE_API_COMPANY_ID`) — the caller cannot choose a tenant |
| Idempotency | optional `submissionId` in the body | **required** `Idempotency-Key` header; reuse with a different request → `409` |
| Input | tolerant | strict: unknown fields are rejected, body ≤ 32 KB, JSON only |
| Rate limit | per connection IP | one shared budget for the authenticated caller + a separate budget for failed authentication |
| Network | public | private Docker network only; a request that arrived through the public Cloudflare hostname gets `404` |
| Visitor IP / location | from the request's own trusted headers | **only** from a verified signed context — the connection is the website's server, never believed |

Both endpoints create leads through **one shared implementation** (`src/server/lead-intake.ts`): contact de-duplication, ownership of repeat
customers, status, multi-city legs, airport resolution, activity log and queue distribution are identical and cannot drift.

## Request

```
POST /api/v1/website/flight-inquiries
Authorization: Bearer <WEBSITE_API_KEY>
Idempotency-Key: <unique per submission, reused on every retry of it>
Content-Type: application/json
```

* `Idempotency-Key`: 8–200 characters from `A–Z a–z 0–9 . _ -`. Generate one **per form submission** (for example when the form mounts) and send the
  **same** value on every retry of that submission. A random UUID is ideal. It is the website's existing `submissionId`.
* Body: JSON object, at most **32 KB**. `Content-Type` must be `application/json` (a charset suffix is fine).

### Body fields

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `firstName` | string 1–200 | yes | |
| `lastName` | string 1–200 | yes | |
| `phone` | string 1–50 | yes | Must be a possible real number (the CRM's normal rule, including recovery of a number typed without `+`); otherwise `400` |
| `email` | string, valid address | no | |
| `tripType` | `ONE_WAY` \| `ROUND_TRIP` \| `MULTI_CITY` | no | default `ROUND_TRIP` |
| `departureAirportIata`, `arrivalAirportIata` | 3 letters | no | an unknown code is stored without an airport rather than failing the request |
| `departureDate`, `returnDate` | string (ISO date) | no | |
| `segments` | array of 1–`MAX_LEAD_SEGMENTS` (20) legs `{ departureAirportIata, arrivalAirportIata, departureDate? }` | no | multi-city itinerary; every leg is stored, in order, and the lead-level route mirrors the first leg |
| `cabinClass` | `ECONOMY` \| `PREMIUM_ECONOMY` \| `BUSINESS` \| `FIRST` | no | default `ECONOMY` |
| `adults` / `children` / `infants` | integer | no | `adults` 1–20 (default 1); `children`, `infants` 0–20 (default 0) |
| `datesFlexible` | boolean | no | is the customer flexible at all |
| `dateFlexibilityDays` | integer 0-3 | no | how far the dates can move, as the customer chose it on the website form: `0` = exact dates, `1`-`3` = that many days either side. Stored as `Lead.dateFlexibilityDays`; `NULL` means not stated (older leads, a request that sends only `datesFlexible`). It implies the Boolean (flexible if and only if more than 0) and a request whose two fields disagree is refused with `400 validation_failed`. **Deploy the CRM before a website that sends it**: the endpoint is strict, so an older CRM answers `400` to this field |
| `preferredAirline` | string ≤ 200 | no | |
| `approximateBudget` | number > 0 | no | |
| `budgetCurrency` | ISO 4217 code | no | upper-cased; kept with the submission details |
| `additionalNotes` | string ≤ 5000 | no | |

**Unknown fields are rejected** (`400`), not ignored — including `companyId`, `submissionId` (use the header), `source`, `status`,
`assignedAgentId`, `priority`, `ipAddress`. The CRM sets source (`WEBSITE`), priority, status, assignment, company and timestamps itself.

### Example

```bash
curl -sS -X POST http://compass-crm:3000/api/v1/website/flight-inquiries \
  -H "Authorization: Bearer $WEBSITE_API_KEY" \
  -H "Idempotency-Key: 7f0c9b7e-5a52-4d0a-8c52-3d3a1d3f2b10" \
  -H "Content-Type: application/json" \
  -d '{
    "firstName": "Jane",
    "lastName": "Doe",
    "phone": "+14155552671",
    "email": "jane@example.com",
    "tripType": "ROUND_TRIP",
    "departureAirportIata": "FRA",
    "arrivalAirportIata": "MSP",
    "departureDate": "2026-12-01",
    "returnDate": "2026-12-15",
    "cabinClass": "BUSINESS",
    "adults": 2,
    "children": 1,
    "datesFlexible": true,
    "dateFlexibilityDays": 2,
    "preferredAirline": "Lufthansa",
    "approximateBudget": 3200,
    "budgetCurrency": "EUR",
    "additionalNotes": "Window seats if possible"
  }'
```

## Responses

All responses are JSON with `Cache-Control: no-store`.

**Success**

| Status | Body | Meaning |
| --- | --- | --- |
| `201` | `{ "ok": true, "leadId": "c…", "duplicate": false }` | Lead created. `leadId` is stable and is the CRM's lead id. |
| `201` | `{ "ok": true, "leadId": "c…", "duplicate": false, "possibleDuplicate": true }` | A **new** key whose request repeats the core identity of a lead created less than 30 minutes ago (see *Possible duplicates*). It is saved as its own lead with its own `leadId`, exactly like any other new request; the extra field is present only when true. |
| `200` | `{ "ok": true, "leadId": "c…", "duplicate": true }` | This `Idempotency-Key` was already used for the **same** request: the existing lead is returned and **nothing else is written**. |

**Errors** — always `{ "ok": false, "error": { "code": "…", "message": "…", "fields"?: [{ "path": "…", "message": "…" }] } }`. Messages are written
for a developer, never contain an exception, stack trace, SQL, host name, secret or any submitted value.

| Status | `code` | Retry? | Meaning |
| --- | --- | --- | --- |
| `400` | `validation_failed` | **No** — fix the request | One or more fields are invalid; `fields` lists the paths and rules (at most 10) |
| `400` | `invalid_json` | No | Not valid JSON, or not a JSON object |
| `400` | `idempotency_key_required` | No | Missing or malformed `Idempotency-Key` |
| `401` | `unauthorized` | No | Missing or wrong credential (`WWW-Authenticate: Bearer`) |
| `404` | `not_found` | No | The request came through the public hostname (see *Network*) |
| `409` | `idempotency_key_reused` | No | This key was already used for a different request, or the original request cannot be verified. Use a new key for a new submission |
| `413` | `payload_too_large` | No | Body over 32 KB |
| `415` | `unsupported_media_type` | No | Not `application/json` |
| `429` | `rate_limited` | **Yes**, after `Retry-After` seconds, same key | Too many requests, or too many failed authentications |
| `500` | `internal_error` | **Yes**, same key | The request could not be saved (including any unanticipated server error — it is still this JSON shape). Nothing is half-saved under the key |
| `503` | `not_configured` | **Yes**, later | The API is not enabled on this server (no/short key, or the configured company is missing) |

## Idempotency, retries and timeouts

* The lead id is **derived from the `Idempotency-Key`** with the same derivation the public endpoint and the website's former direct write use. A key therefore
  maps to exactly one lead, enforced by the database primary key — not by a check-then-insert. Concurrent retries race on the primary key; the loser
  is answered as a repeat (`200`).
* The CRM stores a SHA-256 fingerprint of the canonical request (sorted keys, defaults applied, strings trimmed) **in the same insert as the lead**
  (`LeadIngestFingerprint`). Retrying the same request — in any key order or spacing — is a repeat; a different request under the same key is `409`.
* A lead created by another route (such as the public endpoint or a direct write) may have no fingerprint. In that case, the API cannot verify that the original payload matches and returns `409 idempotency_key_reused` rather than claiming a verified duplicate. The existing lead is not recreated.
* A key that resolves to a lead of another company is never answered with that lead (`409`).
* **A `201` is only sent after the lead (contact, status history, itinerary, submission details, fingerprint) is committed.** If the response is lost, the
  retry returns the same lead.
* **Recommended client behaviour:** timeout 10 s per attempt; on a network error, timeout, `429`, `500` or `503` retry the **same request with the
  same `Idempotency-Key`**, backing off (1 s, 2 s, 4 s … up to ~5 attempts, honouring `Retry-After`). Never retry `4xx` other than `429`. If all attempts
  fail, show the visitor a friendly error and keep the submission to resend later with the same key — never generate a new key for the same submission.
* Retrying is always safe: it cannot create a second lead, contact, activity or queue entry.

## Authentication

* A dedicated bearer key, **`WEBSITE_API_KEY`**, held only in server-side environment variables on the CRM and on the website's backend. It is never a
  `NEXT_PUBLIC_*` variable, never in browser JavaScript, a response, a log line or Git. It is separate from `CRON_SECRET` and `LEAD_INGEST_SECRET`; none
  of those is accepted in its place.
* At least **32 characters** (a shorter value counts as "not configured" and the API answers `503`). Generate with `openssl rand -hex 32`.
* The key is compared in constant time (SHA-256 digests, every configured key, no early exit). Failed attempts are counted globally (30 per 15 minutes,
  then `429`); the counter only counts *failures*, so an attacker cannot use up the legitimate caller's budget.
* The authenticated caller has its own ceiling: **120 requests per minute** (shared by the website's backend), then `429` with `Retry-After`.

### Rotating the key without downtime

1. Generate a new key. Set `WEBSITE_API_KEY_NEXT=<new>` in the CRM's `.env`; `bash deploy/compose.sh up -d app`. Both keys now work.
2. Switch the website's backend to the new key and restart it.
3. In the CRM `.env`, move the new value into `WEBSITE_API_KEY`, delete `WEBSITE_API_KEY_NEXT`; `bash deploy/compose.sh up -d app`. The old key stops working.

If a key may have leaked, do steps 1–3 immediately; the old key is refused as soon as step 3 is applied.

## Network (private Docker network)

The CRM publishes **no** port on the VPS. The website's container reaches it over a dedicated internal Docker network, `compass-tools-website-api`
(defined in `compose.yaml`), where the CRM answers as **`http://compass-crm:3000`**. That network:

* is `internal: true` (no route to the internet),
* contains only the CRM `app` container and whatever you attach to it — **not** PostgreSQL (`data`) and **not** the Cloudflare tunnel (`web`), so the
  website's container has no path to the database or to the tunnel.

In the **website's** Compose file:

```yaml
services:
  website:
    # ...
    environment:
      CRM_API_URL: http://compass-crm:3000
      CRM_API_KEY: ${WEBSITE_API_KEY}     # the same value as the CRM's WEBSITE_API_KEY, in the website's own .env
    networks: [default, crm]
networks:
  crm:
    name: compass-tools-website-api
    external: true
```

The network exists once the CRM stack is up (`docker compose up -d`). The website does **not** need the CRM's database URL, and must not be given it.

**Public hostname.** The CRM is also reachable from the internet through the Cloudflare tunnel. Every request through the tunnel carries `CF-Ray`, and this API answers
those with `404`. That check is **supplemental only — it is not authentication and not the isolation**: the isolation is the network design above (the website's network
has no route to the database or the tunnel, and nothing is published), and the authentication is the bearer key. The check only makes sure the endpoint is not
answered on the public hostname; because Cloudflare adds those headers to every tunnel request and a caller on the internet cannot remove them, it holds, but do not rely on it
alone: for defence in depth also add a Cloudflare rule that blocks `/api/v1/website/*` on the public hostname. Only if the website must call the CRM over its public `https://` URL (for example
it runs on another provider) set `WEBSITE_API_ALLOW_PUBLIC_ROUTE=true` — then the bearer key and the rate limits are the only barrier; prefer the private network.

## Request signature v2 (website routes) and the visitor IP / approximate location

**Signing v2 replaces the v1 visitor-context signature on the three website routes** (`POST /api/v1/website/flight-inquiries`, `POST /api/public/contact-inquiry`,
`POST /api/public/subscribe`). The v1 signature vouched only for the visitor fields; it bound neither the method, the path, the company nor the body, and had no
nonce, so a captured envelope could be re-attached to a different request for five minutes. v2 binds all of them and is single-use. Implementation:
`src/server/website-request-signature.ts` (verifier), `src/server/website-signature-guard.ts` (policy), the three routes.
(`/api/public/lead-capture` has been guarded the same way since 2026-11-22.)

```
x-ct-visitor-context:   base64url( JSON { v: 2, ts: <unix seconds>, nonce: <22-64 chars [A-Za-z0-9_-], 128 random bits>, ip?, city?, region?, country?, timezone?, source? } )
x-ct-visitor-signature: hex( HMAC-SHA256( LEAD_INGEST_SECRET, canonicalMessage ) )

canonicalMessage = "CT-WEBSITE-REQUEST-V2" LF field LF field ...      each field is written as  <byte length of its UTF-8 form>:<field>, in this order:
  METHOD (upper case) | path (pathname only, no query) | companyId | ts (decimal) | nonce | SHA-256 of the EXACT body bytes (64 lower-case hex) | the context header value as sent
```

The method, path, company and body hash are **not sent**: the CRM recomputes them from the request it received (the company is the credential's company on the
flight route and the body's `companyId` on the public routes), so changing any of them breaks the signature. Length prefixes make the encoding unambiguous.
Known-answer vector (shared with the website's tests): secret `known-answer-secret-0123456789-abcdefghij`, `POST /api/public/contact-inquiry`, company `company-1`,
`ts` 1800000000, nonce `AAAAAAAAAAAAAAAAAAAAAA`, body `{"companyId":"company-1","email":"a@example.test"}` → signature
`5bafec282f9a6cb99071361647e971dcb3e34659f691528f9b33afd0667ed6d6`.

What the CRM checks, in order: a signature is present; the secret is configured (≥ 32 characters); the context is ≤ 2048 bytes and valid base64url JSON; `v` is 2
(**where signatures are required, which production always does, v1 and every other version are refused on these routes: no downgrade**); `ts` is an integer; the nonce is well-formed; the HMAC matches (constant-time, against `LEAD_INGEST_SECRET` and, during a rotation, `LEAD_INGEST_SECRET_PREVIOUS`);
`ts` is at most **120 s old** and at most **30 s ahead**; and the nonce has not been used before (**one-time**). Only then is anything stored. Failures are `401`
(`invalid_signature` on the flight route, `{ ok: false, error: "Invalid request signature." }` on the public routes) with a fixed log tag
(`[website-signature] refused: <reason>`: never the context, the nonce, the body or the IP). If the one-time store cannot be reached the answer is `503` (fail closed).

**When it is required.** In production, always: a valid v2 signature is required on the website routes, whatever `WEBSITE_SIGNATURE_REQUIRED` says, and a server
without a usable `LEAD_INGEST_SECRET` refuses every website request with `503`. `deploy/deploy.sh` refuses to deploy unless the secret is set and the switch
says `true`. Outside production the switch decides (unset = unsigned requests accepted, for local development). There is no transitional mode in production:
the website must sign from the moment the CRM is live. Policy, order, checks and rollback: `docs/WEBSITE_SIGNING_STRICT_MODE.md`.

**Key rotation.** Put the new value in `LEAD_INGEST_SECRET` and the old one in `LEAD_INGEST_SECRET_PREVIOUS` on the CRM, deploy the new value on the website, then remove
`LEAD_INGEST_SECRET_PREVIOUS`. Both are checked in constant time; a previous secret shorter than 32 characters is ignored. Neither value is ever logged or returned.

**Replay protection.** The nonce is consumed once per company with one `INSERT ... ON CONFLICT ("key") DO NOTHING` into the existing `RateLimitCounter` table
(key `nonce:v2:<company>:<nonce>`, `expiresAt` = signing time + 180 s, purged by the existing cron cleanup): atomic across concurrent requests, instances and
restarts, **no schema change and no migration**. A legitimate retry is a **new** request (the website signs every attempt afresh); the unchanged `Idempotency-Key`
(flight) or `submissionId` (contact) turns the retry into a duplicate instead of a second record. Re-sending a consumed signature is refused.

**Rate limiting of website traffic.** The per-IP limiter on the public routes cannot see the visitor behind the website's server. After a request's signature is
verified, the visitor IP it carries is the client key for a per-visitor limit in a website-only bucket (`<ENDPOINT>:website`); requests the website could not
attribute share one bucket with five times the allowance. A visitor cannot choose that key (it is signed).

The flight route (`POST /api/v1/website/flight-inquiries`) applies it too, with the lead-capture allowance (20 requests per 15 minutes per visitor, bucket `WEBSITE_FLIGHT:website`) in addition to
the account-wide budget (120 per minute for the whole website), and answers `429` with `Retry-After` and the error code `rate_limited`. Before this was added the flight route
had only the shared account-wide budget, so one visitor or script could use all of it and make every other visitor's request fail. The limiter runs only after the signature
has been verified: an unsigned or badly signed request never counts against a real visitor.

**Visitor IP and approximate location.** Because the call comes from the website's server, the connection's addresses describe **that server, not the visitor**,
and are never recorded. Only the facts inside a verified context are used (never a private/reserved IP; the location source only from the allow-list: `cloudflare`; anything else keeps the default label).

Without a valid context the lead is created with **no IP and no location** (never the connection's). A context that fails verification (wrong secret, bad
signature, older than 5 minutes, malformed, private/reserved IP) is ignored the same way. The IP and location are shown only in the lead's permission-gated
"Lead Submission Information" section; see `docs/DEPLOYMENT.md` §5.2.

## What the CRM does with a request

1. Refuses a request that arrived through the public edge; authenticates; applies the rate limits; checks headers and size; reads the body with a hard cap;
   validates strictly.
2. Looks up the configured company (`WEBSITE_API_COMPANY_ID`, default `default-company`).
3. Resolves airports by IATA code, finds or creates the contact (same de-duplication as an agent-entered lead; a repeat customer's lead goes to that
   contact's owner), and creates in **one insert**: the lead (`source = WEBSITE`, `priority = MEDIUM`, status per ownership), its status history, every
   multi-city leg, the submission details, the idempotency fingerprint **and the `LEAD_CREATED` activity** — all or nothing, so a failed attempt leaves no lead
   without its creation activity (or the reverse). Only a unique-key collision on the lead's own id counts as "already received" (`200`); any other failure
   is a `500` that is safe to retry with the same key.
4. For an unowned lead, starts the normal acceptance queue (a failure there never loses the lead; the existing
   sweep picks it up).
5. Writes an **append-only audit row** (`WEBSITE_API_LEAD_CREATED`, `_DUPLICATE` or `_CONFLICT`; entity `Lead`) holding only the lead id, the company and the
   channel `website-api` — never the request, the customer's details, the key or the Idempotency-Key.

Logging: only fixed, data-free tags are ever logged (`[website-api] lead creation failed`, …). No request body, personal data, key or Idempotency-Key is logged.

## Integration contract for the website team (server side only)

Everything here runs in the **website's backend** (for example a Next.js Server Action or Route Handler). Nothing here may run in the browser.

**Endpoint:** `POST http://compass-crm:3000/api/v1/website/flight-inquiries` (private Docker network `compass-tools-website-api`; plain HTTP is fine inside that network).
**Authentication:** header `Authorization: Bearer <key>`. **Idempotency:** header `Idempotency-Key: <per-submission key>`. **Body:** JSON, fields as in the table above.

**Configuration on the website server** (names are the website's own choice; these are suggestions):

| Variable | Value | Rules |
| --- | --- | --- |
| `CRM_API_URL` | `http://compass-crm:3000` | server-side only |
| `CRM_API_KEY` | the key the CRM operator generated (`openssl rand -hex 32` on the CRM side) | **never** a `NEXT_PUBLIC_*` variable, never imported by client code, never in the repository, a log line, an error message, an analytics event or a response to the browser. Keep it in the website server's `.env` (mode 600) or a secret store |

Do not forward the visitor's own request headers to the CRM (especially anything starting with `cf-`): the CRM refuses calls that look as if they came through the public hostname.

**Per submission:**

1. When the form is rendered (or on first submit) generate one random key, e.g. `crypto.randomUUID()`, and keep it with the submission. It is the `Idempotency-Key` for **every** attempt of that submission and is never reused for a different one.
2. Build the JSON body from the validated form fields only. Never include `companyId`, `submissionId`, `source`, `status`, an IP address or anything else not in the field table (unknown fields are rejected with `400`).
3. Send with a **10 second timeout**. Handle the result:

| Result | What the website does |
| --- | --- |
| `201` or `200` (`ok: true`) | Success. Store/show `leadId`. `duplicate: true` means this submission was already received — treat exactly like success, do not send a second notification email |
| network error, timeout, `429`, `500`, `503` | Retry the **same body with the same key**: wait 1 s, 2 s, 4 s, 8 s (honour `Retry-After` on `429`), at most 5 attempts. If all fail, show the visitor a friendly error and keep the submission to resend later — **do not** create a new key |
| `400` | A bug or a validation mismatch: do not retry. Log the `error.fields` **paths** (not values) and show the visitor a generic error |
| `401`, `404` | Configuration problem (wrong or rotated key; calling through the public hostname). Do not retry; alert the operator. Never log the key |
| `409` | The same key was already used for a different request — a bug in key handling. Do not retry with the same key |
| `413`, `415` | A bug (body over 32 KB, or not JSON). Do not retry |

**Sketch (TypeScript, server only; fake data):**

```ts
// server-side module of the website — never imported from a client component
export async function sendInquiry(inquiry: Inquiry, idempotencyKey: string) {
  const delays = [0, 1000, 2000, 4000, 8000];
  for (const delay of delays) {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    try {
      const res = await fetch(`${process.env.CRM_API_URL}/api/v1/website/flight-inquiries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.CRM_API_KEY}`, "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(inquiry), // { firstName: "Jane", lastName: "Doe", phone: "+14155552671", ... }
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 200 || res.status === 201) return (await res.json()) as { ok: true; leadId: string; duplicate: boolean };
      if (![429, 500, 503].includes(res.status)) throw new Error(`CRM refused the inquiry (HTTP ${res.status})`); // no retry; never log the body or the key
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("CRM refused")) throw err;
      // network error or timeout: loop and retry with the SAME key
    }
  }
  throw new Error("CRM unavailable after retries; keep the submission and resend later with the same key");
}
```

**Testing without touching production:**

1. Run a separate CRM stack (a second Compose project on a developer machine or a staging VPS) with its **own** throwaway database, `.env`, and a throwaway `WEBSITE_API_KEY` (`openssl rand -hex 32`). Never reuse the production key or database.
2. Point the website's `CRM_API_URL` / `CRM_API_KEY` at that stack (join the website container to that stack's `compass-tools-website-api` network, or publish nothing and use `docker compose exec`).
3. Check, in this order: no key → `401`; wrong key → `401`; right key but no `Idempotency-Key` → `400`; a valid inquiry → `201` and the lead appears in that stack's CRM; the **same** request again → `200` with `duplicate: true` and still one lead; the same key with a changed field → `409`; kill the connection mid-request and retry with the same key → one lead.
4. Confirm the website's logs and browser network panel contain no key and no customer data from failed calls.

## Configuration (server-side environment variables)

| Variable | Where | Default | Purpose |
| --- | --- | --- | --- |
| `WEBSITE_API_KEY` | CRM `.env` (and the website's backend `.env`, under any name) | unset = API disabled (`503`) | the bearer key, ≥ 32 characters |
| `WEBSITE_API_KEY_NEXT` | CRM `.env` | unset | second accepted key, for rotation |
| `WEBSITE_API_COMPANY_ID` | CRM `.env` | `default-company` | the tenant API leads belong to |
| `WEBSITE_API_ALLOW_PUBLIC_ROUTE` | CRM `.env` | unset (refuse tunnel traffic) | `true` to accept calls that arrived via the public hostname |
| `LEAD_INGEST_SECRET` | both | unset | **required in production**: signs every website request (≥ 32 characters, identical on both sides) |
| `WEBSITE_SIGNATURE_REQUIRED` | CRM `.env` | unset | must be `true` in production (`deploy.sh` insists; the app requires signatures there regardless) |
| `LEAD_IDENTITY_KEY` | CRM `.env` only | unset = possible-duplicate detection **off** | base64 of ≥ 32 random bytes (`openssl rand -base64 32`): the key of the HMAC that fingerprints a request's identity. Never shared with the website. System Health warns while it is missing or invalid |

`/api/health` reports `readiness.websiteApi` (`configured` / `not_configured`) — a category only; `bash deploy/verify.sh` shows it and warns when unset.
The values live in `.env` (mode 600, never in Git). `compose.yaml` passes them to the `app` container only.

## Deploying

This change adds **one additive migration** (`20261016000100_lead_ingest_fingerprint`: a new table, nothing else touched). On the VPS, after the code is merged
to `main`:

```bash
bash deploy/backup-db.sh
```

```bash
bash deploy/deploy.sh --migrate
```

then add the variables to `.env` (`openssl rand -hex 32` for the key), restart the app **with `deploy/compose.sh`** (it runs `docker compose` on the version that is installed; a bare `docker compose up -d app` in a fresh shell would look for a non-existent `compass-tools:local` image), and check:

```bash
bash deploy/compose.sh up -d app
```

```bash
bash deploy/verify.sh
```

`verify.sh` must show `websiteApi=configured`. A smoke call from the website's container (or any container on the network) with a wrong key must return `401`.
Rollback: `bash deploy/rollback.sh <previous-version>`; the new table is unused by older code and can stay.

## Tests

* `src/server/actions/__integration__/website-api.integration.test.ts` — real PostgreSQL: authentication (missing / wrong / malformed / rotation / other secrets),
  the private-network rule, rate limits, strict validation and size limits, company fixed by the credential, creation with every default, idempotency
  (sequential, concurrent, different-content, mixed with the public endpoint, cross-company), visitor-context handling, audit rows, failure handling that
  leaks nothing and loses nothing.
* `src/server/security/__tests__/website-api-auth.test.ts` — the credential logic.
* `src/__tests__/website-api-guards.test.ts` — the key is read in one module, never reaches a client, the route's order of checks, deployment wiring.
* The existing `/api/public/lead-capture` tests (unit + real database) still pass unchanged against the shared core.

## Changing a request: `PUT /api/v1/website/flight-inquiries/{key}`

For a customer who corrects a request already sent under `{key}` (usually after the answer to the first attempt was lost). It never creates a lead.

* Same private network, bearer key, shared and per-visitor limits, 32 KB limit, **strict body (the same fields as creation, the whole request)** and signature v2,
  signed with method `PUT` and this path, key included.
* `If-Match` (required): the quoted SHA-256 of the exact body bytes of every version of this request the website knows it sent, at most 10, comma separated.

| Answer | Meaning |
|---|---|
| `200 {ok, leadId, outcome: "updated", revision}` | nobody had worked on the lead: it now has the new details |
| `200 … "noted"` | somebody is working on it: nothing was overwritten; the change is a note on the lead and the agent (or the administrators) are notified |
| `200 … "unchanged"` | this exact version is already the latest (a retry) |
| `404 not_found` | nothing was received under this key (send a normal creation), or the request came through the public hostname |
| `409 version_conflict` | the latest version is not one of those named, or the lead predates versioning: nothing was written |
| `428 precondition_required` | `If-Match` missing or malformed |

"Worked" means accepted by an agent, any staff action, note, task, attachment, quote, booking or sequence, or travel details that no longer match the last version the
customer sent. Contact name, phone and e-mail change only when the first request created the contact, it has not been altered, it has no other request and the new
details belong to nobody else; otherwise they are written into a note. Versions are stored in `LeadSubmissionRevision` and removed with the lead.

## Possible duplicates (24 Dec 2026)

The Idempotency-Key recognises a *retry*. It cannot recognise the same person sending the same trip again under a **new** key (a different note, a different budget, a second tab).
The CRM does, because it owns the leads. Code: `src/server/lead-identity.ts` (identity and fingerprint), `src/server/lead-intake.ts` (matching and creation, shared by this API and
`/api/public/lead-capture`), `src/server/website-lead-update.ts` (a later change), `src/server/actions/lead-queue.ts` (the queue).

**Core identity** (any difference means a different request): company; trip type (after the multi-city rule); every leg in order (departure IATA, arrival IATA, date); the return date
(round trip only); cabin; adults, children and infants; first name; last name; e-mail; phone. **Not part of it:** notes, budget and currency, preferred airline, date flexibility, the
visitor's IP, location and timestamps.

**Normalisation (for comparison only; the lead keeps what was sent):** IATA codes upper-case, taken from the request (never the resolved airport, so two unknown codes never collide);
dates as `YYYY-MM-DD`; names Unicode NFC, trimmed, inner white space collapsed, lower-cased, accents kept; e-mail trimmed and lower-cased with no dot or `+tag` rewriting; phone
as E.164 (`normalizePhoneNumberWithRecovery`); counts as numbers; missing optional values as null.

**Fingerprint:** `"v1:" + HMAC-SHA-256(LEAD_IDENTITY_KEY, canonical JSON)`, stored in `Lead.coreRequestHash`. Without a valid key nothing is computed and nothing is marked (no unkeyed
fallback; one value-free line is logged per process and System Health shows a warning). Changing the key only means requests older than the 30-minute window are not compared.

**Matching (one transaction, advisory locks on the identity, the phone and the e-mail):**
1. the same `Idempotency-Key` is answered first, as before (`200 duplicate:true`, or `409` for a different body): it is never "a duplicate of itself";
2. otherwise, an **original** lead (one that is not itself marked) in the same company with the same fingerprint and `createdAt` less than 30 minutes ago makes this request a
   **possible duplicate**: it is saved as a separate lead with `possibleDuplicateOfId` pointing at the original, a "Possible duplicate" activity is written on both, and the original is not changed;
3. the window is measured from the **original's** `createdAt`; a marked lead never starts or extends one, so after 30 minutes the next request is a new original (29:59 is marked, 30:01 is not);
4. ten simultaneous requests under ten keys give one original and nine marked leads and one contact.

**Queue and assignment.** A marked lead is never offered on its own (`distributeNewWebsiteLead`, `distributePendingWebsiteLeads` and the offer claim all exclude it). If the original already
has an agent, the marked lead is created with that agent; otherwise it waits and is given to the agent who accepts the original (no separate notification, status `NEW` as the original).
Manually reassigning the original also moves marked leads that sit with the same previous owner.

**A later change (`PUT`).** The fingerprint is recomputed only when an accepted change alters the core identity. A marked lead whose identity changes is **unmarked** (the mark claims "same
trip and customer"), is unassigned by construction (an assigned lead is "worked" and only receives a note) and goes to the queue as an independent lead. A change never marks a lead that was
not marked, never touches the original or any other lead, and the marks of other leads that point at a changed original stay (they were true when made).

**Contacts are matched exactly as before** (by phone or e-mail within the company). A different name with the same phone is a separate, unmarked lead on the same contact.

**Not backfilled:** leads created before this release have no fingerprint and are never matched. The public `/api/public/lead-capture` route marks duplicates the same way but never reveals it in its answer.

**Deploying:** one additive migration, `20261224000100_lead_possible_duplicate` (two nullable columns, a self-reference, two indexes). Rolling back the code leaves them unused and harmless; dropping them needs
a new migration. Set `LEAD_IDENTITY_KEY` in `.env` and recreate the app container (`docker compose up -d app`) or detection stays off.
