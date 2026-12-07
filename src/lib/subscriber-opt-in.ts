/**
 * "Add these e-mail addresses to the subscribers list" next to creating contacts or a lead by hand.
 *
 * Whether the box starts ticked is ONE decision, here. It was asked for ticked; adding people to a marketing list without their own request is a consent question the
 * business (and its adviser) has to answer for its own country and customers, so the default is a single constant, not scattered through the screens. Ticking or
 * unticking it never changes the contact or the lead, only whether the address is offered to the subscribers list.
 */
export const SUBSCRIBE_CHECKBOX_DEFAULT_CHECKED = true;

export const SUBSCRIBE_BULK_LABEL = "Add these email addresses to the subscribers list";
export const SUBSCRIBE_LEAD_LABEL = "Add this email address to the subscribers list";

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
