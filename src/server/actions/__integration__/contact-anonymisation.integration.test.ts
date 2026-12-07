// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";

// REAL-DATABASE test of erasing one contact (server/privacy/anonymise-contact.ts). Skipped without INTEGRATION_DATABASE_URL (a disposable database). Synthetic people only.
const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
}

const TAG = `erase-${Date.now()}-${randomBytes(3).toString("hex")}`;
const ON = { CONTACT_ANONYMISATION_ENABLED: "approved" };

describe.skipIf(!enabled)("erasing a contact against a real PostgreSQL database", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let tool: typeof import("@/server/privacy/anonymise-contact");
  let admin = "";
  let manager = "";
  let outsider = "";
  const otherCompany = `co-${TAG}`;
  const contactIds: string[] = [];
  let seq = 0;

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    tool = await import("@/server/privacy/anonymise-contact");
    await prisma.company.upsert({ where: { id: "default-company" }, update: {}, create: { id: "default-company", name: "Test Co", signatureTemplate: "Regards" } });
    await prisma.company.create({ data: { id: otherCompany, name: "Other Co", signatureTemplate: "Regards" } });
    const account = async (role: "ADMIN" | "MANAGER", companyId: string) =>
      (await prisma.account.create({ data: { fullName: `${role} ${TAG}`, email: `${role.toLowerCase()}-${companyId}-${TAG}@example.test`, role, status: "ACTIVE", companyId } })).id;
    admin = await account("ADMIN", "default-company");
    manager = await account("MANAGER", "default-company");
    outsider = await account("ADMIN", otherCompany);
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.contactInquiry.deleteMany({ where: { OR: [{ matchedContactId: { in: contactIds } }, { message: { contains: TAG } }] } });
    // (Audit entries stay: the database makes them append-only.)
    await prisma.contact.deleteMany({ where: { id: { in: contactIds } } });
    await prisma.subscriber.deleteMany({ where: { email: { contains: TAG } } });
    await prisma.$disconnect();
  });

  async function person(booking: "CONFIRMED" | "PENDING_TICKETING" | null = "CONFIRMED") {
    const n = ++seq;
    const email = `person${n}-${TAG}@example.test`;
    const contact = await prisma.contact.create({
      data: {
        firstName: "Marisol",
        lastName: `Quintero${n}`,
        primaryEmail: email,
        primaryPhone: "+14155550188",
        companyId: "default-company",
        emails: { create: [{ email, type: "PERSONAL", isPrimary: true }] },
        phones: { create: [{ number: "+14155550188", type: "MOBILE", isPrimary: true }] },
      },
    });
    contactIds.push(contact.id);
    const lead = await prisma.lead.create({ data: { contactId: contact.id, status: "QUOTED", source: "OTHER", notes: `${TAG} Marisol prefers aisle seats` } });
    await prisma.leadSubmissionInfo.create({ data: { leadId: lead.id, ipAddress: "203.0.113.9", city: "Oakland", country: "United States", latitude: 37.8, longitude: -122.27 } });
    await prisma.leadSubmissionRevision.create({ data: { leadId: lead.id, revision: 1, bodySha256: "a".repeat(64), data: { firstName: "Marisol", email }, outcome: "created", createdContact: true } });
    await prisma.note.create({ data: { leadId: lead.id, contactId: contact.id, body: `${TAG} called Marisol` } });
    await prisma.activity.create({ data: { contactId: contact.id, leadId: lead.id, type: "NOTE", description: `Marisol Quintero called`, metadata: { email } } });
    await prisma.contactInquiry.create({ data: { companyId: "default-company", firstName: "Marisol", lastName: "Quintero", email: email.toUpperCase(), phone: "+14155550188", subject: "GENERAL_INQUIRY", message: `${TAG} my passport expires soon`, source: "BUSINESS_FLIGHTS_WEBSITE" } });
    await prisma.subscriber.create({ data: { companyId: "default-company", email, status: "SUBSCRIBED", firstName: "Marisol" } });
    const quote = await prisma.quote.create({
      data: { quoteNumber: `Q-${TAG}-${n}`, secureToken: `tok-${TAG}-${n}`, leadId: lead.id, contactId: contact.id, status: booking ? "SIGNED" : "SENT", currency: "USD", adults: 1, adultPrice: 500, total: 500, internalNotes: "Marisol asked for a discount" },
    });
    if (booking) {
      await prisma.booking.create({
        data: {
          quoteId: quote.id,
          leadId: lead.id,
          contactId: contact.id,
          bookingReference: `R${randomBytes(4).toString("hex").toUpperCase()}`,
          status: booking,
          contactPhone: "+14155550188",
          contactEmail: email,
          billingAddress: "1 Test Street",
          billingCity: "Oakland",
          billingState: "CA",
          billingZip: "94607",
          billingCountry: "US",
          totalAmount: 500,
          passengers: { create: [{ firstName: "Marisol", lastName: "Quintero" }] },
          signature: { create: { signedName: "Marisol Quintero", ipAddress: "203.0.113.9" } },
        },
      });
    }
    return { contact, lead, quote, email };
  }

  const erase = (contactId: string, over: Partial<{ actorId: string; confirmation: string }> = {}, env: Record<string, string> = ON) =>
    tool.anonymiseContact(prisma, { contactId, actorId: admin, confirmation: tool.confirmationSentence(contactId), ...over }, env);
  const snapshot = async (contactId: string) => JSON.stringify(await prisma.contact.findUnique({ where: { id: contactId }, include: { emails: true, phones: true, leads: true, quotes: true } }));

  it("the preview lists what would be erased and what is kept, shows no personal detail, and changes nothing", async () => {
    const { contact, email } = await person();
    const before = await snapshot(contact.id);
    const plan = await tool.planContactAnonymisation(prisma, contact.id);
    expect(plan).toMatchObject({ contactId: contact.id, alreadyErased: false, blockers: [], erase: { leads: 1, notes: 1, contactFormMessages: 1, emailAddresses: 1, quoteLinksClosed: 1 } });
    expect(plan!.keep.map((row) => row.what).join("; ")).toMatch(/bookings.*passenger.*signatures/);
    expect(JSON.stringify(plan)).not.toMatch(/Marisol|Quintero|4155550188/);
    expect(JSON.stringify(plan)).not.toContain(email);
    expect(await snapshot(contact.id)).toBe(before);
    expect(await tool.planContactAnonymisation(prisma, "no-such-contact")).toBeNull();
  });

  it("is refused while switched off, without the exact sentence, for a non-Administrator and for another company; nothing changes", async () => {
    const { contact } = await person();
    const before = await snapshot(contact.id);
    expect(await erase(contact.id, {}, {})).toMatchObject({ ok: false, error: expect.stringMatching(/switched off/) });
    expect(await erase(contact.id, {}, { CONTACT_ANONYMISATION_ENABLED: "true" })).toMatchObject({ ok: false });
    expect(await erase(contact.id, { confirmation: "ERASE" })).toMatchObject({ ok: false, error: expect.stringMatching(/give exactly/) });
    expect(await erase(contact.id, { actorId: manager })).toMatchObject({ ok: false, error: expect.stringMatching(/Administrator/) });
    expect(await erase(contact.id, { actorId: "nobody" })).toMatchObject({ ok: false });
    expect(await erase(contact.id, { actorId: outsider })).toEqual({ ok: false, error: "Contact not found." });
    expect(await snapshot(contact.id)).toBe(before);
    expect(await prisma.auditLog.count({ where: { entityId: contact.id } })).toBe(0);
  });

  it("is refused while a booking is still in progress", async () => {
    const { contact } = await person("PENDING_TICKETING");
    const result = await erase(contact.id);
    expect(result).toMatchObject({ ok: false, plan: { blockers: [expect.stringMatching(/booking/)] } });
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } })).firstName).toBe("Marisol");
  });

  it("erases the person's details, keeps the booking records, stops e-mail, closes quote links, audits without personal data, and cannot run twice", async () => {
    const { contact, lead, quote, email } = await person();
    const result = await erase(contact.id);
    expect(result).toMatchObject({ ok: true, optOutsRecorded: 1 });

    expect(await prisma.contact.findUniqueOrThrow({ where: { id: contact.id }, include: { emails: true, phones: true } })).toMatchObject({ firstName: "[erased]", lastName: "", primaryEmail: null, primaryPhone: null, emails: [], phones: [] });
    expect(await prisma.leadSubmissionInfo.findFirstOrThrow({ where: { leadId: lead.id } })).toMatchObject({ ipAddress: null, city: null, country: null, latitude: null, longitude: null });
    expect(await prisma.leadSubmissionRevision.findFirstOrThrow({ where: { leadId: lead.id } })).toMatchObject({ data: {}, bodySha256: "[erased]" });
    const text = JSON.stringify([
      await prisma.lead.findMany({ where: { id: lead.id } }),
      await prisma.note.findMany({ where: { leadId: lead.id } }),
      await prisma.activity.findMany({ where: { contactId: contact.id } }),
      await prisma.contactInquiry.findMany({ where: { companyId: "default-company", message: "[erased]" } }),
      await prisma.auditLog.findMany({ where: { entityId: contact.id } }),
      result,
    ]);
    expect(text).not.toMatch(/Marisol|Quintero|passport|4155550188/);
    expect(text.toLowerCase()).not.toContain(email.toLowerCase());
    expect(await prisma.contactInquiry.count({ where: { message: { contains: `${TAG} my passport` }, email: { contains: email, mode: "insensitive" } } })).toBe(0);

    // Kept: the financial and signed records, still complete.
    const booking = await prisma.booking.findUniqueOrThrow({ where: { quoteId: quote.id }, include: { passengers: true, signature: true } });
    expect(booking).toMatchObject({ contactEmail: email, billingAddress: "1 Test Street", passengers: [{ firstName: "Marisol" }], signature: { signedName: "Marisol Quintero" } });
    const closed = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
    expect(closed.secureToken).not.toBe(quote.secureToken);
    expect(closed.linkExpiresAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(closed.internalNotes).toBeNull();
    expect(await prisma.subscriber.findFirstOrThrow({ where: { email } })).toMatchObject({ status: "SUPPRESSED", suppressionReason: "MANUAL", firstName: null });
    expect(await prisma.auditLog.findMany({ where: { entityId: contact.id } })).toMatchObject([{ actorId: admin, action: "CONTACT_ANONYMISED" }]);

    expect(await erase(contact.id)).toMatchObject({ ok: false, error: expect.stringMatching(/already been erased/) });
    expect(await prisma.auditLog.count({ where: { entityId: contact.id } })).toBe(1);
  });

  it("leaves other people's records alone", async () => {
    const first = await person();
    const second = await person();
    expect((await erase(first.contact.id)).ok).toBe(true);
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: second.contact.id } })).toMatchObject({ firstName: "Marisol", primaryEmail: second.email });
    expect((await prisma.note.findFirstOrThrow({ where: { leadId: second.lead.id } })).body).toContain("called Marisol");
    expect((await prisma.subscriber.findFirstOrThrow({ where: { email: second.email } })).status).toBe("SUBSCRIBED");
  });
});
