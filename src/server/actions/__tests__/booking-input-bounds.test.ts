import { describe, it, expect } from "vitest";
import { submitBookingSchema, MAX_GRATUITY, MAX_MONEY_AMOUNT } from "../booking-schema";

// Security audit L-01 (docs/SECURITY_AUDIT_2026-12-19.md): the customer-facing booking form accepted any positive number for a card amount and any non-negative number
// for the gratuity, so 1e300 passed validation, survived the allocation check (the card amounts were chosen to match) and only failed later, inside the transaction,
// when it could not be stored in a Decimal(10,2) column - after the card had been run through the vault. Bad amounts are now refused at the boundary.

const VALID = {
  token: "t".repeat(32),
  passengers: [{ type: "ADULT" as const, firstName: "Jane", lastName: "Doe", dateOfBirth: "1990-01-01", gender: "FEMALE" }],
  contactPhone: "5551234567",
  contactEmail: "jane@example.test",
  billingAddress: "1 Test Street",
  billingCity: "Testville",
  billingState: "CA",
  billingZip: "90001",
  billingCountry: "US",
  paymentMethods: [{ cardholderName: "Jane Doe", cardNumber: "4242 4242 4242 4242", expiryMonth: 12, expiryYear: 2035, amount: 1200 }],
  paymentConsent: true as const,
  gratuityAmount: 0,
  termsAccepted: true as const,
  signedName: "Jane Doe",
};

const parse = (patch: Record<string, unknown>) => submitBookingSchema.safeParse({ ...VALID, ...patch });
const withCardAmount = (amount: unknown) => parse({ paymentMethods: [{ ...VALID.paymentMethods[0], amount }] });

describe("submitBookingSchema: amounts are bounded", () => {
  it("accepts an ordinary booking", () => {
    expect(submitBookingSchema.safeParse(VALID).success).toBe(true);
  });

  it("accepts the largest values the database columns can hold", () => {
    expect(parse({ gratuityAmount: MAX_GRATUITY }).success).toBe(true);
    expect(withCardAmount(MAX_MONEY_AMOUNT).success).toBe(true);
  });

  it("refuses a gratuity beyond the limit, and non-finite or negative ones", () => {
    for (const bad of [MAX_GRATUITY + 1, 1e300, Number.MAX_VALUE, Infinity, NaN, -1, -0.01]) expect(parse({ gratuityAmount: bad }).success, String(bad)).toBe(false);
  });

  it("refuses a card amount beyond the column, zero, negative or non-finite", () => {
    for (const bad of [MAX_MONEY_AMOUNT + 1, 1e300, Number.MAX_VALUE, Infinity, NaN, 0, -5]) expect(withCardAmount(bad).success, String(bad)).toBe(false);
  });

  it("refuses amounts that are not numbers (a string or an object cannot be coerced into one)", () => {
    for (const bad of ["1200", "1e300", { valueOf: () => 1 }, null, true]) {
      expect(withCardAmount(bad).success, String(bad)).toBe(false);
      expect(parse({ gratuityAmount: bad }).success, String(bad)).toBe(false);
    }
  });

  it("keeps the other limits: at most 6 cards and 100 passengers, consent and terms must be exactly true", () => {
    expect(parse({ paymentMethods: Array(7).fill(VALID.paymentMethods[0]) }).success).toBe(false);
    expect(parse({ paymentMethods: [] }).success).toBe(false);
    expect(parse({ passengers: Array(101).fill(VALID.passengers[0]) }).success).toBe(false);
    expect(parse({ paymentConsent: false }).success).toBe(false);
    expect(parse({ termsAccepted: "true" }).success).toBe(false);
  });
});
