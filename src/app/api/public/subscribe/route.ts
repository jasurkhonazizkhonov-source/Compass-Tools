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
  email: z.string().trim().email(),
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
  let isNewSubscriber = false;
  let alreadyRegistered = false;
  try {
    // An address is on the list once, and signing up again changes NOTHING about it: not its status, not the basis of its consent, not an earlier unsubscribe or
    // suppression (owner's rule, 21 Dec 2026 - without double opt-in this form cannot show that the person typing an address owns it, so it must not undo an
    // opt-out). Only a new address is written. An opted-out address is answered exactly like a new one, so the form does not say which it was; the attempt is
    // recorded so that staff can see it. Any letter case is the same address.
    const find = () => prisma.subscriber.findMany({ where: { companyId, email: sameText(email) }, select: { id: true, status: true } });
    let existing = await find();
    if (existing.length === 0) {
      // skipDuplicates + the unique (companyId, email): two submissions at once add one row and notify once; the loser falls through and reads the winner's row.
      const created = await prisma.subscriber.createMany({
        data: [{ companyId, email, source, consentBasis: "CUSTOMER_OPT_IN", consentRecordedAt: new Date() }],
        skipDuplicates: true,
      });
      isNewSubscriber = created.count === 1;
      if (!isNewSubscriber) existing = await find();
    }
    if (!isNewSubscriber) {
      const optedOut = existing.find((s) => s.status === "SUPPRESSED") ?? existing.find((s) => s.status === "UNSUBSCRIBED");
      if (optedOut) {
        await prisma.auditLog.create({ data: { action: "SUBSCRIBER_RESUBSCRIBE_BLOCKED", entityType: "Subscriber", entityId: optedOut.id, metadata: { reason: optedOut.status, formSource: source ?? null } } });
      } else {
        alreadyRegistered = existing.length > 0;
      }
    }
  } catch {
    return NextResponse.json({ ok: false, error: "Could not complete your subscription. Please try again." }, { status: 500 });
  }

  if (isNewSubscriber) {
    await notifyNewSubscriber(companyId, email).catch(() => undefined);
  }

  // `alreadyRegistered` is additive: a caller that reads only `ok` behaves as before.
  return NextResponse.json(alreadyRegistered ? { ok: true, alreadyRegistered: true } : { ok: true });
}
