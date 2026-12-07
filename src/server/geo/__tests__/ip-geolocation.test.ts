// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildCityDatabase } from "./mmdb-fixture";
import { lookupIpLocation, resetIpGeolocationForTests, MAX_DATABASE_AGE_DAYS } from "../ip-geolocation";

// All addresses are documentation ranges or fictional; the database is generated in memory (see mmdb-fixture.ts).
const dir = mkdtempSync(path.join(tmpdir(), "geoip-test-"));
const dbFile = path.join(dir, "city.mmdb");
const FRESH = Math.floor(Date.UTC(2026, 10, 1) / 1000);

const ENTRIES = [
  { cidr: "203.0.113.0/24", record: { city: "Frankfurt am Main", subdivision: { name: "Hesse", iso: "HE" }, country: { name: "Germany", iso: "DE" }, location: { latitude: 50.11, longitude: 8.68, time_zone: "Europe/Berlin" } } },
  { cidr: "198.51.100.0/24", record: { country: { name: "France", iso: "FR" } } }, // country only
  { cidr: "192.0.2.0/24", record: { location: { time_zone: "Europe/London" } } }, // a record that names no place
  { cidr: "2001:db8:85a3::/48", record: { city: "Sydney", subdivision: { name: "New South Wales", iso: "NSW" }, country: { name: "Australia", iso: "AU" } } },
  { cidr: "203.0.114.0/24", record: { city: "Bad\u0000City\u0007 Name", country: { name: "Germany", iso: "de" } } }, // control characters, lower-case code
  { cidr: "203.0.116.0/24", record: { city: "San Jose (Tasman and Zanker)", subdivision: { name: "California", iso: "CA" }, country: { name: "United States", iso: "US" } } }, // DB-IP style district suffix
  { cidr: "203.0.115.0/24", record: { city: "X".repeat(200), country: { name: "Germany", iso: "DE" } } }, // absurdly long name
];

function install(buf: Buffer) {
  writeFileSync(dbFile, buf);
}

beforeAll(() => {
  vi.stubEnv("GEOIP_DB_PATH", dbFile);
});
beforeEach(() => {
  resetIpGeolocationForTests();
  install(buildCityDatabase({ entries: ENTRIES, buildEpochSec: FRESH }));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-08T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("lookupIpLocation — resolving", () => {
  it("IPv4: city, region and country, with the database named and dated as the source", async () => {
    const r = await lookupIpLocation("203.0.113.9");
    expect(r.status).toBe("resolved");
    if (r.status !== "resolved") return;
    expect(r.location).toMatchObject({ city: "Frankfurt am Main", region: "Hesse", regionCode: "HE", country: "Germany", countryCode: "DE", timeZone: "Europe/Berlin", latitude: 50.11, longitude: 8.68 });
    expect(r.source).toBe("DBIP-City-Lite (2026-11-01)");
    expect(r.databaseStale).toBe(false);
  });

  it("IPv6: a full, uncompressed address resolves through the same database", async () => {
    const r = await lookupIpLocation("2001:0db8:85a3:0000:0000:8a2e:0370:7334");
    expect(r.status).toBe("resolved");
    if (r.status === "resolved") expect(r.location).toMatchObject({ city: "Sydney", country: "Australia", countryCode: "AU" });
  });

  it("IPv6: a compressed address inside the same network resolves too", async () => {
    const r = await lookupIpLocation("2001:db8:85a3::1");
    expect(r.status).toBe("resolved");
  });

  it("an IPv4-mapped IPv6 address is looked up as the IPv4 address it is", async () => {
    const r = await lookupIpLocation("::ffff:203.0.113.9");
    expect(r.status).toBe("resolved");
    if (r.status === "resolved") expect(r.location.city).toBe("Frankfurt am Main");
  });

  it("a district or street DB-IP appends in brackets is dropped - the estimate is a city, not an address", async () => {
    const r = await lookupIpLocation("203.0.116.8");
    if (r.status !== "resolved") throw new Error("expected resolved");
    expect(r.location.city).toBe("San Jose");
    expect(r.location.region).toBe("California");
  });

  it("country-only data stays country-only — no city or region is invented", async () => {
    const r = await lookupIpLocation("198.51.100.77");
    expect(r.status).toBe("resolved");
    if (r.status === "resolved") expect(r.location).toMatchObject({ city: null, region: null, regionCode: null, country: "France", countryCode: "FR" });
  });

  it("a record that names no country, region or city is not a location", async () => {
    expect(await lookupIpLocation("192.0.2.5")).toEqual({ status: "unresolved", reason: "no-location-data" });
  });

  it("an address the database has no record for is 'not-found', not a guess", async () => {
    expect(await lookupIpLocation("203.0.200.1")).toEqual({ status: "unresolved", reason: "not-found" });
    expect(await lookupIpLocation("2001:db8:ffff::1")).toEqual({ status: "unresolved", reason: "not-found" });
  });

  it("strips control characters, rejects over-long names and normalises the country code", async () => {
    const dirty = await lookupIpLocation("203.0.114.1");
    if (dirty.status !== "resolved") throw new Error("expected resolved");
    expect(dirty.location.city).toBe("Bad City Name");
    expect(dirty.location.countryCode).toBe("DE");
    const long = await lookupIpLocation("203.0.115.1");
    if (long.status !== "resolved") throw new Error("expected resolved");
    expect(long.location.city).toBeNull(); // 200 characters is not a city name
    expect(long.location.country).toBe("Germany");
  });
});

describe("lookupIpLocation — addresses that must never be geolocated", () => {
  it.each(["10.1.2.3", "172.17.0.2", "192.168.1.10", "127.0.0.1", "169.254.1.1", "100.64.0.1", "100.127.255.254", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "2002:a00:1::1", "64:ff9b::a00:1", "100::1", "::cb00:7109"])("%s is internal infrastructure, not a visitor", async (ip) => {
    expect(await lookupIpLocation(ip)).toEqual({ status: "unresolved", reason: "non-public-ip" });
  });

  it.each([null, undefined, "", "   ", "not-an-ip", "999.1.1.1", "203.0.113", "203.0.113.9.1", "2001:db8:::1", "203.0.113.9; DROP TABLE"])("%j is not an IP address", async (ip) => {
    expect(await lookupIpLocation(ip as string | null | undefined)).toEqual({ status: "unresolved", reason: "invalid-ip" });
  });

  it("100.63.x and 100.128.x are public space and are looked up normally", async () => {
    expect(await lookupIpLocation("100.63.0.1")).toEqual({ status: "unresolved", reason: "not-found" });
    expect(await lookupIpLocation("100.128.0.1")).toEqual({ status: "unresolved", reason: "not-found" });
  });
});

describe("lookupIpLocation — database problems never throw and never guess", () => {
  it("no file at the configured path → database-missing", async () => {
    vi.stubEnv("GEOIP_DB_PATH", path.join(dir, "does-not-exist.mmdb"));
    expect(await lookupIpLocation("203.0.113.9")).toEqual({ status: "unresolved", reason: "database-missing" });
    vi.stubEnv("GEOIP_DB_PATH", dbFile);
  });

  it("a corrupt file → database-error (and one warning, not one per sign-in)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    install(Buffer.from("this is not a MaxMind database at all, just text"));
    expect(await lookupIpLocation("203.0.113.9")).toEqual({ status: "unresolved", reason: "database-error" });
    vi.setSystemTime(new Date("2026-11-08T12:05:00Z"));
    expect(await lookupIpLocation("203.0.113.9")).toEqual({ status: "unresolved", reason: "database-error" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("203.0.113");
  });

  it("a database of the wrong kind (ASN, not City) is refused rather than half-used", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    install(buildCityDatabase({ databaseType: "GeoLite2-ASN", entries: ENTRIES }));
    expect(await lookupIpLocation("203.0.113.9")).toEqual({ status: "unresolved", reason: "database-error" });
  });

  it("an outdated database is still used but flagged as stale, with one warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    install(buildCityDatabase({ entries: ENTRIES, buildEpochSec: Math.floor(Date.UTC(2026, 10, 8) / 1000) - (MAX_DATABASE_AGE_DAYS + 30) * 86400 }));
    const r = await lookupIpLocation("203.0.113.9");
    expect(r.status).toBe("resolved");
    if (r.status === "resolved") expect(r.databaseStale).toBe(true);
    await lookupIpLocation("203.0.113.9");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("a database exactly at the age limit is not yet stale", async () => {
    install(buildCityDatabase({ entries: ENTRIES, buildEpochSec: Math.floor(Date.UTC(2026, 10, 8, 12) / 1000) - MAX_DATABASE_AGE_DAYS * 86400 }));
    const r = await lookupIpLocation("203.0.113.9");
    if (r.status !== "resolved") throw new Error("expected resolved");
    expect(r.databaseStale).toBe(false);
  });
});

describe("lookupIpLocation — replacing the database without a restart", () => {
  const later = (minutes: number) => vi.setSystemTime(new Date(Date.UTC(2026, 10, 8, 12, minutes)));
  const bump = (secondsAhead: number) => {
    const t = new Date(Date.UTC(2026, 10, 8, 12, 0, secondsAhead));
    utimesSync(dbFile, t, t); // make the replacement unmistakably newer than what was loaded
  };

  it("picks up a new file after the re-check interval, and not before", async () => {
    expect((await lookupIpLocation("203.0.113.9")).status).toBe("resolved");
    install(buildCityDatabase({ entries: [{ cidr: "203.0.113.0/24", record: { city: "Munich", country: { name: "Germany", iso: "DE" } } }], buildEpochSec: FRESH + 86400 }));
    bump(30);
    later(0);
    const before = await lookupIpLocation("203.0.113.9");
    if (before.status !== "resolved") throw new Error("expected resolved");
    expect(before.location.city).toBe("Frankfurt am Main"); // within the interval: no file system access at all
    later(2);
    const after = await lookupIpLocation("203.0.113.9");
    if (after.status !== "resolved") throw new Error("expected resolved");
    expect(after.location.city).toBe("Munich");
    expect(after.source).toBe("DBIP-City-Lite (2026-11-02)");
  });

  it("a broken replacement keeps the previous database serving", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await lookupIpLocation("203.0.113.9")).status).toBe("resolved");
    install(Buffer.from("truncated download"));
    bump(60);
    later(3);
    const r = await lookupIpLocation("203.0.113.9");
    if (r.status !== "resolved") throw new Error("expected the previous database to keep serving");
    expect(r.location.city).toBe("Frankfurt am Main");
  });

  it("a file that appears after a 'missing' start is found at the next re-check", async () => {
    vi.stubEnv("GEOIP_DB_PATH", path.join(dir, "later.mmdb"));
    expect(await lookupIpLocation("203.0.113.9")).toEqual({ status: "unresolved", reason: "database-missing" });
    writeFileSync(path.join(dir, "later.mmdb"), buildCityDatabase({ entries: ENTRIES, buildEpochSec: FRESH }));
    later(2);
    expect((await lookupIpLocation("203.0.113.9")).status).toBe("resolved");
    vi.stubEnv("GEOIP_DB_PATH", dbFile);
  });
});

describe("getGeoIpDatabaseStatus - what System Health and /api/health report (real files, no mocks)", () => {
  it("a fresh City database is 'ready', named and dated", async () => {
    const { getGeoIpDatabaseStatus } = await import("../ip-geolocation");
    const s = await getGeoIpDatabaseStatus();
    expect(s).toMatchObject({ state: "ready", databaseType: "DBIP-City-Lite", ageDays: 7 });
    expect(s.builtAt?.toISOString().slice(0, 10)).toBe("2026-11-01");
  });

  it("a database older than the 90-day limit is 'stale' - still used for lookups, but flagged", async () => {
    const { getGeoIpDatabaseStatus } = await import("../ip-geolocation");
    install(buildCityDatabase({ entries: ENTRIES, buildEpochSec: Math.floor(Date.UTC(2026, 6, 1) / 1000) })); // 130 days before the faked 'now'
    resetIpGeolocationForTests();
    const s = await getGeoIpDatabaseStatus();
    expect(s.state).toBe("stale");
    expect(s.ageDays).toBeGreaterThan(MAX_DATABASE_AGE_DAYS);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await lookupIpLocation("203.0.113.9")).status).toBe("resolved"); // stale data is still served
  });

  it("no file at the configured path is 'missing' (country-level locations only), and nothing throws", async () => {
    const { getGeoIpDatabaseStatus } = await import("../ip-geolocation");
    vi.stubEnv("GEOIP_DB_PATH", path.join(dir, "not-there.mmdb"));
    resetIpGeolocationForTests();
    expect(await getGeoIpDatabaseStatus()).toEqual({ state: "missing" });
    vi.stubEnv("GEOIP_DB_PATH", dbFile);
  });

  it("a corrupt or truncated file is 'unusable', not 'missing' and not a crash", async () => {
    const { getGeoIpDatabaseStatus } = await import("../ip-geolocation");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    install(Buffer.from("truncated download"));
    resetIpGeolocationForTests();
    expect(await getGeoIpDatabaseStatus()).toEqual({ state: "unusable" });
  });

  it("a database that is not a City database (for example country-only) is 'unusable' - it cannot answer a city lookup honestly", async () => {
    const { getGeoIpDatabaseStatus } = await import("../ip-geolocation");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    install(buildCityDatabase({ databaseType: "DBIP-Country-Lite", entries: ENTRIES, buildEpochSec: FRESH }));
    resetIpGeolocationForTests();
    expect(await getGeoIpDatabaseStatus()).toEqual({ state: "unusable" });
  });

  it("the report never contains the file path or any record: only a state, the product name, a build date and an age", async () => {
    const { getGeoIpDatabaseStatus } = await import("../ip-geolocation");
    const text = JSON.stringify(await getGeoIpDatabaseStatus());
    expect(text).not.toContain(dir);
    expect(text).not.toMatch(/Frankfurt|203\.0\.113|city\.mmdb/);
  });

  it("once the file is replaced the next report follows it without a restart (missing -> ready)", async () => {
    const { getGeoIpDatabaseStatus } = await import("../ip-geolocation");
    const later = path.join(dir, "appears-later.mmdb");
    vi.stubEnv("GEOIP_DB_PATH", later);
    resetIpGeolocationForTests();
    expect((await getGeoIpDatabaseStatus()).state).toBe("missing");
    writeFileSync(later, buildCityDatabase({ entries: ENTRIES, buildEpochSec: FRESH }));
    vi.setSystemTime(new Date("2026-11-08T12:05:00Z")); // past the one-minute re-check interval
    expect((await getGeoIpDatabaseStatus()).state).toBe("ready");
    vi.stubEnv("GEOIP_DB_PATH", dbFile);
  });
});

describe("what the DB-IP Lite edition actually provides (fixtures shaped like its MMDB: names only, no time zone, no subdivision code, no accuracy radius)", () => {
  const DBIP_ENTRIES = [
    { cidr: "203.0.113.0/24", record: { city: "Frankfurt am Main", subdivision: { name: "Hesse" }, country: { name: "Germany", iso: "DE" } } }, // city + region + country
    { cidr: "198.51.100.0/24", record: { subdivision: { name: "Bavaria" }, country: { name: "Germany", iso: "DE" } } }, // region + country, no city
    { cidr: "192.0.2.0/24", record: { country: { name: "France", iso: "FR" } } }, // country only
  ];
  beforeEach(() => {
    resetIpGeolocationForTests();
    install(buildCityDatabase({ entries: DBIP_ENTRIES, buildEpochSec: FRESH }));
  });

  it("city level: city, region NAME and country come back; the fields this edition does not carry stay empty (time zone, subdivision code, accuracy radius, coordinates)", async () => {
    const r = await lookupIpLocation("203.0.113.5");
    if (r.status !== "resolved") throw new Error("expected resolved");
    expect(r.location).toEqual({ city: "Frankfurt am Main", region: "Hesse", regionCode: null, country: "Germany", countryCode: "DE", timeZone: null, postalCode: null, latitude: null, longitude: null, accuracyRadiusKm: null });
    expect(r.source).toBe("DBIP-City-Lite (2026-11-01)");
  });

  it("region level: a record with a region and no city does not get a city", async () => {
    const r = await lookupIpLocation("198.51.100.9");
    if (r.status !== "resolved") throw new Error("expected resolved");
    expect(r.location).toMatchObject({ city: null, region: "Bavaria", country: "Germany", countryCode: "DE", timeZone: null });
  });

  it("country level: no city, no region, no time zone is inferred from the country", async () => {
    const r = await lookupIpLocation("192.0.2.77");
    if (r.status !== "resolved") throw new Error("expected resolved");
    expect(r.location).toMatchObject({ city: null, region: null, regionCode: null, country: "France", countryCode: "FR", timeZone: null });
  });

  it("IPv6 text in different spellings of one address resolves to the same answer", async () => {
    install(buildCityDatabase({ entries: [{ cidr: "2001:db8:85a3::/48", record: { city: "Sydney", subdivision: { name: "New South Wales" }, country: { name: "Australia", iso: "AU" } } }], buildEpochSec: FRESH }));
    resetIpGeolocationForTests();
    const forms = ["2001:db8:85a3::8a2e:370:7334", "2001:DB8:85A3:0:0:8A2E:370:7334", "2001:0db8:85a3:0000:0000:8a2e:0370:7334"];
    const cities = await Promise.all(forms.map(async (ip) => { const r = await lookupIpLocation(ip); return r.status === "resolved" ? r.location.city : r.reason; }));
    expect(cities).toEqual(["Sydney", "Sydney", "Sydney"]);
  });
});

describe("getGeoIpDatabaseStatus - install time and the last update attempt", () => {
  it("reports when the file was installed here, and the last attempt only when the update command left a record", async () => {
    const { getGeoIpDatabaseStatus } = await import("../ip-geolocation");
    const without = await getGeoIpDatabaseStatus();
    expect(without.installedAt).toBeInstanceOf(Date);
    expect(without).not.toHaveProperty("update");
    writeFileSync(`${dbFile}.update.json`, JSON.stringify({ lastAttemptAt: "2026-11-02T04:00:00Z", lastOutcome: "failed", lastError: "download failed: HTTP 503", lastSuccessAt: "2026-11-01T04:00:00Z" }));
    const withRecord = await getGeoIpDatabaseStatus();
    expect(withRecord.update).toEqual({ lastAttemptAt: new Date("2026-11-02T04:00:00Z"), lastOutcome: "failed", lastError: "download failed: HTTP 503", lastSuccessAt: new Date("2026-11-01T04:00:00Z") });
    rmSync(`${dbFile}.update.json`, { force: true });
  });

  it("a failed attempt on a location with NO database is still visible (the first installation failed)", async () => {
    const { getGeoIpDatabaseStatus } = await import("../ip-geolocation");
    const absent = path.join(dir, "never-installed.mmdb");
    vi.stubEnv("GEOIP_DB_PATH", absent);
    resetIpGeolocationForTests();
    writeFileSync(`${absent}.update.json`, JSON.stringify({ lastAttemptAt: "2026-11-02T04:00:00Z", lastOutcome: "failed", lastError: "no DB-IP Lite file found for 2026-11 or 2026-10", lastSuccessAt: null }));
    const s = await getGeoIpDatabaseStatus();
    expect(s.state).toBe("missing");
    expect(s.update?.lastOutcome).toBe("failed");
    vi.stubEnv("GEOIP_DB_PATH", dbFile);
  });
});
