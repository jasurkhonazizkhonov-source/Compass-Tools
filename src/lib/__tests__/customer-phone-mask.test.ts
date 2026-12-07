import { describe, it, expect } from "vitest";
import { maskCustomerPhone } from "../customer-phone-mask";

describe("maskCustomerPhone", () => {
  it("keeps only the last four digits and the shape of the number", () => {
    expect(maskCustomerPhone("+12125550100")).toBe("+•••••••0100");
    expect(maskCustomerPhone("+1 (212) 555-0100")).toBe("+• (•••) •••-0100");
  });
  it("never reveals a short number, and nothing for an empty one", () => {
    expect(maskCustomerPhone("1234")).toBe("••••");
    expect(maskCustomerPhone("123")).toBe("•••");
    expect(maskCustomerPhone("abc")).toBe("••••");
    expect(maskCustomerPhone("")).toBe("");
    expect(maskCustomerPhone("   ")).toBe("");
    expect(maskCustomerPhone(null)).toBe("");
    expect(maskCustomerPhone(undefined)).toBe("");
  });
  it("hides every digit before the last four, whatever the formatting", () => {
    for (const phone of ["+442071838750", "020 7183 8750", "+49 30 901820", "(415) 325-8565"]) {
      const masked = maskCustomerPhone(phone);
      const digits = phone.replace(/\D/g, "");
      expect(masked.replace(/\D/g, "")).toBe(digits.slice(-4));
      expect(masked.length).toBe(phone.length);
    }
  });
});
