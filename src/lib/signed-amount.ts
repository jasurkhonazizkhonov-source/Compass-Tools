// How a SIGNED quote's money is written in the CRM: the amount the customer signed, in the quote's own currency, and - only for a non-USD quote - its USD
// equivalent. Both figures are the ones STORED at signing (the booking's total in the customer currency; the quote's USD ledger total, written in the same
// transaction with the quote's frozen rate). Nothing is converted again here, so a later change of any rate can never move an old booking.
import { formatMoney, isSupportedCurrency } from "@/lib/currency";

export type SignedAmountInput = {
  currency: string;
  /** Booking.totalAmount (or another signed amount) in the quote's currency. */
  signed: number | string | { toString(): string };
  /** The same amount in the stored USD ledger (Quote.total / Quote.gratuity). */
  usd: number | string | { toString(): string };
};

export type SignedAmountText = {
  /** "A$1,520.00" (or "$1,000.00" for a USD quote). */
  primary: string;
  /** "USD $1,000.00"; null for a USD quote, which is never shown twice. */
  usdEquivalent: string | null;
};

export function signedAmountText(input: SignedAmountInput): SignedAmountText {
  const usd = Number(input.usd.toString());
  const signed = Number(input.signed.toString());
  if (input.currency === "USD" || !isSupportedCurrency(input.currency)) return { primary: formatMoney(signed, "USD"), usdEquivalent: null };
  return { primary: formatMoney(signed, input.currency), usdEquivalent: `USD ${formatMoney(usd, "USD")}` };
}

/** "1 USD = 1.5200 AUD, fixed when the quote was sent"; null for a USD quote or when no rate is stored. */
export function frozenRateText(currency: string, exchangeRate: number | string | { toString(): string } | null | undefined): string | null {
  if (currency === "USD" || exchangeRate === null || exchangeRate === undefined) return null;
  const rate = Number(exchangeRate.toString());
  return Number.isFinite(rate) && rate > 0 ? `1 USD = ${rate.toFixed(4)} ${currency}, fixed when the quote was sent` : null;
}
