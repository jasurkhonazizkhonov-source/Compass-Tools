// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@/test/rtl-setup";
import { ChargeCustomerPanel } from "../charge-customer-panel";

// Recording a payment is a RECORD of a charge made outside the CRM. When the payments recorded on a card would pass its allocation, the person is told the figures and chooses;
// nothing is blocked and no role or reason is demanded. A repeat warning and an over-allocation warning can follow each other: each confirmation is carried to the next call.
const { confirmPaymentReceived } = vi.hoisted(() => ({ confirmPaymentReceived: vi.fn() }));
vi.mock("@/server/actions/payment-methods", () => ({ confirmPaymentReceived }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const OVER = { needsConfirmation: true, message: "This card is allocated $750.00; the successful payments already recorded on it total $700.00. Recording $100.00 would bring that to $800.00, which is $50.00 more than the allocation. Record it anyway?", overAllocation: { allocated: 750, alreadyRecorded: 700, overBy: 50 } };
const REPEAT = { needsConfirmation: true, message: "This card already has a successful payment of $100.00 recorded on 2026-12-01 10:00 UTC. Record a second one?" };

beforeEach(() => vi.clearAllMocks());
const panel = () => render(<ChargeCustomerPanel bookingId="b1" paymentMethodId="pm1" defaultAmount={100} currency="USD" canConfirm charges={[]} />);

describe("ChargeCustomerPanel, payments past the card's allocation", () => {
  it("shows the figures, lets the person go back, and records nothing until they confirm", async () => {
    confirmPaymentReceived.mockResolvedValueOnce(OVER);
    panel();
    await userEvent.click(screen.getByRole("button", { name: /record payment/i }));
    expect(await screen.findByText(/more than the allocation/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Record anyway" })).toBeInTheDocument();
    expect(confirmPaymentReceived).toHaveBeenCalledTimes(1);
    expect(confirmPaymentReceived.mock.calls[0][0].confirmOverAllocation).toBeUndefined();
    await userEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(confirmPaymentReceived).toHaveBeenCalledTimes(1);
  });

  it("'Record anyway' resubmits the same entry (same request id) with the confirmation", async () => {
    confirmPaymentReceived.mockResolvedValueOnce(OVER).mockResolvedValueOnce({ id: "c1", status: "SUCCEEDED", replayed: false });
    panel();
    await userEvent.click(screen.getByRole("button", { name: /record payment/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Record anyway" }));
    expect(confirmPaymentReceived).toHaveBeenCalledTimes(2);
    const [first, second] = confirmPaymentReceived.mock.calls.map((c) => c[0]);
    expect(second).toMatchObject({ amount: 100, status: "SUCCEEDED", confirmOverAllocation: true });
    expect(second.confirmRepeat).toBeUndefined();
    expect(second.requestId).toBe(first.requestId);
  });

  it("a repeat confirmation followed by an over-allocation warning carries both confirmations", async () => {
    confirmPaymentReceived.mockResolvedValueOnce(REPEAT).mockResolvedValueOnce(OVER).mockResolvedValueOnce({ id: "c2", status: "SUCCEEDED", replayed: false });
    panel();
    await userEvent.click(screen.getByRole("button", { name: /record payment/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Record second payment" }));
    await userEvent.click(await screen.findByRole("button", { name: "Record anyway" }));
    expect(confirmPaymentReceived).toHaveBeenCalledTimes(3);
    expect(confirmPaymentReceived.mock.calls[1][0]).toMatchObject({ confirmRepeat: true });
    expect(confirmPaymentReceived.mock.calls[1][0].confirmOverAllocation).toBeUndefined();
    expect(confirmPaymentReceived.mock.calls[2][0]).toMatchObject({ confirmRepeat: true, confirmOverAllocation: true });
  });
});
