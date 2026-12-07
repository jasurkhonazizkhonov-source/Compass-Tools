// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";

// REAL-DATABASE tests for the customer's quote link: it expires, it can be replaced, every way of using a dead link is refused with the same answer, links sent before
// expiry existed keep working, and an address that keeps presenting dead links is slowed down without affecting working ones.
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied. Nothing is e-mailed; everything is invented.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
  process.env.IP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.IP_HASH_KEY ??= randomBytes(32).toString("base64");
}

type Role = "ADMIN" | "TRAVEL_AGENT" | "MARKETING_AGENT";
type Actor = { id: string; role: Role; companyId: string; fullName: string; email: string; phone: string | null; status: string; paymentPermissions: string[]; bookingPermissions: string[]; sessionCreatedAt: Date };
let currentActor: Actor | null = null;
let requestHeaders = new Headers();
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => currentActor) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => requestHeaders) }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
  useRouter: () => ({}),
}));
const sendEmail = vi.fn(async () => ({ ok: true as const }));
vi.mock("@/server/email/service", () => ({ sendEmail: (...a: unknown[]) => sendEmail(...(a as [])) }));

const TAG = `ql${Date.now()}`;
const CO = `co-${TAG}`;
const DAY = 86_400_000;

describe.skipIf(!enabled)("the customer's quote link - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let queries: typeof import("@/server/queries/quotes");
  let booking: typeof import("../booking");
  let cancellation: typeof import("../cancellation");
  let quotes: typeof import("../quotes");
  const actors: Partial<Record<Role, Actor>> = {};
  let airports: number[] = [];
  let n = 0;

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    queries = await import("@/server/queries/quotes");
    booking = await import("../booking");
    cancellation = await import("../cancellation");
    quotes = await import("../quotes");
    airports = (await prisma.airport.findMany({ take: 2, select: { id: true } })).map((a) => a.id);
    await prisma.company.create({ data: { id: CO, name: "Link Co", signatureTemplate: "Regards" } });
    for (const role of ["ADMIN", "TRAVEL_AGENT", "MARKETING_AGENT"] as const) {
      const a = await prisma.account.create({ data: { fullName: `${role} ${TAG}`, email: `${role.toLowerCase()}-${TAG}@example.test`, role, status: "ACTIVE", companyId: CO } });
      actors[role] = { id: a.id, role, companyId: CO, fullName: a.fullName, email: a.email, phone: null, status: "ACTIVE", paymentPermissions: [], bookingPermissions: [], sessionCreatedAt: new Date() };
    }
  });
  afterAll(async () => {
    if (!enabled) return;
    await prisma.contact.deleteMany({ where: { companyId: CO } });
    await prisma.rateLimitCounter.deleteMany({ where: { key: { contains: "QUOTE_LINK_MISS" } } });
    await prisma.$disconnect();
  });

  async function newQuote(linkExpiresAt: Date | null, status: "DRAFT" | "SENT" = "SENT") {
    n++;
    const contact = await prisma.contact.create({ data: { firstName: "Casey", lastName: `${n}-${TAG}`, primaryEmail: `c${n}-${TAG}@example.test`, companyId: CO, ownerId: actors.TRAVEL_AGENT!.id } });
    const lead = await prisma.lead.create({ data: { contactId: contact.id, status: "QUOTED", source: "OTHER", assignedAgentId: actors.TRAVEL_AGENT!.id } });
    return prisma.quote.create({
      data: {
        quoteNumber: `Q-${TAG}-${n}`, secureToken: `tok-${TAG}-${n}`, linkExpiresAt, leadId: lead.id, contactId: contact.id, status, agentId: actors.TRAVEL_AGENT!.id, adults: 1, adultPrice: 500, total: 500,
        itinerary: { create: { tripType: "ONE_WAY", segments: { create: [{ sequence: 1, flightNumber: "1", cabin: "ECONOMY", departureAirportId: airports[0], arrivalAirportId: airports[1], departureAt: new Date("2027-05-01T10:00:00Z"), arrivalAt: new Date("2027-05-01T14:00:00Z"), durationMinutes: 240 }] } } },
      },
    });
  }
  const statusOf = async (id: string) => (await prisma.quote.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
  const page = async (name: "quote" | "book" | "confirmation", token: string) => {
    const mod = name === "quote" ? await import("@/app/quote/[token]/page") : name === "book" ? await import("@/app/quote/[token]/book/page") : await import("@/app/quote/[token]/confirmation/page");
    return mod.default({ params: Promise.resolve({ token }) });
  };

  it("a link that was never stamped, and one still in date, open the quote", async () => {
    const legacy = await newQuote(null);
    const fresh = await newQuote(new Date(Date.now() + DAY));
    expect(await queries.getQuoteByToken(legacy.secureToken)).not.toBeNull();
    expect(await queries.getQuoteByToken(fresh.secureToken)).not.toBeNull();
  });

  it("an expired link opens nothing and changes nothing: every page, view tracking, signing and cancelling answer as for an unknown link", async () => {
    const expired = await newQuote(new Date(Date.now() - 1000));
    const token = expired.secureToken;
    expect(await queries.getQuoteByToken(token)).toBeNull();
    for (const name of ["quote", "book", "confirmation"] as const) await expect(page(name, token)).rejects.toThrow("NOT_FOUND");
    for (const name of ["quote", "book", "confirmation"] as const) await expect(page(name, "no-such-token-anywhere")).rejects.toThrow("NOT_FOUND");
    await booking.trackQuoteView(token);
    await booking.trackViewDealClicked(token);
    await booking.trackBookingFormStarted(token);
    expect(await statusOf(expired.id)).toBe("SENT");
    expect(await prisma.activity.count({ where: { quoteId: expired.id } })).toBe(0);
    const submit = await booking.submitBooking({
      token, passengers: [{ type: "ADULT", firstName: "Casey", lastName: "T", dateOfBirth: "1980-01-01", gender: "FEMALE" }], contactPhone: "+12125550100", contactEmail: "casey@example.test",
      billingAddress: "1 Main", billingCity: "X", billingState: "IL", billingZip: "1", billingCountry: "US", paymentMethods: [{ cardholderName: "C T", cardNumber: "4242424242424242", expiryMonth: 12, expiryYear: 2031, amount: 500 }], signedName: "Casey T", agreedToTerms: true,
    } as never);
    expect(submit.ok).toBe(false);
    expect(await prisma.booking.count({ where: { quoteId: expired.id } })).toBe(0);
    await expect(cancellation.confirmCancellationByCustomer(token)).rejects.toThrow("This link is no longer valid.");
  });

  it("malformed values never reach the database and answer the same way", async () => {
    for (const bad of ["", "a b", "../x", "%00", "x".repeat(300), "tok'; --"]) expect(await queries.getQuoteByToken(bad), JSON.stringify(bad)).toBeNull();
  });

  it("sending a quote starts a new period of validity", async () => {
    const quote = await newQuote(null, "DRAFT");
    currentActor = actors.TRAVEL_AGENT!;
    const before = Date.now();
    const result = await quotes.sendQuote(quote.id);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const { linkExpiresAt } = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id }, select: { linkExpiresAt: true } });
    expect(linkExpiresAt!.getTime()).toBeGreaterThanOrEqual(before + 30 * DAY - 1000);
    expect(linkExpiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + 30 * DAY + 1000);
    expect(sendEmail).toHaveBeenCalled();
  });

  it("replacing the link kills the old address at once, gives a fresh one and is recorded; people without access cannot do it", async () => {
    const quote = await newQuote(new Date(Date.now() - DAY));
    for (const actor of [null, actors.MARKETING_AGENT!, { ...actors.TRAVEL_AGENT!, status: "INACTIVE" }]) {
      currentActor = actor;
      await expect(quotes.replaceQuoteLink(quote.id)).rejects.toThrow(/not authorized|not found/i);
    }
    currentActor = actors.TRAVEL_AGENT!;
    await expect(quotes.replaceQuoteLink({ not: "" } as never)).rejects.toThrow("Invalid request");
    await quotes.replaceQuoteLink(quote.id);
    const after = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id }, select: { secureToken: true, linkExpiresAt: true } });
    expect(after.secureToken).not.toBe(quote.secureToken);
    expect(after.secureToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(after.linkExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    expect(await queries.getQuoteByToken(quote.secureToken)).toBeNull();
    expect(await queries.getQuoteByToken(after.secureToken)).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "QUOTE_LINK_REPLACED", entityId: quote.id, actorId: actors.TRAVEL_AGENT!.id } })).toBe(1);
  });

  it("an address that keeps presenting dead links is refused for a while; one using a working link is never counted", async () => {
    const quote = await newQuote(null);
    const previous = process.env.TRUSTED_PROXY;
    process.env.TRUSTED_PROXY = "cloudflare";
    try {
      requestHeaders = new Headers({ "cf-connecting-ip": "203.0.113.50" });
      for (let i = 0; i < 100; i++) expect(await queries.getQuoteByToken(quote.secureToken)).not.toBeNull();
      for (let i = 0; i < 60; i++) expect(await queries.getQuoteByToken(`guess-${i}`)).toBeNull();
      expect(await queries.getQuoteByToken(quote.secureToken), "the guessing address is refused").toBeNull();
      requestHeaders = new Headers({ "cf-connecting-ip": "203.0.113.51" });
      expect(await queries.getQuoteByToken(quote.secureToken), "another address is not affected").not.toBeNull();
    } finally {
      requestHeaders = new Headers();
      if (previous === undefined) delete process.env.TRUSTED_PROXY;
      else process.env.TRUSTED_PROXY = previous;
    }
  });
});
