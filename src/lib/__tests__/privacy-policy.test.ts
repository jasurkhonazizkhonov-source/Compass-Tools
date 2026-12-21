import { describe, it, expect } from "vitest";
import { companyPrivacyPolicyUrl } from "../privacy-policy";

const POLICY = "https://www.businessflights.travel/privacy-policy";

describe("companyPrivacyPolicyUrl", () => {
  it.each([
    ["https://www.businessflights.travel"],
    ["https://www.businessflights.travel/"],
    ["http://businessflights.travel"],
    ["www.businessflights.travel"],
    ["BusinessFlights.Travel"],
  ])("recognises the company website %s", (website) => {
    expect(companyPrivacyPolicyUrl({ name: "Anything", website })).toBe(POLICY);
  });

  it("recognises the company by name only when its website has not been filled in", () => {
    expect(companyPrivacyPolicyUrl({ name: " Business Flights Travel ", website: null })).toBe(POLICY);
    expect(companyPrivacyPolicyUrl({ name: "Business Flights Travel", website: "https://other.example.test" })).toBeNull();
  });

  it("never gives another company this policy, including look-alike hosts", () => {
    for (const website of ["https://businessflights.travel.evil.example", "https://notbusinessflights.travel", "https://example.test/businessflights.travel", "not a url at all"]) {
      expect(companyPrivacyPolicyUrl({ name: "Other Co", website }), website).toBeNull();
    }
    expect(companyPrivacyPolicyUrl({ name: null, website: null })).toBeNull();
  });
});
