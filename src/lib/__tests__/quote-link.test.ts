import { describe, it, expect, vi } from "vitest";
import { DEFAULT_QUOTE_LINK_TTL_DAYS, MAX_QUOTE_LINK_TTL_DAYS, MIN_QUOTE_LINK_TTL_DAYS, activeQuoteLinkWhere, isPlausibleQuoteToken, quoteLinkExpiry, quoteLinkExpiryState, quoteLinkTtlDays, staffQuoteLinkNote } from "../quote-link";
import { formatExactDateTimeWithZone } from "../relative-time";

const DAY = 86_400_000;

describe("quote link rules", () => {
  it("lasts 20 days unless configured; 0 switches expiry off; nonsense falls back to the default", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const raw of [undefined, "", "  ", "abc", "-1", "1.5", "99999", "4000", "366", "14", "7", "1", "0x10", "20 days"]) expect(quoteLinkTtlDays(raw), String(raw)).toBe(DEFAULT_QUOTE_LINK_TTL_DAYS);
    expect(DEFAULT_QUOTE_LINK_TTL_DAYS).toBe(20);
    expect(quoteLinkTtlDays(" 90 ")).toBe(90);
    expect(quoteLinkTtlDays("0")).toBe(0);
  });
  it("the supported range is 15 to 365 days, so no supported setting expires a link before the 15 days the customer's expired page states", () => {
    expect([MIN_QUOTE_LINK_TTL_DAYS, MAX_QUOTE_LINK_TTL_DAYS]).toEqual([15, 365]);
    expect(quoteLinkTtlDays("15")).toBe(15);
    expect(quoteLinkTtlDays("365")).toBe(365);
    expect(DEFAULT_QUOTE_LINK_TTL_DAYS).toBeGreaterThanOrEqual(MIN_QUOTE_LINK_TTL_DAYS);
  });
  it("an unsupported setting is logged once (never silently), and the log never repeats the whole value", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    warn.mockClear();
    quoteLinkTtlDays("3-unique-setting-for-this-test-aaaaaaaaaaaaaaaaaaaaa");
    quoteLinkTtlDays("3-unique-setting-for-this-test-aaaaaaaaaaaaaaaaaaaaa");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("not supported");
    expect(String(warn.mock.calls[0][0]).length).toBeLessThan(260);
  });
  it("the 15-day and 20-day boundaries: a link sent now is valid one millisecond before day 20 and expired at the instant of day 20 (the default), and still valid on day 15", () => {
    const sent = new Date("2027-03-01T12:00:00Z");
    const expiresAt = quoteLinkExpiry(sent)!;
    expect(expiresAt.getTime() - sent.getTime()).toBe(20 * DAY);
    expect(quoteLinkExpiryState(expiresAt, new Date(sent.getTime() + 15 * DAY))).toMatchObject({ kind: "active", daysLeft: 5 });
    expect(quoteLinkExpiryState(expiresAt, new Date(expiresAt.getTime() - 1))).toMatchObject({ kind: "active", daysLeft: 1 });
    expect(quoteLinkExpiryState(expiresAt, expiresAt).kind).toBe("expired");
    expect(quoteLinkExpiryState(expiresAt, new Date(expiresAt.getTime() + 1)).kind).toBe("expired");
  });
  it("the expiry is an instant, not a local date: 20 days is exactly 480 hours even across the March and November daylight-saving changes", () => {
    for (const sent of ["2027-03-01T12:00:00Z", "2027-10-25T12:00:00Z", "2027-03-13T09:30:00Z"]) {
      const at = new Date(sent);
      expect(quoteLinkExpiry(at, 20)!.getTime() - at.getTime(), sent).toBe(480 * 3_600_000);
    }
  });
  it("shows staff the exact expiry with the business time zone's own abbreviation (PST before the March change, PDT after, both around the same instant arithmetic)", () => {
    expect(formatExactDateTimeWithZone(new Date("2027-03-01T20:00:00Z"))).toBe("Mar 1, 2027, 12:00 PM PST");
    expect(formatExactDateTimeWithZone(new Date("2027-03-21T19:00:00Z"))).toBe("Mar 21, 2027, 12:00 PM PDT");
    expect(formatExactDateTimeWithZone(null)).toBe("—");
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
