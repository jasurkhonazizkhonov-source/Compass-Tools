// How much text each public booking field may hold. One list for the server's checks (booking-schema.ts, actions/booking.ts) and the form's maxLength, so the form never lets a
// customer type something the server will then refuse. The numbers are generous on purpose: they stop abuse and accidents, not real names or addresses.
export const BOOKING_LIMITS = {
  name: 100,
  signedName: 300,
  travelerNumber: 50,
  airline: 100,
  gender: 30,
  email: 254,
  phone: 40,
  addressLine: 200,
  addressPart: 100,
  postalCode: 20,
} as const;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A date of birth as the form sends it: a real calendar date written YYYY-MM-DD, from 1900 on, not in the future (one day of slack for a customer whose time zone is ahead).
 * Whether the age fits "adult", "child" or "infant" is a ticketing rule that has not been decided, so it is not checked here.
 */
export function isPlausibleBirthDate(value: string, now: Date = new Date()): boolean {
  const parts = DATE_ONLY.exec(value);
  if (!parts) return false;
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false;
  return year >= 1900 && date.getTime() <= now.getTime() + 86_400_000;
}
