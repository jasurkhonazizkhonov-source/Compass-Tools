import { describe, expect, it } from "vitest";
import { cleanSearchParams, pickOne, resolvePage } from "../query-params";
import { parseStatusListParam } from "../status-filter";

describe("values from the address bar", () => {
  it("removes null bytes, which the database refuses, and keeps everything else", () => {
    expect(cleanSearchParams({ q: "a\u0000b%_", many: ["\u0000", "x"], none: undefined })).toEqual({ q: "ab%_", many: ["", "x"], none: undefined });
  });

  it("reads a page number only when it is a small positive whole number", () => {
    expect(["1", "7", "1000000"].map(resolvePage)).toEqual([1, 7, 1_000_000]);
    for (const bad of [undefined, "", "0", "-1", "2.5", "-1e308", "1e308", "9".repeat(40), "1000001", "abc", "NaN", ["2"], {}]) expect(resolvePage(bad), String(bad)).toBe(1);
  });

  it("keeps a filter value only when it is one of the choices", () => {
    const Status = { NEW: "NEW", WON: "WON" } as const;
    expect(pickOne("WON", Status)).toBe("WON");
    expect(pickOne("asc", ["asc", "desc"] as const)).toBe("asc");
    for (const bad of [undefined, "", "won", '{"not":""}', "toString", "__proto__", ["WON"]]) expect(pickOne(bad, Status), String(bad)).toBeUndefined();
  });

  it("drops unknown statuses from a comma-separated list", () => {
    const allowed = ["SENT", "SIGNED"] as const;
    expect(parseStatusListParam("SENT,bogus,SIGNED,", allowed)).toEqual(["SENT", "SIGNED"]);
    expect(parseStatusListParam('{"not":""}', allowed)).toBeUndefined();
    expect(parseStatusListParam(undefined, allowed)).toBeUndefined();
  });
});
