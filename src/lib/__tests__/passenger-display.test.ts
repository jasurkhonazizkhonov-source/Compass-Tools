import { describe, it, expect } from "vitest";
import { formatBirthDate, genderAsProvided, NOT_PROVIDED } from "@/lib/passenger-display";

describe("formatBirthDate", () => {
  it("writes a stored date-only value as it is, whatever the server's time zone", () => {
    expect(formatBirthDate(new Date("1975-05-02T00:00:00.000Z"))).toBe("May 2, 1975");
    expect(formatBirthDate("1975-05-02")).toBe("May 2, 1975");
    // 1 January must not become 31 December, and day and month are never swapped
    expect(formatBirthDate(new Date("2000-01-01T00:00:00.000Z"))).toBe("January 1, 2000");
    expect(formatBirthDate("2000-12-11")).toBe("December 11, 2000");
  });

  it("handles leap days and old dates", () => {
    expect(formatBirthDate("2000-02-29")).toBe("February 29, 2000");
    expect(formatBirthDate("1923-07-04")).toBe("July 4, 1923");
  });

  it("gives null for anything that is not a real date", () => {
    for (const bad of [null, undefined, "", "02/05/1975", "1975-02-30", "1975-13-01", "not a date", new Date("x")]) expect(formatBirthDate(bad as never)).toBeNull();
  });
});

describe("genderAsProvided", () => {
  it("shows the choice the traveller made, never a guess", () => {
    expect(genderAsProvided("MALE")).toBe("Male");
    expect(genderAsProvided("FEMALE")).toBe("Female");
    expect(genderAsProvided("OTHER")).toBe("Other / Prefer not to say");
    expect(genderAsProvided("X")).toBe("X");
    expect(genderAsProvided("constructor")).toBe("constructor");
    for (const missing of [null, undefined, "", "  "]) expect(genderAsProvided(missing)).toBe(NOT_PROVIDED);
  });
});
