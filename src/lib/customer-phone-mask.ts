// Phone masking for the public quote pages, the counterpart of customer-email-mask.ts: the full number never has to reach a customer's browser just to prefill a form.
// Every digit but the last four becomes a bullet; spaces, brackets, dashes and a leading + stay, so the shape is recognisable. A number with four or fewer digits is fully masked.

export function maskCustomerPhone(phone: string | null | undefined): string {
  if (typeof phone !== "string") return "";
  const trimmed = phone.trim();
  if (!trimmed) return "";
  const digits = (trimmed.match(/\d/g) ?? []).length;
  if (digits === 0) return "••••";
  if (digits <= 4) return trimmed.replace(/\d/g, "•");
  let seen = 0;
  const hideBefore = digits - 4;
  return trimmed.replace(/\d/g, (d) => (++seen <= hideBefore ? "•" : d));
}
