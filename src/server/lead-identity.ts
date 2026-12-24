import { createHmac } from "node:crypto";
import { normalizePhoneNumberWithRecovery } from "@/lib/phone";

// Possible-duplicate detection for website flight requests: WHAT counts as "the same request", and how it is turned into a value the database can compare without ever
// holding the customer's details a second time.
//
// The core identity is: company, trip type (after the multi-city rule), every leg in order (departure IATA, arrival IATA, date), the return date (round trip only), cabin,
// adults, children, infants, first name, last name, e-mail and phone. Anything else - notes, budget and its currency, preferred airline, date flexibility, the visitor's
// IP, location and timestamps - is NOT part of it, so changing those never makes a request "different".
//
// Values are normalised for COMPARISON only; the lead itself keeps what was submitted. The fingerprint is "v1:" + HMAC-SHA-256 (hex) of the canonical JSON, keyed with
// LEAD_IDENTITY_KEY. Without the key it cannot be computed (a plain hash of a phone number could be reversed by trying every number), and this module never falls back to
// an unkeyed hash: it reports "not configured" and the caller simply does not mark duplicates.

export const IDENTITY_VERSION = "v1";
/** A marked lead repeats an ORIGINAL created less than this long ago. Marked leads never start or extend a window. */
export const DUPLICATE_WINDOW_MS = 30 * 60 * 1000;

/** The request fields the identity reads. A structural subset of FlightInquiry (src/server/lead-intake.ts), so this module stays free of the intake code. */
export type IdentityInput = {
  firstName: string;
  lastName: string;
  phone: string;
  email?: string | undefined;
  departureAirportIata?: string | undefined;
  arrivalAirportIata?: string | undefined;
  departureDate?: string | undefined;
  segments?: Array<{ departureAirportIata: string; arrivalAirportIata: string; departureDate?: string | undefined }> | undefined;
  returnDate?: string | undefined;
  tripType: "ONE_WAY" | "ROUND_TRIP" | "MULTI_CITY";
  cabinClass: string;
  adults: number;
  children: number;
  infants: number;
};

const collapse = (value: string) => value.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
const iata = (value: string | undefined) => (value ? value.trim().toUpperCase() : null);

/** A calendar day as YYYY-MM-DD. A value that is not a date is kept (trimmed) so that two different junk values stay different. */
function day(value: string | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  const plain = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(text);
  if (plain) return plain[1];
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? `?${text.toLowerCase()}` : parsed.toISOString().slice(0, 10);
}

/** The canonical, ordered representation that is hashed. Exposed for tests; never logged. */
export function canonicalCoreIdentity(input: IdentityInput, companyId: string): string {
  const legs = (input.segments ?? []).map((s) => ({ from: iata(s.departureAirportIata), to: iata(s.arrivalAirportIata), on: day(s.departureDate) }));
  // The same multi-city rule the lead is stored with (websiteLeadTravelFields): several legs, or MULTI_CITY with legs, means the legs ARE the trip.
  const multiCity = legs.length > 1 || (input.tripType === "MULTI_CITY" && legs.length > 0);
  const tripType = multiCity ? "MULTI_CITY" : input.tripType;
  const route = multiCity
    ? legs
    : [{ from: iata(input.departureAirportIata) ?? legs[0]?.from ?? null, to: iata(input.arrivalAirportIata) ?? legs[0]?.to ?? null, on: day(input.departureDate) ?? legs[0]?.on ?? null }];
  const phone = normalizePhoneNumberWithRecovery(input.phone) ?? input.phone.replace(/\s+/g, "");
  // Property order is fixed here, so the JSON is the same whatever order the caller sent its fields in.
  return JSON.stringify({
    company: companyId,
    trip: tripType,
    legs: route.map((l) => [l.from, l.to, l.on]),
    back: tripType === "ROUND_TRIP" ? day(input.returnDate) : null,
    cabin: input.cabinClass,
    adults: Number(input.adults),
    children: Number(input.children),
    infants: Number(input.infants),
    first: collapse(input.firstName),
    last: collapse(input.lastName),
    email: input.email?.trim() ? input.email.trim().toLowerCase() : null,
    phone,
  });
}

export type IdentityKeyState = { state: "ok"; key: Buffer } | { state: "missing" } | { state: "invalid" };

/** LEAD_IDENTITY_KEY: base64 of at least 32 random bytes (`openssl rand -base64 32`). Never echoed. */
export function leadIdentityKey(env: Record<string, string | undefined> = process.env): IdentityKeyState {
  const raw = env.LEAD_IDENTITY_KEY?.trim();
  if (!raw) return { state: "missing" };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return { state: "invalid" };
  const key = Buffer.from(raw, "base64");
  return key.length >= 32 ? { state: "ok", key } : { state: "invalid" };
}

let warned = false;
/** The fingerprint of a request, or null when no usable key is configured (a fixed, value-free line is logged once per process). */
export function coreRequestHash(input: IdentityInput, companyId: string, env: Record<string, string | undefined> = process.env): string | null {
  const key = leadIdentityKey(env);
  if (key.state !== "ok") {
    if (!warned) {
      warned = true;
      console.error(`[lead-identity] possible-duplicate detection is OFF: LEAD_IDENTITY_KEY is ${key.state === "missing" ? "not set" : "not a valid key"}`);
    }
    return null;
  }
  return `${IDENTITY_VERSION}:${createHmac("sha256", key.key).update(`lead-core-identity|${IDENTITY_VERSION}|${canonicalCoreIdentity(input, companyId)}`).digest("hex")}`;
}

/** Test hook: the once-per-process warning. */
export function resetLeadIdentityWarning(): void {
  warned = false;
}
