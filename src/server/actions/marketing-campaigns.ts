"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { doNotEmail } from "@/server/sequence-recipients";
import { getCurrentAccount } from "@/lib/dev-session";
import { canViewSubscriptions } from "@/lib/permissions";
import { sendEmail } from "@/server/email/service";
import { buildMarketingCampaignEmail } from "@/server/email/templates";
import { sanitizeCampaignHtml } from "@/server/email/sanitize-campaign-html";
import { getCompanyForAccountId } from "@/server/queries/company";
import { resolveBaseUrl } from "@/lib/company-config";
import { firstUnfilledPlaceholder } from "@/lib/campaign-starters";
import { requireIdArgs } from "@/server/action-args";
import { checkAccountRateLimit, describeWait, RATE_LIMITS } from "@/server/security/rate-limit";
import { claimManualRecipient, manualSendBlock, withManualBatchLease } from "@/server/marketing/manual-batch";
import { marketableSubscriberWhere } from "@/lib/subscriber-opt-in";
import { duplicateAddressSubscriberIds } from "@/server/marketing/duplicate-addresses";

/** Admin or Marketing Agent — the two roles Part 11 grants Subscriptions
 * access to. Every action below re-asserts this independently of the page
 * link being hidden for every other role. */
async function assertMarketingAccess() {
  const current = await getCurrentAccount();
  if (!canViewSubscriptions(current?.role)) {
    throw new Error("You are not authorized to manage marketing campaigns");
  }
  return current!;
}

async function assertCampaignAccess(companyId: string, campaignId: string) {
  const campaign = await prisma.marketingCampaign.findFirst({ where: { id: campaignId, companyId } });
  if (!campaign) throw new Error("Campaign not found");
  return campaign;
}

const campaignSchema = z.object({
  name: z.string().min(1).max(200),
  subject: z.string().min(1).max(300),
  htmlContent: z.string().min(1),
});

export async function createMarketingCampaign(input: z.infer<typeof campaignSchema>) {
  const admin = await assertMarketingAccess();
  const parsed = campaignSchema.parse(input);
  // Server-side trust boundary: what is stored is already cleaned (see sanitize-campaign-html.ts). Previewing and sending clean again, so a record
  // saved before this existed is protected too, without being rewritten.
  const data = { ...parsed, htmlContent: sanitizeCampaignHtml(parsed.htmlContent) };
  if (!data.htmlContent.trim()) throw new Error("The campaign content is empty once unsupported markup is removed");
  const campaign = await prisma.marketingCampaign.create({
    data: { ...data, companyId: admin.companyId, createdById: admin.id },
  });
  revalidatePath("/subscriptions");
  return { campaignId: campaign.id };
}

export async function updateMarketingCampaign(campaignId: string, input: z.infer<typeof campaignSchema>) {
  requireIdArgs(campaignId);
  const admin = await assertMarketingAccess();
  const parsed = campaignSchema.parse(input);
  const data = { ...parsed, htmlContent: sanitizeCampaignHtml(parsed.htmlContent) };
  if (!data.htmlContent.trim()) throw new Error("The campaign content is empty once unsupported markup is removed");
  const campaign = await assertCampaignAccess(admin.companyId, campaignId);
  if (campaign.status !== "DRAFT") {
    throw new Error("Only draft campaigns can be edited");
  }
  await prisma.marketingCampaign.update({ where: { id: campaignId }, data });
  revalidatePath("/subscriptions");
  revalidatePath(`/subscriptions/campaigns/${campaignId}`);
}

/**
 * The preview the campaign editor shows. The browser never renders the author's raw HTML: it asks the server for the cleaned version (the same
 * sanitizer the stored copy and the sent email go through) and shows that inside a sandboxed iframe. Admin / Marketing Agent only, like every action here.
 */
export async function previewCampaignHtml(html: string): Promise<{ html: string }> {
  await assertMarketingAccess();
  if (typeof html !== "string") return { html: "" };
  return { html: sanitizeCampaignHtml(html) };
}

export async function deleteMarketingCampaign(campaignId: string) {
  requireIdArgs(campaignId);
  const admin = await assertMarketingAccess();
  const campaign = await assertCampaignAccess(admin.companyId, campaignId);
  if (campaign.status !== "DRAFT") {
    throw new Error("Only draft campaigns can be deleted");
  }
  await prisma.marketingCampaign.delete({ where: { id: campaignId } });
  revalidatePath("/subscriptions");
}

/** Sends a one-off preview to the sending admin's own email address —
 * never touches campaign status/recipientCount/sends, so it can be used
 * freely while iterating on a draft. */
export async function sendTestMarketingCampaign(campaignId: string) {
  requireIdArgs(campaignId);
  const admin = await assertMarketingAccess();
  const campaign = await assertCampaignAccess(admin.companyId, campaignId);
  const limit = await checkAccountRateLimit(admin.id, "STAFF_EMAIL_SEND", RATE_LIMITS.STAFF_EMAIL_SEND);
  if (!limit.allowed) throw new Error(`Too many emails sent in a short time. Please try again in ${describeWait(limit.retryAfterSeconds)}.`);
  const company = await getCompanyForAccountId(admin.id);
  const { subject, html } = buildMarketingCampaignEmail({
    subject: `[TEST] ${campaign.subject}`,
    htmlContent: campaign.htmlContent,
    unsubscribeUrl: `${resolveBaseUrl()}/api/public/unsubscribe?token=test`,
    company,
  });
  const result = await sendEmail({ accountId: admin.id, to: admin.email, subject, html, senderName: admin.fullName });
  if (!result.ok) throw new Error(result.error);
  return { ok: true as const };
}

// Pass 16 §7 — replaces the old MAX_RECIPIENTS_PER_SEND=400 hard cap, which
// silently left every subscriber past #400 permanently unsent (a campaign
// landed in the terminal SENT status regardless). Gmail's per-account daily
// sending cap (~500/day for a standard account) is a REAL external
// constraint this app has no control over — there is no bulk-marketing-ESP
// integration (SendGrid/SES/Resend), and adding one would be a genuinely
// new architectural system, out of scope for this fix. What was actually
// fixable is the application-side limitation: a single request sequentially
// emailing everyone in one shot. This batch size keeps each invocation
// comfortably fast and well under the daily cap; sendMarketingCampaign is
// now safely re-invokable (the UI's "Continue Sending" affordance, or the
// same click retried) to work through the rest — see this function's own
// doc comment for the full mechanism. A company whose subscriber count
// alone exceeds the ~500/day Gmail cap still needs multiple days' worth of
// "Continue Sending" clicks — that real provider limit isn't something any
// application architecture can remove, only work within; no automatic
// multi-day scheduler was built this pass (see the Pass 16 report's
// Remaining Limitations for why, and Sequences' own /api/cron/sequences
// for the shape such a scheduler would take if ever added).
const MAX_RECIPIENTS_PER_BATCH = 100;

/**
 * Sends the campaign's next batch of up to MAX_RECIPIENTS_PER_BATCH
 * currently-SUBSCRIBED subscribers who don't yet have a SENT record for
 * this campaign, via the calling admin's own connected Gmail. Writes an
 * EmailLog + upserted MarketingCampaignSend row per recipient (upsert, not
 * create — a previously-FAILED recipient is retried and their existing row
 * updated in place, never duplicated; the DB's own
 * @@unique([campaignId, subscriberId]) constraint is the real backstop
 * against two concurrent invocations both emailing the same subscriber).
 *
 * Batched and resumable: a DRAFT campaign is atomically claimed into
 * SENDING exactly once (unchanged race protection); a campaign already in
 * SENDING is safely re-entered by calling this again — each call processes
 * one more batch. Only transitions to the terminal SENT status once a
 * fresh count finds zero SUBSCRIBED subscribers still missing a SENT row —
 * a genuinely complete send, never a silently-truncated one. `done: false`
 * in the return value tells the UI another "Continue Sending" is needed.
 */
export async function sendMarketingCampaign(campaignId: string) {
  requireIdArgs(campaignId);
  const admin = await assertMarketingAccess();
  const campaign = await assertCampaignAccess(admin.companyId, campaignId);

  if (campaign.status === "SENT") {
    throw new Error("This campaign has already been sent.");
  }
  // A campaign handed to the background delivery worker (queued, scheduled, paused, cancelled or being sent by it) is controlled only from the delivery controls;
  // this older manual batch path must never run beside it.
  if (campaign.queuedAt || campaign.status === "QUEUED" || campaign.status === "SCHEDULED" || campaign.status === "PAUSED" || campaign.status === "CANCELLED") {
    throw new Error("This campaign is managed by background delivery. Use Pause, Resume or Cancel on the campaign page.");
  }

  // A recipient skipped as unsubscribed or suppressed for THIS campaign is settled, like one already sent.
  const stillNeedsAttempt = { ...marketableSubscriberWhere(admin.companyId), id: { notIn: await duplicateAddressSubscriberIds(admin.companyId) }, sends: { none: { campaignId, status: { in: ["SENT", "SKIPPED_UNSUBSCRIBED", "SKIPPED_SUPPRESSED"] satisfies Array<"SENT" | "SKIPPED_UNSUBSCRIBED" | "SKIPPED_SUPPRESSED"> } } } };
  const nothingSent = async (reason: { dailyLimitReached?: boolean; paceLimitReached?: boolean; busy?: boolean }) => ({
    sent: 0, failed: 0, skipped: 0, remaining: await prisma.subscriber.count({ where: stillNeedsAttempt }), done: false, dailyLimitReached: false, paceLimitReached: false, busy: false, ...reason,
  });

  // One batch per sending mailbox at a time (two tabs or two clicks cannot each use the same allowance).
  const run = await withManualBatchLease(admin.id, async () => {
  // The mailbox's limits apply to this manual path too (shared with background campaigns and sequences). Looked at before anything is claimed, so a draft stays a draft;
  // each recipient is then claimed only if there is still capacity.
  const blocked = await manualSendBlock(prisma, admin, new Date());
  if (blocked) return nothingSent({ dailyLimitReached: blocked === "day", paceLimitReached: blocked === "minute" });

  if (campaign.status === "DRAFT") {
    // A starter's [[placeholder]] left in the subject or body must never reach
    // subscribers. Checked before anything is claimed or sent.
    const unfilled = firstUnfilledPlaceholder(campaign.subject, campaign.htmlContent);
    if (unfilled) {
      throw new Error(`Complete the [[${unfilled}]] placeholder before sending this campaign.`);
    }

    // Checked BEFORE claiming DRAFT->SENDING, deliberately — a campaign
    // with nothing to send to must stay in DRAFT (still editable, still
    // re-attemptable once subscribers exist) rather than being claimed
    // into SENDING and immediately falling straight through to a
    // zero-recipient "SENT" below.
    const eligibleCount = await prisma.subscriber.count({ where: marketableSubscriberWhere(admin.companyId) });
    if (eligibleCount === 0) {
      throw new Error("There are no active subscribers to send this campaign to right now.");
    }

    // Atomic claim: an ordinary read-then-write (check campaign.status,
    // then update it) has a real race window two concurrent Send clicks
    // could both pass through — this single conditional updateMany can
    // only ever report count 1 for exactly one caller, so a second
    // simultaneous send request (or a resubmitted one) is rejected cleanly
    // instead of the campaign being sent twice.
    const claimed = await prisma.marketingCampaign.updateMany({
      where: { id: campaignId, companyId: admin.companyId, status: "DRAFT" },
      data: { status: "SENDING" },
    });
    if (claimed.count === 0) {
      throw new Error("This campaign has already been sent or is currently sending.");
    }
  }
  // Else campaign.status is already SENDING — this call continues it.

  const batch = await prisma.subscriber.findMany({
    where: stillNeedsAttempt,
    take: MAX_RECIPIENTS_PER_BATCH,
    orderBy: { subscribedAt: "asc" },
  });

  const company = await getCompanyForAccountId(admin.id);
  const baseUrl = resolveBaseUrl();
  let sent = 0;
  let failed = 0;
  let stoppedBy: "day" | "minute" | null = null;

  for (const subscriber of batch) {
    // Claimed BEFORE sending (a duplicate-send bug was fixed that way), and only while the mailbox has capacity - see claimManualRecipient.
    const claim = await claimManualRecipient(admin, campaignId, subscriber.id, new Date());
    if (claim === "day" || claim === "minute") {
      stoppedBy = claim;
      break;
    }
    if (claim === "lost") continue; // already claimed by a concurrent invocation, or already sent

    // The batch was read a while ago: the person may have unsubscribed (or been suppressed) since, or hold an opt-out under another letter case.
    const current = (await prisma.subscriber.findUnique({ where: { id: subscriber.id }, select: { status: true } }))?.status ?? "UNSUBSCRIBED";
    if (current !== "SUBSCRIBED" || (await doNotEmail(admin.companyId, [subscriber.email])).size > 0) {
      await prisma.marketingCampaignSend.update({
        where: { campaignId_subscriberId: { campaignId, subscriberId: subscriber.id } },
        data: { status: current === "SUPPRESSED" ? "SKIPPED_SUPPRESSED" : "SKIPPED_UNSUBSCRIBED" },
      });
      continue;
    }

    const unsubscribeUrl = `${baseUrl}/api/public/unsubscribe?token=${subscriber.unsubscribeToken}`;
    const { subject, html } = buildMarketingCampaignEmail({
      subject: campaign.subject,
      htmlContent: campaign.htmlContent,
      unsubscribeUrl,
      company,
    });
    // The same one-click unsubscribe headers the background delivery worker sends (RFC 8058): this older batch path must not be the one without them.
    const result = await sendEmail({ accountId: admin.id, to: subscriber.email, subject, html, senderName: admin.fullName, listUnsubscribeUrl: unsubscribeUrl });

    await Promise.all([
      prisma.marketingCampaignSend.update({
        where: { campaignId_subscriberId: { campaignId, subscriberId: subscriber.id } },
        data: {
          status: result.ok ? "SENT" : "FAILED",
          sentAt: result.ok ? new Date() : undefined,
          errorMessage: result.ok ? undefined : result.error,
        },
      }),
      prisma.emailLog.create({
        data: {
          type: "MARKETING_CAMPAIGN",
          subject,
          fromEmail: admin.email,
          toEmail: subscriber.email,
          status: result.ok ? "SENT" : "FAILED",
          errorMessage: result.ok ? undefined : result.error,
          messageId: result.ok ? result.messageId : undefined,
        },
      }),
    ]);

    if (result.ok) sent++;
    else failed++;
  }

  // Currently-unsubscribed subscribers were never queried into the send
  // loop above (the safety guarantee — Part 12), but recording a
  // SKIPPED_UNSUBSCRIBED row for each one not already recorded makes that
  // exclusion visible in this campaign's own Delivery Status list rather
  // than just an absence nobody can see. `sends: { none: { campaignId } }`
  // keeps this idempotent across repeated batch calls — a subscriber who
  // unsubscribed between two "Continue Sending" clicks is only recorded
  // once. Best-effort: this is a transparency record, not part of the
  // safety guarantee itself (that's already fully enforced by the query
  // above never selecting an unsubscribed subscriber to send to), so a
  // failure here doesn't roll back the actual sends that already succeeded.
  const unsubscribed = await prisma.subscriber.findMany({
    where: { companyId: admin.companyId, status: "UNSUBSCRIBED", sends: { none: { campaignId } } },
    select: { id: true },
    take: 5000,
  });
  if (unsubscribed.length > 0) {
    await prisma.marketingCampaignSend.createMany({
      data: unsubscribed.map((s) => ({ campaignId, subscriberId: s.id, status: "SKIPPED_UNSUBSCRIBED" as const })),
      skipDuplicates: true,
    }).catch(() => undefined);
  }

  const [remaining, totalSentSoFar, totalUnsubscribedSkipped] = await Promise.all([
    prisma.subscriber.count({ where: stillNeedsAttempt }),
    prisma.marketingCampaignSend.count({ where: { campaignId, status: "SENT" } }),
    prisma.marketingCampaignSend.count({ where: { campaignId, status: "SKIPPED_UNSUBSCRIBED" } }),
  ]);
  const done = remaining === 0;

  await prisma.marketingCampaign.update({
    where: { id: campaignId },
    data: done
      ? { status: "SENT", sentAt: new Date(), recipientCount: totalSentSoFar }
      : { recipientCount: totalSentSoFar },
  });

  revalidatePath("/subscriptions");
  revalidatePath(`/subscriptions/campaigns/${campaignId}`);
  return { sent, failed, skipped: totalUnsubscribedSkipped, remaining, done, dailyLimitReached: !done && stoppedBy === "day", paceLimitReached: !done && stoppedBy === "minute", busy: false };
  });
  return run.busy ? nothingSent({ busy: true }) : run.result;
}
