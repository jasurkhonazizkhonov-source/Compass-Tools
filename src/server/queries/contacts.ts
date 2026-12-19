import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { contactVisibilityWhere, type Viewer } from "@/server/visibility";
import { resolvePageSize } from "@/lib/pagination";
import { isEmailRestricted, withEmailPrivacy } from "@/server/privacy/customer-email";
import { contactSearchConditions } from "@/server/search/contact-search";

// Name (every word), phone (by digits) and email (a complete address for everybody, a fragment only for a viewer who may see full addresses): see contact-search.ts.
const searchTerms = (q: string, emailRestricted: boolean) => contactSearchConditions(q, { emailRestricted });

export async function getContacts(params: {
  q?: string;
  agentId?: string;
  hasEmail?: boolean;
  hasPhone?: boolean;
  page?: number;
  pageSize?: number;
  viewer: Viewer;
}) {
  const page = Math.max(1, Math.trunc(params.page ?? 1) || 1);
  // Pass 7 §18/§31, Pass 12 §28/§30 — 25/50/75/100 rows/page, validated
  // server-side against a strict allow-list regardless of what a caller
  // passes — this is the actual enforcement point, not a UI convention.
  const pageSize = resolvePageSize(params.pageSize);

  // Customer-email privacy: a restricted viewer's search never matches on the hidden address (see queries/global-search.ts).
  const emailRestricted = await isEmailRestricted(params.viewer);
  const where: Prisma.ContactWhereInput = {
    ...contactVisibilityWhere(params.viewer),
    AND: [
      params.q && searchTerms(params.q, emailRestricted).length > 0 ? { OR: searchTerms(params.q, emailRestricted) } : {},
      // Same "manual narrowing, never a widening grant" reasoning as
      // Lead's own `?agent=` filter (see queries/leads.ts) — this only
      // narrows further within contactVisibilityWhere's own scope above.
      // Pass 10 — "unassigned" is a distinct sentinel meaning `ownerId IS
      // NULL`, the authoritative Contact ownership field — independent of
      // any Lead's own ownership (Pass 7's ownership-independence rule).
      params.agentId === "unassigned" ? { ownerId: null } : params.agentId ? { ownerId: params.agentId } : {},
      params.hasEmail !== undefined ? { primaryEmail: params.hasEmail ? { not: null } : null } : {},
      params.hasPhone !== undefined ? { primaryPhone: params.hasPhone ? { not: null } : null } : {},
    ],
  };

  const [rawContacts, total] = await Promise.all([
    prisma.contact.findMany({
      where,
      include: {
        owner: { select: { id: true, fullName: true } },
        leads: {
          select: {
            id: true,
            status: true,
            departureAirport: { select: { iata: true } },
            arrivalAirport: { select: { iata: true } },
            assignedAgent: { select: { fullName: true } },
          },
        },
        _count: { select: { leads: true, bookings: true } },
      },
      // updatedAt reflects the most recent activity on the contact record
      // itself (edits, reassignment, primary phone/email changes, etc.) —
      // the same "recency" convention Quote list views use via
      // lastActivityAt. Contact has no dedicated activity-bump field, and
      // Prisma's auto-managed @updatedAt is a faithful, no-new-column proxy
      // for it. `id` is a secondary tiebreaker (Pass 7 §25) — real risk here
      // specifically, since bulkCreateContacts' own batch createMany can
      // give several rows the exact same updatedAt, which without a
      // deterministic secondary key could let a row appear on two pages or
      // be skipped between requests.
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.contact.count({ where }),
  ]);
  const contacts = await withEmailPrivacy(params.viewer, rawContacts, (c) => c, (c, email) => ({ ...c, primaryEmail: email }));

  return { contacts, total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}

// Searchable-combobox lookup for "Referred By" (see NewLeadDialog) — same
// shape/convention as searchLeadsForTaskLink/searchAirports: empty query
// returns a small recent-first default list, non-empty query does a
// contains/insensitive OR match, both capped at a small `take`. Scoped by
// contactVisibilityWhere so a restricted-role agent can only tag a referrer
// from contacts they can already see.
export async function searchContacts(query: string, viewer: Viewer, excludeContactId?: string) {
  const emailRestricted = await isEmailRestricted(viewer);
  const terms = searchTerms(query, emailRestricted);
  // Combined with AND, never merged into one object: the visibility filter itself uses `OR` (a manager's team) or `id` (nobody signed in), and a sibling key of the
  // same name would silently replace it.
  const where: Prisma.ContactWhereInput = {
    AND: [contactVisibilityWhere(viewer), excludeContactId ? { id: { not: excludeContactId } } : {}, terms.length > 0 ? { OR: terms } : {}],
  };

  const rows = await prisma.contact.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    take: 8,
    select: { id: true, firstName: true, lastName: true, primaryPhone: true, primaryEmail: true },
  });
  return withEmailPrivacy(viewer, rows, (c) => c, (c, email) => ({ ...c, primaryEmail: email }));
}

// Unscoped (no visibility filter) existence check — used only on the
// not-found path of getContactDetail, to distinguish "record doesn't exist
// at all" (real 404) from "record exists but this viewer can't see it"
// (Access Restricted page). Never returns any field beyond `id` so it can't
// leak data about a record the viewer isn't authorized to see.
// With `companyId` (every page passes the viewer's own), a record of ANOTHER company counts as not existing: "access restricted" must never confirm that an id exists in a different tenant (audit L-05).
export async function contactRecordExists(contactId: string, companyId?: string): Promise<boolean> {
  const row = await prisma.contact.findUnique({ where: { id: contactId }, select: { id: true, companyId: true } });
  return row !== null && (companyId === undefined || row.companyId === companyId);
}

// Deliberately `select`-narrowed to {id, fullName} — never a bare `true` —
// so a Decimal field (commissionPercent/tipPercent) on the nested Account
// row can never ride along into whatever downstream Client Component ends
// up rendering it (see the identical comment in queries/leads.ts).
const ACCOUNT_NAME_SELECT = { id: true, fullName: true } as const;

export async function getContactDetail(contactId: string, viewer: Viewer) {
  return prisma.contact.findFirst({
    where: { id: contactId, ...contactVisibilityWhere(viewer) },
    include: {
      owner: { select: { id: true, fullName: true } },
      phones: { orderBy: { isPrimary: "desc" } },
      emails: { orderBy: { isPrimary: "desc" } },
      leads: {
        orderBy: { createdAt: "desc" },
        include: { departureAirport: true, arrivalAirport: true, assignedAgent: { select: ACCOUNT_NAME_SELECT } },
      },
      // quotes/bookings intentionally stay unbounded here — the page shows
      // their true .length as a tab-count badge (Quotes (N) / Bookings
      // (N)), so bounding them would require a separate, accurate total
      // count alongside a limited row set; not changed this pass without
      // the ability to verify against real data (see notes/tasks below,
      // which have no such count badge and can be safely bounded the same
      // way activities/emailLogs already are further down).
      quotes: { orderBy: { createdAt: "desc" }, include: { booking: { select: { totalAmount: true } } } },
      bookings: { orderBy: { createdAt: "desc" } },
      notes: { orderBy: { createdAt: "desc" }, take: 50, include: { author: { select: ACCOUNT_NAME_SELECT } } },
      tasks: { orderBy: { dueAt: "asc" }, take: 50, include: { assignee: { select: ACCOUNT_NAME_SELECT } } },
      activities: { orderBy: { createdAt: "desc" }, take: 30, include: { actor: { select: ACCOUNT_NAME_SELECT } } },
      emailLogs: { orderBy: { createdAt: "desc" }, take: 20 },
      // Explicit select allow-list, never `include: true` — encryptedPan
      // (the only field that can ever be decrypted into a full PAN) must
      // never be reachable from this or any other ordinary query. Only
      // revealPaymentMethod()/startSupplierPaymentAuthorization() ever
      // select it. Archived (removed) cards are excluded from this default
      // list — their audit/charge history is preserved, just not shown here.
      paymentMethods: {
        where: { status: "ACTIVE" },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          cardholderName: true,
          last4: true,
          cardBrand: true,
          expiryMonth: true,
          expiryYear: true,
          bookingId: true,
          status: true,
          createdAt: true,
        },
      },
    },
  });
}
