import { signedAmountText, type SignedAmountInput } from "@/lib/signed-amount";

/** A signed amount in the quote's currency with, for a non-USD quote, the USD equivalent beneath it. */
export function SignedAmount({ amount, className }: { amount: SignedAmountInput; className?: string }) {
  const text = signedAmountText(amount);
  return (
    <span className={className}>
      <span className="tabular-nums">{text.primary}</span>
      {text.usdEquivalent && (
        <span className="block text-[11px] text-muted-foreground tabular-nums" data-testid="usd-equivalent">
          {text.usdEquivalent}
        </span>
      )}
    </span>
  );
}
