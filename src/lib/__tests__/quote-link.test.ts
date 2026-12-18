import { describe, it, expect } from "vitest";
import { DEFAULT_QUOTE_LINK_TTL_DAYS, activeQuoteLinkWhere, isPlausibleQuoteToken, quoteLinkExpiry, quoteLinkExpiryState, quoteLinkTtlDays, staffQuoteLinkNote } from "../quote-link";

describe("quote link rules", () => {
  it("lasts 20 days unless configured; 0 switches expiry off; nonsense falls back to the default", () => {
    for (const raw of [undefined, "", "  ", "abc", "-1", "1.5", "99999", "4000"]) expect(quoteLinkTtlDays(raw), String(raw)).toBe(DEFAULT_QUOTE_LINK_TTL_DAYS);
    expect(DEFAULT_QUOTE_LINK_TTL_DAYS).toBe(20);
    expect(quoteLinkTtlDays("7")).toBe(7);
    expect(quoteLinkTtlDays(" 90 ")).toBe(90);
    expect(quoteLinkTtlDays("0")).toBe(0);
  });
  it("computes the expiry from the moment of sending", () => {
    const now = new Date("2027-03-01T12:00:00Z");
    expect(quoteLinkExpiry(now, 30)?.toISOString()).toBe("2027-03-31T12:00:00.000Z");
    expect(quoteLinkExpiry(now, 0)).toBeNull();
  });
  it("a link sent now expires exactly 20 days later by default", () => {
    const now = new Date("2027-03-01T12:00:00Z");
    expect(quoteLinkExpiry(now)?.toISOString()).toBe("2027-03-21T12:00:00.000Z");
  });
  it("tells staff whether a link is unstamped, valid (with whole days left) or expired", () => {
    const now = new Date("2027-03-01T12:00:00Z");
    expect(quoteLinkExpiryState(null, now)).toEqual({ kind: "none" });
    expect(quoteLinkExpiryState(new Date("2027-03-01T12:00:00Z"), now).kind).toBe("expired"); // the very moment of expiry is expired (the lookup uses "greater than now")
    expect(quoteLinkExpiryState(new Date("2027-03-01T12:00:01Z"), now)).toMatchObject({ kind: "active", daysLeft: 1 });
    expect(quoteLinkExpiryState(new Date("2027-03-21T12:00:00Z"), now)).toMatchObject({ kind: "active", daysLeft: 20 });
  });
  it("the staff note names the date, warns in the last 3 days and when expired, and says plainly when nothing was sent or no expiry exists", () => {
    const now = new Date("2027-03-01T12:00:00Z");
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    expect(staffQuoteLinkNote("DRAFT", null, fmt, now).text).toMatch(/not sent yet/);
    expect(staffQuoteLinkNote("SENT", null, fmt, now).text).toMatch(/no expiry is recorded/);
    expect(staffQuoteLinkNote("SENT", new Date("2027-03-21T12:00:00Z"), fmt, now)).toEqual({ text: "Customer link: valid until 2027-03-21 (20 days left).", tone: "normal" });
    expect(staffQuoteLinkNote("SENT", new Date("2027-03-04T12:00:00Z"), fmt, now)).toMatchObject({ tone: "warning" });
    expect(staffQuoteLinkNote("READ", new Date("2027-03-02T12:00:00Z"), fmt, now).text).toMatch(/1 day left/);
    expect(staffQuoteLinkNote("SENT", new Date("2027-02-20T12:00:00Z"), fmt, now)).toMatchObject({ tone: "warning", text: expect.stringMatching(/expired on 2027-02-20.*Resend the quote/) });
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
