// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildCityDatabase } from "./mmdb-fixture";
import { lookupIpLocation, resetIpGeolocationForTests } from "../ip-geolocation";
import { completeLocationFromDatabase } from "../complete-location";
import { resolveSignInContext } from "@/server/auth/sign-in-context";
import { geoCoordinates, geoPrecision, geoSourceDescription, geoStatusNote } from "@/lib/geo-display";

// Postal code, estimated coordinates, accuracy radius and lookup outcome, read from a real (generated) database file. Documentation-range addresses and invented places only.
const root = mkdtempSync(path.join(tmpdir(), "geo-detail-"));
const file = path.join(root, "city.mmdb");
writeFileSync(
  file,
  buildCityDatabase({
    databaseType: "GeoLite2-City",
    entries: [
      { cidr: "203.0.113.0/24", record: { city: "Testville", subdivision: { name: "North", iso: "NO" }, country: { name: "Germany", iso: "DE" }, postal: "60311", location: { latitude: 50.1109, longitude: 8.6821, accuracy_radius: 20, time_zone: "Europe/Berlin" } } },
      { cidr: "198.51.100.0/24", record: { country: { name: "Germany", iso: "DE" }, location: { latitude: 51.3, longitude: 9.5, accuracy_radius: 1000 } } },
      { cidr: "192.0.2.0/24", record: { country: { name: "France", iso: "FR" }, location: { latitude: 46, longitude: 2 } } },
      { cidr: "2001:db8:1::/48", record: { city: "Sixtown", country: { name: "Germany", iso: "DE" }, location: { latitude: 48.1, longitude: 11.5, accuracy_radius: 5 } } },
    ],
  })
);
const envBefore = { db: process.env.GEOIP_DB_PATH, proxy: process.env.TRUSTED_PROXY };
beforeEach(() => {
  process.env.GEOIP_DB_PATH = file;
  process.env.TRUSTED_PROXY = "cloudflare";
  resetIpGeolocationForTests();
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => {
  if (envBefore.db === undefined) delete process.env.GEOIP_DB_PATH;
  else process.env.GEOIP_DB_PATH = envBefore.db;
  if (envBefore.proxy === undefined) delete process.env.TRUSTED_PROXY;
  else process.env.TRUSTED_PROXY = envBefore.proxy;
  resetIpGeolocationForTests();
  rmSync(root, { recursive: true, force: true });
});

describe("local database detail", () => {
  it("returns postal code, coordinates and radius for IPv4 and IPv6", async () => {
    expect(await lookupIpLocation("203.0.113.7")).toMatchObject({ status: "resolved", location: { postalCode: "60311", latitude: 50.1109, longitude: 8.6821, accuracyRadiusKm: 20 } });
    expect(await lookupIpLocation("2001:db8:1::42")).toMatchObject({ status: "resolved", location: { city: "Sixtown", postalCode: null, accuracyRadiusKm: 5 } });
  });

  it("adds them to an unknown location, and to a platform location that names the same city, without changing its words", async () => {
    expect(await completeLocationFromDatabase("203.0.113.7", {})).toMatchObject({ city: "Testville", postalCode: "60311", latitude: 50.1109, accuracyRadiusKm: 20, geoStatus: "resolved" });
    const same = await completeLocationFromDatabase("203.0.113.7", { city: "testville", countryCode: "DE" }, "Edge");
    expect(same).toMatchObject({ city: "testville", region: null, postalCode: "60311", geoStatus: "resolved" });
    expect(same.source).toMatch(/^Edge \+ GeoLite2-City/);
  });

  it("attaches nothing when the database places the address elsewhere", async () => {
    expect(await completeLocationFromDatabase("203.0.113.7", { city: "Elsewhere", countryCode: "DE" }, "Edge")).toMatchObject({ city: "Elsewhere", postalCode: null, latitude: null, source: "Edge", geoStatus: "disagrees" });
    expect(await completeLocationFromDatabase("203.0.113.7", { countryCode: "FR" }, "Edge")).toMatchObject({ city: null, latitude: null, geoStatus: "disagrees" });
  });

  it("a country-level point is kept only with its radius; without one no coordinates are stored", async () => {
    expect(await completeLocationFromDatabase("198.51.100.9", {})).toMatchObject({ city: null, countryCode: "DE", latitude: 51.3, accuracyRadiusKm: 1000 });
    expect(await completeLocationFromDatabase("192.0.2.9", {})).toMatchObject({ city: null, countryCode: "FR", latitude: null, longitude: null, accuracyRadiusKm: null, geoStatus: "resolved" });
  });

  it.each([
    ["203.0.114.1", "not-found"],
    ["10.0.0.1", "non-public-ip"],
    ["127.0.0.1", "non-public-ip"],
    ["::1", "non-public-ip"],
    ["not-an-ip", "invalid-ip"],
  ])("records why nothing was added for %s", async (ip, status) => {
    expect(await completeLocationFromDatabase(ip, {})).toMatchObject({ city: null, latitude: null, geoStatus: status });
  });

  it("records that no database is installed", async () => {
    process.env.GEOIP_DB_PATH = path.join(root, "absent.mmdb");
    resetIpGeolocationForTests();
    expect(await completeLocationFromDatabase("203.0.113.7", {})).toMatchObject({ geoStatus: "database-missing" });
  });
});

describe("sign-in context", () => {
  const headers = (ip: string, extra: Record<string, string> = {}) => new Headers({ "cf-connecting-ip": ip, ...extra });

  it("carries the detail from the database", async () => {
    expect(await resolveSignInContext(headers("203.0.113.7", { "cf-ipcountry": "DE" }))).toMatchObject({ ip: "203.0.113.7", city: "Testville", postalCode: "60311", accuracyRadiusKm: 20, geoStatus: "resolved", locationSource: expect.stringContaining("GeoLite2-City") });
  });

  it("falls back to Cloudflare's country only, saying so and why", async () => {
    const r = await resolveSignInContext(headers("203.0.114.1", { "cf-ipcountry": "NL" }));
    expect(r).toMatchObject({ city: null, countryCode: "NL", latitude: null, geoStatus: "not-found" });
    expect(geoSourceDescription(r.locationSource)).toBe("Cloudflare country only (CF-IPCountry)");
  });

  it("ignores forwarded headers the trusted proxy does not set", async () => {
    const r = await resolveSignInContext(new Headers({ "x-forwarded-for": "203.0.113.7", "x-real-ip": "203.0.113.7" }));
    expect(r).toMatchObject({ ip: null, city: null, latitude: null, geoStatus: null });
  });
});

describe("how it is worded", () => {
  it("never shows a point without saying how wide the estimate is", () => {
    expect(geoCoordinates({ latitude: 50.1109, longitude: 8.6821, accuracyRadiusKm: 20 })).toBe("50.11, 8.68 (estimate, within about 20 km)");
    expect(geoCoordinates({ latitude: 50.1109, longitude: 8.6821 })).toBe("50.11, 8.68 (estimate, accuracy radius not given by this database)");
    expect(geoCoordinates({ latitude: 50 })).toBeNull();
  });
  it("names the precision and explains an empty result", () => {
    expect(geoPrecision({ city: "A" })).toBe("City-level estimate");
    expect(geoPrecision({ country: "B" })).toMatch(/Country only/);
    expect(geoPrecision({})).toBeNull();
    expect(geoStatusNote("database-missing")).toMatch(/No local geolocation database is installed/);
    expect(geoStatusNote("resolved")).toBeNull();
    expect(geoStatusNote("constructor")).toBeNull();
  });
});
