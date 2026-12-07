import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// The address given to a customer for one quote. Default: the CRM's own /quote/<token> (old links keep working either way). PUBLIC_QUOTE_BASE_URL may move only the
// prefix (for example https://businessflights.travel/quotes) once routing exists; the token is never changed, and an unusable value falls back, never to a broken link.

const KEYS = ["APP_BASE_URL", "VERCEL_PROJECT_PRODUCTION_URL", "VERCEL_URL", "PUBLIC_QUOTE_BASE_URL"] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  process.env.APP_BASE_URL = "https://crm.example.test";
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

describe("buildPublicQuoteUrl", () => {
  it("defaults to the CRM's own /quote/<token> address", async () => {
    const { buildPublicQuoteUrl } = await import("../company-config");
    expect(buildPublicQuoteUrl("tok123")).toBe("https://crm.example.test/quote/tok123");
  });

  it("uses the configured prefix and leaves the token exactly as it was", async () => {
    process.env.PUBLIC_QUOTE_BASE_URL = "https://businessflights.travel/quotes/";
    const { buildPublicQuoteUrl } = await import("../company-config");
    expect(buildPublicQuoteUrl("abcDEF-123_xyz")).toBe("https://businessflights.travel/quotes/abcDEF-123_xyz");
  });

  it("builds exactly https://businessflights.travel/quotes/<token> for a real-length token, with or without a trailing slash", async () => {
    const token = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6";
    for (const setting of ["https://businessflights.travel/quotes", "https://businessflights.travel/quotes/"]) {
      process.env.PUBLIC_QUOTE_BASE_URL = setting;
      vi.resetModules();
      const { buildPublicQuoteUrl } = await import("../company-config");
      expect(buildPublicQuoteUrl(token)).toBe(`https://businessflights.travel/quotes/${token}`);
    }
    expect(console.error).not.toHaveBeenCalled();
  });

  it("never lets a token break out of its path segment", async () => {
    const { buildPublicQuoteUrl } = await import("../company-config");
    expect(buildPublicQuoteUrl("a/b?c#d")).toBe("https://crm.example.test/quote/a%2Fb%3Fc%23d");
  });

  it.each([
    ["javascript:alert(1)"],
    ["https://user:pw@businessflights.travel/quotes"],
    ["https://businessflights.travel/quotes?x=1"],
    ["https://businessflights.travel/quotes#frag"],
    ["not a url"],
  ])("ignores an unusable setting (%s) and falls back to the CRM's own address", async (bad) => {
    process.env.PUBLIC_QUOTE_BASE_URL = bad;
    const { buildPublicQuoteUrl } = await import("../company-config");
    expect(buildPublicQuoteUrl("tok")).toBe("https://crm.example.test/quote/tok");
    expect(console.error).toHaveBeenCalled();
  });

  it("an unset or blank setting is the default and says nothing", async () => {
    process.env.PUBLIC_QUOTE_BASE_URL = "   ";
    const { buildPublicQuoteUrl } = await import("../company-config");
    expect(buildPublicQuoteUrl("tok")).toBe("https://crm.example.test/quote/tok");
    expect(console.error).not.toHaveBeenCalled();
  });
});
