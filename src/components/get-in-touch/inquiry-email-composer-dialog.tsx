"use client";

import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Mail, Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { sendInquiryEmail } from "@/server/actions/contact-inquiries";
import type { InquirySource } from "@/generated/prisma/client";
import { COMPOSER_DIALOG, COMPOSER_FIELDS, COMPOSER_FOOTER, COMPOSER_FIXED_FIELD, COMPOSER_MESSAGE, COMPOSER_MESSAGE_FIELD, COMPOSER_TITLE } from "@/components/crm/composer-layout";
import { isStaleDeploymentError, markAppStale } from "@/lib/stale-app";
import { composerProblem, EMAIL_SUBJECT_LIMIT } from "@/lib/email-composer";
import { safeActionMessage } from "@/lib/safe-action-message";

/**
 * Item 9 — the Get in Touch detail page's Email button, replacing the old
 * plain `mailto:` link with an internal CRM composer sent through the
 * admin's own connected Gmail (see sendInquiryEmail) — modeled directly on
 * the Leads page's own EmailComposerButton (email-composer-dialog.tsx),
 * simplified since a ContactInquiry has exactly one email address: the
 * recipient is always shown as a disabled, non-editable field (never a
 * free-text/editable "To"), and the actual send is re-derived server-side
 * from the inquiry row regardless of what this component displays — so
 * this dialog can never be used to send to a different inquiry's address.
 */
export function InquiryEmailComposerButton({
  inquiryId,
  source,
  email,
  contactName,
}: {
  inquiryId: string;
  source: InquirySource;
  email: string;
  contactName: string;
}) {
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [isPending, startTransition] = useTransition();
  /** Prefix for the ids that connect each visible label to its field. */
  const fieldId = useId();

  function reset() {
    setSubject("");
    setBody("");
  }

  function send() {
    const problem = composerProblem(subject, body);
    if (problem) {
      toast.error(problem);
      return;
    }
    startTransition(async () => {
      try {
        const answer = await sendInquiryEmail(inquiryId, { subject: subject.trim(), body: body.trim() }, source);
        if (!answer.ok) {
          toast.error(answer.error); // the dialog and the text stay
          return;
        }
        toast.success("Email sent");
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
      <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setOpen(true)}>
        <Mail className="h-3.5 w-3.5" /> Email
      </Button>

      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
        <DialogContent className={COMPOSER_DIALOG}>
          <DialogHeader>
            <DialogTitle className={COMPOSER_TITLE}>Email {contactName}</DialogTitle>
            <DialogDescription>Sent from your connected Gmail account.</DialogDescription>
          </DialogHeader>
          <div className={COMPOSER_FIELDS} data-slot="composer-fields">
            <div className={COMPOSER_FIXED_FIELD}>
              <Label htmlFor={`${fieldId}-to`}>To</Label>
              <Input id={`${fieldId}-to`} value={email} disabled />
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
