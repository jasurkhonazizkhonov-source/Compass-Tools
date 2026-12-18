import { createHmac } from "node:crypto";
import { describe, it, expect, vi, afterEach } from "vitest";
import { buildLeadSubmissionInfoCreate } from "../lead-submission-info";

// What the server learns about a lead-submitting request. The IP and the location come ONLY from the
// request's own trusted path — never from a body field — and a spoofed header cannot become authoritative.

const h = (init: Record<string, string>) => new Headers(init);
afterEach(() => vi.unstubAllEnvs());

describe("buildLeadSubmissionInfoCreate", () => {
  it("behind Cloudflare: records the IPv4 the edge saw, with its approximate location", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    const now = new Date("2026-10-04T12:00:00Z");
    const info = buildLeadSubmissionInfoCreate(
      h({ "cf-connecting-ip": "203.0.113.42", "cf-ipcity": "Los%20Angeles", "cf-ipcountry": "US", "cf-region-code": "CA", "cf-timezone": "America/Los_Angeles" }),
      now
    );
    expect(info).toEqual({
      ipAddress: "203.0.113.42",
      ipVersion: "v4",
      city: "Los Angeles",
      region: "California",
      country: "United States",
      countryCode: "US",
      timeZone: "America/Los_Angeles",
      geoSource: "Cloudflare edge geolocation (approximate)",
      capturedAt: now,
    });
  });

  it("records an IPv6 client in full and labels it v6", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    const info = buildLeadSubmissionInfoCreate(h({ "cf-connecting-ip": "2001:db8:85a3::8a2e:370:7334", "cf-ipcity": "Berlin", "cf-ipcountry": "DE" }))!;
    expect(info.ipAddress).toBe("2001:db8:85a3::8a2e:370:7334");
    expect(info.ipVersion).toBe("v6");
    expect(info.countryCode).toBe("DE");
  });

  it("collapses an IPv4-mapped IPv6 address to plain IPv4", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    expect(buildLeadSubmissionInfoCreate(h({ "cf-connecting-ip": "::ffff:198.51.100.7" }))?.ipAddress).toBe("198.51.100.7");
  });

  it("a client-supplied header cannot override the platform's: cf-connecting-ip wins over a spoofed x-forwarded-for", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    const info = buildLeadSubmissionInfoCreate(h({ "cf-connecting-ip": "203.0.113.42", "x-forwarded-for": "8.8.8.8, 203.0.113.42", forwarded: "for=1.1.1.1" }))!;
    expect(info.ipAddress).toBe("203.0.113.42");
  });

  it("Cloudflare mode never reads the RFC 7239 Forwarded, X-Forwarded-For or X-Real-IP headers (a client can send those directly)", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    expect(buildLeadSubmissionInfoCreate(h({ forwarded: "for=8.8.8.8", "x-forwarded-for": "8.8.4.4", "x-real-ip": "8.8.8.4" }))).toBeUndefined();
  });

  it("with NO trusted proxy nothing is trusted: forged IP and location headers produce no row at all", () => {
    vi.stubEnv("TRUSTED_PROXY", "none");
    expect(buildLeadSubmissionInfoCreate(h({ "x-forwarded-for": "8.8.8.8", "x-real-ip": "8.8.8.8", "cf-connecting-ip": "8.8.8.8", "cf-ipcity": "Atlantis", "cf-ipcountry": "US" }))).toBeUndefined();
  });

  it("a private / loopback / garbage address is never stored as the customer's IP", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    for (const bad of ["10.0.0.5", "192.168.1.9", "127.0.0.1", "::1", "not-an-ip", "999.1.1.1"]) {
      const info = buildLeadSubmissionInfoCreate(h({ "cf-connecting-ip": bad }));
      expect(info?.ipAddress ?? null, bad).toBeNull();
    }
  });

  it("IP unknown but location known: the row carries the location and a null IP (nothing invented)", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    const info = buildLeadSubmissionInfoCreate(h({ "cf-ipcity": "Paris", "cf-ipcountry": "FR" }))!;
    expect(info.ipAddress).toBeNull();
    expect(info.ipVersion).toBeNull();
    expect(info.city).toBe("Paris");
    expect(info.country).toBe("France");
  });

  it("neither IP nor location → no row", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    expect(buildLeadSubmissionInfoCreate(h({}))).toBeUndefined();
  });

  it("cloudflare mode reads only CF-Connecting-IP and attaches no location when the edge sent none (another platform's header is no source for it)", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    const info = buildLeadSubmissionInfoCreate(h({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "8.8.8.8", "x-geo-city": "Atlantis" }))!;
    expect(info.ipAddress).toBe("203.0.113.9");
    expect(info.city).toBeNull();
    expect(info.geoSource).toBeNull();
  });
});

// The authenticated website API (POST /api/v1/website/flight-inquiries) passes serverToServer: the connection is the website's own server,
// so without a VERIFIED signed visitor context there must be no IP and no location - the connection headers are never consulted.
describe("buildLeadSubmissionInfoCreate - serverToServer (authenticated website API)", () => {
  const SECRET = "test-ingest-secret-0123456789-abcdefghij"; // throwaway test value
  const now = new Date("2026-10-04T12:00:00Z");
  const signed = (payload: Record<string, unknown>, secret = SECRET) => {
    const context = Buffer.from(JSON.stringify({ v: 1, ts: Math.floor(now.getTime() / 1000), ...payload })).toString("base64url");
    return { "x-ct-visitor-context": context, "x-ct-visitor-signature": createHmac("sha256", secret).update(context).digest("hex") };
  };
  const connectionHeaders = { "cf-connecting-ip": "198.51.100.20", "cf-ipcity": "Atlantis", "cf-ipcountry": "US" };

  it("never records the connection's own address or location, even behind a trusted proxy that would normally be believed", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    expect(buildLeadSubmissionInfoCreate(h(connectionHeaders), now)?.ipAddress).toBe("198.51.100.20"); // the browser path, unchanged
    expect(buildLeadSubmissionInfoCreate(h(connectionHeaders), now, { serverToServer: true })).toBeUndefined();
  });

  it("keeps the budget currency but still no IP or location", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    const info = buildLeadSubmissionInfoCreate(h(connectionHeaders), now, { serverToServer: true, budgetCurrency: "EUR" })!;
    expect(info).toMatchObject({ ipAddress: null, ipVersion: null, city: null, country: null, geoSource: null, budgetCurrency: "EUR" });
  });

  it("uses a VERIFIED signed visitor context, and only that", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    vi.stubEnv("LEAD_INGEST_SECRET", SECRET);
    const info = buildLeadSubmissionInfoCreate(h({ ...connectionHeaders, ...signed({ ip: "203.0.113.77" }) }), now, { serverToServer: true })!;
    expect(info.ipAddress).toBe("203.0.113.77");
    expect(info.ipAddress).not.toBe("198.51.100.20");
  });

  it("a context that fails verification (wrong secret) yields nothing, never the connection's address", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    vi.stubEnv("LEAD_INGEST_SECRET", SECRET);
    const forged = signed({ ip: "203.0.113.77" }, "another-secret-0123456789-abcdefghijklm");
    expect(buildLeadSubmissionInfoCreate(h({ ...connectionHeaders, ...forged }), now, { serverToServer: true })).toBeUndefined();
  });
});
