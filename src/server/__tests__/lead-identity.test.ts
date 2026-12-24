import { describe, it, expect, beforeEach, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { canonicalCoreIdentity, coreRequestHash, leadIdentityKey, resetLeadIdentityWarning, type IdentityInput } from "../lead-identity";

const KEY = randomBytes(32).toString("base64");
const env = { LEAD_IDENTITY_KEY: KEY };

const base: IdentityInput = {
  firstName: "Jane",
  lastName: "Doe",
  phone: "+14155556001",
  email: "jane.doe+trip@example.test",
  departureAirportIata: "FRA",
  arrivalAirportIata: "MSP",
  departureDate: "2027-03-01",
  returnDate: "2027-03-15",
  tripType: "ROUND_TRIP",
  cabinClass: "BUSINESS",
  adults: 2,
  children: 1,
  infants: 0,
};
const hash = (over: Partial<IdentityInput> = {}, company = "co-1") => coreRequestHash({ ...base, ...over }, company, env);

describe("the core identity", () => {
  it.each([
    ["a different departure airport", { departureAirportIata: "ORD" }],
    ["a different arrival airport", { arrivalAirportIata: "LHR" }],
    ["a different departure date", { departureDate: "2027-03-02" }],
    ["a different return date", { returnDate: "2027-03-16" }],
    ["a different trip type", { tripType: "ONE_WAY" as const }],
    ["a different cabin", { cabinClass: "FIRST" }],
    ["a different number of adults", { adults: 3 }],
    ["a different number of children", { children: 2 }],
    ["a different number of infants", { infants: 1 }],
    ["a different first name", { firstName: "Janet" }],
    ["a different last name", { lastName: "Roe" }],
    ["a different e-mail", { email: "other@example.test" }],
    ["a different phone", { phone: "+14155556002" }],
  ])("%s is a different identity", (_label, change) => {
    expect(hash(change as Partial<IdentityInput>)).not.toBe(hash());
  });

  it("another company is another identity", () => {
    expect(hash({}, "co-2")).not.toBe(hash());
  });

  it("a different later leg of a multi-city trip is a different identity; the order of the legs matters", () => {
    const legs = [
      { departureAirportIata: "JFK", arrivalAirportIata: "LHR", departureDate: "2027-05-01" },
      { departureAirportIata: "LHR", arrivalAirportIata: "DXB", departureDate: "2027-05-08" },
      { departureAirportIata: "DXB", arrivalAirportIata: "JFK", departureDate: "2027-05-20" },
    ];
    const multi = (segments: typeof legs) => hash({ tripType: "MULTI_CITY", segments, departureAirportIata: undefined, arrivalAirportIata: undefined, departureDate: undefined, returnDate: undefined });
    expect(multi(legs)).toBe(multi(legs.map((l) => ({ ...l }))));
    expect(multi([legs[0], legs[1], { ...legs[2], departureDate: "2027-05-21" }])).not.toBe(multi(legs));
    expect(multi([legs[0], legs[1], { ...legs[2], arrivalAirportIata: "EWR" }])).not.toBe(multi(legs));
    expect(multi([legs[1], legs[0], legs[2]])).not.toBe(multi(legs));
  });

  it("several legs mean multi-city whatever trip type was sent (the same rule the lead is stored with)", () => {
    const segments = [
      { departureAirportIata: "JFK", arrivalAirportIata: "LHR", departureDate: "2027-05-01" },
      { departureAirportIata: "LHR", arrivalAirportIata: "JFK", departureDate: "2027-05-09" },
    ];
    expect(hash({ tripType: "ROUND_TRIP", segments })).toBe(hash({ tripType: "MULTI_CITY", segments }));
  });

  it.each([
    ["notes", {}],
    ["the budget and its currency", {}],
    ["the preferred airline", {}],
    ["date flexibility", {}],
  ])("%s are not part of the identity (the input type has no such field, so they cannot leak in)", (_label, change) => {
    expect(hash(change)).toBe(hash());
    const keys = Object.keys(JSON.parse(canonicalCoreIdentity(base, "co-1")));
    expect(keys).toEqual(["company", "trip", "legs", "back", "cabin", "adults", "children", "infants", "first", "last", "email", "phone"]);
  });

  it("the return date only counts on a round trip", () => {
    expect(hash({ tripType: "ONE_WAY", returnDate: "2027-03-15" })).toBe(hash({ tripType: "ONE_WAY", returnDate: undefined }));
  });
});

describe("normalisation, for comparison only", () => {
  it("names: case, outer and inner white space and Unicode form do not matter; accents do", () => {
    expect(hash({ firstName: "  JANE ", lastName: "  dOe  " })).toBe(hash());
    expect(hash({ firstName: "Jane   Mary", lastName: "Doe" })).toBe(hash({ firstName: "jane mary", lastName: "DOE" }));
    expect(hash({ firstName: "Jos\u00e9" })).toBe(hash({ firstName: "Jose\u0301" })); // precomposed vs combining accent: the same name
    expect(hash({ firstName: "Jos\u00e9" })).not.toBe(hash({ firstName: "Jose" })); // an accent is a different name
    expect(hash({ firstName: "JOS\u00c9" })).toBe(hash({ firstName: "jos\u00e9" }));
  });

  it("e-mail: trimmed and lower-case; dots and +tags are never rewritten", () => {
    expect(hash({ email: "  JANE.DOE+Trip@Example.TEST " })).toBe(hash());
    expect(hash({ email: "janedoe+trip@example.test" })).not.toBe(hash());
    expect(hash({ email: "jane.doe@example.test" })).not.toBe(hash());
  });

  it("phone: every spelling of one number is the same, a different number is not", () => {
    for (const spelling of ["+1 (415) 555-6001", "+1 415 555 6001", "1-415-555-6001", "+14155556001"]) {
      expect(hash({ phone: spelling }), spelling).toBe(hash());
    }
    expect(hash({ phone: "+14155556009" })).not.toBe(hash());
  });

  it("IATA codes: case and spaces do not matter; the code that was sent is used, so two unknown codes never collide", () => {
    expect(hash({ departureAirportIata: " fra ", arrivalAirportIata: "msp" })).toBe(hash());
    expect(hash({ departureAirportIata: "ZZZ" })).not.toBe(hash({ departureAirportIata: "YYY" }));
  });

  it("dates: a full ISO timestamp is the same calendar day; an unreadable value keeps its own identity", () => {
    expect(hash({ departureDate: "2027-03-01T00:00:00.000Z" })).toBe(hash());
    expect(hash({ departureDate: "not a date" })).not.toBe(hash({ departureDate: "also not a date" }));
  });

  it("missing optional fields: no e-mail twice is the same; with and without an e-mail differ", () => {
    expect(hash({ email: undefined })).toBe(hash({ email: "   " }));
    expect(hash({ email: undefined })).not.toBe(hash());
  });

  it("the order the fields were sent in does not matter (a fixed property order is hashed)", () => {
    const reordered = Object.fromEntries(Object.entries(base).reverse()) as IdentityInput;
    expect(coreRequestHash(reordered, "co-1", env)).toBe(hash());
  });
});

describe("the fingerprint", () => {
  beforeEach(() => resetLeadIdentityWarning());

  it("is versioned, keyed and does not contain the details", () => {
    const value = hash()!;
    expect(value).toMatch(/^v1:[0-9a-f]{64}$/);
    for (const detail of ["jane", "doe", "example.test", "4155556001", "FRA", "MSP"]) expect(value.toLowerCase()).not.toContain(detail.toLowerCase());
    expect(coreRequestHash(base, "co-1", { LEAD_IDENTITY_KEY: randomBytes(32).toString("base64") })).not.toBe(value);
  });

  it("without a usable key nothing is computed - never an unkeyed hash - and one fixed line is logged, with no value in it", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(coreRequestHash(base, "co-1", {})).toBeNull();
    expect(coreRequestHash(base, "co-1", { LEAD_IDENTITY_KEY: "short" })).toBeNull();
    expect(coreRequestHash(base, "co-1", { LEAD_IDENTITY_KEY: "not base64 !!!" })).toBeNull();
    expect(coreRequestHash(base, "co-1", { LEAD_IDENTITY_KEY: randomBytes(16).toString("base64") })).toBeNull(); // 16 bytes is too short
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).not.toMatch(/jane|short|base64 !!!/i);
    log.mockRestore();
  });

  it("key states", () => {
    expect(leadIdentityKey({}).state).toBe("missing");
    expect(leadIdentityKey({ LEAD_IDENTITY_KEY: "  " }).state).toBe("missing");
    expect(leadIdentityKey({ LEAD_IDENTITY_KEY: "abc" }).state).toBe("invalid");
    expect(leadIdentityKey({ LEAD_IDENTITY_KEY: KEY }).state).toBe("ok");
  });
});
