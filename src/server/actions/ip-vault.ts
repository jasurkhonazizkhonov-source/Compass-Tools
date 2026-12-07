"use server";

import { headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { getCurrentAccount } from "@/lib/dev-session";
import { canRevealBookingIp } from "@/lib/permissions";
import { bookingVisibilityWhere } from "@/server/visibility";
import { requireRecentLogin, RECENT_LOGIN_WINDOW_MS } from "@/server/security/privileged-access";
import { getClientIp, trustedProxyMode } from "@/lib/request-ip";
import { decryptIp, maskIp } from "@/server/security/ip-encryption";
import { requireIdArgs } from "@/server/action-args";

const GENERIC_DENIAL = "You are not authorized to search the IP vault";

// Same category of access as revealBookingIp (booking-security.ts) — a
// signer's IP, whether viewed one booking at a time or across its full
// history, so it's gated by the exact same permission rather than a new
// one. There is no distinct "Fraud Prevention Team" role in this app's
// AccountRole enum (ADMIN/TRAVEL_AGENT/TICKETING_AGENT/FLIGHT_EXPERT/
// MANAGER/MARKETING_AGENT — confirmed against the actual schema); ADMIN/
// MANAGER/TICKETING_AGENT (canRevealBookingIp's existing eligible roles)
// already cover exactly the "back-office fraud/chargeback review" roles
// this was built for, so no new role or migration was added for this.
//
// This module previously also backed a standalone, cross-booking "IP
// Vault" search/browse page (search-by-IP-or-email, CSV export, bulk
// suspicious-flagging, its own access audit log). That page and its
// vault-only server actions/queries were removed as a dedicated feature;
// the functions below are the subset that the per-booking "Submission IP"
// UI on the Booking detail page (BookingIpReveal, booking-ip-reveal.tsx)
// still legitimately depends on, and are kept here unchanged.

const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const RATE_LIMIT_MAX_ACTIONS = 20;

const IP_VAULT_ACTIONS = ["IP_VAULT_HISTORY_VIEWED"] as const;

async function checkIpVaultRateLimit(actorId: string): Promise<boolean> {
  const count = await prisma.auditLog.count({
    where: {
      actorId,
      action: { in: [...IP_VAULT_ACTIONS, "BOOKING_IP_REVEALED"] },
      createdAt: { gte: new Date(Date.now() - RATE_LIMIT_WINDOW_MS) },
    },
  });
  return count < RATE_LIMIT_MAX_ACTIONS;
}

async function auditIpVaultAccess(params: {
  actorId: string | undefined;
  action: (typeof IP_VAULT_ACTIONS)[number];
  entityId: string;
  success: boolean;
  reason?: string;
  resultCount?: number;
}) {
  let requestingIp: string | undefined;
  try {
    requestingIp = getClientIp(await headers());
  } catch {
    // headers() can throw outside a request context — audit logging must never block on it.
  }
  await prisma.auditLog.create({
    data: {
      actorId: params.actorId,
      action: params.success ? params.action : `${params.action}_DENIED`,
      entityType: "IpCapture",
      entityId: params.entityId,
      metadata: {
        result: params.success ? "SUCCESS" : "DENIED",
        reason: params.reason ?? null,
        resultCount: params.resultCount ?? null,
        requestingIp: requestingIp ?? null,
      },
    },
  });
}

const STEP_UP_MESSAGE = `For security, viewing IP history requires a sign-in within the last ${RECENT_LOGIN_WINDOW_MS / 60000} minutes. Sign out, sign back in, then try again.`;

class StepUpRequired extends Error {}

async function authorizeIpVaultAccess(entityId: string, action: (typeof IP_VAULT_ACTIONS)[number]) {
  const actor = await getCurrentAccount();
  if (!actor || actor.status !== "ACTIVE") {
    await auditIpVaultAccess({ actorId: actor?.id, action, entityId, success: false, reason: "NO_ACTIVE_SESSION" });
    throw new Error(GENERIC_DENIAL);
  }
  if (!canRevealBookingIp(actor)) {
    await auditIpVaultAccess({ actorId: actor.id, action, entityId, success: false, reason: "MISSING_PERMISSION" });
    throw new Error(GENERIC_DENIAL);
  }
  const withinLimit = await checkIpVaultRateLimit(actor.id);
  if (!withinLimit) {
    await auditIpVaultAccess({ actorId: actor.id, action, entityId, success: false, reason: "RATE_LIMITED" });
    throw new Error("Too many IP lookups in a short period — please wait a few minutes and try again");
  }
  const stepUp = requireRecentLogin(actor.sessionCreatedAt);
  if (!stepUp.ok) {
    await auditIpVaultAccess({ actorId: actor.id, action, entityId, success: false, reason: stepUp.reason });
    throw new StepUpRequired(STEP_UP_MESSAGE);
  }
  return actor;
}

export type IpVaultEntry = {
  id: string;
  ipAddress: string;
  ipVersion: string;
  formType: string;
  signerName: string | null;
  signerEmail: string | null;
  userAgent: string | null;
  capturedAt: Date;
  riskScore: number;
  suspicious: boolean;
  notes: string | null;
  booking: { id: string; bookingReference: string } | null;
  /** Approximate, IP-derived location captured with this event; null fields = not available. */
  geoCity: string | null;
  geoRegion: string | null;
  geoCountry: string | null;
  geoCountryCode: string | null;
  geoTimeZone: string | null;
  geoSource: string | null;
  geoPostalCode: string | null;
  geoLatitude: number | null;
  geoLongitude: number | null;
  geoAccuracyKm: number | null;
  geoStatus: string | null;
};

const IP_VAULT_ENTRY_SELECT = {
  id: true,
  encryptedIp: true,
  ipVersion: true,
  formType: true,
  signerName: true,
  signerEmail: true,
  userAgent: true,
  capturedAt: true,
  riskScore: true,
  suspicious: true,
  notes: true,
  booking: { select: { id: true, bookingReference: true } },
  geoCity: true,
  geoRegion: true,
  geoCountry: true,
  geoCountryCode: true,
  geoTimeZone: true,
  geoSource: true,
  geoPostalCode: true,
  geoLatitude: true,
  geoLongitude: true,
  geoAccuracyKm: true,
  geoStatus: true,
} as const;

type IpVaultRow = {
  id: string;
  encryptedIp: string;
  ipVersion: string;
  formType: string;
  signerName: string | null;
  signerEmail: string | null;
  userAgent: string | null;
  capturedAt: Date;
  riskScore: number;
  suspicious: boolean;
  notes: string | null;
  booking: { id: string; bookingReference: string } | null;
  geoCity: string | null;
  geoRegion: string | null;
  geoCountry: string | null;
  geoCountryCode: string | null;
  geoTimeZone: string | null;
  geoSource: string | null;
  geoPostalCode: string | null;
  geoLatitude: number | null;
  geoLongitude: number | null;
  geoAccuracyKm: number | null;
  geoStatus: string | null;
};

function toIpVaultEntry(r: IpVaultRow): IpVaultEntry {
  return {
    id: r.id,
    ipAddress: decryptIp(r.encryptedIp),
    ipVersion: r.ipVersion,
    formType: r.formType,
    signerName: r.signerName,
    signerEmail: r.signerEmail,
    userAgent: r.userAgent,
    capturedAt: r.capturedAt,
    riskScore: r.riskScore,
    suspicious: r.suspicious,
    notes: r.notes,
    booking: r.booking,
    geoCity: r.geoCity,
    geoRegion: r.geoRegion,
    geoCountry: r.geoCountry,
    geoCountryCode: r.geoCountryCode,
    geoTimeZone: r.geoTimeZone,
    geoSource: r.geoSource,
    geoPostalCode: r.geoPostalCode,
    geoLatitude: r.geoLatitude,
    geoLongitude: r.geoLongitude,
    geoAccuracyKm: r.geoAccuracyKm,
    geoStatus: r.geoStatus,
  };
}

/**
 * Complete signing-event IP history for one specific booking (every
 * NEW_BOOKING/EXCHANGE_BOOKING/CANCELLATION_CONFIRMATION row captured
 * against it, not just the latest) — same permission/IDOR/step-up/audit
 * gating as revealBookingIp, extended to return every event rather than
 * only the original Signature. Used by BookingIpReveal's "View full IP
 * history" panel on the Booking detail page.
 */
export async function getIpHistoryForBooking(bookingId: string): Promise<IpVaultEntry[] | { error: string }> {
  requireIdArgs(bookingId);
  let actor;
  try {
    actor = await authorizeIpVaultAccess(bookingId, "IP_VAULT_HISTORY_VIEWED");
  } catch (err) {
    // An actionable refusal is returned (a thrown message is masked in production); everything else stays a throw.
    if (err instanceof StepUpRequired) return { error: STEP_UP_MESSAGE };
    throw err;
  }

  const booking = await prisma.booking.findFirst({ where: { id: bookingId, ...bookingVisibilityWhere(actor) }, select: { id: true } });
  if (!booking) {
    await auditIpVaultAccess({ actorId: actor.id, action: "IP_VAULT_HISTORY_VIEWED", entityId: bookingId, success: false, reason: "BOOKING_NOT_ACCESSIBLE" });
    throw new Error(GENERIC_DENIAL);
  }

  const rows = await prisma.ipCapture.findMany({
    where: { bookingId, softDeletedAt: null },
    select: IP_VAULT_ENTRY_SELECT,
    orderBy: [{ capturedAt: "asc" }, { id: "asc" }],
  });

  await auditIpVaultAccess({ actorId: actor.id, action: "IP_VAULT_HISTORY_VIEWED", entityId: bookingId, success: true, resultCount: rows.length });

  return rows.map(toIpVaultEntry);
}

/**
 * Non-privileged masked preview for a booking's captured IP(s) — visible
 * to ANY authenticated staff account who can already see the booking at
 * all (ordinary bookingVisibilityWhere row-level scope, not the stricter
 * canRevealBookingIp gate). Not rate-limited or step-up gated — it
 * discloses a /8 (IPv4) or /16 (IPv6) block at most. Not audit-logged for
 * the same reason revealBookingIp's own denial path isn't logged per
 * masked view — only an actual full-value reveal is a privileged event
 * worth an audit row.
 */
export type IpVaultMaskedPreview =
  | { masked: string; count: number; ipVersion: "v4" | "v6"; /** The newest event is a cancellation, whose address the booking's own Reveal does not show. */ latestIsCancellation: boolean; reason?: undefined }
  | { masked: null; count: 0; ipVersion?: undefined; latestIsCancellation?: undefined; reason: string };

export async function getBookingIpMaskedPreview(bookingId: string): Promise<IpVaultMaskedPreview | null> {
  requireIdArgs(bookingId);
  const actor = await getCurrentAccount();
  if (!actor || actor.status !== "ACTIVE") return null;
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, ...bookingVisibilityWhere(actor) }, select: { id: true } });
  if (!booking) return null;

  const latest = await prisma.ipCapture.findFirst({
    where: { bookingId, softDeletedAt: null },
    orderBy: [{ capturedAt: "desc" }, { id: "desc" }],
    select: { encryptedIp: true, ipVersion: true, formType: true },
  });
  const count = await prisma.ipCapture.count({ where: { bookingId, softDeletedAt: null } });
  if (!latest) {
    // Distinguishes the common local-dev/no-reverse-proxy case (see
    // request-ip.ts's own module comment) from any other reason nothing
    // was captured, so the UI can explain rather than just say "missing".
    const reason =
      trustedProxyMode() === "none"
        ? 'No trusted reverse proxy is configured for this environment (TRUSTED_PROXY is unset) — see docs/DEPLOYMENT.md (section 5, "Set TRUSTED_PROXY").'
        : "No IP address was captured for this booking's signing event.";
    return { masked: null, count: 0, reason };
  }

  const plain = decryptIp(latest.encryptedIp);
  const ipVersion = latest.ipVersion === "v6" ? "v6" : "v4";
  return { masked: maskIp(plain, ipVersion), count, ipVersion, latestIsCancellation: latest.formType === "CANCELLATION_CONFIRMATION" };
}
