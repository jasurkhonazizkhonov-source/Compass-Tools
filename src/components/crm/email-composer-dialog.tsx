"use client";

import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Mail, Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { sendLeadEmail } from "@/server/actions/leads";
import { sendContactEmail } from "@/server/actions/contacts";
import { respondToUnsubscribedSubscriber } from "@/server/actions/subscribers";
import type { RecipientOption } from "@/lib/customer-email-mask";
import { COMPOSER_CONTEXT, COMPOSER_DIALOG, COMPOSER_FIELDS, COMPOSER_FOOTER, COMPOSER_RECIPIENTS, COMPOSER_TITLE, COMPOSER_FIXED_FIELD, COMPOSER_MESSAGE, COMPOSER_MESSAGE_FIELD } from "@/components/crm/composer-layout";
import { isStaleDeploymentError, markAppStale } from "@/lib/stale-app";
import { composerProblem, EMAIL_SUBJECT_LIMIT } from "@/lib/email-composer";
import { safeActionMessage } from "@/lib/safe-action-message";

/**
 * Part 2's original Leads-page Email button, generalized (Pass 6) so the
 * Contact detail page's own Email button — next to CallButton, the same
 * way Lead's already is — can reuse the exact same composer UI and the
 * exact same underlying send path (sendCrmEmail — see that module) rather
 * than a second, parallel implementation. Which server action gets called
 * is the only thing that differs between the two callers; everything else
 * (recipient selection, validation, loading/success/error states) is
 * identical. Moved out of components/leads/ to components/crm/ since it's
 * no longer Lead-specific, matching CallButton's own location.
 *
 * Mirrors CallButton's own precedent of simply not rendering when there's
 * no contact info to act on, so a lead/contact with no email on file never
 * shows a dead-end button.
 */
export function EmailComposerButton({
  leadId,
  contactId,
  subscriberId,
  defaultSubject = "",
  triggerLabel,
  context,
  emails,
  recipients,
  contactName,
  size = "icon-sm",
}: {
  /** Exactly one of leadId/contactId is expected — whichever the caller
   * actually has. Both present is not a supported case; pick the one that
   * matches which detail page this is rendered on. */
  leadId?: string;
  contactId?: string;
  /** Subscriptions → Respond: answer a customer who unsubscribed. Same composer and the same
   * one-to-one send core; the marketing subscription is never touched by it. */
  subscriberId?: string;
  /** Pre-filled subject (editable). */
  defaultSubject?: string;
  /** When set, the trigger is a labelled button (e.g. "Respond") instead of the icon button. */
  triggerLabel?: string;
  /** Read-only context shown to the sender while composing (never copied into the message). */
  context?: React.ReactNode;
  /** Every email address on file for this lead's/contact's own record,
   * primary first — when there's more than one, the agent explicitly picks
   * which to send to (or several) rather than silently defaulting. Always
   * re-verified server-side against the real Contact record before
   * sending — this list existing client-side is a UI convenience only,
   * never itself trusted as authorization. */
  emails?: string[];
  /** Customer-email privacy: the recipients of a lead's/contact's own customer, as opaque ids + the label the viewer may see. When given, the browser never needs
   * (and a restricted viewer never receives) the address - the server looks it up from the id at send time. `emails` is the plain-address form, kept for the
   * subscriber reply path. */
  recipients?: RecipientOption[];
  contactName: string;
  size?: "icon-sm" | "icon";
}) {
  const options: RecipientOption[] = recipients ?? (emails ?? []).map((a) => ({ id: a, display: a, address: a }));
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set(options[0] ? [options[0].id] : []));
  const [isPending, startTransition] = useTransition();
  /** Prefix for the ids that connect each visible label to its field. */
  const fieldId = useId();

  if (options.length === 0) return null;

  function reset() {
    setSubject(defaultSubject);
    setBody("");
    setSelected(new Set(options[0] ? [options[0].id] : []));
  }

  function toggleRecipient(addr: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(addr)) next.delete(addr);
      else next.add(addr);
      return next;
    });
  }

  function send() {
    const problem = composerProblem(subject, body);
    if (problem) {
      toast.error(problem);
      return;
    }
    if (selected.size === 0) {
      toast.error("Select at least one recipient");
      return;
    }
    startTransition(async () => {
      try {
        const common = { subject: subject.trim(), body: body.trim() };
        // Lead/contact sends name the recipients by id (the server resolves the addresses); the subscriber reply never carries a recipient at all.
        const payload = recipients ? { ...common, recipientIds: [...selected] } : { ...common, to: [...selected].join(", ") };
        // All three return (rather than throw) a refusal the sender can act on, since a thrown message is hidden in production.
        const answer = leadId
          ? await sendLeadEmail(leadId, payload)
          : contactId
            ? await sendContactEmail(contactId, payload)
            : subscriberId
              ? await respondToUnsubscribedSubscriber(subscriberId, { subject: payload.subject, body: payload.body })
              : { ok: false as const, error: "No lead or contact to send this email against" };
        if (!answer.ok) {
          toast.error(answer.error); // the dialog and the text stay
          return;
        }
        toast.success(selected.size > 1 ? "Email sent to both addresses" : "Email sent");
        setOpen(false);
        reset();
      } catch (err) {
        // A tab left open across a deployment cannot send: say so and keep the dialog, with the text, open so it can be copied.
        if (isStaleDeploymentError(err)) {
          markAppStale();
          toast.error("The email was not sent because Compass Tools has been updated. Copy your message, then reload this tab.");
          return;
        }
        toast.error(safeActionMessage(err, "Failed to send email"));
      }
    });
  }

  return (
    <>
      <Button
        variant="outline"
        size={triggerLabel ? "sm" : size}
        className={triggerLabel ? "gap-1.5" : undefined}
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setOpen(true);
        }}
        aria-label={triggerLabel ? `${triggerLabel} ${contactName}` : `Email ${contactName}`}
        title={triggerLabel ? `${triggerLabel} ${contactName}` : `Email ${contactName}`}
      >
        <Mail className="h-3.5 w-3.5" />
        {triggerLabel}
      </Button>

      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
        <DialogContent className={COMPOSER_DIALOG}>
          <DialogHeader>
            <DialogTitle className={COMPOSER_TITLE}>{subscriberId ? `Respond to ${contactName}` : `Email ${contactName}`}</DialogTitle>
            <DialogDescription>Sent from your connected Gmail account.</DialogDescription>
          </DialogHeader>
          <div className={COMPOSER_FIELDS} data-slot="composer-fields">
            {context && (
              // Focusable because it can scroll: the keyboard must be able to reach all of it.
              <div role="region" aria-label="Background for this reply" tabIndex={0} className={COMPOSER_CONTEXT}>
                {context}
              </div>
            )}
            <div className={COMPOSER_FIXED_FIELD}>
              <Label id={`${fieldId}-to-label`} htmlFor={options.length > 1 ? undefined : `${fieldId}-to`}>To</Label>
              {options.length > 1 ? (
                <div role="group" aria-labelledby={`${fieldId}-to-label`} className={COMPOSER_RECIPIENTS}>
                  {options.map((o) => (
                    <label key={o.id} className="flex items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-muted/50 cursor-pointer">
                      <Checkbox checked={selected.has(o.id)} onCheckedChange={() => toggleRecipient(o.id)} />
                      <span className="truncate">{o.display}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <Input id={`${fieldId}-to`} value={options[0].display} disabled />
              )}
            </div>
            <div className={COMPOSER_FIXED_FIELD}>
              <Label htmlFor={`${fieldId}-subject`}>Subject *</Label>
              <Input id={`${fieldId}-subject`} aria-required value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" maxLength={EMAIL_SUBJECT_LIMIT} disabled={isPending} autoFocus />
            </div>
            <div className={COMPOSER_MESSAGE_FIELD}>
              <Label htmlFor={`${fieldId}-message`}>Message *</Label>
              <Textarea id={`${fieldId}-message`} aria-required className={COMPOSER_MESSAGE} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write your message..." rows={8} disabled={isPending} />
            </div>
          </div>
          <DialogFooter className={COMPOSER_FOOTER}>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={isPending}>
              Cancel
            </Button>
            <Button onClick={send} disabled={isPending} className="gap-1.5">
              {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              Send
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
