// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@/test/rtl-setup";

// The duplicate warning must stay accurate whether or not the server sends the customer's name (it does only for a customer this user may see).

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const findDuplicateContact = vi.hoisted(() => vi.fn());
vi.mock("@/server/actions/leads", () => ({ createLead: vi.fn(), findDuplicateContact, searchContactsForReferralAction: vi.fn(async () => []) }));
vi.mock("@/server/queries/reference-data", () => ({ searchAirports: vi.fn(async () => []) }));

import { NewLeadDialog } from "../new-lead-dialog";

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
});

/** The input under a visible field label (found by the label's text, so this test does not depend on how label and input are connected). */
function field(label: RegExp): HTMLInputElement {
  return screen.getByText(label, { selector: "label" }).parentElement!.querySelector("input")!;
}

function typeAndLeaveEmail() {
  render(<NewLeadDialog agents={[]} currentAccountId="me" />);
  fireEvent.click(screen.getByRole("button", { name: "New Lead" }));
  fireEvent.change(field(/^First Name/), { target: { value: "Typed" } });
  const email = field(/^Email/);
  fireEvent.change(email, { target: { value: "someone@example.test" } });
  fireEvent.blur(email);
}

describe("New Lead duplicate warning", () => {
  it("without a name (a customer this user may not see) says there is one and who gets the lead, and keeps what was typed", async () => {
    findDuplicateContact.mockResolvedValue({ firstName: null, lastName: null, owner: { id: "other", fullName: "Olive Owner" } });
    typeAndLeaveEmail();
    await waitFor(() => expect(screen.getByText(/matches an existing customer/)).toBeInTheDocument());
    expect(screen.getAllByText("Olive Owner").length).toBeGreaterThan(0);
    expect(screen.queryByText(/null/)).toBeNull();
    expect(field(/^First Name/)).toHaveValue("Typed");
  });

  it("with a name fills it in and shows it", async () => {
    findDuplicateContact.mockResolvedValue({ firstName: "Ada", lastName: "Lovelace", owner: null });
    typeAndLeaveEmail();
    await waitFor(() => expect(screen.getByText("Ada Lovelace")).toBeInTheDocument());
    expect(field(/^First Name/)).toHaveValue("Ada");
  });
});
