import { prisma } from "@/lib/prisma";
import { resolveLeadOrigin, type LeadOrigin } from "@/lib/lead-origin";
import { leadVisibilityWhere, type Viewer } from "@/server/visibility";

/**
 * How ONE lead came to exist (see lib/lead-origin.ts), for the viewer who may see that lead: the lead's own first "Lead created" activity and whether the lead carries a
 * record only the website produces. Read-only and lead-scoped; nothing from the submission itself (no address, no location) is selected here.
 * Returns null for a lead the viewer cannot see, exactly like every other lead-scoped query.
 */
export async function getLeadOrigin(leadId: string, viewer: Viewer): Promise<LeadOrigin | null> {
  if (!viewer) return null;
  const lead = await prisma.lead.findFirst({
    where: { id: leadId, ...leadVisibilityWhere(viewer) },
    select: {
      submissionInfo: { select: { id: true } },
      ingestFingerprint: { select: { leadId: true } },
      submissionRevisions: { take: 1, select: { id: true } },
      activities: { where: { type: "LEAD_CREATED" }, orderBy: { createdAt: "asc" }, take: 1, select: { actorId: true, description: true, actor: { select: { fullName: true } } } },
    },
  });
  if (!lead) return null;
  const first = lead.activities[0];
  return resolveLeadOrigin({
    creation: first ? { actorId: first.actorId, actorName: first.actor?.fullName ?? null, description: first.description } : null,
    hasWebsiteRecord: !!lead.submissionInfo || !!lead.ingestFingerprint || lead.submissionRevisions.length > 0,
  });
}
