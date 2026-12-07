import { describe, it, expect } from "vitest";
import { formatShortTimestamp } from "../datetime-format";

// The times below are UTC instants; the list shows them in the CRM's business time zone (America/Los_Angeles), whatever zone the test machine is in.
describe("formatShortTimestamp — shared Bookings/Quotes list timestamp formatter", () => {
  it("renders month abbreviation, day, hour:minute, AM/PM — no seconds, no year", () => {
    expect(formatShortTimestamp(new Date("2026-08-17T20:24:09Z"))).toBe("Aug 17, 1:24 PM"); // PDT, UTC-7
  });

  it("pads no leading zero on the hour and uses AM for morning times", () => {
    expect(formatShortTimestamp(new Date("2026-01-05T17:05:00Z"))).toBe("Jan 5, 9:05 AM"); // PST, UTC-8
  });

  it("renders midnight as 12:00 AM and noon as 12:00 PM", () => {
    expect(formatShortTimestamp(new Date("2026-03-01T08:00:00Z"))).toBe("Mar 1, 12:00 AM");
    expect(formatShortTimestamp(new Date("2026-03-01T20:00:00Z"))).toBe("Mar 1, 12:00 PM");
  });

  it("is not the server's local time: the same instant reads differently from its UTC clock", () => {
    expect(formatShortTimestamp(new Date("2026-12-03T07:30:00Z"))).toBe("Dec 2, 11:30 PM");
  });

  it("never includes a year, a non-breaking space or relative-time wording", () => {
    const result = formatShortTimestamp(new Date("2026-08-17T20:24:00Z"));
    expect(result).not.toMatch(/2026/);
    expect(result).not.toMatch(/ago|minute|hour|day| | /i);
  });
});
