// @vitest-environment node
import { afterAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildCityDatabase } from "./mmdb-fixture";
import { downloadMaxMindCity, fetchFromMaxMind, fileFromTar, maxmindConfigFromEnv, removeSupersededGeoLiteCopy, MAXMIND_DEFAULT_URL } from "../maxmind-download";
import { assertEnoughSpace, freeBytes } from "../geoip-database-file";

// No real MaxMind account, key or server is used: every response is made here. The account values are obvious placeholders.
const root = mkdtempSync(path.join(tmpdir(), "maxmind-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const config = { accountId: "123456", licenseKey: "test-licence-key-not-real", url: MAXMIND_DEFAULT_URL };
const AUTH = `Basic ${Buffer.from("123456:test-licence-key-not-real").toString("base64")}`;
const R2 = "https://mm-prod-geoip-databases.a2649acb697e2c09b632799562c076f2.r2.cloudflarestorage.com/file?signature=secret-signature";

function tarOf(entries: Array<{ name: string; body: Buffer; type?: string }>): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const header = Buffer.alloc(512);
    header.write(e.name, 0, "utf8");
    header.write(e.body.length.toString(8).padStart(11, "0") + "\0", 124);
    header.write(e.type ?? "0", 156);
    blocks.push(header, e.body, Buffer.alloc((512 - (e.body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}
const database = buildCityDatabase({ databaseType: "GeoLite2-City", buildEpochSec: Math.floor(Date.UTC(2026, 10, 1) / 1000), entries: [{ cidr: "203.0.113.0/24", record: { city: "Testville", country: { name: "Testland", iso: "TL" } } }] });
const archive = gzipSync(tarOf([{ name: "GeoLite2-City_20261101/", body: Buffer.alloc(0), type: "5" }, { name: "GeoLite2-City_20261101/LICENSE.txt", body: Buffer.from("licence") }, { name: "GeoLite2-City_20261101/GeoLite2-City.mmdb", body: database }]));
const sha = createHash("sha256").update(archive).digest("hex");

function server(overrides: { checksum?: string } = {}) {
  const calls: Array<{ url: string; authorization?: string }> = [];
  const impl = vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, authorization: init.headers.authorization });
    const u = new URL(url);
    if (u.hostname === "download.maxmind.com") return new Response(null, { status: 302, headers: { location: `${R2}&suffix=${u.searchParams.get("suffix")}` } });
    return new Response(u.searchParams.get("suffix") === "tar.gz" ? new Uint8Array(archive) : `${overrides.checksum ?? sha}  GeoLite2-City_20261101.tar.gz\n`);
  });
  return { impl, calls };
}

describe("maxmindConfigFromEnv", () => {
  it("needs both values and a numeric account id", () => {
    expect(() => maxmindConfigFromEnv({})).toThrow(/MAXMIND_ACCOUNT_ID and MAXMIND_LICENSE_KEY/);
    expect(() => maxmindConfigFromEnv({ MAXMIND_ACCOUNT_ID: "abc", MAXMIND_LICENSE_KEY: "k" })).toThrow(/numeric/);
    expect(maxmindConfigFromEnv({ MAXMIND_ACCOUNT_ID: "42", MAXMIND_LICENSE_KEY: "k" }).url).toBe(MAXMIND_DEFAULT_URL);
  });

  it.each([
    "http://download.maxmind.com/geoip/databases/GeoLite2-City/download?suffix=tar.gz",
    "https://evil.example/geoip/databases/GeoLite2-City/download?suffix=tar.gz",
    "https://download.maxmind.com.evil.example/geoip/databases/GeoLite2-City/download?suffix=tar.gz",
    "https://user:pass@download.maxmind.com/geoip/databases/GeoLite2-City/download?suffix=tar.gz",
    "https://download.maxmind.com/geoip/databases/GeoLite2-Country/download?suffix=tar.gz",
    "not a url",
  ])("refuses an address that could leak the key or fetch the wrong file: %s", (url) => {
    expect(() => maxmindConfigFromEnv({ MAXMIND_ACCOUNT_ID: "42", MAXMIND_LICENSE_KEY: "k", MAXMIND_DATABASE_URL: url })).toThrow(/MAXMIND_DATABASE_URL/);
  });
});

describe("downloadMaxMindCity", () => {
  it("verifies the published SHA-256, unpacks only the database, and sends the credentials to MaxMind alone", async () => {
    const { impl, calls } = server();
    const out = path.join(root, "ok.mmdb");
    await downloadMaxMindCity(config, out, impl);
    expect(readFileSync(out).equals(database)).toBe(true);
    for (const c of calls) expect(c.authorization).toBe(new URL(c.url).hostname === "download.maxmind.com" ? AUTH : undefined);
    expect(calls.some((c) => c.url.startsWith("https://mm-prod-geoip-databases"))).toBe(true);
  });

  it("writes nothing when the checksum does not match", async () => {
    const { impl } = server({ checksum: "0".repeat(64) });
    const out = path.join(root, "bad.mmdb");
    await expect(downloadMaxMindCity(config, out, impl)).rejects.toThrow(/does not match/);
    expect(existsSync(out)).toBe(false);
  });

  it.each([401, 429, 500])("reports HTTP %i without the key, the account, or any address", async (status) => {
    const impl = vi.fn(async () => new Response(null, { status }));
    const error = await downloadMaxMindCity(config, path.join(root, "x.mmdb"), impl).catch((e: Error) => e.message);
    expect(error).toContain(String(status));
    expect(error).not.toMatch(/test-licence-key|123456|suffix|https?:/);
  });

  it("refuses a redirect to plain HTTP, never repeating the temporary signature", async () => {
    const impl = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://storage.example/file?signature=secret-signature" } }));
    const error = await fetchFromMaxMind(MAXMIND_DEFAULT_URL, config, impl).catch((e: Error) => e.message);
    expect(error).toMatch(/refusing a download over http/);
    expect(error).not.toContain("secret-signature");
    expect(impl).toHaveBeenCalledTimes(1);
  });

  it("an archive without the database, or a damaged one, is refused", () => {
    expect(() => fileFromTar(tarOf([{ name: "x/other.mmdb", body: Buffer.from("x") }]), "GeoLite2-City.mmdb")).toThrow(/does not contain/);
    expect(() => fileFromTar(tarOf([{ name: "a/GeoLite2-City.mmdb", body: database }]).subarray(0, 600), "GeoLite2-City.mmdb")).toThrow(/truncated/);
  });
});

describe("licence housekeeping and disk space", () => {
  const dayMs = 86_400_000;
  const geolite = (when: number) => buildCityDatabase({ databaseType: "GeoLite2-City", buildEpochSec: Math.floor(when / 1000), entries: [{ cidr: "203.0.113.0/24", record: { city: "Testville", country: { name: "Testland", iso: "TL" } } }] });

  it("removes the superseded GeoLite copy only after its replacement is over 25 days old", async () => {
    const now = Date.UTC(2026, 10, 29);
    const target = path.join(root, "city.mmdb");
    writeFileSync(target, geolite(now - 10 * dayMs));
    writeFileSync(`${target}.previous`, geolite(now - 40 * dayMs));
    expect(await removeSupersededGeoLiteCopy(target, now)).toBe(false);
    expect(await removeSupersededGeoLiteCopy(target, now + 20 * dayMs)).toBe(true);
    expect(existsSync(`${target}.previous`)).toBe(false);
    expect(existsSync(target)).toBe(true);
  });

  it("never removes a rollback copy of another product, or when the installed file is unusable", async () => {
    const target = path.join(root, "other.mmdb");
    writeFileSync(target, geolite(Date.UTC(2026, 0, 1)));
    writeFileSync(`${target}.previous`, buildCityDatabase({ databaseType: "DBIP-City-Lite", buildEpochSec: Math.floor(Date.UTC(2025, 0, 1) / 1000), entries: [{ cidr: "203.0.113.0/24", record: { city: "Testville", country: { name: "Testland", iso: "TL" } } }] }));
    expect(await removeSupersededGeoLiteCopy(target, Date.UTC(2026, 10, 29))).toBe(false);
    writeFileSync(target, "broken");
    expect(await removeSupersededGeoLiteCopy(target, Date.UTC(2026, 10, 29))).toBe(false);
    expect(existsSync(`${target}.previous`)).toBe(true);
  });

  it("refuses to start a download on a volume that is too full", async () => {
    expect(await freeBytes(path.join(root, "does", "not", "exist"))).toBeGreaterThan(0);
    await expect(assertEnoughSpace([root], Number.MAX_SAFE_INTEGER)).rejects.toThrow(/not enough free disk space.*nothing was downloaded/);
    await expect(assertEnoughSpace([root], 1)).resolves.toBeUndefined();
  });
});
