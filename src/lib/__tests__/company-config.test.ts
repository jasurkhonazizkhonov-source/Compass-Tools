import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Dedicated coverage for resolveBaseUrl() itself (previously only exercised indirectly via gmail-oauth-config.test.ts). The origin it resolves is
// the one Google Identity Services checks against the OAuth client's Authorized JavaScript origins (a real "Error 400: origin_mismatch" report was a
// registration gap in Google Cloud Console, never something this function could fix). See docs/DEPLOYMENT.md §2a.

// NODE_ENV is intentionally excluded — @types/node marks it readonly, and
// none of these tests exercise resolveBaseUrl()'s production-only warning
// branch (matches the same convention already established in
// gmail-oauth-config.test.ts).
const ENV_KEYS = ["APP_BASE_URL"] as const;
let savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("resolveBaseUrl", () => {
  it("uses the explicitly configured APP_BASE_URL", async () => {
    process.env.APP_BASE_URL = "https://crm.example.com";
    const { resolveBaseUrl } = await import("../company-config");
    expect(resolveBaseUrl()).toBe("https://crm.example.com");
  });

  it("ignores platform-injected deployment URL variables: only APP_BASE_URL (or the localhost fallback) is ever used", async () => {
    vi.stubEnv("DEPLOYMENT_URL", "should-not-be-used.example.net");
    const { resolveBaseUrl } = await import("../company-config");
    expect(resolveBaseUrl()).toBe("http://localhost:3000");
    vi.unstubAllEnvs();
  });

  it("strips a trailing slash from APP_BASE_URL so a base-URL value never accidentally contains a path", async () => {
    process.env.APP_BASE_URL = "https://crm.example.com/";
    const { resolveBaseUrl } = await import("../company-config");
    expect(resolveBaseUrl()).toBe("https://crm.example.com");
    expect(resolveBaseUrl()).not.toContain("/login");
  });

  it("trims and strips a trailing slash from APP_BASE_URL together", async () => {
    process.env.APP_BASE_URL = "  https://crm.example.com/  ";
    const { resolveBaseUrl } = await import("../company-config");
    expect(resolveBaseUrl()).toBe("https://crm.example.com");
  });

  it("never returns a value containing a path like /login", async () => {
    process.env.APP_BASE_URL = "https://crm.example.com";
    const { resolveBaseUrl } = await import("../company-config");
    const result = resolveBaseUrl();
    expect(result).not.toContain("/login");
    expect(result.startsWith("https://")).toBe(true);
  });
});

// Real diagnosability gap found and fixed: a production APP_BASE_URL that is "http://localhost:3000" (copying this repo's own .env into the
// production environment) used to be accepted in complete silence. That single value is what getGmailRedirectUri() builds Gmail's OAuth
// redirect_uri from, so it breaks "Connect Gmail" while leaving no trace anywhere. NODE_ENV is readonly per @types/node (see this file's own note
// above), hence vi.stubEnv.
describe("resolveBaseUrl — production misconfiguration warning", () => {
  it("warns when APP_BASE_URL is a localhost value in production, instead of silently accepting it", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.APP_BASE_URL = "http://localhost:3000";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const { resolveBaseUrl } = await import("../company-config");
    expect(resolveBaseUrl()).toBe("http://localhost:3000");

    const warned = warnSpy.mock.calls.flat().join(" ");
    expect(warned).toContain("APP_BASE_URL");
    expect(warned).toContain("https://");
    warnSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it("warns for any non-https production APP_BASE_URL, not just localhost", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.APP_BASE_URL = "http://crm.example.com";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const { resolveBaseUrl } = await import("../company-config");
    resolveBaseUrl();

    expect(warnSpy.mock.calls.flat().join(" ")).toContain("APP_BASE_URL");
    warnSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it("in production a public host configured with http:// is used as https:// everywhere (links, OAuth redirect, canonical), and the operator is told", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.APP_BASE_URL = "http://compass-tools.com/";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { resolveBaseUrl, absoluteUrl } = await import("../company-config");
    expect(resolveBaseUrl()).toBe("https://compass-tools.com");
    expect(absoluteUrl("/api/auth/gmail/callback")).toBe("https://compass-tools.com/api/auth/gmail/callback");
    expect(warnSpy.mock.calls.flat().join(" ")).toContain("APP_BASE_URL");
    warnSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it("a loopback address may stay on http (a local production build or smoke test) - and only a loopback address", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { resolveBaseUrl } = await import("../company-config");
    for (const local of ["http://localhost:3001", "http://127.0.0.1:3000", "http://[::1]:3000", "http://crm.localhost:3000"]) {
      process.env.APP_BASE_URL = local;
      expect(resolveBaseUrl(), local).toBe(local);
    }
    for (const lookalike of ["http://localhost.example.com", "http://127.0.0.1.example.com", "http://notlocalhost.com"]) {
      process.env.APP_BASE_URL = lookalike;
      expect(resolveBaseUrl(), lookalike).toBe(lookalike.replace("http://", "https://"));
    }
    warnSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it("stays silent for a correctly configured https production APP_BASE_URL", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.APP_BASE_URL = "https://www.compass-tools.com";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const { resolveBaseUrl } = await import("../company-config");
    expect(resolveBaseUrl()).toBe("https://www.compass-tools.com");

    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
    vi.unstubAllEnvs();
  });
});
