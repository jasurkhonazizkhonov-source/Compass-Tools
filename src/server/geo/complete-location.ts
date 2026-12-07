// Adding what the local geolocation database knows about an already-trusted IP to the location the platform (or the website's signed context) supplied. A separate
// module so that everything that already stubs `lookupIpLocation` (ip-geolocation.ts) exercises this logic too.
import { lookupIpLocation, type IpLocation, type UnresolvedReason } from "@/server/geo/ip-geolocation";

/**
 * What the local database lookup answered, stored beside the location so a reader can tell "nothing is known" apart from "no database was installed":
 *   resolved   - the database answered and nothing it said contradicts the location kept;
 *   disagrees  - it placed the address elsewhere than the platform did, so nothing of it was used;
 *   otherwise  - why it could not answer (see UnresolvedReason).
 * Null (not one of these) means no lookup was made, because there was no IP.
 */
export type GeoLookupStatus = "resolved" | "disagrees" | UnresolvedReason;

export type KnownLocation = {
  city?: string | null;
  region?: string | null;
  country?: string | null;
  countryCode?: string | null;
  timeZone?: string | null;
};
export type GeoDetail = {
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
  accuracyRadiusKm: number | null;
  geoStatus: GeoLookupStatus | null;
};
export type CompletedLocation = GeoDetail & {
  city: string | null;
  region: string | null;
  country: string | null;
  countryCode: string | null;
  timeZone: string | null;
  /** The label stored next to the location. Names every origin that contributed, so a database value is never credited to the edge (or the reverse). */
  source: string | null;
  /** True only when the local database added at least one field that was missing. */
  completedFromDatabase: boolean;
};

export const NO_GEO_DETAIL: GeoDetail = { postalCode: null, latitude: null, longitude: null, accuracyRadiusKm: null, geoStatus: null };

const SOURCE_MAX = 120;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

type Candidate = Pick<IpLocation, "city" | "region" | "regionCode" | "country" | "countryCode" | "timeZone" | "postalCode" | "latitude" | "longitude" | "accuracyRadiusKm">;

/** A provider answer is data from outside this function: each field must have the right type (or it counts as absent). */
function readCandidate(value: unknown): Candidate | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const l: Candidate = {
    city: text(v.city),
    region: text(v.region),
    regionCode: text(v.regionCode),
    country: text(v.country),
    countryCode: ((c) => (c && /^[A-Za-z]{2}$/.test(c) ? c.toUpperCase() : null))(text(v.countryCode)),
    timeZone: text(v.timeZone),
    postalCode: text(v.postalCode),
    latitude: num(v.latitude),
    longitude: num(v.longitude),
    accuracyRadiusKm: num(v.accuracyRadiusKm),
  };
  return l.city || l.region || l.regionCode || l.country || l.countryCode ? l : null;
}

/** True when the database's answer names a different place than what is already known. */
function contradicts(base: CompletedLocation, l: Candidate): boolean {
  if (base.countryCode && l.countryCode && base.countryCode !== l.countryCode) return true;
  if (!base.countryCode && base.country && l.country && !same(base.country, l.country)) return true;
  if (base.region && (l.region || l.regionCode) && !(l.region && same(base.region, l.region)) && !(l.regionCode && same(base.region, l.regionCode))) return true;
  return !!(base.city && l.city && !same(base.city, l.city));
}

/**
 * Many requests arrive with an INCOMPLETE location: a signed website context or an edge header that names only the country (Cloudflare's CF-IPCountry is the usual one), or
 * a country plus a region code but no city. This asks the local database about the already-trusted IP and adds only what is missing, and only when its answer agrees
 * with what is already known:
 *   - a different country (by code, or by name when there is no code), region or city -> nothing is merged: two sources that disagree are not blended into one place;
 *   - a field that is already known is never replaced;
 *   - when the platform already named a CITY, its place names are left exactly as supplied; the database may only add the postal code, coordinates and radius,
 *     and only when it names the same city;
 *   - coordinates and postal code are attached only when they describe the location kept: the database names the same city, or neither names a city AND the database
 *     states an accuracy radius (a country's centre point without a radius would look like a precise position).
 * Nothing is invented: a database that has no record, is missing, corrupt or timed out leaves the input exactly as it was, with the reason in `geoStatus`.
 * Never throws. The IP never leaves this server.
 */
export async function completeLocationFromDatabase(rawIp: string | null | undefined, known: KnownLocation, knownSource: string | null = null): Promise<CompletedLocation> {
  const base: CompletedLocation = {
    city: known.city ?? null,
    region: known.region ?? null,
    country: known.country ?? null,
    countryCode: known.countryCode ? known.countryCode.toUpperCase() : null,
    timeZone: known.timeZone ?? null,
    source: knownSource,
    completedFromDatabase: false,
    ...NO_GEO_DETAIL,
  };
  if (!rawIp) return base; // nothing to look up
  try {
    const found = await lookupIpLocation(rawIp);
    if (found?.status !== "resolved") return { ...base, geoStatus: found?.status === "unresolved" ? found.reason : "database-error" };
    const l = readCandidate(found.location);
    if (!l) return { ...base, geoStatus: "no-location-data" };
    if (contradicts(base, l)) return { ...base, geoStatus: "disagrees" };

    // With a city already named, the platform's place names stand as they are.
    const merged = base.city
      ? { city: base.city, region: base.region, country: base.country, countryCode: base.countryCode, timeZone: base.timeZone }
      : {
          city: l.city,
          region: base.region ?? l.region ?? l.regionCode,
          country: base.country ?? l.country,
          countryCode: base.countryCode ?? l.countryCode,
          timeZone: base.timeZone ?? l.timeZone,
        };
    const sameCity = !!(merged.city && l.city && same(merged.city, l.city));
    const wideArea = !merged.city && !l.city && l.accuracyRadiusKm !== null;
    const hasPoint = l.latitude !== null && l.longitude !== null;
    const detail = {
      postalCode: sameCity || wideArea ? l.postalCode : null,
      latitude: (sameCity || wideArea) && hasPoint ? l.latitude : null,
      longitude: (sameCity || wideArea) && hasPoint ? l.longitude : null,
      accuracyRadiusKm: sameCity || wideArea ? l.accuracyRadiusKm : null,
    };

    const addedText = (Object.keys(merged) as (keyof typeof merged)[]).some((k) => merged[k] !== base[k]);
    const addedDetail = Object.values(detail).some((v) => v !== null);
    if (!addedText && !addedDetail) return { ...base, geoStatus: "resolved" };
    const hadSomething = !!(base.city || base.region || base.country || base.countryCode || base.timeZone);
    const dbSource = typeof found.source === "string" && found.source ? found.source : "local geolocation database";
    const source = (hadSomething && knownSource ? `${knownSource} + ${dbSource}` : dbSource).slice(0, SOURCE_MAX);
    return { ...merged, ...detail, source, geoStatus: "resolved", completedFromDatabase: true };
  } catch {
    return { ...base, geoStatus: "database-error" };
  }
}

/** The finer detail of a completed location, in the shape the submission tables store. */
export const geoDetailOf = (c: GeoDetail): GeoDetail => ({ postalCode: c.postalCode, latitude: c.latitude, longitude: c.longitude, accuracyRadiusKm: c.accuracyRadiusKm, geoStatus: c.geoStatus });

/**
 * For what a visitor of the COMPANY WEBSITE sends (flight requests, its contact form): its published privacy wording names city, region, country and time zone, and no
 * postal code or map position in the CRM, so those are not stored. The lookup outcome (geoStatus) is kept; it is not a location. Sign-ins, signed forms and the CRM's own
 * inquiry page are not affected.
 */
export const withoutPrecisePosition = <T extends object>(info: T): T => ({ ...info, postalCode: null, latitude: null, longitude: null, accuracyRadiusKm: null });
