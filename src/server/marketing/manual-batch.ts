import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { sendsPerMinute } from "@/server/marketing/campaign-worker";
import { remainingDailyAllowance, senderLockKey } from "@/server/sender-quota";

// The older "Continue Sending" batch of a campaign (never queued for the background worker) sends from the SIGNED-IN user's mailbox. It obeys the same two limits as
// every other automated sender of that mailbox - the per-minute pace and the rolling 24 hours - and checks them in the same step in which it claims a recipient.

type Mailbox = { id: string; email: string };
const MINUTE_WINDOW_MS = 55_000;
/** Long enough for a whole minute's batch of slow sends; a batch that dies without releasing its lease frees the mailbox after this. */
const LEASE_MS = 11 * 60_000;

/**
 * One manual batch per mailbox at a time, across every tab, request and app instance: the lease is one row whose key is the mailbox, taken in a single statement
 * (it can only replace a lease that has expired). With one batch per mailbox there is at most one of its messages in flight when the allowance is counted.
 */
export async function withManualBatchLease<T>(senderId: string, work: () => Promise<T>): Promise<{ busy: true } | { busy: false; result: T }> {
  const key = `lease:campaign-batch:${senderId}`;
  const now = new Date();
  const until = new Date(now.getTime() + LEASE_MS);
  const taken = await prisma.$queryRaw<{ id: string }[]>`
    INSERT INTO "RateLimitCounter" ("id", "key", "count", "expiresAt", "createdAt", "updatedAt")
    VALUES (${randomUUID()}, ${key}, 1, ${until}, ${now}, ${now})
    ON CONFLICT ("key") DO UPDATE SET "expiresAt" = ${until}, "updatedAt" = ${now} WHERE "RateLimitCounter"."expiresAt" < ${now}
    RETURNING "id"
  `;
  if (taken.length === 0) return { busy: true };
  try {
    return { busy: false, result: await work() };
  } finally {
    // Only this batch's own lease (same expiry): if it overran and another batch took over, that one is left alone.
    await prisma.rateLimitCounter.deleteMany({ where: { key, expiresAt: until } });
  }
}

type Db = Parameters<typeof remainingDailyAllowance>[0];

/** Why this mailbox may not start another campaign email right now, or null when it may. */
export async function manualSendBlock(db: Db, sender: Mailbox, now: Date): Promise<"day" | "minute" | null> {
  if ((await remainingDailyAllowance(db, sender, now)) === 0) return "day";
  const since = new Date(now.getTime() - MINUTE_WINDOW_MS);
  const [ownCampaigns, fromMailbox] = await Promise.all([
    // Counted like the background worker counts it, and from the mailbox's own send log (a campaign written by somebody else), whichever is higher.
    db.marketingCampaignSend.count({ where: { lastAttemptAt: { gte: since }, campaign: { createdById: sender.id } } }),
    db.emailLog.count({ where: { type: "MARKETING_CAMPAIGN", fromEmail: sender.email, createdAt: { gte: since } } }),
  ]);
  return Math.max(ownCampaigns, fromMailbox) >= sendsPerMinute() ? "minute" : null;
}

/**
 * Claims one recipient for this batch, if the mailbox still has capacity: the check and the claim are one transaction under the mailbox's advisory lock (the same one
 * the background worker and the sequence sender take). "lost" = somebody else has this recipient, or it has already been sent.
 */
export async function claimManualRecipient(sender: Mailbox, campaignId: string, subscriberId: string, now: Date): Promise<"claimed" | "lost" | "day" | "minute"> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${senderLockKey(sender.id)}))::text AS locked`;
      const block = await manualSendBlock(tx, sender, now);
      if (block) return block;
      // The unique (campaign, subscriber) pair is the gate for a first attempt; an earlier FAILED attempt is taken again by compare-and-swap. A PENDING row belongs to
      // whoever is sending it.
      const first = await tx.marketingCampaignSend.createMany({ data: [{ campaignId, subscriberId, status: "PENDING", lastAttemptAt: now }], skipDuplicates: true });
      if (first.count === 1) return "claimed";
      const retry = await tx.marketingCampaignSend.updateMany({ where: { campaignId, subscriberId, status: "FAILED" }, data: { status: "PENDING", lastAttemptAt: now } });
      return retry.count === 1 ? "claimed" : "lost";
    },
    { maxWait: 10_000, timeout: 20_000 },
  );
}
