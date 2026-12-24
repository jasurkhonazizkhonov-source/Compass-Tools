"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getCurrentAccount } from "@/lib/dev-session";
import { logActivity } from "@/server/activity-log";
import { safeErrorTag } from "@/lib/safe-error-log";
import { offerAddressesToSubscribers } from "@/server/subscriber-opt-in";
import { SUBSCRIBE_LEAD_LABEL, type SubscribeOutcome } from "@/lib/subscriber-opt-in";
import { flexibilityDaysAfterToggle } from "@/lib/date-flexibility";
import { distributeNewWebsiteLead } from "@/server/actions/lead-queue";
import { addContactPhone, addContactEmail } from "@/server/actions/contacts";
import { searchContacts } from "@/server/queries/contacts";
import { canReassignLeads, canDeleteLead, canChangeBookedLeadStatus, canEditContactDetails, canViewLeads, canViewContacts } from "@/lib/permissions";
import { leadVisibilityWhere, contactVisibilityWhere } from "@/server/visibility";
import { sendLeadReassignmentEmails } from "@/server/reassignment-email";
import { applyLeadStatusChange } from "@/server/lead-status-change";
import { runAfterResponse } from "@/lib/run-after-response";
import { storageKeysForLeads, purgeStorageObjects } from "@/server/attachments/cleanup";
import { sendCrmEmail } from "@/server/email/crm-email";
import { isExpectedActionError } from "@/lib/expected-action-error";
import type { EmailSendAnswer } from "@/lib/email-composer";
import { getEmailViewer, resolveSendRecipients } from "@/server/privacy/customer-email";
import { normalizePhoneNumberWithRecovery, phoneCountryMismatch, isSupportedCountry, type CountryCode } from "@/lib/phone";
import { duplicateContactWhere } from "@/lib/contact-matching";
import { leadSegmentsSchema, mirrorFromSegments } from "@/lib/lead-itinerary";
import { resolveContactForNewLead } from "@/server/contact-resolution";
import { Prisma, type LeadStatus } from "@/generated/prisma/client";
import { isSerializationConflict } from "@/server/serialization-conflict";
import { findProtectedRecords, hasProtectedRecords, lockForDeletion, protectedRecordsMessage } from "@/server/deletion-guard";
import { preserveSequenceOptOuts } from "@/server/email-opt-out";
import { optionalIdArgs, optionalTextArgs, requireIdArgs, requireTextArgs } from "@/server/action-args";
import { assertAreaAccess } from "@/server/area-access";
import { checkAccountRateLimit, describeWait, RATE_LIMITS } from "@/server/security/rate-limit";

const createLeadSchema = z
  .object({
    contactId: z.string().optional(),
    firstName: z.string().min(1),
    middleName: z.string().optional(),
    lastName: z.string().min(1),
    phone: z.string().min(1),
    // The country the agent had selected in PhoneInput at submit time —
    // optional (older/other callers of this same schema, e.g. tests, may
    // not send it) but when present, cross-checked below against `phone`'s
    // own embedded calling code. The client already normalizes `phone` to
    // E.164 before sending (see new-lead-dialog.tsx), so this is a
    // server-side re-verification of the same check the UI already
    // performs — never trusting that a direct API caller went through it.
    phoneCountry: z.string().optional(),
    // Required for a manually-created lead — the customer must be
    // reachable by email as well as phone.
    // Required unless an existing customer was pre-selected: a viewer who may only see that customer's MASKED address cannot retype it, and the customer's
    // address on file is already there (see the superRefine below).
    email: z.union([z.literal(""), z.string().trim().email()]),

    // From/To/Departure Date are all required; Return Date is required only
    // when tripType is ROUND_TRIP (enforced below via .superRefine, since
    // it's a cross-field rule zod's per-field validators can't express).
    departureAirportId: z.number({ error: "Departure airport is required" }),
    arrivalAirportId: z.number({ error: "Arrival airport is required" }),
    departureDate: z.string().min(1, "Departure date is required"),
    returnDate: z.string().optional(),
    tripType: z.enum(["ONE_WAY", "ROUND_TRIP", "MULTI_CITY"]),
    cabinClass: z.enum(["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"]),
    adults: z.number().min(1),
    children: z.number().min(0),
    infants: z.number().min(0),
    flexibleDates: z.boolean().optional(),
    preferredAirline: z.string().optional(),
    budget: z.number().optional(),
    notes: z.string().optional(),

    source: z.enum(["WEBSITE", "PHONE", "EMAIL", "WHATSAPP", "FACEBOOK", "INSTAGRAM", "REFERRAL", "OTHER"]),
    // Which existing Contact referred this lead in — only meaningful (and only
    // shown in the UI) when source === "REFERRAL". Optional even then; an
    // agent may know a lead came via referral without knowing which contact.
    referredByContactId: z.string().optional(),
    priority: z.enum(["LOW", "MEDIUM", "HIGH"]),
    assignedAgentId: z.string().optional(),
    // "Add this email address to the subscribers list": only a real true means yes (see offerAddressesToSubscribers for what is never overridden).
    addToSubscribers: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.contactId && !data.email.trim()) {
      ctx.addIssue({ code: "custom", path: ["email"], message: "Email address is required" });
    }
    if (data.tripType === "ROUND_TRIP" && !data.returnDate) {
      ctx.addIssue({ code: "custom", path: ["returnDate"], message: "Return date is required for a round trip" });
    }
    // Part 10 — manual lead creation is agent-entered, low-volume, and
    // immediately correctable, so (unlike the public website-capture path
    // below, which must never lose a real inquiry over a formatting quirk)
    // it hard-rejects a phone number that can't be confirmed at all —
    // mirroring Bulk Contacts' own established error-messaging convention
    // exactly, not inventing a new one. The Excel-mangled-NANP recovery
    // (normalizePhoneNumberWithRecovery) is attempted first so a number
    // like "1 415 325 8565" (no leading "+") is still accepted when it's
    // unambiguously a US/Canada number, without blindly prepending "+" to
    // every number regardless of shape.
    if (!normalizePhoneNumberWithRecovery(data.phone)) {
      ctx.addIssue({
        code: "custom",
        path: ["phone"],
        message: data.phone.trim().startsWith("+")
          ? `"${data.phone}" doesn't look like a valid phone number — please review it`
          : `Can't confirm the country for "${data.phone}" — include a "+" and country code (e.g. +1 for US)`,
      });
    } else if (data.phoneCountry && isSupportedCountry(data.phoneCountry) && phoneCountryMismatch(data.phone, data.phoneCountry as CountryCode)) {
      ctx.addIssue({
        code: "custom",
        path: ["phone"],
        message: "The phone number country code does not match the selected country",
      });
    }
  });

export type CreateLeadInput = z.infer<typeof createLeadSchema>;

// Thin server-action wrapper for the "Referred By" search field in
// NewLeadDialog — resolves the viewer server-side (never trust a
// client-supplied viewer) and delegates to the visibility-scoped query.
export async function searchContactsForReferralAction(query: string, excludeContactId?: string) {
  requireTextArgs(query);
  optionalIdArgs(excludeContactId);
  const actor = await getCurrentAccount();
  // A network endpoint: the page that renders the search field being protected is not enough.
  if (!actor || !(canViewContacts(actor.role) || canViewLeads(actor.role))) return [];
  return searchContacts(query, { id: actor.id, role: actor.role, companyId: actor.companyId }, excludeContactId);
}

// Matches on BOTH the normalized (E.164) form of the incoming phone AND
// the raw string as originally submitted — normalized because that's the
// form all NEW writes are stored in going forward (see @/lib/phone), raw
// as a fallback so this still catches an exact-format match against older
// data that predates normalization. normalizePhoneNumber returns null for
// something that doesn't parse as a real number (e.g. a partial/invalid
// value already caught by client-side validation) — in that case only the
// raw-string condition is used, same as before this normalization existed.
// Company-scoped — matching a Contact belonging to a DIFFERENT company by
// phone/email would both leak that company's customer record into this
// one's "possible duplicate" flow and (via resolveContactForNewLead below)
// let a lead get silently attached to another company's Contact entirely.
export async function findDuplicateContact(phone: string, email: string | undefined) {
  requireTextArgs(phone);
  optionalTextArgs(email);
  const orConditions = duplicateContactWhere(phone, email);
  if (orConditions.length === 0) return null;
  const actor = await getCurrentAccount();
  if (!actor || !(canViewLeads(actor.role) || canViewContacts(actor.role))) return null;

  // The match is company-wide on purpose (a new lead for an existing customer attaches to that customer), so the caller may well not be allowed to see the
  // record. Return ONLY what the New Lead dialog needs: who owns the customer (the new lead goes to them, see createLead's "ownerIsDifferentAgent" rule) and,
  // only when this caller may see the customer, the name. This is a network-callable action: anything more would be readable by anyone who knows one number.
  const match = await prisma.contact.findFirst({
    where: { companyId: actor.companyId, OR: orConditions },
    select: { id: true, firstName: true, lastName: true, owner: { select: { id: true, fullName: true } } },
  });
  if (!match) return null;
  const mayView = !!(await prisma.contact.findFirst({ where: { id: match.id, ...contactVisibilityWhere(actor) }, select: { id: true } }));
  return { firstName: mayView ? match.firstName : null, lastName: mayView ? match.lastName : null, owner: match.owner };
}

export async function createLead(input: CreateLeadInput) {
  const parsed = createLeadSchema.parse(input);
  const actor = await getCurrentAccount();
  // A Contact can never be created without a company to anchor it to (see
  // Contact.companyId's doc comment in schema.prisma) — every real
  // invocation of this action comes from an authenticated CRM session
  // (proxy.ts gates every CRM route), so a missing actor here means the
  // session lapsed mid-request, not a legitimate anonymous submission.
  if (!actor) throw new Error("Not authenticated");
  assertAreaAccess(actor, "leads");

  let contactId = parsed.contactId;
  let isNewContact = false;

  // A pre-selected contactId ("New Lead for Customer" from a Contact's own
  // page) is still client-supplied — it must be a contact this user may open,
  // the same rule that page applies (which also keeps it inside the actor's
  // company). Being in the same company is not enough: a new lead is a write
  // on that customer. An existing customer found by phone or email below is a
  // different path: there the caller knows the customer's own details and the
  // lead goes to the customer's owner.
  if (contactId) {
    const targetContact = await prisma.contact.findFirst({ where: { id: contactId, ...contactVisibilityWhere(actor) }, select: { id: true } });
    if (!targetContact) {
      throw new Error("Contact not found");
    }
  }

  // The referrer's name is shown on the lead afterwards, so naming one is a
  // read of that contact: only a contact the search field could have offered.
  // Checked before anything is created.
  if (parsed.source === "REFERRAL" && parsed.referredByContactId) {
    const referrer = await prisma.contact.findFirst({ where: { id: parsed.referredByContactId, ...contactVisibilityWhere(actor) }, select: { id: true } });
    if (!referrer) {
      throw new Error("Referring contact not found");
    }
  }

  // A client-supplied assignedAgentId is likewise never trusted blindly —
  // must resolve to an active account in the actor's own company. The
  // agent-picker UI is already scoped this way via listLeadEligibleAgents,
  // but that's a UX nicety, not the enforcement.
  if (parsed.assignedAgentId) {
    const targetAgent = await prisma.account.findUnique({ where: { id: parsed.assignedAgentId }, select: { companyId: true, status: true, accountsVisible: true } });
    if (!targetAgent || targetAgent.companyId !== actor.companyId || targetAgent.status !== "ACTIVE") {
      throw new Error("Assigned agent must be an active account in your own company");
    }
    // A hidden account (accountsVisible = false) is not part of the current
    // visible team and cannot be handed NEW work. Exempt: a hidden user
    // creating a lead for themselves (they can still sign in and work).
    if (targetAgent.accountsVisible === false && parsed.assignedAgentId !== actor.id) {
      throw new Error("That account is hidden and cannot be assigned new leads");
    }
    // Handing a brand-new lead directly to someone else at creation time is
    // the same authority as reassigning an existing one — previously
    // ungated here (unlike reassignLead/reassignContact, which both already
    // required this). Assigning to yourself never needs this check.
    if (parsed.assignedAgentId !== actor.id && !canReassignLeads(actor.role)) {
      throw new Error("You are not authorized to assign this lead to another agent");
    }
  }

  if (!contactId) {
    // No contact was pre-selected (the global "New Lead" flow) — match by
    // phone/email first, falling back to creating a new Contact only when
    // neither matches. This is the dedup path §12 requires, made
    // transactional (Serializable isolation + retry) so two concurrent
    // submissions for the same brand-new phone/email can't both pass the
    // find-check and both create a duplicate Contact — the second racer's
    // transaction fails with a serialization conflict (P2034) and retries,
    // at which point it observes the winner's now-committed row instead.
    const resolved = await resolveContactForNewLead(
      parsed.phone,
      parsed.email || undefined,
      {
        firstName: parsed.firstName,
        middleName: parsed.middleName,
        lastName: parsed.lastName,
      },
      actor.companyId,
    );
    contactId = resolved.contactId;
    isNewContact = resolved.isNewContact;
    if (isNewContact) {
      await logActivity({
        contactId,
        actorId: actor?.id,
        type: "CONTACT_CREATED",
        description: "Contact created",
      });
    }
  } else {
    // A contact was pre-selected — e.g. "New Lead for Customer" from that
    // Contact's own page. The existing contact is always preserved and
    // reused (never duplicated just because this is another request from
    // the same customer). If the agent entered a phone/email not already on
    // file for this contact, add it as an ADDITIONAL number/address (this
    // app's data model already supports multiple phones/emails per
    // contact via ContactPhone/ContactEmail) — never overwrite or discard
    // the contact's existing primary value.
    // Attaching a number/address to an EXISTING contact is an edit of that contact's phone/email, so it needs the per-user permission (the same rule the
    // contact actions enforce). Without it the lead is still created - just without adding the extra details to the contact - instead of the permission
    // refusal from addContactPhone/addContactEmail aborting the whole lead creation.
    const mayAttachDetails = canEditContactDetails(actor);
    const normalizedPhone = parsed.phone ? (normalizePhoneNumberWithRecovery(parsed.phone) ?? parsed.phone) : "";
    const existingPhones = mayAttachDetails ? await prisma.contactPhone.findMany({ where: { contactId }, select: { number: true } }) : [];
    if (mayAttachDetails && normalizedPhone && !existingPhones.some((p) => p.number === normalizedPhone)) {
      await addContactPhone({ contactId, number: normalizedPhone, type: "MOBILE", isPrimary: false });
    }
    // An address containing "*" is a masked display value that was echoed back, never a real address to store.
    if (mayAttachDetails && parsed.email && !parsed.email.includes("*")) {
      const existingEmails = await prisma.contactEmail.findMany({ where: { contactId }, select: { email: true } });
      if (!existingEmails.some((e) => e.email === parsed.email)) {
        await addContactEmail({ contactId, email: parsed.email, type: "PERSONAL", isPrimary: false });
      }
    }
  }

  // A contact cannot be recorded as having referred itself — the only real
  // "circular reference" risk with a single-level, single-hop referral
  // pointer. Silently drop rather than reject, since this can only happen
  // via a stale/tampered client value, never a normal UI flow (the search
  // field excludes the pre-selected contact from its own results).
  const referredByContactId =
    parsed.source === "REFERRAL" && parsed.referredByContactId && parsed.referredByContactId !== contactId
      ? parsed.referredByContactId
      : undefined;

  // Lead ownership rule: a lead created against an existing Contact always
  // belongs to that Contact's owner, never to whichever agent happened to
  // create it — the contact "belongs" to their owner, and a second agent
  // submitting a request for the same customer doesn't transfer that
  // relationship. Applies uniformly whether the contact was matched by
  // phone/email (the global "New Lead" flow) or pre-selected ("New Lead for
  // Customer" from the contact's own page) — same rule either way. Only
  // kicks in when the contact HAS an owner and it differs from the current
  // actor; a brand-new contact has no owner yet, so this falls through to
  // the normal assignment behavior below.
  const matchedContact = isNewContact
    ? null
    : await prisma.contact.findUnique({ where: { id: contactId }, select: { ownerId: true, owner: { select: { fullName: true } } } });
  const ownerIsDifferentAgent = !!matchedContact?.ownerId && matchedContact.ownerId !== actor?.id;
  // Below the contact-owner override, a manually-created lead (this action
  // is only ever reached from the authenticated CRM's New Lead dialog —
  // the public website's own lead-capture route builds its Lead row
  // directly and never calls this function, so it's unaffected) defaults
  // to whoever is creating it, so it's never left silently unassigned and
  // then invisible to the agent who just logged it. An explicit pick in
  // the dropdown (already permission-checked above) still wins.
  const assignedAgentId = ownerIsDifferentAgent ? matchedContact!.ownerId! : parsed.assignedAgentId || actor.id;
  const initialStatus: LeadStatus = ownerIsDifferentAgent ? "ACCEPTED" : "ATTEMPTING_TO_CONTACT";

  const lead = await prisma.lead.create({
    data: {
      contactId,
      departureAirportId: parsed.departureAirportId,
      arrivalAirportId: parsed.arrivalAirportId,
      departureDate: parsed.departureDate ? new Date(parsed.departureDate) : undefined,
      returnDate: parsed.returnDate ? new Date(parsed.returnDate) : undefined,
      tripType: parsed.tripType,
      cabinClass: parsed.cabinClass,
      adults: parsed.adults,
      children: parsed.children,
      infants: parsed.infants,
      flexibleDates: parsed.flexibleDates ?? false,
      preferredAirline: parsed.preferredAirline || undefined,
      budget: parsed.budget,
      notes: parsed.notes || undefined,
      source: parsed.source,
      referredByContactId,
      priority: parsed.priority,
      assignedAgentId,
      status: initialStatus,
      statusHistory: {
        create: [{ toStatus: initialStatus, changedById: actor?.id }],
      },
    },
  });

  await logActivity({
    leadId: lead.id,
    contactId,
    actorId: actor?.id,
    type: "LEAD_CREATED",
    description: "Lead created",
    // Pass 6 (§32.D) — the description already read "Lead created" with no
    // way to tell a manually-entered lead from a website submission without
    // separately checking the Lead's own `source` field; kept here too so
    // an Activity-only view (e.g. a future cross-record audit export) has
    // it without a join.
    metadata: { source: parsed.source },
  });

  if (ownerIsDifferentAgent) {
    await logActivity({
      leadId: lead.id,
      contactId,
      actorId: actor?.id,
      type: "LEAD_AUTO_ASSIGNED",
      description: `Lead automatically assigned to ${matchedContact!.owner!.fullName} — this contact is already assigned to them`,
      metadata: { newOwnerId: matchedContact!.ownerId!, newOwnerName: matchedContact!.owner!.fullName },
    });
  }

  // A "newly-captured website lead" is identified by more than just the
  // source field: it must be WEBSITE-sourced AND arrive with no agent
  // already picked (an agent manually logging a website inquiry and
  // assigning it themselves shouldn't get overridden by the queue) AND not
  // already auto-assigned to the matched contact's rightful owner above —
  // the queue distributor must never reassign a lead away from that owner.
  // distributeNewWebsiteLead re-checks queueDistributedAt itself, so this
  // can never double-assign a lead that's already been through the queue.
  if (parsed.source === "WEBSITE" && !parsed.assignedAgentId && !ownerIsDifferentAgent) {
    await distributeNewWebsiteLead(lead.id).catch(() => undefined);
  }

  // A brand-new Contact's owner defaults to whichever agent ends up
  // assigned to this first lead — manually chosen, or (for a website lead)
  // whoever the queue distributor just assigned above. An existing/reused
  // Contact keeps whatever owner it already has; this never overwrites one.
  if (isNewContact) {
    const ownerId = parsed.assignedAgentId
      || (await prisma.lead.findUnique({ where: { id: lead.id }, select: { assignedAgentId: true } }))?.assignedAgentId
      || undefined;
    if (ownerId) {
      await prisma.contact.update({ where: { id: contactId }, data: { ownerId } });
    }
  }

  // The lead is saved; offering the address to the subscribers list is a separate step that can fail or decline (an earlier unsubscribe is never undone) without touching it.
  let subscription: SubscribeOutcome | { error: string } | undefined;
  if (parsed.addToSubscribers === true) {
    try {
      const customer = await prisma.contact.findUnique({ where: { id: contactId }, select: { companyId: true, primaryEmail: true, emails: { select: { email: true }, orderBy: { isPrimary: "desc" }, take: 1 } } });
      // The address typed on the form, or (for a lead on an existing customer) the customer's own primary address on file.
      const address = parsed.email.trim() || customer?.primaryEmail || customer?.emails[0]?.email || null;
      if (customer && actor) {
        subscription = await offerAddressesToSubscribers({ companyId: customer.companyId, addresses: [address], source: "crm_new_lead", actorId: actor.id, wording: SUBSCRIBE_LEAD_LABEL, entity: { type: "Lead", id: lead.id } });
        revalidatePath("/subscriptions");
      }
    } catch (err) {
      console.error(`createLead: subscribers step failed (${safeErrorTag(err)})`);
      subscription = { error: "The lead was created, but the address could not be added to the subscribers list." };
    }
  }

  revalidatePath("/leads");
  revalidatePath("/dashboard");
  revalidatePath(`/contacts/${contactId}`);

  return {
    leadId: lead.id,
    contactId,
    ...(subscription ? { subscription } : {}),
    autoAssignedToOwner: ownerIsDifferentAgent ? { id: matchedContact!.ownerId!, name: matchedContact!.owner!.fullName } : undefined,
  };
}

const DELETE_LEAD_DENIAL = "You are not authorized to delete this lead";

/**
 * Admin/Manager only. Deletes the Lead — cascades to its own Quotes and,
 * through those, their Bookings (schema onDelete: Cascade), but never
 * touches the parent Contact (Lead -> Contact is the other direction of
 * that FK and is never cascaded from a Lead deletion) or the contact's
 * other leads.
 */
export async function deleteLead(leadId: string) {
  requireIdArgs(leadId);
  const actor = await getCurrentAccount();
  if (!actor || actor.status !== "ACTIVE" || !canDeleteLead(actor.role)) {
    await logAuditDenial("LEAD_DELETE_DENIED", "Lead", leadId, actor?.id, "MISSING_PERMISSION");
    throw new Error(DELETE_LEAD_DENIAL);
  }

  const lead = await prisma.lead.findFirst({
    where: { id: leadId, ...leadVisibilityWhere(actor) },
    select: {
      id: true,
      contactId: true,
      _count: { select: { quotes: true } },
    },
  });
  if (!lead) {
    await logAuditDenial("LEAD_DELETE_DENIED", "Lead", leadId, actor.id, "NOT_ACCESSIBLE");
    throw new Error(DELETE_LEAD_DENIAL);
  }

  // The database cascade removes the Lead's attachment rows; read their object keys first so the stored files are removed too.
  const attachmentKeys = await storageKeysForLeads({ leadId: lead.id });
  // The check and the delete are one transaction with the affected rows locked: a booking signed at this very moment is either seen here or cannot be made.
  const kept = await prisma.$transaction(async (tx) => {
    await lockForDeletion(tx, { leadId: lead.id });
    const records = await findProtectedRecords(tx, { leadId: lead.id });
    if (hasProtectedRecords(records)) return records;
    await preserveSequenceOptOuts(tx, { leadId: lead.id }); // an unsubscribe request outlives the lead it arrived through
    await tx.lead.delete({ where: { id: lead.id } });
    return null;
  });
  if (kept) {
    await prisma.auditLog.create({
      data: {
        actorId: actor.id,
        action: "LEAD_DELETE_BLOCKED",
        entityType: "Lead",
        entityId: lead.id,
        metadata: { reason: "PROTECTED_RECORDS", bookings: kept.bookings.map((b) => b.reference), signedQuotes: kept.signedQuotes.map((q) => q.number), signedForms: kept.signedForms, paymentCards: kept.paymentCards, paymentCharges: kept.paymentCharges },
      },
    });
    // Returned, not thrown: production hides the text of a thrown action error, and the person must be told why.
    return { error: protectedRecordsMessage("lead", kept) };
  }
  await purgeStorageObjects(attachmentKeys, { actorId: actor.id, reason: "LEAD_DELETED", leadId: lead.id, contactId: lead.contactId });

  await prisma.auditLog.create({
    data: {
      actorId: actor.id,
      action: "LEAD_DELETED",
      entityType: "Lead",
      entityId: lead.id,
      metadata: { contactId: lead.contactId, cascadedQuoteCount: lead._count.quotes },
    },
  });

  revalidatePath("/leads");
  revalidatePath(`/contacts/${lead.contactId}`);
  revalidatePath("/dashboard");
}

async function logAuditDenial(action: string, entityType: string, entityId: string, actorId: string | undefined, reason: string) {
  await prisma.auditLog.create({ data: { actorId, action, entityType, entityId, metadata: { reason } } });
}

export async function updateLeadStatus(leadId: string, toStatus: LeadStatus, note?: string) {
  requireIdArgs(leadId);
  requireTextArgs(toStatus);
  optionalTextArgs(note);
  const actor = await getCurrentAccount();
  assertAreaAccess(actor, "leads");
  const visible = await prisma.lead.findFirst({ where: { id: leadId, ...leadVisibilityWhere(actor) }, select: { id: true } });
  if (!visible) throw new Error("Lead not found");

  // Item 12 — once a lead has reached BOOKED (via the completed charged-
  // quote/ticketing workflow — see submitBooking's direct write, which
  // bypasses this function entirely and is therefore unaffected by this
  // check), only Admin/Manager may change it away from that status.
  // Every other current status is unaffected — this is deliberately narrow,
  // not a blanket status-change permission change.
  if (canChangeBookedLeadStatus(actor?.role)) {
    await applyLeadStatusChange(leadId, toStatus, actor?.id, note);
    return;
  }

  // Pass 6 fix — a plain "read status, branch, then call
  // applyLeadStatusChange (which does its OWN separate read moments
  // later)" has a real TOCTOU window: a concurrent request (e.g.
  // submitBooking completing a booking on this exact lead) can move it to
  // BOOKED in between this function's read and its write, letting a
  // non-Admin/Manager's in-flight status change slip through ungated. Fixed
  // the same way resolveContactForNewLead already handles its own
  // read-then-write race (see contact-resolution.ts): the guard check and
  // the write happen inside one Serializable transaction, reading the
  // lead's CURRENT status at the moment of the write rather than trusting
  // an earlier read, retried on a P2034 serialization conflict.
  const MAX_ATTEMPTS = 3;
  let fromStatus: LeadStatus | undefined;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await prisma.$transaction(
        async (tx) => {
          const current = await tx.lead.findUniqueOrThrow({ where: { id: leadId } });
          if (current.status === "BOOKED") {
            throw new Error("Only an Admin or Manager can change a Booked lead's status");
          }
          fromStatus = current.status;
          await tx.lead.update({ where: { id: leadId }, data: { status: toStatus } });
          await tx.leadStatusHistory.create({
            data: { leadId, fromStatus: current.status, toStatus, changedById: actor?.id, note },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      );
      break;
    } catch (err) {
      if (isSerializationConflict(err) && attempt < MAX_ATTEMPTS) continue;
      throw err;
    }
  }

  const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId }, select: { contactId: true } });
  await logActivity({
    leadId,
    contactId: lead.contactId,
    actorId: actor?.id,
    type: "STATUS_CHANGED",
    description: `Status changed from ${fromStatus} to ${toStatus}`,
  });

  revalidatePath("/leads");
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/dashboard");
}

const updatableLeadFields = z.object({
  departureAirportId: z.number().nullable().optional(),
  arrivalAirportId: z.number().nullable().optional(),
  departureDate: z.string().nullable().optional(),
  returnDate: z.string().nullable().optional(),
  tripType: z.enum(["ONE_WAY", "ROUND_TRIP", "MULTI_CITY"]).optional(),
  cabinClass: z.enum(["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"]).optional(),
  adults: z.number().min(1).optional(),
  children: z.number().min(0).optional(),
  infants: z.number().min(0).optional(),
  preferredAirline: z.string().nullable().optional(),
  budget: z.number().nullable().optional(),
  notes: z.string().nullable().optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH"]).optional(),
  source: z.enum(["WEBSITE", "PHONE", "EMAIL", "WHATSAPP", "FACEBOOK", "INSTAGRAM", "REFERRAL", "OTHER"]).optional(),
  assignedAgentId: z.string().nullable().optional(),
  flexibleDates: z.boolean().optional(),
});

export async function updateLeadField(leadId: string, patch: z.infer<typeof updatableLeadFields>) {
  requireIdArgs(leadId);
  const data = updatableLeadFields.parse(patch);
  const actor = await getCurrentAccount();
  assertAreaAccess(actor, "leads");
  const existing = await prisma.lead.findFirst({
    where: { id: leadId, ...leadVisibilityWhere(actor) },
    select: { id: true, assignedAgentId: true, dateFlexibilityDays: true },
  });
  if (!existing) throw new Error("Lead not found");

  // Pass 34 — real bug found and fixed: assignedAgentId was accepted here
  // with none of reassignLead()'s guards (no canReassignLeads check, no
  // same-company validation, no offer-field cleanup, no Quote.agentId
  // sync). Because leadVisibilityWhere's restricted branch is deliberately
  // company-agnostic (any account whose id equals the lead's own
  // assignedAgentId passes it — safe only because assignedAgentId can
  // structurally only ever already equal one company's account), any
  // Travel Agent who merely owns a lead could call this action directly
  // (server actions are callable independent of which UI component renders
  // a button) with an arbitrary assignedAgentId — including an account in
  // a different company — and that lead (and its customer's PII) would
  // then appear in that other account's own Leads list. The live UI only
  // ever sends `assignedAgentId: null` through this path (unassigning) and
  // routes every actual reassignment through reassignLead() instead — so a
  // non-null value here is never legitimate and is rejected outright, and
  // clearing an existing owner still requires the identical
  // canReassignLeads gate reassignLead() enforces for "move away from an
  // existing owner" (claiming an already-unassigned lead stays
  // unrestricted, matching reassignLead's own documented rule).
  if ("assignedAgentId" in data) {
    if (data.assignedAgentId !== null) {
      throw new Error("Use reassignLead to change the assigned agent");
    }
    if (existing.assignedAgentId && !canReassignLeads(actor?.role)) {
      throw new Error("You are not authorized to reassign this lead");
    }
  }

  const normalized: Record<string, unknown> = { ...data };
  // Switching "Flexible dates" must not leave the customer's stored choice contradicting it (see flexibilityDaysAfterToggle).
  if (typeof data.flexibleDates === "boolean") {
    const before = existing.dateFlexibilityDays ?? null;
    const after = flexibilityDaysAfterToggle(data.flexibleDates, before);
    if (after !== before) normalized.dateFlexibilityDays = after;
  }
  if ("departureDate" in data) normalized.departureDate = data.departureDate ? new Date(data.departureDate) : null;
  if ("returnDate" in data) normalized.returnDate = data.returnDate ? new Date(data.returnDate) : null;

  const lead = await prisma.lead.update({ where: { id: leadId }, data: normalized });

  await logActivity({
    leadId,
    contactId: lead.contactId,
    actorId: actor?.id,
    type: "LEAD_UPDATED",
    description: `Updated ${Object.keys(data).join(", ")}`,
  });

  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  // Plain, serializable result — `lead.budget` is a Prisma Decimal when set,
  // which can't cross the server-action/RSC boundary to a client caller.
  return { id: lead.id };
}

/**
 * Replaces the ordered flight segments of a MULTI_CITY travel request — the one
 * write behind the Travel Request section's add / edit / remove / reorder
 * controls (the editor holds the whole list and sends it, so every one of those
 * is the same atomic operation and a half-saved itinerary cannot exist).
 *
 * Authorization is exactly updateLeadField's: the caller must be able to see
 * the lead under their row-level scope (so a Manager can edit only their own
 * team's leads, and nobody can edit a lead by guessing its id). At least one
 * segment must remain — the last cannot be removed — and every airport must
 * exist. The lead-level departure/arrival/date columns are re-mirrored from
 * the first segment in the same transaction, so everything that only knows one
 * route stays consistent, and the write bumps the lead's Updated time like any
 * other meaningful edit.
 */
export async function setLeadSegments(leadId: string, segments: z.infer<typeof leadSegmentsSchema>) {
  requireIdArgs(leadId);
  const data = leadSegmentsSchema.parse(segments);
  const actor = await getCurrentAccount();
  assertAreaAccess(actor, "leads");
  const existing = await prisma.lead.findFirst({
    where: { id: leadId, ...leadVisibilityWhere(actor) },
    select: { id: true, contactId: true, tripType: true },
  });
  if (!existing) throw new Error("Lead not found");
  if (existing.tripType !== "MULTI_CITY") throw new Error("Only a multi-city request has flight segments");

  const airportIds = [...new Set(data.flatMap((seg) => [seg.departureAirportId, seg.arrivalAirportId]).filter((id): id is number => id != null))];
  if (airportIds.length > 0 && (await prisma.airport.count({ where: { id: { in: airportIds } } })) !== airportIds.length) {
    throw new Error("One of the selected airports does not exist");
  }

  await prisma.$transaction(async (tx) => {
    await tx.leadSegment.deleteMany({ where: { leadId } });
    await tx.leadSegment.createMany({
      data: data.map((seg, i) => ({
        leadId,
        sequence: i + 1,
        departureAirportId: seg.departureAirportId,
        arrivalAirportId: seg.arrivalAirportId,
        departureDate: seg.departureDate ? new Date(seg.departureDate) : null,
      })),
    });
    await tx.lead.update({ where: { id: leadId }, data: mirrorFromSegments(data) });
  });

  await logActivity({
    leadId,
    contactId: existing.contactId,
    actorId: actor?.id,
    type: "LEAD_UPDATED",
    description: `Updated itinerary (${data.length} flight segment${data.length === 1 ? "" : "s"})`,
  });

  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  return { count: data.length };
}

/**
 * Reassigns a single lead's owner. Moving a lead AWAY from an existing owner
 * to someone else requires canReassignLeads. Without that permission a user
 * may only claim, for themselves, a currently-UNASSIGNED lead that they can
 * already see in the Leads area. Permission is verified here, server-side,
 * regardless of what the calling UI does or does not show.
 */
export async function reassignLead(leadId: string, newOwnerId: string, reason?: string) {
  requireIdArgs(leadId, newOwnerId);
  optionalTextArgs(reason);
  const actor = await getCurrentAccount();
  if (!actor) throw new Error("Not authenticated");
  const lead = await prisma.lead.findUniqueOrThrow({
    where: { id: leadId },
    include: {
      contact: { select: { firstName: true, lastName: true, companyId: true } },
      assignedAgent: { select: { id: true, fullName: true, email: true } },
    },
  });
  // Same IDOR/company-isolation guard as deleteLead — a valid leadId alone
  // is not enough (a Lead has no companyId of its own; its Contact does).
  if (lead.contact.companyId !== actor.companyId) {
    throw new Error("Lead not found");
  }
  // A Manager works only within their own team: they cannot hand off (or even
  // address) a lead outside it by guessing an id. Admin keeps company-wide
  // reach; other roles are limited below.
  if (actor.role === "MANAGER") {
    const inScope = await prisma.lead.findFirst({ where: { id: leadId, ...leadVisibilityWhere(actor) }, select: { id: true } });
    if (!inScope) throw new Error("Lead not found");
  }

  const previousOwner = lead.assignedAgent;
  if (previousOwner && previousOwner.id !== newOwnerId && !canReassignLeads(actor.role)) {
    throw new Error("You are not authorized to reassign this lead");
  }
  // An unowned lead is not free for the taking: owning it opens the customer
  // to the new owner. Somebody without the reassign permission may claim it
  // only for themselves and only if they can already see it - otherwise any
  // signed-in user who knew a lead's id (a queue offer, say) could take it.
  if (!previousOwner && !canReassignLeads(actor.role)) {
    const claimable =
      newOwnerId === actor.id &&
      canViewLeads(actor.role) &&
      !!(await prisma.lead.findFirst({ where: { id: leadId, ...leadVisibilityWhere(actor) }, select: { id: true } }));
    if (!claimable) throw new Error("You are not authorized to reassign this lead");
  }

  const newOwner = await prisma.account.findUnique({ where: { id: newOwnerId }, select: { id: true, fullName: true, status: true, companyId: true, accountsVisible: true } });
  if (!newOwner || newOwner.status !== "ACTIVE") {
    throw new Error("New owner must be an active CRM account");
  }
  // Hidden accounts cannot be handed a lead by reassignment. Exempt: the
  // actor assigning to themselves, and "reassigning" to the lead's CURRENT
  // owner (a no-op that must not start failing just because that owner was
  // hidden after receiving the lead — history is never rewritten).
  if (newOwner.accountsVisible === false && newOwner.id !== actor.id && newOwner.id !== previousOwner?.id) {
    throw new Error("New owner is hidden and cannot be assigned leads");
  }
  // A lead can never be reassigned to an account in a different company —
  // same rationale as reassignContact's identical check.
  if (newOwner.companyId !== actor.companyId) {
    throw new Error("New owner must belong to your own company");
  }

  // Quotes belong to a lead in this data model (Quote.leadId, alongside
  // its own independent agentId set once at creation) — reassigning the
  // lead must carry its quotes along, atomically, or a quote would stay
  // pointed at the previous (possibly now-removed) agent even though the
  // lead it belongs to has moved. Scoped to THIS lead's own quotes only —
  // a sibling lead under the same contact is untouched.
  //
  // A manual reassignment always sets status to ACCEPTED — distinct from
  // NEW (which only ever comes from acceptLeadOffer's automatic queue
  // path) and from the schema default ATTEMPTING_TO_CONTACT. This never
  // sends the lead through the website queue, never shows the 60-second
  // offer, and never touches source — it's a plain ownership handoff, not
  // a fresh lead. Applies regardless of the lead's current status.
  //
  // Pass 31 — real bug found and fixed: this update previously set
  // assignedAgentId directly without clearing offeredToId/offeredAt/
  // offerExpiresAt. If a Manager/Admin manually reassigns a Lead at the
  // exact moment it also has an ACTIVE, unexpired queue offer outstanding
  // to some other worker, the result was a genuinely impossible/
  // inconsistent row: assignedAgentId set (manually reassigned) AND
  // offeredToId/offerExpiresAt still set (the stale queue offer). Neither
  // getMyLeadOffer nor acceptLeadOffer would ever act on that stale offer
  // again (both require assignedAgentId: null), so no double-assignment
  // was ever possible — but offerLeadToNextWorker's own "is this worker
  // already mid-countdown on a DIFFERENT lead" busy-check
  // (`offeredToId = worker AND offerExpiresAt > now`) would still see the
  // stale row and could skip that worker for a genuinely new, unrelated
  // lead offer for up to the remaining offer window (up to 60s) — a real,
  // if narrow and self-healing, queue-fairness bug. Clearing the offer
  // fields here, exactly like acceptLeadOffer already does on its own
  // successful claim, closes it at the source.
  // "Reassigning" a lead to the person who already owns it changes nothing:
  // no write, no history, no activity/audit record, no notification and no
  // email. (The UI never offers the current owner, but a stale tab, a retry
  // or a direct call can still send it.)
  if (previousOwner && previousOwner.id === newOwner.id) {
    return { id: leadId, unchanged: true as const };
  }

  // The owner change is an atomic compare-and-set: the lead is only moved if
  // it is STILL owned by whoever we read as the previous owner. Two clicks,
  // a browser retry or two admins racing all read the same previous owner,
  // but only one UPDATE can match — the loser changes nothing and therefore
  // records, notifies and emails nothing. Together with the quote carry-over
  // and the status history this runs in one transaction, so a failure
  // partway leaves no half-reassigned lead.
  const moved = await prisma.$transaction(async (tx) => {
    const claim = await tx.lead.updateMany({
      where: { id: leadId, assignedAgentId: previousOwner?.id ?? null },
      data: { assignedAgentId: newOwnerId, status: "ACCEPTED", offeredToId: null, offeredAt: null, offerExpiresAt: null },
    });
    if (claim.count === 0) return false;
    // Requests marked as possible duplicates of this lead that sit with the same previous owner move with it, so one customer is not called by two agents.
    await tx.lead.updateMany({ where: { possibleDuplicateOfId: leadId, assignedAgentId: previousOwner?.id ?? null }, data: { assignedAgentId: newOwnerId } });
    await tx.quote.updateMany({ where: { leadId }, data: { agentId: newOwnerId } });
    await tx.leadStatusHistory.create({
      data: { leadId, fromStatus: lead.status, toStatus: "ACCEPTED", changedById: actor.id },
    });
    return true;
  });
  if (!moved) {
    // Somebody changed the owner between our read and our write. If they
    // moved it to the same person we were asked to, that request already did
    // the work (a duplicate) — succeed quietly. Otherwise report the conflict
    // rather than silently overwriting a newer decision.
    const current = await prisma.lead.findUnique({ where: { id: leadId }, select: { assignedAgentId: true } });
    if (current?.assignedAgentId === newOwnerId) return { id: leadId, unchanged: true as const };
    throw new Error("This lead was just reassigned by someone else. Refresh the page and try again.");
  }

  const reassignedAt = new Date();

  await logActivity({
    leadId,
    contactId: lead.contactId,
    actorId: actor?.id,
    type: "LEAD_REASSIGNED",
    description: previousOwner
      ? `Reassigned from ${previousOwner.fullName} to ${newOwner.fullName}${reason ? ` — ${reason}` : ""}`
      : `Assigned to ${newOwner.fullName}`,
    // Pass 6 (§32.D) — mirrors the AuditLog row below (already computing
    // this exact shape); kept on the Activity record too so the Contact/
    // Lead's own timeline has it without a join into the separate,
    // admin-only AuditLog.
    metadata: {
      previousOwnerId: previousOwner?.id ?? null,
      previousOwnerName: previousOwner?.fullName ?? null,
      newOwnerId: newOwner.id,
      newOwnerName: newOwner.fullName,
      reason: reason ?? null,
    },
  });

  await prisma.auditLog.create({
    data: {
      actorId: actor?.id,
      action: "LEAD_REASSIGNED",
      entityType: "Lead",
      entityId: leadId,
      metadata: {
        previousOwnerId: previousOwner?.id ?? null,
        previousOwnerName: previousOwner?.fullName ?? null,
        newOwnerId: newOwner.id,
        newOwnerName: newOwner.fullName,
        reason: reason ?? null,
      },
    },
  });

  if (previousOwner) {
    await prisma.notification.create({
      data: {
        accountId: previousOwner.id,
        leadId,
        type: "LEAD_REASSIGNED",
        title: `Lead reassigned: ${lead.contact.firstName} ${lead.contact.lastName}`,
        body: `Reassigned to ${newOwner.fullName} by ${actor?.fullName ?? "an admin"}.`,
      },
    });
  }

  // Symmetric heads-up to the new owner: the same bell notification type
  // already used for queue-distributed leads.
  await prisma.notification.create({
    data: {
      accountId: newOwner.id,
      leadId,
      type: "LEAD_ASSIGNED",
      title: `Lead assigned: ${lead.contact.firstName} ${lead.contact.lastName}`,
      body: previousOwner ? `Reassigned to you by ${actor?.fullName ?? "an admin"}.` : "Assigned to you.",
    },
  });

  // The two reassignment emails (previous owner: "Lead Reassigned"; new
  // owner: "Lead Reassigned to You"), each from that person's own Gmail to
  // their own address. Sent after the response so Gmail latency never delays
  // the click, and never able to undo it. Only an actual hand-off from one
  // owner to another sends anything — claiming an unassigned lead does not.
  if (previousOwner) {
    await runAfterResponse(async () => {
      await sendLeadReassignmentEmails({
        leadId,
        previousOwnerId: previousOwner.id,
        newOwnerId: newOwner.id,
        actorId: actor.id,
        reassignedAt,
        reason: reason ?? null,
      });
    });
  }

  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  revalidatePath(`/contacts/${lead.contactId}`);
  return { id: leadId };
}

// Bug fix (Pass 5 audit) — addNote/deleteNote/updateNote previously had no
// authorization or visibility check at all: any caller could attach a note
// to (or, worse, delete/rewrite) any lead/contact/note in any company by
// id alone, unlike every other mutation in this file (which all go through
// leadVisibilityWhere/contactVisibilityWhere). deleteNote/updateNote in
// particular took a caller-supplied `path: {contactId?, leadId?}` used
// ONLY for revalidatePath, never actually checked against the note's real
// owner — a classic IDOR: the caller could pass any noteId alongside an
// unrelated path and the mutation would still succeed. Fixed by always
// verifying access against the note's ACTUAL lead/contact, looked up from
// the database, never from a caller-supplied value.
async function assertNoteTargetAccess(actor: Awaited<ReturnType<typeof getCurrentAccount>>, target: { contactId?: string | null; leadId?: string | null }) {
  assertAreaAccess(actor, target.leadId ? "leads" : "contacts");
  if (target.leadId) {
    const visible = await prisma.lead.findFirst({ where: { id: target.leadId, ...leadVisibilityWhere(actor) }, select: { id: true } });
    if (!visible) throw new Error("Lead not found");
  } else if (target.contactId) {
    const visible = await prisma.contact.findFirst({ where: { id: target.contactId, ...contactVisibilityWhere(actor) }, select: { id: true } });
    if (!visible) throw new Error("Contact not found");
  } else {
    throw new Error("A note must belong to a lead or a contact");
  }
}

export async function addNote(params: { contactId?: string; leadId?: string; body: string }) {
  optionalIdArgs(params?.contactId, params?.leadId);
  requireTextArgs(params?.body);
  const actor = await getCurrentAccount();
  await assertNoteTargetAccess(actor, params);
  // With both ids, the access check above covers only the lead: the contact must be that lead's own customer, or a note (and its timeline entry) could be written
  // onto any other customer by naming a lead of one's own.
  if (params.leadId && params.contactId) {
    const own = await prisma.lead.findFirst({ where: { id: params.leadId, contactId: params.contactId }, select: { id: true } });
    if (!own) throw new Error("Contact not found");
  }

  const note = await prisma.note.create({
    data: {
      contactId: params.contactId,
      leadId: params.leadId,
      authorId: actor?.id,
      body: params.body,
    },
  });

  await logActivity({
    contactId: params.contactId,
    leadId: params.leadId,
    actorId: actor?.id,
    type: "NOTE_ADDED",
    description: "Note added",
  });

  if (params.leadId) revalidatePath(`/leads/${params.leadId}`);
  if (params.contactId) revalidatePath(`/contacts/${params.contactId}`);
  return note;
}

export async function deleteNote(noteId: string, path: { contactId?: string; leadId?: string }) {
  requireIdArgs(noteId);
  optionalIdArgs(path?.contactId, path?.leadId);
  const actor = await getCurrentAccount();
  const note = await prisma.note.findUniqueOrThrow({ where: { id: noteId }, select: { leadId: true, contactId: true } });
  await assertNoteTargetAccess(actor, note);

  await prisma.note.delete({ where: { id: noteId } });
  if (path.leadId) revalidatePath(`/leads/${path.leadId}`);
  if (path.contactId) revalidatePath(`/contacts/${path.contactId}`);
}

export async function updateNote(noteId: string, body: string, path: { contactId?: string; leadId?: string }) {
  requireIdArgs(noteId);
  requireTextArgs(body);
  optionalIdArgs(path?.contactId, path?.leadId);
  const actor = await getCurrentAccount();
  const note = await prisma.note.findUniqueOrThrow({ where: { id: noteId }, select: { leadId: true, contactId: true } });
  await assertNoteTargetAccess(actor, note);

  await prisma.note.update({ where: { id: noteId }, data: { body } });
  if (path.leadId) revalidatePath(`/leads/${path.leadId}`);
  if (path.contactId) revalidatePath(`/contacts/${path.contactId}`);
}

// Task create/toggle/update/delete actions live in @/server/actions/tasks —
// shared by this embedded per-lead widget and the dedicated /tasks module.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const leadEmailSchema = z.object({
  // A single email, or a comma-separated list ("both addresses" — Part 4)
  // — every individual address must itself be a valid email.
  to: z
    .string()
    .min(1)
    .refine((v) => v.split(",").map((a) => a.trim()).every((a) => EMAIL_RE.test(a)), "Invalid email address")
    .optional(),
  // Customer-email privacy: the browser names recipients by opaque id; the server looks the address up (see resolveSendRecipients).
  recipientIds: z.array(z.string().min(1).max(80)).max(10).optional(),
  subject: z.string().min(1).max(300),
  body: z.string().min(1).max(20000),
});

/**
 * Part 2 — the Leads page's Email button. Sends a one-off, agent-authored
 * email through the SENDING AGENT'S OWN connected Gmail (never a fake/local
 * sender) — reuses buildSequenceEmail's exact plain-text-body-to-HTML
 * rendering (paragraph breaks, auto-linkify, escaping, branded wrapper +
 * signature) rather than inventing a parallel template, since a Sequence
 * step is functionally the same thing (agent-authored plain text sent as a
 * branded customer email) just triggered manually instead of by
 * automation. Recorded in the lead's own Activity Timeline (logActivity)
 * and EmailLog (type: LEAD_EMAIL) — the same two places every other
 * lead-related email/action already surfaces. The actual Gmail-send/
 * EmailLog/Activity work is shared with the Contact composer (Pass 6) via
 * sendCrmEmail — see that module's own comment for the recipient-ownership
 * security fix folded into the extraction.
 */
export async function sendLeadEmail(leadId: string, input: z.infer<typeof leadEmailSchema>): Promise<EmailSendAnswer> {
  requireIdArgs(leadId);
  const actor = await getCurrentAccount();
  assertAreaAccess(actor, "leads");
  if (!actor) throw new Error("Not authenticated");
  const limit = await checkAccountRateLimit(actor.id, "STAFF_EMAIL_SEND", RATE_LIMITS.STAFF_EMAIL_SEND);
  if (!limit.allowed) return { ok: false as const, error: `Too many emails sent in a short time. Please try again in ${describeWait(limit.retryAfterSeconds)}.` };

  const data = leadEmailSchema.parse(input);

  // IDOR/BOLA guard — same visibility scoping as every other lead action.
  const lead = await prisma.lead.findFirst({
    where: { id: leadId, ...leadVisibilityWhere(actor) },
    select: {
      id: true,
      contactId: true,
      contact: { select: { primaryEmail: true, emails: { select: { email: true } } } },
    },
  });
  if (!lead) throw new Error("Lead not found");

  const allowedRecipients = new Set(
    [lead.contact.primaryEmail, ...lead.contact.emails.map((e) => e.email)].filter((e): e is string => !!e)
  );

  try {
    const to = await resolveSendRecipients(await getEmailViewer(actor), lead.contactId, data);
    await sendCrmEmail({
      actor,
      to,
      subject: data.subject,
      body: data.body,
      allowedRecipients,
      leadId,
      contactId: lead.contactId,
      emailLogType: "LEAD_EMAIL",
    });
  } catch (err) {
    // A reason the sender can act on is returned (see lib/email-composer); anything else stays an error.
    if (isExpectedActionError(err)) return { ok: false as const, error: (err as Error).message };
    throw err;
  }

  revalidatePath(`/leads/${leadId}`);
  return { ok: true as const };
}
