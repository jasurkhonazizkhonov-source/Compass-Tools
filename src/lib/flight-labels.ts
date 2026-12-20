import type { CabinClass, TripType } from "@/generated/prisma/enums";

// One display label per stored value, for every place that shows a lead's trip type or cabin class as TEXT (the Leads list and its phone cards). Typed as a Record over the
// database enums, so adding an enum value without a label is a compile error rather than a blank cell. The form option lists in the dialogs keep their own order (Round Trip first)
// and use the same wording; flight-labels.test.ts checks that they agree.
export const TRIP_TYPE_LABELS: Record<TripType, string> = {
  ONE_WAY: "One Way",
  ROUND_TRIP: "Round Trip",
  MULTI_CITY: "Multi City",
};

export const CABIN_CLASS_LABELS: Record<CabinClass, string> = {
  ECONOMY: "Economy",
  PREMIUM_ECONOMY: "Premium Economy",
  BUSINESS: "Business",
  FIRST: "First",
};

/** The label for a stored trip type; a value this build does not know is shown as stored rather than hidden. */
export function tripTypeLabel(value: string | null | undefined): string {
  if (!value) return "—";
  return (TRIP_TYPE_LABELS as Record<string, string>)[value] ?? value;
}

/** The label for a stored cabin class; a value this build does not know is shown as stored rather than hidden. */
export function cabinClassLabel(value: string | null | undefined): string {
  if (!value) return "—";
  return (CABIN_CLASS_LABELS as Record<string, string>)[value] ?? value;
}
