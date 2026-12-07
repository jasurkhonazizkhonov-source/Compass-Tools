// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

// REAL-DATABASE check of the "sales area" rule: Ticketing Agent, Flight Expert and Marketing Agent have no Leads, Contacts or Tasks area (lib/permissions;
// docs/SECURITY_POSTURE.md), and a Server Action is a network endpoint, so each action must refuse them itself. The records here are deliberately assigned to the
// very person calling (left over from an earlier role), so record visibility would allow them: only the role check can refuse.
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
}

type Actor = Record<string, unknown> & { id: string; role: string; companyId: string };
let currentActor: Actor | null = null;
const outbound = vi.hoisted(() => [] as unknown[]);
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => currentActor), DEV_ACCOUNT_COOKIE: "compass_dev_account" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }) }));
vi.mock("@/server/email/service", () => ({ sendEmail: vi.fn(async (args: unknown) => (outbound.push(args), { ok: true, messageId: "test" })) }));
vi.mock("@/server/email/gmail-send", () => ({
  checkGmailSendReadiness: vi.fn(async () => ({ ready: true, verified: true })),
  sendViaGmail: vi.fn(async (args: unknown) => (outbound.push(args), { ok: true, messageId: "test" })),
}));
vi.mock("@/server/queries/gmail-connection", () => ({ getGmailConnectionState: vi.fn(async () => "CONNECTED") }));

const TAG = `area${Date.now()}`;
const COMPANY = `co-${TAG}`;
const WITHOUT_SALES_AREA = ["TICKETING_AGENT", "FLIGHT_EXPERT", "MARKETING_AGENT"];

describe.skipIf(!enabled)("roles without a Leads, Contacts or Tasks area - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  const actors: Record<string, Actor> = {};
  let airports: number[] = [];
  let round = 0;

  async function account(role: string, extra: Record<string, unknown> = {}, key = role) {
    const row = await prisma.account.create({ data: { fullName: key, email: `${key.toLowerCase()}-${TAG}@example.test`, role: role as never, status: "ACTIVE", companyId: COMPANY, ...extra } });
    actors[key] = { id: row.id, role, companyId: COMPANY, fullName: key, email: row.email, phone: null, status: "ACTIVE", sessionCreatedAt: new Date(), paymentPermissions: [], bookingPermissions: [], canEditContactDetails: false, ...extra };
  }

  /** One customer with a lead, notes, an activity and a task, all belonging to `ownerKey`. */
  async function records(ownerKey: string) {
    const n = ++round;
    const owner = actors[ownerKey].id;
    const email = `${TAG}-${n}@example.test`;
    const contact = await prisma.contact.create({
      data: { firstName: "Area", lastName: `Customer${n}`, companyId: COMPANY, ownerId: owner, primaryEmail: email, emails: { create: { email, type: "PERSONAL", isPrimary: true } } },
      include: { emails: true },
    });
    const lead = await prisma.lead.create({ data: { contactId: contact.id, status: "QUOTED", source: "PHONE", tripType: "MULTI_CITY", assignedAgentId: owner, segments: { create: { sequence: 1 } } } });
    const leadNote = await prisma.note.create({ data: { leadId: lead.id, authorId: owner, body: "lead note" } });
    const contactNote = await prisma.note.create({ data: { contactId: contact.id, authorId: owner, body: "contact note" } });
    await prisma.activity.create({ data: { contactId: contact.id, leadId: lead.id, type: "NOTE_ADDED", description: "older", createdAt: new Date(Date.now() - 60_000) } });
    const activity = await prisma.activity.create({ data: { contactId: contact.id, leadId: lead.id, type: "NOTE_ADDED", description: "newer" } });
    const task = await prisma.task.create({ data: { title: "task", contactId: contact.id, leadId: lead.id, assigneeId: owner } });
    return { contact: contact.id, emailId: contact.emails[0].id, lead: lead.id, leadNote: leadNote.id, contactNote: contactNote.id, activity: activity.id, task: task.id };
  }
  type Records = Awaited<ReturnType<typeof records>>;

  async function snapshot(r: Records) {
    return JSON.stringify([
      await prisma.contact.findUnique({ where: { id: r.contact }, include: { phones: true, emails: true } }),
      await prisma.lead.findMany({ where: { contactId: r.contact }, orderBy: { id: "asc" }, include: { segments: true } }),
      await prisma.note.findMany({ where: { OR: [{ contactId: r.contact }, { leadId: r.lead }] }, orderBy: { id: "asc" } }),
      await prisma.activity.count({ where: { contactId: r.contact } }),
      await prisma.task.findMany({ where: { OR: [{ contactId: r.contact }, { leadId: r.lead }] }, orderBy: { id: "asc" } }),
      await prisma.customerEmailRevealEvent.count({ where: { contactId: r.contact } }),
      await prisma.contact.count({ where: { companyId: COMPANY } }),
    ]);
  }

  async function requests(r: Records): Promise<[string, () => Promise<unknown>][]> {
    const leads = await import("../leads");
    const contacts = await import("../contacts");
    const tasks = await import("../tasks");
    const { loadMoreActivities } = await import("../activity");
    const { revealContactEmails } = await import("../customer-email");
    const mail = { subject: "Hello", body: "Hello", recipientIds: [r.emailId] };
    const newLead = {
      firstName: "New", lastName: "Customer", phone: `+1213${String(5_550_000 + round * 7)}`, email: `new-${round}-${TAG}@example.test`, departureAirportId: airports[0], arrivalAirportId: airports[1],
      departureDate: "2027-01-10", returnDate: "2027-01-20", tripType: "ROUND_TRIP" as const, cabinClass: "BUSINESS" as const, adults: 1, children: 0, infants: 0, source: "PHONE" as const, priority: "MEDIUM" as const,
    };
    return [
      ["createLead for a new customer", () => leads.createLead(newLead)],
      ["createLead for the customer", () => leads.createLead({ ...newLead, contactId: r.contact })],
      ["updateLeadStatus", () => leads.updateLeadStatus(r.lead, "IN_PROCESS")],
      ["updateLeadField", () => leads.updateLeadField(r.lead, { notes: "changed" })],
      ["setLeadSegments", () => leads.setLeadSegments(r.lead, [{ departureAirportId: airports[1], arrivalAirportId: airports[0], departureDate: "2027-02-01" }])],
      ["addNote on the lead", () => leads.addNote({ leadId: r.lead, body: "added" })],
      ["addNote on the contact", () => leads.addNote({ contactId: r.contact, body: "added" })],
      ["updateNote lead", () => leads.updateNote(r.leadNote, "changed", {})],
      ["updateNote contact", () => leads.updateNote(r.contactNote, "changed", {})],
      ["deleteNote", () => leads.deleteNote(r.leadNote, {})],
      ["sendLeadEmail", () => leads.sendLeadEmail(r.lead, mail)],
      ["updateContactField", () => contacts.updateContactField(r.contact, { firstName: "Changed" })],
      ["updateContactField through the lead", () => contacts.updateContactField(r.contact, { firstName: "Changed" }, r.lead)],
      ["sendContactEmail", () => contacts.sendContactEmail(r.contact, mail)],
      ["loadMoreActivities lead", () => loadMoreActivities({ leadId: r.lead, cursor: r.activity })],
      ["loadMoreActivities contact", () => loadMoreActivities({ contactId: r.contact, cursor: r.activity })],
      ["revealContactEmails", () => revealContactEmails(r.contact, r.lead)],
      ["createTask on the lead", () => tasks.createTask({ leadId: r.lead, title: "added" })],
      ["createTask on the contact", () => tasks.createTask({ contactId: r.contact, title: "added" })],
      ["createTask on its own", () => tasks.createTask({ title: "added" })],
      ["updateTask", () => tasks.updateTask({ taskId: r.task, title: "changed" })],
      ["reassignTask", () => tasks.reassignTask(r.task, actors.TRAVEL_AGENT.id)],
      ["toggleTask", () => tasks.toggleTask(r.task)],
      ["deleteTask", () => tasks.deleteTask(r.task)],
    ];
  }

  /** A refusal is a thrown authorization answer, or the reveal button's own { ok: false }. */
  async function outcome(call: () => Promise<unknown>) {
    try {
      const answer = (await call()) as { ok?: boolean } | undefined;
      return answer?.ok === false ? "refused" : "accepted";
    } catch (error) {
      return /not authorized/i.test((error as Error).message) ? "refused" : `${(error as Error).name}: ${(error as Error).message.slice(0, 120)}`;
    }
  }

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    await prisma.company.create({ data: { id: COMPANY, name: "Area Co", signatureTemplate: "Regards" } });
    await account("TRAVEL_AGENT");
    // Every role without a sales area, holding every per-user switch that must not open one.
    for (const role of WITHOUT_SALES_AREA) await account(role, { unlimitedCustomerEmailAccess: true });
    await account("TICKETING_AGENT", { canEditContactDetails: true }, "TICKETING_WITH_DETAIL_GRANT");
    airports = (await prisma.airport.findMany({ take: 2, select: { id: true } })).map((a) => a.id);
    expect(airports).toHaveLength(2);
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.task.deleteMany({ where: { OR: [{ contact: { companyId: COMPANY } }, { assigneeId: { in: Object.values(actors).map((a) => a.id) } }] } });
    await prisma.contact.deleteMany({ where: { companyId: COMPANY } });
    await prisma.$disconnect();
  });

  it.each(WITHOUT_SALES_AREA)("a %s is refused by every lead, contact, note, activity and task action, even on records assigned to them", async (role) => {
    const r = await records(role);
    currentActor = actors[role];
    const results: string[] = [];
    for (const [name, call] of await requests(r)) {
      const before = await snapshot(r);
      const sent = outbound.length;
      const result = await outcome(call);
      if (result !== "refused") results.push(`${name}: ${result}`);
      if ((await snapshot(r)) !== before) results.push(`${name}: changed the records`);
      if (outbound.length !== sent) results.push(`${name}: sent an email`);
    }
    expect(results).toEqual([]);
  }, 120_000);

  it("control: the same requests are accepted from a Travel Agent who owns the records, so a refusal above is the role and nothing else", async () => {
    currentActor = actors.TRAVEL_AGENT;
    const results: string[] = [];
    const r = await records("TRAVEL_AGENT");
    for (const [name, call] of await requests(r)) {
      // Deleting needs the record to exist, and reassigning to oneself is what the agent may do; both run last on fresh records by list order.
      const result = await outcome(call);
      if (result !== "accepted") results.push(`${name}: ${result}`);
    }
    expect(results).toEqual([]);
  }, 120_000);

  // OPEN DECISION (left as it is on purpose): an Administrator can switch "edit phone and email" on for any role, and an existing test says a Ticketing Agent holding
  // it may use it, although that role has no Contacts page. This pins today's behaviour so that changing it is deliberate.
  it("the per-user contact-detail grant still lets a Ticketing Agent add a phone number, and nothing else on this list", async () => {
    const r = await records("TICKETING_WITH_DETAIL_GRANT");
    currentActor = actors.TICKETING_WITH_DETAIL_GRANT;
    const { addContactPhone, updateContactField } = await import("../contacts");
    await addContactPhone({ contactId: r.contact, number: "+12125550177", type: "MOBILE", isPrimary: false });
    expect(await prisma.contactPhone.count({ where: { contactId: r.contact } })).toBe(1);
    await expect(updateContactField(r.contact, { firstName: "Changed" })).rejects.toThrow(/not authorized/i);
  });
});
