// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";

// REAL-DATABASE proof (finding N-01) that the pages anyone holding a quote link can open receive nothing from the customer's earlier bookings and no traveller
// identity numbers. It renders the server pages and inspects every value they hand to the browser (the props become the page's HTML and serialized data).
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied. Everything is invented.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
  process.env.IP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.IP_HASH_KEY ??= randomBytes(32).toString("base64");
}
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
  useRouter: () => ({}),
}));

const TAG = `pq-${Date.now()}`;
const SECRETS = {
  firstName: `Oldtraveller${TAG}`, ktn: `KTN${TAG}`, globalEntry: `GE${TAG}`, flyer: `FF${TAG}`, street: `77 Secret Street ${TAG}`, cardholder: `Cardholder ${TAG}`, last4: "9731",
};

/** Every string, number and date reachable from the rendered element tree: what the server hands to the browser. */
function everythingSent(node: unknown, seen = new Set<unknown>()): string[] {
  if (node == null || typeof node === "function") return [];
  if (typeof node !== "object") return [String(node)];
  if (seen.has(node)) return [];
  seen.add(node);
  if (node instanceof Date) return [node.toISOString()];
  const entries = node instanceof Map || node instanceof Set ? [...(node as Iterable<unknown>)] : Object.entries(node as Record<string, unknown>).filter(([k]) => k !== "_owner" && k !== "_store").map(([, v]) => v);
  return entries.flatMap((v) => everythingSent(v, seen));
}

describe.skipIf(!enabled)("public quote pages and the customer's earlier bookings - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let contactId = "";
  let openToken = "";
  let exchangeToken = "";
  let cancelToken = "";
  let cancelPassengerId = "";

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    await prisma.company.upsert({ where: { id: "default-company" }, update: {}, create: { id: "default-company", name: "Test Co", signatureTemplate: "Regards" } });
    const contact = await prisma.contact.create({ data: { firstName: "Casey", lastName: TAG, primaryEmail: `casey-${TAG}@example.test`, primaryPhone: "+12125550188", companyId: "default-company" } });
    contactId = contact.id;
    const lead = await prisma.lead.create({ data: { contactId, status: "QUOTED", source: "OTHER" } });
    const quote = (suffix: string, status: "SENT" | "SIGNED" | "CANCELLATION_FORM_SENT", extra: Record<string, unknown> = {}) =>
      prisma.quote.create({ data: { quoteNumber: `Q-${suffix}-${TAG}`, secureToken: `${suffix}-${TAG}`, leadId: lead.id, contactId, status, adults: 1, adultPrice: 500, total: 500, ...extra } });
    const history = async (quoteId: string, ref: string) =>
      prisma.booking.create({
        data: {
          quoteId, leadId: lead.id, contactId, bookingReference: ref, contactPhone: "+12125550100", contactEmail: contact.primaryEmail!, billingAddress: SECRETS.street, billingCity: "Springfield", billingState: "IL", billingZip: "62704", billingCountry: "US", totalAmount: 500,
          passengers: { create: [{ type: "ADULT", firstName: SECRETS.firstName, lastName: "Historic", dateOfBirth: new Date("1970-03-04T00:00:00Z"), gender: "FEMALE", tsaKnownTravelerNumber: SECRETS.ktn, globalEntryNumber: SECRETS.globalEntry, frequentFlyerAirline: "BA", frequentFlyerNumber: SECRETS.flyer }] },
          paymentMethods: { create: [{ contactId, cardholderName: SECRETS.cardholder, encryptedPan: "cv2.purged", last4: SECRETS.last4, cardBrand: "Visa", expiryMonth: 12, expiryYear: 2031, amountAllocated: 500 }] },
        },
        include: { passengers: true },
      });
    const old = await quote("old", "SIGNED");
    await history(old.id, `BFT-old-${TAG}`);
    openToken = (await quote("open", "SENT")).secureToken;
    exchangeToken = (await quote("exchange", "SENT", { originalQuoteId: old.id })).secureToken;
    const cancelling = await quote("cancel", "CANCELLATION_FORM_SENT");
    cancelPassengerId = (await history(cancelling.id, `BFT-cancel-${TAG}`)).passengers[0].id;
    cancelToken = cancelling.secureToken;
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.contact.deleteMany({ where: { id: contactId } });
    await prisma.$disconnect();
  });

  const render = async (page: "book" | "quote", token: string) => {
    const mod = page === "book" ? await import("@/app/quote/[token]/book/page") : await import("@/app/quote/[token]/page");
    return everythingSent(await mod.default({ params: Promise.resolve({ token }) })).join("\n");
  };

  it.each([
    ["a new quote's booking page", () => openToken],
    ["an exchange quote's booking page", () => exchangeToken],
  ])("%s receives nothing from earlier bookings", async (_label, token) => {
    const sent = await render("book", token());
    expect(sent).toContain("Casey"); // the page really rendered for this customer
    for (const [name, value] of Object.entries(SECRETS)) expect(sent, name).not.toContain(value);
    expect(sent).not.toContain("1970-03-04");
  });

  it("the booking page receives only MASKED copies of the contact's e-mail and phone, never the full values, and says they are on file", async () => {
    const sent = await render("book", openToken);
    expect(sent).not.toContain(`casey-${TAG}@example.test`);
    expect(sent).not.toContain("+12125550188");
    expect(sent).toContain("@example.test");
    expect(sent).toContain("•••"); // masked phone
    expect(sent).toContain("0188"); // only its last four digits
  });

  it("the cancellation signing page receives this booking's names but no traveller numbers, address or card", async () => {
    const sent = await render("quote", cancelToken);
    expect(sent).toContain(SECRETS.firstName);
    expect(sent).not.toContain("1970-03-04"); // date of birth
    expect(sent).not.toContain("FEMALE"); // gender
    for (const name of ["ktn", "globalEntry", "flyer", "street", "cardholder"] as const) expect(sent, name).not.toContain(SECRETS[name]);
  });

  it("confirming the cancellation with the numbers left blank keeps them; a typed number replaces the stored one", async () => {
    const { confirmCancellationByCustomer } = await import("@/server/actions/cancellation");
    await confirmCancellationByCustomer(cancelToken, [{ id: cancelPassengerId, firstName: SECRETS.firstName, lastName: "Historic", globalEntryNumber: "NEW-GE-1" }]);
    expect(await prisma.passenger.findUniqueOrThrow({ where: { id: cancelPassengerId }, select: { tsaKnownTravelerNumber: true, globalEntryNumber: true } })).toEqual({ tsaKnownTravelerNumber: SECRETS.ktn, globalEntryNumber: "NEW-GE-1" });
    // date of birth and gender were never sent to the page, so the blank fields leave what is on file untouched
    const kept = await prisma.passenger.findUniqueOrThrow({ where: { id: cancelPassengerId }, select: { dateOfBirth: true, gender: true } });
    expect(kept.dateOfBirth?.toISOString().slice(0, 10)).toBe("1970-03-04");
    expect(kept.gender).toBe("FEMALE");
  });

  it("a date of birth or gender typed on the cancellation form corrects the stored value", async () => {
    const { confirmCancellationByCustomer } = await import("@/server/actions/cancellation");
    const again = await prisma.quote.findFirstOrThrow({ where: { secureToken: cancelToken } });
    await prisma.quote.update({ where: { id: again.id }, data: { status: "CANCELLATION_FORM_SENT" } }); // the previous test confirmed it
    await confirmCancellationByCustomer(cancelToken, [{ id: cancelPassengerId, firstName: SECRETS.firstName, lastName: "Historic", dateOfBirth: "1971-05-06", gender: "MALE" }]);
    const changed = await prisma.passenger.findUniqueOrThrow({ where: { id: cancelPassengerId }, select: { dateOfBirth: true, gender: true } });
    expect(changed.dateOfBirth?.toISOString().slice(0, 10)).toBe("1971-05-06");
    expect(changed.gender).toBe("MALE");
  });
});
