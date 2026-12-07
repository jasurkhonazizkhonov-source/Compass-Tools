// The customer's quote link (/quote/<token>). Whoever holds it can see that one quote, so it is limited in time and can be replaced.
//
//   * Expiry: every time the link is e-mailed to the customer it becomes valid for QUOTE_LINK_TTL_DAYS from that moment (default 30; 0 switches expiry off).
//     A quote whose link was never stamped (every link sent before this rule existed) has no expiry, so releasing it breaks no link already in a customer's inbox.
//   * Revocation: replacing the link gives the quote a new token; the old address stops working at once.
//
// An expired, replaced, unknown or malformed link all get the same "not available" answer.

export const DEFAULT_QUOTE_LINK_TTL_DAYS = 30;
const MAX_TTL_DAYS = 3650;
const DAY_MS = 86_400_000;

/** The configured lifetime in days; 0 means links do not expire. Anything that is not a whole number from 0 to 3650 falls back to the default. */
export function quoteLinkTtlDays(raw: string | undefined = process.env.QUOTE_LINK_TTL_DAYS): number {
  const text = raw?.trim();
  if (!text || !/^\d{1,4}$/.test(text)) return DEFAULT_QUOTE_LINK_TTL_DAYS;
  const days = Number(text);
  return days > MAX_TTL_DAYS ? DEFAULT_QUOTE_LINK_TTL_DAYS : days;
}

/** The expiry to store for a link e-mailed at `now`; null when links do not expire. */
export function quoteLinkExpiry(now: Date = new Date(), days: number = quoteLinkTtlDays()): Date | null {
  return days === 0 ? null : new Date(now.getTime() + days * DAY_MS);
}

/** Tokens the application issues are 32 characters of A-Z, a-z, 0-9, "_" and "-". Anything else names no quote and never reaches the database. */
export function isPlausibleQuoteToken(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(token);
}

/** The database condition for "this token opens a quote right now". */
export function activeQuoteLinkWhere(token: string, now: Date = new Date()) {
  return { secureToken: token, OR: [{ linkExpiresAt: null }, { linkExpiresAt: { gt: now } }] };
}
