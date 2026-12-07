"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Send, Ban, Loader2, Copy, Check, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/crm/confirm-dialog";
import { safeActionMessage } from "@/lib/safe-action-message";
import { sendQuote, cancelQuote, replaceQuoteLink } from "@/server/actions/quotes";
import { NON_CANCELABLE_QUOTE_STATUSES } from "@/lib/quote-cancelability";
import { isQuoteSendable } from "@/lib/quote-send-rules";
import type { QuoteStatus } from "@/generated/prisma/client";
import type { RecipientOption } from "@/lib/customer-email-mask";

export function QuoteActions({
  quoteId,
  status,
  emails: plainEmails = [],
  recipients: recipientOptions,
  viewDealUrl,
  mayCancelSigned = false,
}: {
  quoteId: string;
  status: QuoteStatus;
  /** Whether this viewer may cancel a SIGNED quote (which cancels its booking). The server decides again. */
  mayCancelSigned?: boolean;
  /** Every email address on file for this quote's customer — Part 17-19. */
  emails?: string[];
  /** Customer-email privacy: the same list as opaque ids + the label the viewer may see (masked until revealed). Preferred over `emails`; the server resolves the ids. */
  recipients?: RecipientOption[];
  viewDealUrl: string;
}) {
  const options: RecipientOption[] = recipientOptions ?? plainEmails.map((a) => ({ id: a, display: a, address: a }));
  const emails = options.map((o) => o.id);
  const labelOf = (id: string) => options.find((o) => o.id === id)?.display ?? "recipient";
  const [isPending, startTransition] = useTransition();
  const [copied, setCopied] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedEmails, setSelectedEmails] = useState<Set<string>>(new Set(emails[0] ? [emails[0]] : []));
  const router = useRouter();

  function toggleRecipient(addr: string) {
    setSelectedEmails((prev) => {
      const next = new Set(prev);
      if (next.has(addr)) next.delete(addr);
      else next.add(addr);
      return next;
    });
  }

  // sendQuote's own side effects (freezing pricingSnapshot, setting
  // sentByAgentId once) are idempotent — safe to call once per selected
  // recipient rather than needing a new multi-recipient code path on the
  // server. Each call still validates its one address against the
  // contact's known emails server-side (never trusts the client).
  async function doSend(recipients: string[]) {
    const results = await Promise.all(recipients.map((r) => (recipientOptions ? sendQuote(quoteId, undefined, r) : sendQuote(quoteId, r))));
    const failed = results.filter((r) => !r.ok);
    if (failed.length === 0) {
      toast.success(recipients.length > 1 ? `Quote sent to both addresses` : `Quote sent to ${labelOf(recipients[0])}`);
      setPickerOpen(false);
      router.refresh();
    } else {
      toast.error(`Unable to send: ${failed[0].error}`);
    }
  }

  function handleSend() {
    if (emails.length === 0) {
      toast.error("This customer has no email address on file.");
      return;
    }
    if (emails.length > 1) {
      // Part 19 — never silently pick one when more than one exists; the
      // agent must explicitly confirm the intended recipient(s).
      setSelectedEmails(new Set(emails[0] ? [emails[0]] : []));
      setPickerOpen(true);
      return;
    }
    startTransition(async () => { await doSend(emails); });
  }

  // Runs from the confirmation dialog (pending state, double-click protection and the error message live there).
  async function handleCancel() {
    try {
      await cancelQuote(quoteId);
    } catch (err) {
      return { error: safeActionMessage(err, "Could not cancel the quote.") };
    }
    toast.success("Quote canceled");
    router.refresh();
  }
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [confirmReplaceOpen, setConfirmReplaceOpen] = useState(false);

  async function handleReplaceLink() {
    try {
      await replaceQuoteLink(quoteId);
    } catch (err) {
      return { error: safeActionMessage(err, "Could not replace the link.") };
    }
    toast.success("New quote link created. The old one no longer works.");
    router.refresh();
  }

  function copyLink() {
    navigator.clipboard.writeText(viewDealUrl);
    setCopied(true);
    toast.success("Secure quote link copied");
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" onClick={copyLink} className="gap-1.5">
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        Copy Quote Link
      </Button>
      <Button variant="outline" size="sm" onClick={() => setConfirmReplaceOpen(true)} disabled={isPending} className="gap-1.5">
        <RefreshCw className="h-3.5 w-3.5" /> Replace Link
      </Button>
      <ConfirmDialog
        open={confirmReplaceOpen}
        onOpenChange={setConfirmReplaceOpen}
        title="Replace the customer's link?"
        description="The link the customer has now stops working at once. Send the quote again, or copy the new link and pass it on."
        cancelLabel="Keep current link"
        confirmLabel="Replace link"
        onConfirm={handleReplaceLink}
      />
      {/* The same list the server enforces (lib/quote-send-rules.ts): a quote that was opened or viewed can still be resent; a signed, booked, charged, canceled or
          in-review quote cannot. Resending does not change the quote's status. */}
      {isQuoteSendable(status) && (
        <Button size="sm" onClick={handleSend} disabled={isPending} className="gap-1.5">
          {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          {status === "EXCHANGE_APPROVED" ? "Send Exchange Proposal" : status === "DRAFT" ? "Send Quote" : "Resend Quote"}
        </Button>
      )}
      {!NON_CANCELABLE_QUOTE_STATUSES.has(status) && (status !== "SIGNED" || mayCancelSigned) && (
        <Button variant="destructive" size="sm" onClick={() => setConfirmCancelOpen(true)} disabled={isPending} className="gap-1.5">
          <Ban className="h-3.5 w-3.5" /> Cancel Quote
        </Button>
      )}
      <ConfirmDialog
        open={confirmCancelOpen}
        onOpenChange={setConfirmCancelOpen}
        title="Cancel this quote?"
        description={status === "SIGNED" ? "This quote has been signed. The quote and its booking are both marked canceled; the signed form, passengers and payment records are kept. This cannot be undone." : "The quote is marked canceled and the customer can no longer accept it. This cannot be undone."}
        cancelLabel="Keep quote"
        confirmLabel="Cancel quote"
        onConfirm={handleCancel}
      />

      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Choose a recipient</DialogTitle>
            <DialogDescription>
              This customer has more than one email address on file. Select where to send this quote — or both.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">Send quote to</label>
            <div className="space-y-1 rounded-md border p-2">
              {options.map((o) => (
                <label key={o.id} className="flex items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-muted/50 cursor-pointer">
                  <Checkbox checked={selectedEmails.has(o.id)} onCheckedChange={() => toggleRecipient(o.id)} />
                  <span className="truncate">{o.display}</span>
                </label>
              ))}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setPickerOpen(false)} disabled={isPending}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (selectedEmails.size === 0) {
                  toast.error("Select at least one recipient");
                  return;
                }
                startTransition(async () => { await doSend([...selectedEmails]); });
              }}
              disabled={isPending}
              className="gap-1.5"
            >
              {isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {selectedEmails.size > 1 ? "Send to both" : `Send to ${labelOf([...selectedEmails][0])}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
