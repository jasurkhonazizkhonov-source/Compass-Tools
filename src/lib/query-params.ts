// Values taken from the address bar are whatever the visitor typed. These helpers keep an odd one from reaching the database, where it would fail the whole
// page with a server error: a null byte (PostgreSQL refuses it in any text), a page number that is not a small positive whole number, or a filter value that is
// not one of the column's choices. An unusable value is ignored, as if it had not been given.

type SearchParamRecord = Record<string, string | string[] | undefined>;

/** The same record with null bytes removed from every value. */
export function cleanSearchParams<T extends SearchParamRecord>(sp: T): T {
  const clean = (value: string) => value.replaceAll("\u0000", "");
  return Object.fromEntries(Object.entries(sp).map(([key, value]) => [key, Array.isArray(value) ? value.map(clean) : typeof value === "string" ? clean(value) : value])) as T;
}

/** Far beyond any real list; keeps the database offset a safe number. */
const MAX_PAGE = 1_000_000;

/** A page number: a whole number from 1; anything else is page 1. */
export function resolvePage(value: unknown): number {
  const page = typeof value === "string" ? Number(value) : value;
  return typeof page === "number" && Number.isInteger(page) && page >= 1 && page <= MAX_PAGE ? page : 1;
}

/** The value if it is one of the allowed choices. */
export function pickOne<T extends string>(value: unknown, allowed: readonly T[] | Record<string, T>): T | undefined {
  const choices: readonly T[] = Array.isArray(allowed) ? allowed : Object.values(allowed);
  return typeof value === "string" ? choices.find((choice) => choice === value) : undefined;
}
