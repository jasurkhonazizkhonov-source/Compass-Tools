import { z } from "zod";
import { BOOKING_LIMITS as L, isPlausibleBirthDate } from "@/lib/booking-limits";

// Split out of booking.ts (a "use server" file) because Next.js only
// allows async function exports from "use server" files — a plain Zod
// schema object export there throws "A 'use server' file can only export
// async functions" at runtime. Kept here so both submitBooking() and the
// schema-level unit tests can import it directly.
export const passengerSchema = z.object({
  type: z.enum(["ADULT", "CHILD", "INFANT"]),
  firstName: z.string().min(1).max(L.name),
  middleName: z.string().max(L.name).optional(),
  lastName: z.string().min(1).max(L.name),
  dateOfBirth: z.string().refine((value) => isPlausibleBirthDate(value)),
  gender: z.string().min(1).max(L.gender),
  tsaKnownTravelerNumber: z.string().max(L.travelerNumber).optional(),
  globalEntryNumber: z.string().max(L.travelerNumber).optional(),
  frequentFlyerAirline: z.string().max(L.airline).optional(),
  frequentFlyerNumber: z.string().max(L.travelerNumber).optional(),
});

/** Largest money value any booking column can hold (Decimal(10,2)). */
export const MAX_MONEY_AMOUNT = 99_999_999.99;
/** A customer-chosen gratuity above this is refused: far beyond any real tip, and a guard against an input meant to overflow or confuse the totals. */
export const MAX_GRATUITY = 1_000_000;

export const cardEntrySchema = z.object({
  cardholderName: z.string().min(1).max(L.signedName),
  cardNumber: z.string().min(12).max(23), // allows spaces; stripped before validation
  cvv: z.string().max(8).optional(),
  expiryMonth: z.number().int().min(1).max(12),
  expiryYear: z.number().int(),
  // Bounded to what the database columns can hold (Decimal(10,2)): an absurd amount is refused here, not by a failed transaction after the card has been handled.
  amount: z.number().positive().max(MAX_MONEY_AMOUNT),
});

export const submitBookingSchema = z.object({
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
  gratuityAmount: z.number().min(0).max(MAX_GRATUITY),
  termsAccepted: z.literal(true),
  signedName: z.string().min(1).max(L.signedName),
});
