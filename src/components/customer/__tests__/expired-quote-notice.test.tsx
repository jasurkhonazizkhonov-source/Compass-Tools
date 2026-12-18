// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@/test/rtl-setup";
import { ExpiredQuoteNotice } from "../expired-quote-notice";
import type { ExpiredQuoteNoticeData } from "@/server/queries/quotes";
import { CustomerThemeProvider } from "../customer-theme-provider";

// The page a customer sees when a quote link has expired. It explains, offers a way to reach the agent, and shows nothing from the quote (the data it receives has no such fields).
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/server/queries/quotes", () => ({ getExpiredQuoteNotice: vi.fn() }));

const DATA: ExpiredQuoteNoticeData = { companyName: "Sample Travel", logoUrl: "/logo.png", companyPhone: "+1 212 555 0100", agent: { fullName: "Alex Agent", email: "alex@sample-travel.test", phone: "+1 212 555 0199" } };
const show = (data: ExpiredQuoteNoticeData = DATA) => render(<CustomerThemeProvider><ExpiredQuoteNotice data={data} /></CustomerThemeProvider>);

describe("ExpiredQuoteNotice", () => {
  it("says the quote has expired, why, and what to do - in the agreed wording", () => {
    const { container } = show();
    expect(screen.getByRole("heading", { level: 1, name: "Your flight quote has expired" })).toBeInTheDocument();
    expect(container.textContent).toContain("It's been more than 15 days since this flight itinerary was prepared, and flight availability and prices may have changed.");
    expect(container.textContent).toContain("Please contact your travel agent to request an updated flight itinerary and the latest available pricing.");
  });

  it("offers a contact action to the quote's own agent, with the agent's name and phone", () => {
    show();
    const contact = screen.getByRole("link", { name: /Contact your travel agent/ });
    expect(contact).toHaveAttribute("href", "mailto:alex@sample-travel.test?subject=Updated%20flight%20quote%20request");
    expect(screen.getByText("Alex Agent")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /\+1 212 555 0199/ })).toHaveAttribute("href", "tel:+12125550199");
  });

  it("without an agent it falls back to the company's phone and never shows a broken button", () => {
    show({ ...DATA, agent: null });
    expect(screen.queryByRole("link", { name: /Contact your travel agent/ })).toBeNull();
    expect(screen.getByRole("link", { name: /\+1 212 555 0100/ })).toBeInTheDocument();
  });

  it("shows no price, itinerary or booking control", () => {
    const { container } = show();
    expect(container.textContent).not.toMatch(/\$|USD|total|Book|View Deal|passenger/i);
    expect(container.querySelectorAll("h1")).toHaveLength(1);
  });
});
