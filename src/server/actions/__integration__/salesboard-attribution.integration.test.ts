// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

// REAL-DATABASE proof of what the Salesboard counts, driven through the real Server Actions (21 Dec 2026 audit). The rules it pins are the CURRENT ones, including the two that are
// the owner's to decide and were deliberately not changed (see docs/OWNER_ACTIONS_AND_DECISIONS.md section 22):
//   * a sale is a booking saved as Confirmed; the "Notify team of new sale" e-mail writes nothing that the board reads;
//   * it is attributed to the agent who SENT the quote, not to whoever owns the lead today;
//   * a formal (customer-signed) cancellation keeps the original profit; setting the booking to Canceled by hand removes it.
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
}

type Actor = { id: string; role: string; companyId: string; status: string; fullName: string; email: string };
let currentActor: Actor | null = null;
const sent: unknown[] = [];
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => currentActor), DEV_ACCOUNT_COOKIE: "compass_dev_account" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => unknown) => void fn() }));
vi.mock("@/server/email/service", () => ({ sendEmail: vi.fn(async (args: unknown) => (sent.push(args), { ok: true, messageId: "test" })) }));
vi.mock("@/server/email/gmail-send", () => ({ checkGmailSendReadiness: vi.fn(async () => ({ ready: true, verified: true })), sendViaGmail: vi.fn(async () => ({ ok: true, messageId: "test" })) }));

const TAG = `sb${Date.now()}`;
const HOME = `home-${TAG}`;
const OTHER = `other-${TAG}`;
type Prisma = typeof import("@/lib/prisma").prisma;
let prisma: Prisma;
let admin: Actor;
let agentA: Actor;
let agentB: Actor;
let otherAdmin: Actor;
const contactIds: string[] = [];
let n = 0;

async function account(name: string, role: "ADMIN" | "TRAVEL_AGENT", companyId: string): Promise<Actor> {
  const a = await prisma.account.create({ data: { fullName: name, email: `${name.toLowerCase().replace(/\s/g, "")}-${TAG}@example.test`, role, status: "ACTIVE", companyId } });
  return { id: a.id, role: a.role, companyId: a.companyId, status: a.status, fullName: a.fullName, email: a.email };
}

/** A sent quote with a signed booking waiting for ticketing. `sender` null = a quote nobody is recorded as having sent. */
async function sale(opts: { sender: Actor | null; price: number; company?: string; originalQuoteId?: string; exchange?: { fee: number; difference: number } }) {
  const i = ++n;
  const company = opts.company ?? HOME;
  const owner = company === HOME ? agentA : otherAdmin;
  const contact = await prisma.contact.create({ data: { firstName: "Cust", lastName: `Omer${i}`, companyId: company, ownerId: owner.id, primaryEmail: `c${i}-${TAG}@example.test` } });
  contactIds.push(contact.id);
  const lead = await prisma.lead.create({ data: { contactId: contact.id, status: "BOOKED", source: "PHONE", assignedAgentId: owner.id } });
  const quote = await prisma.quote.create({
    data: {
      quoteNumber: `Q-${TAG}-${i}`,
      secureToken: `tok-${TAG}-${i}`,
      leadId: lead.id,
      contactId: contact.id,
      status: "BOOKED",
      agentId: opts.sender?.id ?? null,
      sentByAgentId: opts.sender?.id ?? null,
      adults: 1,
      adultPrice: opts.price,
      total: opts.price,
      originalQuoteId: opts.originalQuoteId,
      ...(opts.exchange ? { exchangeFee: opts.exchange.fee, fareDifference: opts.exchange.difference } : {}),
    },
  });
  const booking = await prisma.booking.create({
    data: { quoteId: quote.id, leadId: lead.id, contactId: contact.id, bookingReference: `BFT-${TAG.slice(-5)}${i}`, contactPhone: "+12125550100", contactEmail: `c${i}-${TAG}@example.test`, billingAddress: "a", billingCity: "b", billingState: "c", billingZip: "d", billingCountry: "US" },
  });
  return { lead, quote, booking };
}

async function confirm(bookingId: string, fare: number, taxes = 0, fee = 0) {
  const { updateBookingTicketing } = await import("@/server/actions/bookings");
  currentActor = admin;
  await updateBookingTicketing({ bookingId, status: "CONFIRMED", airlineConfirmationNumber: "ABC123", fareAmount: fare, taxAmount: taxes, serviceFeeAmount: fee } as never);
}

async function board(viewer: Actor = admin, range: Parameters<typeof import("@/server/queries/salesboard").getSalesboard>[1] = "all") {
  const { getSalesboard, summarizeSalesboard } = await import("@/server/queries/salesboard");
  const rows = await getSalesboard(viewer as never, range);
  const by = Object.fromEntries(rows.map((r) => [r.fullName, [r.profit, r.bookingCount]]));
  return { by, total: summarizeSalesboard(rows) };
}

describe.skipIf(!enabled)("what the Salesboard counts", () => {
  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    await prisma.company.create({ data: { id: HOME, name: "Home Co", signatureTemplate: "Regards" } });
    await prisma.company.create({ data: { id: OTHER, name: "Other Co", signatureTemplate: "Regards" } });
    admin = await account("Ada Admin", "ADMIN", HOME);
    agentA = await account("Agent A", "TRAVEL_AGENT", HOME);
    agentB = await account("Agent B", "TRAVEL_AGENT", HOME);
    otherAdmin = await account("Other Admin", "ADMIN", OTHER);
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.activity.deleteMany({ where: { contactId: { in: contactIds } } });
    await prisma.emailLog.deleteMany({ where: { OR: [{ contactId: { in: contactIds } }] } }).catch(() => undefined);
    await prisma.contact.deleteMany({ where: { id: { in: contactIds } } });
    await prisma.$disconnect();
  });

  let first: Awaited<ReturnType<typeof sale>>;

  it("A. a signed booking is not on the board; saving it as Confirmed puts it there once, without any notification", async () => {
    first = await sale({ sender: agentA, price: 1000 });
    expect((await board()).by).toEqual({});
    await confirm(first.booking.id, 700, 50, 20);
    expect((await board()).by).toEqual({ "Agent A": [230, 1] }); // 1000 - 700 - 50 - 20
  });

  it("B. saving again, and pressing 'Notify team of new sale' twice (even at once), changes nothing on the board", async () => {
    await confirm(first.booking.id, 700, 50, 20);
    const { sendNewSaleNotification } = await import("@/server/actions/bookings");
    currentActor = admin;
    await Promise.allSettled([sendNewSaleNotification(first.booking.id), sendNewSaleNotification(first.booking.id)]);
    await sendNewSaleNotification(first.booking.id).catch(() => undefined);
    const b = await board();
    expect(b.by).toEqual({ "Agent A": [230, 1] });
    expect(b.total.totalProfit).toBe(230);
    expect(await prisma.booking.count({ where: { quoteId: first.quote.id } })).toBe(1);
  });

  it("a second booking for one quote is impossible (the database refuses it)", async () => {
    await expect(
      prisma.booking.create({ data: { quoteId: first.quote.id, leadId: first.lead.id, contactId: first.booking.contactId, bookingReference: `DUP-${TAG}`, contactPhone: "1", contactEmail: "d@example.test", billingAddress: "a", billingCity: "b", billingState: "c", billingZip: "d", billingCountry: "US" } })
    ).rejects.toThrow();
  });

  it("C. an exchange adds only its own increment to the original sale", async () => {
    const exchange = await sale({ sender: agentA, price: 150, originalQuoteId: first.quote.id, exchange: { fee: 50, difference: 100 } });
    await confirm(exchange.booking.id, 100);
    expect((await board()).by).toEqual({ "Agent A": [280, 2] }); // 230 + (150 - 100)
  });

  it("editing a confirmed sale's cost changes the board once and keeps the old figure in the audit log", async () => {
    const changes = () => prisma.auditLog.findMany({ where: { entityId: first.booking.id, action: "BOOKING_PROFIT_CHANGED" }, select: { metadata: true, actorId: true } });
    expect(await changes()).toEqual([]); // confirming, and saving again unchanged, record nothing
    await confirm(first.booking.id, 720, 50, 20);
    expect((await board()).by).toEqual({ "Agent A": [260, 2] });
    expect(await changes()).toEqual([{ metadata: { from: 230, to: 210 }, actorId: admin.id }]);
    await confirm(first.booking.id, 700, 50, 20);
    expect((await board()).by).toEqual({ "Agent A": [280, 2] });
    expect(await changes()).toHaveLength(2);
  });

  it("attribution stays with the sender when the lead is handed to someone else", async () => {
    await prisma.lead.update({ where: { id: first.lead.id }, data: { assignedAgentId: agentB.id } });
    expect((await board()).by).toEqual({ "Agent A": [280, 2] });
  });

  it("D. a formal cancellation keeps the original profit (current rule; the owner's decision)", async () => {
    await prisma.quote.update({ where: { id: first.quote.id }, data: { status: "CANCELLATION_CONFIRMED" } });
    expect((await board()).by).toEqual({ "Agent A": [280, 2] });
    await prisma.quote.update({ where: { id: first.quote.id }, data: { status: "BOOKED" } });
    // the same for a cancelled exchange: both the sale and its exchange increment remain
    const exchange = await prisma.quote.findFirstOrThrow({ where: { originalQuoteId: first.quote.id }, select: { id: true } });
    await prisma.quote.update({ where: { id: exchange.id }, data: { status: "CANCELLATION_CONFIRMED" } });
    expect((await board()).by).toEqual({ "Agent A": [280, 2] });
  });

  it("E. setting a confirmed booking to Canceled by hand removes it from the board (and the history records it)", async () => {
    const second = await sale({ sender: agentB, price: 400 });
    await confirm(second.booking.id, 100);
    expect((await board()).by["Agent B"]).toEqual([300, 1]);
    const { updateBookingTicketing } = await import("@/server/actions/bookings");
    currentActor = admin;
    await updateBookingTicketing({ bookingId: second.booking.id, status: "CANCELED" } as never);
    expect((await board()).by["Agent B"]).toBeUndefined();
    const history = await prisma.bookingStatusHistory.findMany({ where: { bookingId: second.booking.id }, orderBy: { changedAt: "asc" }, select: { toStatus: true } });
    expect(history.map((h) => h.toStatus)).toEqual(["CONFIRMED", "CANCELED"]);
  });

  it("several users: each has their own total, and the board total is their sum", async () => {
    const third = await sale({ sender: agentB, price: 900 });
    await confirm(third.booking.id, 500, 100);
    const b = await board();
    expect(b.by).toEqual({ "Agent A": [280, 2], "Agent B": [300, 1] });
    expect(b.total.totalProfit).toBe(580);
  });

  it("a booking whose quote has no recorded sender is on nobody's line (there is nobody to attribute it to)", async () => {
    const orphan = await sale({ sender: null, price: 800 });
    await confirm(orphan.booking.id, 100);
    expect((await board()).total.totalProfit).toBe(580);
  });

  it("the sale counts on the day it was (last) confirmed, so date ranges include it in exactly one period", async () => {
    const past = new Date("2026-03-10T18:00:00Z");
    await prisma.bookingStatusHistory.updateMany({ where: { bookingId: first.booking.id, toStatus: "CONFIRMED" }, data: { changedAt: past } });
    const march = await board(admin, { start: new Date("2026-03-01T00:00:00Z"), endExclusive: new Date("2026-04-01T00:00:00Z") } as never);
    expect(march.by).toEqual({ "Agent A": [230, 1] });
    const april = await board(admin, { start: new Date("2026-04-01T00:00:00Z"), endExclusive: new Date("2026-05-01T00:00:00Z") } as never);
    expect(april.total.totalProfit).toBe(0);
  });

  it("another company's sales never appear, and this company's never appear there", async () => {
    const theirs = await sale({ sender: otherAdmin, price: 5000, company: OTHER });
    const { updateBookingTicketing } = await import("@/server/actions/bookings");
    currentActor = otherAdmin;
    await updateBookingTicketing({ bookingId: theirs.booking.id, status: "CONFIRMED", airlineConfirmationNumber: "ZZZ999", fareAmount: 1000 } as never);
    expect((await board(admin)).total.totalProfit).toBe(580);
    expect((await board(otherAdmin)).by).toEqual({ "Other Admin": [4000, 1] });
    // and this company's admin cannot change their booking
    currentActor = admin;
    await expect(updateBookingTicketing({ bookingId: theirs.booking.id, status: "CANCELED" } as never)).rejects.toThrow("You are not authorized to update this booking");
  });

  it("a failed confirmation (no ticket cost) changes nothing", async () => {
    const pending = await sale({ sender: agentB, price: 700 });
    const { updateBookingTicketing } = await import("@/server/actions/bookings");
    currentActor = admin;
    await expect(updateBookingTicketing({ bookingId: pending.booking.id, status: "CONFIRMED", airlineConfirmationNumber: "QQQ111" } as never)).rejects.toThrow("required to confirm a booking");
    const row = await prisma.booking.findUniqueOrThrow({ where: { id: pending.booking.id } });
    expect(row.status).toBe("PENDING_TICKETING");
    expect(row.profitAmount).toBeNull();
    expect((await board()).total.totalProfit).toBe(580);
  });
});
