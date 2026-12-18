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
 * Older records with no recorded origin (LEGACY_UNVERIFIED) are NOT sent marketing e-mail by default: nobody is unsubscribed by that, they simply wait until a basis is recorded (a staff
 * member re-offers the address with the "agreed" box ticked, or the person signs up). The business may decide to keep sending to them; that decision, and whether it is lawful for its customers,
 * is its own, and is made by setting MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS=false explicitly.
 */
export function excludesUnverifiedSubscribers(env: Record<string, string | undefined> = process.env): boolean {
  return (env.MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS ?? "").trim().toLowerCase() !== "false";
}

export function marketableSubscriberWhere(companyId: string, env: Record<string, string | undefined> = process.env): Prisma.SubscriberWhereInput {
  const excludeUnverified = excludesUnverifiedSubscribers(env);
  return { companyId, status: "SUBSCRIBED", consentBasis: { in: excludeUnverified ? ["CUSTOMER_OPT_IN", "STAFF_ATTESTED"] : ["CUSTOMER_OPT_IN", "STAFF_ATTESTED", "LEGACY_UNVERIFIED"] } };
}

/** What happened to the addresses offered to the subscribers list. Counts only: no address is repeated back. */
export type SubscribeOutcome = {
  /** New subscribers created. */
  added: number;
  /** Already an active subscriber: counted and left as it was (only a missing record of agreement is completed, see qualified). */
  alreadySubscribed: number;
  /** Unsubscribed or suppressed earlier: left exactly as it was, never re-subscribed. */
  optedOut: number;
  /** Not usable as an address, or a second copy of one already counted. */
  skipped: number;
  /** Already subscribed with no recorded agreement; the staff member's tick recorded it (a subset of alreadySubscribed). */
  qualified?: number;
};

/** The sentence shown to the person who made the choice. Null when nothing was offered. */
export function describeSubscribeOutcome(outcome: SubscribeOutcome | null | undefined): string | null {
  if (!outcome) return null;
  const parts: string[] = [];
  if (outcome.added) parts.push(`${outcome.added} added to the subscribers list`);
  if (outcome.alreadySubscribed) parts.push(`${outcome.alreadySubscribed} already subscribed${outcome.qualified ? ` (${outcome.qualified} now recorded as agreed to marketing email)` : ""}`);
  if (outcome.optedOut) parts.push(`${outcome.optedOut} not added because ${outcome.optedOut === 1 ? "that address" : "those addresses"} unsubscribed or ${outcome.optedOut === 1 ? "is" : "are"} suppressed`);
  if (outcome.skipped) parts.push(`${outcome.skipped} skipped`);
  return parts.length ? `${parts.join("; ")}.` : "No e-mail address was available to add.";
}

export type SubscriberConsentBasisName = "CUSTOMER_OPT_IN" | "STAFF_ATTESTED" | "STAFF_ENTERED" | "LEGACY_UNVERIFIED";

/** What staff see in the Subscribers table about how an address arrived, and whether marketing e-mail is sent to it right now. */
export function describeSubscriberConsent(basis: SubscriberConsentBasisName, options: { excludeUnverified: boolean }): { label: string; receivesMarketing: boolean; note: string } {
  switch (basis) {
    case "CUSTOMER_OPT_IN":
      return { label: "Signed up", receivesMarketing: true, note: "The person signed up themselves." };
    case "STAFF_ATTESTED":
      return { label: "Staff recorded", receivesMarketing: true, note: "A staff member recorded that the person agreed to marketing e-mail." };
    case "STAFF_ENTERED":
      return { label: "No agreement recorded", receivesMarketing: false, note: "A staff member typed this address and did not record that the person agreed. No marketing e-mail is sent." };
    default:
      return options.excludeUnverified
        ? { label: "Origin unknown", receivesMarketing: false, note: "An older record whose origin was never recorded. No marketing e-mail is sent until an agreement is recorded." }
        : { label: "Origin unknown (still sent)", receivesMarketing: true, note: "An older record whose origin was never recorded. The business has chosen to keep sending to these (MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS=false)." };
  }
}
