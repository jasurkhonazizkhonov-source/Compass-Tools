// The "Last sign-in location" cell of the Administrator-only Users table. Presentational only: it is given what the Administrator-only query returned (queries/accounts.ts
// getAccountSignInDetails, which returns nothing at all to any other role), so it can never widen who sees a location.
//
// What it shows, only where it exists (nothing is invented): "City, Region, Country (CC)", postal code, estimated coordinates with their radius, time zone, and the source of
// the estimate. A location that is only a country says so ("City not determined") instead of leaving the reader to wonder whether the city was lost, and an empty result says why
// when that was recorded. It is an estimate of where the NETWORK is, never of where a person is.
import { geoCoordinates, geoSourceDescription, geoStatusNote, type GeoDetailFields } from "@/lib/geo-display";

export type SignInLocationDetails = GeoDetailFields & {
  city: string | null;
  region: string | null;
  country: string | null;
  countryCode: string | null;
  timeZone: string | null;
  /** e.g. "DBIP-City-Lite (2026-11-01)". */
  source: string | null;
  /** Tooltip sentence: approximate, and where it came from. */
  note: string | null;
};

/** "Frankfurt am Main, Hesse, Germany (DE)": the parts that exist, a repeated neighbour dropped ("Singapore, Singapore"), the country code beside the country name. */
export function formatLocationLine(d: Pick<SignInLocationDetails, "city" | "region" | "country" | "countryCode">): string | null {
  const countryPart = d.country && d.countryCode ? `${d.country} (${d.countryCode})` : d.country ?? d.countryCode;
  const parts = [d.city, d.region, countryPart]
    .map((p) => p?.trim())
    .filter((p): p is string => !!p)
    .filter((p, i, all) => i === 0 || p.toLowerCase() !== all[i - 1].toLowerCase());
  return parts.length > 0 ? parts.join(", ") : null;
}

export function SignInLocationCell({ details, signedIn }: { details: SignInLocationDetails | undefined; signedIn: boolean }) {
  const line = details ? formatLocationLine(details) : null;
  const statusNote = geoStatusNote(details?.geoStatus);
  if (!details || !line) {
    return (
      <div className="text-muted-foreground">
        <span>{signedIn ? "Location unavailable" : "—"}</span>
        {signedIn && statusNote && (
          <div className="text-[11px]" data-testid="last-sign-in-status">
            {statusNote}
          </div>
        )}
      </div>
    );
  }
  const cityKnown = !!details.city;
  const coordinates = geoCoordinates(details);
  return (
    <div className="space-y-0.5" title={details.note ? `${line} — ${details.note}` : line}>
      <div data-testid="last-sign-in-place">{line}</div>
      {!cityKnown && (
        <div className="text-[11px] text-muted-foreground" data-testid="last-sign-in-city-missing">
          City not determined (country-level result)
        </div>
      )}
      {details.postalCode && (
        <div className="text-[11px] text-muted-foreground" data-testid="last-sign-in-postal">
          Postal code: {details.postalCode}
        </div>
      )}
      {coordinates && (
        <div className="text-[11px] text-muted-foreground" data-testid="last-sign-in-coordinates">
          Coordinates: {coordinates}
        </div>
      )}
      {details.timeZone && (
        <div className="text-[11px] text-muted-foreground" data-testid="last-sign-in-timezone">
          Time zone: {details.timeZone}
        </div>
      )}
      {details.source && (
        <div className="text-[11px] text-muted-foreground" data-testid="last-sign-in-source">
          Source: {geoSourceDescription(details.source)}
        </div>
      )}
      {statusNote && (
        <div className="text-[11px] text-muted-foreground" data-testid="last-sign-in-status">
          {statusNote}
        </div>
      )}
    </div>
  );
}
