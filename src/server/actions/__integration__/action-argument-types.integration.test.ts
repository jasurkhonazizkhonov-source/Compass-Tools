// @vitest-environment node
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";

// REAL-DATABASE tests for what a Server Action does with an argument that is NOT the type it declares. Every action is a network endpoint and TypeScript types
// are erased at run time, so a direct caller can send a database filter such as { not: "" } where an id belongs. Passed into a query, that stops meaning "this
// record" and starts meaning "every record": a visibility check then matches any one record the caller may see, and the statement after it reads or changes
// everybody's. Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
}

type Role = "ADMIN" | "TRAVEL_AGENT";
type Actor = { id: string; role: Role; companyId: string; fullName: string; email: string; status: string; canEditContactDetails: boolean; paymentPermissions: string[]; bookingPermissions: string[]; sessionCreatedAt: Date };
let currentActor: Actor | null = null;
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => currentActor) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/queries/gmail-connection", () => ({ getGmailConnectionState: vi.fn(async () => "CONNECTED") }));

const TAG = `aat${Date.now()}`;
const OTHER_COMPANY = `company-${TAG}`;
// What a hostile caller sends instead of an id.
const EVERY = { not: "" } as unknown as string;

describe.skipIf(!enabled)("Server Action arguments of the wrong type - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let activity: typeof import("../activity");
  let contacts: typeof import("../contacts");
  const actors: Record<string, Actor> = {};
  type Customer = { contactId: string; leadId: string; phoneId: string; emailId: string; activityId: string };
  const customers: Record<string, Customer> = {};

  async function account(name: string, role: Role, companyId = "default-company") {
    const a = await prisma.account.create({ data: { fullName: name, email: `${name.toLowerCase()}-${TAG}@example.test`, role, status: "ACTIVE", companyId, canEditContactDetails: true, unlimitedCustomerEmailAccess: true } });
    actors[name] = { id: a.id, role, companyId, fullName: name, email: a.email, status: "ACTIVE", canEditContactDetails: true, paymentPermissions: [], bookingPermissions: [], sessionCreatedAt: new Date() };
  }
  async function customer(name: string, owner: string, companyId: string, n: number) {
    const phone = `+1212555${String(Date.now()).slice(-3)}${n}`;
    const email = `${name.toLowerCase()}-customer-${TAG}@example.test`;
    const contact = await prisma.contact.create({
      data: { firstName: name, lastName: `${TAG}Customer`, companyId, ownerId: actors[owner].id, primaryPhone: phone, primaryEmail: email, phones: { create: { number: phone, type: "MOBILE", isPrimary: true } }, emails: { create: { email, type: "PERSONAL", isPrimary: true } } },
      include: { phones: true, emails: true },
    });
    const lead = await prisma.lead.create({ data: { contactId: contact.id, status: "QUOTED", source: "PHONE", assignedAgentId: actors[owner].id } });
    // Two events, oldest first: "load more" returns what is older than the cursor.
    await prisma.activity.create({ data: { contactId: contact.id, leadId: lead.id, type: "NOTE_ADDED", description: `older ${name} ${TAG}`, createdAt: new Date(Date.now() - 60_000 - n * 1000) } });
    const newest = await prisma.activity.create({ data: { contactId: contact.id, leadId: lead.id, type: "NOTE_ADDED", description: `newest ${name} ${TAG}` } });
    customers[name] = { contactId: contact.id, leadId: lead.id, phoneId: contact.phones[0].id, emailId: contact.emails[0].id, activityId: newest.id };
  }
  const as = (name: string) => {
    currentActor = actors[name];
  };
  const snapshot = async () => ({
    phones: await prisma.contactPhone.findMany({ where: { contact: { lastName: `${TAG}Customer` } }, orderBy: { id: "asc" }, select: { id: true, contactId: true, number: true, isPrimary: true } }),
    emails: await prisma.contactEmail.findMany({ where: { contact: { lastName: `${TAG}Customer` } }, orderBy: { id: "asc" }, select: { id: true, contactId: true, email: true, isPrimary: true } }),
    contacts: await prisma.contact.findMany({ where: { lastName: `${TAG}Customer` }, orderBy: { id: "asc" }, select: { id: true, firstName: true, primaryPhone: true, primaryEmail: true } }),
  });

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    activity = await import("../activity");
    contacts = await import("../contacts");
    await prisma.company.upsert({ where: { id: "default-company" }, update: {}, create: { id: "default-company", name: "Test Co", signatureTemplate: "Regards" } });
    await prisma.company.create({ data: { id: OTHER_COMPANY, name: "Other Co", signatureTemplate: "Regards" } });
    await account("Mine", "TRAVEL_AGENT");
    await account("Theirs", "TRAVEL_AGENT");
    await account("Outsider", "ADMIN", OTHER_COMPANY);
    await account("Boss", "ADMIN");
  });

  beforeEach(async () => {
    if (!prisma) return;
    await removeCustomers();
    await customer("Own", "Mine", "default-company", 1);
    await customer("Colleague", "Theirs", "default-company", 2);
    await customer("Foreign", "Outsider", OTHER_COMPANY, 3);
  });

  async function removeCustomers() {
    const ids = (await prisma.contact.findMany({ where: { lastName: `${TAG}Customer` }, select: { id: true } })).map((c) => c.id);
    await prisma.note.deleteMany({ where: { OR: [{ contactId: { in: ids } }, { lead: { contactId: { in: ids } } }] } });
    await prisma.activity.deleteMany({ where: { contactId: { in: ids } } });
    await prisma.contact.deleteMany({ where: { id: { in: ids } } });
  }

  afterAll(async () => {
    if (!prisma) return;
    await removeCustomers();
    await prisma.activity.deleteMany({ where: { actorId: { in: Object.values(actors).map((a) => a.id) } } });
    await prisma.account.deleteMany({ where: { id: { in: Object.values(actors).map((a) => a.id) } } });
    await prisma.company.deleteMany({ where: { id: OTHER_COMPANY } });
    await prisma.$disconnect();
  });

  // The same rule outside the contact screens: records that belong to somebody else, which a filter or a smuggled field must never reach.
  describe("other actions", () => {
    const others = { quoteIds: [] as string[], campaignIds: [] as string[], subscriberIds: [] as string[], inquiryIds: [] as string[], sequenceIds: [] as string[], stepIds: [] as string[] };

    async function removeOthers() {
      await prisma.quote.deleteMany({ where: { id: { in: others.quoteIds } } });
      await prisma.sequence.deleteMany({ where: { id: { in: others.sequenceIds } } });
      await prisma.marketingCampaign.deleteMany({ where: { id: { in: others.campaignIds } } });
      await prisma.subscriber.deleteMany({ where: { id: { in: others.subscriberIds } } });
      await prisma.contactInquiry.deleteMany({ where: { id: { in: others.inquiryIds } } });
      for (const list of Object.values(others)) list.length = 0;
    }

    beforeEach(async () => {
      if (!prisma) return;
      await removeOthers();
      for (const name of ["Own", "Colleague"]) {
        const c = customers[name];
        const owner = actors[name === "Own" ? "Mine" : "Theirs"].id;
        others.quoteIds.push((await prisma.quote.create({ data: { quoteNumber: `Q-${TAG}-${name}`, secureToken: `${TAG}-${name}`, leadId: c.leadId, contactId: c.contactId, agentId: owner, adultPrice: 1000, total: 1000 } })).id);
        const sequence = await prisma.sequence.create({ data: { name: `${TAG} ${name}`, createdById: owner, steps: { create: { order: 0, subject: "Hello", body: "Body", delayMinutes: 0 } } }, include: { steps: true } });
        others.sequenceIds.push(sequence.id);
        others.stepIds.push(sequence.steps[0].id);
        others.campaignIds.push((await prisma.marketingCampaign.create({ data: { companyId: "default-company", name: `${TAG} ${name}`, subject: "News", htmlContent: "<p>News</p>", createdById: actors.Boss.id } })).id);
        others.subscriberIds.push((await prisma.subscriber.create({ data: { companyId: "default-company", email: `${name.toLowerCase()}-subscriber-${TAG}@example.test` } })).id);
      }
      for (const companyId of [OTHER_COMPANY, "default-company"]) {
        others.inquiryIds.push((await prisma.contactInquiry.create({ data: { companyId, firstName: "Someone", lastName: TAG, email: `inquiry-${TAG}@example.test`, subject: "OTHER", message: "Hello" } })).id);
      }
    });
    afterAll(async () => {
      if (prisma) await removeOthers();
    });

    it("a quote filter cannot rewrite another agent's draft price", async () => {
      as("Mine");
      const { updateQuotePricing } = await import("../quotes");
      await updateQuotePricing(EVERY, { adults: 1, children: 0, infants: 0, adultPrice: 1, childPrice: 0, infantPrice: 0, taxes: 0, serviceFee: 0, gratuity: 0 }).catch(() => undefined);
      expect((await prisma.quote.findMany({ where: { id: { in: others.quoteIds } } })).map((q) => Number(q.total))).toEqual([1000, 1000]);
    });

    it("a campaign filter cannot queue every draft", async () => {
      as("Boss");
      const { queueCampaign } = await import("../campaign-delivery");
      await queueCampaign(EVERY).catch(() => undefined);
      expect((await prisma.marketingCampaign.findMany({ where: { id: { in: others.campaignIds } } })).map((c) => c.status)).toEqual(["DRAFT", "DRAFT"]);
    });

    it("a subscriber filter deletes nobody", async () => {
      as("Boss");
      const { deleteSubscriber } = await import("../subscribers");
      await deleteSubscriber(EVERY).catch(() => undefined);
      expect(await prisma.subscriber.count({ where: { id: { in: others.subscriberIds } } })).toBe(2);
    });

    it("an inquiry filter cannot touch another company's inquiry", async () => {
      as("Boss");
      const { markInquiryRead } = await import("../contact-inquiries");
      await markInquiryRead(EVERY, "BUSINESS_FLIGHTS_WEBSITE").catch(() => undefined);
      expect((await prisma.contactInquiry.findUniqueOrThrow({ where: { id: others.inquiryIds[0] } })).readAt).toBeNull();
    });

    it("editing a step cannot move it into another agent's sequence", async () => {
      as("Mine");
      const { updateStep } = await import("../sequences");
      await updateStep(others.stepIds[0], { subject: "Changed", sequenceId: others.sequenceIds[1] } as unknown as { subject: string });
      expect(await prisma.sequenceStep.findUniqueOrThrow({ where: { id: others.stepIds[0] } })).toMatchObject({ subject: "Changed", sequenceId: others.sequenceIds[0] });
      expect(await prisma.sequenceStep.count({ where: { sequenceId: others.sequenceIds[1] } })).toBe(1);
    });

    it("a note cannot be written onto another customer by naming one's own lead", async () => {
      as("Mine");
      const { addNote } = await import("../leads");
      await expect(addNote({ leadId: customers.Own.leadId, contactId: customers.Colleague.contactId, body: "planted" })).rejects.toThrow(/Contact not found/);
      expect(await prisma.note.count({ where: { contactId: customers.Colleague.contactId } })).toBe(0);
      // The ordinary forms still work: a lead alone, and a lead together with its own customer.
      await addNote({ leadId: customers.Own.leadId, body: "on the lead" });
      await addNote({ leadId: customers.Own.leadId, contactId: customers.Own.contactId, body: "on both" });
      expect(await prisma.note.count({ where: { leadId: customers.Own.leadId } })).toBe(2);
    });

    it("the duplicate check does not answer a filter", async () => {
      as("Mine");
      const { findDuplicateContact } = await import("../leads");
      const probes = [[{ startsWith: "+" }, undefined], ["", { not: "" }]] as unknown as Array<[string, string | undefined]>;
      for (const [phone, email] of probes) await expect(findDuplicateContact(phone, email)).rejects.toThrow();
    });
  });

  it.each(["contactId", "leadId"] as const)("older activity is never returned for a %s that is a filter", async (key) => {
    as("Mine");
    const params = { [key]: EVERY, cursor: customers.Own.activityId } as unknown as Parameters<typeof activity.loadMoreActivities>[0];
    const answer = await activity.loadMoreActivities(params).then(
      (r) => r.activities.map((a) => a.description).join(" | "),
      () => "",
    );
    expect(answer).not.toContain("Colleague");
    expect(answer).not.toContain("Foreign");
  });

  it.each([
    ["setPrimaryPhone", () => contacts.setPrimaryPhone(EVERY, customers.Own.phoneId)],
    ["deleteContactPhone", () => contacts.deleteContactPhone(EVERY, customers.Colleague.phoneId)],
    ["deleteContactPhone with both ids", () => contacts.deleteContactPhone(EVERY, EVERY)],
    ["setPrimaryEmail", () => contacts.setPrimaryEmail(EVERY, customers.Own.emailId)],
    ["deleteContactEmail", () => contacts.deleteContactEmail(EVERY, customers.Colleague.emailId)],
    ["deleteContactEmail with both ids", () => contacts.deleteContactEmail(EVERY, EVERY)],
    ["updatePrimaryPhoneNumber", () => contacts.updatePrimaryPhoneNumber(EVERY, "+12125550100")],
    ["updatePrimaryEmailAddress", () => contacts.updatePrimaryEmailAddress(EVERY, `changed-${TAG}@example.test`)],
    ["updateContactField", () => contacts.updateContactField(EVERY, { firstName: "Changed" })],
    ["a filter in the second grant path", () => contacts.deleteContactPhone(customers.Colleague.contactId, customers.Colleague.phoneId, EVERY)],
  ])("%s refuses a filter and changes nothing", async (_name, call) => {
    as("Mine");
    const before = await snapshot();
    await expect(call()).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  });
});
