// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

// REAL-DATABASE tests for the server actions that had none: the "does this customer already exist?" check of the New Lead dialog, the referral and task-link
// search boxes, and bulk contact import. Every export of a "use server" file is callable from the network, so what matters is who may call it and exactly what
// comes back. Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied.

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

const TAG = `lbc${Date.now()}`;
const OTHER_COMPANY = `company-${TAG}`;
const digits = String(Date.now()).slice(-4);
const OWNED_PHONE = `+1212555${digits}`;

describe.skipIf(!enabled)("lookup actions and bulk contact import - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let leads: typeof import("../leads");
  let tasks: typeof import("../tasks");
  let bulk: typeof import("../bulk-contacts");
  const actors: Record<string, Actor> = {};
  let ownedContactId = "";

  async function account(name: string, role: Role, companyId = "default-company") {
    const a = await prisma.account.create({ data: { fullName: name, email: `${name.toLowerCase()}-${TAG}@example.test`, role, status: "ACTIVE", companyId } });
    actors[name] = { id: a.id, role, companyId, fullName: name, email: a.email, status: "ACTIVE", paymentPermissions: [], bookingPermissions: [], sessionCreatedAt: new Date() };
  }
  const as = (name: string | null) => {
    currentActor = name ? actors[name] : null;
  };
  const contactCount = () => prisma.contact.count({ where: { lastName: { startsWith: TAG } } });

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    leads = await import("../leads");
    tasks = await import("../tasks");
    bulk = await import("../bulk-contacts");
    await prisma.company.upsert({ where: { id: "default-company" }, update: {}, create: { id: "default-company", name: "Test Co", signatureTemplate: "Regards" } });
    await prisma.company.create({ data: { id: OTHER_COMPANY, name: "Other Co", signatureTemplate: "Regards" } });
    await account("Admin", "ADMIN");
    await account("AgentOwner", "TRAVEL_AGENT");
    await account("AgentOther", "TRAVEL_AGENT");
    await account("Marketer", "MARKETING_AGENT");
    await account("Outsider", "ADMIN", OTHER_COMPANY);
    const contact = await prisma.contact.create({
      data: { firstName: "Private", lastName: `${TAG}Customer`, companyId: "default-company", ownerId: actors.AgentOwner.id, primaryPhone: OWNED_PHONE, primaryEmail: `private-${TAG}@example.test`, phones: { create: { number: OWNED_PHONE, type: "MOBILE", isPrimary: true } }, emails: { create: { email: `private-${TAG}@example.test`, type: "PERSONAL", isPrimary: true } } },
    });
    ownedContactId = contact.id;
    await prisma.lead.create({ data: { contactId: contact.id, status: "QUOTED", source: "WEBSITE", assignedAgentId: actors.AgentOwner.id, notes: `secret note ${TAG}` } });
  });

  afterAll(async () => {
    if (!prisma) return;
    const contacts = await prisma.contact.findMany({ where: { lastName: { startsWith: TAG } }, select: { id: true } });
    const ids = contacts.map((c) => c.id);
    await prisma.activity.deleteMany({ where: { actorId: { in: Object.values(actors).map((a) => a.id) } } });
    await prisma.note.deleteMany({ where: { contactId: { in: ids } } });
    await prisma.contact.deleteMany({ where: { id: { in: ids } } });
    await prisma.account.deleteMany({ where: { id: { in: Object.values(actors).map((a) => a.id) } } });
    await prisma.company.deleteMany({ where: { id: OTHER_COMPANY } });
    await prisma.$disconnect();
  });

  describe("findDuplicateContact", () => {
    it("tells an agent who may not see the customer only that there is one and who owns it - no name, phone, e-mail, lead or note", async () => {
      as("AgentOther");
      const found = await leads.findDuplicateContact(OWNED_PHONE, undefined);
      expect(found).toEqual({ firstName: null, lastName: null, owner: { id: actors.AgentOwner.id, fullName: "AgentOwner" } });
      const text = JSON.stringify(found);
      for (const secret of ["Private", `${TAG}Customer`, OWNED_PHONE, `private-${TAG}@example.test`, "secret note", "QUOTED"]) expect(text).not.toContain(secret);
    });

    it.each(["AgentOwner", "Admin"])("%s, who may see the customer, also gets the name and nothing more", async (name) => {
      as(name);
      expect(await leads.findDuplicateContact(OWNED_PHONE, undefined)).toEqual({ firstName: "Private", lastName: `${TAG}Customer`, owner: { id: actors.AgentOwner.id, fullName: "AgentOwner" } });
    });

    it("matches by e-mail too, with the same narrow answer", async () => {
      as("Admin");
      expect(Object.keys((await leads.findDuplicateContact("", `private-${TAG}@example.test`)) ?? {}).sort()).toEqual(["firstName", "lastName", "owner"]);
    });

    it.each([
      ["no session", null],
      ["a role with neither Leads nor Contacts", "Marketer"],
      ["another company", "Outsider"],
    ])("%s learns nothing", async (_label, name) => {
      as(name);
      expect(await leads.findDuplicateContact(OWNED_PHONE, `private-${TAG}@example.test`)).toBeNull();
    });
  });

  describe("search boxes follow record visibility", () => {
    it("referral search: the owner and an Administrator find the customer; another agent, another company and no session do not", async () => {
      for (const [name, expected] of [["AgentOwner", 1], ["Admin", 1], ["AgentOther", 0], ["Outsider", 0], [null, 0]] as const) {
        as(name);
        expect((await leads.searchContactsForReferralAction(`${TAG}Customer`)).length, String(name)).toBe(expected);
      }
    });

    it("task-link search: only leads the caller can see, with an empty query too", async () => {
      for (const [name, expected] of [["AgentOwner", 1], ["AgentOther", 0], ["Outsider", 0], [null, 0]] as const) {
        as(name);
        expect((await tasks.searchLeadsForTaskLinkAction(`${TAG}Customer`)).length, String(name)).toBe(expected);
      }
      as("AgentOther");
      expect(await tasks.searchLeadsForTaskLinkAction("")).toEqual([]);
    });
  });

  describe("bulk contact import", () => {
    const row = (n: number, extra: Partial<import("../bulk-contacts").BulkContactRowInput> = {}) => ({ clientId: `r${n}`, firstName: "Bulk", lastName: `${TAG}Row${n}`, emails: [`row${n}-${TAG}@example.test`], phones: [], ...extra });

    it.each(["AgentOwner", "Marketer", null])("%s may neither preview nor create, and nothing is written", async (name) => {
      as(name);
      const before = await contactCount();
      await expect(bulk.previewBulkContacts([row(1)])).rejects.toThrow(/Only Admins and Managers/);
      await expect(bulk.bulkCreateContacts([row(1)])).rejects.toThrow(/Only Admins and Managers/);
      expect(await contactCount()).toBe(before);
    });

    it("preview reports duplicates (on file and inside the paste) and writes nothing", async () => {
      as("Admin");
      const before = await contactCount();
      const out = await bulk.previewBulkContacts([row(1, { emails: [`PRIVATE-${TAG}@example.test`] }), row(2, { emails: [`twin-${TAG}@example.test`] }), row(3, { emails: [`twin-${TAG}@example.test`] }), row(4, { emails: ["not-an-address"] })]);
      expect(out[0].possibleDuplicates.join()).toContain("already exists");
      expect(out[1].possibleDuplicates.join()).toContain("more than once");
      expect(out[3].issues.map((i) => i.field)).toEqual(["email"]);
      expect(await contactCount()).toBe(before);
    });

    it("an address stored in capital letters is still reported as already on file", async () => {
      as("Admin");
      const contact = await prisma.contact.create({ data: { firstName: "Old", lastName: `${TAG}Mixed`, companyId: "default-company", emails: { create: { email: `Mixed.Case-${TAG}@Example.TEST`, type: "PERSONAL", isPrimary: true } } } });
      const out = await bulk.previewBulkContacts([row(10, { emails: [`mixed.case-${TAG}@example.test`] }), row(11, { emails: [`mixed_case-${TAG}@example.test`] })]);
      expect(out[0].possibleDuplicates.join()).toContain("already exists");
      expect(out[1].possibleDuplicates).toEqual([]); // a look-alike address is a different one
      await prisma.contact.delete({ where: { id: contact.id } });
    });

    it("more than 2,000 rows are refused by preview and by create, and nothing is written", async () => {
      as("Admin");
      const before = await contactCount();
      const rows = Array.from({ length: 2001 }, (_, i) => row(1000 + i));
      await expect(bulk.previewBulkContacts(rows)).rejects.toThrow(/at most 2,000 contacts/);
      await expect(bulk.bulkCreateContacts(rows)).rejects.toThrow(/at most 2,000 contacts/);
      expect(await contactCount()).toBe(before);
      expect(await bulk.previewBulkContacts(rows.slice(0, 2000))).toHaveLength(2000);
    }, 60_000);

    it("one invalid row, or an assignee from another company, refuses the whole batch", async () => {
      as("Admin");
      const before = await contactCount();
      await expect(bulk.bulkCreateContacts([row(5), row(6, { firstName: "" })])).rejects.toThrow(/validation errors/);
      await expect(bulk.bulkCreateContacts([row(5), row(7, { assignedAgentId: actors.Outsider.id })])).rejects.toThrow(/invalid, hidden, or no longer active/);
      await expect(bulk.bulkCreateContacts([])).rejects.toThrow(/No contacts/);
      expect(await contactCount()).toBe(before);
    });

    it("a valid batch creates each contact in the caller's company with its addresses, numbers, note and owner", async () => {
      as("Admin");
      const result = await bulk.bulkCreateContacts([row(8, { phones: ["+1 212 555 0188"], notes: "  met at a fair  ", assignedAgentId: actors.AgentOther.id }), row(9)]);
      expect(result.created).toBe(2);
      const saved = await prisma.contact.findFirstOrThrow({ where: { lastName: `${TAG}Row8` }, include: { emails: true, phones: true, notes: true } });
      expect(saved).toMatchObject({ companyId: "default-company", ownerId: actors.AgentOther.id, primaryEmail: `row8-${TAG}@example.test`, primaryPhone: "+12125550188" });
      expect(saved.emails.map((e) => e.isPrimary)).toEqual([true]);
      expect(saved.phones.map((p) => p.number)).toEqual(["+12125550188"]);
      expect(saved.notes.map((n) => n.body)).toEqual(["met at a fair"]);
      expect((await prisma.contact.findFirstOrThrow({ where: { lastName: `${TAG}Row9` } })).ownerId).toBeNull();
    });
  });

  it("the customer used above is untouched by every lookup", async () => {
    expect(await prisma.lead.count({ where: { contactId: ownedContactId } })).toBe(1);
  });
});
