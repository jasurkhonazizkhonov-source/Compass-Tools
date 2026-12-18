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
    // The pages hand a dead link to ExpiredQuoteOrNotFound (an async server component): render that one level, as Next.js does.
    let out = (await mod.default({ params: Promise.resolve({ token }) })) as { type?: { name?: string; (props: unknown): unknown }; props?: unknown };
    while (out && typeof out.type === "function" && out.type.name === "ExpiredQuoteOrNotFound") out = (await out.type(out.props)) as typeof out;
    return out;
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
    // an expired link shows the expiry notice (no quote data; see the dedicated test below), an unknown one the plain "not available" page
    for (const name of ["quote", "book", "confirmation"] as const) expect(((await page(name, token)) as { type: { name: string } }).type.name).toBe("ExpiredQuoteNotice");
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
    expect(linkExpiresAt!.getTime()).toBeGreaterThanOrEqual(before + 20 * DAY - 1000);
    expect(linkExpiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + 20 * DAY + 1000);
    expect(sendEmail).toHaveBeenCalled();
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "QUOTE_LINK_SENT", entityId: quote.id } });
    expect(audit.actorId).toBe(actors.TRAVEL_AGENT!.id);
    expect(audit.metadata).toMatchObject({ quoteNumber: quote.quoteNumber, expiresAt: linkExpiresAt!.toISOString(), previousExpiresAt: null });
    expect(JSON.stringify(audit.metadata)).not.toMatch(/@|tok-/); // dates and the quote number only: no address, no token
  });

  it("the e-mailed View Deal link is exactly https://businessflights.travel/quote/<token> once the public address is set, the pixel stays on the CRM, and the token is unchanged", async () => {
    const quote = await newQuote(null, "DRAFT");
    currentActor = actors.TRAVEL_AGENT!;
    const previous = { quote: process.env.PUBLIC_QUOTE_BASE_URL, app: process.env.APP_BASE_URL };
    process.env.PUBLIC_QUOTE_BASE_URL = "https://businessflights.travel/quote";
    process.env.APP_BASE_URL = "https://compass-tools.com";
    sendEmail.mockClear();
    try {
      expect((await quotes.sendQuote(quote.id)).ok).toBe(true);
    } finally {
      if (previous.quote === undefined) delete process.env.PUBLIC_QUOTE_BASE_URL;
      else process.env.PUBLIC_QUOTE_BASE_URL = previous.quote;
      if (previous.app === undefined) delete process.env.APP_BASE_URL;
      else process.env.APP_BASE_URL = previous.app;
    }
    const html = String((sendEmail.mock.calls[0] as unknown as [{ html: string }])[0].html);
    expect(html).toContain(`href="https://businessflights.travel/quote/${quote.secureToken}"`);
    expect(html).not.toMatch(/https?:\/\/[^"' ]*\/quotes\//);
    // the opened-pixel is on the same public origin as the link, so the e-mail loads nothing from a second company domain
    expect(html).toContain(`src="https://businessflights.travel/api/track/quote-open/${quote.secureToken}"`);
    expect(html).not.toContain("compass-tools.com/api/track");
    expect(html).not.toMatch(/(href|src)="http:\/\//); // every link and image in the e-mail is https (the only "http://" is the XML namespace in the document header)
  });

  it("a send that FAILS never extends the link: the expiry and the token stay exactly as they were, and nothing is recorded as issued", async () => {
    const wasExpiring = new Date(Date.now() + 5 * DAY);
    const quote = await newQuote(wasExpiring, "SENT");
    currentActor = actors.TRAVEL_AGENT!;
    sendEmail.mockResolvedValueOnce({ ok: false, error: "Gmail refused the message" } as never);
    const result = await quotes.sendQuote(quote.id);
    expect(result.ok).toBe(false);
    const after = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id }, select: { linkExpiresAt: true, secureToken: true } });
    expect(after.linkExpiresAt!.getTime()).toBe(wasExpiring.getTime());
    expect(after.secureToken).toBe(quote.secureToken);
    expect(await prisma.auditLog.count({ where: { entityId: quote.id, action: { in: ["QUOTE_LINK_SENT", "QUOTE_LINK_RESENT"] } } })).toBe(0);
    // ... and the retry that works is the one that starts the new 20 days, recorded with the date it replaced.
    const retry = await quotes.sendQuote(quote.id);
    expect(retry.ok, JSON.stringify(retry)).toBe(true);
    const renewed = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id }, select: { linkExpiresAt: true } });
    expect(renewed.linkExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 19 * DAY);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: quote.id, action: "QUOTE_LINK_RESENT" } });
    expect(audit.metadata).toMatchObject({ expiresAt: renewed.linkExpiresAt!.toISOString(), previousExpiresAt: wasExpiring.toISOString() });
    const note = await prisma.activity.findFirstOrThrow({ where: { quoteId: quote.id, type: "QUOTE_RESENT" } });
    expect(note.description).toContain(`valid until ${renewed.linkExpiresAt!.toISOString().slice(0, 10)}`);
  });

  it("a link stamped under the old 30-day rule is never shortened by a routine resend, and one that was never stamped gets its first 20 days", async () => {
    const legacy = await newQuote(new Date(Date.now() + 29 * DAY), "SENT");
    const unstamped = await newQuote(null, "SENT");
    currentActor = actors.TRAVEL_AGENT!;
    expect((await quotes.sendQuote(legacy.id)).ok).toBe(true);
    expect((await quotes.sendQuote(unstamped.id)).ok).toBe(true);
    const keep = await prisma.quote.findUniqueOrThrow({ where: { id: legacy.id }, select: { linkExpiresAt: true } });
    expect(keep.linkExpiresAt!.getTime()).toBe(legacy.linkExpiresAt!.getTime());
    const first = await prisma.quote.findUniqueOrThrow({ where: { id: unstamped.id }, select: { linkExpiresAt: true } });
    expect(first.linkExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 19 * DAY);
    expect(first.linkExpiresAt!.getTime()).toBeLessThan(Date.now() + 21 * DAY);
  });

  it("an expired link shows the expiry notice with the agent's contact details and NOTHING from the quote; unknown and replaced links stay the plain 'not available' page", async () => {
    const quote = await newQuote(new Date(Date.now() - 1000));
    const token = quote.secureToken;
    for (const name of ["quote", "book", "confirmation"] as const) {
      const out = (await page(name, token)) as { type: { name: string }; props: { data: Record<string, unknown> } };
      expect(out.type.name, name).toBe("ExpiredQuoteNotice");
      expect(Object.keys(out.props.data).sort()).toEqual(["agent", "companyName", "companyPhone", "hasBooking", "logoUrl"]);
      expect(out.props.data.hasBooking).toBe(false); // a flag only: nothing of a booking is read
      expect(Object.keys(out.props.data.agent as object).sort()).toEqual(["email", "fullName", "phone"]);
      const text = JSON.stringify(out.props.data);
      for (const secret of [quote.quoteNumber, "Casey", "500", token, quote.id, quote.contactId]) expect(text, `${name}: ${secret}`).not.toContain(secret);
    }
    expect(await queries.getExpiredQuoteNotice("no-such-token-anywhere")).toBeNull();
    expect(await queries.getExpiredQuoteNotice("a b/../x")).toBeNull();
    const live = await newQuote(new Date(Date.now() + DAY));
    expect(await queries.getExpiredQuoteNotice(live.secureToken), "a working link is not an expired one").toBeNull();
    const never = await newQuote(null);
    expect(await queries.getExpiredQuoteNotice(never.secureToken), "a link without an expiry never expires").toBeNull();
    // replacing an expired link kills the old token completely: it is "not available", not "expired"
    currentActor = actors.TRAVEL_AGENT!;
    await quotes.replaceQuoteLink(quote.id);
    expect(await queries.getExpiredQuoteNotice(token)).toBeNull();
    await expect(page("quote", token)).rejects.toThrow("NOT_FOUND");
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
    const replaced = await prisma.auditLog.findFirstOrThrow({ where: { action: "QUOTE_LINK_REPLACED", entityId: quote.id } });
    expect(replaced.metadata).toMatchObject({ quoteNumber: quote.quoteNumber, expiresAt: after.linkExpiresAt!.toISOString(), previousExpiresAt: quote.linkExpiresAt!.toISOString() });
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
