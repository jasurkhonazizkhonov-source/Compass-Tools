// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@/test/rtl-setup";
import { vi } from "vitest";
import { BookingFlow } from "../booking-flow";
import { CustomerThemeProvider } from "@/components/customer/customer-theme-provider";
import { GRATUITY_PRESETS } from "@/lib/pricing";

// Expanded gratuity quick-select amounts ($25/$50/$100/$150/$200/$250/$300),
// replacing the previous $25/$50/$100 set — see src/lib/pricing.ts's
// GRATUITY_PRESETS, the single shared source rendered here and by the
// CRM's quote-builder.tsx/exchange-builder.tsx.

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/server/actions/booking", () => ({ submitBooking: vi.fn(async () => ({ ok: true })), trackBookingFormStarted: vi.fn(async () => undefined) }));
vi.mock("@/server/queries/reference-data", () => ({
  searchAirports: vi.fn(async () => []),
  searchAirlines: vi.fn(async () => []),
  searchAircraft: vi.fn(async () => []),
}));

const BASE_PROPS = {
  token: "test-token",
  segments: [],
  adults: 1,
  childrenCount: 0,
  infants: 0,
  adultPrice: 500,
  childPrice: 0,
  infantPrice: 0,
  taxes: 0,
  serviceFee: 0,
  currency: "USD" as const,
  exchangeRate: 1,
  contactFirstName: "Jane",
  contactPhone: "+15551234567",
  contactEmail: "jane@example.com",
  companyName: "Acme Travel Co",
  companyPhone: "+1 (555) 010-2000",
  companyWebsite: "https://acmetravel.example",
};

function renderBookingFlow(props: Partial<React.ComponentProps<typeof BookingFlow>> = {}) {
  return render(
    <CustomerThemeProvider>
      <BookingFlow {...BASE_PROPS} {...props} />
    </CustomerThemeProvider>
  );
}

// The custom amount's label names the quote's currency and is associated with its input.
function getCustomAmountInput(currency = "USD"): HTMLInputElement {
  return screen.getByLabelText(`Custom amount (${currency})`) as HTMLInputElement;
}

describe("BookingFlow — Gratuity quick-select amounts", () => {
  it("has exactly 7 suggested amounts: $25/$50/$100/$150/$200/$250/$300", () => {
    expect(GRATUITY_PRESETS).toEqual([25, 50, 100, 150, 200, 250, 300]);
  });

  it("renders all 7 suggested-amount buttons", () => {
    renderBookingFlow();
    for (const amount of [25, 50, 100, 150, 200, 250, 300]) {
      expect(screen.getByRole("button", { name: `$${amount}.00` })).toBeInTheDocument();
    }
  });

  it("selecting a suggested amount sets the custom-amount input to match", async () => {
    const user = userEvent.setup();
    renderBookingFlow();
    await user.click(screen.getByRole("button", { name: "$150.00" }));
    expect(getCustomAmountInput()).toHaveValue(150);
  });

  it("the custom-amount input still accepts an arbitrary value", async () => {
    const user = userEvent.setup();
    renderBookingFlow();
    const customInput = getCustomAmountInput();
    await user.clear(customInput);
    await user.type(customInput, "42");
    expect(customInput).toHaveValue(42);
  });

  // What the button says is what is added to the total: C$50 adds C$50, never fifty US dollars converted.
  it.each([
    ["USD", 1, "$", "$550.00"],
    ["CAD", 1.36, "C$", "C$730.00"],
    ["AUD", 1.52, "A$", "A$810.00"],
    ["EUR", 0.92, "€", "€510.00"],
    ["GBP", 0.79, "£", "£445.00"],
  ] as const)("%s: the selected amount, the gratuity line and the total agree", async (currency, exchangeRate, symbol, total) => {
    const user = userEvent.setup();
    renderBookingFlow({ currency, exchangeRate });
    await user.click(screen.getByRole("button", { name: `${symbol}50.00` }));
    expect(getCustomAmountInput(currency)).toHaveValue(50);
    expect(screen.getByText("Gratuity", { selector: "span" }).nextElementSibling).toHaveTextContent(`${symbol}50.00`);
    expect(screen.getAllByText(total).length).toBeGreaterThan(0);
  });
});
