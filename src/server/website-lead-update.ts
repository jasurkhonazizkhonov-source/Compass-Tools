import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { duplicateContactWhere } from "@/lib/contact-matching";
import { normalizePhoneNumberWithRecovery } from "@/lib/phone";
import { websiteLeadTravelFields, websiteFlightInquirySchema, type FlightInquiry } from "@/server/lead-intake";
import { canonicalCoreIdentity, coreRequestHash } from "@/server/lead-identity";
import { distributeNewWebsiteLead } from "@/server/actions/lead-queue";

// A customer CHANGES a flight request they already sent (PUT /api/v1/website/flight-inquiries/{key}; contract: docs/WEBSITE_LEAD_API.md, "Changing a request").
// The usual case: the website never received the answer to the first attempt, the customer corrected something and pressed Send again.
//
//   * The same submission key is the same lead: this never creates a second one.
//   * The caller names the version(s) it knows by the SHA-256 of the exact bytes it sent. If the lead's current version is not one of them, somebody else changed it in
//     between: nothing is written (409).
//   * While nobody has worked on the lead, it is updated. "Worked" = an agent accepted it, any staff action, quote, booking, sequence, task, note or attachment, or travel
//     details that no longer match the last version the customer sent (somebody edited them).
//   * A worked lead is never overwritten: the change is attached as a note and the responsible agent is told.
//   * Contact details change only when the original request created that contact, nothing else hangs on it, staff have not altered it, and the new phone or e-mail
//     belongs to nobody else.
// Every accepted version is kept (LeadSubmissionRevision). All of it happens in one transaction holding the lead's row lock.
//
// Possible duplicates (src/server/lead-identity.ts): when an accepted change alters the request's core identity, the lead's fingerprint is recomputed from the accepted
// request, so later requests are compared with what the customer now wants. A lead that was marked as a possible duplicate and no longer has its original's identity is
// unmarked (the mark claims "same trip and customer"), and, being unassigned, goes to the queue as an independent lead. A change never marks a lead that was not marked,
// never touches the original or any other lead, and a lead somebody has worked on is never changed at all (it only gets a note).

export type WebsiteLeadUpdateResult =
  | { status: "not_found" }
  | { status: "conflict" }
  | { status: "unchanged" | "updated" | "noted"; leadId: string; revision: number };

type Revision = { revision: number; bodySha256: string; data: Prisma.JsonValue; outcome: string; createdContact: boolean };
type TravelFields = Awaited<ReturnType<typeof websiteLeadTravelFields>>;

const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const money = (v: unknown) => (v === null || v === undefined ? null : Number(v).toFixed(2));
const text = (v: string | null | undefined) => v?.trim() || null;

/** The travel details in one comparable shape, from the database or from a request. */
function snapshot(v: {
  departureAirportId?: number | null; arrivalAirportId?: number | null; departureDate?: Date | null; returnDate?: Date | null; tripType: string; cabinClass: string; adults: number; children: number; infants: number;
  flexibleDates: boolean; dateFlexibilityDays: number | null; preferredAirline?: string | null; budget?: unknown; notes?: string | null;
  segments: Array<{ sequence: number; departureAirportId?: number | null; arrivalAirportId?: number | null; departureDate?: Date | null }>;
}): Record<string, unknown> {
  return {
    "origin airport": v.departureAirportId ?? null,
    "destination airport": v.arrivalAirportId ?? null,
    "departure date": day(v.departureDate),
    "return date": day(v.returnDate),
    "trip type": v.tripType,
    cabin: v.cabinClass,
    adults: v.adults,
    children: v.children,
    infants: v.infants,
    "flexible dates": v.flexibleDates,
    "days of flexibility": v.dateFlexibilityDays,
    "preferred airline": text(v.preferredAirline),
    budget: money(v.budget),
    notes: text(v.notes),
    legs: [...v.segments].sort((a, b) => a.sequence - b.sequence).map((s) => [s.departureAirportId ?? null, s.arrivalAirportId ?? null, day(s.departureDate)].join("|")).join(";"),
  };
}
const fromFields = (f: TravelFields) => snapshot({ ...f.lead, segments: f.segments });
const differences = (a: Record<string, unknown>, b: Record<string, unknown>) => Object.keys(a).filter((k) => a[k] !== b[k]);

const readData = (value: Prisma.JsonValue): FlightInquiry | null => {
  const parsed = websiteFlightInquirySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

/** What the customer changed, in words, for the note on a worked lead. Airports are shown as the codes they sent. */
function describeChange(before: FlightInquiry, after: FlightInquiry): string {
  const show = (v: unknown) => (v === undefined || v === null || v === "" ? "(none)" : Array.isArray(v) ? v.map((s) => { const l = s as { departureAirportIata: string; arrivalAirportIata: string; departureDate?: string }; return `${l.departureAirportIata}-${l.arrivalAirportIata} ${l.departureDate ?? ""}`.trim(); }).join(", ") : String(v));
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])] as Array<keyof FlightInquiry>;
  return keys
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => `- ${k}: ${show(before[k])} -> ${show(after[k])}`)
    .join("\n");
}

export async function applyWebsiteLeadUpdate(input: { leadId: string; companyId: string; data: FlightInquiry; bodySha256: string; knownVersions: string[] }): Promise<WebsiteLeadUpdateResult> {
  const { leadId, companyId, data, bodySha256, knownVersions } = input;
  // Everything that needs another database connection (airport lookups, which may also write reference data) happens BEFORE the transaction: two changes arriving together
  // would otherwise each hold one connection while waiting for a second, and neither could finish. Inside, only the transaction's own connection is used.
  const next = await websiteLeadTravelFields(data);
  const before = await prisma.leadSubmissionRevision.findFirst({ where: { leadId, outcome: { in: ["created", "updated"] } }, orderBy: { revision: "desc" } });
  const beforeData = before ? readData(before.data) : null;
  const beforeFields = beforeData ? await websiteLeadTravelFields(beforeData) : null;
  const nextHash = coreRequestHash(data, companyId);
  const identityChanged = !!beforeData && canonicalCoreIdentity(beforeData, companyId) !== canonicalCoreIdentity(data, companyId);
  let unmarked = false;

  const result = await prisma.$transaction(
    async (tx) => {
      // The identity lock comes BEFORE the lead's row lock, the order a request creating a duplicate of this lead uses too (identity lock, then the row it links to), so the
      // two can never wait on each other.
      if (nextHash && identityChanged) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lead-identity:${nextHash}`}, 0))`;
      // Staff edits and a second update wait here until this one has decided.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Lead" WHERE "id" = ${leadId} FOR UPDATE`;
      if (locked.length === 0) return { status: "not_found" as const };
      const lead = await tx.lead.findUnique({
        where: { id: leadId },
        include: {
          contact: { include: { emails: true, phones: true } },
          segments: true,
          submissionRevisions: { orderBy: { revision: "asc" } },
          _count: { select: { quotes: true, bookings: true, enrollments: true, tasks: true, attachments: true } },
        },
      });
      if (!lead || lead.contact.companyId !== companyId) return { status: "not_found" as const };
      const revisions: Revision[] = lead.submissionRevisions;
      const latest = revisions.at(-1);
      // A lead received before versions were kept cannot be checked against anything, so it is never changed.
      if (!latest) return { status: "conflict" as const };
      if (latest.bodySha256 === bodySha256) return { status: "unchanged" as const, leadId, revision: latest.revision };
      if (!knownVersions.includes(latest.bodySha256)) return { status: "conflict" as const };

      const applied = [...revisions].reverse().find((r) => r.outcome === "created" || r.outcome === "updated");
      const previousData = readData(latest.data);
      // The version the lead's details were last taken from must still be the one prepared above; if another change was applied in between, this one starts over.
      if (!applied || !before || applied.revision !== before.revision || !beforeData || !beforeFields || !previousData) return { status: "conflict" as const };

      const staffActions = await tx.activity.count({ where: { leadId, actorId: { not: null } } });
      const staffNotes = await tx.note.count({ where: { leadId, authorId: { not: null } } });
      const current = snapshot({ ...lead, segments: lead.segments });
      const edited = differences(current, fromFields(beforeFields)).length > 0;
      const c = lead._count;
      const worked =
        lead.assignedAgentId !== null || lead.status !== "ATTEMPTING_TO_CONTACT" || staffActions > 0 || staffNotes > 0 || edited ||
        c.quotes + c.bookings + c.enrollments + c.tasks + c.attachments > 0;
      const revision = latest.revision + 1;

      if (!worked) {
        await tx.leadSegment.deleteMany({ where: { leadId } });
        const stopsBeingDuplicate = identityChanged && lead.possibleDuplicateOfId !== null;
        await tx.lead.update({
          where: { id: leadId },
          data: {
            ...next.lead,
            ...(next.segments.length ? { segments: { create: next.segments } } : {}),
            ...(identityChanged ? { coreRequestHash: nextHash } : {}),
            ...(stopsBeingDuplicate ? { possibleDuplicateOfId: null } : {}),
          },
        });
        if (stopsBeingDuplicate) {
          unmarked = true;
          await tx.activity.create({ data: { leadId, contactId: lead.contactId, type: "LEAD_POSSIBLE_DUPLICATE", description: "No longer a possible duplicate: the customer changed the request, so it is no longer the same trip and customer as the earlier lead." } });
        }
        await tx.leadSubmissionInfo.updateMany({ where: { leadId }, data: { budgetCurrency: data.approximateBudget !== undefined ? (data.budgetCurrency ?? null) : null } });
        const contactNote = await updateOwnContact(tx, { lead, createdContact: revisions[0].createdContact, before: beforeData, after: data, companyId });
        if (contactNote) await tx.note.create({ data: { leadId, contactId: lead.contactId, body: contactNote } });
        await tx.activity.create({ data: { leadId, contactId: lead.contactId, type: "LEAD_UPDATED", description: `Customer updated the website request (version ${revision})` } });
      } else {
        await tx.note.create({
          data: { leadId, contactId: lead.contactId, body: `The customer sent a changed version of this website request (version ${revision}). Nothing on the lead was changed.\n${describeChange(previousData, data)}` },
        });
        await tx.activity.create({ data: { leadId, contactId: lead.contactId, type: "LEAD_UPDATED", description: `Customer sent a changed website request; recorded as a note (version ${revision})` } });
        const recipients = lead.assignedAgentId
          ? [lead.assignedAgentId]
          : (await tx.account.findMany({ where: { companyId, role: "ADMIN", status: "ACTIVE" }, select: { id: true } })).map((a) => a.id);
        if (recipients.length) {
          await tx.notification.createMany({
            data: recipients.map((accountId) => ({ accountId, leadId, type: "LEAD_CHANGED_BY_CUSTOMER", title: `Customer changed a request: ${lead.contact.firstName} ${lead.contact.lastName}`, body: "The change is attached to the lead as a note. The lead itself was not changed." })),
          });
        }
      }
      await tx.leadSubmissionRevision.create({ data: { leadId, revision, bodySha256, data: data as Prisma.InputJsonValue, outcome: worked ? "noted" : "updated" } });
      return { status: worked ? ("noted" as const) : ("updated" as const), leadId, revision };
    },
    { timeout: 20_000 }
  );
  // A lead that stopped being a possible duplicate is an independent new lead now: offer it like any other (best effort; the cron sweep also finds it).
  if (unmarked) await distributeNewWebsiteLead(leadId).catch(() => undefined);
  return result;
}

type Tx = Prisma.TransactionClient;
type LockedLead = Prisma.LeadGetPayload<{ include: { contact: { include: { emails: true; phones: true } } } }>;

/** Applies the customer's own new name, phone and e-mail to the contact their first request created. Returns a note when they asked for a change that was not applied. */
async function updateOwnContact(tx: Tx, input: { lead: LockedLead; createdContact: boolean; before: FlightInquiry; after: FlightInquiry; companyId: string }): Promise<string | null> {
  const { lead, createdContact, before, after, companyId } = input;
  const phoneOf = (d: FlightInquiry) => normalizePhoneNumberWithRecovery(d.phone) ?? d.phone;
  const emailOf = (d: FlightInquiry) => d.email?.trim() || null;
  const changed = before.firstName !== after.firstName || before.lastName !== after.lastName || phoneOf(before) !== phoneOf(after) || emailOf(before) !== emailOf(after);
  if (!changed) return null;
  const kept = (why: string) => `The customer's changed contact details were NOT applied (${why}). Name: ${after.firstName} ${after.lastName}. Phone: ${phoneOf(after)}.${emailOf(after) ? ` E-mail: ${emailOf(after)}.` : ""}`;

  const contact = lead.contact;
  if (!createdContact) return kept("this contact existed before the request");
  const untouched =
    contact.firstName === before.firstName && contact.lastName === before.lastName && contact.primaryPhone === phoneOf(before) && (contact.primaryEmail ?? null) === emailOf(before) &&
    contact.phones.length <= 1 && contact.emails.length <= 1;
  const others = await tx.lead.count({ where: { contactId: contact.id, id: { not: lead.id } } });
  if (!untouched || others > 0) return kept("the contact has since been changed or has other requests");
  const matches = duplicateContactWhere(after.phone, emailOf(after) ?? undefined);
  if (matches.length && (await tx.contact.findFirst({ where: { companyId, id: { not: contact.id }, OR: matches }, select: { id: true } }))) {
    return kept("the new phone or e-mail belongs to another contact");
  }
  const phone = phoneOf(after);
  const email = emailOf(after);
  await tx.contactPhone.deleteMany({ where: { contactId: contact.id } });
  await tx.contactEmail.deleteMany({ where: { contactId: contact.id } });
  await tx.contact.update({
    where: { id: contact.id },
    data: {
      firstName: after.firstName, lastName: after.lastName, primaryPhone: phone, primaryEmail: email,
      phones: { create: [{ number: phone, type: "MOBILE", isPrimary: true }] },
      ...(email ? { emails: { create: [{ email, type: "PERSONAL", isPrimary: true }] } } : {}),
    },
  });
  return null;
}
