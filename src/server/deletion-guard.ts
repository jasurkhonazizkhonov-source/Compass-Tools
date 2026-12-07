// What must never be destroyed as a side effect of deleting a Lead or a Contact. The database removes everything beneath those rows (Contact -> Lead -> Quote ->
// Booking -> Passenger / Signature / PaymentMethod -> PaymentCharge, all "cascade"), and a Booking cannot exist without its Lead, Contact and Quote. So a record
// with any booking, payment record or signed form cannot be deleted at all - by a Manager or by an Administrator - because there is no way to delete it and keep
// that history. Records without them are deleted exactly as before.
import type { Prisma, QuoteStatus } from "@/generated/prisma/client";

/** A quote in one of these states has been signed by the customer (or charged, or moved on from there). */
const SIGNED_QUOTE_STATUSES: QuoteStatus[] = ["SIGNED", "BOOKED", "CHARGED", "EXCHANGED", "PENDING_CANCELLATION_APPROVAL", "CANCELLATION_APPROVED", "CANCELLATION_FORM_SENT", "CANCELLATION_SUBMITTED", "CANCELLATION_CONFIRMED"];

export type ProtectedRecords = {
  bookings: Array<{ reference: string; status: string }>;
  signedQuotes: Array<{ number: string; status: string }>;
  signedForms: number;
  paymentCards: number;
  paymentCharges: number;
};

export type DeletionSubject = { leadId: string } | { contactId: string };

/** The financial and signed records beneath a lead or contact. */
export async function findProtectedRecords(tx: Prisma.TransactionClient, subject: DeletionSubject): Promise<ProtectedRecords> {
  const bookingWhere: Prisma.BookingWhereInput = "leadId" in subject ? { OR: [{ leadId: subject.leadId }, { quote: { leadId: subject.leadId } }] } : { OR: [{ contactId: subject.contactId }, { lead: { contactId: subject.contactId } }, { quote: { contactId: subject.contactId } }] };
  const quoteWhere: Prisma.QuoteWhereInput = "leadId" in subject ? { leadId: subject.leadId } : { OR: [{ contactId: subject.contactId }, { lead: { contactId: subject.contactId } }] };

  const bookings = await tx.booking.findMany({
    where: bookingWhere,
    orderBy: { createdAt: "asc" },
    select: { bookingReference: true, status: true, signature: { select: { id: true } }, paymentMethods: { select: { id: true, _count: { select: { charges: true } } } } },
  });
  const quotes = await tx.quote.findMany({
    where: { AND: [quoteWhere, { OR: [{ signedAt: { not: null } }, { status: { in: SIGNED_QUOTE_STATUSES } }] }] },
    orderBy: { createdAt: "asc" },
    select: { quoteNumber: true, status: true },
  });
  // Cards kept on the contact itself (not through a booking) are deleted with the contact, never with one of its leads.
  const contactCards =
    "contactId" in subject ? await tx.paymentMethod.findMany({ where: { contactId: subject.contactId, bookingId: null }, select: { id: true, _count: { select: { charges: true } } } }) : [];

  const cards = [...bookings.flatMap((b) => b.paymentMethods), ...contactCards];
  return {
    bookings: bookings.map((b) => ({ reference: b.bookingReference, status: b.status })),
    signedQuotes: quotes.map((q) => ({ number: q.quoteNumber, status: q.status })),
    signedForms: bookings.filter((b) => b.signature).length,
    paymentCards: cards.length,
    paymentCharges: cards.reduce((n, c) => n + c._count.charges, 0),
  };
}

export function hasProtectedRecords(r: ProtectedRecords): boolean {
  return r.bookings.length > 0 || r.signedQuotes.length > 0 || r.signedForms > 0 || r.paymentCards > 0 || r.paymentCharges > 0;
}

/**
 * Locks the rows a signing in progress would touch, in the same order signing does (quote first, then the lead/contact it points to), so a booking cannot appear
 * between the check and the delete. Call inside the transaction that checks and deletes.
 */
export async function lockForDeletion(tx: Prisma.TransactionClient, subject: DeletionSubject): Promise<void> {
  if ("leadId" in subject) {
    await tx.$queryRaw`SELECT "id" FROM "Quote" WHERE "leadId" = ${subject.leadId} ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Lead" WHERE "id" = ${subject.leadId} FOR UPDATE`;
  } else {
    await tx.$queryRaw`SELECT "id" FROM "Quote" WHERE "contactId" = ${subject.contactId} ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Lead" WHERE "contactId" = ${subject.contactId} ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Contact" WHERE "id" = ${subject.contactId} FOR UPDATE`;
  }
}

const LIST_MAX = 10;
function list(items: string[]): string {
  return items.length <= LIST_MAX ? items.join(", ") : `${items.slice(0, LIST_MAX).join(", ")} and ${items.length - LIST_MAX} more`;
}
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The explanation shown to the person who tried to delete. Names records by their reference only. */
export function protectedRecordsMessage(kind: "lead" | "contact", r: ProtectedRecords): string {
  const parts = [
    r.bookings.length ? `${plural(r.bookings.length, "booking")} (${list(r.bookings.map((b) => `${b.reference} ${b.status.replace(/_/g, " ").toLowerCase()}`))})` : null,
    r.signedQuotes.length ? `${plural(r.signedQuotes.length, "signed quote")} (${list(r.signedQuotes.map((q) => q.number))})` : null,
    r.signedForms ? plural(r.signedForms, "signed booking form") : null,
    r.paymentCards ? plural(r.paymentCards, "payment card record") : null,
    r.paymentCharges ? plural(r.paymentCharges, "payment charge record") : null,
  ].filter(Boolean);
  return `This ${kind} cannot be deleted because it has records that must be kept: ${parts.join("; ")}. Nothing was deleted: the ${kind}, those records and their history are unchanged.`;
}
