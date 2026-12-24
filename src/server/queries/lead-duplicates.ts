import { prisma } from "@/lib/prisma";
import { leadVisibilityWhere, type Viewer } from "@/server/visibility";

// What the lead pages show about possible duplicates (src/server/lead-identity.ts). A link is only offered to a lead the viewer may open, by the same visibility rule as the
// lead page itself: a restricted viewer sees that a lead is marked, never a link to (or the name of) a lead that is not theirs.

const WHO = { id: true, createdAt: true, contact: { select: { firstName: true, lastName: true } } } as const;

export async function getLeadDuplicateLinks(leadId: string, possibleDuplicateOfId: string | null, viewer: Viewer) {
  const visible = leadVisibilityWhere(viewer);
  const [original, repeats] = await Promise.all([
    possibleDuplicateOfId ? prisma.lead.findFirst({ where: { id: possibleDuplicateOfId, ...visible }, select: WHO }) : Promise.resolve(null),
    prisma.lead.findMany({ where: { possibleDuplicateOfId: leadId, ...visible }, orderBy: { createdAt: "asc" }, take: 10, select: WHO }),
  ]);
  return { original, originalNotVisible: possibleDuplicateOfId !== null && original === null, repeats };
}

/** Of these marked leads' originals, the ones the viewer may open (one query for a whole page of the Leads list). */
export async function visibleOriginalIds(originalIds: string[], viewer: Viewer): Promise<Set<string>> {
  if (originalIds.length === 0) return new Set();
  const rows = await prisma.lead.findMany({ where: { id: { in: [...new Set(originalIds)] }, ...leadVisibilityWhere(viewer) }, select: { id: true } });
  return new Set(rows.map((r) => r.id));
}
