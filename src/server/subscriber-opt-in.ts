// Plain server-only module, deliberately NOT a "use server" file: it must be reachable only from other server code that has already authorised the person.
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import type { SubscribeOutcome } from "@/lib/subscriber-opt-in";
import type { SubscriberStatus } from "@/generated/prisma/client";

const emailSchema = z.string().email();
/** The same ceiling the staff bulk subscriber paste uses. */
const MAX_ADDRESSES = 2000;

/**
 * Offers e-mail addresses to the company's subscribers list WITHOUT ever overriding an earlier decision. This is the single path the "add to subscribers" tick boxes use,
 * and it follows the same rules as every other way an address gets onto the list:
 *
 *   * one subscriber row per address (compared without regard to letter case); an address already there is counted and left exactly as it is, so doing it twice, or
 *     retrying after a failure, creates nothing new;
 *   * an address that UNSUBSCRIBED or is SUPPRESSED (bounce, complaint, invalid, manual block) is never added again and is never changed: that row is the record that
 *     the person must not be e-mailed, whatever else the CRM knows about them. Having a contact or a lead is not consent and does not undo it;
 *   * an address already SUBSCRIBED whose origin was never recorded (STAFF_ENTERED or LEGACY_UNVERIFIED) is the one thing that is changed: the staff member's tick is the explicit
 *     statement that the person agreed, so that row's consent evidence becomes STAFF_ATTESTED (who, when, the exact wording) and nothing else about it changes. This is the only way an
 *     existing address becomes sendable; an unsubscribed or suppressed row is never touched;
 *   * only brand-new addresses are inserted, with a source that says where they came from, and the consent evidence: STAFF_ATTESTED, the staff member, the time and the
 *     exact wording they confirmed (an address a staff member only typed is never offered here, and never sent marketing e-mail). The choice is also written to the audit
 *     log with the counts (never the addresses);
 *   * the company is the caller's own: addresses can never be offered to another company's list.
 *
 * It throws nothing the caller must undo: the contacts or the lead are already saved before this runs, and the caller reports a failure here as a failure to subscribe,
 * not to create.
 */
export async function offerAddressesToSubscribers(input: {
  companyId: string;
  addresses: Array<string | null | undefined>;
  source: string;
  actorId: string;
  /** The exact words the staff member confirmed (the label next to the tick box). Stored with each new subscriber as evidence of what was asserted. */
  wording: string;
  /** Written to the audit entry: what the choice was made about. */
  entity: { type: "Contact" | "Lead" | "Company"; id: string };
}): Promise<SubscribeOutcome> {
  const outcome: SubscribeOutcome = { added: 0, alreadySubscribed: 0, optedOut: 0, skipped: 0 };
  const seen = new Set<string>();
  const usable: string[] = [];
  for (const raw of input.addresses.slice(0, MAX_ADDRESSES)) {
    const address = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (!address || !emailSchema.safeParse(address).success || seen.has(address)) {
      if (address || raw) outcome.skipped++;
      continue;
    }
    seen.add(address);
    usable.push(address);
  }

  if (usable.length > 0) {
    const existing = await prisma.subscriber.findMany({
      where: { companyId: input.companyId, email: { in: usable, mode: "insensitive" } },
      select: { id: true, email: true, status: true, consentBasis: true },
    });
    // One answer per address whatever the stored letter case; an opt-out wins over an active duplicate.
    const byAddress = new Map<string, SubscriberStatus>();
    for (const row of existing) {
      const key = row.email.trim().toLowerCase();
      const known = byAddress.get(key);
      if (known === undefined || known === "SUBSCRIBED") byAddress.set(key, row.status);
    }
    // Already on the list with no recorded agreement: this tick is the staff member's statement that the person agreed (see above). Only SUBSCRIBED rows, re-checked in the update itself.
    const toQualify = existing.filter((row) => row.status === "SUBSCRIBED" && (row.consentBasis === "STAFF_ENTERED" || row.consentBasis === "LEGACY_UNVERIFIED")).map((row) => row.id);
    if (toQualify.length > 0) {
      const done = await prisma.subscriber.updateMany({
        where: { id: { in: toQualify }, companyId: input.companyId, status: "SUBSCRIBED", consentBasis: { in: ["STAFF_ENTERED", "LEGACY_UNVERIFIED"] } },
        data: { consentBasis: "STAFF_ATTESTED", consentRecordedAt: new Date(), consentRecordedById: input.actorId, consentWording: input.wording.slice(0, 500) },
      });
      if (done.count > 0) outcome.qualified = done.count; // present only when something was recorded, so every other answer keeps its shape
    }
    const toCreate: string[] = [];
    for (const address of usable) {
      const status = byAddress.get(address);
      if (status === undefined) toCreate.push(address);
      else if (status === "SUBSCRIBED") outcome.alreadySubscribed++;
      else outcome.optedOut++;
    }
    if (toCreate.length > 0) {
      // An address another request added in the meantime is left as it is (skipDuplicates), and is counted by what was really inserted.
      const created = await prisma.subscriber.createMany({ data: toCreate.map((email) => ({ companyId: input.companyId, email, source: input.source, consentBasis: "STAFF_ATTESTED" as const, consentRecordedAt: new Date(), consentRecordedById: input.actorId, consentWording: input.wording.slice(0, 500) })), skipDuplicates: true });
      outcome.added = created.count;
      outcome.alreadySubscribed += toCreate.length - created.count;
    }
  }

  if (outcome.added + outcome.alreadySubscribed + outcome.optedOut > 0) {
    await prisma.auditLog
      .create({ data: { actorId: input.actorId, action: "SUBSCRIBERS_OFFERED_BY_STAFF", entityType: input.entity.type, entityId: input.entity.id, metadata: { source: input.source, ...outcome } } })
      .catch(() => undefined);
  }
  return outcome;
}
