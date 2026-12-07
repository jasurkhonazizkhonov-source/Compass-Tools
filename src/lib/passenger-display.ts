// How a traveller's submitted details are written for people (booking e-mails). One definition, so the staff notification and the customer's confirmation can never
// describe the same passenger differently. Only what was submitted is shown: nothing is split, inferred or guessed.

export const NOT_PROVIDED = "Not provided";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/**
 * "May 2, 1975" from a stored date of birth. A date of birth is a calendar date kept as midnight UTC (or the "YYYY-MM-DD" text of the form), so its parts are read
 * exactly as stored: no time zone is applied and day and month are never swapped. Anything that is not a real date gives null.
 */
export function formatBirthDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (typeof value === "string") {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(value.trim());
    if (!m) return null;
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const check = new Date(Date.UTC(2000, month - 1, day));
    check.setUTCFullYear(year);
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null; // e.g. 30 February
    return `${MONTHS[month - 1]} ${day}, ${year}`;
  }
  if (Number.isNaN(value.getTime())) return null;
  return `${MONTHS[value.getUTCMonth()]} ${value.getUTCDate()}, ${value.getUTCFullYear()}`;
}

// The choices the booking form offers (components/booking/passenger-form.tsx), written as the traveller saw them.
const GENDER_LABELS: Record<string, string> = { MALE: "Male", FEMALE: "Female", OTHER: "Other / Prefer not to say" };

/** The gender as the traveller provided it, or "Not provided". A value outside the form's own choices is shown unchanged. */
export function genderAsProvided(value: string | null | undefined): string {
  const v = value?.trim();
  if (!v) return NOT_PROVIDED;
  return Object.hasOwn(GENDER_LABELS, v) ? GENDER_LABELS[v] : v;
}

export const PASSENGER_TYPE_LABELS = { ADULT: "Adult", CHILD: "Child", INFANT: "Infant" } as const;
