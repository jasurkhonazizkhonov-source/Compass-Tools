// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";

// REAL-DATABASE tests for the workflows that had none: the cancellation of a charged booking (request, approval, form, customer confirmation), the exchange
// approval, and a task's life. Two people (or one double click) deciding at the same moment must leave exactly one decision and one consistent record.
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied. Nothing is e-mailed.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
  process.env.IP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.IP_HASH_KEY ??= randomBytes(32).toString("base64");
}

type Role = "ADMIN" | "MANAGER" | "TRAVEL_AGENT" | "MARKETING_AGENT";
type Actor = { id: string; role: Role; companyId: string; fullName: string; email: string; phone: string | null; status: string; paymentPermissions: string[]; bookingPermissions: string[]; sessionCreatedAt: Date };
let currentActor: Actor | null = null;
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => currentActor) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
const sendEmail = vi.fn(async () => ({ ok: true as const }));
vi.mock("@/server/email/service", () => ({ sendEmail: (...a: unknown[]) => sendEmail(...(a as [])) }));

const TAG = `wf-${Date.now()}`;
const CO = `co-${TAG}`;

describe.skipIf(!enabled)("change workflows - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let cancellation: typeof import("../cancellation");
  let exchange: typeof import("../exchange");
  let tasks: typeof import("../tasks");
  const actors: Partial<Record<Role, Actor>> = {};
  let airports: number[] = [];
  let n = 0;
  const as = (role: Role | null) => {
    currentActor = role ? actors[role]! : null;
  };

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    cancellation = await import("../cancellation");
    exchange = await import("../exchange");
    tasks = await import("../tasks");
    airports = (await prisma.airport.findMany({ take: 2, select: { id: true } })).map((a) => a.id);
    await prisma.company.create({ data: { id: CO, name: "Workflow Co", signatureTemplate: "Regards" } });
    for (const role of ["ADMIN", "MANAGER", "TRAVEL_AGENT", "MARKETING_AGENT"] as const) {
      const a = await prisma.account.create({ data: { fullName: `${role} ${TAG}`, email: `${role.toLowerCase()}-${TAG}@example.test`, role, status: "ACTIVE", companyId: CO } });
      actors[role] = { id: a.id, role, companyId: CO, fullName: a.fullName, email: a.email, phone: null, status: "ACTIVE", paymentPermissions: [], bookingPermissions: [], sessionCreatedAt: new Date() };
    }
    // A Manager sees their own team's records: put the agent in it.
    await prisma.account.update({ where: { id: actors.TRAVEL_AGENT!.id }, data: { managerId: actors.MANAGER!.id } });
  });
  afterAll(async () => {
    if (!enabled) return;
    await prisma.contact.deleteMany({ where: { companyId: CO } });
    await prisma.$disconnect();
  });

  async function chargedQuote() {
    n++;
    const contact = await prisma.contact.create({ data: { firstName: "Casey", lastName: `${n}-${TAG}`, primaryEmail: `c${n}-${TAG}@example.test`, companyId: CO, ownerId: actors.TRAVEL_AGENT!.id } });
    const lead = await prisma.lead.create({ data: { contactId: contact.id, status: "BOOKED", source: "OTHER", assignedAgentId: actors.TRAVEL_AGENT!.id } });
    const quote = await prisma.quote.create({
      data: {
        quoteNumber: `Q-${TAG}-${n}`, secureToken: `tok-${TAG}-${n}`, leadId: lead.id, contactId: contact.id, status: "CHARGED", signedAt: new Date(), agentId: actors.TRAVEL_AGENT!.id, sentByAgentId: actors.TRAVEL_AGENT!.id, adults: 1, adultPrice: 500, total: 500,
        itinerary: { create: { tripType: "ONE_WAY", segments: { create: [{ sequence: 1, flightNumber: "1", cabin: "ECONOMY", departureAirportId: airports[0], arrivalAirportId: airports[1], departureAt: new Date("2027-05-01T10:00:00Z"), arrivalAt: new Date("2027-05-01T14:00:00Z"), durationMinutes: 240 }] } } },
      },
      include: { itinerary: { include: { segments: true } } },
    });
    const booking = await prisma.booking.create({
      data: { quoteId: quote.id, leadId: lead.id, contactId: contact.id, bookingReference: `BFT-${TAG}-${n}`, contactPhone: "+12125550100", contactEmail: contact.primaryEmail!, billingAddress: "1 Main", billingCity: "X", billingState: "IL", billingZip: "1", billingCountry: "US", totalAmount: 500, status: "CONFIRMED", passengers: { create: [{ type: "ADULT", firstName: "Casey", lastName: "T" }] } },
      include: { passengers: true },
    });
    return { quote, booking, lead, segment: quote.itinerary!.segments[0].id };
  }
  const state = async (quoteId: string) => ({
    quote: (await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).status,
    requests: (await prisma.quoteCancellationRequest.findMany({ where: { quoteId }, select: { status: true }, orderBy: { createdAt: "asc" } })).map((r) => r.status),
    history: await prisma.quoteStatusHistory.count({ where: { quoteId } }),
  });
  const outcomes = (results: PromiseSettledResult<unknown>[]) => results.filter((r) => r.status === "fulfilled").length;

  const proposal = (originalQuoteId: string) => ({
    originalQuoteId, tripType: "ONE_WAY" as const, source: "MANUAL" as const, adults: 1, children: 0, infants: 0, adultPrice: 100, childPrice: 0, infantPrice: 0, taxes: 0, serviceFee: 0, gratuity: 0, currency: "USD" as const,
    segments: [{ sequence: 1, departureAirportId: airports[1], arrivalAirportId: airports[0], departureAt: "2027-06-01T10:00", arrivalAt: "2027-06-01T14:00", flightNumber: "2", cabin: "ECONOMY" as const, durationMinutes: 240 }],
  });

  describe("cancellation of a charged booking", () => {
    it("runs request, approval, form and customer confirmation in order; the booking is untouched until the final step", async () => {
      const x = await chargedQuote();
      as("TRAVEL_AGENT");
      await cancellation.sendCancellationForApproval({ quoteId: x.quote.id, segmentIds: [x.segment] });
      await expect(cancellation.confirmCancellation((await prisma.quoteCancellationRequest.findFirstOrThrow({ where: { quoteId: x.quote.id } })).id)).rejects.toThrow(/Only an Admin or Manager/);
      as("MANAGER");
      const request = await prisma.quoteCancellationRequest.findFirstOrThrow({ where: { quoteId: x.quote.id } });
      await cancellation.confirmCancellation(request.id);
      as("TRAVEL_AGENT");
      sendEmail.mockClear();
      await cancellation.sendCancellationForm(request.id);
      expect(sendEmail).toHaveBeenCalledTimes(1);
      as(null);
      expect(await cancellation.confirmCancellationByCustomer(x.quote.secureToken)).toEqual({ alreadyConfirmed: false });
      expect(await state(x.quote.id)).toEqual({ quote: "CANCELLATION_SUBMITTED", requests: ["CONFIRMED"], history: 4 });
      expect((await prisma.booking.findUniqueOrThrow({ where: { id: x.booking.id } })).status).toBe("CONFIRMED");
    });

    it("six simultaneous requests for one quote create one request and one step", async () => {
      const x = await chargedQuote();
      as("TRAVEL_AGENT");
      const results = await Promise.allSettled(Array.from({ length: 6 }, () => cancellation.sendCancellationForApproval({ quoteId: x.quote.id, segmentIds: [x.segment] })));
      expect(outcomes(results)).toBe(1);
      expect(await state(x.quote.id)).toEqual({ quote: "PENDING_CANCELLATION_APPROVAL", requests: ["PENDING"], history: 1 });
    });

    it("approving and disregarding at the same moment leaves exactly one decision, consistent in both records", async () => {
      for (let round = 0; round < 6; round++) {
        const x = await chargedQuote();
        as("TRAVEL_AGENT");
        await cancellation.sendCancellationForApproval({ quoteId: x.quote.id, segmentIds: [x.segment] });
        const request = await prisma.quoteCancellationRequest.findFirstOrThrow({ where: { quoteId: x.quote.id } });
        as("MANAGER");
        const results = await Promise.allSettled(round % 2 ? [cancellation.disregardCancellation(request.id), cancellation.confirmCancellation(request.id)] : [cancellation.confirmCancellation(request.id), cancellation.disregardCancellation(request.id)]);
        const after = await state(x.quote.id);
        // Disregarding an approval that has just happened is allowed (it is a later decision); what may never happen is a mixed record.
        expect([
          { quote: "CANCELLATION_APPROVED", requests: ["CONFIRMED"] },
          { quote: "CHARGED", requests: ["DISREGARDED"] },
        ]).toContainEqual({ quote: after.quote, requests: after.requests });
        expect(after.history).toBe(1 + outcomes(results));
        // The history must read as one chain: each step starts where the previous one ended (a decision taken on a stale read breaks it).
        const steps = (await prisma.quoteStatusHistory.findMany({ where: { quoteId: x.quote.id } })).map((s) => `${s.fromStatus}>${s.toStatus}`).filter((s) => s !== "CHARGED>PENDING_CANCELLATION_APPROVAL");
        expect([
          ["PENDING_CANCELLATION_APPROVAL>CANCELLATION_APPROVED"],
          ["PENDING_CANCELLATION_APPROVAL>CHARGED"],
          ["CANCELLATION_APPROVED>CHARGED", "PENDING_CANCELLATION_APPROVAL>CANCELLATION_APPROVED"],
        ]).toContainEqual(steps.sort());
      }
    });

    it("a cancellation request and an exchange proposal sent at the same moment: one of them goes through, not both", async () => {
      for (let round = 0; round < 4; round++) {
        const x = await chargedQuote();
        as("TRAVEL_AGENT");
        const cancel = () => cancellation.sendCancellationForApproval({ quoteId: x.quote.id, segmentIds: [x.segment] });
        const propose = () => exchange.sendExchangeForApproval(proposal(x.quote.id));
        const results = await Promise.allSettled(round % 2 ? [cancel(), propose()] : [propose(), cancel()]);
        expect(outcomes(results)).toBe(1);
        const status = (await prisma.quote.findUniqueOrThrow({ where: { id: x.quote.id } })).status;
        const requests = await prisma.quoteCancellationRequest.count({ where: { quoteId: x.quote.id } });
        const proposals = await prisma.quote.count({ where: { originalQuoteId: x.quote.id } });
        expect([["PENDING_CANCELLATION_APPROVAL", 1, 0], ["EXCHANGED", 0, 1]]).toContainEqual([status, requests, proposals]);
      }
    });

    it("a customer's double confirmation records one step and notifies once", async () => {
      const x = await chargedQuote();
      as("TRAVEL_AGENT");
      await cancellation.sendCancellationForApproval({ quoteId: x.quote.id, segmentIds: [x.segment] });
      const request = await prisma.quoteCancellationRequest.findFirstOrThrow({ where: { quoteId: x.quote.id } });
      as("MANAGER");
      await cancellation.confirmCancellation(request.id);
      await cancellation.sendCancellationForm(request.id);
      as(null);
      const results = await Promise.all(Array.from({ length: 5 }, () => cancellation.confirmCancellationByCustomer(x.quote.secureToken)));
      expect(results.filter((r) => !r.alreadyConfirmed)).toHaveLength(1);
      expect(await prisma.quoteStatusHistory.count({ where: { quoteId: x.quote.id, toStatus: "CANCELLATION_SUBMITTED" } })).toBe(1);
      expect(await prisma.notification.count({ where: { quoteId: x.quote.id, type: "CANCELLATION_SUBMITTED", accountId: actors.ADMIN!.id } })).toBe(1);
    });
  });

  describe("exchange approval", () => {
    it("one proposal per charged quote, even when sent twice at once; approval and disapproval at once leave one decision", async () => {
      const x = await chargedQuote();
      as("TRAVEL_AGENT");
      const sent = await Promise.allSettled([exchange.sendExchangeForApproval(proposal(x.quote.id)), exchange.sendExchangeForApproval(proposal(x.quote.id))]);
      expect(outcomes(sent)).toBe(1);
      const proposals = await prisma.quote.findMany({ where: { originalQuoteId: x.quote.id } });
      expect(proposals).toHaveLength(1);
      as("MANAGER");
      const decided = await Promise.allSettled([exchange.approveExchange(proposals[0].id), exchange.disapproveExchange(proposals[0].id)]);
      expect(outcomes(decided)).toBe(1);
      const after = await prisma.quote.findUniqueOrThrow({ where: { id: proposals[0].id } });
      const original = await prisma.quote.findUniqueOrThrow({ where: { id: x.quote.id } });
      expect([["EXCHANGE_APPROVED", "EXCHANGED"], ["EXCHANGE_DISAPPROVED", "CHARGED"]]).toContainEqual([after.status, original.status]);
    });
  });

  describe("a task's life", () => {
    it("create, change the due time, hand over, complete, reopen and delete, each recorded; a Marketing agent cannot be given one", async () => {
      const x = await chargedQuote();
      as("TRAVEL_AGENT");
      await tasks.createTask({ title: `Call back ${TAG}`, leadId: x.lead.id, dueAt: new Date("2027-01-01T10:00:00Z").toISOString() } as never);
      const task = await prisma.task.findFirstOrThrow({ where: { title: `Call back ${TAG}` } });
      expect(task.assigneeId).toBe(actors.TRAVEL_AGENT!.id);
      await tasks.updateTask({ taskId: task.id, dueAt: new Date("2027-02-01T10:00:00Z").toISOString() } as never);
      await expect(tasks.reassignTask(task.id, actors.MARKETING_AGENT!.id)).rejects.toThrow(/access to Tasks/);
      await tasks.reassignTask(task.id, actors.MANAGER!.id);
      as("MANAGER");
      await tasks.toggleTask(task.id);
      expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).completedAt).not.toBeNull();
      await tasks.toggleTask(task.id);
      expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).completedAt).toBeNull();
      await tasks.deleteTask(task.id);
      expect(await prisma.task.count({ where: { id: task.id } })).toBe(0);
      expect(await prisma.activity.count({ where: { leadId: x.lead.id, type: { startsWith: "TASK_" } } })).toBeGreaterThanOrEqual(3);
    });
  });
});
