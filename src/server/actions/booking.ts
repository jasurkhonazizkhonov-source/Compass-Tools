"use server";

import { z } from "zod";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { logActivity } from "@/server/activity-log";
import { resolveExchangeRate, isExchangeRateMissing, computeBookingAmounts, convertAmount } from "@/lib/currency";
import { type EmailPaymentMethod } from "@/server/email/templates";
import { transitionQuoteStatus, notifyQuoteActivity } from "@/server/quote-status";
import { getPaymentVault } from "@/server/security/payment-vault";
import { recordHealthEvent } from "@/server/system/health-events";
import { auditCardEvent } from "@/server/security/card-audit";
import { CardVaultError } from "@/server/security/card-encryption";
import { isValidCardNumber, isValidExpiry, isValidCvvFormat, detectCardBrand, lastFour, digitsOnly, isPaymentAllocationValid } from "@/lib/card-validation";
import { getClientIp } from "@/lib/request-ip";
import { getRequestLocation } from "@/lib/request-geo";
import { recordIpCapture } from "@/server/security/ip-capture";
import { passengerSchema } from "@/server/actions/booking-schema";
import { BOOKING_LIMITS as L } from "@/lib/booking-limits";
import { sendBookingSignedNotification } from "@/server/booking-notification";
import { resolveBaseUrl } from "@/lib/company-config";
import { LEGAL_CONTENT_VERSION } from "@/lib/legal-content";
import { checkPublicRateLimitFromRequest, RATE_LIMITS } from "@/server/security/rate-limit";
import { BOOKABLE_QUOTE_STATUSES, isQuoteBookable } from "@/lib/exchange-proposal";
import { safeErrorTag } from "@/lib/safe-error-log";
import { runAfterResponse } from "@/lib/run-after-response";
import { generateBookingReference } from "@/lib/booking-reference";
import { prepareCvvForStorage, type PreparedCvv } from "@/server/security/booking-cvv";
import { requireIdArgs } from "@/server/action-args";
import { activeQuoteLinkWhere, isPlausibleQuoteToken } from "@/lib/quote-link";

/** Called when the customer opens the secure quote page. Advances SENT to
 * READ once — the `if` guard is what prevents a duplicate transition (and
 * duplicate agent notification) on every repeat page load/refresh. */
export async function trackQuoteView(token: string) {
  requireIdArgs(token);
  const quote = await prisma.quote.findUnique({ where: activeQuoteLinkWhere(token) });
  if (!quote) return;
  if (quote.status === "SENT") {
    await transitionQuoteStatus(quote.id, "READ", { activityDescription: "Customer opened the quote" });
  }
}

/** Called when the customer clicks "View Deal". Stronger engagement signal
 * than an email open — same repeat-visit dedup guard as trackQuoteView. */
// Real bug found and fixed: both this function and trackBookingFormStarted
// below already treat "no quote for this token" as an expected, silent
// no-op (the `if (!quote) return` line) — but until now that check only
// covered the moment of the FIRST lookup. A Quote is genuinely deletable
// (an Admin deleting its parent Lead/Contact cascades to it too, per
// schema.prisma's onDelete: Cascade), so if that delete lands in the
// narrow window between this function's own lookup and the WRITE further
// down the call chain (transitionQuoteStatus -> writeQuoteStatus's
// findUniqueOrThrow, or logActivity's quoteId foreign key below), the
// write throws a real, uncaught Prisma error straight through this
// customer-facing page's render — even though "the quote is gone" is
// exactly the same, already-handled condition as the first check, just
// observed a moment later. A customer opening a bookmarked/emailed quote
// link at the same moment an agent deletes that duplicate/test lead is a
// genuine, real-world way to hit this, not a contrived edge case.
// P2025 ("required record not found", from writeQuoteStatus's
// findUniqueOrThrow) and P2003 (a foreign key violation, from
// logActivity's activity.create referencing a quoteId/leadId/contactId
// that no longer exists) are the two Prisma error codes that mean
// specifically that — this narrowly catches only those and treats them as
// the same no-op the leading check already models, rather than a broad
// catch-all that would also swallow a genuine, unrelated bug.
function isVanishedRecordError(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && (err.code === "P2025" || err.code === "P2003");
}

export async function trackViewDealClicked(token: string) {
  requireIdArgs(token);
  // Only a well-formed token ever reaches the database. Called only from the customer's "View Deal" click; anything else (an unknown, expired or replaced link, any other
  // status) changes nothing, and a repeated click is a no-op once the quote is VIEWED.
  if (!isPlausibleQuoteToken(token)) return;
  const quote = await prisma.quote.findUnique({ where: activeQuoteLinkWhere(token) });
  if (!quote) return;
  if (quote.status === "SENT" || quote.status === "READ") {
    try {
      await transitionQuoteStatus(quote.id, "VIEWED", { activityDescription: "Customer clicked View Deal" });
    } catch (err) {
      if (!isVanishedRecordError(err)) throw err;
    }
  }
}

/** Called from the booking form itself on the customer's FIRST interaction (focusing or pressing a field), never when the page is merely fetched: a mail scanner or link
 * preview that downloads the page must not leave "customer started the booking form" on the timeline. Not a status
 * transition (booking-form entry isn't part of the linear quote-status
 * progression) — just an Activity-timeline record so agents can see the
 * customer got this far. Logged once per quote, not on every repeat visit
 * to the form (e.g. the customer navigating back to double-check details). */
export async function trackBookingFormStarted(token: string) {
  requireIdArgs(token);
  const quote = await prisma.quote.findUnique({ where: activeQuoteLinkWhere(token), select: { id: true, leadId: true, contactId: true } });
  if (!quote) return;
  try {
    const seen = () => ({ where: { quoteId: quote.id, type: "BOOKING_FORM_STARTED" as const }, select: { id: true } });
    if (await prisma.activity.findFirst(seen())) return;
    await prisma.$transaction(async (tx) => {
      // The page can be opened several times at once (the customer, a mail scanner, a link preview): they take turns here, and only the first writes.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`booking-form-started:${quote.id}`}, 0))`;
      if (await tx.activity.findFirst(seen())) return;
      await logActivity(
        {
          quoteId: quote.id,
          leadId: quote.leadId,
          contactId: quote.contactId,
          type: "BOOKING_FORM_STARTED",
          description: "Customer started the booking form",
        },
        tx
      );
    });
  } catch (err) {
    if (!isVanishedRecordError(err)) throw err;
  }
}

// One customer-entered card, as part of a (possibly multi-card) payment
// split. `cvv` is the card's security code, accepted as TRANSIENT input only:
// it is format-checked below and then dropped. It is never written to any
// table or the card vault, never cached, logged, e-mailed, audited, put in a
// response or in an error message, and nothing can read it back afterwards
// (there is deliberately no column or field anywhere for it). cardNumber
// likewise exists only transiently inside submitBooking()'s own function body
// until it has been encrypted. It is optional here only so a customer who
// still has the page open from before this field was restored is not
// rejected mid-checkout; the form itself requires it, and when it IS sent it
// must be well-formed.
const cardEntrySchema = z.object({
  cardholderName: z.string().min(1).max(L.signedName),
  cardNumber: z.string().min(12).max(23), // allows spaces; stripped before validation
  cvv: z.string().max(8).optional(),
  expiryMonth: z.number().int().min(1).max(12),
  expiryYear: z.number().int(),
  amount: z.number().positive(),
});

const submitBookingSchema = z.object({
  token: z.string(),
  // A quote prices a handful of travellers; the exact number is checked against the quote below. The ceiling only stops an enormous list from being parsed.
  passengers: z.array(passengerSchema).min(1).max(100),
  // The customer may type a contact number or address, or leave it blank to keep the one on file (the page only ever receives a masked copy): the server then fills it in from
  // the quote's own contact. One or the other is required; the final values are validated below exactly as before.
  contactPhone: z.string().max(L.phone).optional(),
  contactEmail: z.string().max(L.email).optional(),
  useContactPhoneOnFile: z.boolean().optional(),
  useContactEmailOnFile: z.boolean().optional(),
  billingAddress: z.string().min(1).max(L.addressLine),
  billingApt: z.string().max(L.addressPart).optional(),
  billingCity: z.string().min(1).max(L.addressPart),
  billingState: z.string().min(1).max(L.addressPart),
  billingZip: z.string().min(1).max(L.postalCode),
  billingCountry: z.string().min(1).max(L.addressPart),
  // Card collection — native CRM fields, no external processor. One or
  // more payment methods, each with its own allocated amount (a booking
  // may split payment across multiple cards) — the server independently
  // re-validates every one of these (format checks on the client are UX
  // only, never trusted as a security control) and independently
  // re-validates that the allocated amounts sum to the booking total.
  paymentMethods: z.array(cardEntrySchema).min(1).max(6),
  paymentConsent: z.literal(true),
  gratuityAmount: z.number().min(0),
  termsAccepted: z.literal(true),
  signedName: z.string().min(1).max(L.signedName),
});

export type SubmitBookingInput = z.infer<typeof submitBookingSchema>;

export type SubmitBookingResult =
  | { ok: true; bookingReference: string; bookingId: string; alreadyCompleted?: true }
  | { ok: false; error: string; /** The request may or may not have been recorded — the client keeps the form filled and re-checks instead of clearing it. */ outcomeUnknown?: true };

// Thrown inside the signing transaction when the quote is no longer in a
// bookable status at the moment of the write (cancelled, superseded, or
// already signed by a concurrent request). Aborting the transaction rolls
// back everything written so far in it.
class QuoteNoLongerBookableError extends Error {}

const GENERIC_INCOMPLETE_MESSAGE =
  "We couldn't confirm your booking right now. Nothing has been lost — please wait a minute and reload this page. If your booking was received you'll be taken to your confirmation; otherwise you can safely try again.";

/** One follow-up step: its failure is logged with a safe tag (class name /
 * Prisma code only, never the message) and NEVER propagated — by the time
 * these run, the booking is already durably committed. */
async function bestEffort(label: string, step: () => Promise<unknown>): Promise<void> {
  try {
    await step();
  } catch (err) {
    console.error(`[booking] POST_COMMIT_STEP_FAILED step=${label} (${safeErrorTag(err)})`);
    await recordHealthEvent({
      type: "BOOKING_POST_COMMIT_STEP_FAILED",
      category: "bookings",
      severity: "WARNING",
      discriminator: label,
      message: `A follow-up step (${label}) failed after a booking was saved. The booking itself is intact.`,
      metadata: { step: label, failure: safeErrorTag(err) },
    });
  }
}

function sameSigner(
  existing: { contactEmail: string; signature: { signedName: string } | null },
  submitted: { contactEmail: string; signedName: string }
): boolean {
  const norm = (s: string) => s.trim().toLowerCase();
  return !!existing.signature && norm(existing.signature.signedName) === norm(submitted.signedName) && norm(existing.contactEmail) === norm(submitted.contactEmail);
}

export async function submitBooking(input: SubmitBookingInput): Promise<SubmitBookingResult> {
  // Pass 25 §28 — public-endpoint rate limiting, checked first, before any
  // parsing/DB work. Fails open (never blocks) when no trustworthy client
  // IP is available — see rate-limit.ts's own doc comment for why that's
  // the correct, deliberate behavior, not an oversight. A database error
  // inside the limiter itself also fails open (logged): the limiter is an
  // anti-abuse control, and if the database is genuinely down the signing
  // transaction below fails on its own with a clear result.
  let rateLimitCheck: Awaited<ReturnType<typeof checkPublicRateLimitFromRequest>> = { allowed: true };
  try {
    rateLimitCheck = await checkPublicRateLimitFromRequest("BOOKING_SUBMIT", RATE_LIMITS.BOOKING_SUBMIT);
  } catch (err) {
    console.error(`[booking] RATE_LIMIT_CHECK_FAILED (${safeErrorTag(err)})`);
  }
  if (!rateLimitCheck.allowed) {
    return { ok: false, error: "Too many booking attempts from this connection. Please wait a few minutes and try again." };
  }

  // Server-side validation is authoritative. A malformed submission is a
  // normal, expected outcome for a public endpoint — returned as a result
  // the form can show, never thrown as an unhandled exception (which the
  // customer would see as a generic "This page couldn't load").
  const validated = submitBookingSchema.safeParse(input);
  if (!validated.success) {
    return { ok: false, error: "Some of the information provided is missing or invalid. Please review the form and try again." };
  }
  const submitted = validated.data;

  const quote = await prisma.quote.findUnique({
    where: activeQuoteLinkWhere(submitted.token),
    include: { lead: true, contact: true, agent: true, sentByAgent: true, booking: { include: { signature: true } } },
  });
  if (!quote) return { ok: false, error: "Quote not found" };
  if (quote.status === "CANCELED") return { ok: false, error: "This quote has been canceled" };

  // Contact details: what the customer typed, or (only when they asked for it) what this quote's own contact already has on file. Never a value from anywhere else.
  const contactPhone = submitted.contactPhone?.trim() || (submitted.useContactPhoneOnFile ? quote.contact.primaryPhone?.trim() : "") || "";
  const contactEmail = submitted.contactEmail?.trim() || (submitted.useContactEmailOnFile ? quote.contact.primaryEmail?.trim() : "") || "";
  if (!contactPhone || !z.string().email().max(L.email).safeParse(contactEmail).success) {
    return { ok: false, error: "Some of the information provided is missing or invalid. Please review the form and try again." };
  }
  const parsed = { ...submitted, contactPhone, contactEmail };
  if (quote.booking) {
    // Idempotent replay: the SAME signer re-submitting after a lost
    // response, a timeout, a refresh, or a browser retry gets the original
    // booking's confirmation — not a confusing "already booked" error for
    // something that did in fact succeed. Anyone else holding the link is
    // still refused.
    if (sameSigner(quote.booking, parsed)) {
      return { ok: true, bookingReference: quote.booking.bookingReference, bookingId: quote.booking.id, alreadyCompleted: true };
    }
    return { ok: false, error: "This quote has already been booked" };
  }
  // Pass 26 §2 — stale/superseded/pre-review token protection, the real
  // authorization boundary a customer's secureToken must satisfy before it
  // can ever create a Booking. isQuoteBookable (src/lib/exchange-proposal.ts)
  // is the one shared allow-list; only a quote actually SENT to the
  // customer and not yet acted on may be booked.
  if (!isQuoteBookable(quote.status)) {
    return { ok: false, error: "This link is no longer active. Please contact your travel agent for your current quote." };
  }

  if (isExchangeRateMissing(quote.currency, quote.exchangeRate ? Number(quote.exchangeRate) : null)) {
    return { ok: false, error: "This quote can't be booked online because its price needs to be corrected. Please contact your travel agent for an updated quote." };
  }

  // The travellers must be exactly the ones that were quoted and priced (the form offers one fixed slot per quoted adult, child and infant). The total comes from the
  // quote, so a request with more, fewer or differently-typed passengers would put travellers on the booking that nobody quoted or paid for.
  const travellers = (type: "ADULT" | "CHILD" | "INFANT") => parsed.passengers.filter((p) => p.type === type).length;
  if (travellers("ADULT") !== quote.adults || travellers("CHILD") !== quote.children || travellers("INFANT") !== quote.infants) {
    return { ok: false, error: "The passengers don't match this quote. Please reload the page and try again, or contact your travel agent." };
  }

  // Server-side payment validation — the authoritative check, independent
  // of whatever the client already validated. Error messages are always
  // generic; never echo any part of any submitted card number.
  // preparedCards holds every field that is retained; no security code is
  // ever part of it — see cardEntrySchema.
  // Each card's security code, held only until the signing time is fixed below and it can be encrypted (see retainedCvv).
  const pendingCvvs: Array<{ id: string; cvv: string | undefined }> = [];
  const preparedCards: Array<{ id: string; cardholderName: string; encryptedPan: string; last4: string; cardBrand: string | undefined; expiryMonth: number; expiryYear: number; amount: number }> = [];
  for (const card of parsed.paymentMethods) {
    const cardNumberDigits = digitsOnly(card.cardNumber);
    const cardBrand = detectCardBrand(cardNumberDigits);
    if (!isValidCardNumber(cardNumberDigits)) {
      return { ok: false, error: "Payment information could not be processed" };
    }
    if (!isValidExpiry(card.expiryMonth, card.expiryYear)) {
      return { ok: false, error: "Payment information could not be processed" };
    }
    // Format check only (3 digits; 4 for American Express), then discard. The
    // security code is not passed to anything below — not the vault, not the
    // database write, not the notification e-mails — and its error text is
    // the same generic message, never the value.
    if (card.cvv !== undefined && !isValidCvvFormat(card.cvv, cardBrand)) {
      return { ok: false, error: "Payment information could not be processed" };
    }
    const submittedCvv = card.cvv;
    (card as { cvv?: string }).cvv = undefined;
    // The row id is chosen first so it is bound into the ciphertext (AAD): the
    // encrypted number only decrypts as THIS payment-method row.
    const paymentMethodId = crypto.randomUUID();
    let encryptedPan: string;
    try {
      encryptedPan = await getPaymentVault().store(cardNumberDigits, paymentMethodId);
    } catch (err) {
      // e.g. the production fail-closed vault (see payment-vault.ts) or a
      // missing CARD_ENCRYPTION_KEY. A configuration problem, not the
      // customer's mistake — nothing has been written yet.
      console.error(`[booking] CARD_VAULT_UNAVAILABLE (${safeErrorTag(err)})`);
      // A tamper-evident security record too (fixed code only, no card data);
      // best-effort — it must never turn a safe refusal into a crash.
      await auditCardEvent({
        actorId: null,
        action: "CARD_ENCRYPTION_FAILED",
        entityId: quote.id,
        entityType: "Quote",
        success: false,
        reason: err instanceof CardVaultError ? err.code : "UNKNOWN",
        details: { source: "booking_submit" },
      }).catch(() => {});
      await recordHealthEvent({
        type: "BOOKING_PAYMENT_UNAVAILABLE",
        category: "payment",
        severity: "CRITICAL",
        message: "A customer tried to finish a booking but the card vault is unavailable (production guard closed, or CARD_ENCRYPTION_KEY missing/invalid — see System Health). No payment details were stored and no booking was recorded.",
      });
      return { ok: false, error: "We couldn't securely handle your payment details right now. No payment details were saved and no booking was recorded. Please try again shortly or contact your travel agent." };
    }
    pendingCvvs.push({ id: paymentMethodId, cvv: submittedCvv });
    preparedCards.push({
      id: paymentMethodId,
      cardholderName: card.cardholderName,
      encryptedPan,
      last4: lastFour(cardNumberDigits),
      cardBrand: cardBrand === "Unknown" ? undefined : cardBrand,
      expiryMonth: card.expiryMonth,
      expiryYear: card.expiryYear,
      amount: card.amount,
    });
    // Drop the plaintext number from the parsed input as soon as it has been
    // encrypted (JS cannot zero a string, but this removes our reference).
    (card as { cardNumber: string }).cardNumber = "";
  }

  // Server recomputes the total from the quote's own stored USD pricing —
  // never trusts a client-submitted total.
  // Booking currency always inherits the quote's own currency — the same
  // frozen exchange rate captured on Quote.exchangeRate when the quote was
  // sent (never a freshly-looked-up rate). `pricing` (customer currency) is the
  // authoritative total that payment allocation is validated against and that
  // gets persisted below; `usdPricing` is the quote's USD ledger. The gratuity
  // arrives in the quote's own currency, exactly as the customer chose it (see
  // computeBookingAmounts). A USD quote keeps rate 1.
  const rate = resolveExchangeRate(quote.currency, quote.exchangeRate ? Number(quote.exchangeRate) : null);
  const { customer: pricing, usd: usdPricing } = computeBookingAmounts(
    {
      adults: quote.adults,
      children: quote.children,
      infants: quote.infants,
      adultPrice: Number(quote.adultPrice),
      childPrice: Number(quote.childPrice),
      infantPrice: Number(quote.infantPrice),
      taxes: Number(quote.taxes),
      serviceFee: Number(quote.serviceFee),
    },
    parsed.gratuityAmount,
    rate
  );

  // Payment allocation must exactly cover the booking total — see
  // isPaymentAllocationValid's own comment for why.
  if (!isPaymentAllocationValid(preparedCards.map((c) => c.amount), pricing.total)) {
    return { ok: false, error: "Payment allocation does not match the booking total" };
  }

  const bookingReference = generateBookingReference();
  const headerList = await headers();
  // Server-determined only — never accepts a client-submitted IP field.
  // See request-ip.ts for the trusted-proxy assumption and IPv4/IPv6
  // validation (a malformed/spoofed header value resolves to undefined
  // rather than being stored as a garbage string).
  const ip = getClientIp(headerList);
  // Approximate, IP-derived location from the platform edge's own headers (read only
  // behind the trusted proxy — see request-geo.ts). Never client-supplied.
  const location = getRequestLocation(headerList);
  const userAgent = headerList.get("user-agent") ?? undefined;
  const now = new Date();

  // The security code of each card is encrypted NOW — `now` is the authoritative signing time (the same instant stored as the
  // quote's signedAt and the booking's termsAcceptedAt) and starts its fixed 24-hour clock — and kept only in the dedicated
  // PaymentMethodCvv row written in the transaction below (server/security/booking-cvv.ts). A failure to retain it never fails the
  // booking (the card is still stored; the Admin sees that no code is retained) but is surfaced on System Health; the plaintext
  // reference is dropped immediately either way.
  const retainedCvv = new Map<string, PreparedCvv>();
  let cvvNotRetained = 0;
  for (const pending of pendingCvvs) {
    const prepared = await prepareCvvForStorage(pending.cvv, pending.id, now, now);
    if (prepared) retainedCvv.set(pending.id, prepared);
    else if (pending.cvv) cvvNotRetained++;
    pending.cvv = undefined;
  }
  if (cvvNotRetained > 0) {
    await recordHealthEvent({
      type: "BOOKING_CVV_NOT_RETAINED",
      category: "payment",
      severity: "WARNING",
      message: "A customer's security code could not be retained for a booking (card vault unavailable). The booking and card were saved; the Admin will see that no CVV/CVC is available for manual charging.",
    });
  }

  // ── THE critical section ───────────────────────────────────────────────
  // Everything that must be all-or-nothing happens in ONE transaction: the
  // Booking (with its passengers, signature, status history and every
  // payment method), the Quote -> SIGNED transition, and the Lead -> BOOKED
  // transition with their histories. Previously these were separate writes
  // (booking, then each card, then a second transaction for the statuses),
  // so a failure or platform timeout partway through — likely, given ~50
  // sequential round trips to a remote database — left a Booking row with
  // no payment methods and a quote still not SIGNED; the customer's retry
  // then hit "already booked" and the booking form redirected to a
  // "confirmation" for a booking that was never actually completed.
  //
  // Race safety: the quote's own status is claimed with a conditional
  // updateMany FIRST. Only one concurrent request can move it out of a
  // bookable status; every other request sees count 0 and aborts, rolling
  // back. Booking.quoteId @unique remains the last-resort backstop (P2002).
  let booking;
  try {
    booking = await prisma.$transaction(
      async (tx) => {
        const claimed = await tx.quote.updateMany({
          where: { id: quote.id, status: { in: [...BOOKABLE_QUOTE_STATUSES] } },
          data: {
            status: "SIGNED",
            signedAt: now,
            lastActivityAt: now,
            // Quote.gratuity/Quote.total are the quote's own internal USD
            // ledger fields — must stay USD here (usdPricing), never the
            // currency-converted `pricing`, or a non-USD quote's own record
            // would be silently corrupted with converted numbers.
            gratuity: usdPricing.gratuity,
            total: usdPricing.total,
          },
        });
        if (claimed.count === 0) throw new QuoteNoLongerBookableError();

        const created = await tx.booking.create({
          data: {
            quoteId: quote.id,
            leadId: quote.leadId,
            contactId: quote.contactId,
            bookingReference,
            contactPhone: parsed.contactPhone,
            contactEmail: parsed.contactEmail,
            billingAddress: parsed.billingAddress,
            billingApt: parsed.billingApt,
            billingCity: parsed.billingCity,
            billingState: parsed.billingState,
            billingZip: parsed.billingZip,
            billingCountry: parsed.billingCountry,
            gratuityAmount: pricing.gratuity,
            totalAmount: pricing.total,
            termsAcceptedAt: now,
            // Pass 24 — the version of the legal text actually shown on THIS
            // signing; never touched afterward.
            termsVersion: LEGAL_CONTENT_VERSION,
            status: "PENDING_TICKETING",
            // These columns are ALWAYS USD (the same "agent tracks internal
            // cost in USD" convention Quote uses), unlike gratuityAmount/
            // totalAmount above, which are the customer-currency-converted
            // `pricing` values.
            //
            // fareAmount is the internal TICKET NETT COST — what the agency
            // actually pays for the ticket — and is deliberately left UNSET
            // here. It used to be pre-filled with the customer's selling
            // price (usdPricing.ticketSubtotal), which is a different
            // number entirely: it silently made every new booking look like
            // zero profit and put the customer's price in a field that must
            // hold the real expenditure. The Ticketing Agent/Admin enters it
            // (it is required before a booking can be confirmed), and it
            // never overwrites — nor is overwritten by — the signed price.
            //
            // Taxes and the issuing fee keep their pre-existing pre-fill from
            // the quote's pass-through amounts; the agent edits them if the
            // real cost differs.
            taxAmount: usdPricing.taxes,
            serviceFeeAmount: usdPricing.serviceFee,
            statusHistory: { create: [{ toStatus: "PENDING_TICKETING" }] },
            passengers: {
              create: parsed.passengers.map((p) => ({
                type: p.type,
                firstName: p.firstName,
                middleName: p.middleName,
                lastName: p.lastName,
                // Explicit UTC-midnight anchor for this date-only value —
                // see the established pattern for date-only fields.
                dateOfBirth: p.dateOfBirth ? new Date(`${p.dateOfBirth}T00:00:00.000Z`) : undefined,
                gender: p.gender,
                tsaKnownTravelerNumber: p.tsaKnownTravelerNumber,
                globalEntryNumber: p.globalEntryNumber,
                frequentFlyerAirline: p.frequentFlyerAirline,
                frequentFlyerNumber: p.frequentFlyerNumber,
              })),
            },
            signature: {
              create: { signedName: parsed.signedName, ipAddress: ip, userAgent },
            },
            paymentMethods: {
              create: preparedCards.map((c) => ({
                id: c.id,
                // Also attributed to the customer's Contact record (§34): a
                // booking-submitted card must show up under the Contact's own
                // "Payment Methods" section, not only on this booking.
                contactId: quote.contactId,
                cardholderName: c.cardholderName,
                encryptedPan: c.encryptedPan,
                last4: c.last4,
                cardBrand: c.cardBrand,
                expiryMonth: c.expiryMonth,
                expiryYear: c.expiryYear,
                amountAllocated: c.amount,
                consentGivenAt: now,
                ...(retainedCvv.has(c.id)
                  ? { retainedSecurityCode: { create: { encryptedCvv: retainedCvv.get(c.id)!.encryptedCvv, signedAt: retainedCvv.get(c.id)!.signedAt, expiresAt: retainedCvv.get(c.id)!.expiresAt } } }
                  : {}),
              })),
            },
          },
          include: { signature: true },
        });

        await tx.quoteStatusHistory.create({ data: { quoteId: quote.id, fromStatus: quote.status, toStatus: "SIGNED" } });
        await tx.lead.update({ where: { id: quote.leadId }, data: { status: "BOOKED" } });
        await tx.leadStatusHistory.create({ data: { leadId: quote.leadId, fromStatus: quote.lead.status, toStatus: "BOOKED" } });
        return created;
      },
      // Interactive-transaction defaults (2s to acquire / 5s to finish) are
      // far too tight for a multi-statement write over a high-latency link
      // and would abort a perfectly healthy booking. Bounded well inside the
      // 60s function limit (see quote/layout.tsx).
      { maxWait: 15_000, timeout: 40_000 }
    );
  } catch (err) {
    if (err instanceof QuoteNoLongerBookableError) {
      // Lost a race: another request signed this quote, or it was
      // cancelled/superseded between our read and our write. If it was the
      // same signer's duplicate, replay that booking's confirmation.
      const winner = await findBookingForReplay(quote.id, parsed);
      if (winner) return { ok: true, bookingReference: winner.bookingReference, bookingId: winner.id, alreadyCompleted: true };
      return { ok: false, error: "This link is no longer active. Please contact your travel agent for your current quote." };
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const winner = await findBookingForReplay(quote.id, parsed);
      if (winner) return { ok: true, bookingReference: winner.bookingReference, bookingId: winner.id, alreadyCompleted: true };
      return { ok: false, error: "This quote has already been booked" };
    }
    // Anything else (a dropped connection, a pool timeout, a commit whose
    // outcome is unknown): log the safe category, then check whether the
    // transaction actually committed before telling the customer anything.
    console.error(`[booking] SIGNING_TRANSACTION_FAILED (${safeErrorTag(err)})`);
    await runAfterResponse(async () => {
      await recordHealthEvent({
        type: "BOOKING_SIGNING_FAILED",
        category: "bookings",
        severity: "CRITICAL",
        message: "A customer's booking submission hit a database/transaction error. The outcome was re-checked before answering the customer.",
        metadata: { failure: safeErrorTag(err) },
      });
    });
    let committed: Awaited<ReturnType<typeof findBookingForReplay>> = null;
    try {
      committed = await findBookingForReplay(quote.id, parsed);
    } catch {
      // Could not even look — the outcome is genuinely unknown.
    }
    if (committed) return { ok: true, bookingReference: committed.bookingReference, bookingId: committed.id, alreadyCompleted: true };
    return { ok: false, error: GENERIC_INCOMPLETE_MESSAGE, outcomeUnknown: true };
  }

  // ── Committed. Nothing below can fail the booking. ─────────────────────
  // Correlation log for the signing event itself (never the raw IP — only
  // whether one was captured; see request-ip.ts / ip-encryption.ts).
  console.log(
    JSON.stringify({
      event: "booking_signed",
      bookingId: booking.id,
      signatureId: booking.signature!.id,
      signedAt: booking.signature!.signedAt.toISOString(),
      ipCaptured: ip != null,
    })
  );

  revalidatePath(`/leads/${quote.leadId}`);
  revalidatePath("/leads");
  revalidatePath(`/quotes/${quote.id}`);
  revalidatePath("/bookings");
  revalidatePath("/dashboard");

  // Everything else — the IP vault record, the activity-timeline entry, the
  // agent notification and the staff email — is deliberately AFTER the
  // response: it is optional relative to the booking existing, and a Gmail
  // outage or slow email API previously sat on the customer's critical path
  // (and, when it threw, made a successfully signed booking look failed).
  await runAfterResponse(async () => {
    await Promise.allSettled([
      bestEffort("ip_vault", () =>
        // "IP vault" — an additional, permanent, encrypted, cross-booking
        // history row on top of this booking's own Signature.ipAddress.
        // Covers both a first-time booking and an exchange's signing step.
        recordIpCapture({
          ip,
          userAgent,
          location,
          formType: quote.originalQuoteId ? "EXCHANGE_BOOKING" : "NEW_BOOKING",
          bookingId: booking.id,
          signerName: parsed.signedName,
          signerEmail: parsed.contactEmail,
          companyId: quote.contact?.companyId,
          quoteId: quote.id,
        })
      ),
      bestEffort("activity_log", () =>
        logActivity({
          quoteId: quote.id,
          leadId: quote.leadId,
          contactId: quote.contactId,
          bookingId: booking.id,
          type: "BOOKING_SUBMITTED",
          description: `Booking ${bookingReference} submitted by customer`,
        })
      ),
      // SIGNED is transitioned inline above (atomic with the Lead -> BOOKED
      // update), so the agent notification that transitionQuoteStatus would
      // normally fire is sent here instead, keeping this path consistent
      // with every other quote-status transition.
      bestEffort("agent_notification", () =>
        notifyQuoteActivity(
          { id: quote.id, agentId: quote.agentId, leadId: quote.leadId, quoteNumber: quote.quoteNumber, contact: quote.contact },
          "SIGNED"
        )
      ),
    ]);

    // "Booking Form Signed" staff notification email — see
    // src/server/booking-notification.ts for recipient/sender/idempotency
    // logic. It never throws, but is wrapped anyway: this is the step most
    // exposed to an external API (Gmail).
    await bestEffort("staff_email", async () => {
      const baseUrl = resolveBaseUrl();
      const paymentMethods: EmailPaymentMethod[] = preparedCards.map((c) => ({
        cardBrand: c.cardBrand ?? null,
        last4: c.last4,
        expiryMonth: c.expiryMonth,
        expiryYear: c.expiryYear,
        amountAllocated: c.amount,
      }));

      await sendBookingSignedNotification({
        bookingId: booking.id,
        bookingReference,
        bookingCreatedAt: booking.createdAt,
        bookingUrl: `${baseUrl}/bookings/${booking.id}`,
        quoteId: quote.id,
        leadId: quote.leadId,
        contactId: quote.contactId,
        // The user who ORIGINALLY sent this quote, not necessarily whoever
        // currently owns the lead — see Quote.sentByAgentId's doc comment.
        agent: (() => {
          const sender = quote.sentByAgent ?? quote.agent;
          return sender ? { id: sender.id, email: sender.email, fullName: sender.fullName } : null;
        })(),
        customerFirstName: quote.contact.firstName,
        customerMiddleName: quote.contact.middleName,
        customerLastName: quote.contact.lastName,
        ip,
        signedName: parsed.signedName,
        contactEmail: parsed.contactEmail,
        contactPhone: parsed.contactPhone,
        passengers: parsed.passengers.map((p) => ({
          firstName: p.firstName,
          middleName: p.middleName ?? null,
          lastName: p.lastName,
          gender: p.gender,
          dateOfBirth: p.dateOfBirth ? new Date(`${p.dateOfBirth}T00:00:00.000Z`) : null,
          type: p.type,
        })),
        paymentMethods,
        pricing: {
          adults: quote.adults,
          children: quote.children,
          infants: quote.infants,
          adultPrice: convertAmount(Number(quote.adultPrice), rate),
          childPrice: convertAmount(Number(quote.childPrice), rate),
          infantPrice: convertAmount(Number(quote.infantPrice), rate),
          taxes: pricing.taxes,
          serviceFee: pricing.serviceFee,
          gratuity: pricing.gratuity,
          total: pricing.total,
          currency: quote.currency,
        },
      });
    });
  });

  return { ok: true, bookingReference, bookingId: booking.id };
}

/** The booking for this quote, if one exists and was signed by the same
 * person (name + email) as the current submission. Used to turn a lost
 * race, a P2002, or an ambiguous commit into the original confirmation. */
async function findBookingForReplay(quoteId: string, submitted: { contactEmail: string; signedName: string }) {
  const existing = await prisma.booking.findUnique({
    where: { quoteId },
    select: { id: true, bookingReference: true, contactEmail: true, signature: { select: { signedName: true } } },
  });
  return existing && sameSigner(existing, submitted) ? existing : null;
}
