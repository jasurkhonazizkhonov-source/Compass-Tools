/**
 * "The same text, ignoring letter case" as a Prisma string filter - for e-mail addresses and other values that must match EXACTLY.
 *
 * Never use `{ equals: value, mode: "insensitive" }` for this: on PostgreSQL Prisma turns it into ILIKE without escaping, so `_` and `%` in the value are
 * wildcards ("a_i@example.com" also matches "ali@example.com"). The `in` form compares lower-cased text for equality.
 */
export function sameText(value: string): { in: string[]; mode: "insensitive" } {
  return { in: [value], mode: "insensitive" };
}
