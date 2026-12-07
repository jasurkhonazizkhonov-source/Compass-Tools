import { prisma } from "@/lib/prisma";
import { canViewLeads } from "@/lib/permissions";
import { leadVisibilityWhere, type Viewer } from "@/server/visibility";

/**
 * Which of these leads the viewer may actually open. The Quotes and Bookings lists link a customer's name to the lead the record really belongs to (its own lead id,
 * never a guess from a name or an address); a link is drawn only for a lead the lead page would show, so nobody is sent to a page that answers "not found".
 * The decision is made here, on the server, by the same rule the lead page itself applies (the Leads area plus lead visibility); the page repeats the check when it is
 * opened. Anything else (no lead, no access, nobody signed in) gets no link and the name stays plain text.
 */
export async function linkableLeadIds(viewer: Viewer, leadIds: Array<string | null | undefined>): Promise<Set<string>> {
  const wanted = [...new Set(leadIds.filter((id): id is string => typeof id === "string" && id.length > 0))];
  if (wanted.length === 0 || !viewer || !canViewLeads(viewer.role)) return new Set();
  const rows = await prisma.lead.findMany({ where: { AND: [{ id: { in: wanted } }, leadVisibilityWhere(viewer)] }, select: { id: true } });
  return new Set(rows.map((r) => r.id));
}
