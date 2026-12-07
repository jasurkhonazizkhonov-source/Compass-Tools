// Erasing one person's details when they ask, WITHOUT destroying the financial and signed records a company has to keep (deletion-guard.ts blocks deleting such a contact).
//
// NOT APPROVED FOR USE ON REAL DATA. What is erased and what is kept below is a PROPOSAL for the company's legal adviser (docs/CONTACT_ANONYMISATION.md). The preview
// (planContactAnonymisation) only reads. Applying it is refused unless CONTACT_ANONYMISATION_ENABLED is exactly "approved", the actor is an active Administrator of the
// contact's company, the confirmation sentence names this contact, and nothing is still in progress. There is no undo.
//
// Nothing here returns, logs or audits a name, address, phone number or message: ids and counts only.
import { Prisma } from "@/generated/prisma/client";
import type { prisma } from "@/lib/prisma";
import { sameText } from "@/lib/same-text";
import { isValidAddress, normalizeAddress, splitStoredRecipients } from "@/server/sequence-recipients";
import { lockForDeletion } from "@/server/deletion-guard";

export const ERASED = "[erased]";
export const ERASED_EMAIL = "erased@invalid.invalid";
export const APPROVAL_VALUE = "approved";
export const confirmationSentence = (contactId: string) => `ERASE ${contactId}`;

export type AnonymisationPlan = {
  contactId: string;
  alreadyErased: boolean;
  /** Reasons the erasure cannot run yet. Each must be dealt with by a person first. */
  blockers: string[];
  /** Rows that would be changed or removed, by kind. */
  erase: Record<string, number>;
  /** Rows that keep personal details, by kind, with why. */
  keep: Array<{ what: string; count: number; reason: string }>;
};

export type AnonymisationResult = { ok: true; plan: AnonymisationPlan; optOutsRecorded: number } | { ok: false; error: string; plan?: AnonymisationPlan };

type Tx = Prisma.TransactionClient;

async function collect(tx: Tx, contactId: string) {
  const contact = await tx.contact.findUnique({
    where: { id: contactId },
    select: { id: true, companyId: true, firstName: true, lastName: true, primaryEmail: true, primaryPhone: true, emails: { select: { email: true } } },
  });
  if (!contact) return null;
  const ids = async (rows: Promise<Array<{ id: string }>>) => (await rows).map((row) => row.id);
  const leadIds = await ids(tx.lead.findMany({ where: { contactId }, select: { id: true } }));
  const quoteIds = await ids(tx.quote.findMany({ where: { OR: [{ contactId }, { leadId: { in: leadIds } }] }, select: { id: true } }));
  const bookingIds = await ids(tx.booking.findMany({ where: { OR: [{ contactId }, { leadId: { in: leadIds } }, { quoteId: { in: quoteIds } }] }, select: { id: true } }));
  const ownAddresses = [contact.primaryEmail, ...contact.emails.map((row) => row.email)].filter((value): value is string => !!value);
  const enrollments = await tx.sequenceEnrollment.findMany({ where: { contactId }, select: { id: true, recipientEmail: true } });
  const addresses = [...new Set([...ownAddresses, ...enrollments.flatMap((e) => (e.recipientEmail ? splitStoredRecipients(e.recipientEmail) : []))].map(normalizeAddress).filter(isValidAddress))];
  // A contact-form message belongs to this person when it was matched to the contact, or came from one of their addresses to the same company.
  const inquiryIds = await ids(
    tx.contactInquiry.findMany({
      where: { companyId: contact.companyId, OR: [{ matchedContactId: contactId }, ...addresses.map((email) => ({ email: sameText(email) }))] },
      select: { id: true },
    }),
  );
  const enrollmentIds = enrollments.map((e) => e.id);
  const about = { OR: [{ contactId }, { leadId: { in: leadIds } }] };
  return {
    contact,
    addresses,
    leadIds,
    quoteIds,
    bookingIds,
    inquiryIds,
    enrollmentIds,
    noteWhere: about satisfies Prisma.NoteWhereInput,
    taskWhere: about satisfies Prisma.TaskWhereInput,
    activityWhere: { OR: [{ contactId }, { leadId: { in: leadIds } }, { quoteId: { in: quoteIds } }, { bookingId: { in: bookingIds } }] } satisfies Prisma.ActivityWhereInput,
    attachmentWhere: about satisfies Prisma.AttachmentWhereInput,
    emailLogWhere: {
      OR: [{ contactId }, { leadId: { in: leadIds } }, { quoteId: { in: quoteIds } }, { bookingId: { in: bookingIds } }, { contactInquiryId: { in: inquiryIds } }],
    } satisfies Prisma.EmailLogWhereInput,
    notificationWhere: { OR: [{ leadId: { in: leadIds } }, { quoteId: { in: quoteIds } }, { contactInquiryId: { in: inquiryIds } }] } satisfies Prisma.NotificationWhereInput,
    cardWhere: { OR: [{ contactId }, { bookingId: { in: bookingIds } }] } satisfies Prisma.PaymentMethodWhereInput,
  };
}

async function buildPlan(tx: Tx, contactId: string): Promise<{ plan: AnonymisationPlan; found: NonNullable<Awaited<ReturnType<typeof collect>>> } | null> {
  const found = await collect(tx, contactId);
  if (!found) return null;
  const { contact, leadIds, quoteIds, bookingIds, inquiryIds, enrollmentIds } = found;

  const blockers: string[] = [];
  const openBookings = await tx.booking.count({ where: { id: { in: bookingIds }, status: { in: ["PENDING_TICKETING", "TICKETED"] } } });
  if (openBookings) blockers.push(`${openBookings} booking(s) still in progress (pending ticketing or ticketed): finish or cancel them first`);
  const pendingCharges = await tx.paymentCharge.count({ where: { status: "PENDING", paymentMethod: found.cardWhere } });
  if (pendingCharges) blockers.push(`${pendingCharges} payment(s) still pending`);
  const openCancellations = await tx.quote.count({
    where: { id: { in: quoteIds }, status: { in: ["PENDING_CANCELLATION_APPROVAL", "CANCELLATION_APPROVED", "CANCELLATION_FORM_SENT", "CANCELLATION_SUBMITTED"] } },
  });
  if (openCancellations) blockers.push(`${openCancellations} cancellation(s) still open`);
  const files = await tx.attachment.count({ where: found.attachmentWhere });
  if (files) blockers.push(`${files} uploaded file(s): look at them and delete them in the Files panel first (they may be identity documents)`);

  const erase: Record<string, number> = {
    contact: 1,
    phoneNumbers: await tx.contactPhone.count({ where: { contactId } }),
    emailAddresses: await tx.contactEmail.count({ where: { contactId } }),
    leads: leadIds.length,
    leadSubmissionDetails: await tx.leadSubmissionInfo.count({ where: { leadId: { in: leadIds } } }),
    websiteSubmissionVersions: await tx.leadSubmissionRevision.count({ where: { leadId: { in: leadIds } } }),
    notes: await tx.note.count({ where: found.noteWhere }),
    tasks: await tx.task.count({ where: found.taskWhere }),
    activityEntries: await tx.activity.count({ where: found.activityWhere }),
    notifications: await tx.notification.count({ where: found.notificationWhere }),
    contactFormMessages: inquiryIds.length,
    emailLogEntries: await tx.emailLog.count({ where: found.emailLogWhere }),
    sequenceEnrollments: enrollmentIds.length,
    quoteLinksClosed: quoteIds.length,
  };

  const kept = [
    { what: "quotes (numbers, amounts, itinerary, status history)", count: quoteIds.length, reason: "business and tax records; they carry no contact details of their own" },
    { what: "bookings (reference, amounts, billing address, contact e-mail and phone)", count: bookingIds.length, reason: "part of the signed authorisation and payment record; how long is a legal question" },
    { what: "passenger details", count: await tx.passenger.count({ where: { bookingId: { in: bookingIds } } }), reason: "names and documents the airline ticket was issued on; how long is a legal question" },
    { what: "signatures (name, time, address of the signer)", count: await tx.signature.count({ where: { bookingId: { in: bookingIds } } }), reason: "evidence that the customer authorised the charge" },
    { what: "saved cards and charges", count: await tx.paymentMethod.count({ where: found.cardWhere }), reason: "payment evidence; when the stored card number may be destroyed is a legal and dispute-window question" },
    { what: "protected submission addresses (encrypted)", count: await tx.ipCapture.count({ where: { bookingId: { in: bookingIds } } }), reason: "fraud and dispute evidence under its own retention rule" },
    { what: "do-not-e-mail entries (the address only)", count: found.addresses.length, reason: "so the person is never e-mailed again" },
  ].filter((row) => row.count > 0);

  return {
    found,
    plan: { contactId, alreadyErased: contact.firstName === ERASED && !contact.primaryEmail && !contact.primaryPhone && found.addresses.length === 0, blockers, erase, keep: kept },
  };
}

/** The preview. Reads only. */
export async function planContactAnonymisation(db: typeof prisma | Tx, contactId: string): Promise<AnonymisationPlan | null> {
  return (await buildPlan(db as Tx, contactId))?.plan ?? null;
}

export async function anonymiseContact(
  db: Pick<typeof prisma, "$transaction">,
  input: { contactId: string; actorId: string; confirmation: string },
  env: Record<string, string | undefined> = process.env,
): Promise<AnonymisationResult> {
  if (env.CONTACT_ANONYMISATION_ENABLED !== APPROVAL_VALUE) {
    return { ok: false, error: "Erasing is switched off. It stays off until the list of erased and kept details has been approved (CONTACT_ANONYMISATION_ENABLED)." };
  }
  const { contactId, actorId, confirmation } = input;
  if (confirmation !== confirmationSentence(contactId)) return { ok: false, error: `To confirm, give exactly: ${confirmationSentence(contactId)}` };

  return db.$transaction(
    async (tx): Promise<AnonymisationResult> => {
      const actor = await tx.account.findUnique({ where: { id: actorId }, select: { role: true, status: true, companyId: true } });
      if (!actor || actor.role !== "ADMIN" || actor.status !== "ACTIVE") return { ok: false, error: "Only an active Administrator may erase a contact." };
      await lockForDeletion(tx, { contactId });
      const built = await buildPlan(tx, contactId);
      // The same answer for "no such contact" and "another company's contact".
      if (!built || built.found.contact.companyId !== actor.companyId) return { ok: false, error: "Contact not found." };
      const { plan, found } = built;
      if (plan.blockers.length) return { ok: false, error: "Something is still in progress for this contact.", plan };
      if (plan.alreadyErased) return { ok: false, error: "This contact has already been erased.", plan };
      const { addresses, leadIds, quoteIds, inquiryIds, enrollmentIds, contact } = found;
      const now = new Date();

      // 1. Remember "do not e-mail" before the addresses disappear from everywhere else.
      let optOutsRecorded = 0;
      for (const email of addresses) {
        const same = { companyId: contact.companyId, email: sameText(email) };
        const closed = await tx.subscriber.updateMany({ where: { ...same, status: "SUBSCRIBED" }, data: { status: "SUPPRESSED", suppressionReason: "MANUAL", suppressedAt: now, firstName: null, lastName: null } });
        await tx.subscriber.updateMany({ where: same, data: { firstName: null, lastName: null } });
        if (closed.count === 0 && (await tx.subscriber.count({ where: same })) === 0) {
          await tx.subscriber.createMany({ data: [{ companyId: contact.companyId, email, status: "SUPPRESSED", suppressionReason: "MANUAL", suppressedAt: now, source: "contact_erasure" }], skipDuplicates: true });
        }
        optOutsRecorded++;
      }

      // 2. Campaign and sequence traces. Anything still running stops.
      await tx.sequenceEnrollment.updateMany({ where: { id: { in: enrollmentIds }, status: "ACTIVE" }, data: { status: "UNSUBSCRIBED", stopReason: "CONTACT_ERASED", stoppedAt: now, nextSendAt: null } });
      await tx.sequenceEnrollment.updateMany({ where: { id: { in: enrollmentIds } }, data: { recipientEmail: null, nextSendAt: null } });
      await tx.sequenceStepLog.updateMany({ where: { enrollmentId: { in: enrollmentIds } }, data: { toEmail: null, error: null } });
      await tx.sequenceReply.updateMany({ where: { enrollmentId: { in: enrollmentIds } }, data: { fromEmail: ERASED_EMAIL } });

      // 3. Free text and logs.
      await tx.note.updateMany({ where: found.noteWhere, data: { body: ERASED } });
      await tx.task.updateMany({ where: found.taskWhere, data: { title: ERASED, notes: null } });
      await tx.activity.updateMany({ where: found.activityWhere, data: { description: ERASED, metadata: Prisma.DbNull } });
      await tx.notification.deleteMany({ where: found.notificationWhere });
      await tx.emailLog.updateMany({ where: found.emailLogWhere, data: { toEmail: ERASED_EMAIL, subject: ERASED, errorMessage: null } });

      // 4. Leads and what the website sent with them.
      await tx.lead.updateMany({ where: { id: { in: leadIds } }, data: { notes: null } });
      await tx.leadStatusHistory.updateMany({ where: { leadId: { in: leadIds } }, data: { note: null } });
      await tx.leadSubmissionInfo.updateMany({
        where: { leadId: { in: leadIds } },
        data: { ipAddress: null, ipVersion: null, city: null, region: null, country: null, countryCode: null, timeZone: null, geoSource: null, postalCode: null, latitude: null, longitude: null, accuracyRadiusKm: null },
      });
      await tx.leadSubmissionRevision.updateMany({ where: { leadId: { in: leadIds } }, data: { data: {}, bodySha256: ERASED } });

      // 5. Contact-form messages.
      await tx.contactInquiry.updateMany({ where: { id: { in: inquiryIds } }, data: { firstName: ERASED, lastName: "", email: ERASED_EMAIL, phone: null, message: ERASED } });
      await tx.inquirySubmissionInfo.updateMany({
        where: { inquiryId: { in: inquiryIds } },
        data: { ipAddress: null, ipVersion: null, city: null, region: null, country: null, countryCode: null, timeZone: null, geoSource: null, postalCode: null, latitude: null, longitude: null, accuracyRadiusKm: null },
      });
      await tx.inquiryNote.updateMany({ where: { inquiryId: { in: inquiryIds } }, data: { body: ERASED } });

      // 6. Links that would still open this person's quotes.
      await tx.quoteSendClaim.deleteMany({ where: { quoteId: { in: quoteIds } } });
      await tx.quoteCancellationRequest.updateMany({ where: { quoteId: { in: quoteIds } }, data: { internalNotes: null } });
      for (const id of quoteIds) {
        await tx.quote.update({ where: { id }, data: { internalNotes: null, linkExpiresAt: now, secureToken: `erased-${randomToken()}` } });
      }

      // 7. The contact itself.
      await tx.contactPhone.deleteMany({ where: { contactId } });
      await tx.contactEmail.deleteMany({ where: { contactId } });
      await tx.contact.update({ where: { id: contactId }, data: { firstName: ERASED, middleName: null, lastName: "", primaryEmail: null, primaryPhone: null } });

      await tx.auditLog.create({ data: { actorId, action: "CONTACT_ANONYMISED", entityType: "Contact", entityId: contactId, metadata: { erased: plan.erase, kept: plan.keep.map(({ what, count }) => ({ what, count })) } } });
      return { ok: true, plan, optOutsRecorded };
    },
    { timeout: 60_000 },
  );
}

function randomToken(): string {
  return globalThis.crypto.randomUUID().replaceAll("-", "");
}
