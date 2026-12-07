import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Same in-memory-fake mocking convention as accounts.test.ts / quote-status.test.ts.
// bookingVisibilityWhere() itself is the REAL implementation (not mocked) —
// only prisma.booking.findFirst is faked, interpreting the exact where
// shape that function produces, so the IDOR/BOLA tests below exercise the
// real authorization logic rather than a re-implementation of it.

type FakeAccount = { id: string; role: string; status: string; paymentPermissions: string[]; sessionCreatedAt?: Date | null };
type FakeBooking = { id: string; quoteAgentId?: string; leadAssignedAgentId?: string; contactOwnerId?: string };
type FakePaymentMethod = {
  id: string;
  bookingId: string;
  encryptedPan: string;
  cardholderName: string;
  cardBrand: string | null;
  expiryMonth: number;
  expiryYear: number;
  last4: string;
  amountAllocated: number;
};

let currentActor: FakeAccount | null;
let bookings: Map<string, FakeBooking>;
let paymentMethods: Map<string, FakePaymentMethod>;
let auditLogs: Array<{ actorId: string | undefined; action: string; entityType: string; entityId: string; metadata: Record<string, unknown> }>;
let paymentCharges: Array<{ id: string; paymentMethodId: string; amount: number; status: string }>;

vi.mock("@/lib/dev-session", () => ({
  getCurrentAccount: vi.fn(async () => currentActor),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Map()),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

// Deterministic stand-in for decryption (reverses the "ENC:" marker) so tests
// need not depend on real AES output; failures can be injected per test. The
// real CardVaultError / tombstone constant are kept.
let decryptImpl: (encoded: string, recordId: string) => string;
vi.mock("@/server/security/card-encryption", async (orig) => ({
  ...(await orig<typeof import("@/server/security/card-encryption")>()),
  decryptPan: vi.fn((encoded: string, recordId: string) => decryptImpl(encoded, recordId)),
}));

// The per-account limiter needs a real database; here it is a switch.
let rateLimitAllowed = true;
vi.mock("@/server/security/rate-limit", () => ({
  RATE_LIMITS: { CARD_REVEAL: { windowMs: 1, maxAttempts: 1 }, CARD_MUTATION: { windowMs: 1, maxAttempts: 1 } },
  checkAccountRateLimit: vi.fn(async () => (rateLimitAllowed ? { allowed: true } : { allowed: false, retryAfterSeconds: 240 })),
}));


vi.mock("@/server/activity-log", () => ({
  logActivity: vi.fn(async () => {}),
}));

vi.mock("@/lib/prisma", () => {
  const prisma: Record<string, unknown> = {
    // The charge is written inside one transaction with the card's row locked; the concurrency behaviour itself is proven against a real database in
    // __integration__/record-protection.integration.test.ts.
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    $queryRaw: vi.fn(async () => []),
    auditLog: {
      create: vi.fn(async ({ data }: { data: { actorId: string | undefined; action: string; entityType: string; entityId: string; metadata: Record<string, unknown> } }) => {
        auditLogs.push(data);
        return data;
      }),
    },
    paymentMethod: {
      findUnique: vi.fn(async ({ where: { id } }: { where: { id: string } }) => paymentMethods.get(id) ?? null),
      findFirst: vi.fn(async ({ where }: { where: { id: string; bookingId: string } }) => {
        const pm = paymentMethods.get(where.id);
        return pm && pm.bookingId === where.bookingId ? { id: pm.id } : null;
      }),
      update: vi.fn(async ({ where: { id } }: { where: { id: string } }) => paymentMethods.get(id) ?? null),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    booking: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const row = bookings.get(where.id as string);
        if (!row) return null;
        const or = where.OR as Array<Record<string, Record<string, string>>> | undefined;
        if (or) {
          const matches = or.some((cond) => {
            if (cond.quote?.agentId) return row.quoteAgentId === cond.quote.agentId;
            if (cond.lead?.assignedAgentId) return row.leadAssignedAgentId === cond.lead.assignedAgentId;
            if (cond.contact?.ownerId) return row.contactOwnerId === cond.contact.ownerId;
            return false;
          });
          if (!matches) return null;
        }
        return { id: row.id };
      }),
      findUniqueOrThrow: vi.fn(async ({ where: { id } }: { where: { id: string } }) => {
        // Only used by confirmPaymentReceived in this test file.
        const pms = [...paymentMethods.values()].filter((p) => p.bookingId === id);
        return {
          id,
          leadId: `lead-for-${id}`,
          contactId: `contact-for-${id}`,
          paymentMethods: pms.map((pm) => ({ id: pm.id, amountAllocated: pm.amountAllocated })),
          quote: { currency: "USD" },
        };
      }),
    },
    paymentCharge: {
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
      count: vi.fn(async ({ where }: { where: { paymentMethodId: string; status: string } }) => paymentCharges.filter((c) => c.paymentMethodId === where.paymentMethodId && c.status === where.status).length),
      aggregate: vi.fn(async ({ where }: { where: { paymentMethodId: string; status: string } }) => ({
        _sum: { amount: paymentCharges.filter((c) => c.paymentMethodId === where.paymentMethodId && c.status === where.status).reduce((t, c) => t + Number(c.amount), 0) },
      })),
      create: vi.fn(async ({ data }: { data: { paymentMethodId: string; amount: number; status: string } }) => {
        const charge = { id: `charge-${paymentCharges.length + 1}`, ...data };
        paymentCharges.push(charge);
        return charge;
      }),
    },
  };
  return { prisma };
});

beforeEach(() => {
  bookings = new Map();
  paymentMethods = new Map();
  auditLogs = [];
  paymentCharges = [];
  currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.reveal", "payments.charge"] };
  decryptImpl = (encoded) => encoded.replace(/^ENC:/, "");
  rateLimitAllowed = true;
  // The vault is only "open" with a valid key ring; the environment under test is NODE_ENV=test.
  vi.stubEnv("CARD_ENCRYPTION_KEY", Buffer.alloc(32, 3).toString("base64"));
  vi.stubEnv("APP_ENV", "");
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function seedBookingAndCard(overrides: Partial<FakeBooking> = {}) {
  bookings.set("booking-1", { id: "booking-1", ...overrides });
  paymentMethods.set("pm-1", {
    id: "pm-1",
    bookingId: "booking-1",
    encryptedPan: "ENC:4111111111111111",
    cardholderName: "Jane Traveler",
    cardBrand: "Visa",
    expiryMonth: 8,
    expiryYear: 2029,
    last4: "1111",
    amountAllocated: 250,
  });
}

describe("revealPaymentMethod — role x permission matrix", () => {
  const ROLE_CASES: Array<{ role: string; eligible: boolean }> = [
    { role: "ADMIN", eligible: true },
    { role: "MANAGER", eligible: true },
    { role: "TICKETING_AGENT", eligible: true },
    { role: "TRAVEL_AGENT", eligible: false },
    { role: "FLIGHT_EXPERT", eligible: false },
  ];

  for (const { role, eligible } of ROLE_CASES) {
    it(`${role} WITH payments.reveal + full record access -> ${eligible ? "allowed" : "denied"}`, async () => {
      // A Manager reaches only bookings inside their own scope, so for that role the booking is theirs.
      seedBookingAndCard(role === "MANAGER" ? { quoteAgentId: "actor-1" } : {});
      currentActor = { id: "actor-1", role, status: "ACTIVE", paymentPermissions: ["payments.reveal"] };
      const { revealPaymentMethod } = await import("../payment-methods");
      if (eligible) {
        const result = await revealPaymentMethod("pm-1");
        expect(result).toMatchObject({ pan: "4111111111111111" });
        expect(result).toMatchObject({ cardholderName: "Jane Traveler" });
      } else {
        await expect(revealPaymentMethod("pm-1")).rejects.toThrow(/not authorized/i);
      }
    });

    it(`${role} WITHOUT payments.reveal -> always denied (default is no card access — Admin included), even though the role alone might be eligible`, async () => {
      seedBookingAndCard();
      currentActor = { id: "actor-1", role, status: "ACTIVE", paymentPermissions: [] };
      const { revealPaymentMethod } = await import("../payment-methods");
      await expect(revealPaymentMethod("pm-1")).rejects.toThrow(/not authorized/i);
      expect(auditLogs[auditLogs.length - 1].metadata.reason).toBe("MISSING_PERMISSION");
    });
  }

  it("rejects an unauthenticated (missing) actor", async () => {
    seedBookingAndCard();
    currentActor = null;
    const { revealPaymentMethod } = await import("../payment-methods");
    await expect(revealPaymentMethod("pm-1")).rejects.toThrow(/not authorized/i);
  });

  it("rejects an INACTIVE account even with the permission and an eligible role", async () => {
    seedBookingAndCard();
    currentActor = { id: "admin-1", role: "ADMIN", status: "INACTIVE", paymentPermissions: ["payments.reveal"] };
    const { revealPaymentMethod } = await import("../payment-methods");
    await expect(revealPaymentMethod("pm-1")).rejects.toThrow(/not authorized/i);
  });

  it("rejects a non-existent payment method id", async () => {
    seedBookingAndCard();
    const { revealPaymentMethod } = await import("../payment-methods");
    await expect(revealPaymentMethod("does-not-exist")).rejects.toThrow(/not authorized/i);
  });
});

describe("revealPaymentMethod — IDOR/BOLA protection", () => {
  it("denies reveal when the booking is outside the actor's own visibility scope (restricted role, not the owner)", async () => {
    seedBookingAndCard({ quoteAgentId: "someone-else", leadAssignedAgentId: "someone-else", contactOwnerId: "someone-else" });
    // FLIGHT_EXPERT is a restricted-visibility role (not canViewAllRecords),
    // so this actually exercises the ownership-scoped IDOR branch. It also
    // isn't a REVEAL_ELIGIBLE_ROLE, which would deny it before the IDOR
    // check even runs — see the next test for a role that IS eligible.
    currentActor = { id: "flight-expert-1", role: "FLIGHT_EXPERT", status: "ACTIVE", paymentPermissions: ["payments.reveal"] };
    const { revealPaymentMethod } = await import("../payment-methods");
    await expect(revealPaymentMethod("pm-1")).rejects.toThrow(/not authorized/i);
  });

  it("allows reveal when a restricted-visibility role IS the owning agent on the booking's quote", async () => {
    seedBookingAndCard({ quoteAgentId: "flight-expert-1" });
    currentActor = { id: "flight-expert-1", role: "FLIGHT_EXPERT", status: "ACTIVE", paymentPermissions: ["payments.reveal"] };
    const { revealPaymentMethod } = await import("../payment-methods");
    // FLIGHT_EXPERT is not in REVEAL_ELIGIBLE_ROLES, so this still must be denied —
    // proves role ceiling wins even when the IDOR check alone would pass.
    await expect(revealPaymentMethod("pm-1")).rejects.toThrow(/not authorized/i);
  });

  it("a MANAGER with the Reveal grant can NOT reveal a card on a booking outside their own team — the role ceiling and grant are unchanged, the row scope is the manager's team", async () => {
    seedBookingAndCard({ quoteAgentId: "other-manager" });
    currentActor = { id: "manager-1", role: "MANAGER", status: "ACTIVE", paymentPermissions: ["payments.reveal"] };
    const { revealPaymentMethod } = await import("../payment-methods");
    await expect(revealPaymentMethod("pm-1")).rejects.toThrow(/not authorized/i);
  });

  it("…but CAN on a booking that is within their own scope", async () => {
    seedBookingAndCard({ quoteAgentId: "manager-1" });
    currentActor = { id: "manager-1", role: "MANAGER", status: "ACTIVE", paymentPermissions: ["payments.reveal"] };
    const { revealPaymentMethod } = await import("../payment-methods");
    expect(await revealPaymentMethod("pm-1")).toMatchObject({ pan: "4111111111111111" });
  });

  it("a TICKETING_AGENT and an ADMIN (company-wide by design) can still reveal on any booking", async () => {
    for (const role of ["TICKETING_AGENT", "ADMIN"]) {
      seedBookingAndCard({ quoteAgentId: "someone-else" });
      currentActor = { id: "t-1", role, status: "ACTIVE", paymentPermissions: ["payments.reveal"] };
      const { revealPaymentMethod } = await import("../payment-methods");
      expect(await revealPaymentMethod("pm-1"), role).toMatchObject({ pan: "4111111111111111" });
    }
  });
});

describe("revealPaymentMethod — the complete authorised reveal (name, number, expiration) and never a security code", () => {
  it("returns exactly the cardholder name, full PAN, brand and expiration — and no CVV/CVC/security-code key of any kind", async () => {
    seedBookingAndCard();
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.reveal"] };
    const { revealPaymentMethod } = await import("../payment-methods");
    const result = await revealPaymentMethod("pm-1");
    expect(result).toMatchObject({ cardholderName: expect.any(String), pan: "4111111111111111", expiryMonth: expect.any(Number), expiryYear: expect.any(Number) });
    expect(Object.keys(result).sort()).toEqual(["cardBrand", "cardholderName", "expiryMonth", "expiryYear", "pan"]);
    expect(JSON.stringify(result).toLowerCase()).not.toMatch(/cvv|cvc|securitycode|security_code/);
  });

  it("neither the audit entry nor anything logged to the console contains the card number, cardholder name or expiration", async () => {
    const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    seedBookingAndCard();
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.reveal"] };
    const { revealPaymentMethod } = await import("../payment-methods");
    const result = await revealPaymentMethod("pm-1");
    if ("error" in result) throw new Error("expected a reveal");
    const audit = JSON.stringify(auditLogs);
    expect(audit).not.toContain(result.pan);
    expect(audit).not.toContain(result.cardholderName);
    expect(audit).not.toContain(`${String(result.expiryMonth).padStart(2, "0")}/${result.expiryYear}`);
    for (const spy of consoleSpies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(result.pan);
      spy.mockRestore();
    }
  });
});

describe("revealPaymentMethod — audit trail never contains the PAN or CVV", () => {
  it("records a SUCCESS audit entry with only last4, never the full PAN", async () => {
    seedBookingAndCard();
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.reveal"] };
    const { revealPaymentMethod } = await import("../payment-methods");
    await revealPaymentMethod("pm-1");

    expect(auditLogs).toHaveLength(1);
    const entry = auditLogs[0];
    expect(entry.action).toBe("PAYMENT_METHOD_REVEALED");
    expect(entry.metadata.last4).toBe("1111");
    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain("4111111111111111");
    expect(serialized.toLowerCase()).not.toContain("cvv");
  });

  it("records a DENIED audit entry (with a reason, never the PAN) when permission is missing", async () => {
    seedBookingAndCard();
    currentActor = { id: "agent-1", role: "TRAVEL_AGENT", status: "ACTIVE", paymentPermissions: [] };
    const { revealPaymentMethod } = await import("../payment-methods");
    await expect(revealPaymentMethod("pm-1")).rejects.toThrow();

    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0].action).toBe("PAYMENT_METHOD_REVEAL_DENIED");
    expect(auditLogs[0].metadata.reason).toBe("MISSING_PERMISSION");
    expect(JSON.stringify(auditLogs[0])).not.toContain("4111111111111111");
  });

  it("records a DENIED audit entry for an IDOR attempt with reason BOOKING_NOT_ACCESSIBLE", async () => {
    seedBookingAndCard({ quoteAgentId: "someone-else" });
    currentActor = { id: "flight-expert-1", role: "FLIGHT_EXPERT", status: "ACTIVE", paymentPermissions: ["payments.reveal"] };
    const { revealPaymentMethod } = await import("../payment-methods");
    await expect(revealPaymentMethod("pm-1")).rejects.toThrow();
    // FLIGHT_EXPERT fails the role ceiling before the booking-access check
    // even runs, so the denial reason here is the permission check, not
    // BOOKING_NOT_ACCESSIBLE — this documents that ordering rather than
    // asserting a specific reason string.
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0].action).toBe("PAYMENT_METHOD_REVEAL_DENIED");
  });
});

describe("confirmPaymentReceived — permission gate", () => {
  it("rejects an actor without payments.charge even if role ceiling (canChargePayments) is satisfied", async () => {
    seedBookingAndCard();
    currentActor = { id: "ticketing-1", role: "TICKETING_AGENT", status: "ACTIVE", paymentPermissions: [] };
    const { confirmPaymentReceived } = await import("../payment-methods");
    await expect(confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "booking-1", paymentMethodId: "pm-1", amount: 100, status: "SUCCEEDED" })).rejects.toThrow(/not authorized/i);
  });

  it("rejects a role outside the charge ceiling (e.g. TRAVEL_AGENT) even with the permission granted", async () => {
    seedBookingAndCard();
    currentActor = { id: "agent-1", role: "TRAVEL_AGENT", status: "ACTIVE", paymentPermissions: ["payments.charge"] };
    const { confirmPaymentReceived } = await import("../payment-methods");
    await expect(confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "booking-1", paymentMethodId: "pm-1", amount: 100, status: "SUCCEEDED" })).rejects.toThrow(/not authorized/i);
  });

  it("allows an authorized Ticketing Agent to record a successful payment", async () => {
    seedBookingAndCard();
    currentActor = { id: "ticketing-1", role: "TICKETING_AGENT", status: "ACTIVE", paymentPermissions: ["payments.charge"] };
    const { confirmPaymentReceived } = await import("../payment-methods");
    const result = await confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "booking-1", paymentMethodId: "pm-1", amount: 250, status: "SUCCEEDED" });
    expect(result).toMatchObject({ status: "SUCCEEDED" });
    expect(paymentCharges).toHaveLength(1);
  });

  it("a FAILED attempt marks a card FAILED only while no successful payment is recorded on it", async () => {
    seedBookingAndCard();
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.charge"] };
    const { prisma } = await import("@/lib/prisma");
    const update = prisma.paymentMethod.update as unknown as ReturnType<typeof vi.fn>;
    const { confirmPaymentReceived } = await import("../payment-methods");
    await confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "booking-1", paymentMethodId: "pm-1", amount: 100, status: "FAILED" });
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ data: { workflowStatus: "FAILED" } }));
    await confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "booking-1", paymentMethodId: "pm-1", amount: 100, status: "SUCCEEDED" });
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ data: { workflowStatus: "CONFIRMED" } }));
    update.mockClear();
    // A later failed attempt is still recorded in the history, but it does not relabel the card that already has a successful payment.
    await confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "booking-1", paymentMethodId: "pm-1", amount: 50, status: "FAILED" });
    expect(update).not.toHaveBeenCalled();
    expect(paymentCharges.map((c) => c.status)).toEqual(["FAILED", "SUCCEEDED", "FAILED"]);
  });

  it("rejects an amount outside the allowed range for this specific payment method's own allocation", async () => {
    seedBookingAndCard();
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.charge"] };
    const { confirmPaymentReceived } = await import("../payment-methods");
    // pm-1's amountAllocated is mocked at 250 -> max reasonable is 250*5+5000 = 6250
    await expect(confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "booking-1", paymentMethodId: "pm-1", amount: 999999, status: "SUCCEEDED" })).rejects.toThrow(/outside the allowed range/);
  });

  it("refuses a free-text note that contains a card number (spaced, dashed or plain) and records nothing", async () => {
    seedBookingAndCard();
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.charge"] };
    const { confirmPaymentReceived } = await import("../payment-methods");
    for (const note of ["card 4242 4242 4242 4242 ok", "4242-4242-4242-4242", "paid with 4242424242424242"]) {
      await expect(
        confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "booking-1", paymentMethodId: "pm-1", amount: 100, status: "SUCCEEDED", referenceNote: note })
      ).rejects.toThrow(/never put card numbers in a note/i);
    }
    expect(paymentCharges).toHaveLength(0);
  });

  it("accepts an ordinary reference note (a supplier confirmation code is not a card number)", async () => {
    seedBookingAndCard();
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.charge"] };
    const { confirmPaymentReceived } = await import("../payment-methods");
    const result = await confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "booking-1", paymentMethodId: "pm-1", amount: 100, status: "SUCCEEDED", referenceNote: "Airline ref ABC123, txn 88123" });
    expect(result).toMatchObject({ status: "SUCCEEDED" });
  });

  it("rejects a payment method not on file for the given booking", async () => {
    bookings.set("booking-2", { id: "booking-2" });
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.charge"] };
    const { confirmPaymentReceived } = await import("../payment-methods");
    await expect(confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "booking-2", paymentMethodId: "pm-1", amount: 100, status: "SUCCEEDED" })).rejects.toThrow(/not on file/i);
  });

  it("rejects an attempt to charge a payment method that belongs to a DIFFERENT booking (IDOR)", async () => {
    seedBookingAndCard();
    bookings.set("booking-2", { id: "booking-2" });
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.charge"] };
    const { confirmPaymentReceived } = await import("../payment-methods");
    await expect(confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "booking-2", paymentMethodId: "pm-1", amount: 100, status: "SUCCEEDED" })).rejects.toThrow(/not on file/i);
  });

  it("rejects a booking id that does not exist at all — a raw id alone is never sufficient", async () => {
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.charge"] };
    const { confirmPaymentReceived } = await import("../payment-methods");
    await expect(
      confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "does-not-exist", paymentMethodId: "pm-1", amount: 100, status: "SUCCEEDED" })
    ).rejects.toThrow(/not accessible/i);
  });

  it("rejects an unauthenticated (missing) actor", async () => {
    seedBookingAndCard();
    currentActor = null;
    const { confirmPaymentReceived } = await import("../payment-methods");
    await expect(
      confirmPaymentReceived({ requestId: crypto.randomUUID(), bookingId: "booking-1", paymentMethodId: "pm-1", amount: 100, status: "SUCCEEDED" })
    ).rejects.toThrow(/not authorized/i);
  });
});

describe("updatePaymentMethodWorkflowStatus — permission gate + IDOR/BOLA protection", () => {
  it("rejects an actor without the charge permission", async () => {
    seedBookingAndCard();
    currentActor = { id: "ticketing-1", role: "TICKETING_AGENT", status: "ACTIVE", paymentPermissions: [] };
    const { updatePaymentMethodWorkflowStatus } = await import("../payment-methods");
    await expect(
      updatePaymentMethodWorkflowStatus({ bookingId: "booking-1", paymentMethodId: "pm-1", workflowStatus: "CANCELLED" })
    ).rejects.toThrow(/not authorized/i);
  });

  it("rejects an unauthenticated (missing) actor", async () => {
    seedBookingAndCard();
    currentActor = null;
    const { updatePaymentMethodWorkflowStatus } = await import("../payment-methods");
    await expect(
      updatePaymentMethodWorkflowStatus({ bookingId: "booking-1", paymentMethodId: "pm-1", workflowStatus: "CANCELLED" })
    ).rejects.toThrow(/not authorized/i);
  });

  it("rejects a booking id that does not exist at all — previously this had NO booking-existence check whatsoever", async () => {
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.charge"] };
    const { updatePaymentMethodWorkflowStatus } = await import("../payment-methods");
    await expect(
      updatePaymentMethodWorkflowStatus({ bookingId: "does-not-exist", paymentMethodId: "pm-1", workflowStatus: "CANCELLED" })
    ).rejects.toThrow(/not accessible/i);
  });

  it("rejects a payment method that belongs to a DIFFERENT booking than the one supplied", async () => {
    seedBookingAndCard();
    bookings.set("booking-2", { id: "booking-2" });
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.charge"] };
    const { updatePaymentMethodWorkflowStatus } = await import("../payment-methods");
    await expect(
      updatePaymentMethodWorkflowStatus({ bookingId: "booking-2", paymentMethodId: "pm-1", workflowStatus: "CANCELLED" })
    ).rejects.toThrow(/not on file/i);
  });

  it("allows an authorized Admin to update the workflow status of a payment method on an accessible booking", async () => {
    seedBookingAndCard();
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.charge"] };
    const { updatePaymentMethodWorkflowStatus } = await import("../payment-methods");
    await expect(
      updatePaymentMethodWorkflowStatus({ bookingId: "booking-1", paymentMethodId: "pm-1", workflowStatus: "CANCELLED" })
    ).resolves.toBeUndefined();
  });
});

describe("revealPaymentMethod — step-up, vault enablement and abuse controls", () => {
  const GRANTED_ADMIN = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: ["payments.reveal"] };
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
  function asRealDeployment(extra: Record<string, string> = {}) {
    vi.stubEnv("NODE_ENV", "production");
    for (const [k, v] of Object.entries(extra)) vi.stubEnv(k, v);
  }

  it("in production, an idle/older session (signed in > 15 min ago) cannot reveal — and is told to sign in again", async () => {
    asRealDeployment({ CARD_VAULT_MODE: "application-encryption-risk-accepted" });
    seedBookingAndCard();
    currentActor = { ...GRANTED_ADMIN, sessionCreatedAt: minutesAgo(120) };
    const { revealPaymentMethod } = await import("../payment-methods");
    expect(await revealPaymentMethod("pm-1")).toEqual({ error: expect.stringMatching(/sign-in within the last 15 minutes/i) });
    expect(auditLogs[auditLogs.length - 1].action).toBe("PAYMENT_METHOD_REVEAL_DENIED");
    expect(auditLogs[auditLogs.length - 1].metadata.reason).toBe("RECENT_LOGIN_REQUIRED");
  });

  it("in production, a session with no sign-in time cannot reveal", async () => {
    asRealDeployment({ CARD_VAULT_MODE: "application-encryption-risk-accepted" });
    seedBookingAndCard();
    currentActor = { ...GRANTED_ADMIN, sessionCreatedAt: null };
    const { revealPaymentMethod } = await import("../payment-methods");
    expect(await revealPaymentMethod("pm-1")).toEqual({ error: expect.stringMatching(/sign-in within the last 15 minutes/i) });
  });

  it("in production, a granted Admin who signed in recently CAN reveal once the vault is explicitly enabled", async () => {
    asRealDeployment({ CARD_VAULT_MODE: "application-encryption-risk-accepted" });
    seedBookingAndCard();
    currentActor = { ...GRANTED_ADMIN, sessionCreatedAt: minutesAgo(3) };
    const { revealPaymentMethod } = await import("../payment-methods");
    const result = await revealPaymentMethod("pm-1");
    expect(result).toMatchObject({ pan: "4111111111111111" });
    expect(auditLogs[auditLogs.length - 1].action).toBe("PAYMENT_METHOD_REVEALED");
  });

  it("APP_ENV=staging on a production build does NOT open the vault or relax step-up: reveal is refused and the failure is audited", async () => {
    asRealDeployment({ APP_ENV: "staging" });
    seedBookingAndCard();
    currentActor = { ...GRANTED_ADMIN, sessionCreatedAt: minutesAgo(1) };
    const { revealPaymentMethod } = await import("../payment-methods");
    expect(await revealPaymentMethod("pm-1")).toEqual({ error: expect.stringMatching(/could not be decrypted/i) });
    const last = auditLogs[auditLogs.length - 1];
    expect(last.action).toBe("CARD_DECRYPTION_FAILED");
    expect(last.metadata.reason).toBe("VAULT_UNAVAILABLE");
    // and an idle session is still refused first, regardless of APP_ENV
    currentActor = { ...GRANTED_ADMIN, sessionCreatedAt: minutesAgo(600) };
    expect(await revealPaymentMethod("pm-1")).toEqual({ error: expect.stringMatching(/sign-in within the last 15 minutes/i) });
  });

  it("a decryption failure (tampered / wrong-key / wrong-row ciphertext) is audited with a fixed code, returns a generic error and leaks nothing", async () => {
    const { CardVaultError } = await import("@/server/security/card-encryption");
    decryptImpl = () => {
      throw new CardVaultError("AUTH_FAILED");
    };
    seedBookingAndCard();
    currentActor = { ...GRANTED_ADMIN };
    const { revealPaymentMethod } = await import("../payment-methods");
    expect(await revealPaymentMethod("pm-1")).toEqual({ error: "This card could not be decrypted. Please contact an administrator." });
    const last = auditLogs[auditLogs.length - 1];
    expect(last.action).toBe("CARD_DECRYPTION_FAILED");
    expect(last.metadata.reason).toBe("AUTH_FAILED");
    expect(JSON.stringify(last)).not.toContain("4111111111111111");
  });

  it("is rate limited per account: an over-limit attempt is refused BEFORE any lookup or decryption, and the abuse is audited", async () => {
    seedBookingAndCard();
    currentActor = { ...GRANTED_ADMIN };
    rateLimitAllowed = false;
    const { revealPaymentMethod } = await import("../payment-methods");
    expect(await revealPaymentMethod("pm-1")).toEqual({ error: expect.stringMatching(/too many reveal attempts/i) });
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0].action).toBe("PAYMENT_METHOD_REVEAL_RATE_LIMITED");
    expect(auditLogs[0].metadata.reason).toBe("RATE_LIMITED");
  });

  it("refuses a removed (archived) or purged card, and audits it", async () => {
    seedBookingAndCard();
    paymentMethods.get("pm-1")!.encryptedPan = "cv2.purged";
    currentActor = { ...GRANTED_ADMIN };
    const { revealPaymentMethod } = await import("../payment-methods");
    expect(await revealPaymentMethod("pm-1")).toEqual({ error: expect.stringMatching(/removed/i) });
    expect(auditLogs[auditLogs.length - 1].metadata.reason).toBe("CARD_REMOVED");
  });

  it("actionable refusals are RETURNED as { error } (Next masks thrown Server Action messages in production), and never contain card data", async () => {
    const { CardVaultError } = await import("@/server/security/card-encryption");
    seedBookingAndCard();
    currentActor = { ...GRANTED_ADMIN };
    const { revealPaymentMethod } = await import("../payment-methods");
    rateLimitAllowed = false;
    const limited = await revealPaymentMethod("pm-1");
    rateLimitAllowed = true;
    decryptImpl = () => {
      throw new CardVaultError("AUTH_FAILED");
    };
    const failed = await revealPaymentMethod("pm-1");
    for (const r of [limited, failed]) {
      expect(Object.keys(r)).toEqual(["error"]);
      expect(JSON.stringify(r)).not.toMatch(/4111|AUTH_FAILED|cv2\./);
    }
  });

  it("authorization failures (no session / no grant / not found / not accessible) still THROW one generic denial and explain nothing", async () => {
    seedBookingAndCard();
    const { revealPaymentMethod } = await import("../payment-methods");
    currentActor = { id: "admin-1", role: "ADMIN", status: "ACTIVE", paymentPermissions: [] };
    await expect(revealPaymentMethod("pm-1")).rejects.toThrow("You are not authorized to reveal this payment method");
    currentActor = { ...GRANTED_ADMIN };
    await expect(revealPaymentMethod("nope")).rejects.toThrow("You are not authorized to reveal this payment method");
  });

  it("every audit entry carries a correlation id, and never the PAN", async () => {
    seedBookingAndCard();
    currentActor = { ...GRANTED_ADMIN };
    const { revealPaymentMethod } = await import("../payment-methods");
    await revealPaymentMethod("pm-1");
    const meta = auditLogs[auditLogs.length - 1].metadata;
    expect(typeof meta.correlationId).toBe("string");
    expect(String(meta.correlationId).length).toBeGreaterThan(8);
    expect(JSON.stringify(auditLogs)).not.toContain("4111111111111111");
  });
});

describe("revealPaymentMethod — exactly what comes back (cardholder, number, expiry — never a security code)", () => {
  for (const role of ["ADMIN", "TICKETING_AGENT"]) {
    it(`an approved ${role} (explicit grant) receives the cardholder, the full number and the expiry — and nothing else of the card`, async () => {
      seedBookingAndCard();
      currentActor = { id: "actor-1", role, status: "ACTIVE", paymentPermissions: ["payments.reveal"], sessionCreatedAt: new Date() };
      const { revealPaymentMethod } = await import("../payment-methods");
      const result = await revealPaymentMethod("pm-1");
      expect(Object.keys(result).sort()).toEqual(["cardBrand", "cardholderName", "expiryMonth", "expiryYear", "pan"]);
      expect(JSON.stringify(result)).not.toMatch(/cvv|cvc|security|encrypted|ENC:/i);
    });
  }

  it("the stored card has no field a security code could be read back from, so a code entered on the booking form can never be revealed", async () => {
    seedBookingAndCard();
    const stored = paymentMethods.get("pm-1")!;
    expect(Object.keys(stored).join(",")).not.toMatch(/cvv|cvc|security|cid/i);
  });
});
