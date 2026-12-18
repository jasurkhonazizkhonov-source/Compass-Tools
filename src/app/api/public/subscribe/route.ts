import { sameText } from "@/lib/same-text";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { notifyNewSubscriber } from "@/server/admin-notifications";
import { readLimitedJson } from "@/server/security/read-limited-json";
import { guardWebsiteRequest, websiteGuardResponse } from "@/server/website-signature-guard";
import { checkPublicRateLimit, RATE_LIMITS } from "@/server/security/rate-limit";

// Part 10 — the public company website's newsletter/marketing signup form
// posts here. Same unauthenticated, companyId-required pattern as
// /api/public/contact-inquiry (see that route's comment for why companyId
// must be explicit in a multi-tenant app with no other trustworthy signal).
const subscribeSchema = z.object({
  companyId: z.string().min(1),
  email: z.string().email(),
  source: z.string().max(100).optional(),
});

export async function POST(req: Request) {
  // Pass 26 §35 — public-endpoint rate limiting, same pattern as
  // lead-capture's own route (see its comment).
  const rateLimitCheck = await checkPublicRateLimit(req.headers, "SUBSCRIBE", RATE_LIMITS.SUBSCRIBE);
  if (!rateLimitCheck.allowed) {
    return NextResponse.json(
      { ok: false, error: "Too many requests from this connection. Please wait a few minutes and try again." },
      { status: 429, headers: { "Retry-After": String(rateLimitCheck.retryAfterSeconds) } }
    );
  }

  // Bounded read (see read-limited-json.ts): an unauthenticated caller cannot make the server buffer an arbitrarily large body.
  const limited = await readLimitedJson(req);
  if (!limited.ok) return limited.response;
  const body: unknown = limited.value;

  const parsed = subscribeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "Invalid submission" }, { status: 400 });
  }
  const { companyId, source } = parsed.data;
  // The Business Flights website posts here from its server: a v2 signature (method, path, company, exact body, single use) is required whenever this
  // server has a LEAD_INGEST_SECRET, so nobody can enrol arbitrary addresses by calling this public route directly (website-signature-guard.ts).
  const guard = await guardWebsiteRequest({ req, body: limited.raw, companyId, rateLimit: { endpoint: "SUBSCRIBE", config: RATE_LIMITS.SUBSCRIBE } });
  if (!guard.ok) return websiteGuardResponse(guard);
  // Normalized the same way every other email field in this CRM is
  // (ContactEmail, bulk-contact-validation.ts, etc.) — without this,
  // "John@example.com" and "john@example.com" would pass the DB's
  // @@unique([companyId, email]) constraint as two distinct rows, since
  // Postgres text equality is case-sensitive by default.
  const email = parsed.data.email.trim().toLowerCase();

  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { id: true } });
  if (!company) {
    return NextResponse.json({ ok: false, error: "Unknown company" }, { status: 400 });
  }

  // Real bug found and fixed: same class as contact-inquiry's own route
  // (see its comment) — this write path was unguarded, unlike
  // lead-capture's, so an unexpected database exception would propagate
  // as Next's own generic, unstructured error rather than this endpoint's
  // own clean `{ok:false,error}` shape.
  let isNewSubscriber: boolean;
  try {
    // Idempotent — a returning subscriber who previously unsubscribed and
    // signs up again on the website has asked to hear from the company again:
    // they are re-subscribed, and the opt-out being lifted is written to the
    // audit log first (when it was made, how, and the stated reason category), so
    // it is never overwritten without trace. A SUPPRESSED address (bounce,
    // complaint, manual block) is NOT re-activated by this public form; the
    // caller is answered the same way, so the list cannot be probed. Existence is
    // checked (any letter case) first so the admin notification below only fires
    // for a genuinely new subscriber.
    const existing = await prisma.subscriber.findMany({
      where: { companyId, email: sameText(email) },
      select: { id: true, status: true, unsubscribedAt: true, unsubscribeSource: true, unsubscribeReasonCategory: true },
    });
    const suppressed = existing.find((s) => s.status === "SUPPRESSED");
    if (suppressed) {
      await prisma.auditLog.create({ data: { action: "SUBSCRIBER_RESUBSCRIBE_BLOCKED", entityType: "Subscriber", entityId: suppressed.id, metadata: { reason: "SUPPRESSED", formSource: source ?? null } } });
      return NextResponse.json({ ok: true });
    }
    // Re-subscribing also retires the previous unsubscribe's reason/follow-up: they
    // described a state that no longer exists, and must never read as the current one.
    // The person's own sign-up is the evidence: nobody on staff vouched for it (consentRecordedById stays empty), and a staff-typed address that the person later signs up
    // themselves becomes a customer opt-in.
    const consent = { consentBasis: "CUSTOMER_OPT_IN" as const, consentRecordedAt: new Date(), consentRecordedById: null, consentWording: null };
    const subscribed = {
      ...consent,
      status: "SUBSCRIBED" as const,
      unsubscribedAt: null,
      unsubscribeReasonCategory: null,
      unsubscribeReason: null,
      unsubscribeSource: null,
      unsubscribeRespondedAt: null,
      unsubscribeRespondedById: null,
      ...(source ? { source } : {}),
    };
    if (existing.length === 0) {
      await prisma.subscriber.upsert({ where: { companyId_email: { companyId, email } }, create: { companyId, email, source, ...consent }, update: subscribed });
    } else {
      const lifted = existing.filter((s) => s.status === "UNSUBSCRIBED");
      await prisma.$transaction([
        ...lifted.map((s) =>
          prisma.auditLog.create({
            data: {
              action: "SUBSCRIBER_RESUBSCRIBED",
              entityType: "Subscriber",
              entityId: s.id,
              metadata: { via: "WEBSITE_FORM", formSource: source ?? null, previouslyUnsubscribedAt: s.unsubscribedAt?.toISOString() ?? null, previousUnsubscribeSource: s.unsubscribeSource, previousReasonCategory: s.unsubscribeReasonCategory },
            },
          })
        ),
        prisma.subscriber.updateMany({ where: { id: { in: existing.map((s) => s.id) }, status: { not: "SUPPRESSED" } }, data: subscribed }),
      ]);
    }
    isNewSubscriber = existing.length === 0;
  } catch {
    return NextResponse.json({ ok: false, error: "Could not complete your subscription. Please try again." }, { status: 500 });
  }

  if (isNewSubscriber) {
    await notifyNewSubscriber(companyId, email).catch(() => undefined);
  }

  return NextResponse.json({ ok: true });
}
