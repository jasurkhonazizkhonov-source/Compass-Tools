import type { QuoteStatus } from "@/generated/prisma/client";
import { isQuoteBookable } from "@/lib/exchange-proposal";

/**
 * Which flights the customer's FIRST quote page shows (the itinerary, the price and "View Deal"). The booking page after "View Deal" always shows the whole itinerary.
 *
 * While the quote can still be booked, the "bonus" flight (an extra leg included at no charge) is left out of the first page, exactly as the quote e-mail leaves it
 * out, and appears as "Bonus Flight" on the booking page. Once the quote is booked, or is in any state other than one the customer can still accept (a cancellation,
 * an exchange), the whole itinerary is shown. Nothing is removed from the quote.
 */
export function segmentsForQuotePage<T extends { isExtraLeg: boolean }>(segments: readonly T[], quote: { status: QuoteStatus; hasBooking: boolean }): T[] {
  const dealView = !quote.hasBooking && isQuoteBookable(quote.status);
  return dealView ? segments.filter((segment) => !segment.isExtraLeg) : [...segments];
}
