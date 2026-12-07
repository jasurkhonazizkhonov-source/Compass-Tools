// Permanent opt-outs. The record of "do not email this address" is a Subscriber row that is UNSUBSCRIBED (the person asked) or SUPPRESSED (bounce, complaint,
// invalid, manual). Such a row is never deleted by the CRM, and both campaign senders and the sequence sender refuse the address (server/sequence-recipients.ts
// doNotEmail), whatever the letter case. A request made through a SEQUENCE e-mail is written here too, so it outlives the enrollment, the lead and the sequence.
import { sameText } from "@/lib/same-text";
import type { Prisma } from "@/generated/prisma/client";
import { isValidAddress, normalizeAddress, splitStoredRecipients } from "@/server/sequence-recipients";

export type EnrollmentAddresses = { recipientEmail: string | null; contact: { primaryEmail: string | null; companyId: string } };

/** The address(es) an enrollment's e-mails go to: its stored list, else the contact's primary address. */
export function enrollmentAddresses(e: EnrollmentAddresses): string[] {
  const stored = e.recipientEmail ? splitStoredRecipients(e.recipientEmail) : e.contact.primaryEmail ? [normalizeAddress(e.contact.primaryEmail)] : [];
  return [...new Set(stored.filter(isValidAddress))];
}

/**
 * Records that these addresses asked not to be e-mailed. An address not yet listed is added as unsubscribed; a subscribed one becomes unsubscribed; one that is
 * already unsubscribed or suppressed is left exactly as it is (its date, source and reason are history). Returns how many addresses newly became opted out.
 */
export async function recordOptOut(db: Pick<Prisma.TransactionClient, "subscriber">, companyId: string, addresses: readonly string[], source: "SEQUENCE_LINK", now: Date = new Date()): Promise<number> {
  const unique = [...new Set(addresses.map(normalizeAddress).filter(isValidAddress))];
  let changed = 0;
  for (const email of unique) {
    const sameAddress: Prisma.SubscriberWhereInput = { companyId, email: sameText(email) };
    const updated = await db.subscriber.updateMany({ where: { ...sameAddress, status: "SUBSCRIBED" }, data: { status: "UNSUBSCRIBED", unsubscribedAt: now, unsubscribeSource: source } });
    if (updated.count > 0) {
      changed++;
      continue;
    }
    if ((await db.subscriber.count({ where: sameAddress })) > 0) continue; // already opted out
    // skipDuplicates: a concurrent request may add the same address first; the update below then settles it.
    const created = await db.subscriber.createMany({ data: [{ companyId, email, status: "UNSUBSCRIBED", unsubscribedAt: now, unsubscribeSource: source, source: "sequence_unsubscribe" }], skipDuplicates: true });
    if (created.count === 0) await db.subscriber.updateMany({ where: { ...sameAddress, status: "SUBSCRIBED" }, data: { status: "UNSUBSCRIBED", unsubscribedAt: now, unsubscribeSource: source } });
    changed++;
  }
  return changed;
}

/**
 * Before enrollments are removed (with their lead, contact or sequence): writes down every opt-out a CUSTOMER made through one of them, so deleting the record never
 * deletes the request. Call inside the transaction that deletes.
 */
export async function preserveSequenceOptOuts(tx: Pick<Prisma.TransactionClient, "subscriber" | "sequenceEnrollment">, where: Prisma.SequenceEnrollmentWhereInput): Promise<number> {
  const optedOut = await tx.sequenceEnrollment.findMany({
    where: { AND: [where, { stopReason: "CUSTOMER_UNSUBSCRIBED" }] },
    select: { recipientEmail: true, stoppedAt: true, contact: { select: { primaryEmail: true, companyId: true } } },
  });
  let changed = 0;
  for (const e of optedOut) changed += await recordOptOut(tx, e.contact.companyId, enrollmentAddresses(e), "SEQUENCE_LINK", e.stoppedAt ?? new Date());
  return changed;
}
