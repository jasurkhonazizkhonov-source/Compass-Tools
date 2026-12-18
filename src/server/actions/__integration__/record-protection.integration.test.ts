// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";

// REAL-DATABASE proof of four protections that only a real PostgreSQL can show (cascades, row locks, unique constraints):
//   1. a lead or contact with bookings, payment records or signed forms is never deleted - not by a Manager, not by an Administrator, not in bulk;
//   2. an unsubscribe is permanent: it survives the removal of the subscriber, the sequence, the lead and the contact, in any letter case, and no import re-adds it;
//   3. a payment confirmation is recorded once, whatever is clicked, retried or sent concurrently;
//   4. cancelling a signed quote cancels its unticketed booking in the same step and deletes nothing.
// Runs only when INTEGRATION_DATABASE_URL points at a DISPOSABLE PostgreSQL with this repo's migrations applied. Every address is @example.test.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;
if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test";
  process.env.CARD_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.IP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.IP_HASH_KEY ??= randomBytes(32).toString("base64");
}

type Role = "ADMIN" | "MANAGER" | "TRAVEL_AGENT" | "TICKETING_AGENT" | "MARKETING_AGENT" | "FLIGHT_EXPERT";
type Actor = { id: string; role: Role; companyId: string; fullName: string; email: string; phone: string | null; status: string; paymentPermissions: string[]; bookingPermissions: string[]; sessionCreatedAt: Date };
let currentActor: Actor | null = null;
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => currentActor) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/server/email/gmail-send", () => ({ checkGmailSendReadiness: vi.fn(async () => ({ ready: true, verified: false })), sendViaGmail: vi.fn(async () => ({ ok: false, error: "test: no mail is sent", code: "NOT_CONNECTED" })) }));

const TAG = `rp-${Date.now()}`;
const CO = `co-${TAG}`;

describe.skipIf(!enabled)("record protection - real PostgreSQL", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let leads: typeof import("../leads");
  let contacts: typeof import("../contacts");
  let bulk: typeof import("../bulk-selection");
  let quotes: typeof import("../quotes");
  let bookings: typeof import("../bookings");
  let payments: typeof import("../payment-methods");
  let subscribers: typeof import("../subscribers");
  let sequences: typeof import("../sequences");
  let optOut: typeof import("@/server/email-opt-out");
  let recipients: typeof import("@/server/sequence-recipients");
  const actors: Partial<Record<Role, Actor>> = {};
  const accountIds: string[] = [];
  let n = 0;

  const as = (role: Role) => {
    currentActor = actors[role]!;
  };

  async function makeContact(extra: { email?: string } = {}) {
    n++;
    const email = extra.email ?? `c${n}-${TAG}@example.test`;
    return prisma.contact.create({ data: { firstName: "Cust", lastName: `${n}-${TAG}`, primaryEmail: email, companyId: CO, ownerId: actors.MANAGER!.id } });
  }
  async function makeLead(contactId: string) {
    return prisma.lead.create({ data: { contactId, status: "QUOTED", source: "OTHER", assignedAgentId: actors.MANAGER!.id } });
  }
  async function makeQuote(leadId: string, contactId: string, status: "DRAFT" | "SENT" | "VIEWED" | "SIGNED" | "BOOKED" = "SENT") {
    n++;
    return prisma.quote.create({
      data: { quoteNumber: `Q-${TAG}-${n}`, secureToken: `tok-${TAG}-${n}`, leadId, contactId, status, ...(status === "SIGNED" || status === "BOOKED" ? { signedAt: new Date() } : {}), agentId: actors.MANAGER!.id, sentByAgentId: actors.MANAGER!.id, currency: "AUD", exchangeRate: 1.5, adults: 1, adultPrice: 500, total: 500 },
    });
  }
  async function makeBooked(bookingStatus: "PENDING_TICKETING" | "TICKETED" | "CONFIRMED" = "PENDING_TICKETING", quoteStatus: "SIGNED" | "BOOKED" = "SIGNED") {
    const contact = await makeContact();
    const lead = await makeLead(contact.id);
    const quote = await makeQuote(lead.id, contact.id, quoteStatus);
    n++;
    const booking = await prisma.booking.create({
      data: {
        quoteId: quote.id, leadId: lead.id, contactId: contact.id, bookingReference: `BFT-${TAG}-${n}`, contactPhone: "+12125550100", contactEmail: contact.primaryEmail!,
        billingAddress: "1 Main St", billingCity: "Springfield", billingState: "IL", billingZip: "62704", billingCountry: "US", totalAmount: 750, status: bookingStatus,
        passengers: { create: [{ type: "ADULT", firstName: "Jane", lastName: "Traveler" }] },
        signature: { create: { signedName: "Jane Traveler" } },
        paymentMethods: { create: [{ contactId: contact.id, cardholderName: "Jane Traveler", encryptedPan: "cv2.purged", last4: "1111", expiryMonth: 12, expiryYear: 2031, amountAllocated: 750 }] },
      },
      include: { paymentMethods: true },
    });
    return { contact, lead, quote, booking, card: booking.paymentMethods[0] };
  }
  const survives = async (x: Awaited<ReturnType<typeof makeBooked>>) => ({
    contact: await prisma.contact.count({ where: { id: x.contact.id } }),
    lead: await prisma.lead.count({ where: { id: x.lead.id } }),
    quote: await prisma.quote.count({ where: { id: x.quote.id } }),
    booking: await prisma.booking.count({ where: { id: x.booking.id } }),
    passengers: await prisma.passenger.count({ where: { bookingId: x.booking.id } }),
    signature: await prisma.signature.count({ where: { bookingId: x.booking.id } }),
    cards: await prisma.paymentMethod.count({ where: { bookingId: x.booking.id } }),
  });
  const ALL_THERE = { contact: 1, lead: 1, quote: 1, booking: 1, passengers: 1, signature: 1, cards: 1 };

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    leads = await import("../leads");
    contacts = await import("../contacts");
    bulk = await import("../bulk-selection");
    quotes = await import("../quotes");
    bookings = await import("../bookings");
    payments = await import("../payment-methods");
    subscribers = await import("../subscribers");
    sequences = await import("../sequences");
    optOut = await import("@/server/email-opt-out");
    recipients = await import("@/server/sequence-recipients");
    await prisma.company.create({ data: { id: CO, name: "Protection Co", signatureTemplate: "Regards" } });
    for (const role of ["ADMIN", "MANAGER", "MARKETING_AGENT"] as const) {
      const a = await prisma.account.create({ data: { fullName: `${role} ${TAG}`, email: `${role.toLowerCase()}-${TAG}@example.test`, role, status: "ACTIVE", companyId: CO } });
      accountIds.push(a.id);
      actors[role] = { id: a.id, role, companyId: CO, fullName: a.fullName, email: a.email, phone: null, status: "ACTIVE", paymentPermissions: ["payments.charge"], bookingPermissions: [], sessionCreatedAt: new Date() };
    }
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.contact.deleteMany({ where: { companyId: CO } });
    await prisma.sequence.deleteMany({ where: { createdById: { in: accountIds } } });
    await prisma.subscriber.deleteMany({ where: { companyId: CO } });
    // Audit rows are append-only and keep their author, so the accounts and the company stay in this disposable database.
    await prisma.$disconnect();
  });

  describe("deleting records with financial or signed history", () => {
    it.each(["MANAGER", "ADMIN"] as const)("%s: neither the lead nor the contact can be deleted; everything stays and the reason names the booking", async (role) => {
      const x = await makeBooked();
      as(role);
      const lead = await leads.deleteLead(x.lead.id);
      const contact = await contacts.deleteContact(x.contact.id);
      expect(lead?.error).toContain(x.booking.bookingReference);
      expect(lead?.error).toMatch(/cannot be deleted[\s\S]*payment card record[\s\S]*Nothing was deleted/);
      expect(contact?.error).toContain(x.booking.bookingReference);
      expect(await survives(x)).toEqual(ALL_THERE);
      expect(await prisma.auditLog.count({ where: { action: { in: ["LEAD_DELETE_BLOCKED", "CONTACT_DELETE_BLOCKED"] }, entityId: { in: [x.lead.id, x.contact.id] } } })).toBe(2);
    });

    it("a signed quote with no booking, and a card kept only on the contact, also protect their record", async () => {
      as("ADMIN");
      const a = await makeContact();
      const lead = await makeLead(a.id);
      await makeQuote(lead.id, a.id, "SIGNED");
      expect((await leads.deleteLead(lead.id))?.error).toMatch(/signed quote/);
      const b = await makeContact();
      await prisma.paymentMethod.create({ data: { contactId: b.id, cardholderName: "B", encryptedPan: "cv2.purged", last4: "2222", expiryMonth: 1, expiryYear: 2031 } });
      expect((await contacts.deleteContact(b.id))?.error).toMatch(/payment card record/);
      expect(await prisma.contact.count({ where: { id: { in: [a.id, b.id] } } })).toBe(2);
    });

    it("a record with only unsigned quotes is deleted as before", async () => {
      as("MANAGER");
      const c = await makeContact();
      const lead = await makeLead(c.id);
      const q = await makeQuote(lead.id, c.id, "SENT");
      expect(await leads.deleteLead(lead.id)).toBeUndefined();
      expect(await prisma.lead.count({ where: { id: lead.id } })).toBe(0);
      expect(await prisma.quote.count({ where: { id: q.id } })).toBe(0);
      expect(await contacts.deleteContact(c.id)).toBeUndefined();
      expect(await prisma.contact.count({ where: { id: c.id } })).toBe(0);
    });

    it("bulk delete (Administrator) skips protected records with the reason and deletes the rest", async () => {
      const x = await makeBooked();
      const free = await makeContact();
      const freeLead = await makeLead(free.id);
      as("ADMIN");
      const r = await bulk.bulkDeleteRecords({ kind: "leads", ids: [x.lead.id, freeLead.id] });
      expect(r).toMatchObject({ ok: true, deleted: 1, deletedIds: [freeLead.id] });
      if (r.ok) expect(r.failed).toEqual([expect.objectContaining({ id: x.lead.id, reason: expect.stringContaining(x.booking.bookingReference) })]);
      expect(await survives(x)).toEqual(ALL_THERE);
    });

    it("a signing in progress is waited for: the delete then sees the booking and keeps everything", async () => {
      const c = await makeContact();
      const lead = await makeLead(c.id);
      const q = await makeQuote(lead.id, c.id, "SENT");
      as("ADMIN");
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const isLocked = new Promise<void>((r) => (locked = r));
      // The same order submitBooking writes in: the quote first, then the booking that points at the lead.
      const signing = prisma.$transaction(
        async (tx) => {
          await tx.quote.update({ where: { id: q.id }, data: { status: "SIGNED", signedAt: new Date() } });
          locked();
          await held;
          await tx.booking.create({ data: { quoteId: q.id, leadId: lead.id, contactId: c.id, bookingReference: `BFT-${TAG}-race`, contactPhone: "1", contactEmail: c.primaryEmail!, billingAddress: "a", billingCity: "b", billingState: "c", billingZip: "d", billingCountry: "US", totalAmount: 1 } });
        },
        { timeout: 20_000 }
      );
      await isLocked;
      const deletion = leads.deleteLead(lead.id);
      await new Promise((r) => setTimeout(r, 500));
      release();
      await signing;
      expect((await deletion)?.error).toContain(`BFT-${TAG}-race`);
      expect(await prisma.booking.count({ where: { quoteId: q.id } })).toBe(1);
    });
  });

  describe("permanent opt-outs", () => {
    const blocked = async (email: string) => (await recipients.doNotEmail(CO, [email])).has(email.toLowerCase());

    it("removing subscribers keeps every unsubscribed and suppressed record and says so; active ones are removed", async () => {
      as("MARKETING_AGENT");
      const make = (email: string, status: "SUBSCRIBED" | "UNSUBSCRIBED" | "SUPPRESSED") => prisma.subscriber.create({ data: { companyId: CO, email: `${email}-${TAG}@example.test`, status } });
      const [active, gone, bounced, active2] = [await make("s-active", "SUBSCRIBED"), await make("s-unsub", "UNSUBSCRIBED"), await make("s-supp", "SUPPRESSED"), await make("s-active2", "SUBSCRIBED")];
      expect(await subscribers.deleteSubscriber(gone.id)).toEqual({ deleted: 0, kept: 1 });
      expect(await subscribers.deleteSubscribers([active.id, gone.id, bounced.id])).toEqual({ deleted: 1, kept: 2 });
      expect(await subscribers.deleteSubscribersMatchingFilter({ status: "UNSUBSCRIBED", excludeIds: [] })).toMatchObject({ deleted: 0 });
      const all = await subscribers.deleteSubscribersMatchingFilter({ excludeIds: [] });
      expect(all.deleted).toBeGreaterThanOrEqual(1);
      expect((await prisma.subscriber.findMany({ where: { id: { in: [active.id, gone.id, bounced.id, active2.id] } }, select: { id: true } })).map((s) => s.id).sort()).toEqual([gone.id, bounced.id].sort());
      expect(await blocked(gone.email)).toBe(true);
    });

    it("a bulk import re-adds neither an unsubscribed nor a suppressed address, in any letter case, and does not fail on them", async () => {
      as("MARKETING_AGENT");
      const upper = `Opted.Out-${TAG}@Example.test`;
      await prisma.subscriber.create({ data: { companyId: CO, email: upper, status: "UNSUBSCRIBED" } });
      await prisma.subscriber.create({ data: { companyId: CO, email: `blocked-${TAG}@example.test`, status: "SUPPRESSED" } });
      const r = await subscribers.createBulkSubscribers(`${upper.toLowerCase()}\nblocked-${TAG}@example.test\nfresh-${TAG}@example.test`, true);
      expect(r.created).toBe(1);
      expect(r.results.filter((x) => x.outcome === "previously_unsubscribed")).toHaveLength(2);
      expect(await prisma.subscriber.count({ where: { companyId: CO, email: { in: [upper], mode: "insensitive" } } })).toBe(1);
      expect(await blocked(upper.toLowerCase())).toBe(true);
    });

    it("a sequence unsubscribe is recorded against the address and outlives the sequence, the lead and the contact", async () => {
      as("ADMIN");
      const email = `Seq.Person-${TAG}@example.test`;
      const c = await makeContact({ email });
      const lead = await makeLead(c.id);
      const sequence = await prisma.sequence.create({ data: { name: `S ${TAG}`, createdById: actors.ADMIN!.id, steps: { create: [{ order: 0, subject: "Hi", body: "Body", delayMinutes: 0 }] } } });
      // As recorded before this change: the request exists only on the enrollment.
      await prisma.sequenceEnrollment.create({ data: { sequenceId: sequence.id, contactId: c.id, leadId: lead.id, status: "UNSUBSCRIBED", stopReason: "CUSTOMER_UNSUBSCRIBED", stoppedAt: new Date() } });
      expect(await blocked(email)).toBe(false);
      await sequences.deleteSequence(sequence.id);
      expect(await blocked(email)).toBe(true);
      expect(await leads.deleteLead(lead.id)).toBeUndefined();
      expect(await contacts.deleteContact(c.id)).toBeUndefined();
      expect(await blocked(email)).toBe(true);
    });

    it("an underscore or percent sign in one address never matches, blocks or unsubscribes a different address", async () => {
      as("MARKETING_AGENT");
      const other = await prisma.subscriber.create({ data: { companyId: CO, email: `abc-${TAG}@example.test`, status: "SUBSCRIBED" } });
      const percent = await prisma.subscriber.create({ data: { companyId: CO, email: `xyz123-${TAG}@example.test`, status: "SUBSCRIBED" } });
      expect(await prisma.$transaction((tx) => optOut.recordOptOut(tx, CO, [`a_c-${TAG}@example.test`, `x%3-${TAG}@example.test`], "SEQUENCE_LINK"))).toBe(2);
      expect((await prisma.subscriber.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("SUBSCRIBED");
      expect((await prisma.subscriber.findUniqueOrThrow({ where: { id: percent.id } })).status).toBe("SUBSCRIBED");
      expect(await blocked(`abc-${TAG}@example.test`)).toBe(false);
      expect(await blocked(`xyz123-${TAG}@example.test`)).toBe(false);
      expect(await blocked(`A_C-${TAG}@example.test`)).toBe(true);
      expect((await subscribers.createBulkSubscribers(`a-c-${TAG}@example.test`, true)).created).toBe(1);
    });

    it("recording an opt-out twice, or for a suppressed address, changes nothing already recorded", async () => {
      const email = `twice-${TAG}@example.test`;
      expect(await prisma.$transaction((tx) => optOut.recordOptOut(tx, CO, [email, email.toUpperCase()], "SEQUENCE_LINK"))).toBe(1);
      const first = await prisma.subscriber.findFirstOrThrow({ where: { companyId: CO, email } });
      expect(first).toMatchObject({ status: "UNSUBSCRIBED", unsubscribeSource: "SEQUENCE_LINK" });
      expect(await prisma.$transaction((tx) => optOut.recordOptOut(tx, CO, [email], "SEQUENCE_LINK"))).toBe(0);
      expect((await prisma.subscriber.findFirstOrThrow({ where: { id: first.id } })).unsubscribedAt).toEqual(first.unsubscribedAt);
      const s = await prisma.subscriber.create({ data: { companyId: CO, email: `supp2-${TAG}@example.test`, status: "SUPPRESSED" } });
      expect(await prisma.$transaction((tx) => optOut.recordOptOut(tx, CO, [s.email], "SEQUENCE_LINK"))).toBe(0);
      expect((await prisma.subscriber.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("SUPPRESSED");
    });
  });

  describe("payment confirmation is recorded once", () => {
    const counts = async (cardId: string, bookingId: string) => ({
      charges: await prisma.paymentCharge.count({ where: { paymentMethodId: cardId } }),
      activities: await prisma.activity.count({ where: { bookingId, type: "PAYMENT_CONFIRMED" } }),
    });

    it("the same request sent concurrently five times writes one charge and one activity", async () => {
      const x = await makeBooked();
      as("ADMIN");
      const input = { bookingId: x.booking.id, paymentMethodId: x.card.id, amount: 750, status: "SUCCEEDED" as const, requestId: randomUUID() };
      const results = await Promise.all(Array.from({ length: 5 }, () => payments.confirmPaymentReceived(input)));
      expect(results.every((r) => !r.needsConfirmation)).toBe(true);
      expect(new Set(results.map((r) => (r.needsConfirmation ? "" : r.id))).size).toBe(1);
      expect(results.filter((r) => !r.needsConfirmation && !r.replayed)).toHaveLength(1);
      expect(await counts(x.card.id, x.booking.id)).toEqual({ charges: 1, activities: 1 });
      // a later retry of that request is still the same record
      expect(await payments.confirmPaymentReceived(input)).toMatchObject({ replayed: true });
      expect(await counts(x.card.id, x.booking.id)).toEqual({ charges: 1, activities: 1 });
    });

    it("five different requests for the same successful charge (five tabs) write one; a second one needs explicit confirmation", async () => {
      const x = await makeBooked();
      as("ADMIN");
      const base = { bookingId: x.booking.id, paymentMethodId: x.card.id, amount: 750, status: "SUCCEEDED" as const };
      const results = await Promise.all(Array.from({ length: 5 }, () => payments.confirmPaymentReceived({ ...base, requestId: randomUUID() })));
      expect(results.filter((r) => r.needsConfirmation)).toHaveLength(4);
      expect(await counts(x.card.id, x.booking.id)).toEqual({ charges: 1, activities: 1 });
      // confirming the repeat is not enough once the two together pass the card's allocation: that needs its own, explicit confirmation
      const second = await payments.confirmPaymentReceived({ ...base, requestId: randomUUID(), confirmRepeat: true });
      expect(second).toMatchObject({ needsConfirmation: true, overAllocation: { allocated: 750, alreadyRecorded: 750, overBy: 750 } });
      expect(await counts(x.card.id, x.booking.id)).toEqual({ charges: 1, activities: 1 });
      const third = await payments.confirmPaymentReceived({ ...base, requestId: randomUUID(), confirmRepeat: true, confirmOverAllocation: true });
      expect(third).toMatchObject({ status: "SUCCEEDED", replayed: false });
      expect(await counts(x.card.id, x.booking.id)).toEqual({ charges: 2, activities: 2 });
    });

    it("a failed attempt followed by a success keeps both in history; reusing a request id with other details is refused", async () => {
      const x = await makeBooked();
      as("ADMIN");
      const requestId = randomUUID();
      await payments.confirmPaymentReceived({ bookingId: x.booking.id, paymentMethodId: x.card.id, amount: 750, status: "FAILED", requestId });
      await expect(payments.confirmPaymentReceived({ bookingId: x.booking.id, paymentMethodId: x.card.id, amount: 700, status: "SUCCEEDED", requestId })).rejects.toThrow(/already submitted with different details/);
      await payments.confirmPaymentReceived({ bookingId: x.booking.id, paymentMethodId: x.card.id, amount: 750, status: "SUCCEEDED", requestId: randomUUID() });
      expect(await counts(x.card.id, x.booking.id)).toEqual({ charges: 2, activities: 2 });
      expect((await prisma.paymentMethod.findUniqueOrThrow({ where: { id: x.card.id } })).workflowStatus).toBe("CONFIRMED");
    });

    it("a later FAILED attempt never relabels a card that already has a successful payment; the attempt is still kept in the history", async () => {
      const x = await makeBooked();
      as("ADMIN");
      const status = async () => (await prisma.paymentMethod.findUniqueOrThrow({ where: { id: x.card.id } })).workflowStatus;
      const record = (amount: number, outcome: "SUCCEEDED" | "FAILED") => payments.confirmPaymentReceived({ bookingId: x.booking.id, paymentMethodId: x.card.id, amount, status: outcome, requestId: randomUUID() });
      await record(100, "FAILED");
      expect(await status()).toBe("FAILED"); // no successful payment yet: the card is FAILED, as before
      await record(100, "SUCCEEDED");
      expect(await status()).toBe("CONFIRMED");
      await record(50, "FAILED"); // a second, unsuccessful try for the balance
      expect(await status()).toBe("CONFIRMED"); // the earlier success is not erased
      const history = await prisma.paymentCharge.findMany({ where: { paymentMethodId: x.card.id }, orderBy: { createdAt: "asc" }, select: { status: true } });
      expect(history.map((c) => c.status)).toEqual(["FAILED", "SUCCEEDED", "FAILED"]); // nothing recorded is changed or removed
      const failedNote = await prisma.activity.findMany({ where: { bookingId: x.booking.id, description: { contains: "recorded as failed" } }, select: { description: true } });
      expect(failedNote).toHaveLength(2);
      expect(failedNote.some((a) => /successful payment is already recorded/.test(a.description))).toBe(true);
    });

    it("setting the status directly cannot walk a card with a recorded successful payment back to failed, pending or authorized; the history and the status stay as they were", async () => {
      const x = await makeBooked();
      as("ADMIN");
      await payments.confirmPaymentReceived({ bookingId: x.booking.id, paymentMethodId: x.card.id, amount: 100, status: "SUCCEEDED", requestId: randomUUID() });
      const status = async () => (await prisma.paymentMethod.findUniqueOrThrow({ where: { id: x.card.id } })).workflowStatus;
      expect(await status()).toBe("CONFIRMED");
      for (const workflowStatus of ["FAILED", "PENDING", "AUTHORIZED"] as const) {
        await expect(payments.updatePaymentMethodWorkflowStatus({ bookingId: x.booking.id, paymentMethodId: x.card.id, workflowStatus })).rejects.toThrow(/successful payment is already recorded/);
        expect(await status()).toBe("CONFIRMED");
      }
      expect(await prisma.paymentCharge.count({ where: { paymentMethodId: x.card.id } })).toBe(1);
      await payments.updatePaymentMethodWorkflowStatus({ bookingId: x.booking.id, paymentMethodId: x.card.id, workflowStatus: "CANCELLED" }); // voiding stays possible
      expect(await status()).toBe("CANCELLED");
    });

    it("an amount with more than two decimals is compared and stored as the database rounds it", async () => {
      const x = await makeBooked();
      as("ADMIN");
      const base = { bookingId: x.booking.id, paymentMethodId: x.card.id, amount: 10.005, status: "SUCCEEDED" as const };
      const requestId = randomUUID();
      await payments.confirmPaymentReceived({ ...base, requestId });
      expect(await payments.confirmPaymentReceived({ ...base, requestId })).toMatchObject({ replayed: true });
      expect(await payments.confirmPaymentReceived({ ...base, requestId: randomUUID() })).toMatchObject({ needsConfirmation: true });
      expect(Number((await prisma.paymentCharge.findFirstOrThrow({ where: { paymentMethodId: x.card.id } })).amount)).toBe(10.01);
    });

    it("a request id used on one card is refused on another, and nothing is recorded there", async () => {
      const a = await makeBooked();
      const b = await makeBooked();
      as("ADMIN");
      const requestId = randomUUID();
      await payments.confirmPaymentReceived({ bookingId: a.booking.id, paymentMethodId: a.card.id, amount: 750, status: "SUCCEEDED", requestId });
      await expect(payments.confirmPaymentReceived({ bookingId: b.booking.id, paymentMethodId: b.card.id, amount: 750, status: "SUCCEEDED", requestId })).rejects.toThrow(/already submitted with different details/);
      expect(await counts(b.card.id, b.booking.id)).toEqual({ charges: 0, activities: 0 });
    });

    // N-07 (a RECORD of a payment taken outside the CRM; nothing here charges a card): payments up to the allocation are recorded as before, instalments included. Going past
    // it needs an explicit confirmation by whoever records it, is never blocked outright, and is written to the audit log. No role restriction and no reason is required.
    const total = async (cardId: string) => Number((await prisma.paymentCharge.aggregate({ where: { paymentMethodId: cardId, status: "SUCCEEDED" }, _sum: { amount: true } }))._sum.amount ?? 0);
    const auditEntries = (cardId: string) => prisma.auditLog.findMany({ where: { action: "PAYMENT_OVER_ALLOCATION_RECORDED", entityId: cardId } });

    it("concurrent different amounts cannot take the recorded total past the allocation without confirmation: exactly one fits", async () => {
      const x = await makeBooked();
      as("ADMIN");
      const results = await Promise.all([700, 701, 702].map((amount) => payments.confirmPaymentReceived({ bookingId: x.booking.id, paymentMethodId: x.card.id, amount, status: "SUCCEEDED", requestId: randomUUID() })));
      expect(results.filter((r) => !r.needsConfirmation)).toHaveLength(1);
      expect(results.filter((r) => r.needsConfirmation && r.overAllocation)).toHaveLength(2);
      expect(await total(x.card.id)).toBeLessThanOrEqual(750); // allocation is 750
      expect(await auditEntries(x.card.id)).toHaveLength(0);
    });

    it("instalments up to exactly the allocation are recorded without a warning; one cent more asks first; failed attempts are not counted", async () => {
      const x = await makeBooked();
      as("ADMIN");
      const pay = (amount: number, status: "SUCCEEDED" | "FAILED" = "SUCCEEDED", extra: Record<string, unknown> = {}) =>
        payments.confirmPaymentReceived({ bookingId: x.booking.id, paymentMethodId: x.card.id, amount, status, requestId: randomUUID(), ...extra });
      expect(await pay(750, "FAILED")).toMatchObject({ status: "FAILED" });
      expect(await pay(300)).toMatchObject({ status: "SUCCEEDED" });
      expect(await pay(450)).toMatchObject({ status: "SUCCEEDED" });
      expect(await total(x.card.id)).toBe(750);
      expect(await pay(0.01)).toMatchObject({ needsConfirmation: true, overAllocation: { overBy: 0.01 } });
      expect(await total(x.card.id)).toBe(750);
      expect(await auditEntries(x.card.id)).toHaveLength(0);
    });

    it("recording past the allocation after confirmation succeeds, is audited with the figures, and a retry of the same request is the same record", async () => {
      const x = await makeBooked();
      as("ADMIN");
      await payments.confirmPaymentReceived({ bookingId: x.booking.id, paymentMethodId: x.card.id, amount: 700, status: "SUCCEEDED", requestId: randomUUID() });
      const requestId = randomUUID();
      const entry = { bookingId: x.booking.id, paymentMethodId: x.card.id, amount: 100, status: "SUCCEEDED" as const, requestId };
      expect(await payments.confirmPaymentReceived(entry)).toMatchObject({ needsConfirmation: true, overAllocation: { overBy: 50 } });
      const first = await payments.confirmPaymentReceived({ ...entry, confirmOverAllocation: true });
      expect(first).toMatchObject({ status: "SUCCEEDED", replayed: false });
      expect(await payments.confirmPaymentReceived({ ...entry, confirmOverAllocation: true })).toMatchObject({ replayed: true });
      expect(await payments.confirmPaymentReceived(entry)).toMatchObject({ replayed: true }); // a retry never re-asks and never records twice
      expect(await total(x.card.id)).toBe(800);
      const entries = await auditEntries(x.card.id);
      expect(entries).toHaveLength(1);
      expect(entries[0].metadata).toMatchObject({ allocated: 750, alreadyRecorded: 700, amount: 100, overBy: 50, bookingId: x.booking.id });
      expect(entries[0].actorId).toBeTruthy();
    });

    it("existing records are never touched: a card already past its allocation keeps its history, and only the next record asks", async () => {
      const x = await makeBooked();
      as("ADMIN");
      await prisma.paymentCharge.create({ data: { paymentMethodId: x.card.id, amount: 900, status: "SUCCEEDED", currency: "usd" } }); // recorded before any warning existed
      expect(await total(x.card.id)).toBe(900);
      expect(await payments.confirmPaymentReceived({ bookingId: x.booking.id, paymentMethodId: x.card.id, amount: 10, status: "SUCCEEDED", requestId: randomUUID() })).toMatchObject({ needsConfirmation: true, overAllocation: { overBy: 160 } });
      expect(await total(x.card.id)).toBe(900);
    });

    it("a charge recorded while the quote is being cancelled leaves one consistent result: cancelled quote and booking, the charge kept", async () => {
      const x = await makeBooked();
      as("ADMIN");
      const [paid, cancelled] = await Promise.allSettled([
        payments.confirmPaymentReceived({ bookingId: x.booking.id, paymentMethodId: x.card.id, amount: 750, status: "SUCCEEDED", requestId: randomUUID() }),
        quotes.cancelQuote(x.quote.id),
      ]);
      expect([paid.status, cancelled.status]).toEqual(["fulfilled", "fulfilled"]);
      const after = await prisma.booking.findUniqueOrThrow({ where: { id: x.booking.id }, select: { status: true, quote: { select: { status: true } } } });
      expect(after).toEqual({ status: "CANCELED", quote: { status: "CANCELED" } });
      expect((await counts(x.card.id, x.booking.id)).charges).toBe(1);
      // A payment can still be recorded after the cancellation, for example a cancellation fee actually taken. The card is already at its allocation, so this one is asked
      // about first (never blocked) and is audited.
      const fee = { bookingId: x.booking.id, paymentMethodId: x.card.id, amount: 50, status: "SUCCEEDED" as const, requestId: randomUUID() };
      expect(await payments.confirmPaymentReceived(fee)).toMatchObject({ needsConfirmation: true, overAllocation: { overBy: 50 } });
      await payments.confirmPaymentReceived({ ...fee, confirmOverAllocation: true });
      expect((await counts(x.card.id, x.booking.id)).charges).toBe(2);
    });

    it("setting the same card status again records no second transition", async () => {
      const x = await makeBooked();
      as("ADMIN");
      const set = () => payments.updatePaymentMethodWorkflowStatus({ bookingId: x.booking.id, paymentMethodId: x.card.id, workflowStatus: "AUTHORIZED" });
      await Promise.all([set(), set(), set()]);
      expect((await counts(x.card.id, x.booking.id)).activities).toBe(1);
    });
  });

  describe("cancelling a signed quote", () => {
    it("a ticketing save that started before the cancellation cannot reopen the cancelled booking", async () => {
      const x = await makeBooked("PENDING_TICKETING");
      as("ADMIN");
      let save: Promise<unknown> = Promise.resolve();
      // Hold the booking row, start a save that only adds a record locator (its status field repeats what the screen showed), then cancel both records and commit.
      await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${x.booking.id} FOR UPDATE`;
          save = bookings.updateBookingTicketing({ bookingId: x.booking.id, status: "PENDING_TICKETING", pnr: "ABC123" }).catch((e) => e);
          await new Promise((resolve) => setTimeout(resolve, 1500)); // the save is now waiting for the row
          await tx.quote.update({ where: { id: x.quote.id }, data: { status: "CANCELED" } });
          await tx.booking.update({ where: { id: x.booking.id }, data: { status: "CANCELED" } });
        },
        { timeout: 20_000 }
      );
      await save;
      const after = await prisma.booking.findUniqueOrThrow({ where: { id: x.booking.id }, select: { status: true, pnr: true, quote: { select: { status: true } } } });
      expect(after).toEqual({ status: "CANCELED", pnr: "ABC123", quote: { status: "CANCELED" } });
    }, 30_000);

    it("before ticketing: the quote and its booking are cancelled together; the signed form, passengers and payment records stay", async () => {
      const x = await makeBooked("PENDING_TICKETING");
      as("ADMIN");
      await quotes.cancelQuote(x.quote.id);
      expect((await prisma.quote.findUniqueOrThrow({ where: { id: x.quote.id } })).status).toBe("CANCELED");
      expect((await prisma.booking.findUniqueOrThrow({ where: { id: x.booking.id } })).status).toBe("CANCELED");
      expect(await survives(x)).toEqual(ALL_THERE);
      expect(await prisma.bookingStatusHistory.count({ where: { bookingId: x.booking.id, toStatus: "CANCELED" } })).toBe(1);
      expect(await prisma.quoteStatusHistory.count({ where: { quoteId: x.quote.id, toStatus: "CANCELED" } })).toBe(1);
      // the cancelled booking cannot be reopened under the cancelled quote
      await expect(bookings.updateBookingTicketing({ bookingId: x.booking.id, status: "TICKETED" })).rejects.toThrow(/quote was canceled/);
      expect((await prisma.booking.findUniqueOrThrow({ where: { id: x.booking.id } })).status).toBe("CANCELED");
    });

    it("after ticketing or confirmation: the direct cancel is refused and nothing changes", async () => {
      as("ADMIN");
      for (const status of ["TICKETED", "CONFIRMED"] as const) {
        const x = await makeBooked(status, "SIGNED");
        await expect(quotes.cancelQuote(x.quote.id)).rejects.toThrow(/can no longer be canceled directly/);
        expect((await prisma.booking.findUniqueOrThrow({ where: { id: x.booking.id } })).status).toBe(status);
        expect((await prisma.quote.findUniqueOrThrow({ where: { id: x.quote.id } })).status).toBe("SIGNED");
      }
      const booked = await makeBooked("TICKETED", "BOOKED");
      await expect(quotes.cancelQuote(booked.quote.id)).rejects.toThrow(/can no longer be canceled directly/);
    });

    it.each(["TRAVEL_AGENT", "FLIGHT_EXPERT"] as const)("a %s cannot cancel a signed quote's booking, by direct call either; an unsigned quote still cancels", async (role) => {
      const x = await makeBooked();
      const account = await prisma.account.create({ data: { fullName: `${role} ${TAG}`, email: `${role.toLowerCase()}-${TAG}@example.test`, role, status: "ACTIVE", companyId: CO } });
      await prisma.quote.update({ where: { id: x.quote.id }, data: { agentId: account.id, sentByAgentId: account.id } });
      await prisma.lead.update({ where: { id: x.lead.id }, data: { assignedAgentId: account.id } });
      currentActor = { id: account.id, role: role as Role, companyId: CO, fullName: account.fullName, email: account.email, phone: null, status: "ACTIVE", paymentPermissions: [], bookingPermissions: [], sessionCreatedAt: new Date() };
      await expect(quotes.cancelQuote(x.quote.id)).rejects.toThrow(/Ask an Administrator, Manager or Ticketing Agent/);
      expect((await prisma.booking.findUniqueOrThrow({ where: { id: x.booking.id } })).status).toBe("PENDING_TICKETING");
      expect((await prisma.quote.findUniqueOrThrow({ where: { id: x.quote.id } })).status).toBe("SIGNED");
      const unsigned = await makeQuote(x.lead.id, x.contact.id, "SENT");
      await prisma.quote.update({ where: { id: unsigned.id }, data: { agentId: account.id } });
      await quotes.cancelQuote(unsigned.id);
      expect((await prisma.quote.findUniqueOrThrow({ where: { id: unsigned.id } })).status).toBe("CANCELED");
    });

    it("two cancellations at once record one transition", async () => {
      const x = await makeBooked();
      as("ADMIN");
      const results = await Promise.allSettled([quotes.cancelQuote(x.quote.id), quotes.cancelQuote(x.quote.id)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await prisma.bookingStatusHistory.count({ where: { bookingId: x.booking.id, toStatus: "CANCELED" } })).toBe(1);
      expect(await prisma.quoteStatusHistory.count({ where: { quoteId: x.quote.id, toStatus: "CANCELED" } })).toBe(1);
    });
  });
});
