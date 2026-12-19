// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from "vitest";

// REAL-DATABASE regression test for finding V-01 (docs/SECURITY_AUDIT_2026-12-19.md): the dashboard used to count every lead in the database and list the latest
// activity and tasks of every agent, whoever asked. Each viewer must now see exactly what the lists and detail pages would let them open:
//   Travel Agent  - their own leads, activity and tasks only;
//   Administrator - everything of THEIR OWN company, nothing of another company;
//   Outsider      - an Administrator of ANOTHER company: sees only that company.
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
}

const TAG = `dash${Date.now()}`;
const HOME = `home-${TAG}`;
const OTHER = `other-${TAG}`;
const mark = (who: string) => `SECRET-${who}-${TAG}`;

type Prisma = typeof import("@/lib/prisma").prisma;
let prisma: Prisma;
const people: Record<string, { id: string; role: "ADMIN" | "TRAVEL_AGENT"; companyId: string }> = {};
const contacts: string[] = [];
let airportId = 0;
let createdAirport = false;

describe.skipIf(!enabled)("dashboard data is scoped to the viewer (V-01)", () => {
  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    await prisma.company.create({ data: { id: HOME, name: "Home Co", signatureTemplate: "Regards" } });
    await prisma.company.create({ data: { id: OTHER, name: "Other Co", signatureTemplate: "Regards" } });
    const account = async (key: string, role: "ADMIN" | "TRAVEL_AGENT", companyId: string) => {
      const row = await prisma.account.create({ data: { fullName: key, email: `${key.toLowerCase()}-${TAG}@example.test`, role, status: "ACTIVE", companyId } });
      people[key] = { id: row.id, role, companyId };
    };
    await account("HomeAdmin", "ADMIN", HOME);
    await account("AgentA", "TRAVEL_AGENT", HOME);
    await account("AgentB", "TRAVEL_AGENT", HOME);
    await account("OtherAdmin", "ADMIN", OTHER);

    const existing = await prisma.airport.findFirst({ select: { id: true } });
    if (existing) airportId = existing.id;
    else {
      airportId = (await prisma.airport.create({ data: { iata: "ZDX", name: `${TAG} airport`, city: "Testville", country: "Testland" } })).id;
      createdAirport = true;
    }

    // One customer, one lead, one activity and one pending task per owner. The activity text and the customer name carry a marker we can look for.
    const seed = async (who: string, owner: string, companyId: string) => {
      const contact = await prisma.contact.create({ data: { firstName: mark(who), lastName: "Customer", companyId, ownerId: people[owner].id, primaryEmail: `${who.toLowerCase()}-${TAG}@example.test` } });
      contacts.push(contact.id);
      const lead = await prisma.lead.create({ data: { contactId: contact.id, status: "QUOTED", source: "PHONE", assignedAgentId: people[owner].id, arrivalAirportId: airportId } });
      await prisma.activity.create({ data: { contactId: contact.id, leadId: lead.id, actorId: people[owner].id, type: "NOTE_ADDED", description: `note ${mark(who)}` } });
      await prisma.task.create({ data: { contactId: contact.id, leadId: lead.id, assigneeId: people[owner].id, title: `call ${mark(who)}`, dueAt: new Date(Date.now() + 86_400_000) } });
    };
    await seed("A", "AgentA", HOME);
    await seed("B", "AgentB", HOME);
    await seed("X", "OtherAdmin", OTHER);
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    const ids = Object.values(people).map((p) => p.id);
    await prisma.activity.deleteMany({ where: { OR: [{ contactId: { in: contacts } }, { actorId: { in: ids } }] } });
    await prisma.task.deleteMany({ where: { contactId: { in: contacts } } });
    await prisma.lead.deleteMany({ where: { contactId: { in: contacts } } });
    await prisma.contact.deleteMany({ where: { id: { in: contacts } } });
    if (createdAirport) await prisma.airport.delete({ where: { id: airportId } }).catch(() => undefined);
    await prisma.account.deleteMany({ where: { id: { in: ids }, auditLogs: { none: {} } } }).catch(() => undefined);
    await prisma.company.deleteMany({ where: { id: { in: [HOME, OTHER] } } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  const seen = (data: unknown) => {
    const text = JSON.stringify(data);
    return { A: text.includes(mark("A")), B: text.includes(mark("B")), X: text.includes(mark("X")) };
  };

  it("a Travel Agent sees only their own leads, activity and tasks", async () => {
    const { getDashboardData } = await import("@/server/queries/dashboard");
    const data = await getDashboardData(people.AgentA);
    expect(data.totalLeads).toBe(1);
    expect(data.quoted).toBe(1);
    expect(data.destinationChartData.reduce((n, d) => n + d.count, 0)).toBe(1);
    expect(seen([data.recentActivities, data.upcomingTasks])).toEqual({ A: true, B: false, X: false });
  });

  it("an Administrator sees the whole of their own company and nothing of another company", async () => {
    const { getDashboardData } = await import("@/server/queries/dashboard");
    const data = await getDashboardData(people.HomeAdmin);
    expect(data.totalLeads).toBe(2);
    expect(seen([data.recentActivities, data.upcomingTasks])).toEqual({ A: true, B: true, X: false });
  });

  it("an Administrator of another company sees only that company", async () => {
    const { getDashboardData } = await import("@/server/queries/dashboard");
    const data = await getDashboardData(people.OtherAdmin);
    expect(data.totalLeads).toBe(1);
    expect(seen([data.recentActivities, data.upcomingTasks])).toEqual({ A: false, B: false, X: true });
  });

  it("the page authorizes before it queries and never calls the old unscoped function", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const page = readFileSync(path.resolve(__dirname, "..", "..", "..", "app", "(crm)", "dashboard", "page.tsx"), "utf-8");
    expect(page).toMatch(/if \(!currentAccount \|\| !canViewDashboard\(currentAccount\.role\)\) notFound\(\);\s*const data = await getDashboardData\(/);
    expect(page).not.toMatch(/prisma\.(lead|activity|task)\./);
  });
});
