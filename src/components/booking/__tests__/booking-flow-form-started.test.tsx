// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import "@/test/rtl-setup";
import { BookingFlow } from "../booking-flow";
import { CustomerThemeProvider } from "@/components/customer/customer-theme-provider";
import { trackBookingFormStarted } from "@/server/actions/booking";

// "Customer started the booking form" must come from a person using the form, not from the page being fetched: a mail scanner or link preview that only downloads the page
// never focuses or presses anything. A script-running scanner that really interacts cannot be told from a person; nothing here claims otherwise.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/server/actions/booking", () => ({ submitBooking: vi.fn(async () => ({ ok: true })), trackBookingFormStarted: vi.fn(async () => undefined) }));
vi.mock("@/server/queries/reference-data", () => ({ searchAirports: vi.fn(async () => []), searchAirlines: vi.fn(async () => []), searchAircraft: vi.fn(async () => []) }));

const BASE = {
  token: "test-token", segments: [], adults: 1, childrenCount: 0, infants: 0, adultPrice: 500, childPrice: 0, infantPrice: 0, taxes: 50, serviceFee: 20,
  currency: "USD" as const, exchangeRate: 1, contactFirstName: "Casey", companyName: "Test Travel", companyPhone: null, companyWebsite: null, contactPhone: "", contactEmail: "",
};
const show = () => render(<CustomerThemeProvider><BookingFlow {...BASE} /></CustomerThemeProvider>);
beforeEach(() => vi.clearAllMocks());

describe("booking form started", () => {
  it("rendering the form records nothing", () => {
    show();
    expect(trackBookingFormStarted).not.toHaveBeenCalled();
  });

  it("the first focus records it once, with the quote's token; later focus, presses and typing add nothing", () => {
    show();
    const email = screen.getByLabelText(/^Email/);
    fireEvent.focus(email);
    expect(trackBookingFormStarted).toHaveBeenCalledTimes(1);
    expect(trackBookingFormStarted).toHaveBeenCalledWith("test-token");
    fireEvent.pointerDown(email);
    fireEvent.focus(email);
    fireEvent.change(email, { target: { value: "casey@example.test" } });
    expect(trackBookingFormStarted).toHaveBeenCalledTimes(1);
  });

  it("pressing a control (a pointer press) counts as an interaction too", () => {
    show();
    fireEvent.pointerDown(screen.getByLabelText(/^Email/));
    expect(trackBookingFormStarted).toHaveBeenCalledTimes(1);
  });

  it("a failed request never breaks the form", async () => {
    vi.mocked(trackBookingFormStarted).mockRejectedValueOnce(new Error("offline"));
    show();
    expect(() => fireEvent.focus(screen.getByLabelText(/^Email/))).not.toThrow();
    await Promise.resolve();
  });
});
