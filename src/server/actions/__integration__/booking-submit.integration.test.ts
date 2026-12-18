// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";

// REAL-DATABASE integration test for the customer "Finish Booking" action
// (submitBooking). Runs only when INTEGRATION_DATABASE_URL points at a
// DISPOSABLE PostgreSQL database that already has this repo's migrations
// applied (`prisma migrate deploy`) — it is skipped otherwise, so the
// normal unit suite never depends on a live database. It creates its own
// uniquely-tagged rows and deletes them afterward; never point it at a
// database holding data you care about.
//
//   INTEGRATION_DATABASE_URL=postgres://user:pass@127.0.0.1:5432/scratch \
//     npx vitest run src/server/actions/__integration__
//
// What the fake-Prisma unit tests cannot prove, and this does: that the
// signing writes are genuinely ATOMIC (a fault mid-way leaves nothing
// behind), that duplicate/concurrent submissions collapse to exactly one
// booking, and that optional follow-up work can never fail a committed
// booking.

const URL_UNDER_TEST = process.env.INTEGRATION_DATABASE_URL;
const enabled = !!URL_UNDER_TEST;

if (enabled) {
  process.env.DATABASE_URL = URL_UNDER_TEST;
  process.env.APP_ENV = "test"; // non-production vault selection
  process.env.TRUSTED_PROXY = "cloudflare";
  process.env.CARD_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.IP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.IP_HASH_KEY ??= randomBytes(32).toString("base64");
}

let requestHeaders: Map<string, string>;
let currentIp = "";
vi.mock("next/headers", () => ({ headers: vi.fn(async () => requestHeaders) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// Only the ticketing step below acts as a signed-in user; submitBooking is the public customer action.
let currentActor: { id: string; role: string; status: string; companyId: string; fullName: string; email: string; paymentPermissions: string[]; bookingPermissions: string[] } | null = null;
vi.mock("@/lib/dev-session", () => ({ getCurrentAccount: vi.fn(async () => currentActor) }));
// No request scope exists in a test process; run deferred work inline so
// assertions can observe its effects deterministically.
// Deferred tasks are collected so each test can await them (production runs
// them after the response; nothing in the request path depends on them).
const deferred: Promise<unknown>[] = [];
// The Prisma pool registers one `after` task of its own (src/lib/prisma.ts holdInstanceUntilIdleConnectionsClose): a serverless instance is kept alive for
// idleTimeout + 500 ms (4.5 s by default) so the pool can close its idle connections. That is housekeeping, not part of the booking, and awaiting it made every
// flushDeferred() cost 4.5 s (8 rounds of the signing-vs-cancel test = 36 s of its 60 s budget). It is started but not awaited here; everything else is awaited.
const isPoolHold = (task: () => Promise<void>) => String(task).includes("holdUntil");
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => {
    if (isPoolHold(task)) void task().catch(() => undefined);
    else deferred.push(task());
  },
}));
async function flushDeferred() {
  while (deferred.length) await Promise.allSettled(deferred.splice(0));
}

const sendStaffEmail = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
vi.mock("@/server/booking-notification", () => ({ sendBookingSignedNotification: (...args: unknown[]) => sendStaffEmail(...args) }));

// A fixed reference lets one test force a unique-constraint failure INSIDE
// the signing transaction (after the quote has already been claimed) to
// prove the whole thing rolls back.
let forcedReference: string | null = null;
vi.mock("nanoid", () => ({ customAlphabet: () => () => forcedReference ?? Math.random().toString(36).slice(2, 9).toUpperCase().padEnd(7, "X") }));

const TAG = `it-${Date.now()}`;

// A Luhn-valid 16-digit PAN whose last four digits are 0000 — used with a DB
// trigger (below) that rejects exactly that card, to inject a failure at the
// PAYMENT-METHOD step, i.e. AFTER the booking row itself has been written.
function luhnValid(n: string): boolean {
  let sum = 0;
  for (let i = 0; i < n.length; i++) {
    let d = Number(n[n.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}
const PAN_ENDING_0000 = (() => {
  for (let mid = 0; mid < 100; mid++) {
    const candidate = `41111111${String(mid).padStart(2, "0")}0000`;
    if (luhnValid(candidate)) return candidate;
  }
  throw new Error("no luhn-valid test PAN found");
})();

describe.skipIf(!enabled)("submitBooking against a real PostgreSQL database", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let submitBooking: typeof import("../booking").submitBooking;
  const contactIds: string[] = [];
  let seq = 0;

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    ({ submitBooking } = await import("../booking"));
    await prisma.company.upsert({
      where: { id: "default-company" },
      update: {},
      create: { id: "default-company", name: "Test Co", signatureTemplate: "Regards" },
    });
    // Fault injector: reject any PaymentMethod insert whose last4 is 0000.
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION it_reject_pm_0000() RETURNS trigger AS $fn$ BEGIN RAISE EXCEPTION 'injected payment-method failure'; END; $fn$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS it_reject_pm_0000 ON "PaymentMethod"`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER it_reject_pm_0000 BEFORE INSERT ON "PaymentMethod" FOR EACH ROW WHEN (NEW."last4" = '0000') EXECUTE FUNCTION it_reject_pm_0000()`);
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS it_reject_pm_0000 ON "PaymentMethod"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS it_reject_pm_0000()`);
    await prisma.contact.deleteMany({ where: { id: { in: contactIds } } });
    await prisma.$disconnect();
  });

  // Rate-limit counters persist in the database across runs, so each run uses
  // its own random block of documentation-range (RFC 5737) addresses.
  const ipBlock = 1 + Math.floor(Math.random() * 250);
  let ipSeq = 0;
  beforeEach(async () => {
    await flushDeferred();
    // A fresh client IP per test: the public booking endpoint is rate limited
    // per IP (10 attempts / 15 min), which this suite would otherwise trip.
    const testIp = `198.51.${ipBlock}.${(++ipSeq % 250) + 1}`;
    currentIp = testIp;
    requestHeaders = new Map([
      ["cf-connecting-ip", testIp],
      ["user-agent", "IntegrationTest/1.0"],
    ]);
    forcedReference = null;
    sendStaffEmail.mockClear();
    sendStaffEmail.mockImplementation(async () => {});
  });

  async function makeQuote(currency = "USD", exchangeRate: number | null = null) {
    const n = ++seq;
    const contact = await prisma.contact.create({
      data: { firstName: "Jane", lastName: `Traveler${n}`, primaryEmail: `jane${n}-${TAG}@example.test`, companyId: "default-company" },
    });
    contactIds.push(contact.id);
    const lead = await prisma.lead.create({ data: { contactId: contact.id, status: "QUOTED", source: "OTHER" } });
    const quote = await prisma.quote.create({
      data: {
        quoteNumber: `Q-${TAG}-${n}`,
        secureToken: `tok-${TAG}-${n}`,
        leadId: lead.id,
        contactId: contact.id,
        status: "SENT",
        currency,
        exchangeRate,
        adults: 1,
        adultPrice: 500,
        taxes: 50,
        serviceFee: 20,
        total: 570,
      },
    });
    return { contact, lead, quote };
  }

  function input(token: string, overrides: Record<string, unknown> = {}, total = 570) {
    return {
      token,
      passengers: [{ type: "ADULT" as const, firstName: "Jane", lastName: "Traveler", dateOfBirth: "1990-01-01", gender: "FEMALE" }],
      contactPhone: "+12125550100",
      contactEmail: "jane@example.test",
      billingAddress: "123 Main St",
      billingCity: "Springfield",
      billingState: "IL",
      billingZip: "62704",
      billingCountry: "US",
      paymentMethods: [
        {
          cardholderName: "Jane Traveler",
          cardNumber: "4111111111111111",
          expiryMonth: 12,
          expiryYear: new Date().getUTCFullYear() + 3,
          amount: total,
        },
      ],
      paymentConsent: true as const,
      gratuityAmount: 0,
      termsAccepted: true as const,
      signedName: "Jane Traveler",
      ...overrides,
    };
  }

  const traveller = (type: "ADULT" | "CHILD" | "INFANT", firstName = "Jane") => ({ type, firstName, lastName: "Traveler", dateOfBirth: "1990-01-01", gender: "FEMALE" });
  it.each([
    ["an extra passenger", [traveller("ADULT"), traveller("ADULT", "Extra")]],
    ["an extra child nobody quoted", [traveller("ADULT"), traveller("CHILD", "Extra")]],
    ["a different passenger type", [traveller("CHILD")]],
  ])("refuses %s: the travellers must be the ones that were quoted, and nothing is written", async (_label, passengers) => {
    const { quote } = await makeQuote(); // quoted for exactly one adult
    const result = await submitBooking(input(quote.secureToken, { passengers }));
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/passengers don't match this quote/) });
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(0);
    expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("SENT");
    // Passengers, signatures and card records can only exist under a booking; nothing else is written either.
    expect(await prisma.activity.count({ where: { quoteId: quote.id } })).toBe(0);
    expect(await prisma.quoteStatusHistory.count({ where: { quoteId: quote.id } })).toBe(0);
    expect(sendStaffEmail).not.toHaveBeenCalled();
  });

  it("SIGNING against CANCEL QUOTE, many times: never a live booking under a cancelled quote, and nothing signed is lost", async () => {
    const { cancelQuote } = await import("../quotes");
    const { prisma: db } = await import("@/lib/prisma");
    const admin = await db.account.create({ data: { fullName: `Canceller ${TAG}`, email: `canceller-${TAG}@example.test`, role: "ADMIN", status: "ACTIVE", companyId: "default-company" } });
    currentActor = { id: admin.id, role: "ADMIN", status: "ACTIVE", companyId: "default-company", fullName: admin.fullName, email: admin.email, paymentPermissions: [], bookingPermissions: [] };
    const outcomes = new Set<string>();
    try {
      for (let round = 0; round < 8; round++) {
        const { quote } = await makeQuote();
        requestHeaders.set("x-forwarded-for", `198.51.${ipBlock}.${200 + round}`);
        const sign = () => submitBooking(input(quote.secureToken));
        const cancel = () => cancelQuote(quote.id).then(() => "cancelled", (e: Error) => e.message);
        // Alternate which one starts first, with a short head start, so both orders happen.
        const [signed] = await Promise.all(
          round % 2 === 0
            ? [sign(), new Promise((r) => setTimeout(r, round * 15)).then(cancel)]
            : [new Promise((r) => setTimeout(r, round * 15)).then(sign), cancel()]
        );
        await flushDeferred();
        const after = await db.quote.findUniqueOrThrow({ where: { id: quote.id }, select: { status: true, booking: { select: { status: true, signature: { select: { id: true } } } } } });
        if (after.status === "CANCELED") expect(after.booking === null || after.booking.status === "CANCELED").toBe(true);
        if ((signed as { ok: boolean }).ok) expect(after.booking?.signature).toBeTruthy();
        else expect(after.booking).toBeNull();
        outcomes.add(`${after.status}/${after.booking?.status ?? "none"}`);
      }
    } finally {
      currentActor = null;
    }
    expect([...outcomes].every((o) => ["CANCELED/none", "CANCELED/CANCELED", "SIGNED/PENDING_TICKETING"].includes(o))).toBe(true);
    console.info(`signing vs cancel outcomes: ${[...outcomes].sort().join(", ")}`);
  }, 60_000);

  it.each([null, 0])("refuses a non-dollar quote whose exchange rate is %s instead of charging the dollar figures as that currency; nothing is written", async (rate) => {
    const { quote } = await makeQuote("CAD", rate);
    const result = await submitBooking(input(quote.secureToken));
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/needs to be corrected/) });
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(0);
    expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("SENT");
  });

  describe("contact details the page only ever received in masked form", () => {
    const onFile = { contactPhone: undefined, contactEmail: undefined, useContactPhoneOnFile: true, useContactEmailOnFile: true };

    it("'use the one on file' fills phone and e-mail from THIS quote's own contact, and nothing else", async () => {
      const { quote, contact } = await makeQuote();
      await prisma.contact.update({ where: { id: contact.id }, data: { primaryPhone: "+14155550123" } });
      const result = await submitBooking(input(quote.secureToken, onFile));
      expect(result.ok, JSON.stringify(result)).toBe(true);
      const booking = await prisma.booking.findUniqueOrThrow({ where: { quoteId: quote.id }, select: { contactPhone: true, contactEmail: true } });
      expect(booking).toEqual({ contactPhone: "+14155550123", contactEmail: contact.primaryEmail });
    });

    it("blank fields WITHOUT the request to use the one on file are refused, and nothing is written", async () => {
      const { quote, contact } = await makeQuote();
      await prisma.contact.update({ where: { id: contact.id }, data: { primaryPhone: "+14155550123" } });
      for (const overrides of [{ contactPhone: undefined }, { contactEmail: undefined }, { contactPhone: "  " }, { contactEmail: "" }]) {
        const result = await submitBooking(input(quote.secureToken, overrides));
        expect(result.ok, JSON.stringify(overrides)).toBe(false);
      }
      expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(0);
    });

    it("a value the customer typed wins over the request, and the contact on file is not changed by booking", async () => {
      const { quote, contact } = await makeQuote();
      await prisma.contact.update({ where: { id: contact.id }, data: { primaryPhone: "+14155550123" } });
      const result = await submitBooking(input(quote.secureToken, { ...onFile, contactPhone: "+12125550199" }));
      expect(result.ok, JSON.stringify(result)).toBe(true);
      const booking = await prisma.booking.findUniqueOrThrow({ where: { quoteId: quote.id }, select: { contactPhone: true, contactEmail: true } });
      expect(booking).toEqual({ contactPhone: "+12125550199", contactEmail: contact.primaryEmail });
      expect((await prisma.contact.findUniqueOrThrow({ where: { id: contact.id }, select: { primaryPhone: true } })).primaryPhone).toBe("+14155550123");
    });

    it("the request is refused when the contact has nothing on file to use", async () => {
      const { quote } = await makeQuote(); // this contact has an e-mail address but no phone number
      const result = await submitBooking(input(quote.secureToken, onFile));
      expect(result.ok).toBe(false);
      expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(0);
    });
  });

  it("completes a booking end to end: booking, passengers, signature with the full IP, payment method, quote SIGNED, lead BOOKED, histories, IP vault, activity", async () => {
    const { quote, lead, contact } = await makeQuote();
    const result = await submitBooking(input(quote.secureToken));
    await flushDeferred();
    expect(result.ok).toBe(true);

    const booking = await prisma.booking.findUniqueOrThrow({
      where: { quoteId: quote.id },
      include: { passengers: true, signature: true, paymentMethods: true, statusHistory: true },
    });
    expect(booking.status).toBe("PENDING_TICKETING");
    expect(Number(booking.totalAmount)).toBe(570);
    expect(booking.passengers).toHaveLength(1);
    // The COMPLETE signer IP, resolved server-side from the trusted proxy header.
    expect(booking.signature?.ipAddress).toBe(currentIp);
    expect(booking.signature?.userAgent).toBe("IntegrationTest/1.0");
    expect(booking.paymentMethods).toHaveLength(1);
    expect(booking.paymentMethods[0]).toMatchObject({ last4: "1111", contactId: contact.id });
    // Generic reads never carry the ciphertext (Prisma global omit)…
    expect(booking.paymentMethods[0]).not.toHaveProperty("encryptedPan");
    // …only an explicit opt-in does, and what is stored is a versioned envelope bound to THIS row.
    const stored = await prisma.paymentMethod.findUniqueOrThrow({ where: { id: booking.paymentMethods[0].id }, select: { encryptedPan: true } });
    expect(stored.encryptedPan).toMatch(/^cv2\.[A-Za-z0-9]+\.[A-Za-z0-9_-]+$/);
    expect(stored.encryptedPan).not.toContain("4111111111111111");
    const { decryptPan } = await import("@/server/security/card-encryption");
    expect(decryptPan(stored.encryptedPan, booking.paymentMethods[0].id)).toBe("4111111111111111");
    expect(() => decryptPan(stored.encryptedPan, "some-other-row")).toThrow();
    expect(booking.statusHistory).toHaveLength(1);

    const q = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id }, include: { statusHistory: true } });
    expect(q.status).toBe("SIGNED");
    expect(q.signedAt).not.toBeNull();
    expect(q.statusHistory.map((h) => h.toStatus)).toContain("SIGNED");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("BOOKED");
    expect(await prisma.leadStatusHistory.count({ where: { leadId: lead.id, toStatus: "BOOKED" } })).toBe(1);

    // Deferred, non-critical follow-up all ran.
    expect(await prisma.activity.count({ where: { bookingId: booking.id, type: "BOOKING_SUBMITTED" } })).toBe(1);
    expect(await prisma.ipCapture.count({ where: { bookingId: booking.id } })).toBe(1);
    expect(sendStaffEmail).toHaveBeenCalledTimes(1);
  });

  it("NO PLAINTEXT CVV ANYWHERE: a security code is retained only as an encrypted PaymentMethodCvv record — never in plaintext, cached, logged or echoed, and not in any other table", async () => {
    const { quote } = await makeQuote();
    const spies = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    // A 4-digit marker is only valid for American Express, so this booking uses
    // an Amex test number; the table scan below looks for the marker as a whole
    // token (never inside an id) so a coincidental substring cannot fail it.
    const MARK = "7391";
    const AMEX = "378282246310005";
    const base = input(quote.secureToken);
    const withCode = { ...base, paymentMethods: base.paymentMethods.map((c) => ({ ...c, cardNumber: AMEX, cvv: MARK })) };
    const result = await submitBooking(withCode as never);
    await flushDeferred();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    spies.forEach((spy) => spy.mockRestore());
    expect(logged).not.toContain(MARK);
    expect(logged).not.toContain(AMEX); // nor the card number
    expect(JSON.stringify(result)).not.toContain(MARK);

    // Every column of every table: the marker is nowhere as a standalone value.
    const tables = await prisma.$queryRaw<Array<{ table_name: string }>>`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
    const hits: string[] = [];
    // Reference data (airports / airlines / aircraft) is bulk-seeded and keyed by auto-increment
    // integer ids, so a 4-digit marker can collide with a plain id there; it can never hold card data.
    const REFERENCE_TABLES = new Set(["Airport", "Airline", "AircraftType"]);
    for (const { table_name } of tables) {
      if (REFERENCE_TABLES.has(table_name)) continue;
      const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "${table_name}" t WHERE t::text ~ '(^|[^0-9A-Za-z.])${MARK}([^0-9A-Za-z.]|$)'`);
      if (rows[0].n > 0) hits.push(table_name);
    }
    expect(hits).toEqual([]);

    // The one place the code may exist is the dedicated record, and only as ciphertext that decrypts through the CVV path alone
    // (booking-cvv.integration.test.ts covers the whole lifecycle).
    const kept = await prisma.$queryRaw<Array<{ encryptedCvv: string | null }>>`SELECT "encryptedCvv" FROM "PaymentMethodCvv" WHERE "paymentMethodId" IN (SELECT "id" FROM "PaymentMethod" WHERE "bookingId" = ${result.bookingId})`;
    expect(kept).toHaveLength(1);
    expect(kept[0].encryptedCvv).toMatch(/^cv2./);
    expect(kept[0].encryptedCvv).not.toContain(MARK);

    // The stored card has no security-code field at all, and no plain PAN.
    const [pm] = await prisma.paymentMethod.findMany({ where: { bookingId: result.bookingId } });
    expect(Object.keys(pm).join(",")).not.toMatch(/cvv|cvc|security|cid/i);
    expect(JSON.stringify(pm)).not.toContain(AMEX);
  });

  it("a malformed security code is refused with the generic message and records no booking", async () => {
    const { quote } = await makeQuote();
    const base = input(quote.secureToken);
    const bad = { ...base, paymentMethods: base.paymentMethods.map((c) => ({ ...c, cvv: "12" })) };
    expect(await submitBooking(bad as never)).toEqual({ ok: false, error: "Payment information could not be processed" });
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(0);
  });

  it("FULL signer IP: an IPv6 address is stored complete (untruncated) and the encrypted vault gets it too", async () => {
    const { quote } = await makeQuote();
    const ipv6 = "2001:0db8:85a3:0000:0000:8a2e:0370:7334";
    requestHeaders = new Map([
      ["cf-connecting-ip", ipv6],
      ["user-agent", "IntegrationTest/1.0"],
    ]);
    const result = await submitBooking(input(quote.secureToken));
    await flushDeferred();
    expect(result.ok).toBe(true);
    const sig = await prisma.signature.findFirstOrThrow({ where: { booking: { quoteId: quote.id } } });
    // ONE stored spelling per address (src/lib/request-ip.ts normalizeIp): the canonical RFC 5952 text - lower case, leading zeros dropped, the longest zero run
    // compressed - so the same visitor can never be recorded, or hashed for the vault's exact-match search and velocity checks, as two different strings. The
    // old assertion expected the proxy's long spelling back; the address is the same, only its single stored spelling is fixed.
    const canonical = "2001:db8:85a3::8a2e:370:7334";
    expect(sig.ipAddress).toBe(canonical);
    // "Complete (untruncated)" still holds, and is checked on the ADDRESS, not on a string length: expanding the stored text gives back all eight groups of the input.
    const expand = (text: string) => {
      const [head, tail = ""] = text.split("::");
      const h = head ? head.split(":") : [];
      const t = tail ? tail.split(":") : [];
      return [...h, ...Array(8 - h.length - t.length).fill("0"), ...t].map((g) => g.padStart(4, "0")).join(":");
    };
    expect(expand(sig.ipAddress as string)).toBe(ipv6);
    const vault = await prisma.ipCapture.findMany({ where: { booking: { quoteId: quote.id } } });
    expect(vault.length).toBeGreaterThan(0);
    // The vault row never holds the plain address, in either spelling ...
    expect(JSON.stringify(vault)).not.toContain(ipv6);
    expect(JSON.stringify(vault)).not.toContain(canonical);
    // ... yet it holds exactly the SAME normalised address as the signature row, both encrypted and in its blind-index hash.
    const { decryptIp, hashIpForSearch, ipHashesEqual } = await import("@/server/security/ip-encryption");
    for (const row of vault) {
      expect(decryptIp(row.encryptedIp)).toBe(canonical);
      expect(ipHashesEqual(row.ipHash, hashIpForSearch(canonical))).toBe(true);
    }
  });

  it("SPOOF-PROOF signer IP: a client-supplied Forwarded / X-Forwarded-For / X-Real-IP header cannot set the recorded address behind Cloudflare", async () => {
    const { quote } = await makeQuote();
    const real = "203.0.113.77";
    requestHeaders = new Map([
      ["cf-connecting-ip", real],
      ["forwarded", "for=8.8.8.8"],
      ["x-forwarded-for", "8.8.4.4"],
      ["x-real-ip", "9.9.9.9"],
      ["user-agent", "IntegrationTest/1.0"],
    ]);
    const result = await submitBooking(input(quote.secureToken));
    await flushDeferred();
    expect(result.ok).toBe(true);
    const sig = await prisma.signature.findFirstOrThrow({ where: { booking: { quoteId: quote.id } } });
    expect(sig.ipAddress).toBe(real);
  });

  it("a malformed / private forwarded address records NO IP rather than junk (the booking still succeeds)", async () => {
    const { quote } = await makeQuote();
    requestHeaders = new Map([
      ["cf-connecting-ip", "'; DROP TABLE \"Signature\"; --"],
      ["x-forwarded-for", "10.0.0.5"],
      ["user-agent", "IntegrationTest/1.0"],
    ]);
    const result = await submitBooking(input(quote.secureToken));
    await flushDeferred();
    expect(result.ok).toBe(true);
    const sig = await prisma.signature.findFirstOrThrow({ where: { booking: { quoteId: quote.id } } });
    expect(sig.ipAddress).toBeNull();
  });

  it("keeps a non-USD quote's customer-facing total in its own currency and the internal ledger in USD", async () => {
    const { quote } = await makeQuote("AUD", 1.5);
    // 570 USD * 1.5 = 855 AUD is what the customer is charged.
    const result = await submitBooking(input(quote.secureToken, {}, 855));
    expect(result.ok).toBe(true);
    const booking = await prisma.booking.findUniqueOrThrow({ where: { quoteId: quote.id } });
    expect(Number(booking.totalAmount)).toBe(855);
    // Ticket Nett Cost is the agent's own entry — never seeded from the customer's price.
    expect(booking.fareAmount).toBeNull();
    expect(Number(booking.taxAmount)).toBe(50); // internal ledger stays USD
    expect(Number((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).total)).toBe(570);
  });

  it("IDEMPOTENT REPLAY: the same signer submitting again gets the ORIGINAL booking — never a second one", async () => {
    const { quote } = await makeQuote();
    const first = await submitBooking(input(quote.secureToken));
    const second = await submitBooking(input(quote.secureToken));
    await flushDeferred();
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(second.bookingId).toBe(first.bookingId);
      expect(second.bookingReference).toBe(first.bookingReference);
      expect(first.bookingReference).toMatch(/^BFT-[A-Z0-9]{7}$/); // issued through the single generator (see lib/booking-reference.ts)
      expect((await prisma.booking.findUniqueOrThrow({ where: { id: first.bookingId } })).bookingReference).toBe(first.bookingReference); // internal lookup by id is unchanged
      expect(second.alreadyCompleted).toBe(true);
    }
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(1);
    expect(await prisma.paymentMethod.count({ where: { booking: { quoteId: quote.id } } })).toBe(1);
    expect(sendStaffEmail).toHaveBeenCalledTimes(1);
  });

  it("someone ELSE holding the link cannot replay or overwrite a completed booking", async () => {
    const { quote } = await makeQuote();
    await submitBooking(input(quote.secureToken));
    const other = await submitBooking(input(quote.secureToken, { signedName: "Someone Else", contactEmail: "other@example.test" }));
    expect(other.ok).toBe(false);
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(1);
    expect((await prisma.signature.findFirstOrThrow({ where: { booking: { quoteId: quote.id } } })).signedName).toBe("Jane Traveler");
  });

  it("CONCURRENT DOUBLE-SUBMIT: 8 identical simultaneous requests yield exactly ONE booking, ONE signature, ONE payment method — and every caller sees success", async () => {
    const { quote } = await makeQuote();
    const results = await Promise.all(Array.from({ length: 8 }, () => submitBooking(input(quote.secureToken))));
    await flushDeferred();

    expect(results.every((r) => r.ok)).toBe(true);
    const ids = new Set(results.map((r) => (r.ok ? r.bookingId : "")));
    expect(ids.size).toBe(1);
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(1);
    expect(await prisma.signature.count({ where: { booking: { quoteId: quote.id } } })).toBe(1);
    expect(await prisma.paymentMethod.count({ where: { booking: { quoteId: quote.id } } })).toBe(1);
    expect(await prisma.quoteStatusHistory.count({ where: { quoteId: quote.id, toStatus: "SIGNED" } })).toBe(1);
    expect(await prisma.leadStatusHistory.count({ where: { leadId: quote.leadId, toStatus: "BOOKED" } })).toBe(1);
    // Exactly one logical completion => exactly one staff notification.
    expect(sendStaffEmail).toHaveBeenCalledTimes(1);
  });

  it("CONCURRENT RACE between different signers: exactly one wins, no duplicate booking", async () => {
    const { quote } = await makeQuote();
    const results = await Promise.all([
      submitBooking(input(quote.secureToken)),
      submitBooking(input(quote.secureToken, { signedName: "Other Person", contactEmail: "other@example.test" })),
      submitBooking(input(quote.secureToken, { signedName: "Third Person", contactEmail: "third@example.test" })),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(1);
  });

  it("ATOMICITY: a fault after the quote was claimed rolls EVERYTHING back — no booking, no payment method, quote still SENT, lead unchanged", async () => {
    const first = await makeQuote();
    forcedReference = "COLLIDE1";
    // Occupy the reference on a DIFFERENT quote so this quote's booking insert
    // fails on a unique constraint mid-transaction (after quote.updateMany).
    const other = await makeQuote();
    await prisma.booking.create({
      data: {
        quoteId: other.quote.id, leadId: other.lead.id, contactId: other.contact.id, bookingReference: "BFT-COLLIDE1",
        contactPhone: "1", contactEmail: "x@example.test", billingAddress: "a", billingCity: "b", billingState: "c", billingZip: "d", billingCountry: "US",
      },
    });

    const result = await submitBooking(input(first.quote.secureToken));

    expect(result.ok).toBe(false);
    expect(await prisma.booking.count({ where: { quoteId: first.quote.id } })).toBe(0);
    expect(await prisma.paymentMethod.count({ where: { contactId: first.contact.id } })).toBe(0);
    expect(await prisma.passenger.count({ where: { booking: { quoteId: first.quote.id } } })).toBe(0);
    const q = await prisma.quote.findUniqueOrThrow({ where: { id: first.quote.id } });
    expect(q.status).toBe("SENT"); // the claim was rolled back too
    expect(q.signedAt).toBeNull();
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: first.lead.id } })).status).toBe("QUOTED");
    expect(await prisma.quoteStatusHistory.count({ where: { quoteId: first.quote.id } })).toBe(0);
    expect(sendStaffEmail).not.toHaveBeenCalled();
  });

  it("ATOMICITY (the original production hazard): the payment-method write fails AFTER the booking row exists — nothing may be left behind, and a clean retry with a good card then succeeds", async () => {
    const { quote, lead, contact } = await makeQuote();
    const bad = input(quote.secureToken);
    bad.paymentMethods[0].cardNumber = PAN_ENDING_0000;

    const failed = await submitBooking(bad);
    await flushDeferred();

    expect(failed.ok).toBe(false);
    // Before the fix, submitBooking created the Booking FIRST and each card
    // separately afterward, so this left an orphan Booking with no payment
    // method and a quote still not SIGNED — the customer's retry then hit
    // "already been booked" and the booking page redirected to a
    // "confirmation" for a booking that was never completed.
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(0);
    expect(await prisma.passenger.count({ where: { booking: { quoteId: quote.id } } })).toBe(0);
    expect(await prisma.signature.count({ where: { booking: { quoteId: quote.id } } })).toBe(0);
    expect(await prisma.paymentMethod.count({ where: { contactId: contact.id } })).toBe(0);
    expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("SENT");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("QUOTED");
    expect(sendStaffEmail).not.toHaveBeenCalled();

    // The customer simply tries again (same link, corrected card).
    const retry = await submitBooking(input(quote.secureToken));
    await flushDeferred();
    expect(retry.ok).toBe(true);
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(1);
    expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("SIGNED");
  });

  it("A FAILED OPTIONAL EMAIL never fails or rolls back a committed booking", async () => {
    sendStaffEmail.mockImplementation(async () => {
      throw new Error("gmail api down");
    });
    const { quote } = await makeQuote();
    const result = await submitBooking(input(quote.secureToken));
    expect(result.ok).toBe(true);
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(1);
    expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("SIGNED");
  });

  it("returns a structured error (not a thrown exception) for malformed input, and writes nothing", async () => {
    const { quote } = await makeQuote();
    const result = await submitBooking(input(quote.secureToken, { contactEmail: "not-an-email" }));
    expect(result.ok).toBe(false);
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(0);
  });

  it("refuses a payment allocation that does not equal the server-computed total, and writes nothing", async () => {
    const { quote } = await makeQuote();
    const result = await submitBooking(input(quote.secureToken, {}, 1)); // total is 570
    expect(result.ok).toBe(false);
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(0);
    expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("SENT");
  });

  describe("card vault unavailable (fails closed — the exact condition that stops customers finishing a booking on a real deployment)", () => {
    async function withEnv(patch: Record<string, string | undefined>, run: () => Promise<void>) {
      const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]));
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      try {
        await run();
      } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    }

    async function expectRefusedCleanly(quote: { id: string; secureToken: string }, leadId: string) {
      const logged: string[] = [];
      const spies = (["log", "warn", "error", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" "))));
      try {
        const result = await submitBooking(input(quote.secureToken));
        await flushDeferred();
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error).toMatch(/no payment details were saved and no booking was recorded/i);
          expect(result.error).not.toMatch(/4111/);
        }
      } finally {
        spies.forEach((s) => s.mockRestore());
      }
      expect(logged.join("\n")).toContain("CARD_VAULT_UNAVAILABLE");
      expect(logged.join("\n")).not.toMatch(/4111\s?1111|411111111111/);
      expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(0);
      expect(await prisma.paymentMethod.count({ where: { booking: { quoteId: quote.id } } })).toBe(0);
      expect((await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).status).toBe("SENT");
      expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).status).toBe("QUOTED");
    }

    it("production guard closed (APP_ENV unset/production): refuses, writes nothing, leaves the quote SENT, logs only a category, and records a critical health incident", async () => {
      const { quote, lead } = await makeQuote();
      await withEnv({ APP_ENV: "production" }, () => expectRefusedCleanly(quote, lead.id));
      const incident = await prisma.healthEvent.findFirst({ where: { type: "BOOKING_PAYMENT_UNAVAILABLE" }, orderBy: { lastSeenAt: "desc" } });
      expect(incident).not.toBeNull();
      expect(JSON.stringify(incident)).not.toMatch(/4111/);
    });

    it("CARD_ENCRYPTION_KEY missing: refuses cleanly too, and a retry succeeds once the vault is available again (no orphan from the failed attempt)", async () => {
      const { quote, lead } = await makeQuote();
      await withEnv({ CARD_ENCRYPTION_KEY: undefined }, () => expectRefusedCleanly(quote, lead.id));
      const retry = await submitBooking(input(quote.secureToken));
      expect(retry.ok).toBe(true);
      expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(1);
      expect(await prisma.paymentMethod.count({ where: { booking: { quoteId: quote.id } } })).toBe(1);
    });

    it("CARD_ENCRYPTION_KEY malformed (not a 32-byte base64 key): refuses cleanly — never a booking without a stored card — and recovers on retry", async () => {
      const { quote, lead } = await makeQuote();
      await withEnv({ CARD_ENCRYPTION_KEY: "not-a-valid-key" }, () => expectRefusedCleanly(quote, lead.id));
      expect((await submitBooking(input(quote.secureToken))).ok).toBe(true);
    });

    it("a key ring that names a current key id which is NOT in the ring refuses cleanly (a half-configured rotation can never book)", async () => {
      const { quote, lead } = await makeQuote();
      await withEnv({ CARD_ENCRYPTION_KEYS: undefined, CARD_ENCRYPTION_KEY_ID: "v9" }, () => expectRefusedCleanly(quote, lead.id));
      expect((await submitBooking(input(quote.secureToken))).ok).toBe(true);
    });

    it("a key ring set WITHOUT an explicit current key id refuses cleanly (the id used for new cards is never guessed)", async () => {
      const { quote, lead } = await makeQuote();
      await withEnv({ CARD_ENCRYPTION_KEYS: `v2:${Buffer.alloc(32, 7).toString("base64")}`, CARD_ENCRYPTION_KEY_ID: undefined }, () => expectRefusedCleanly(quote, lead.id));
      expect((await submitBooking(input(quote.secureToken))).ok).toBe(true);
    });

    it("with a rotated ring (new key current, legacy key kept) a booking succeeds and stores the card under the NEW key id", async () => {
      const { quote } = await makeQuote();
      await withEnv({ CARD_ENCRYPTION_KEYS: `v2:${Buffer.alloc(32, 9).toString("base64")}`, CARD_ENCRYPTION_KEY_ID: "v2" }, async () => {
        expect((await submitBooking(input(quote.secureToken))).ok).toBe(true);
        const rows = await prisma.$queryRaw<{ encryptedPan: string }[]>`SELECT "encryptedPan" FROM "PaymentMethod" WHERE "bookingId" = (SELECT "id" FROM "Booking" WHERE "quoteId" = ${quote.id})`;
        expect(rows).toHaveLength(1);
        expect(rows[0].encryptedPan.startsWith("cv2.v2.")).toBe(true);
      });
    });
  });

  it("the plaintext PAN never reaches the database: no PaymentMethod (or AuditLog / HealthEvent) column contains it", async () => {
    const { quote } = await makeQuote();
    const result = await submitBooking(input(quote.secureToken));
    await flushDeferred();
    expect(result.ok).toBe(true);
    for (const table of ["PaymentMethod", "AuditLog", "HealthEvent", "Activity", "Booking", "Signature"]) {
      const rows = await prisma.$queryRawUnsafe<Array<{ hit: boolean }>>(`SELECT (t::text LIKE '%4111111111111111%' OR t::text LIKE '%4111 1111 1111 1111%') AS hit FROM "${table}" t`);
      expect(rows.some((r) => r.hit), table).toBe(false);
    }
  });

  it("never writes a card number to console output during a successful booking", async () => {
    const logged: string[] = [];
    const spies = (["log", "warn", "error", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" "))));
    try {
      const { quote } = await makeQuote();
      const result = await submitBooking(input(quote.secureToken));
      await flushDeferred();
      expect(result.ok).toBe(true);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    expect(logged.join("\n")).not.toMatch(/4111\s?1111\s?1111\s?1111/);
  });

  it("refuses to book a quote that is no longer SENT/READ/VIEWED (e.g. cancelled)", async () => {
    const { quote } = await makeQuote();
    await prisma.quote.update({ where: { id: quote.id }, data: { status: "CANCELED" } });
    const result = await submitBooking(input(quote.secureToken));
    expect(result.ok).toBe(false);
    expect(await prisma.booking.count({ where: { quoteId: quote.id } })).toBe(0);
  });

  it("SELLING PRICE vs TICKET NETT COST: the customer signs ticket 1,800 + gratuity 200 = 2,000; Ticket Nett Cost starts unset, then the ticketing agent enters 1,450 — and the two never overwrite each other", async () => {
    const { updateBookingTicketing } = await import("../bookings");
    const { customerPriceSummary } = await import("@/lib/booking-price-summary");
    const agent = await prisma.account.create({
      data: { fullName: "Ticketing Tina", email: `tina-${TAG}-${++seq}@example.test`, role: "TICKETING_AGENT", status: "ACTIVE", companyId: "default-company" },
    });
    try {
      // The customer's quote: 1 adult at 1,800, no taxes/fee, 200 gratuity → 2,000 total.
      const n = ++seq;
      const contact = await prisma.contact.create({ data: { firstName: "Price", lastName: `Split${n}`, primaryEmail: `price${n}-${TAG}@example.test`, companyId: "default-company" } });
      contactIds.push(contact.id);
      const lead = await prisma.lead.create({ data: { contactId: contact.id, status: "QUOTED", source: "OTHER" } });
      const quote = await prisma.quote.create({
        data: { quoteNumber: `Q-${TAG}-${n}`, secureToken: `tok-${TAG}-${n}`, leadId: lead.id, contactId: contact.id, status: "SENT", adults: 1, adultPrice: 1800, taxes: 0, serviceFee: 0, total: 1800 },
      });
      const result = await submitBooking(input(quote.secureToken, { gratuityAmount: 200 }, 2000));
      await flushDeferred();
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const summaryOf = async () => {
        const b = await prisma.booking.findUniqueOrThrow({ where: { id: result.bookingId }, include: { quote: true } });
        return {
          booking: b,
          summary: customerPriceSummary({
            adults: b.quote.adults,
            adultPrice: Number(b.quote.adultPrice),
            children: b.quote.children,
            childPrice: Number(b.quote.childPrice),
            infants: b.quote.infants,
            infantPrice: Number(b.quote.infantPrice),
            taxes: Number(b.quote.taxes),
            serviceFee: Number(b.quote.serviceFee),
            currency: b.quote.currency,
            exchangeRate: b.quote.exchangeRate != null ? Number(b.quote.exchangeRate) : null,
            gratuityAmount: Number(b.gratuityAmount),
            totalAmount: Number(b.totalAmount),
          }),
        };
      };

      // Initially: signed summary 1,800 / 200 / 2,000 and NO nett cost.
      const before = await summaryOf();
      expect(before.summary).toMatchObject({ ticketCost: 1800, gratuity: 200, total: 2000 });
      expect(before.booking.fareAmount).toBeNull();

      // The ticketing agent enters the real expenditure.
      currentActor = { id: agent.id, role: "TICKETING_AGENT", status: "ACTIVE", companyId: "default-company", fullName: agent.fullName, email: agent.email, paymentPermissions: [], bookingPermissions: [] };
      await updateBookingTicketing({ bookingId: result.bookingId, fareAmount: 1450 });

      // The nett cost is stored; the customer's signed figures are untouched.
      const after = await summaryOf();
      expect(Number(after.booking.fareAmount)).toBe(1450);
      expect(after.summary).toMatchObject({ ticketCost: 1800, gratuity: 200, total: 2000 });
      expect(Number(after.booking.totalAmount)).toBe(2000);
      expect(Number(after.booking.quote.adultPrice)).toBe(1800);

      // Editing the nett cost again still leaves the signed price alone.
      await updateBookingTicketing({ bookingId: result.bookingId, fareAmount: 1500 });
      const again = await summaryOf();
      expect(Number(again.booking.fareAmount)).toBe(1500);
      expect(again.summary).toMatchObject({ ticketCost: 1800, gratuity: 200, total: 2000 });
    } finally {
      currentActor = null;
      await prisma.account.delete({ where: { id: agent.id } }).catch(() => {});
    }
  });
});
