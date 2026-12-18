import { headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { getClientIp, rateLimitBucketForClient } from "@/lib/request-ip";

export type RateLimitConfig = { windowMs: number; maxAttempts: number };

// Pass 28 §33 — retryAfterSeconds is only ever present on a rejection, and
// is exact (not approximate) because fixed-window limiting makes the next
// reset time trivially knowable: the current window's own boundary, which
// checkPublicRateLimit already computes as `expiresAt`. A route handler
// can set this directly as the HTTP `Retry-After` header so a legitimate
// client knows exactly when it's safe to try again, instead of guessing.
export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Pass 25 §28 / Pass 28 §30 — DB-backed, serverless-safe rate limiting for
 * PUBLIC (unauthenticated) mutation endpoints, keyed by client IP. The
 * counters live in the database rather than in process memory, so they stay
 * correct across restarts and across more than one instance.
 *
 * Fails OPEN — never blocks — when no trustworthy client IP is available
 * (see src/lib/request-ip.ts: `getClientIp` returns `undefined` whenever
 * `TRUSTED_PROXY` is unset, which is the correct, secure default for an
 * environment with no real reverse proxy in front of it, e.g. local
 * `next dev`). An unkeyable request must NEVER fall back to one shared
 * "unknown" bucket — that would let a single burst of untrusted-header
 * traffic lock out every legitimate customer sharing that bucket, the
 * exact "no accidental global lockout" failure this function exists to
 * avoid. The practical consequence, stated plainly: this provides zero
 * protection until a real deployment sets `TRUSTED_PROXY` correctly —
 * the same honest limitation `request-ip.ts` itself already documents,
 * not a new gap this file introduces.
 *
 * Pass 28 §30 — this used to count AuditLog rows in a sliding window, then
 * write a new one — a genuine check-then-act race: under a truly
 * simultaneous burst from the same IP, several concurrent requests could
 * each pass the count check before any of their own claim rows committed,
 * letting slightly more than `maxAttempts` through right at the threshold.
 * Rewritten to a single atomic statement against the new
 * `RateLimitCounter` table (see its own schema.prisma doc comment): a
 * fixed-window key (`ip|endpoint|windowBucket`) upserted via
 * `INSERT ... ON CONFLICT (key) DO UPDATE SET count = count + 1 RETURNING
 * count` — Postgres takes a real row lock on the conflicting key, so N
 * concurrent increments to the SAME key serialize correctly; there is no
 * window where two callers can both believe they're the Nth attempt. The
 * cost of true atomicity via a single upsert is fixed-window instead of
 * continuously-sliding: a full new quota becomes available right at each
 * window boundary. That is a well-understood, openly-documented property
 * of fixed-window limiting, not a bug — and, for this app's actual threat
 * model (blunting a scripted flood, not a precise per-second SLA), a
 * strictly-enforced fixed window is a stronger guarantee than the
 * previous approach's un-enforced sliding one ever was.
 */
export async function checkPublicRateLimit(headers: Headers, endpoint: string, config: RateLimitConfig): Promise<RateLimitResult> {
  const ip = getClientIp(headers);
  if (!ip) return { allowed: true };
  return checkPublicRateLimitForKey(ip, endpoint, config);
}

/**
 * The same atomic fixed-window counter for a caller-supplied client key. Used for the Business Flights website's SERVER-TO-SERVER requests: their
 * connection is the website's own server, so checkPublicRateLimit (which reads the connection's trusted headers) finds no client IP and lets
 * everything through. After a request's v2 signature is verified, the visitor IP the website signed is the trustworthy client key (a visitor cannot
 * choose it); when the website could not determine one, the caller passes a shared "unattributed" key with a larger allowance.
 */
export async function checkPublicRateLimitForKey(clientKey: string, endpoint: string, config: RateLimitConfig): Promise<RateLimitResult> {
  // The counter key only: an IPv6 client is counted by its /64 (rateLimitBucketForClient). Stored submission and sign-in addresses stay complete.
  const ip = rateLimitBucketForClient(clientKey);
  const windowBucket = Math.floor(Date.now() / config.windowMs);
  const key = `${ip}|${endpoint}|${windowBucket}`;
  const expiresAt = new Date((windowBucket + 1) * config.windowMs);
  const id = crypto.randomUUID();

  // A single atomic statement — the whole point of this rewrite. No
  // separate read-then-write round trip for the actual claim/count itself
  // (the increment IS the read: RETURNING hands back the authoritative
  // post-increment count in the same statement that produced it).
  const rows = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimitCounter" ("id", "key", "count", "expiresAt", "createdAt", "updatedAt")
    VALUES (${id}, ${key}, 1, ${expiresAt}, now(), now())
    ON CONFLICT ("key") DO UPDATE SET "count" = "RateLimitCounter"."count" + 1, "updatedAt" = now()
    RETURNING "count"
  `;
  const count = rows[0]?.count ?? 1;
  if (count > config.maxAttempts) {
    const retryAfterSeconds = Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  return { allowed: true };
}

/**
 * Fixed-window limiter keyed by AUTHENTICATED ACCOUNT (not IP), for sensitive
 * staff actions — full-card Reveal and card add/edit/remove. Same atomic
 * single-statement upsert as checkPublicRateLimit, same table, a distinct key
 * namespace ("acct:"). Unlike the public limiter it never fails open: an
 * account id always exists here, and if the counter cannot be written the
 * error propagates so the sensitive action does not proceed unthrottled.
 */
export async function checkAccountRateLimit(accountId: string, endpoint: string, config: RateLimitConfig): Promise<RateLimitResult> {
  const windowBucket = Math.floor(Date.now() / config.windowMs);
  const key = `acct:${accountId}|${endpoint}|${windowBucket}`;
  const expiresAt = new Date((windowBucket + 1) * config.windowMs);
  const rows = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimitCounter" ("id", "key", "count", "expiresAt", "createdAt", "updatedAt")
    VALUES (${crypto.randomUUID()}, ${key}, 1, ${expiresAt}, now(), now())
    ON CONFLICT ("key") DO UPDATE SET "count" = "RateLimitCounter"."count" + 1, "updatedAt" = now()
    RETURNING "count"
  `;
  const count = rows[0]?.count ?? 1;
  if (count > config.maxAttempts) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 1000)) };
  }
  return { allowed: true };
}

/**
 * Read-only: has this key ALREADY used up its allowance in the current window? Nothing is incremented, so it can be asked before the work starts while only the
 * outcomes that should count (failures) are recorded with checkPublicRateLimitForKey afterwards. That is how a limit on FAILED sign-ins avoids ever blocking a shared
 * office whose people all sign in successfully: only failures use up the allowance.
 */
export async function peekRateLimitForKey(clientKey: string, endpoint: string, config: RateLimitConfig): Promise<RateLimitResult> {
  const windowBucket = Math.floor(Date.now() / config.windowMs);
  const expiresAt = new Date((windowBucket + 1) * config.windowMs);
  const rows = await prisma.$queryRaw<{ count: number }[]>`SELECT "count" FROM "RateLimitCounter" WHERE "key" = ${`${rateLimitBucketForClient(clientKey)}|${endpoint}|${windowBucket}`}`;
  const count = rows[0]?.count ?? 0;
  return count >= config.maxAttempts ? { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 1000)) } : { allowed: true };
}

/** The current request's trusted client IP, or undefined when there is none (no trusted proxy, or no request context): such a request is never limited (see checkPublicRateLimit). */
async function requestClientIp(): Promise<string | undefined> {
  try {
    return getClientIp(await headers());
  } catch {
    return undefined;
  }
}

/** Has the CURRENT request's client already used its allowance of this kind (read-only; fails open without a trusted IP)? */
export async function peekPublicRateLimitFromRequest(endpoint: string, config: RateLimitConfig): Promise<RateLimitResult> {
  const ip = await requestClientIp();
  return ip ? peekRateLimitForKey(ip, endpoint, config) : { allowed: true };
}

/** Counts one occurrence (a failure) against the current request's client; never blocks and never throws (a counter that cannot be written must not turn a refusal into an error). */
export async function recordPublicRateLimitUse(endpoint: string, config: RateLimitConfig): Promise<void> {
  const ip = await requestClientIp();
  if (!ip) return;
  await checkPublicRateLimitForKey(ip, endpoint, config).catch(() => undefined);
}

/** "5 minutes" / "1 minute" / "30 seconds": what a person is told when a limit says wait. */
export function describeWait(retryAfterSeconds: number): string {
  if (retryAfterSeconds < 90) {
    const seconds = Math.max(1, Math.round(retryAfterSeconds));
    return seconds === 1 ? "1 second" : `${seconds} seconds`;
  }
  const minutes = Math.ceil(retryAfterSeconds / 60);
  return `${minutes} minutes`;
}

/**
 * Pass 28 §30 — best-effort cleanup for the fixed-window counter table
 * above. Every window that's ever been hit leaves exactly one row behind
 * forever unless something prunes it — cheap individually, but unbounded
 * over time. Piggybacks on the daily cron route the deployment
 * already schedules (`/api/cron/tasks`, see deploy/run-daily-maintenance.sh) rather than registering a new,
 * separately-scheduled route purely for this — see that route's own call
 * site. Never awaited as a blocking precondition of a real rate-limit
 * check; correctness of the limiter itself never depends on this having
 * run recently, only its storage footprint does.
 */
export async function cleanupExpiredRateLimitCounters(): Promise<{ deleted: number }> {
  const result = await prisma.rateLimitCounter.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  return { deleted: result.count };
}

/**
 * Convenience wrapper for the common case: read the current request's
 * headers and check the rate limit in one call. `headers()` itself can
 * throw when called outside a real request context (e.g. a test harness
 * invoking a server action directly, or an unusual runtime) — the same
 * situation `ip-vault.ts`'s `auditIpVaultAccess` already defends against;
 * treated identically here as "no trustworthy IP available," which
 * `checkPublicRateLimit` already fails open for.
 */
export async function checkPublicRateLimitFromRequest(endpoint: string, config: RateLimitConfig): Promise<RateLimitResult> {
  let requestHeaders: Headers;
  try {
    requestHeaders = await headers();
  } catch {
    return { allowed: true };
  }
  return checkPublicRateLimit(requestHeaders, endpoint, config);
}

/** Pass 25 §28 — per-endpoint windows/limits, classified by legitimate-use
 * frequency (not a single blanket threshold for every endpoint). Kept in
 * one place so the actual numbers are easy to find/adjust, rather than
 * scattered as magic numbers at each call site. */
export const RATE_LIMITS = {
  /** Quote-link lookups that find nothing (unknown or expired token), per client address; see src/server/security/quote-link-lookups.ts. Working links never count. */
  QUOTE_LINK_MISSES: { windowMs: 15 * 60 * 1000, maxAttempts: 60 } satisfies RateLimitConfig,
  /** A customer only ever needs to submit a booking once per quote
   * (Booking.quoteId @unique enforces that already) — generous enough
   * for retries/a shared office IP submitting several different
   * customers' bookings, tight enough to block a scripted flood. */
  BOOKING_SUBMIT: { windowMs: 15 * 60 * 1000, maxAttempts: 10 } satisfies RateLimitConfig,
  /** Same reasoning as booking submission — a genuinely low-frequency,
   * high-consequence action. */
  CANCELLATION_SUBMIT: { windowMs: 15 * 60 * 1000, maxAttempts: 10 } satisfies RateLimitConfig,
  /** Pass 26 §35 — the public website's flight-request form. Looser than
   * booking/cancellation (lower consequence per submission — creates a
   * Lead, not a charge — and a shared office/kiosk IP may legitimately
   * submit several different travelers' requests), still tight enough to
   * block a scripted flood of fake leads. */
  LEAD_CAPTURE: { windowMs: 15 * 60 * 1000, maxAttempts: 20 } satisfies RateLimitConfig,
  /** The authenticated website API (POST /api/v1/website/flight-inquiries): ONE shared budget for the website's backend, not per visitor
   * (the caller is a single trusted server, so a per-IP key would throttle every visitor together). Generous for real traffic, a hard
   * ceiling for a runaway retry loop or a leaked key. */
  WEBSITE_API_REQUESTS: { windowMs: 60 * 1000, maxAttempts: 120 } satisfies RateLimitConfig,
  /** Requests to that API with a missing or wrong key, counted globally. Only FAILURES count, so an attacker guessing keys can exhaust this
   * budget (and then gets 429) but can never use up the legitimate caller's own budget above. */
  WEBSITE_API_AUTH_FAILURES: { windowMs: 15 * 60 * 1000, maxAttempts: 30 } satisfies RateLimitConfig,
  /** Pass 26 §35 — the public "Get in Touch" form. Same low-frequency
   * profile as lead capture. */
  CONTACT_INQUIRY: { windowMs: 15 * 60 * 1000, maxAttempts: 20 } satisfies RateLimitConfig,
  /** The CRM website's own contact form — its own counter, so the two
   * inquiry systems never share (or exhaust) each other's allowance. */
  CRM_INQUIRY: { windowMs: 15 * 60 * 1000, maxAttempts: 20 } satisfies RateLimitConfig,
  /** Pass 26 §35 — the public newsletter signup form. Idempotent
   * (upsert), so a slightly higher ceiling than the others doesn't risk
   * duplicate side effects — still bounded against a scripted flood
   * hammering notifyNewSubscriber. */
  SUBSCRIBE: { windowMs: 15 * 60 * 1000, maxAttempts: 30 } satisfies RateLimitConfig,
  /** Pass 26 §35 — one-click unsubscribe links (both the marketing-
   * Subscriber and the automated-Sequence variants). A genuine recipient
   * clicks once; the higher ceiling here is deliberate — an email client's
   * own link-prescanning/security-scanning can open a link more than once
   * on a real user's behalf, and this action is idempotent and low-
   * consequence (opts someone OUT, never in) — so this limit exists to
   * blunt token-enumeration scanning, not to gate ordinary use. */
  UNSUBSCRIBE: { windowMs: 15 * 60 * 1000, maxAttempts: 30 } satisfies RateLimitConfig,
  /** Full-card Reveal, per staff account. A legitimate manual charge reveals a handful of cards; this blocks scripted or stolen-session harvesting. */
  CARD_REVEAL: { windowMs: 10 * 60 * 1000, maxAttempts: 15 } satisfies RateLimitConfig,
  /** Security-code (CVV/CVC) reveal, per Administrator account — its OWN bucket (never shared with the card-number Reveal), stricter, and counting every attempt. */
  CVV_REVEAL: { windowMs: 10 * 60 * 1000, maxAttempts: 10 } satisfies RateLimitConfig,
  /** Full-IP reveal (a booking signer's or a lead submitter's), per staff account — counts every attempt, so a stolen session or a script cannot harvest addresses. */
  IP_REVEAL: { windowMs: 10 * 60 * 1000, maxAttempts: 20 } satisfies RateLimitConfig,
  /** Lead document upload authorisations (each one creates a pending row), per staff account. */
  ATTACHMENT_UPLOAD: { windowMs: 15 * 60 * 1000, maxAttempts: 40 } satisfies RateLimitConfig,
  /** Opening / downloading a Lead document (each one streams a file and writes an audit record), per staff account — generous for real use, blunt for scraping. */
  ATTACHMENT_DOWNLOAD: { windowMs: 10 * 60 * 1000, maxAttempts: 120 } satisfies RateLimitConfig,
  /** Editing a document's description or deleting a document, per staff account. */
  ATTACHMENT_MUTATION: { windowMs: 15 * 60 * 1000, maxAttempts: 60 } satisfies RateLimitConfig,
  /** Card add / edit / remove from a contact, per staff account. */
  CARD_MUTATION: { windowMs: 15 * 60 * 1000, maxAttempts: 30 } satisfies RateLimitConfig,
  /** FAILED Google sign-ins per client IP (only failures count - see peekRateLimitForKey - so a shared office of people who all sign in fine is never blocked). A person who
   * mistypes or uses the wrong Google account a few times is nowhere near it; a script replaying tokens or probing accounts hits it fast, which also stops it from writing
   * a failed-sign-in record and calling Google for every attempt. */
  SIGN_IN_FAILURES: { windowMs: 15 * 60 * 1000, maxAttempts: 15 } satisfies RateLimitConfig,
  /** Starting / completing "Connect Gmail", per staff account (each one is a round trip to Google's token service). */
  GMAIL_CONNECT: { windowMs: 15 * 60 * 1000, maxAttempts: 12 } satisfies RateLimitConfig,
  /** Creating a database backup (a pg_dump of the whole database), per Administrator account. A concurrency lock already allows one at a time; this bounds repetition. */
  DATABASE_BACKUP_CREATE: { windowMs: 15 * 60 * 1000, maxAttempts: 6 } satisfies RateLimitConfig,
  /** Downloading a staged backup (streams the whole file and writes an audit record), per Administrator account. */
  DATABASE_BACKUP_DOWNLOAD: { windowMs: 15 * 60 * 1000, maxAttempts: 20 } satisfies RateLimitConfig,
  /** Deleting a staged backup, per Administrator account. */
  DATABASE_BACKUP_DELETE: { windowMs: 15 * 60 * 1000, maxAttempts: 30 } satisfies RateLimitConfig,
  /** Enrolling leads in a sequence (one call can enroll up to a few hundred), per staff account. Generous for real work, a ceiling for a script or a stuck loop. */
  SEQUENCE_ENROLL: { windowMs: 15 * 60 * 1000, maxAttempts: 300 } satisfies RateLimitConfig,
  /** One batch of "Enroll All Contacts" (100 contacts each), per staff account: 1,500 batches = 150,000 contacts per 15 minutes, far beyond any real CRM. */
  ENROLL_ALL_CONTACTS_BATCH: { windowMs: 15 * 60 * 1000, maxAttempts: 1500 } satisfies RateLimitConfig,
  /** Bulk actions from the Leads / Contacts lists (add to sequence, delete), per staff account. */
  BULK_ACTION: { windowMs: 15 * 60 * 1000, maxAttempts: 60 } satisfies RateLimitConfig,
  /** A staff member sending an email to a customer by hand (a quote, an airline or cancellation confirmation, a reply to an inquiry), per staff account. A busy agent sends a few
   * dozen in a quarter of an hour at the very most; a hijacked session or a script would send hundreds. The recipient of each is checked separately (it must be an address on file),
   * and the Gmail daily allowance still applies: this only bounds how fast a single account can fire them. */
  STAFF_EMAIL_SEND: { windowMs: 15 * 60 * 1000, maxAttempts: 100 } satisfies RateLimitConfig,
  /** The quote-opened tracking pixel (public, one database lookup per request), per client IP. Generous on purpose: a company mail gateway that pre-fetches every image of every
   * quote email arrives from ONE address, and only the read-receipt (never a page, never a customer's access) depends on it. Over the ceiling the pixel is still answered, it just is not recorded. */
  QUOTE_OPEN_TRACKING: { windowMs: 15 * 60 * 1000, maxAttempts: 600 } satisfies RateLimitConfig,
  /** Retry / resolve a stuck sequence enrollment (each one can send a real email), per staff account. */
  SEQUENCE_RECOVERY: { windowMs: 15 * 60 * 1000, maxAttempts: 60 } satisfies RateLimitConfig,
} as const;
