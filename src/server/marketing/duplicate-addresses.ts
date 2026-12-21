import { prisma } from "@/lib/prisma";
import { marketableSubscriberWhere } from "@/lib/subscriber-opt-in";

/**
 * One newsletter per address. Every writer stores addresses in lower case and (companyId, email) is unique, but older rows that differ only in letter case would each be a
 * "subscriber" of their own and be mailed twice. These are the ids of the marketable rows that repeat the address of an earlier marketable row: leave them out of a send.
 */
export async function duplicateAddressSubscriberIds(companyId: string): Promise<string[]> {
  const bases = (marketableSubscriberWhere(companyId).consentBasis as { in: string[] }).in;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM (
      SELECT "id", ROW_NUMBER() OVER (PARTITION BY LOWER(BTRIM("email")) ORDER BY "id") AS n
      FROM "Subscriber"
      WHERE "companyId" = ${companyId} AND "status" = 'SUBSCRIBED' AND "consentBasis"::text = ANY(${bases})
    ) ranked
    WHERE n > 1
  `;
  return (rows ?? []).map((r) => r.id);
}
