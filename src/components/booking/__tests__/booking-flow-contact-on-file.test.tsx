// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import "@/test/rtl-setup";
import { BookingFlow } from "../booking-flow";
import { CustomerThemeProvider } from "@/components/customer/customer-theme-provider";

// The booking page sends the browser only MASKED copies of the customer's phone and e-mail (never the full values) plus a flag saying they are held on the server. The
// fields then start empty, show what is on file, and a blank field means "use the one on file". Without the flags the form behaves as before.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/server/actions/booking", () => ({ submitBooking: vi.fn(async () => ({ ok: true })), trackBookingFormStarted: vi.fn(async () => undefined) }));
vi.mock("@/server/queries/reference-data", () => ({ searchAirports: vi.fn(async () => []), searchAirlines: vi.fn(async () => []), searchAircraft: vi.fn(async () => []) }));

const BASE = {
  token: "test-token", segments: [], adults: 1, childrenCount: 0, infants: 0, adultPrice: 500, childPrice: 0, infantPrice: 0, taxes: 50, serviceFee: 20,
  currency: "USD" as const, exchangeRate: 1, contactFirstName: "Casey", companyName: "Test Travel", companyPhone: null, companyWebsite: null,
};
beforeEach(() => vi.clearAllMocks());
const show = (props: object) => render(<CustomerThemeProvider><BookingFlow {...BASE} contactPhone="" contactEmail="" {...props} /></CustomerThemeProvider>);

describe("BookingFlow contact details held on the server", () => {
  it("starts the two fields empty and says what is on file, using only the masked values it was given", () => {
    const { container } = show({ contactPhone: "+•••••••0188", contactEmail: "c***y@example.test", contactPhoneOnFile: true, contactEmailOnFile: true });
    expect(screen.getByLabelText(/^Email/)).toHaveValue("");
    expect(screen.getByLabelText(/^Email/)).toHaveAttribute("placeholder", "c***y@example.test");
    expect(screen.getByLabelText(/^Email/)).not.toBeRequired();
    expect(container.textContent).toContain("On file: +•••••••0188");
    expect(container.textContent).toContain("On file: c***y@example.test");
  });

  it("without the flags the form is exactly as before: prefilled, required, nothing about 'on file'", () => {
    const { container } = show({ contactPhone: "+12125550100", contactEmail: "casey@example.test" });
    expect(screen.getByLabelText(/^Email/)).toHaveValue("casey@example.test");
    expect(screen.getByLabelText(/^Email/)).toBeRequired();
    expect(container.textContent).not.toContain("On file:");
  });

  it("with no value held at all there is nothing to use: the fields are ordinary required inputs", () => {
    const { container } = show({ contactPhone: "", contactEmail: "", contactPhoneOnFile: false, contactEmailOnFile: false });
    expect(screen.getByLabelText(/^Email/)).toBeRequired();
    expect(container.textContent).not.toContain("On file:");
  });
});
