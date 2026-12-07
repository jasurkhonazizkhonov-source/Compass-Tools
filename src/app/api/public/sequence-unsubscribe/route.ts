import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { checkPublicRateLimit, RATE_LIMITS } from "@/server/security/rate-limit";
import { readLimitedForm } from "@/server/security/read-limited-form";
import { isSameOriginPost } from "@/server/security/same-origin-post";
import { enrollmentAddresses, recordOptOut } from "@/server/email-opt-out";
import { doNotEmail } from "@/server/sequence-recipients";
import { unsubscribeResponse } from "@/server/unsubscribe-page";

/**
 * The unsubscribe link in every automated SEQUENCE email.
 *
 *   GET   shows a confirmation page and changes NOTHING: mail security scanners, link previews and browser pre-fetching open links on their own, and used to
 *         unsubscribe the customer (and silently end the follow-up) just by looking.
 *   POST  from that page performs the unsubscribe. Idempotent.
 *
 * The "token" is the SequenceEnrollment's own id, an opaque value that identifies nothing else; links already sent keep working. A link does not expire: someone must
 * always be able to stop the emails.
 *
 * Scope: stops this LEAD's sequence emails - every sequence, not only the one the clicked email came from; for a contact-only enrollment (no lead), the contact's
 * contact-only ones. A FAILED enrollment is ended too, so it cannot be restarted into the same inbox afterwards. The request is also recorded permanently against the
 * address(es) the sequence writes to (server/email-opt-out.ts), so no later sequence or marketing campaign reaches them, even after the lead or sequence is
 * deleted. It does not affect a staff member's own one-off email or messages about quotes and bookings.
 */

const FIELD = "enrollment";
const MAX_ID_LENGTH = 200;
const STOPPABLE = ["ACTIVE", "FAILED"] as const;

const inScope = (enrollment: { leadId: string | null; contactId: string }): Prisma.SequenceEnrollmentWhereInput => ({
  ...(enrollment.leadId ? { leadId: enrollment.leadId } : { leadId: null, contactId: enrollment.contactId }),
  status: { in: [...STOPPABLE] },
});

async function rateLimited(req: Request) {
  const check = await checkPublicRateLimit(req.headers, "SEQUENCE_UNSUBSCRIBE", RATE_LIMITS.UNSUBSCRIBE);
  return check.allowed ? null : unsubscribeResponse({ kind: "rate-limited" }, { "Retry-After": String(check.retryAfterSeconds) });
}

const find = (id: string) =>
  prisma.sequenceEnrollment.findUnique({ where: { id }, select: { id: true, leadId: true, contactId: true, recipientEmail: true, contact: { select: { primaryEmail: true, companyId: true } } } });

export async function GET(req: Request) {
  const limited = await rateLimited(req);
  if (limited) return limited;

  const id = new URL(req.url).searchParams.get(FIELD);
  if (!id) return unsubscribeResponse({ kind: "missing" });
  if (id.length > MAX_ID_LENGTH || id.includes("\u0000")) return unsubscribeResponse({ kind: "invalid" });

  try {
    const enrollment = await find(id);
    if (!enrollment) return unsubscribeResponse({ kind: "invalid" });
    // "Already" only when nothing is left to do: no sequence to stop AND the address already recorded (the link of a finished sequence still records the opt-out).
    if ((await prisma.sequenceEnrollment.count({ where: inScope(enrollment) })) === 0) {
      const addresses = enrollmentAddresses(enrollment);
      if (addresses.length === 0 || (await doNotEmail(enrollment.contact.companyId, addresses)).size === addresses.length) return unsubscribeResponse({ kind: "already", variant: "sequence" });
    }
    return unsubscribeResponse({ kind: "confirm", action: "/api/public/sequence-unsubscribe", tokenField: { name: FIELD, value: id }, askReason: false, variant: "sequence" });
  } catch {
    return unsubscribeResponse({ kind: "error" });
  }
}

export async function POST(req: Request) {
  const limited = await rateLimited(req);
  if (limited) return limited;

  // Bounded read first: an unauthenticated caller cannot make the server buffer an arbitrarily large body.
  const form = await readLimitedForm(req);
  // The form is only ever posted from the confirmation page.
  if (!isSameOriginPost(req)) return unsubscribeResponse({ kind: "error" });
  const id = form.ok ? form.form.get(FIELD) : null;
  if (typeof id !== "string" || !id) return unsubscribeResponse({ kind: "missing" });
  if (id.length > MAX_ID_LENGTH || id.includes("\u0000")) return unsubscribeResponse({ kind: "invalid" });

  try {
    const enrollment = await find(id);
    if (!enrollment) return unsubscribeResponse({ kind: "invalid" });
    const changed = await prisma.$transaction(async (tx) => {
      const stopped = await tx.sequenceEnrollment.updateMany({
        where: inScope(enrollment),
        data: { status: "UNSUBSCRIBED", nextSendAt: null, waitReason: null, stopReason: "CUSTOMER_UNSUBSCRIBED", stoppedAt: new Date() },
      });
      return stopped.count + (await recordOptOut(tx, enrollment.contact.companyId, enrollmentAddresses(enrollment), "SEQUENCE_LINK"));
    });
    return unsubscribeResponse({ kind: changed === 0 ? "already" : "done", variant: "sequence" });
  } catch {
    return unsubscribeResponse({ kind: "error" });
  }
}
