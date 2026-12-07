import type { LeadSource } from "@/generated/prisma/client";

/**
 * HOW a lead came to exist, which is not the same as its Source.
 *
 * `Lead.source` is the channel the customer came through (Website, Incoming Call, E-mail, Referral ...). An agent who types in a lead for a customer who found the
 * company through the website chooses "Website", and the field was even preset to it, so reading "Website" as "the website form created this lead" labelled
 * hand-entered leads as website submissions. What actually happened is recorded where it happened:
 *
 *   * a person created it in the CRM  -> its "Lead created" activity names that person (actor);
 *   * the website created it          -> that activity has no actor, and the lead carries what only the website's request produces: the submission row (IP and
 *                                        location), the request fingerprint of the authenticated API, or a stored version of the request.
 *
 * Nothing is inferred from the source, a name or an address, and nothing is invented: a lead with neither record is "other" (creator not recorded).
 */
export type LeadOrigin =
  | { kind: "manual"; creatorName: string | null }
  | { kind: "website" }
  | { kind: "other" };

export type LeadCreationRecord = { actorId: string | null; actorName: string | null; description: string };

export type LeadOriginEvidence = {
  /** The lead's own first "Lead created" activity, or null when it has none (older data). */
  creation: LeadCreationRecord | null;
  /** The lead has a submission row, an API request fingerprint or a stored website request version. */
  hasWebsiteRecord: boolean;
};

export function resolveLeadOrigin(evidence: LeadOriginEvidence): LeadOrigin {
  const { creation, hasWebsiteRecord } = evidence;
  if (creation?.actorId) return { kind: "manual", creatorName: creation.actorName?.trim() || null };
  if (hasWebsiteRecord || (creation && /\bfrom website\b/i.test(creation.description))) return { kind: "website" };
  return { kind: "other" };
}

/** The "Source" shown beside a hand-entered lead: where the customer came from, labelled as such. */
export function originHeading(origin: LeadOrigin, sourceLabel: string): string {
  if (origin.kind === "manual") return "Lead Created Manually";
  if (origin.kind === "website") return "Lead Captured from Website";
  return `Lead Created — ${sourceLabel}`;
}

export type { LeadSource };
