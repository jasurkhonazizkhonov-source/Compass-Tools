// Wording for an IP-derived location, shared by every screen that shows one (Users, booking IP reveal, lead and inquiry panels). Everything here describes an
// ESTIMATE of where a network is: nothing is ever worded as a person's position, and a point is never shown without saying how wide the guess is.

export type GeoDetailFields = {
  postalCode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  accuracyRadiusKm?: number | null;
  geoStatus?: string | null;
};

type Place = { city?: string | null; region?: string | null; country?: string | null; countryCode?: string | null };

const CLOUDFLARE_COUNTRY = "Cloudflare edge country (CF-IPCountry)";
const LOCAL_DATABASE = /dbip|db-ip|geolite|geoip2|local geolocation database/i;

/** How fine the result is. Null when no place is known at all. */
export function geoPrecision(p: Place): string | null {
  if (p.city) return "City-level estimate";
  if (p.region) return "Region-level (city not determined)";
  if (p.country || p.countryCode) return "Country only (city not determined)";
  return null;
}

/** Which kind of source produced the location, in words, followed by the stored label. */
export function geoSourceDescription(source: string | null | undefined): string | null {
  if (!source) return null;
  if (source === CLOUDFLARE_COUNTRY) return "Cloudflare country only (CF-IPCountry)";
  if (source.includes(" + ")) return `Edge or website location, completed by the local database: ${source}`;
  if (LOCAL_DATABASE.test(source)) return `Local database: ${source}`;
  return source;
}

/**
 * "37.39, -122.08 - within about 20 km". Two decimals (about a kilometre) on purpose: more would suggest a precision no IP database has. Without a stated
 * radius the text says so, so the point is never read as a position.
 */
export function geoCoordinates(d: GeoDetailFields): string | null {
  if (typeof d.latitude !== "number" || typeof d.longitude !== "number") return null;
  const radius = typeof d.accuracyRadiusKm === "number" && d.accuracyRadiusKm > 0 ? `within about ${d.accuracyRadiusKm} km` : "accuracy radius not given by this database";
  return `${d.latitude.toFixed(2)}, ${d.longitude.toFixed(2)} (estimate, ${radius})`;
}

const STATUS_TEXT: Record<string, string> = {
  "database-missing": "No local geolocation database is installed.",
  "database-error": "The local geolocation database could not be read.",
  "not-found": "The local database has no entry for this address.",
  "no-location-data": "The local database entry for this address names no place.",
  "non-public-ip": "This is a private or reserved address, which has no location.",
  "invalid-ip": "The stored address is not a valid IP address.",
  disagrees: "The local database placed this address elsewhere, so its details were not used.",
};

/** Why the local database added nothing. Null when it answered normally or was never asked. */
export function geoStatusNote(status: string | null | undefined): string | null {
  return status && Object.hasOwn(STATUS_TEXT, status) ? STATUS_TEXT[status] : null;
}
