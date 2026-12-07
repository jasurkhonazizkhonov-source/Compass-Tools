import { BUSINESS_TIMEZONE } from "@/lib/pay-period";

/**
 * The single shared "absolute short timestamp" format used across every CRM
 * list/sidebar that shows a record's created/sent/viewed/signed moment
 * (Quotes list, Bookings list, etc.) — e.g. "Aug 17, 1:24 PM". Month
 * abbreviation + day, then hour:minute AM/PM, no seconds, no year, no
 * relative ("5 minutes ago") wording. Any screen that needs this exact
 * presentation should call this function rather than inlining its own
 * `format(date, "...")` call, so the two never drift apart again.
 *
 * The time is the CRM's business time zone (like every other time on screen), not whatever zone the server process happens to run in: a container in UTC used
 * to show these times in UTC.
 */
const shortFormat = new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TIMEZONE, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true });

export function formatShortTimestamp(date: Date): string {
  const parts = shortFormat.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("month")} ${get("day")}, ${get("hour")}:${get("minute")} ${get("dayPeriod")}`;
}
