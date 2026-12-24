import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { resolveContactForNewLead } from "@/server/contact-resolution";
import { distributeNewWebsiteLead } from "@/server/actions/lead-queue";
import { logActivity } from "@/server/activity-log";
import { resolveAirportCodes } from "@/server/queries/reference-data";
import { normalizePhoneNumberWithRecovery } from "@/lib/phone";
import { MAX_LEAD_SEGMENTS } from "@/lib/lead-itinerary";
import { deriveWebsiteLeadId } from "@/server/website-lead-id";
import { safeErrorTag } from "@/lib/safe-error-log";
import { coreRequestHash, DUPLICATE_WINDOW_MS } from "@/server/lead-identity";
import { Prisma, type LeadStatus } from "@/generated/prisma/client";

// The ONE implementation of "a customer's flight request arrives from the company website and becomes a CRM Lead". It is shared by
//   • POST /api/public/lead-capture            (browser-facing, unauthenticated by design, company chosen by the payload), and
//   • POST /api/v1/website/flight-inquiries    (server-to-server, authenticated, company fixed by the credential),
// so contact de-duplication, ownership, status, multi-city legs, airports, activity and queue distribution can never drift apart.
// Plain server-only module (NOT "use server"): nothing here is an RPC endpoint, and it trusts its caller to have authenticated the
// request and chosen the company.

/** The request fields common to both entry points. `companyId` is deliberately NOT here: each entry point decides the company itself. */
export const flightInquiryBase = z.object({
  firstName: z.string().min(1).max(200),
  lastName: z.string().min(1).max(200),
  phone: z.string().min(1).max(50),
  email: z.string().trim().email().optional(),

  // Airports are submitted by IATA code (what a public form can reasonably collect), resolved to the internal Airport row server-side
  // below — never trusted as a raw internal id.
  departureAirportIata: z.string().length(3).optional(),
  arrivalAirportIata: z.string().length(3).optional(),
  departureDate: z.string().optional(),
  // A multi-city request's ordered legs. Optional and additive: a form that only sends the single departure/arrival pair above keeps
  // working exactly as before. When this is present with more than one leg (or with tripType MULTI_CITY) every leg is stored, in
  // order, and shown in the CRM's Travel Request — none is collapsed into the first route.
  segments: z
    .array(
      z.object({
        departureAirportIata: z.string().length(3),
        arrivalAirportIata: z.string().length(3),
        departureDate: z.string().optional(),
      })
    )
    .min(1)
    .max(MAX_LEAD_SEGMENTS)
    .optional(),
  returnDate: z.string().optional(),
  tripType: z.enum(["ONE_WAY", "ROUND_TRIP", "MULTI_CITY"]).default("ROUND_TRIP"),
  cabinClass: z.enum(["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"]).default("ECONOMY"),
  adults: z.number().min(1).max(20).default(1),
  children: z.number().min(0).max(20).default(0),
  infants: z.number().min(0).max(20).default(0),

  datesFlexible: z.boolean().optional(),
  // How far the dates can move, as the customer chose it: 0 = exact dates, 1-3 = days either side. Optional and additive: a form that only knows the Boolean above keeps
  // working exactly as before (the value is then stored as "not stated"). When both are sent they must agree (flexible if and only if more than 0 days).
  dateFlexibilityDays: z.number().int().min(0).max(3).optional(),
  preferredAirline: z.string().max(200).optional(),
  approximateBudget: z.number().positive().optional(),
  // ISO 4217 code of the currency the budget was entered in — kept with the submission details, never mixed into the amount.
  budgetCurrency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
  // The form's per-submission key (random, minted by the website per mounted form). The Lead id is derived from it, so a retry or
  // repeat of the SAME submission — through either endpoint or the website's direct write — is a no-op that returns the existing lead.
  submissionId: z.string().trim().min(8).max(200).regex(/^[A-Za-z0-9._-]+$/).optional(),
  additionalNotes: z.string().max(5000).optional(),
});

export type FlightInquiry = z.infer<typeof flightInquiryBase>;

/**
 * The flexibility a request means, from the two fields it may carry. `dateFlexibilityDays` (0-3) is the choice itself and implies the Boolean; with only the Boolean
 * (an older website bundle, the public capture form) the number stays "not stated" (null) - it is never invented from a Boolean.
 */
export function resolveFlexibility(data: { datesFlexible?: boolean; dateFlexibilityDays?: number }): { flexibleDates: boolean; dateFlexibilityDays: number | null } {
  if (data.dateFlexibilityDays !== undefined) return { flexibleDates: data.dateFlexibilityDays > 0, dateFlexibilityDays: data.dateFlexibilityDays };
  return { flexibleDates: data.datesFlexible ?? false, dateFlexibilityDays: null };
}

/** A refinement for the entry points: the two fields must not contradict each other (exact dates yet "flexible", or 3 days yet "not flexible"). */
export function refineFlexibility(data: { datesFlexible?: boolean; dateFlexibilityDays?: number }, ctx: z.RefinementCtx): void {
  if (data.dateFlexibilityDays !== undefined && data.datesFlexible !== undefined && data.datesFlexible !== data.dateFlexibilityDays > 0) {
    ctx.addIssue({ code: "custom", path: ["dateFlexibilityDays"], message: "dateFlexibilityDays and datesFlexible disagree" });
  }
}

/**
 * Hard-rejects a phone number that cannot be a real, possible number — the same standard the authenticated manual "New Lead" form applies
 * (createLeadSchema in leads.ts). It first attempts the same Excel-mangled-NANP recovery, so a genuine number typed without a "+" is not
 * rejected over a formatting quirk; only something that still cannot be confirmed after that fails.
 */
export function refinePhone(data: { phone: string }, ctx: z.RefinementCtx): void {
  if (!normalizePhoneNumberWithRecovery(data.phone)) {
    ctx.addIssue({ code: "custom", path: ["phone"], message: "That doesn't look like a valid phone number" });
  }
}

/**
 * The STRICT body schema of POST /api/v1/website/flight-inquiries (the route imports it from here so a test can run the very same schema).
 * The idempotency key travels in the Idempotency-Key header only; a body "submissionId" (or "companyId", or anything else unknown) is an
 * error, not silently ignored - the caller should learn about a mistake instead of believing it took effect.
 */
export const websiteFlightInquirySchema = flightInquiryBase.omit({ submissionId: true }).strict().superRefine(refinePhone).superRefine(refineFlexibility);

/**
 * True only for a unique-constraint violation on the Lead table's PRIMARY KEY (its `id`), i.e. another request with the same derived id
 * won the insert. Any other failure - a different unique constraint (say the contact's), a connection error, a timeout, a failed nested
 * write - is NOT a duplicate and must surface as a failure the caller can retry.
 *
 * Shapes confirmed against @prisma/adapter-pg on PostgreSQL (code "P2002", meta.modelName "Lead"): Prisma 7.9.1 reported the constraint's columns under
 * meta.driverAdapterError.cause.constraint.fields (["id"]); Prisma 7.10.1 reports the constraint's NAME instead, under ...constraint.index ("Lead_pkey"). The
 * 7.10.1 shape was found by the real-PostgreSQL concurrency test (a concurrent duplicate answered HTTP 500 because only the old shape was recognised). Both are
 * accepted, and nothing broader: the NAME must be exactly "Lead_pkey" (PostgreSQL's name for this primary key), so a violation of any other unique
 * constraint of the Lead table, or of the nested LeadIngestFingerprint primary key (modelName "LeadIngestFingerprint"), is never mistaken for it.
 * `meta.target` is also honoured in case another engine/driver supplies it. Reads only error metadata, never the message.
 */
export function isLeadIdCollision(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") return false;
  const meta = err.meta as { modelName?: unknown; target?: unknown; driverAdapterError?: { cause?: { constraint?: { fields?: unknown; index?: unknown } } } } | undefined;
  if (meta?.modelName !== "Lead") return false;
  const unquote = (v: unknown) => String(v).replace(/^"|"$/g, "");
  const constraint = meta.driverAdapterError?.cause?.constraint;
  // Prisma 7.10.1+: the constraint is identified by name, and only the primary key's own name counts.
  if (constraint && "index" in constraint && constraint.fields === undefined) return typeof constraint.index === "string" && unquote(constraint.index) === "Lead_pkey";
  const columns = constraint?.fields ?? meta.target;
  if (Array.isArray(columns)) return columns.length === 1 && unquote(columns[0]) === "id";
  return typeof columns === "string" && (unquote(columns) === "id" || columns === "Lead_pkey");
}

/** The travel details a request means: the lead's own columns and its legs. Creation and a later change by the customer use this one mapping. */
export async function websiteLeadTravelFields(data: FlightInquiry) {
  // Resolve IATA codes to real Airport rows — never fabricated, and simply omitted (not an error) when the code doesn't match a known
  // airport, so a typo'd/unsupported code never blocks the whole submission. Goes through the same centralized, self-healing
  // reference-data lookup every other part of the app uses. resolveAirportCodes returns its map keyed by the exact original string
  // passed in, so upper-case once, up front, and reuse that same value for both the resolve call and the lookup.
  const departureIata = data.departureAirportIata?.toUpperCase();
  const arrivalIata = data.arrivalAirportIata?.toUpperCase();
  // Multi-city: more than one leg, or an explicit MULTI_CITY with legs, means the legs ARE the itinerary. (A lone leg on a
  // one-way/round-trip request is just that request's route.) All codes are resolved in one lookup.
  const legs = (data.segments ?? []).map((seg) => ({
    departureIata: seg.departureAirportIata.toUpperCase(),
    arrivalIata: seg.arrivalAirportIata.toUpperCase(),
    departureDate: seg.departureDate,
  }));
  const isMultiCity = legs.length > 1 || (data.tripType === "MULTI_CITY" && legs.length > 0);
  const tripType = isMultiCity ? ("MULTI_CITY" as const) : data.tripType;
  const airportCodes = await resolveAirportCodes(
    [departureIata, arrivalIata, ...(isMultiCity ? legs.flatMap((l) => [l.departureIata, l.arrivalIata]) : [])].filter((c): c is string => !!c)
  );
  // For a multi-city lead the lead-level route mirrors the FIRST leg, so every consumer that only understands one route keeps working.
  const first = isMultiCity ? legs[0] : null;
  const departureAirport = first ? airportCodes[first.departureIata] : departureIata ? airportCodes[departureIata] : null;
  const arrivalAirport = first ? airportCodes[first.arrivalIata] : arrivalIata ? airportCodes[arrivalIata] : null;
  const firstDepartureDate = first ? first.departureDate : data.departureDate;

  return {
    lead: {
      departureAirportId: departureAirport?.id ?? null,
      arrivalAirportId: arrivalAirport?.id ?? null,
      departureDate: firstDepartureDate ? new Date(firstDepartureDate) : null,
      returnDate: isMultiCity || !data.returnDate ? null : new Date(data.returnDate),
      tripType,
      cabinClass: data.cabinClass,
      adults: data.adults,
      children: data.children,
      infants: data.infants,
      ...resolveFlexibility(data),
      preferredAirline: data.preferredAirline ?? null,
      budget: data.approximateBudget ?? null,
      notes: data.additionalNotes ?? null,
    },
    segments: isMultiCity
      ? legs.map((l, i) => ({
          sequence: i + 1,
          departureAirportId: airportCodes[l.departureIata]?.id ?? null,
          arrivalAirportId: airportCodes[l.arrivalIata]?.id ?? null,
          departureDate: l.departureDate ? new Date(l.departureDate) : null,
        }))
      : [],
  };
}

/** Drops the empty values of a mapping, except the flexibility choice, whose "not stated" is itself stored. */
const leaveUnset = <T extends object>(values: T) => Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== null || key === "dateFlexibilityDays")) as T;

export type CreateWebsiteLeadResult = { status: "created"; id: string; possibleDuplicateOfId?: string } | { status: "duplicate"; id: string } | { status: "failed" };

/**
 * Serialises everything that must not interleave: the same core identity (so ten simultaneous copies see each other's original) and the same phone number or e-mail
 * address (so two requests cannot each create the contact). Transaction-scoped advisory locks, taken in sorted order so two requests that share some keys can never
 * wait on each other in a circle, and released by the commit or rollback.
 */
async function lockForIntake(tx: Prisma.TransactionClient, keys: string[]): Promise<void> {
  for (const key of [...new Set(keys)].sort()) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }
}

/**
 * Creates the Lead (and its Contact, status history, submission information and every multi-city leg) for one website flight request.
 *
 * `idempotency` is optional extra bookkeeping for the authenticated API: when given, a fingerprint row is written in the SAME insert as
 * the Lead, so a later retry can tell "same request again" from "same key, different request".
 *
 * Possible duplicates: a request whose core identity (src/server/lead-identity.ts) equals that of an ORIGINAL lead created less than 30 minutes ago is still saved as
 * its own lead (the website needs a lead for the new key), but is linked to that original and is neither offered through the queue nor assigned independently. Look-up,
 * contact resolution and creation happen in ONE transaction behind advisory locks. A repeat of the same Idempotency-Key is answered first and is never "a duplicate".
 */
export async function createWebsiteFlightLead(params: {
  data: FlightInquiry;
  companyId: string;
  submissionInfo: Prisma.LeadSubmissionInfoCreateWithoutLeadInput | undefined;
  idempotency?: { requestHash: string; source: string };
  /** The first version of the request, kept so the customer can change it later (src/server/website-lead-update.ts). */
  firstVersion?: { bodySha256: string; data: Prisma.InputJsonValue };
}): Promise<CreateWebsiteLeadResult> {
  const { data, companyId, submissionInfo, idempotency, firstVersion } = params;

  const travel = await websiteLeadTravelFields(data);
  const identityHash = coreRequestHash(data, companyId);

  // Idempotency: a submission key fixes the Lead's primary key. An already-saved submission returns that lead before anything else is
  // written (no second contact, lead, segments, submission row, activity or queue entry).
  const derivedLeadId = data.submissionId ? deriveWebsiteLeadId(data.submissionId) : undefined;
  if (derivedLeadId) {
    const existing = await prisma.lead.findUnique({ where: { id: derivedLeadId }, select: { id: true } });
    if (existing) return { status: "duplicate", id: existing.id };
  }

  try {
    const phoneKey = normalizePhoneNumberWithRecovery(data.phone) ?? data.phone.trim();
    const outcome = await prisma.$transaction(
      async (tx) => {
        await lockForIntake(tx, [
          ...(identityHash ? [`lead-identity:${identityHash}`] : []),
          `contact-phone:${companyId}:${phoneKey}`,
          ...(data.email?.trim() ? [`contact-email:${companyId}:${data.email.trim().toLowerCase()}`] : []),
        ]);

        // A concurrent request with the same key may have saved the lead while this one waited for the lock.
        if (derivedLeadId) {
          const saved = await tx.lead.findUnique({ where: { id: derivedLeadId }, select: { id: true } });
          if (saved) return { status: "duplicate" as const, id: saved.id };
        }

        // The ORIGINAL this request repeats, if any: not itself marked, same company and identity, created less than 30 minutes ago (the oldest such lead).
        const original = identityHash
          ? await tx.lead.findFirst({
              where: { coreRequestHash: identityHash, possibleDuplicateOfId: null, createdAt: { gt: new Date(Date.now() - DUPLICATE_WINDOW_MS) }, contact: { companyId } },
              orderBy: { createdAt: "asc" },
              select: { id: true, contactId: true, assignedAgentId: true },
            })
          : null;

        // Same dedup-by-phone/email logic createLead uses for an agent-entered lead — never a second, parallel implementation.
        const { contactId, isNewContact } = await resolveContactForNewLead(data.phone, data.email, { firstName: data.firstName, lastName: data.lastName }, companyId, tx);
        if (isNewContact) {
          await logActivity({ contactId, type: "CONTACT_CREATED", description: "Contact created from website lead capture" }, tx);
        }

        // Same ownership rule createLead applies: a lead against an EXISTING Contact always belongs to that Contact's current owner — a
        // repeat website submission from the same customer must never be treated as an unowned new lead for the queue to hand out.
        // A possible duplicate follows its original's agent instead, so two agents never call one customer.
        const matchedContact = isNewContact ? null : await tx.contact.findUnique({ where: { id: contactId }, select: { ownerId: true } });
        const assignedAgentId = original?.assignedAgentId ?? matchedContact?.ownerId ?? undefined;
        const initialStatus: LeadStatus = assignedAgentId ? "ACCEPTED" : "ATTEMPTING_TO_CONTACT";

        const lead = await tx.lead.create({
          data: {
            ...(derivedLeadId ? { id: derivedLeadId } : {}),
            contactId,
            // A new row leaves what was not given unset (a change by the customer writes it as empty instead: it has to clear what was there before).
            ...leaveUnset(travel.lead),
            ...(travel.segments.length ? { segments: { create: travel.segments.map(leaveUnset) } } : {}),
            source: "WEBSITE",
            priority: "MEDIUM",
            assignedAgentId,
            status: initialStatus,
            statusHistory: { create: [{ toStatus: initialStatus }] },
            ...(identityHash ? { coreRequestHash: identityHash } : {}),
            ...(original ? { possibleDuplicateOfId: original.id } : {}),
            // The creation activity is part of the SAME insert: the Lead exists if and only if its LEAD_CREATED activity does, so a retry
            // after a failed attempt can never leave a lead with no activity (or, the other way round, an activity for a lead that was not saved).
            activities: {
              create: [
                { contactId, type: "LEAD_CREATED", description: "Lead created from website" },
                ...(original ? [{ contactId, type: "LEAD_POSSIBLE_DUPLICATE", description: "Possible duplicate: the same trip and customer as an earlier request received less than 30 minutes before. See the original lead." }] : []),
              ],
            },
            ...(submissionInfo ? { submissionInfo: { create: submissionInfo } } : {}),
            ...(idempotency ? { ingestFingerprint: { create: { requestHash: idempotency.requestHash, source: idempotency.source } } } : {}),
            ...(firstVersion ? { submissionRevisions: { create: [{ revision: 1, bodySha256: firstVersion.bodySha256, data: firstVersion.data, outcome: "created", createdContact: isNewContact }] } } : {}),
          },
          select: { id: true },
        });
        if (original) {
          await logActivity({ leadId: original.id, contactId: original.contactId, type: "LEAD_POSSIBLE_DUPLICATE", description: "Possible duplicate: a new request with the same trip and customer was received. It is recorded as a separate lead linked to this one." }, tx);
        }
        return { status: "created" as const, id: lead.id, possibleDuplicateOfId: original?.id, assigned: assignedAgentId !== undefined };
      },
      { timeout: 20_000, maxWait: 15_000 }
    );

    if (outcome.status === "duplicate") return { status: "duplicate", id: outcome.id };
    // Best-effort — a cron sweep (/api/cron/leads) also picks up any WEBSITE-sourced, unassigned, never-queued lead, so a failure here
    // never loses the lead, only delays its distribution. A first-time Contact's ownership is never decided here; the REAL "assign the
    // Contact once its Lead is actually accepted" logic lives in acceptLeadOffer (src/server/actions/lead-queue.ts).
    // A possible duplicate is never offered: it waits for its original (acceptLeadOffer hands it to the same agent).
    if (!outcome.assigned && !outcome.possibleDuplicateOfId) {
      await distributeNewWebsiteLead(outcome.id).catch(() => undefined);
    }
    return { status: "created", id: outcome.id, ...(outcome.possibleDuplicateOfId ? { possibleDuplicateOfId: outcome.possibleDuplicateOfId } : {}) };
  } catch (err) {
    // A concurrent duplicate of the same submission loses on the Lead primary key: that is success, not an error. ONLY that exact
    // violation counts (confirmed again by reading the row); any other failure - even if a lead with this id happens to exist - is a
    // failure, so it is never reported as "this submission was already saved" when it was not what stopped this insert.
    if (derivedLeadId && isLeadIdCollision(err)) {
      const existing = await prisma.lead.findUnique({ where: { id: derivedLeadId }, select: { id: true } }).catch(() => null);
      if (existing) return { status: "duplicate", id: existing.id };
    }
    // The cause used to vanish here, so a "failed" answer (HTTP 500) could not be told from a database outage in the logs. Only the error class and Prisma code
    // are logged (safeErrorTag), never a message, a value or a query.
    console.error(`[lead-intake] could not save the lead (${safeErrorTag(err)})`);
    return { status: "failed" };
  }
}
