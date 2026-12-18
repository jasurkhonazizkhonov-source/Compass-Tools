"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { formatCrmDateTime } from "@/lib/relative-time";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/crm/confirm-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StatusBadge } from "@/components/crm/status-badge";
import { PAYMENT_CHARGE_STATUS_META } from "@/lib/status-meta";
import { confirmPaymentReceived } from "@/server/actions/payment-methods";
import { formatMoney, isSupportedCurrency, type SupportedCurrency } from "@/lib/currency";
import type { PaymentChargeStatus } from "@/generated/prisma/client";
import { safeActionMessage } from "@/lib/safe-action-message";

type ChargeRow = {
  id: string;
  amount: number;
  currency: string;
  status: PaymentChargeStatus;
  referenceNote: string | null;
  errorMessage: string | null;
  createdAt: Date;
  initiatedBy: { fullName: string } | null;
};

/**
 * Manual payment confirmation — replaces the old Stripe-driven automatic
 * charge. An authorized agent attests they processed the card (revealed via
 * PaymentMethodCard) with the airline/supplier directly, then records the
 * outcome here so the existing BOOKED->CHARGED quote automation still fires.
 */
export function ChargeCustomerPanel({
  bookingId,
  paymentMethodId,
  defaultAmount,
  currency,
  canConfirm,
  charges,
}: {
  bookingId: string;
  paymentMethodId: string;
  defaultAmount: number;
  /** The booking's actual transaction currency — the new-charge amount
   * entered here is denominated in this, never assumed to be USD. */
  currency: SupportedCurrency;
  canConfirm: boolean;
  charges: ChargeRow[];
}) {
  const [amount, setAmount] = useState(defaultAmount.toFixed(2));
  const [status, setStatus] = useState<"SUCCEEDED" | "FAILED">("SUCCEEDED");
  const [referenceNote, setReferenceNote] = useState("");
  const [isPending, startTransition] = useTransition();
  // One id for what is in the form now: a repeated click or a retry of the same entry is recorded once. A changed entry, or the next one after a success, gets a new id.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [repeatWarning, setRepeatWarning] = useState<string | null>(null);
  const [overWarning, setOverWarning] = useState<{ message: string; confirmedRepeat: boolean } | null>(null);

  function changed<T>(set: (value: T) => void) {
    return (value: T) => {
      set(value);
      setRequestId(crypto.randomUUID());
    };
  }

  function recorded(outcome: PaymentChargeStatus, replayed: boolean) {
    toast.success(replayed ? "This payment was already recorded" : outcome === "SUCCEEDED" ? "Payment confirmed" : "Payment recorded as failed");
    setAmount(defaultAmount.toFixed(2));
    setReferenceNote("");
    setStatus("SUCCEEDED");
    setRequestId(crypto.randomUUID());
  }

  const entry = () => ({ bookingId, paymentMethodId, amount: Number(amount), status, referenceNote: referenceNote || undefined, requestId });

  // One entry point for the confirmations: the server answers with the first warning that applies, and each confirmation is passed back with the ones already given.
  async function recordWith(confirmed: { confirmRepeat?: boolean; confirmOverAllocation?: boolean }) {
    const result = await confirmPaymentReceived({ ...entry(), ...confirmed });
    if (!result.needsConfirmation) {
      recorded(result.status, result.replayed);
      return;
    }
    if (result.overAllocation) setOverWarning({ message: result.message, confirmedRepeat: !!confirmed.confirmRepeat });
    else setRepeatWarning(result.message);
  }
  const recordSecondCharge = () => recordWith({ confirmRepeat: true });
  const recordOverAllocation = () => recordWith({ confirmRepeat: overWarning?.confirmedRepeat || undefined, confirmOverAllocation: true });

  function submit() {
    const parsedAmount = Number(amount);
    if (!parsedAmount || parsedAmount <= 0) {
      toast.error("Enter a valid amount");
      return;
    }
    startTransition(async () => {
      try {
        const result = await confirmPaymentReceived(entry());
        if (result.needsConfirmation) {
          if (result.overAllocation) setOverWarning({ message: result.message, confirmedRepeat: false });
          else setRepeatWarning(result.message);
          return;
        }
        recorded(result.status, result.replayed);
      } catch (err) {
        toast.error(safeActionMessage(err, "Unable to record payment"));
      }
    });
  }

  return (
    <div className="space-y-4">
      {canConfirm && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1.5 min-w-[9rem] flex-1 basis-40">
              <Label className="text-xs">Amount ({currency})</Label>
              <Input aria-label="Amount" type="number" min={0.01} step="0.01" value={amount} onChange={(e) => changed(setAmount)(e.target.value)} placeholder="0.00" />
            </div>
            <div className="space-y-1.5 min-w-[9rem] flex-1 basis-36 sm:w-40 sm:flex-none">
              <Label className="text-xs">Outcome</Label>
              <Select value={status} onValueChange={(v) => changed(setStatus)(v as "SUCCEEDED" | "FAILED")}>
                <SelectTrigger aria-label="Payment outcome"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="SUCCEEDED">Succeeded</SelectItem>
                  <SelectItem value="FAILED">Failed</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button onClick={submit} disabled={isPending} className="gap-1.5 w-full sm:w-auto sm:shrink-0">
              {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              Record Payment
            </Button>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Reference Note (optional)</Label>
            <Textarea aria-label="Reference note" value={referenceNote} onChange={(e) => changed(setReferenceNote)(e.target.value)} placeholder="e.g. Payment taken via airline direct billing, confirmation #12345" rows={2} />
          </div>
        </div>
      )}

      <ConfirmDialog
        open={repeatWarning !== null}
        onOpenChange={(open) => !open && setRepeatWarning(null)}
        title="Record a second identical payment?"
        description={repeatWarning ?? ""}
        confirmLabel="Record second payment"
        onConfirm={recordSecondCharge}
      />

      <ConfirmDialog
        open={overWarning !== null}
        onOpenChange={(open) => !open && setOverWarning(null)}
        title="This payment goes past the card's allocation"
        description={overWarning?.message ?? ""}
        cancelLabel="Go back"
        confirmLabel="Record anyway"
        onConfirm={recordOverAllocation}
      />

      {charges.length > 0 ? (
        <div className="space-y-2">
          {charges.map((c) => {
            const meta = PAYMENT_CHARGE_STATUS_META[c.status];
            return (
              <div key={c.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <div>
                  <p className="font-medium">{formatMoney(Number(c.amount), isSupportedCurrency(c.currency.toUpperCase()) ? (c.currency.toUpperCase() as SupportedCurrency) : currency)}</p>
                  <p className="text-xs text-muted-foreground">
                    {c.referenceNote ?? "Manual payment confirmation"} · {c.initiatedBy?.fullName ?? "System"} · {formatCrmDateTime(c.createdAt)}
                  </p>
                  {c.errorMessage && <p className="text-xs text-destructive mt-0.5">{c.errorMessage}</p>}
                </div>
                <StatusBadge label={meta.label} tone={meta.tone} />
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No payments recorded yet.</p>
      )}
    </div>
  );
}
