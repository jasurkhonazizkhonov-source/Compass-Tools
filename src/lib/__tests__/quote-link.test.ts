import { describe, it, expect } from "vitest";
import { DEFAULT_QUOTE_LINK_TTL_DAYS, activeQuoteLinkWhere, isPlausibleQuoteToken, quoteLinkExpiry, quoteLinkTtlDays } from "../quote-link";

describe("quote link rules", () => {
  it("lasts 30 days unless configured; 0 switches expiry off; nonsense falls back to the default", () => {
    for (const raw of [undefined, "", "  ", "abc", "-1", "1.5", "99999", "4000"]) expect(quoteLinkTtlDays(raw), String(raw)).toBe(DEFAULT_QUOTE_LINK_TTL_DAYS);
    expect(quoteLinkTtlDays("7")).toBe(7);
    expect(quoteLinkTtlDays(" 90 ")).toBe(90);
    expect(quoteLinkTtlDays("0")).toBe(0);
  });
  it("computes the expiry from the moment of sending", () => {
    const now = new Date("2027-03-01T12:00:00Z");
    expect(quoteLinkExpiry(now, 30)?.toISOString()).toBe("2027-03-31T12:00:00.000Z");
    expect(quoteLinkExpiry(now, 0)).toBeNull();
  });
  it("accepts only the characters a token can have", () => {
    expect(isPlausibleQuoteToken("V1StGXR8_Z5jdHi6B-myT1StGXR8_Z5j")).toBe(true);
    for (const bad of ["", "a b", "a/b", "a.b", "a%00", "x".repeat(129), 5, null, { not: "" }]) expect(isPlausibleQuoteToken(bad), String(bad)).toBe(false);
  });
  it("matches a token only while it is unexpired or was never stamped", () => {
    const now = new Date("2027-03-01T12:00:00Z");
    expect(activeQuoteLinkWhere("t", now)).toEqual({ secureToken: "t", OR: [{ linkExpiresAt: null }, { linkExpiresAt: { gt: now } }] });
  });
});
