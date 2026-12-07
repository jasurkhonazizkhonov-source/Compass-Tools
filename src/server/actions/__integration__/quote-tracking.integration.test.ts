// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

// REAL-DATABASE tests for what opening a quote link records. A customer, a mail scanner and a link preview may open the same link at once, and an agent may cancel
// (or the customer sign) at that very moment: each step is recorded once, and an opening never moves a quote back from what has happened to it.
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied. Every address is @example.test.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
}
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => null) })); // the public visitor
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));

const TAG = `qt-${Date.now()}`;

describe.skipIf(!enabled)("opening a quote link - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let actions: typeof import("../booking");
  const contactIds: string[] = [];
  let n = 0;

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    actions = await import("../booking");
    await prisma.company.upsert({ where: { id: "default-company" }, update: {}, create: { id: "default-company", name: "Test Co", signatureTemplate: "Regards" } });
  });
  afterAll(async () => {
    if (!enabled) return;
    await prisma.contact.deleteMany({ where: { id: { in: contactIds } } });
    await prisma.$disconnect();
  });

  async function quote() {
    n++;
    const contact = await prisma.contact.create({ data: { firstName: "Casey", lastName: `${TAG}-${n}`, primaryEmail: `qt${n}-${TAG}@example.test`, companyId: "default-company" } });
    contactIds.push(contact.id);
    const lead = await prisma.lead.create({ data: { contactId: contact.id, status: "QUOTED", source: "OTHER" } });
    return prisma.quote.create({ data: { quoteNumber: `Q-${TAG}-${n}`, secureToken: `tok-${TAG}-${n}`, leadId: lead.id, contactId: contact.id, status: "SENT", total: 100, adultPrice: 100 } });
  }
  const records = async (quoteId: string) => ({
    status: (await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).status,
    viewedHistory: await prisma.quoteStatusHistory.count({ where: { quoteId, toStatus: "VIEWED" } }),
    viewedActivity: await prisma.activity.count({ where: { quoteId, type: "QUOTE_STATUS_CHANGED" } }),
    formStarted: await prisma.activity.count({ where: { quoteId, type: "BOOKING_FORM_STARTED" } }),
  });

  it("eight simultaneous openings record one 'viewed' step and one 'opened the booking form' entry; reloading adds nothing", async () => {
    const q = await quote();
    const open = async () => {
      await actions.trackViewDealClicked(q.secureToken);
      await actions.trackBookingFormStarted(q.secureToken);
    };
    await Promise.all(Array.from({ length: 8 }, open));
    await open();
    expect(await records(q.id)).toEqual({ status: "VIEWED", viewedHistory: 1, viewedActivity: 1, formStarted: 1 });
  });

  it.each(["CANCELED", "SIGNED"] as const)("an opening that started just before the quote became %s does not move it back", async (status) => {
    const q = await quote();
    let opening: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Quote" WHERE "id" = ${q.id} FOR UPDATE`;
        opening = actions.trackViewDealClicked(q.secureToken); // reads SENT, then waits for the row
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await tx.quote.update({ where: { id: q.id }, data: { status } });
      },
      { timeout: 20_000 }
    );
    await opening;
    expect(await records(q.id)).toMatchObject({ status, viewedHistory: 0, viewedActivity: 0 });
  }, 30_000);
});
