# CRM: contact inquiry IP and approximate location, verification

Date: 2026-11-13. CRM project `compass-tools-updated`. Local unit-level verification only. No production system, database, or real visitor data was touched. The website half is described in the website repository's `docs/WEBSITE_CONTACT_IP_GEOLOCATION_END_TO_END_VERIFICATION.md`.

## What the CRM does with a contact inquiry's visitor context

1. The website sends `x-ct-visitor-context` (base64url JSON, max 2048 bytes, `ts` within 300 s) and `x-ct-visitor-signature` (hex HMAC-SHA256 with `LEAD_INGEST_SECRET`). `resolveVisitorContext` in `src/server/lead-ingest-context.ts` verifies them. For a server-to-server call the connection headers are never used.
2. The IP in the context must be a valid public address; the location fields are read as optional, individually.
3. `inquiry-submission-info.ts` writes one `InquirySubmissionInfo` row in the same insert as the `ContactInquiry` (ipAddress, ipVersion, city, region, country, countryCode, timeZone, geoSource, capturedAt). No context, or an unverifiable one, writes no row.
4. Display: Admin only (`canViewGetInTouch`); the IP is masked, with an audited reveal that needs a recent sign-in.

## The change made here

The CRM stored every verified signed location with the label for a hosted platform's edge data. The website now says where the location came from, so:

* `lead-ingest-context.ts`: a `source` value in the payload is accepted only from an allow-list (`cloudflare`) and mapped to the CRM's own label; any other value (including `__proto__`, `constructor`) or no value falls back to the previous default. `VisitorContextResult.verified` gains an optional `locationSource`.
* `inquiry-submission-info.ts` and `lead-submission-info.ts` store that label as `geoSource`.
* Nothing else changed: authenticity rules, size and age limits, validation, permissions, and the schema are as before. **No migration.**

## Tests

| Suite | Result |
|-------|--------|
| `src/server/__tests__/website-visitor-context-contact.test.ts` (new) and the related files | 40 of 40 passed (IPv4; IPv6; mapped IPv4; partial, location-only and IP-only context; allow-list including prototype names; older website without `source`; no or forged context writes no row; validation unchanged; flight builder attribution) |
| Full Vitest run (default config) | 4226 passed, 1 failed, 562 skipped (database-gated). The one failure, `quote-builder-gds-tabs`, passes alone (8 of 8): a timing flake under load, unrelated to this change. 27 further "failed files" are stale copies of integration tests inside `.next/standalone/` (a build output folder that the Vitest config does not exclude); they contain zero tests and fail only to import. Not caused by this work. |
| `tsc --noEmit` | 0 errors at the time of the check |
| PostgreSQL-backed tests (including `public-inquiry-idempotency.integration.test.ts`, written earlier and never run) | **BLOCKED / NOT RUN**, no approved disposable database |

## Findings to keep

* The source label is stored but not displayed in the UI.
* IPv6 is stored in canonical (compressed) notation: same address, different spelling from what a network may print.
* Latitude and longitude are intentionally not stored (no column; a migration and a privacy decision would be needed).
* `.next/standalone` test copies are picked up by Vitest when a standalone build exists. A one-line exclude would fix it; not changed here (out of scope).
