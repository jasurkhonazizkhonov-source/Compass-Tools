import { describe, it, expect } from "vitest";
import { passengerSchema } from "../booking-schema";

// §19: DOB and gender must be required on every booking passenger, both
// client-side (booking-flow.tsx's validate()) and server-side (this
// schema) — the server side is the authoritative boundary since the
// client check alone can always be bypassed by calling the action
// directly. Tested here at the schema level directly rather than through
// the full submitBooking() pipeline (which needs an extensive mock of
// prisma/card-vault/session/headers unrelated to this specific rule).

const VALID_PASSENGER = {
  type: "ADULT" as const,
  firstName: "Jane",
  lastName: "Doe",
  dateOfBirth: "1990-01-01",
  gender: "FEMALE",
};

describe("passengerSchema — DOB and gender required", () => {
  it("accepts a passenger with both dateOfBirth and gender present", () => {
    expect(passengerSchema.safeParse(VALID_PASSENGER).success).toBe(true);
  });

  it("rejects a passenger missing dateOfBirth", () => {
    const { dateOfBirth, ...rest } = VALID_PASSENGER;
    void dateOfBirth;
    expect(passengerSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects a passenger with an empty-string dateOfBirth", () => {
    expect(passengerSchema.safeParse({ ...VALID_PASSENGER, dateOfBirth: "" }).success).toBe(false);
  });

  it("rejects a passenger missing gender", () => {
    const { gender, ...rest } = VALID_PASSENGER;
    void gender;
    expect(passengerSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects a passenger with an empty-string gender", () => {
    expect(passengerSchema.safeParse({ ...VALID_PASSENGER, gender: "" }).success).toBe(false);
  });

  it("still accepts a passenger with no optional fields beyond the required set", () => {
    expect(passengerSchema.safeParse(VALID_PASSENGER).success).toBe(true);
  });
});

// R-14: no unbounded text and no impossible birth date reaches the database. (Whether an age suits "adult", "child" or "infant" is an undecided ticketing rule.)
describe("passengerSchema — lengths and the date of birth", () => {
  const accepts = (over: Record<string, unknown>) => passengerSchema.safeParse({ ...VALID_PASSENGER, ...over }).success;

  it("accepts long but real values", () => {
    expect(accepts({ firstName: "A".repeat(100), middleName: "", lastName: "B".repeat(100), tsaKnownTravelerNumber: "1".repeat(50), frequentFlyerAirline: "C".repeat(100) })).toBe(true);
  });

  it.each([
    ["firstName", "A".repeat(101)],
    ["middleName", "A".repeat(101)],
    ["lastName", "A".repeat(101)],
    ["gender", "A".repeat(31)],
    ["tsaKnownTravelerNumber", "1".repeat(51)],
    ["globalEntryNumber", "1".repeat(51)],
    ["frequentFlyerAirline", "C".repeat(101)],
    ["frequentFlyerNumber", "1".repeat(51)],
  ])("refuses an over-long %s", (field, value) => {
    expect(accepts({ [field]: value })).toBe(false);
  });

  it.each(["yesterday", "1990/01/01", "1990-1-1", "1990-13-01", "1990-02-30", "1899-12-31", "2999-01-01", "1990-01-01T00:00:00Z"])("refuses %s as a date of birth", (dateOfBirth) => {
    expect(accepts({ dateOfBirth })).toBe(false);
  });

  it("accepts a leap day and a baby born today", () => {
    expect(accepts({ dateOfBirth: "2024-02-29" })).toBe(true);
    expect(accepts({ dateOfBirth: new Date().toISOString().slice(0, 10) })).toBe(true);
  });
});
