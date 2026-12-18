import type { Prisma } from "@/generated/prisma/client";

/**
 * "Add these e-mail addresses to the subscribers list" next to creating contacts or a lead by hand.
 *
 * A staff member typing an address is not the person agreeing to marketing e-mail. So the box starts UNticked, and ticking it is the staff member's own statement that the
 * person agreed: the label says so, and the statement is recorded with the staff member's name, the time and these exact words (Subscriber.consentBasis STAFF_ATTESTED).
 * Whether that statement is enough in law is the business's own question (its country, its customers, its adviser); the record is evidence, not a legal conclusion.
 * Ticking or unticking never changes the contact or the lead, only whether the address is offered to the subscribers list.
 */
export const SUBSCRIBE_CHECKBOX_DEFAULT_CHECKED = false;

export const SUBSCRIBE_BULK_LABEL = "These customers have agreed to receive marketing emails: add their email addresses to the subscribers list";
export const SUBSCRIBE_LEAD_LABEL = "This customer has agreed to receive marketing emails: add this email address to the subscribers list";
/** What the Administrator confirms when pasting a list of subscribers (Subscriptions > Add subscribers). */
export const SUBSCRIBE_IMPORT_LABEL = "These people have agreed to receive marketing emails from us";

/**
 * Which subscribers marketing e-mail may be sent to: still SUBSCRIBED (an unsubscribe or suppression always wins, and is checked again at send time) AND with a recorded
 * way they arrived. A customer's own sign-up and a staff statement that the person agreed qualify; an address a staff member merely typed (STAFF_ENTERED) never does.
 * Older records with no recorded origin (LEGACY_UNVERIFIED) keep being sent to until the business decides otherwise: set MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS=true to
 * stop sending to them (nobody is unsubscribed by that; they simply wait for a recorded basis).
 */
export function marketableSubscriberWhere(companyId: string, env: Record<string, string | undefined> = process.env): Prisma.SubscriberWhereInput {
  const excludeUnverified = (env.MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS ?? "").trim().toLowerCase() === "true";
  return { companyId, status: "SUBSCRIBED", consentBasis: { in: excludeUnverified ? ["CUSTOMER_OPT_IN", "STAFF_ATTESTED"] : ["CUSTOMER_OPT_IN", "STAFF_ATTESTED", "LEGACY_UNVERIFIED"] } };
}

/** What happened to the addresses offered to the subscribers list. Counts only: no address is repeated back. */
export type SubscribeOutcome = {
  /** New subscribers created. */
  added: number;
  /** Already an active subscriber: left exactly as it was. */
  alreadySubscribed: number;
  /** Unsubscribed or suppressed earlier: left exactly as it was, never re-subscribed. */
  optedOut: number;
  /** Not usable as an address, or a second copy of one already counted. */
  skipped: number;
};

/** The sentence shown to the person who made the choice. Null when nothing was offered. */
export function describeSubscribeOutcome(outcome: SubscribeOutcome | null | undefined): string | null {
  if (!outcome) return null;
  const parts: string[] = [];
  if (outcome.added) parts.push(`${outcome.added} added to the subscribers list`);
  if (outcome.alreadySubscribed) parts.push(`${outcome.alreadySubscribed} already subscribed`);
  if (outcome.optedOut) parts.push(`${outcome.optedOut} not added because ${outcome.optedOut === 1 ? "that address" : "those addresses"} unsubscribed or ${outcome.optedOut === 1 ? "is" : "are"} suppressed`);
  if (outcome.skipped) parts.push(`${outcome.skipped} skipped`);
  return parts.length ? `${parts.join("; ")}.` : "No e-mail address was available to add.";
}
