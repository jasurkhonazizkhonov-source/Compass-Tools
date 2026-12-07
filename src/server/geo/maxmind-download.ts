// Fetching MaxMind GeoLite2 City from MaxMind's own download service, for the operator command only (scripts/geoip-database.ts) - never used by a request.
//
// MaxMind's documented process (https://dev.maxmind.com/geoip/updating-databases/, read 2026-11-29): HTTP Basic authentication with the account ID as user and
// the licence key as password, the download permalink taken from the account portal, and a redirect to MaxMind's storage host that the client has to follow.
// The binary editions arrive as a .tar.gz with a published SHA-256.
//
// Rules kept here:
//   - credentials come from the environment, never from the command line (which other processes can read), and appear in no message, log or file;
//   - they are sent to MaxMind's download hosts only: a redirect is followed by hand, over HTTPS, WITHOUT the Authorization header elsewhere, and a redirect
//     address (it carries a temporary signature) is never printed;
//   - the archive is checked against the published SHA-256 BEFORE it is unpacked, and only the one expected file is taken out of it, to a name chosen here;
//   - nothing is installed from here: the caller hands the file to installDatabaseFile, which validates it and swaps it in atomically.
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { gunzipSync } from "node:zlib";
import { validateDatabaseFile } from "./geoip-database-file";

export const MAXMIND_EDITION = "GeoLite2-City";
export const MAXMIND_DEFAULT_URL = `https://download.maxmind.com/geoip/databases/${MAXMIND_EDITION}/download?suffix=tar.gz`;
/** The only hosts that may receive the account ID and licence key. */
const AUTH_HOSTS = new Set(["download.maxmind.com", "updates.maxmind.com"]);
const MAX_REDIRECTS = 3;
const MAX_ARCHIVE_BYTES = 300 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 800 * 1024 * 1024;
/** The GeoLite EULA asks for superseded copies to be destroyed within 30 days of the newer release; the kept rollback copy is removed a little before that. */
export const PREVIOUS_COPY_MAX_DAYS = 25;

export type MaxMindConfig = { accountId: string; licenseKey: string; url: string };

export function maxmindConfigFromEnv(env: Record<string, string | undefined>): MaxMindConfig {
  const accountId = env.MAXMIND_ACCOUNT_ID?.trim() ?? "";
  const licenseKey = env.MAXMIND_LICENSE_KEY?.trim() ?? "";
  if (!accountId || !licenseKey) throw new Error("set MAXMIND_ACCOUNT_ID and MAXMIND_LICENSE_KEY in the environment (a free MaxMind GeoLite2 account provides both)");
  if (!/^\d{1,12}$/.test(accountId)) throw new Error("MAXMIND_ACCOUNT_ID must be the numeric account ID");
  const url = env.MAXMIND_DATABASE_URL?.trim() || MAXMIND_DEFAULT_URL;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("MAXMIND_DATABASE_URL is not a valid address");
  }
  if (parsed.protocol !== "https:" || !AUTH_HOSTS.has(parsed.hostname) || parsed.username || parsed.password) {
    throw new Error("MAXMIND_DATABASE_URL must be an https address on download.maxmind.com, with no credentials in it");
  }
  if (parsed.searchParams.get("suffix") !== "tar.gz" || !parsed.pathname.includes(`/${MAXMIND_EDITION}/`)) {
    throw new Error(`MAXMIND_DATABASE_URL must be the ${MAXMIND_EDITION} permalink ending in suffix=tar.gz`);
  }
  return { accountId, licenseKey, url: parsed.toString() };
}

type FetchLike = (url: string, init: { headers: Record<string, string>; redirect: "manual" }) => Promise<Response>;

/** GET with the credentials, following redirects by hand. Errors name a host and a status, never an address, a header or a credential. */
export async function fetchFromMaxMind(url: string, config: MaxMindConfig, fetchImpl: FetchLike = fetch): Promise<Response> {
  const authorization = `Basic ${Buffer.from(`${config.accountId}:${config.licenseKey}`).toString("base64")}`;
  let current = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== "https:") throw new Error(`refusing a download over ${current.protocol.replace(":", "")} from ${current.hostname}`);
    let res: Response;
    try {
      res = await fetchImpl(current.toString(), { headers: AUTH_HOSTS.has(current.hostname) ? { authorization } : {}, redirect: "manual" });
    } catch {
      throw new Error(`could not reach ${current.hostname}`);
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new Error(`${current.hostname} redirected without saying where`);
      current = new URL(location, current);
      continue;
    }
    if (res.status === 401 || res.status === 403) throw new Error(`${current.hostname} refused the account ID or licence key (HTTP ${res.status})`);
    if (res.status === 429) throw new Error(`${current.hostname} says the download limit is reached (HTTP 429); try again later`);
    if (!res.ok) throw new Error(`download failed: HTTP ${res.status} from ${current.hostname}`);
    return res;
  }
  throw new Error("too many redirects");
}

async function bodyBytes(res: Response, limit: number): Promise<Buffer> {
  if (!res.body) throw new Error("the download was empty");
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > limit) throw new Error("the download is far larger than a GeoLite2 City database; it was abandoned");
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

/** The contents of the one regular file called `name` in a tar archive (its folder is ignored). */
export function fileFromTar(tar: Buffer, name: string): Buffer {
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const field = (from: number, to: number) => header.subarray(from, to).toString("utf8").split("\0")[0];
    const sizeText = field(124, 136).trim();
    if (!/^[0-7]+$/.test(sizeText)) throw new Error("the archive is damaged (unreadable entry size)");
    const size = parseInt(sizeText, 8);
    const start = offset + 512;
    if (start + size > tar.length) throw new Error("the archive is truncated");
    const type = String.fromCharCode(header[156]);
    const entry = field(0, 100);
    if ((type === "0" || type === "\0") && entry.split("/").pop() === name) return tar.subarray(start, start + size);
    offset = start + Math.ceil(size / 512) * 512;
  }
  throw new Error(`the archive does not contain ${name}`);
}

/** Downloads the archive and its published checksum, verifies one against the other, and writes the database to `destination`. */
export async function downloadMaxMindCity(config: MaxMindConfig, destination: string, fetchImpl: FetchLike = fetch): Promise<void> {
  const checksumUrl = new URL(config.url);
  checksumUrl.searchParams.set("suffix", "tar.gz.sha256");
  const published = (await bodyBytes(await fetchFromMaxMind(checksumUrl.toString(), config, fetchImpl), 4096)).toString("utf8").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!/^[0-9a-f]{64}$/.test(published)) throw new Error("MaxMind's checksum file could not be read; nothing was downloaded or installed");
  const archive = await bodyBytes(await fetchFromMaxMind(config.url, config, fetchImpl), MAX_ARCHIVE_BYTES);
  const actual = createHash("sha256").update(archive).digest("hex");
  if (actual !== published) throw new Error("the downloaded archive does not match MaxMind's published SHA-256; it was not installed");
  let tar: Buffer;
  try {
    tar = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES });
  } catch {
    throw new Error("the downloaded archive could not be unpacked");
  }
  await fs.writeFile(destination, fileFromTar(tar, `${MAXMIND_EDITION}.mmdb`));
}

/**
 * Deletes the kept rollback copy once the GeoLite database that replaced it is older than PREVIOUS_COPY_MAX_DAYS. Only when the installed file is a working
 * database and the rollback copy is a GeoLite one: nothing else is ever removed. Returns true when a copy was deleted.
 */
export async function removeSupersededGeoLiteCopy(target: string, now: number = Date.now()): Promise<boolean> {
  const previous = `${target}.previous`;
  const installed = await validateDatabaseFile(target).catch(() => null);
  if (!installed || (now - installed.builtAt.getTime()) / 86_400_000 <= PREVIOUS_COPY_MAX_DAYS) return false;
  const old = await validateDatabaseFile(previous).catch(() => null);
  if (!old || !/geolite/i.test(old.databaseType)) return false;
  await fs.rm(previous, { force: true });
  return true;
}
