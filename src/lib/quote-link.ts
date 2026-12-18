// The customer's quote link (/quote/<token>). Whoever holds it can see that one quote, so it is limited in time and can be replaced.
//
//   * Expiry: every time the link is SUCCESSFULLY e-mailed to the customer it becomes valid for QUOTE_LINK_TTL_DAYS from that moment (default 20; supported 15 to 365; 0 switches expiry off).
//     One source of truth: the expiry is an instant (UTC milliseconds, N x 24 hours), never a local calendar date, so the server's, the database's and the reader's time zones cannot disagree.
//     A send that fails changes nothing: the link keeps exactly the expiry it had.
//     A quote whose link was never stamped (every link sent before this rule existed) has no expiry, so releasing it breaks no link already in a customer's inbox.
//   * Revocation: replacing the link gives the quote a new token; the old address stops working at once.
//
// An expired, replaced, unknown or malformed link all get the same "not available" answer.

export const DEFAULT_QUOTE_LINK_TTL_DAYS = 20;
/** Supported range for QUOTE_LINK_TTL_DAYS. The floor keeps the customer's expired page true ("more than 15 days"): no supported setting expires a link sooner. */
export const MIN_QUOTE_LINK_TTL_DAYS = 15;
export const MAX_QUOTE_LINK_TTL_DAYS = 365;
const warned = new Set<string>();
const DAY_MS = 86_400_000;

/**
 * The configured lifetime in days; 0 means links do not expire. A value that is not a whole number of days from 15 to 365 (or 0) is NOT used: the default of 20 applies instead
 * and the mistake is logged once, so a typo can neither shorten a customer's link below what the expired page promises nor stretch it to years.
 */
export function quoteLinkTtlDays(raw: string | undefined = process.env.QUOTE_LINK_TTL_DAYS): number {
  const text = raw?.trim();
  if (!text) return DEFAULT_QUOTE_LINK_TTL_DAYS;
  const days = /^\d{1,4}$/.test(text) ? Number(text) : Number.NaN;
  if (days === 0 || (days >= MIN_QUOTE_LINK_TTL_DAYS && days <= MAX_QUOTE_LINK_TTL_DAYS)) return days;
  if (!warned.has(text)) {
    warned.add(text);
    console.warn(`QUOTE_LINK_TTL_DAYS="${text.slice(0, 20)}" is not supported (use a whole number from ${MIN_QUOTE_LINK_TTL_DAYS} to ${MAX_QUOTE_LINK_TTL_DAYS}, or 0 for no expiry): the default of ${DEFAULT_QUOTE_LINK_TTL_DAYS} days is used.`);
  }
  return DEFAULT_QUOTE_LINK_TTL_DAYS;
}

/** The expiry to store for a link e-mailed at `now`; null when links do not expire. */
export function quoteLinkExpiry(now: Date = new Date(), days: number = quoteLinkTtlDays()): Date | null {
  return days === 0 ? null : new Date(now.getTime() + days * DAY_MS);
}

export type QuoteLinkExpiryState = { kind: "none" } | { kind: "active"; expiresAt: Date; daysLeft: number } | { kind: "expired"; expiresAt: Date };

/** What staff are told about a quote's customer link: never stamped (no expiry), still valid (with whole days left, rounded up), or expired. */
export function quoteLinkExpiryState(expiresAt: Date | null | undefined, now: Date = new Date()): QuoteLinkExpiryState {
  if (!expiresAt) return { kind: "none" };
  if (expiresAt.getTime() <= now.getTime()) return { kind: "expired", expiresAt };
  return { kind: "active", expiresAt, daysLeft: Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS) };
}

/** The one line staff see about a quote's customer link. `format` renders a date in the CRM's own style. A warning tone means "act before the customer tries the link". */
export function staffQuoteLinkNote(status: string, expiresAt: Date | null | undefined, format: (date: Date) => string, now: Date = new Date()): { text: string; tone: "normal" | "warning" } {
  if (status === "DRAFT") return { text: "Customer link: not sent yet. It becomes valid when the quote is sent.", tone: "normal" };
  const state = quoteLinkExpiryState(expiresAt, now);
  if (state.kind === "none") return { text: "Customer link: no expiry is recorded (sent before link expiry existed, or expiry is switched off).", tone: "normal" };
  if (state.kind === "expired") return { text: `Customer link: expired on ${format(state.expiresAt)}. Resend the quote to give the customer a new link.`, tone: "warning" };
  const left = state.daysLeft === 1 ? "1 day left" : `${state.daysLeft} days left`;
  return { text: `Customer link: valid until ${format(state.expiresAt)} (${left}).`, tone: state.daysLeft <= 3 ? "warning" : "normal" };
}

/** Tokens the application issues are 32 characters of A-Z, a-z, 0-9, "_" and "-". Anything else names no quote and never reaches the database. */
export function isPlausibleQuoteToken(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(token);
}

/** The database condition for "this token opens a quote right now". */
export function activeQuoteLinkWhere(token: string, now: Date = new Date()) {
  return { secureToken: token, OR: [{ linkExpiresAt: null }, { linkExpiresAt: { gt: now } }] };
}
