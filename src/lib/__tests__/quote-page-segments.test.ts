import { describe, it, expect } from "vitest";
import { segmentsForQuotePage } from "../quote-page-segments";
import type { QuoteStatus } from "@/generated/prisma/client";

const flights = [
  { id: "out", isExtraLeg: false },
  { id: "back", isExtraLeg: false },
  { id: "bonus", isExtraLeg: true },
];

describe("segmentsForQuotePage (the customer's first quote page)", () => {
  it.each(["SENT", "READ", "VIEWED"] as QuoteStatus[])("a %s quote that can still be booked hides the bonus flight", (status) => {
    expect(segmentsForQuotePage(flights, { status, hasBooking: false }).map((s) => s.id)).toEqual(["out", "back"]);
  });

  it("a booked quote shows the whole itinerary, bonus flight included", () => {
    expect(segmentsForQuotePage(flights, { status: "BOOKED", hasBooking: true }).map((s) => s.id)).toEqual(["out", "back", "bonus"]);
    expect(segmentsForQuotePage(flights, { status: "VIEWED", hasBooking: true })).toHaveLength(3);
  });

  it.each(["SIGNED", "CANCELED", "PENDING_CANCELLATION_APPROVAL", "CANCELLATION_FORM_SENT", "EXCHANGE_APPROVED"] as QuoteStatus[])(
    "a %s quote (not a deal the customer can still accept) shows everything",
    (status) => {
      expect(segmentsForQuotePage(flights, { status, hasBooking: false })).toHaveLength(3);
    },
  );

  it("a quote with no bonus flight is unchanged, and the input list is never modified", () => {
    const plain = flights.slice(0, 2);
    expect(segmentsForQuotePage(plain, { status: "SENT", hasBooking: false })).toEqual(plain);
    segmentsForQuotePage(flights, { status: "SENT", hasBooking: false });
    expect(flights).toHaveLength(3);
  });

  it("an itinerary of nothing but a bonus flight leaves an empty first page, never an error", () => {
    expect(segmentsForQuotePage([{ id: "b", isExtraLeg: true }], { status: "SENT", hasBooking: false })).toEqual([]);
  });
});
