import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { alternateHost, canonicalHostRedirects, CANONICAL_HOST_PATHS, assetPrefixRewrites, resolveAssetPrefix, serverActionAllowedOrigins } from "../canonical-host";

// The public site answers on ONE host. The other `www` spelling is sent there with a permanent redirect, only for public marketing paths, only when the configured
// origin is a real https host, and never in a way that can loop or move a staff sign-in to another host.

describe("alternateHost", () => {
  it("an apex origin redirects its www spelling to it", () => {
    expect(alternateHost("https://compass-tools.com")).toEqual({ canonicalOrigin: "https://compass-tools.com", alternate: "www.compass-tools.com" });
  });

  it("a www origin redirects the bare host to it", () => {
    expect(alternateHost("https://www.compass-tools.com/")).toEqual({ canonicalOrigin: "https://www.compass-tools.com", alternate: "compass-tools.com" });
  });

  it("tolerates a trailing slash, surrounding spaces and upper case", () => {
    expect(alternateHost("  https://Compass-Tools.com/  ")?.alternate).toBe("www.compass-tools.com");
  });

  it.each([
    [undefined],
    [""],
    ["not a url"],
    ["http://compass-tools.com"], // plain http is never the canonical origin
    ["http://localhost:3000"],
    ["https://localhost"],
    ["https://127.0.0.1"],
    ["https://[::1]"],
    ["https://app.workers.dev"],
    ["https://compass-tools.com:8443"], // a non-default port is not a public production origin
    ["https://user:pw@compass-tools.com"],
    ["https://com"],
    ["https://www.com"],
  ])("produces nothing for %s", (origin) => {
    expect(alternateHost(origin as string | undefined)).toBeNull();
    expect(canonicalHostRedirects(origin as string | undefined)).toEqual([]);
  });
});

describe("canonicalHostRedirects", () => {
  const rules = canonicalHostRedirects("https://compass-tools.com");

  it("has one permanent rule for each public path, all pointing at the canonical origin", () => {
    expect(rules.map((r) => r.source)).toEqual(CANONICAL_HOST_PATHS);
    for (const r of rules) {
      expect(r.permanent).toBe(true);
      expect(r.destination.startsWith("https://compass-tools.com/")).toBe(true);
    }
    expect(rules.find((r) => r.source === "/")?.destination).toBe("https://compass-tools.com/");
    expect(rules.find((r) => r.source === "/features/:slug")?.destination).toBe("https://compass-tools.com/features/:slug");
  });

  it("only ever matches the alternate host, exactly, so the canonical host can never loop", () => {
    for (const r of rules) {
      expect(r.has).toHaveLength(1);
      const re = new RegExp(r.has[0].value);
      expect(re.test("www.compass-tools.com")).toBe(true);
      expect(re.test("compass-tools.com")).toBe(false);
      expect(re.test("wwwXcompass-tools.com")).toBe(false); // dots are escaped
      expect(re.test("evil.www.compass-tools.com")).toBe(false);
      expect(re.test("www.compass-tools.com.evil.test")).toBe(false);
    }
  });

  it("covers public pages only: never the sign-in page, the CRM, the API, customer quote links or anything private", () => {
    const prefixes = ["/login", "/api", "/quote", "/dashboard", "/leads", "/contacts", "/quotes", "/bookings", "/accounts", "/users", "/company", "/_next", "/uploads", "/access-denied"];
    for (const r of rules) for (const p of prefixes) expect(r.source.startsWith(p), `${r.source} vs ${p}`).toBe(false);
  });

  it("the reverse direction works for a www canonical origin", () => {
    const reverse = canonicalHostRedirects("https://www.compass-tools.com");
    expect(reverse[0].destination.startsWith("https://www.compass-tools.com")).toBe(true);
    expect(new RegExp(reverse[0].has[0].value).test("compass-tools.com")).toBe(true);
    expect(new RegExp(reverse[0].has[0].value).test("www.compass-tools.com")).toBe(false);
  });
});

describe("next.config.ts", () => {
  const config = readFileSync(path.resolve(__dirname, "..", "..", "..", "next.config.ts"), "utf-8");

  it("lists the host rule BEFORE the https upgrade, so http://www.… is one hop, not two", () => {
    const m = /return \[\.\.\.canonicalHostRedirects\(process\.env\.APP_BASE_URL\), HTTPS_UPGRADE_REDIRECT\];/.exec(config);
    expect(m).not.toBeNull();
  });
});

describe("quote pages served under the company website's host", () => {
  it("accepts a short lower-case path as the asset prefix and ignores everything else", () => {
    expect(resolveAssetPrefix("/crm-static")).toBe("/crm-static");
    expect(resolveAssetPrefix("  /crm-assets ")).toBe("/crm-assets");
    for (const bad of [undefined, "", "/", "crm-static", "/CRM", "/a/b", "https://compass-tools.com", "//evil.example", "/_next", "/api", "/quote", "/login", "/x y", "/a".repeat(30)]) {
      expect(resolveAssetPrefix(bad), String(bad)).toBeUndefined();
    }
  });

  it("serves the files requested under the prefix from the normal /_next location, and does nothing without a prefix", () => {
    expect(assetPrefixRewrites("/crm-static")).toEqual([{ source: "/crm-static/_next/:path+", destination: "/_next/:path+" }]);
    expect(assetPrefixRewrites(undefined)).toEqual([]);
  });

  it("allows the public quote host to submit the booking Server Action, and only for a usable https address", () => {
    expect(serverActionAllowedOrigins("https://businessflights.travel/quote")).toEqual(["businessflights.travel"]);
    expect(serverActionAllowedOrigins("https://www.businessflights.travel/quote/")).toEqual(["www.businessflights.travel"]);
    for (const bad of [undefined, "", "http://businessflights.travel/quote", "https://user:pw@businessflights.travel/quote", "not a url"]) {
      expect(serverActionAllowedOrigins(bad), String(bad)).toEqual([]);
    }
  });
});
