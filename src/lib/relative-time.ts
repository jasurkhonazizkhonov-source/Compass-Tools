import { BUSINESS_TIMEZONE } from "@/lib/pay-period";

/**
 * The CRM's one way of showing WHEN something happened in a list or a history.
 *
 *   up to 23 hours ago  ->  "Just now" · "15 minutes ago" · "2 hours ago" · "23 hours ago"
 *   anything older      ->  the exact date and time: "Dec 2, 2026, 10:53 AM"
 *
 * There is deliberately no "yesterday", "3 days ago" or "2 weeks ago": after a day those say too little about when it really was.
 *
 *  - Elapsed time decides, not calendar days, so the wording is stable wherever the server and the reader happen to be.
 *  - The exact form is the CRM's business time zone (the same zone as the header clock; daylight saving handled by Intl), never the server's or the browser's, so a
 *    timestamp stored in UTC is not shown as if it were local time.
 *  - It is built from parts, so every engine writes it the same way (the built-in styles differ: some add "at", Node 20+ puts a narrow no-break space before AM).
 *  - A timestamp slightly ahead of "now" (clock skew between the application server and the database) reads "Just now". One that is clearly in the future is shown
 *    exactly, never as a negative duration.
 *  - A missing or invalid value returns `fallback` ("—" unless the caller says otherwise, e.g. "Never").
 *
 * Nothing here changes a stored value.
 */

/** The last moment that is still written relatively. */
export const RELATIVE_WINDOW_MS = 23 * 60 * 60 * 1000;
/** How far ahead of "now" a timestamp may be before it stops reading "Just now" (clock skew allowance). */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

const exactFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIMEZONE,
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

function asDate(value: Date | string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** "Dec 2, 2026, 10:53 AM" in the CRM's business time zone. */
export function formatExactDateTime(value: Date | string | number | null | undefined, fallback = "—"): string {
  const date = asDate(value);
  if (!date) return fallback;
  const parts = exactFormat.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("month")} ${get("day")}, ${get("year")}, ${get("hour")}:${get("minute")} ${get("dayPeriod")}`;
}

const zoneFormat = new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TIMEZONE, timeZoneName: "short" });

/** "Dec 2, 2026, 10:53 AM PST": the exact form plus the business time zone's own abbreviation (PST or PDT on that date), for a deadline staff must read unambiguously. */
export function formatExactDateTimeWithZone(value: Date | string | number | null | undefined, fallback = "—"): string {
  const date = asDate(value);
  if (!date) return fallback;
  const zone = zoneFormat.formatToParts(date).find((p) => p.type === "timeZoneName")?.value;
  return zone ? `${formatExactDateTime(date, fallback)} ${zone}` : formatExactDateTime(date, fallback);
}

export function formatCrmDateTime(value: Date | string | number | null | undefined, options: { now?: Date; fallback?: string } = {}): string {
  const fallback = options.fallback ?? "—";
  const date = asDate(value);
  if (!date) return fallback;
  const elapsed = (options.now ?? new Date()).getTime() - date.getTime();
  if (elapsed < 0) return elapsed >= -FUTURE_TOLERANCE_MS ? "Just now" : formatExactDateTime(date, fallback);
  if (elapsed > RELATIVE_WINDOW_MS) return formatExactDateTime(date, fallback);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? "" : "s"} ago`;
}

/** The name the Leads and Contacts lists used before the rule was shared: same function. */
export function formatRelativeUpdated(date: Date, now: Date = new Date()): string {
  return formatCrmDateTime(date, { now });
}

const exactDateFormat = new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TIMEZONE, year: "numeric", month: "short", day: "numeric" });

/** "Dec 2, 2026": the calendar date in the CRM's business time zone (a late-evening instant is still that evening's date, not UTC's next day). */
export function formatExactDate(value: Date | string | number | null | undefined, fallback = "—"): string {
  const date = asDate(value);
  if (!date) return fallback;
  const parts = exactDateFormat.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("month")} ${get("day")}, ${get("year")}`;
}
