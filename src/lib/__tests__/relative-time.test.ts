import { describe, it, expect } from "vitest";
import { formatCrmDateTime, formatExactDateTime, formatRelativeUpdated, RELATIVE_WINDOW_MS } from "../relative-time";

const NOW = new Date("2026-12-06T20:00:00Z"); // 12:00 PM in the CRM's zone (PST)
const S = 1000;
const M = 60 * S;
const H = 60 * M;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe("formatCrmDateTime: relative for the first 23 hours, then the exact date", () => {
  it.each([
    [0, "Just now"],
    [59 * S, "Just now"],
    [60 * S, "1 minute ago"],
    [15 * M, "15 minutes ago"],
    [59 * M, "59 minutes ago"],
    [60 * M, "1 hour ago"],
    [2 * H, "2 hours ago"],
    [22 * H + 59 * M, "22 hours ago"],
    [23 * H, "23 hours ago"],
  ])("%d ms ago reads %s", (elapsed, expected) => {
    expect(formatCrmDateTime(ago(elapsed), { now: NOW })).toBe(expected);
  });

  it("the boundary: exactly 23 hours is still relative, one second more is the exact date", () => {
    expect(RELATIVE_WINDOW_MS).toBe(23 * H);
    expect(formatCrmDateTime(ago(23 * H), { now: NOW })).toBe("23 hours ago");
    expect(formatCrmDateTime(ago(23 * H + S), { now: NOW })).toBe("Dec 5, 2026, 12:59 PM"); // 12:00 PM PST on Dec 6 minus 23h01s
  });

  it.each([
    [24 * H, "Dec 5, 2026, 12:00 PM"],
    [7 * 24 * H, "Nov 29, 2026, 12:00 PM"],
    [21 * 24 * H, "Nov 15, 2026, 12:00 PM"],
    [60 * 24 * H, "Oct 7, 2026, 1:00 PM"], // daylight saving ended on Nov 1: same UTC clock time, different wall clock
  ])("%d ms ago is never 'days', 'weeks' or 'months': %s", (elapsed, expected) => {
    const text = formatCrmDateTime(ago(elapsed), { now: NOW });
    expect(text).toBe(expected);
    expect(text).not.toMatch(/ago|yesterday|week|month|day /i);
  });

  it("shows the CRM's time zone, not the server's: a UTC instant is converted, with daylight saving", () => {
    expect(formatExactDateTime(new Date("2026-12-02T18:53:00Z"))).toBe("Dec 2, 2026, 10:53 AM"); // PST, UTC-8
    expect(formatExactDateTime(new Date("2026-07-02T17:53:00Z"))).toBe("Jul 2, 2026, 10:53 AM"); // PDT, UTC-7
    expect(formatExactDateTime(new Date("2026-12-03T07:30:00Z"))).toBe("Dec 2, 2026, 11:30 PM"); // the evening before, in UTC it is already the next day
  });

  it("writes midnight and noon in 12-hour form, without 'at' or non-breaking spaces", () => {
    const text = formatExactDateTime(new Date("2026-12-02T08:00:00Z"));
    expect(text).toBe("Dec 2, 2026, 12:00 AM");
    expect(text).not.toMatch(/ | |\bat\b/);
    expect(formatExactDateTime(new Date("2026-12-02T20:00:00Z"))).toBe("Dec 2, 2026, 12:00 PM");
  });

  it("a timestamp a little ahead of now (clock skew) reads Just now; one clearly in the future is exact", () => {
    expect(formatCrmDateTime(new Date(NOW.getTime() + 2 * M), { now: NOW })).toBe("Just now");
    expect(formatCrmDateTime(new Date(NOW.getTime() + 30 * M), { now: NOW })).toBe("Dec 6, 2026, 12:30 PM");
  });

  it("missing or invalid values use the fallback, and accept text and numbers", () => {
    expect(formatCrmDateTime(null, { now: NOW })).toBe("—");
    expect(formatCrmDateTime(undefined, { now: NOW, fallback: "Never" })).toBe("Never");
    expect(formatCrmDateTime("not a date", { now: NOW })).toBe("—");
    expect(formatCrmDateTime(new Date("invalid"), { now: NOW, fallback: "n/a" })).toBe("n/a");
    expect(formatCrmDateTime(ago(2 * H).toISOString(), { now: NOW })).toBe("2 hours ago");
    expect(formatCrmDateTime(ago(2 * H).getTime(), { now: NOW })).toBe("2 hours ago");
  });

  it("never changes the value it is given", () => {
    const d = ago(3 * 24 * H);
    const before = d.getTime();
    formatCrmDateTime(d, { now: NOW });
    expect(d.getTime()).toBe(before);
  });

  it("formatRelativeUpdated (the Leads and Contacts name) follows the same rule", () => {
    expect(formatRelativeUpdated(ago(2 * H), NOW)).toBe("2 hours ago");
    expect(formatRelativeUpdated(ago(3 * 24 * H), NOW)).toBe("Dec 3, 2026, 12:00 PM");
  });
});
