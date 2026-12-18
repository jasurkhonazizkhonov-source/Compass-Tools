"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getCurrentAccount } from "@/lib/dev-session";
import { logActivity } from "@/server/activity-log";
import { canRevealPaymentMethod, canConfirmPayment } from "@/lib/permissions";
import { getPaymentVault } from "@/server/security/payment-vault";
import { CardVaultError, PURGED_REFERENCE } from "@/server/security/card-encryption";
import { requireRecentLogin, RECENT_LOGIN_WINDOW_MS } from "@/server/security/privileged-access";
import { checkAccountRateLimit, RATE_LIMITS } from "@/server/security/rate-limit";
import { auditCardEvent } from "@/server/security/card-audit";
import { isChargeAmountAllowed } from "@/lib/payment-limits";
import { round2 } from "@/lib/pricing";
import { canAccessPaymentMethod } from "@/server/payment-method-access";
import { bookingVisibilityWhere } from "@/server/visibility";
import { formatMoney, isSupportedCurrency } from "@/lib/currency";
import { destroyCvv } from "@/server/security/booking-cvv";
import { requireIdArgs } from "@/server/action-args";
import type { PaymentChargeStatus } from "@/generated/prisma/client";

async function auditPaymentMethodAccess(params: {
  actorId: string | undefined;
  paymentMethodId: string;
  bookingId: string | undefined | null;
  last4: string | undefined | null;
  success: boolean;
  reason?: string;
}) {
  await auditCardEvent({
    actorId: params.actorId,
    action: params.success ? "PAYMENT_METHOD_REVEALED" : "PAYMENT_METHOD_REVEAL_DENIED",
    entityId: params.paymentMethodId,
    success: params.success,
    reason: params.reason,
    // Deliberately never includes the PAN or CVV — only the last four
    // digits (already-masked data), never the full card number.
    details: { bookingId: params.bookingId ?? null, last4: params.last4 ?? null },
  });
}

const GENERIC_DENIAL = "You are not authorized to reveal this payment method";

/**
 * A refusal the user can act on (sign in again, wait, ...) is RETURNED, not
 * thrown: Next.js replaces the message of any error thrown from a Server
 * Action with an opaque digest in production, so a thrown "please sign in
 * again" would reach the user as gibberish. Authorization failures (no
 * session / no grant / not found / not accessible) still throw the generic
 * denial — they must not explain themselves.
 */
export type RevealResult =
  | { cardholderName: string; pan: string; cardBrand: string | null; expiryMonth: number; expiryYear: number }
  | { error: string };

/**
 * The privileged reveal workflow. Every step fails closed and is audited:
 *   1. Authenticated, ACTIVE session.
 *   2. Per-account rate limit (CARD_REVEAL) — counts every attempt, so a
 *      stolen session or a script cannot harvest cards; hitting it is audited.
 *   3. Explicit `payments.reveal` grant on an eligible role. No role — Admin
 *      included — has Reveal by role alone.
 *   4. This specific record is one the account may see (IDOR/BOLA) — the same
 *      row-level visibility every other booking/contact read uses.
 *   5. Recent sign-in (privileged-access.ts requireRecentLogin) in every
 *      production-class environment, however the vault was enabled.
 *   6. Decrypt through the PaymentVault (row id is bound into the ciphertext).
 *      A decrypt failure is audited with a fixed error code, never a message.
 *   7. Audit the success (actor, record, IP, user agent, correlation id).
 *   The PAN is returned only to this call's caller; the UI shows it briefly,
 *   never persists it, and hides it on a timer / tab change.
 * This is the only export in the codebase that reads encryptedPan.
 */
export async function revealPaymentMethod(paymentMethodId: string): Promise<RevealResult> {
  requireIdArgs(paymentMethodId);
  const actor = await getCurrentAccount();

  if (!actor || actor.status !== "ACTIVE") {
    await auditPaymentMethodAccess({ actorId: actor?.id, paymentMethodId, bookingId: undefined, last4: undefined, success: false, reason: "NO_ACTIVE_SESSION" });
    throw new Error(GENERIC_DENIAL);
  }

  const limit = await checkAccountRateLimit(actor.id, "CARD_REVEAL", RATE_LIMITS.CARD_REVEAL);
  if (!limit.allowed) {
    await auditCardEvent({
      actorId: actor.id,
      action: "PAYMENT_METHOD_REVEAL_RATE_LIMITED",
      entityId: paymentMethodId,
      success: false,
      reason: "RATE_LIMITED",
      details: { retryAfterSeconds: limit.retryAfterSeconds },
    });
    return { error: `Too many Reveal attempts. Please wait ${Math.max(1, Math.ceil(limit.retryAfterSeconds / 60))} minute(s) and try again.` };
  }

  if (!canRevealPaymentMethod(actor)) {
    await auditPaymentMethodAccess({ actorId: actor.id, paymentMethodId, bookingId: undefined, last4: undefined, success: false, reason: "MISSING_PERMISSION" });
    throw new Error(GENERIC_DENIAL);
  }

  const paymentMethod = await prisma.paymentMethod.findUnique({
    where: { id: paymentMethodId },
    select: { id: true, encryptedPan: true, status: true, cardholderName: true, cardBrand: true, expiryMonth: true, expiryYear: true, last4: true, bookingId: true, contactId: true },
  });
  if (!paymentMethod) {
    await auditPaymentMethodAccess({ actorId: actor.id, paymentMethodId, bookingId: undefined, last4: undefined, success: false, reason: "NOT_FOUND" });
    throw new Error(GENERIC_DENIAL);
  }

  // Protects against IDOR/BOLA — a valid paymentMethodId alone is not
  // enough; the underlying booking OR contact (whichever this card is
  // actually attached to) must also be one this account can see.
  const accessible = await canAccessPaymentMethod(actor, paymentMethod);
  if (!accessible) {
    await auditPaymentMethodAccess({ actorId: actor.id, paymentMethodId, bookingId: paymentMethod.bookingId, last4: paymentMethod.last4, success: false, reason: "RECORD_NOT_ACCESSIBLE" });
    throw new Error(GENERIC_DENIAL);
  }

  if (paymentMethod.status === "ARCHIVED" || paymentMethod.encryptedPan === PURGED_REFERENCE) {
    await auditPaymentMethodAccess({ actorId: actor.id, paymentMethodId, bookingId: paymentMethod.bookingId, last4: paymentMethod.last4, success: false, reason: "CARD_REMOVED" });
    return { error: "This card has been removed and can no longer be revealed" };
  }

  const stepUp = requireRecentLogin(actor.sessionCreatedAt);
  if (!stepUp.ok) {
    await auditPaymentMethodAccess({ actorId: actor.id, paymentMethodId, bookingId: paymentMethod.bookingId, last4: paymentMethod.last4, success: false, reason: stepUp.reason });
    return { error: `For security, Reveal requires a sign-in within the last ${RECENT_LOGIN_WINDOW_MS / 60000} minutes. Sign out, sign back in, then try again.` };
  }

  let pan: string;
  try {
    pan = await getPaymentVault().reveal(paymentMethod.encryptedPan, paymentMethod.id);
  } catch (err) {
    const code = err instanceof CardVaultError ? err.code : "UNKNOWN";
    await auditCardEvent({
      actorId: actor.id,
      action: "CARD_DECRYPTION_FAILED",
      entityId: paymentMethod.id,
      success: false,
      reason: code,
      details: { bookingId: paymentMethod.bookingId, last4: paymentMethod.last4 },
    });
    return { error: "This card could not be decrypted. Please contact an administrator." };
  }
  await auditPaymentMethodAccess({ actorId: actor.id, paymentMethodId, bookingId: paymentMethod.bookingId, last4: paymentMethod.last4, success: true });

  return {
    cardholderName: paymentMethod.cardholderName,
    pan,
    cardBrand: paymentMethod.cardBrand,
    expiryMonth: paymentMethod.expiryMonth,
    expiryYear: paymentMethod.expiryYear,
  };
}

const confirmPaymentSchema = z.object({
  bookingId: z.string(),
  paymentMethodId: z.string(),
  amount: z.number().positive(),
  status: z.enum(["SUCCEEDED", "FAILED"]),
  // A card number typed into a free-text note must never be stored.
  referenceNote: z
    .string()
    .max(500)
    .refine((v) => !/\b(?:\d[ -]?){13,19}\b/.test(v), "Never put card numbers in a note")
    .optional(),
  /** One id per filled-in form: the same request arriving again records nothing new. */
  requestId: z.string().uuid(),
  /** Set only after the person was told this card already has an identical successful charge and confirmed a second one. */
  confirmRepeat: z.boolean().optional(),
  /** Set only after the person was shown that the recorded successful payments on this card would exceed its allocation and chose to record this one anyway. */
  confirmOverAllocation: z.boolean().optional(),
});

export type ConfirmPaymentResult =
  | { id: string; status: PaymentChargeStatus; replayed: boolean; needsConfirmation?: undefined }
  | { needsConfirmation: true; message: string; overAllocation?: { allocated: number; alreadyRecorded: number; overBy: number } };

/**
 * Replaces the old Stripe-driven automatic charge-success signal: an
 * authorized human (payments.charge) attests that they personally
 * processed a SPECIFIC payment method's charge with the airline/supplier
 * — using the card revealed above, entered by hand into that external
 * system — and records the outcome. A booking may have multiple payment
 * methods (split payment across cards); each is confirmed independently,
 * identified explicitly by paymentMethodId rather than assuming "the"
 * booking's card. Does NOT touch Quote status — that's driven purely by
 * the Booking's own ticketing status via updateBookingTicketing() (see
 * quote-status.ts's reconcileQuoteStatus).
 *
 * Recorded once: the card's row is locked while the charge is written, a
 * request id that was already used answers with the charge it recorded (no new
 * row, activity or status change), and a second SUCCEEDED charge of the same
 * amount on the same card (two tabs, two people) is only written after an
 * explicit confirmation. Existing charges are never changed or removed.
 */
export async function confirmPaymentReceived(input: z.infer<typeof confirmPaymentSchema>): Promise<ConfirmPaymentResult> {
  const data = confirmPaymentSchema.parse(input);
  const actor = await getCurrentAccount();
  if (!actor || actor.status !== "ACTIVE" || !canConfirmPayment(actor)) {
    throw new Error("You are not authorized to record payment confirmations");
  }

  // IDOR/BOLA protection — a valid bookingId alone is not enough; it must
  // also be a booking this account can see under normal row-level scope.
  // Previously this looked up ANY booking by raw id with no ownership/
  // visibility check, letting any account with payments.charge record a
  // charge against a booking outside their own scope.
  const accessible = await prisma.booking.findFirst({
    where: { id: data.bookingId, ...bookingVisibilityWhere(actor) },
    select: { id: true },
  });
  if (!accessible) {
    throw new Error("This booking is not accessible");
  }

  const booking = await prisma.booking.findUniqueOrThrow({
    where: { id: data.bookingId },
    select: {
      id: true,
      leadId: true,
      contactId: true,
      paymentMethods: { select: { id: true, amountAllocated: true } },
      quote: { select: { currency: true } },
    },
  });
  const paymentMethod = booking.paymentMethods.find((pm) => pm.id === data.paymentMethodId);
  if (!paymentMethod) {
    throw new Error("This payment method is not on file for this booking");
  }
  // Sanity-capped against this specific card's own allocation, not the
  // whole booking total — a $200 card should never be charged $2,000 just
  // because the booking total happens to be that large.
  if (!isChargeAmountAllowed(data.amount, Number(paymentMethod.amountAllocated))) {
    throw new Error("That amount is outside the allowed range for this payment method");
  }

  // The customer's own payment currency (never a bare $ for AUD/EUR/GBP…).
  const chargeCurrency = isSupportedCurrency(booking.quote.currency) ? booking.quote.currency : "USD";
  const amount = round2(data.amount); // as stored (two decimals), so comparisons below see what the database sees
  const outcome = await prisma.$transaction(async (tx) => {
    // Concurrent confirmations for this card wait here, one after the other.
    await tx.$queryRaw`SELECT "id" FROM "PaymentMethod" WHERE "id" = ${paymentMethod.id} FOR UPDATE`;

    const prior = await tx.paymentCharge.findUnique({ where: { idempotencyKey: data.requestId }, select: { id: true, status: true, paymentMethodId: true, amount: true } });
    if (prior) {
      if (prior.paymentMethodId !== paymentMethod.id || prior.status !== data.status || Number(prior.amount) !== amount) {
        throw new Error("This payment record was already submitted with different details. Reload the page and try again.");
      }
      return { kind: "replay" as const, charge: prior };
    }

    if (data.status === "SUCCEEDED" && !data.confirmRepeat) {
      const same = await tx.paymentCharge.findFirst({ where: { paymentMethodId: paymentMethod.id, status: "SUCCEEDED", amount }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
      if (same) return { kind: "repeat" as const, recordedAt: same.createdAt };
    }

    // This is a RECORD of a payment taken outside the CRM (the CRM never charges a card). If the successful payments recorded on this card would total more than the amount
    // allocated to it, the person is told and must confirm; anyone allowed to record payments may. Whatever is recorded past the allocation is written to the audit log in
    // the same transaction. Nothing is blocked outright and no existing record is touched: deposits, instalments and add-ons are legitimate, but they should be deliberate.
    let alreadyRecorded = 0;
    let overBy = 0;
    if (data.status === "SUCCEEDED") {
      const sum = await tx.paymentCharge.aggregate({ where: { paymentMethodId: paymentMethod.id, status: "SUCCEEDED" }, _sum: { amount: true } });
      alreadyRecorded = Number(sum._sum.amount ?? 0);
      overBy = round2(alreadyRecorded + amount - Number(paymentMethod.amountAllocated));
      if (overBy > 0 && !data.confirmOverAllocation) return { kind: "over" as const, alreadyRecorded, overBy };
    }

    const charge = await tx.paymentCharge.create({
      data: {
        paymentMethodId: paymentMethod.id,
        amount,
        // amountAllocated (validated above) is denominated in the booking's
        // own currency (inherited from the quote) — this charge record must
        // say the same, not silently default to "usd".
        currency: booking.quote.currency.toLowerCase(),
        status: data.status,
        referenceNote: data.referenceNote,
        initiatedById: actor.id,
        idempotencyKey: data.requestId,
      },
    });
    // The card's displayed status follows the money actually recorded on it. A FAILED attempt moves it to FAILED only while no successful payment is recorded on this
    // card: a later failed attempt (for example a second, unsuccessful try for the balance) is still written to the history and the activity timeline below, but it must
    // not relabel a card that already has a SUCCEEDED payment as FAILED. A successful payment always marks it CONFIRMED.
    const hasSucceededPayment = data.status === "FAILED" && (await tx.paymentCharge.count({ where: { paymentMethodId: paymentMethod.id, status: "SUCCEEDED" } })) > 0;
    if (!hasSucceededPayment) {
      await tx.paymentMethod.update({
        where: { id: paymentMethod.id },
        data: { workflowStatus: data.status === "SUCCEEDED" ? "CONFIRMED" : "FAILED" },
      });
    }
    await logActivity(
      {
        bookingId: booking.id,
        leadId: booking.leadId,
        contactId: booking.contactId,
        actorId: actor.id,
        type: "PAYMENT_CONFIRMED",
        description:
          data.status === "SUCCEEDED"
            ? `Payment of ${formatMoney(amount, chargeCurrency)} confirmed manually${overBy > 0 ? ` (${formatMoney(overBy, chargeCurrency)} over this card's allocation, recorded after confirmation)` : ""}`
            : `Payment attempt of ${formatMoney(amount, chargeCurrency)} recorded as failed${hasSucceededPayment ? " (a successful payment is already recorded on this card, so its status is unchanged)" : ""}`,
      },
      tx
    );
    if (overBy > 0) {
      await tx.auditLog.create({
        data: {
          actorId: actor.id,
          action: "PAYMENT_OVER_ALLOCATION_RECORDED",
          entityType: "PaymentMethod",
          entityId: paymentMethod.id,
          metadata: { bookingId: booking.id, chargeId: charge.id, currency: chargeCurrency, allocated: Number(paymentMethod.amountAllocated), alreadyRecorded, amount, overBy },
        },
      });
    }
    return { kind: "recorded" as const, charge };
  });

  if (outcome.kind === "over") {
    const allocated = Number(paymentMethod.amountAllocated);
    return {
      needsConfirmation: true,
      message: `This card is allocated ${formatMoney(allocated, chargeCurrency)}; the successful payments already recorded on it total ${formatMoney(outcome.alreadyRecorded, chargeCurrency)}. Recording ${formatMoney(amount, chargeCurrency)} would bring that to ${formatMoney(round2(outcome.alreadyRecorded + amount), chargeCurrency)}, which is ${formatMoney(outcome.overBy, chargeCurrency)} more than the allocation. Record it anyway?`,
      overAllocation: { allocated, alreadyRecorded: outcome.alreadyRecorded, overBy: outcome.overBy },
    };
  }

  if (outcome.kind === "repeat") {
    return {
      needsConfirmation: true,
      message: `This card already has a successful payment of ${formatMoney(amount, chargeCurrency)} recorded on ${outcome.recordedAt.toISOString().slice(0, 16).replace("T", " ")} UTC. Record a second one only if the customer was really charged twice.`,
    };
  }
  // A successful charge is terminal: the retained security code is destroyed now (best-effort, never blocks recording the payment; repeating it is harmless).
  // A FAILED attempt is retryable and leaves it alone — and never extends its fixed 24-hour deadline.
  if (data.status === "SUCCEEDED") await destroyCvv(paymentMethod.id, "PAYMENT_CONFIRMED", actor.id);

  // Quote status is no longer driven by payment confirmation — it's now
  // keyed purely off the Booking's own ticketing status (see
  // reconcileQuoteStatus in quote-status.ts), which is updated exclusively
  // by updateBookingTicketing(). A manual payment confirmation here no
  // longer needs to (and, per that design, should not) trigger a Quote
  // transition on its own.

  revalidatePath(`/bookings/${booking.id}`);
  return { id: outcome.charge.id, status: outcome.charge.status, replayed: outcome.kind === "replay" };
}

const updateWorkflowStatusSchema = z.object({
  paymentMethodId: z.string(),
  bookingId: z.string(),
  workflowStatus: z.enum(["PENDING", "AUTHORIZED", "FAILED", "CONFIRMED", "CANCELLED"]),
});

/**
 * Explicit status transitions an authorized agent sets directly — covers
 * the states confirmPaymentReceived() doesn't drive automatically:
 * AUTHORIZED (the agent recorded that a supplier charge was attempted) and CANCELLED (this payment method was voided,
 * e.g. the customer wants to use a different card). PENDING/CONFIRMED/
 * FAILED can also be set here directly, but confirmPaymentReceived is the
 * normal path for CONFIRMED/FAILED since it also records the underlying
 * PaymentCharge.
 */
export async function updatePaymentMethodWorkflowStatus(input: z.infer<typeof updateWorkflowStatusSchema>) {
  const data = updateWorkflowStatusSchema.parse(input);
  const actor = await getCurrentAccount();
  if (!actor || actor.status !== "ACTIVE" || !canConfirmPayment(actor)) {
    throw new Error("You are not authorized to update payment method status");
  }

  // IDOR/BOLA protection — matching bookingId alone is not enough; the
  // booking itself must be one this account can see under normal
  // row-level scope (previously any account with payments.charge could
  // touch a payment method on ANY booking by id, regardless of ownership).
  const booking = await prisma.booking.findFirst({
    where: { id: data.bookingId, ...bookingVisibilityWhere(actor) },
    select: { id: true },
  });
  if (!booking) {
    throw new Error("This booking is not accessible");
  }

  const paymentMethod = await prisma.paymentMethod.findFirst({
    where: { id: data.paymentMethodId, bookingId: data.bookingId },
    select: { id: true },
  });
  if (!paymentMethod) {
    throw new Error("This payment method is not on file for this booking");
  }

  // A payment already recorded as received is not walked back by a status click: FAILED, PENDING and AUTHORIZED all mean "money not (yet) received", which the recorded history contradicts.
  // Voiding the card (CANCELLED) and CONFIRMED stay possible, and every recorded payment attempt stays in the history either way. Same rule as confirmPaymentReceived applies to a later FAILED attempt.
  if (data.workflowStatus === "FAILED" || data.workflowStatus === "PENDING" || data.workflowStatus === "AUTHORIZED") {
    const received = await prisma.paymentCharge.count({ where: { paymentMethodId: paymentMethod.id, status: "SUCCEEDED" } });
    if (received > 0) throw new Error("A successful payment is already recorded on this card, so its status cannot be set back to " + data.workflowStatus.toLowerCase() + ". Cancel the payment method instead if it was voided.");
  }

  // Only a real change is written: a repeated click or retry finds the card already in that state and records no second transition.
  const changed = await prisma.paymentMethod.updateMany({
    where: { id: paymentMethod.id, workflowStatus: { not: data.workflowStatus } },
    data: { workflowStatus: data.workflowStatus },
  });
  // Terminal outcomes destroy the retained security code: CONFIRMED (charged) and CANCELLED (voided). AUTHORIZED is the
  // intermediate "supplier charge attempted" state (see PaymentWorkflowStatus in schema.prisma) and FAILED is retryable, so neither
  // destroys it; the 24-hour deadline still applies to both and is never extended.
  if (data.workflowStatus === "CONFIRMED") await destroyCvv(paymentMethod.id, "PAYMENT_CONFIRMED", actor.id);
  else if (data.workflowStatus === "CANCELLED") await destroyCvv(paymentMethod.id, "PAYMENT_CANCELLED", actor.id);

  if (changed.count > 0) {
    await logActivity({
      bookingId: data.bookingId,
      actorId: actor?.id,
      type: "PAYMENT_CONFIRMED",
      description: `Payment method status changed to ${data.workflowStatus}`,
    });
  }

  revalidatePath(`/bookings/${data.bookingId}`);
}
