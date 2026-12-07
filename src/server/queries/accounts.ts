import { prisma } from "@/lib/prisma";
import type { AccountRole } from "@/generated/prisma/client";
import { canManageAccounts } from "@/lib/permissions";
import { formatSignInLocation } from "@/server/auth/sign-in-context";
import { describeLocationSource } from "@/server/geo/geoip-attribution";

/**
 * Every field on every Account IN ONE COMPANY — the full, unfiltered
 * roster. Used by the admin-only /users management page, which must
 * continue to see and manage EVERY account regardless of its
 * accountsVisible preference (a hidden account is never deleted — it is only
 * left out of current-team views — so Admin user-management must never lose
 * sight of it). Do NOT
 * use this for the general-purpose /accounts directory — use
 * getAccountsDirectory below instead, which excludes hidden accounts at
 * the query level. Always scoped by companyId — an Admin/Manager must
 * never see another company's staff roster (see the Company model's
 * comment in schema.prisma).
 */
export async function getAllAccounts(companyId: string) {
  return prisma.account.findMany({ where: { companyId }, orderBy: { fullName: "asc" } });
}

export type AccountSignInDetails = {
  lastSignInAt: Date | null;
  /** The FULL address the latest successful sign-in came from. Administrator-only; never returned for any other role. */
  ip: string | null;
  /** "City, Region, Country" — approximate, resolved from the sign-in IP (platform geo headers or the local geolocation database); null when none could be resolved. */
  location: string | null;
  /** Which database/header produced `location` (e.g. "DBIP-City-Lite (2026-11-01)"); null when there is no location or it predates this record. */
  locationSource: string | null;
  /** Tooltip text: that the location is an estimate, and where it came from. Null when there is nothing to add. */
  locationNote: string | null;
  /** The stored parts of the location, for the Users table to show separately (each only when it was actually resolved; nothing is invented). */
  city: string | null;
  region: string | null;
  country: string | null;
  countryCode: string | null;
  timeZone: string | null;
  /** Finer detail from the local database, when it supplied it. */
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
  accuracyRadiusKm: number | null;
  /** What the local database lookup answered; null when no lookup was recorded. */
  geoStatus: string | null;
};

/**
 * Latest successful CRM sign-in per account (time, full IP, approximate location) for the Users page.
 *
 * Administrator-only AT THE QUERY: the viewer's role is checked here, so a caller that forgets to gate its page still gets
 * an empty map, never data. These columns are omitted from every other Prisma read (see the global omit in lib/prisma.ts)
 * and are opted into only below. Distinct from Account.location, which is the Admin-ASSIGNED work location.
 */
export async function getAccountSignInDetails(viewer: { role: AccountRole; companyId: string } | null | undefined): Promise<Map<string, AccountSignInDetails>> {
  const out = new Map<string, AccountSignInDetails>();
  if (!viewer || !canManageAccounts(viewer.role)) return out;
  const rows = await prisma.account.findMany({
    where: { companyId: viewer.companyId },
    select: { id: true, lastSignInAt: true, lastSignInIp: true, lastSignInCity: true, lastSignInRegion: true, lastSignInCountry: true, lastSignInCountryCode: true, lastSignInTimeZone: true, lastSignInLocationSource: true, lastSignInLocationAt: true, lastSignInPostalCode: true, lastSignInLatitude: true, lastSignInLongitude: true, lastSignInAccuracyKm: true, lastSignInGeoStatus: true },
  });
  for (const r of rows) {
    const location = formatSignInLocation({ city: r.lastSignInCity, region: r.lastSignInRegion, country: r.lastSignInCountry, countryCode: r.lastSignInCountryCode });
    out.set(r.id, {
      lastSignInAt: r.lastSignInAt,
      ip: r.lastSignInIp,
      location,
      locationSource: location ? r.lastSignInLocationSource : null,
      locationNote: location ? describeLocationSource(r.lastSignInLocationSource, r.lastSignInLocationAt) : null,
      city: r.lastSignInCity,
      region: r.lastSignInRegion,
      country: r.lastSignInCountry,
      countryCode: r.lastSignInCountryCode,
      timeZone: r.lastSignInTimeZone,
      postalCode: r.lastSignInPostalCode,
      latitude: r.lastSignInLatitude,
      longitude: r.lastSignInLongitude,
      accuracyRadiusKm: r.lastSignInAccuracyKm,
      geoStatus: r.lastSignInGeoStatus,
    });
  }
  return out;
}

/**
 * The general, read-only /accounts directory every authenticated CRM user
 * can see (Pass 11 Part 1). Excludes any account an Admin has hidden via
 * accountsVisible=false — enforced HERE, at the database query, not via
 * client-side/CSS filtering, so a hidden account's row is never present in
 * the page's data at all (search, the Online Only filter, and any future
 * filter on this page all inherit the exclusion for free, since they all
 * operate on this same already-filtered list). Same companyId scoping as
 * getAllAccounts.
 */
export async function getAccountsDirectory(companyId: string) {
  return prisma.account.findMany({ where: { companyId, accountsVisible: true }, orderBy: { fullName: "asc" } });
}
