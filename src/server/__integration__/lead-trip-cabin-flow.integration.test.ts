// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from "vitest";

// REAL-DATABASE check of the two flight columns on the Leads list: what a website request says about its trip type and cabin class must be what is stored and what the list returns, for
// every trip type and every cabin, with the filters and the company boundary intact; and a lead that carries neither (an older client, an older row) must not be given an invented value.
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
}

const TAG = `tc${Date.now()}`;
const HOME = `home-${TAG}`;
const OTHER = `other-${TAG}`;
type Prisma = typeof import("@/lib/prisma").prisma;
let prisma: Prisma;
let homeAdmin: { id: string; role: "ADMIN"; companyId: string };
let otherAdmin: { id: string; role: "ADMIN"; companyId: string };
const cabins = ["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"] as const;
const trips = ["ONE_WAY", "ROUND_TRIP", "MULTI_CITY"] as const;
const created: string[] = [];

describe.skipIf(!enabled)("trip type and cabin class: website request to Leads list", () => {
  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    for (const id of [HOME, OTHER]) await prisma.company.create({ data: { id, name: `${id} Co`, signatureTemplate: "Regards" } });
    const mk = async (companyId: string, key: string) => {
      const a = await prisma.account.create({ data: { fullName: key, email: `${key}-${TAG}@example.test`, role: "ADMIN", status: "ACTIVE", companyId } });
      return { id: a.id, role: "ADMIN" as const, companyId };
    };
    homeAdmin = await mk(HOME, "homeadmin");
    otherAdmin = await mk(OTHER, "otheradmin");
    // The airports a multi-city request needs (the disposable database may be freshly migrated and have none).
    for (const iata of ["JFK", "LHR", "SIN"]) if (!(await prisma.airport.findFirst({ where: { iata } }))) await prisma.airport.create({ data: { iata, name: `${TAG} ${iata}`, city: iata, country: "Testland" } });

    const { createWebsiteFlightLead } = await import("@/server/lead-intake");
    let n = 0;
    for (const tripType of trips) {
      for (const cabinClass of cabins) {
        n++;
        const data = {
          firstName: "Web",
          lastName: `${tripType}-${cabinClass}`,
          // a different customer each time: the intake matches repeat customers by phone or email, which would reuse one contact for all of them
          phone: `+14155550${String(100 + n).padStart(3, "0")}`,
          email: `web${n}-${TAG}@example.test`,
          departureAirportIata: "JFK",
          arrivalAirportIata: "LHR",
          departureDate: "2027-05-01",
          ...(tripType === "ROUND_TRIP" ? { returnDate: "2027-05-15" } : {}),
          // exactly what the website sends: the legs only for a multi-city trip
          ...(tripType === "MULTI_CITY"
            ? { segments: [{ departureAirportIata: "JFK", arrivalAirportIata: "LHR", departureDate: "2027-05-01" }, { departureAirportIata: "LHR", arrivalAirportIata: "SIN", departureDate: "2027-05-08" }, { departureAirportIata: "SIN", arrivalAirportIata: "JFK", departureDate: "2027-05-20" }] }
            : {}),
          tripType,
          cabinClass,
          adults: 1,
          children: 0,
          infants: 0,
          submissionId: `sub-${TAG}-${n}`,
        };
        const result = await createWebsiteFlightLead({ data: data as never, companyId: HOME, submissionInfo: undefined });
        expect(result.status).toBe("created");
        if (result.status === "created") created.push(result.id);
      }
    }
    // A request that says neither (an older client): the intake's own defaults apply, which are the same as the database defaults, and the row says so honestly.
    const bare = await createWebsiteFlightLead({
      data: { firstName: "Web", lastName: "Bare", phone: "+14155550190", email: `bare-${TAG}@example.test`, departureAirportIata: "JFK", arrivalAirportIata: "LHR", adults: 1, children: 0, infants: 0, submissionId: `sub-${TAG}-bare`, tripType: "ROUND_TRIP", cabinClass: "ECONOMY" } as never,
      companyId: HOME,
      submissionInfo: undefined,
    });
    if (bare.status === "created") created.push(bare.id);
    // A lead of another company, to prove the list stays inside its own company.
    const foreign = await createWebsiteFlightLead({
      data: { firstName: "Web", lastName: "Foreign", phone: "+14155550191", email: `foreign-${TAG}@example.test`, departureAirportIata: "JFK", arrivalAirportIata: "LHR", adults: 1, children: 0, infants: 0, submissionId: `sub-${TAG}-foreign`, tripType: "ONE_WAY", cabinClass: "FIRST" } as never,
      companyId: OTHER,
      submissionInfo: undefined,
    });
    if (foreign.status === "created") created.push(foreign.id);
  }, 120_000);

  afterAll(async () => {
    if (!prisma) return;
    const contactIds = (await prisma.lead.findMany({ where: { id: { in: created } }, select: { contactId: true } })).map((l) => l.contactId);
    await prisma.activity.deleteMany({ where: { OR: [{ leadId: { in: created } }, { contactId: { in: contactIds } }] } });
    await prisma.leadSubmissionInfo.deleteMany({ where: { leadId: { in: created } } }).catch(() => undefined);
    await prisma.lead.deleteMany({ where: { id: { in: created } } });
    await prisma.contact.deleteMany({ where: { id: { in: contactIds } } });
    await prisma.account.deleteMany({ where: { id: { in: [homeAdmin.id, otherAdmin.id] }, auditLogs: { none: {} } } }).catch(() => undefined);
    await prisma.company.deleteMany({ where: { id: { in: [HOME, OTHER] } } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  it("every trip type x cabin class is stored exactly as the request said it, and the list returns it", async () => {
    const { getLeads } = await import("@/server/queries/leads");
    const result = await getLeads({ viewer: homeAdmin, pageSize: 100 });
    const mine = result.leads.filter((l) => l.contact.lastName.includes("-") && created.includes(l.id));
    for (const tripType of trips) {
      for (const cabinClass of cabins) {
        const row = mine.find((l) => l.contact.lastName === `${tripType}-${cabinClass}`);
        expect(row, `${tripType} ${cabinClass}`).toBeDefined();
        expect(row!.tripType).toBe(tripType);
        expect(row!.cabinClass).toBe(cabinClass);
      }
    }
  });

  it("a multi-city request keeps every leg, a round trip keeps its return date, a one-way has none", async () => {
    const rows = await prisma.lead.findMany({ where: { id: { in: created }, contact: { companyId: HOME } }, include: { segments: true } });
    const by = (t: string, c: string) => rows.find((r) => `${r.tripType}-${r.cabinClass}` === `${t}-${c}`)!;
    expect(by("MULTI_CITY", "BUSINESS").segments).toHaveLength(3);
    expect(by("ROUND_TRIP", "FIRST").returnDate).not.toBeNull();
    expect(by("ONE_WAY", "ECONOMY").returnDate).toBeNull();
    expect(by("ONE_WAY", "ECONOMY").segments).toHaveLength(0);
  });

  it("the cabin and trip-type filters return exactly the matching leads, and combine", async () => {
    const { getLeads } = await import("@/server/queries/leads");
    const only = async (f: { cabinClass?: (typeof cabins)[number]; tripType?: (typeof trips)[number] }) => (await getLeads({ viewer: homeAdmin, pageSize: 100, ...f })).leads.filter((l) => created.includes(l.id));
    const business = await only({ cabinClass: "BUSINESS" });
    expect(business.length).toBe(3);
    expect(business.every((l) => l.cabinClass === "BUSINESS")).toBe(true);
    const multi = await only({ tripType: "MULTI_CITY" });
    expect(multi.length).toBe(4);
    expect(multi.every((l) => l.tripType === "MULTI_CITY")).toBe(true);
    const both = await only({ tripType: "ONE_WAY", cabinClass: "PREMIUM_ECONOMY" });
    expect(both.map((l) => l.contact.lastName)).toEqual(["ONE_WAY-PREMIUM_ECONOMY"]);
  });

  it("a request that names neither gets the documented defaults and nothing else; another company's leads never appear", async () => {
    const { getLeads } = await import("@/server/queries/leads");
    const home = (await getLeads({ viewer: homeAdmin, pageSize: 100 })).leads.filter((l) => created.includes(l.id));
    const bare = home.find((l) => l.contact.lastName === "Bare")!;
    expect([bare.tripType, bare.cabinClass]).toEqual(["ROUND_TRIP", "ECONOMY"]);
    expect(home.some((l) => l.contact.lastName === "Foreign")).toBe(false);
    const other = (await getLeads({ viewer: otherAdmin, pageSize: 100 })).leads.filter((l) => created.includes(l.id));
    expect(other.map((l) => [l.contact.lastName, l.tripType, l.cabinClass])).toEqual([["Foreign", "ONE_WAY", "FIRST"]]);
  });
});
