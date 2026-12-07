// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import "@/test/rtl-setup";
import { LeadQuoteHistory, type LeadQuoteRow } from "../lead-quote-history";

const base: LeadQuoteRow = {
  id: "q1",
  quoteNumber: "Q-1001",
  status: "VIEWED",
  currency: "USD",
  total: "1234.50" as unknown as LeadQuoteRow["total"],
  adults: 2,
  children: 1,
  infants: 0,
  sentAt: new Date("2026-12-02T18:53:00Z"),
  viewedAt: new Date("2026-12-03T01:05:00Z"),
  signedAt: null,
  itinerary: { segments: [{ departureAirport: { iata: "JFK" }, arrivalAirport: { iata: "LHR" } }, { departureAirport: { iata: "LHR" }, arrivalAirport: { iata: "JFK" } }] },
  booking: null,
  agent: { fullName: "Grace Hopper" },
};

describe("LeadQuoteHistory", () => {
  it("shows route, passengers, total, status, exact dates and agent for each quote", () => {
    render(<LeadQuoteHistory quotes={[base]} />);
    const row = screen.getByRole("link", { name: "Q-1001" }).closest("tr")!;
    expect(screen.getByRole("link", { name: "Q-1001" })).toHaveAttribute("href", "/quotes/q1");
    expect(within(row).getByText("JFK → LHR")).toBeInTheDocument();
    expect(within(row).getByText("3")).toBeInTheDocument();
    expect(row.textContent).toMatch(/\$1,234\.50/);
    expect(within(row).getByText("Viewed")).toBeInTheDocument();
    expect(row.textContent).toMatch(/Dec 2, 2026, 10:53 AM/);
    expect(row.textContent).toMatch(/Dec 2, 2026, 5:05 PM/);
    expect(within(row).getByText("Grace Hopper")).toBeInTheDocument();
  });

  it("a moment that has not happened is a dash, never an invented date", () => {
    render(<LeadQuoteHistory quotes={[{ ...base, sentAt: null, viewedAt: null, signedAt: null, agent: null, itinerary: null }]} />);
    const row = screen.getByRole("link", { name: "Q-1001" }).closest("tr")!;
    expect(within(row).getAllByText("—").length).toBe(5);
  });
});
