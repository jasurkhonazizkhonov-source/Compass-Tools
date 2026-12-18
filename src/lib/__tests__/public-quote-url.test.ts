import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// The address given to a customer for one quote. Default: the CRM's own /quote/<token> (old links keep working either way). PUBLIC_QUOTE_BASE_URL may move only the
// prefix (the approved one is https://businessflights.travel/quote, singular, the same /quote/<token> path as the CRM) once routing exists; the token is never changed, and an unusable value falls back, never to a broken link.

const KEYS = ["APP_BASE_URL", "PUBLIC_QUOTE_BASE_URL"] as const;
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

describe("buildQuoteOpenPixelUrl", () => {
  it("is on the CRM's own origin by default and on the public quote origin when one is configured, with the token unchanged", async () => {
    const { buildQuoteOpenPixelUrl } = await import("../company-config");
    expect(buildQuoteOpenPixelUrl("tok123")).toBe("https://crm.example.test/api/track/quote-open/tok123");
    process.env.PUBLIC_QUOTE_BASE_URL = "https://businessflights.travel/quote";
    vi.resetModules();
    const again = await import("../company-config");
    expect(again.buildQuoteOpenPixelUrl("A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6")).toBe("https://businessflights.travel/api/track/quote-open/A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6");
  });

  it("falls back to the CRM's origin when the configured address is unusable, never to a plain-http or credentialed address", async () => {
    process.env.PUBLIC_QUOTE_BASE_URL = "https://user:pw@businessflights.travel/quote";
    const { buildQuoteOpenPixelUrl } = await import("../company-config");
    expect(buildQuoteOpenPixelUrl("tok")).toBe("https://crm.example.test/api/track/quote-open/tok");
  });
});

describe("buildPublicQuoteUrl", () => {
  it("defaults to the CRM's own /quote/<token> address", async () => {
    const { buildPublicQuoteUrl } = await import("../company-config");
    expect(buildPublicQuoteUrl("tok123")).toBe("https://crm.example.test/quote/tok123");
  });

  it("uses the configured prefix and leaves the token exactly as it was", async () => {
    process.env.PUBLIC_QUOTE_BASE_URL = "https://businessflights.travel/quote/";
    const { buildPublicQuoteUrl } = await import("../company-config");
    expect(buildPublicQuoteUrl("abcDEF-123_xyz")).toBe("https://businessflights.travel/quote/abcDEF-123_xyz");
  });

  it("builds exactly https://businessflights.travel/quote/<token> for a real-length token, with or without a trailing slash", async () => {
    const token = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6";
    for (const setting of ["https://businessflights.travel/quote", "https://businessflights.travel/quote/"]) {
      process.env.PUBLIC_QUOTE_BASE_URL = setting;
      vi.resetModules();
      const { buildPublicQuoteUrl } = await import("../company-config");
      expect(buildPublicQuoteUrl(token)).toBe(`https://businessflights.travel/quote/${token}`);
    }
    expect(console.error).not.toHaveBeenCalled();
  });

  it("never produces the obsolete forms: not the plural /quotes path and not the CRM host once the approved address is set", async () => {
    process.env.PUBLIC_QUOTE_BASE_URL = "https://businessflights.travel/quote";
    const { buildPublicQuoteUrl } = await import("../company-config");
    const url = buildPublicQuoteUrl("A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6");
    expect(url).toBe("https://businessflights.travel/quote/A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6");
    expect(url).not.toContain("compass-tools.com");
    expect(url).not.toContain("/quotes/");
    expect(url.startsWith("https://")).toBe(true);
  });

  it("an http:// address is refused in production (a customer link is always https) and falls back, never to a plain-http link", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.PUBLIC_QUOTE_BASE_URL = "http://businessflights.travel/quote";
    process.env.APP_BASE_URL = "https://crm.example.test";
    vi.resetModules();
    const { buildPublicQuoteUrl } = await import("../company-config");
    expect(buildPublicQuoteUrl("tok")).toBe("https://crm.example.test/quote/tok");
    vi.unstubAllEnvs();
  });

  it("never lets a token break out of its path segment", async () => {
    const { buildPublicQuoteUrl } = await import("../company-config");
    expect(buildPublicQuoteUrl("a/b?c#d")).toBe("https://crm.example.test/quote/a%2Fb%3Fc%23d");
  });

  it.each([
    ["javascript:alert(1)"],
    ["https://user:pw@businessflights.travel/quotes"],
    ["https://businessflights.travel/quote?x=1"],
    ["https://businessflights.travel/quote#frag"],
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

// Every place that hands a customer a quote link must use the one builder; nothing else may assemble a link from a host name. (The pages' own redirects and the View Deal
// button use paths relative to the host that served the page, which is exactly what keeps the customer on the address they were given.)
describe("quote link call sites", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const SRC = path.resolve(__dirname, "..", "..");
  const read = (...p: string[]) => fs.readFileSync(path.join(SRC, ...p), "utf8");
  it.each([
    ["the e-mailed quote", "server/actions/quotes.ts"],
    ["the cancellation e-mail", "server/actions/cancellation.ts"],
    ["Copy Quote Link on the quote page", "app/(crm)/quotes/[id]/page.tsx"],
  ])("%s uses buildPublicQuoteUrl", (_name, file) => {
    expect(read(file)).toMatch(/buildPublicQuoteUrl\(quote\.secureToken\)/);
  });

  it("no file builds an absolute /quote/<token> address from a host name by hand", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (!["__tests__", "__integration__", "generated", "node_modules"].includes(entry.name)) walk(full); }
        else if (/.(ts|tsx)$/.test(entry.name) && !/.test./.test(entry.name)) files.push(full);
      }
    };
    walk(SRC);
    const offenders = files.filter((f) => /\$\{[^}]*(baseUrl|BaseUrl|APP_BASE_URL|resolveBaseUrl\(\))[^}]*\}\/quote\//.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
  });

  it("the e-mail's opened-pixel is built by the central builder, on the same origin as the quote link", () => {
    const source = read("server/actions/quotes.ts");
    expect(source).toMatch(/buildQuoteOpenPixelUrl\(quote\.secureToken\)/);
    expect(source).not.toMatch(/api\/track\/quote-open/); // no second, hand-written pixel address
  });
});
