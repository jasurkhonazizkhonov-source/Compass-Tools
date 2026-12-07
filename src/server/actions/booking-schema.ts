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
