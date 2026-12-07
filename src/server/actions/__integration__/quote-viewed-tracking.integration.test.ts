// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import type { QuoteStatus } from "@/generated/prisma/client";

// REAL-DATABASE proof of the approved rule: a quote becomes VIEWED only when the customer deliberately clicks View Deal (the trackViewDealClicked action, called by the button).
// Opening the page, refreshing it, an e-mail scanner or link preview that fetches it, and the tracking pixel never do. Runs only when INTEGRATION_DATABASE_URL points at a
// DISPOSABLE PostgreSQL with this repo's migrations applied. Nothing is e-mailed; everything is invented.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
  process.env.IP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.IP_HASH_KEY ??= randomBytes(32).toString("base64");
}

let requestHeaders = new Headers();
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => null) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => requestHeaders) }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
  useRouter: () => ({}),
}));

const TAG = `qv${Date.now()}`;
const CO = `co-${TAG}`;
const DAY = 86_400_000;

describe.skipIf(!enabled)("quote VIEWED tracking - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let booking: typeof import("../booking");
  let airports: number[] = [];
  let agentId = "";
  let n = 0;

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    booking = await import("../booking");
    airports = (await prisma.airport.findMany({ take: 2, select: { id: true } })).map((a) => a.id);
    await prisma.company.create({ data: { id: CO, name: "Viewed Co", signatureTemplate: "Regards" } });
    agentId = (await prisma.account.create({ data: { fullName: `Agent ${TAG}`, email: `agent-${TAG}@example.test`, role: "TRAVEL_AGENT", status: "ACTIVE", companyId: CO } })).id;
  });
  afterAll(async () => {
    if (!enabled) return;
    await prisma.contact.deleteMany({ where: { companyId: CO } });
    await prisma.rateLimitCounter.deleteMany({ where: { key: { contains: "QUOTE_LINK_MISS" } } });
    await prisma.$disconnect();
  });

  async function newQuote(status: QuoteStatus, linkExpiresAt: Date | null = new Date(Date.now() + 5 * DAY)) {
    n++;
    const contact = await prisma.contact.create({ data: { firstName: "Casey", lastName: `${n}-${TAG}`, primaryEmail: `c${n}-${TAG}@example.test`, companyId: CO, ownerId: agentId } });
    const lead = await prisma.lead.create({ data: { contactId: contact.id, status: "QUOTED", source: "OTHER", assignedAgentId: agentId } });
    return prisma.quote.create({
      data: {
        quoteNumber: `Q-${TAG}-${n}`, secureToken: `tok-${TAG}-${n}`, linkExpiresAt, leadId: lead.id, contactId: contact.id, status, agentId, adults: 1, adultPrice: 500, total: 500,
        itinerary: { create: { tripType: "ONE_WAY", segments: { create: [{ sequence: 1, flightNumber: "1", cabin: "ECONOMY", departureAirportId: airports[0], arrivalAirportId: airports[1], departureAt: new Date("2027-05-01T10:00:00Z"), arrivalAt: new Date("2027-05-01T14:00:00Z"), durationMinutes: 240 }] } } },
      },
    });
  }
  const statusOf = async (id: string) => (await prisma.quote.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
  const viewedActivities = (id: string) => prisma.activity.count({ where: { quoteId: id, description: { contains: "View Deal" } } });
  const open = async (token: string) => {
    const mod = await import("@/app/quote/[token]/page");
    try {
      await mod.default({ params: Promise.resolve({ token }) });
    } catch (err) {
      if (!/NOT_FOUND|REDIRECT/.test(String(err))) throw err; // a refusal or a redirect is a normal answer for a dead link or a booked quote
    }
  };

  it("opening the quote page, however often, never marks it VIEWED (SENT and READ)", async () => {
    for (const status of ["SENT", "READ"] as const) {
      const q = await newQuote(status);
      await open(q.secureToken);
      await open(q.secureToken);
      await open(q.secureToken); // refreshes
      expect(await statusOf(q.id), status).toBe(status);
      expect(await viewedActivities(q.id)).toBe(0);
    }
  });

  it("an e-mail scanner or link preview (page fetches with scanner-like headers, then the pixel) leaves the quote SENT, or READ at most", async () => {
    const q = await newQuote("SENT");
    requestHeaders = new Headers({ "user-agent": "Mozilla/5.0 (compatible; LinkPreview/1.0; +https://example.test/bot)", "x-forwarded-for": "198.51.100.9" });
    await open(q.secureToken);
    await open(q.secureToken);
    expect(await statusOf(q.id)).toBe("SENT");
    await booking.trackQuoteView(q.secureToken); // the e-mail's tracking pixel
    expect(await statusOf(q.id)).toBe("READ");
    await open(q.secureToken);
    expect(await statusOf(q.id)).toBe("READ");
    requestHeaders = new Headers();
  });

  it("the View Deal click moves SENT to VIEWED, and READ to VIEWED", async () => {
    for (const status of ["SENT", "READ"] as const) {
      const q = await newQuote(status);
      await booking.trackViewDealClicked(q.secureToken);
      expect(await statusOf(q.id), status).toBe("VIEWED");
      expect(await viewedActivities(q.id)).toBe(1);
    }
  });

  it("repeated and simultaneous clicks are safe: one transition, one history entry", async () => {
    const q = await newQuote("SENT");
    await Promise.all([booking.trackViewDealClicked(q.secureToken), booking.trackViewDealClicked(q.secureToken), booking.trackViewDealClicked(q.secureToken)]);
    await booking.trackViewDealClicked(q.secureToken);
    expect(await statusOf(q.id)).toBe("VIEWED");
    expect(await viewedActivities(q.id)).toBe(1);
  });

  it("a click on a quote in any other status changes nothing (never backwards, never out of a later stage)", async () => {
    for (const status of ["DRAFT", "VIEWED", "SIGNED", "BOOKED", "CHARGED", "CANCELED", "EXCHANGE_SUPERSEDED", "PENDING_CANCELLATION_APPROVAL"] as const) {
      const q = await newQuote(status);
      await booking.trackViewDealClicked(q.secureToken);
      expect(await statusOf(q.id), status).toBe(status);
      expect(await viewedActivities(q.id), status).toBe(0);
    }
  });

  it("a page visit in any other status changes nothing either", async () => {
    for (const status of ["DRAFT", "VIEWED", "SIGNED", "BOOKED", "CANCELED", "EXCHANGE_SUPERSEDED"] as const) {
      const q = await newQuote(status);
      await open(q.secureToken);
      expect(await statusOf(q.id), status).toBe(status);
    }
  });

  it("an expired link, an unknown link and malformed values change nothing, and the click on them is a silent no-op", async () => {
    const expired = await newQuote("SENT", new Date(Date.now() - 1000));
    await booking.trackViewDealClicked(expired.secureToken);
    await open(expired.secureToken);
    expect(await statusOf(expired.id)).toBe("SENT");
    expect(await prisma.activity.count({ where: { quoteId: expired.id } })).toBe(0);
    // Malformed values are either refused by the server-action argument guard or silently ignored; either way nothing is read or written for them.
    const before = await prisma.activity.count();
    for (const bad of ["no-such-token-anywhere", "", "a b", "../x", "%00", "x".repeat(300), "tok'; --"]) await booking.trackViewDealClicked(bad).catch(() => undefined);
    expect(await prisma.activity.count()).toBe(before);
  });

  it("a link that was never stamped (sent before expiry existed) still records the click", async () => {
    const legacy = await newQuote("SENT", null);
    await booking.trackViewDealClicked(legacy.secureToken);
    expect(await statusOf(legacy.id)).toBe("VIEWED");
  });
});
