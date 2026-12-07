"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getCurrentAccount } from "@/lib/dev-session";
import { canManageAccounts } from "@/lib/permissions";
import { getGmailConnectionState } from "@/server/queries/gmail-connection";
import { getCompanyForAccountId } from "@/server/queries/company";
import { sendEmail } from "@/server/email/service";
import { buildSequenceEmail } from "@/server/email/templates";
import type { InquirySource, InquiryStatus } from "@/generated/prisma/client";
import { INQUIRY_SOURCE_META } from "@/lib/inquiry-source";
import type { EmailSendAnswer } from "@/lib/email-composer";
import { checkAccountRateLimit, describeWait, RATE_LIMITS } from "@/server/security/rate-limit";
import { optionalIdArgs, requireIdArgs, requireTextArgs } from "@/server/action-args";

/** Admin-only, same assertAdmin() pattern as accounts.ts — Get in Touch is
 * explicitly admin-only per Part 9's spec (unlike most CRM resources, no
 * other role has any access to it at all). */
async function assertAdmin() {
  const current = await getCurrentAccount();
  if (!canManageAccounts(current?.role)) {
    throw new Error("Only Admins can access Get in Touch");
  }
  return current!;
}

const SOURCE_VALUES = ["BUSINESS_FLIGHTS_WEBSITE", "CRM_WEBSITE"] as const;

// Every mutation names the inbox it is being performed FROM, and the target
// row must belong to that inbox: an id from the other system is "not found",
// so a status change, assignment, note, email or delete issued from one
// section can never touch a record of the other.
async function assertInquiryAccess(companyId: string, inquiryId: string, source: InquirySource) {
  z.enum(SOURCE_VALUES).parse(source);
  const inquiry = await prisma.contactInquiry.findFirst({ where: { id: inquiryId, companyId, source }, select: { id: true } });
  if (!inquiry) throw new Error("Inquiry not found");
}

function revalidateInquiry(source: InquirySource, inquiryId?: string) {
  const base = INQUIRY_SOURCE_META[source].basePath;
  revalidatePath(base);
  if (inquiryId) revalidatePath(`${base}/${inquiryId}`);
}

export async function markInquiryRead(inquiryId: string, source: InquirySource) {
  requireIdArgs(inquiryId);
  const admin = await assertAdmin();
  await assertInquiryAccess(admin.companyId, inquiryId, source);
  await prisma.contactInquiry.updateMany({
    where: { id: inquiryId, source, readAt: null },
    data: { readAt: new Date() },
  });
  revalidateInquiry(source, inquiryId);
}

const STATUS_VALUES = ["NEW", "IN_PROGRESS", "REPLIED", "RESOLVED", "CLOSED"] as const;

export async function updateInquiryStatus(inquiryId: string, status: InquiryStatus, source: InquirySource) {
  requireIdArgs(inquiryId);
  const admin = await assertAdmin();
  z.enum(STATUS_VALUES).parse(status);
  await assertInquiryAccess(admin.companyId, inquiryId, source);
  await prisma.contactInquiry.update({ where: { id: inquiryId }, data: { status } });
  revalidateInquiry(source, inquiryId);
}

export async function assignInquiry(inquiryId: string, assignedAdminId: string | null, source: InquirySource) {
  requireIdArgs(inquiryId);
  optionalIdArgs(assignedAdminId);
  const admin = await assertAdmin();
  await assertInquiryAccess(admin.companyId, inquiryId, source);
  if (assignedAdminId) {
    const target = await prisma.account.findFirst({ where: { id: assignedAdminId, companyId: admin.companyId, role: "ADMIN", status: "ACTIVE" }, select: { id: true } });
    if (!target) throw new Error("Assignee must be an active Admin in your own company");
  }
  await prisma.contactInquiry.update({ where: { id: inquiryId }, data: { assignedAdminId } });
  revalidateInquiry(source, inquiryId);
}

export async function addInquiryNote(inquiryId: string, body: string, source: InquirySource) {
  requireIdArgs(inquiryId);
  requireTextArgs(body);
  const admin = await assertAdmin();
  const trimmed = body.trim();
  if (!trimmed) throw new Error("Note cannot be empty");
  await assertInquiryAccess(admin.companyId, inquiryId, source);
  await prisma.inquiryNote.create({ data: { inquiryId, authorId: admin.id, body: trimmed } });
  revalidateInquiry(source, inquiryId);
}

const inquiryEmailSchema = z.object({
  subject: z.string().min(1).max(300),
  body: z.string().min(1).max(20000),
});

/**
 * Item 9 — the Get in Touch detail page's internal email composer,
 * replacing the old plain `mailto:` Email button. Reuses buildSequenceEmail
 * exactly like sendLeadEmail (leads.ts) does — same plain-text-body-to-HTML
 * rendering, same "sender is always the acting admin's own connected
 * Gmail, no fallback" behavior, same EmailLog/error-handling shape.
 *
 * Pass 15 correction — this comment previously claimed sendLeadEmail's `to`
 * param was only syntactically validated and not cross-checked against the
 * lead's own contact email, calling it "a related, pre-existing gap, out of
 * scope." Re-verified against the current code: that gap no longer exists —
 * sendLeadEmail (leads.ts) already derives `allowedRecipients` from the
 * lead's own `contact.primaryEmail`/`contact.emails` and passes it into
 * sendCrmEmail, which throws RecipientNotAllowedError before any Gmail call
 * if `to` contains anything outside that set (see crm-email.ts's own header
 * comment for the original Pass 6 fix). This function stays marginally
 * stricter still — the recipient is never taken from client input at all,
 * always re-read from the inquiry row itself — but both paths are equally
 * safe against sending to an attacker-controlled address today.
 */
export async function sendInquiryEmail(inquiryId: string, input: z.infer<typeof inquiryEmailSchema>, source: InquirySource): Promise<EmailSendAnswer> {
  requireIdArgs(inquiryId);
  const admin = await assertAdmin();
  const data = inquiryEmailSchema.parse(input);
  z.enum(SOURCE_VALUES).parse(source);
  const limit = await checkAccountRateLimit(admin.id, "STAFF_EMAIL_SEND", RATE_LIMITS.STAFF_EMAIL_SEND);
  if (!limit.allowed) return { ok: false, error: `Too many emails sent in a short time. Please try again in ${describeWait(limit.retryAfterSeconds)}.` };

  const inquiry = await prisma.contactInquiry.findFirst({
    where: { id: inquiryId, companyId: admin.companyId, source },
    select: { id: true, firstName: true, lastName: true, email: true },
  });
  if (!inquiry) throw new Error("Inquiry not found");

  const gmailStatus = await getGmailConnectionState(admin.id);
  if (gmailStatus === "REVOKED") {
    return { ok: false, error: "Your Gmail connection needs to be reconnected before you can send email. Go to your account menu to reconnect." };
  }
  if (gmailStatus !== "CONNECTED") {
    return { ok: false, error: "Connect your Gmail account before sending email. Go to your account menu to connect Gmail." };
  }

  const company = await getCompanyForAccountId(admin.id);
  const { subject, html } = buildSequenceEmail({
    subject: data.subject,
    bodyText: data.body,
    agent: { fullName: admin.fullName, email: admin.email, phone: admin.phone },
    company,
  });

  const result = await sendEmail({
    accountId: admin.id,
    to: inquiry.email,
    subject,
    html,
    senderName: admin.fullName,
    replyTo: admin.email,
  });

  await prisma.emailLog.create({
    data: {
      type: "INQUIRY_EMAIL",
      subject,
      fromEmail: admin.email,
      toEmail: inquiry.email,
      status: result.ok ? "SENT" : "FAILED",
      errorMessage: result.ok ? undefined : result.error,
      messageId: result.ok ? result.messageId : undefined,
      contactInquiryId: inquiryId,
    },
  });

  if (!result.ok) {
    return { ok: false, error: result.error || "Failed to send email" };
  }

  revalidateInquiry(source, inquiryId);
  return { ok: true as const };
}

/** Part 3 — Admin-only permanent deletion, same assertAdmin()/
 * assertInquiryAccess() company-scoped guard as every other action in this
 * file. Cascades to the inquiry's own InquiryNote rows and any
 * Notification pointing at it (schema onDelete: Cascade). */
export async function deleteInquiry(inquiryId: string, source: InquirySource) {
  requireIdArgs(inquiryId);
  const admin = await assertAdmin();
  await assertInquiryAccess(admin.companyId, inquiryId, source);
  await prisma.contactInquiry.delete({ where: { id: inquiryId } });
  revalidateInquiry(source);
}
