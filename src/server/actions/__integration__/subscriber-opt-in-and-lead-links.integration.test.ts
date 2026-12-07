// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

// REAL-DATABASE tests for: (1) the "add to the subscribers list" tick boxes of bulk contact import and the New Lead dialog (never overriding an unsubscribe or a
// suppression, never duplicating, retry-safe, company-scoped); (2) which leads a customer name in the Quotes/Bookings lists may link to; (3) how a lead's origin
// is resolved. Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
}

type Role = "ADMIN" | "MANAGER" | "TRAVEL_AGENT" | "MARKETING_AGENT";
type Actor = { id: string; role: Role; companyId: string; fullName: string; email: string; status: string; paymentPermissions: string[]; bookingPermissions: string[]; sessionCreatedAt: Date };
let currentActor: Actor | null = null;
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => currentActor) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const TAG = `sub${Date.now()}`;
const OTHER_COMPANY = `company-${TAG}`;
const addr = (n: string) => `${n}-${TAG}@example.test`;

describe.skipIf(!enabled)("subscribers tick boxes, customer-to-lead links and lead origin - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let bulk: typeof import("../bulk-contacts");
  let leads: typeof import("../leads");
  let optIn: typeof import("@/server/subscriber-opt-in");
  let links: typeof import("@/server/queries/lead-links");
  let origin: typeof import("@/server/queries/lead-origin");
  const actors: Record<string, Actor> = {};
  let airports: number[] = [];
  const contactIds: string[] = [];

  async function account(name: string, role: Role, companyId = "default-company") {
    const a = await prisma.account.create({ data: { fullName: name, email: addr(name.toLowerCase()), role, status: "ACTIVE", companyId } });
    actors[name] = { id: a.id, role, companyId, fullName: name, email: a.email, status: "ACTIVE", paymentPermissions: [], bookingPermissions: [], sessionCreatedAt: new Date() };
  }
  const as = (name: string | null) => {
    currentActor = name ? actors[name] : null;
  };
  const subscriber = (email: string, companyId = "default-company") => prisma.subscriber.findFirst({ where: { companyId, email: { equals: email, mode: "insensitive" } } });
  const row = (id: string, email: string, last = `${TAG}Row`) => ({ clientId: id, firstName: "Sub", lastName: last, emails: [email], phones: [] as string[] });
  const batchKey = () => `batch-${crypto.randomUUID()}`;
  const newLead = (email: string, extra: Record<string, unknown> = {}) => ({
    firstName: "Lead", lastName: `${TAG}Lead`, phone: `+1213${String(5_000_000 + Math.floor(Math.random() * 999_999))}`, email, departureAirportId: airports[0], arrivalAirportId: airports[1],
    departureDate: "2027-01-10", tripType: "ONE_WAY" as const, cabinClass: "ECONOMY" as const, adults: 1, children: 0, infants: 0, source: "WEBSITE" as const, priority: "MEDIUM" as const, ...extra,
  });

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    bulk = await import("../bulk-contacts");
    leads = await import("../leads");
    optIn = await import("@/server/subscriber-opt-in");
    links = await import("@/server/queries/lead-links");
    origin = await import("@/server/queries/lead-origin");
    await prisma.company.upsert({ where: { id: "default-company" }, update: {}, create: { id: "default-company", name: "Test Co", signatureTemplate: "Regards" } });
    await prisma.company.create({ data: { id: OTHER_COMPANY, name: "Other Co", signatureTemplate: "Regards" } });
    await account("Admin", "ADMIN");
    await account("AgentA", "TRAVEL_AGENT");
    await account("AgentB", "TRAVEL_AGENT");
    await account("Marketer", "MARKETING_AGENT");
    await account("Outsider", "ADMIN", OTHER_COMPANY);
    airports = (await prisma.airport.findMany({ take: 2, select: { id: true } })).map((a) => a.id);
    expect(airports).toHaveLength(2);
  });

  afterAll(async () => {
    if (!prisma) return;
    const accountIds = Object.values(actors).map((a) => a.id);
    const contacts = await prisma.contact.findMany({ where: { OR: [{ lastName: { startsWith: TAG } }, { id: { in: contactIds } }] }, select: { id: true } });
    const ids = contacts.map((c) => c.id);
    await prisma.auditLog.deleteMany({ where: { actorId: { in: accountIds } } }).catch(() => undefined);
    await prisma.activity.deleteMany({ where: { OR: [{ actorId: { in: accountIds } }, { contactId: { in: ids } }] } });
    await prisma.leadSegment.deleteMany({ where: { lead: { contactId: { in: ids } } } });
    await prisma.lead.deleteMany({ where: { contactId: { in: ids } } });
    await prisma.note.deleteMany({ where: { contactId: { in: ids } } });
    await prisma.contact.deleteMany({ where: { id: { in: ids } } });
    await prisma.subscriber.deleteMany({ where: { email: { contains: TAG, mode: "insensitive" } } });
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
    await prisma.company.deleteMany({ where: { id: OTHER_COMPANY } });
    await prisma.$disconnect();
  });

  describe("offerAddressesToSubscribers", () => {
    it("adds only new, valid, de-duplicated addresses and counts the rest without repeating them", async () => {
      const fresh = addr("fresh");
      const out = await optIn.offerAddressesToSubscribers({
        companyId: "default-company",
        addresses: [fresh, fresh.toUpperCase(), "not-an-address", "", null, undefined],
        source: "crm_test",
        actorId: actors.Admin.id,
        entity: { type: "Company", id: "default-company" },
      });
      expect(out).toEqual({ added: 1, alreadySubscribed: 0, optedOut: 0, skipped: 2 });
      const stored = await subscriber(fresh);
      expect(stored?.status).toBe("SUBSCRIBED");
      expect(stored?.email).toBe(fresh.toLowerCase());
      expect(stored?.source).toBe("crm_test");
    });

    it("an address already subscribed is left exactly as it was, whatever its letter case", async () => {
      const email = addr("already");
      const existing = await prisma.subscriber.create({ data: { companyId: "default-company", email: email.toUpperCase(), source: "website", firstName: "Keep" } });
      const out = await optIn.offerAddressesToSubscribers({ companyId: "default-company", addresses: [email], source: "crm_test", actorId: actors.Admin.id, entity: { type: "Company", id: "default-company" } });
      expect(out).toEqual({ added: 0, alreadySubscribed: 1, optedOut: 0, skipped: 0 });
      const after = await prisma.subscriber.findUnique({ where: { id: existing.id } });
      expect(after).toMatchObject({ email: email.toUpperCase(), source: "website", firstName: "Keep", status: "SUBSCRIBED" });
      expect(await prisma.subscriber.count({ where: { email: { equals: email, mode: "insensitive" } } })).toBe(1);
    });

    it("never re-subscribes an address that unsubscribed or is suppressed, and never changes that record", async () => {
      const gone = addr("gone");
      const blocked = addr("blocked");
      const unsub = await prisma.subscriber.create({ data: { companyId: "default-company", email: gone, status: "UNSUBSCRIBED", unsubscribedAt: new Date("2026-01-01"), unsubscribeReasonCategory: "too_many" } });
      const supp = await prisma.subscriber.create({ data: { companyId: "default-company", email: blocked, status: "SUPPRESSED", suppressionReason: "COMPLAINT", suppressedAt: new Date("2026-02-02") } });
      const out = await optIn.offerAddressesToSubscribers({ companyId: "default-company", addresses: [gone, blocked.toUpperCase()], source: "crm_test", actorId: actors.Admin.id, entity: { type: "Company", id: "default-company" } });
      expect(out).toEqual({ added: 0, alreadySubscribed: 0, optedOut: 2, skipped: 0 });
      expect(await prisma.subscriber.findUnique({ where: { id: unsub.id } })).toMatchObject({ status: "UNSUBSCRIBED", unsubscribeReasonCategory: "too_many" });
      expect(await prisma.subscriber.findUnique({ where: { id: supp.id } })).toMatchObject({ status: "SUPPRESSED", suppressionReason: "COMPLAINT" });
    });

    it("is company-scoped: the same address in another company's list is untouched and does not block this company", async () => {
      const shared = addr("shared");
      await prisma.subscriber.create({ data: { companyId: OTHER_COMPANY, email: shared, status: "UNSUBSCRIBED" } });
      const out = await optIn.offerAddressesToSubscribers({ companyId: "default-company", addresses: [shared], source: "crm_test", actorId: actors.Admin.id, entity: { type: "Company", id: "default-company" } });
      expect(out.added).toBe(1);
      expect((await subscriber(shared, OTHER_COMPANY))?.status).toBe("UNSUBSCRIBED");
      expect((await subscriber(shared, "default-company"))?.status).toBe("SUBSCRIBED");
    });

    it("offering the same addresses twice creates nothing the second time", async () => {
      const email = addr("twice");
      const input = { companyId: "default-company", addresses: [email], source: "crm_test", actorId: actors.Admin.id, entity: { type: "Company" as const, id: "default-company" } };
      expect((await optIn.offerAddressesToSubscribers(input)).added).toBe(1);
      expect(await optIn.offerAddressesToSubscribers(input)).toMatchObject({ added: 0, alreadySubscribed: 1 });
      expect(await prisma.subscriber.count({ where: { email: { equals: email, mode: "insensitive" } } })).toBe(1);
    });

    it("writes counts, never addresses, to the audit log", async () => {
      const email = addr("audited");
      await optIn.offerAddressesToSubscribers({ companyId: "default-company", addresses: [email], source: "crm_test", actorId: actors.Admin.id, entity: { type: "Company", id: "default-company" } });
      const log = await prisma.auditLog.findFirst({ where: { actorId: actors.Admin.id, action: "SUBSCRIBERS_OFFERED_BY_STAFF" }, orderBy: { createdAt: "desc" } });
      expect(log).toBeTruthy();
      expect(JSON.stringify(log)).not.toContain(email);
    });
  });

  describe("bulk contact import", () => {
    it("unticked: creates the contacts and no subscriber", async () => {
      as("Admin");
      const email = addr("bulk-off");
      const out = await bulk.bulkCreateContacts([row("r1", email)], { addToSubscribers: false, batchKey: batchKey() });
      expect(out.created).toBe(1);
      expect(out.subscribers).toBeUndefined();
      expect(await subscriber(email)).toBeNull();
    });

    it("an options argument is optional: the old call shape neither subscribes nor fails", async () => {
      as("Admin");
      const email = addr("bulk-legacy");
      const out = await bulk.bulkCreateContacts([row("r1", email)]);
      expect(out.created).toBe(1);
      expect(await subscriber(email)).toBeNull();
    });

    it("only a real true subscribes (a truthy string does not)", async () => {
      as("Admin");
      const email = addr("bulk-truthy");
      await bulk.bulkCreateContacts([row("r1", email)], { addToSubscribers: "yes" as unknown as boolean });
      expect(await subscriber(email)).toBeNull();
    });

    it("ticked: adds new addresses, leaves an unsubscribed one alone, and reports counts", async () => {
      as("Admin");
      const fresh = addr("bulk-on");
      const optedOut = addr("bulk-optout");
      await prisma.subscriber.create({ data: { companyId: "default-company", email: optedOut, status: "UNSUBSCRIBED" } });
      const out = await bulk.bulkCreateContacts([row("a", fresh), row("b", optedOut)], { addToSubscribers: true, batchKey: batchKey() });
      expect(out.created).toBe(2);
      expect(out.subscribers).toEqual({ added: 1, alreadySubscribed: 0, optedOut: 1, skipped: 0 });
      expect((await subscriber(fresh))?.status).toBe("SUBSCRIBED");
      expect((await subscriber(optedOut))?.status).toBe("UNSUBSCRIBED");
    });

    it("sending the same batch again creates no second contact and no second subscriber", async () => {
      as("Admin");
      const email = addr("bulk-retry");
      const key = batchKey();
      const first = await bulk.bulkCreateContacts([row("r1", email, `${TAG}Retry`)], { addToSubscribers: true, batchKey: key });
      const second = await bulk.bulkCreateContacts([row("r1", email, `${TAG}Retry`)], { addToSubscribers: true, batchKey: key });
      expect(first.created).toBe(1);
      expect(second).toMatchObject({ created: 0, repeated: true });
      expect(await prisma.contact.count({ where: { lastName: `${TAG}Retry` } })).toBe(1);
      expect(await prisma.subscriber.count({ where: { email: { equals: email, mode: "insensitive" } } })).toBe(1);
    });

    it("two simultaneous sends of the same batch create it once", async () => {
      as("Admin");
      const email = addr("bulk-race");
      const key = batchKey();
      const rows = [row("r1", email, `${TAG}Race`)];
      const results = await Promise.all([bulk.bulkCreateContacts(rows, { batchKey: key }), bulk.bulkCreateContacts(rows, { batchKey: key })]);
      expect(results.map((r) => r.created).sort()).toEqual([0, 1]);
      expect(await prisma.contact.count({ where: { lastName: `${TAG}Race` } })).toBe(1);
    });

    it("rejects a malformed options argument and every role that may not bulk import", async () => {
      as("Admin");
      await expect(bulk.bulkCreateContacts([row("r1", addr("x"))], "nope" as never)).rejects.toThrow();
      as("AgentA");
      await expect(bulk.bulkCreateContacts([row("r1", addr("y"))], { addToSubscribers: true })).rejects.toThrow(/Admins and Managers/);
      expect(await subscriber(addr("y"))).toBeNull();
    });

    it("subscribes into the importing person's own company only", async () => {
      as("Outsider");
      const email = addr("bulk-other");
      await bulk.bulkCreateContacts([row("r1", email, `${TAG}Other`)], { addToSubscribers: true });
      expect(await subscriber(email, OTHER_COMPANY)).toBeTruthy();
      expect(await subscriber(email, "default-company")).toBeNull();
    });
  });

  describe("New Lead dialog", () => {
    it("ticked: the lead is created and the typed address is offered to the list", async () => {
      as("Admin");
      const email = addr("lead-on");
      const out = await leads.createLead(newLead(email, { addToSubscribers: true }));
      contactIds.push(out.contactId);
      expect(out.leadId).toBeTruthy();
      expect(out.subscription).toEqual({ added: 1, alreadySubscribed: 0, optedOut: 0, skipped: 0 });
      expect((await subscriber(email))?.status).toBe("SUBSCRIBED");
    });

    it("unticked: the lead is created and the list is not touched", async () => {
      as("Admin");
      const email = addr("lead-off");
      const out = await leads.createLead(newLead(email, { addToSubscribers: false }));
      contactIds.push(out.contactId);
      expect(out.leadId).toBeTruthy();
      expect(out.subscription).toBeUndefined();
      expect(await subscriber(email)).toBeNull();
    });

    it("an address that unsubscribed earlier still gets its lead, and stays unsubscribed", async () => {
      as("Admin");
      const email = addr("lead-optout");
      await prisma.subscriber.create({ data: { companyId: "default-company", email, status: "UNSUBSCRIBED" } });
      const out = await leads.createLead(newLead(email, { addToSubscribers: true }));
      contactIds.push(out.contactId);
      expect(out.leadId).toBeTruthy();
      expect(out.subscription).toMatchObject({ added: 0, optedOut: 1 });
      expect((await subscriber(email))?.status).toBe("UNSUBSCRIBED");
    });
  });

  describe("linkableLeadIds", () => {
    let leadA = "";
    let leadB = "";
    let leadOther = "";
    beforeAll(async () => {
      const mk = async (agent: string, companyId = "default-company") => {
        const c = await prisma.contact.create({ data: { firstName: "L", lastName: `${TAG}Link`, companyId } });
        contactIds.push(c.id);
        return (await prisma.lead.create({ data: { contactId: c.id, status: "NEW", source: "PHONE", assignedAgentId: agent } })).id;
      };
      leadA = await mk(actors.AgentA.id);
      leadB = await mk(actors.AgentB.id);
      leadOther = await mk(actors.Outsider.id, OTHER_COMPANY);
    });

    it("an agent can link only their own lead; an Admin every lead of the company, never another company's", async () => {
      expect([...(await links.linkableLeadIds(actors.AgentA, [leadA, leadB, leadOther]))]).toEqual([leadA]);
      expect([...(await links.linkableLeadIds(actors.Admin, [leadA, leadB, leadOther]))].sort()).toEqual([leadA, leadB].sort());
    });

    it("no link for nobody, for a role without the Leads area, for missing ids, or for an unknown id", async () => {
      expect((await links.linkableLeadIds(null, [leadA])).size).toBe(0);
      expect((await links.linkableLeadIds(actors.Marketer, [leadA])).size).toBe(0);
      expect((await links.linkableLeadIds(actors.Admin, [null, undefined, "", "does-not-exist"])).size).toBe(0);
    });
  });

  describe("getLeadOrigin", () => {
    it("a lead an agent typed in is 'manual', even when its source is Website", async () => {
      as("AgentA");
      const created = await leads.createLead(newLead(addr("origin-manual"), { source: "WEBSITE", assignedAgentId: actors.AgentA.id }));
      contactIds.push(created.contactId);
      const found = await origin.getLeadOrigin(created.leadId, actors.Admin);
      expect(found).toEqual({ kind: "manual", creatorName: "AgentA" });
    });

    it("a lead with a website submission record is 'website'; one with no evidence is 'other'", async () => {
      const c = await prisma.contact.create({ data: { firstName: "W", lastName: `${TAG}Origin`, companyId: "default-company" } });
      contactIds.push(c.id);
      const web = await prisma.lead.create({ data: { contactId: c.id, status: "NEW", source: "WEBSITE" } });
      const bare = await prisma.lead.create({ data: { contactId: c.id, status: "NEW", source: "WEBSITE" } });
      await prisma.activity.create({ data: { leadId: web.id, contactId: c.id, type: "LEAD_CREATED", description: "Lead created from website" } });
      expect(await origin.getLeadOrigin(web.id, actors.Admin)).toEqual({ kind: "website" });
      expect(await origin.getLeadOrigin(bare.id, actors.Admin)).toEqual({ kind: "other" });
    });

    it("a lead the viewer cannot see, or nobody signed in, gets null", async () => {
      const c = await prisma.contact.create({ data: { firstName: "N", lastName: `${TAG}Hidden`, companyId: "default-company" } });
      contactIds.push(c.id);
      const lead = await prisma.lead.create({ data: { contactId: c.id, status: "NEW", source: "PHONE", assignedAgentId: actors.AgentB.id } });
      expect(await origin.getLeadOrigin(lead.id, actors.AgentA)).toBeNull();
      expect(await origin.getLeadOrigin(lead.id, null)).toBeNull();
    });
  });
});
